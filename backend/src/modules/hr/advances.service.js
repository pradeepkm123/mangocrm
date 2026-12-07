import { PayAdjustment, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { assertTenantUser } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { Advance, PayrollRun } from './models.js';
import { monthLabel } from './calendar.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'payroll' });
const rs = (paise) => `₹${(Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Advances with their recovery state. `recovered` counts recoveries in finalised payroll months,
 * `scheduled` those in draft months; `outstanding` = amount − all recoveries (0 once cancelled,
 * the rest is written off).
 */
async function withRecoveries(ctx, advances) {
  const [recs, finals] = await Promise.all([
    PayAdjustment.find({ tenantId: ctx.tenantId, kind: 'advance_recovery', 'ref.kind': 'Advance', 'ref.id': { $in: advances.map((a) => a._id) } }).sort({ month: 1 }),
    PayrollRun.find({ tenantId: ctx.tenantId, status: 'finalised' }).select('month'),
  ]);
  const final = new Set(finals.map((r) => r.month));
  return advances.map((a) => {
    const rows = recs.filter((r) => String(r.ref.id) === String(a._id)).map((r) => ({ month: r.month, label: monthLabel(r.month), amount: r.amount, final: final.has(r.month) }));
    const recovered = rows.filter((r) => r.final).reduce((s, r) => s + r.amount, 0);
    const scheduled = rows.filter((r) => !r.final).reduce((s, r) => s + r.amount, 0);
    const remaining = Math.max(0, a.amount - recovered - scheduled);
    const o = a.toJSON();
    return { ...o, recoveries: rows, recovered, scheduled, outstanding: a.status === 'cancelled' ? 0 : remaining, writtenOff: a.status === 'cancelled' ? remaining : 0 };
  });
}

export async function list(ctx, { userId, status } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (userId) f.userId = assertId(userId);
  if (status && status !== 'open') f.status = status;
  const items = await withRecoveries(ctx, await Advance.find(f).sort({ givenOn: -1, createdAt: -1 }).limit(500).populate({ path: 'userId', select: 'name title' }));
  const shown = status === 'open' ? items.filter((a) => a.outstanding > 0) : items;
  const balances = new Map();
  for (const a of items) {
    if (!a.outstanding) continue;
    const key = String(a.userId?.id || a.userId);
    const b = balances.get(key) || { user: { id: key, name: a.userId?.name }, outstanding: 0, advances: 0 };
    b.outstanding += a.outstanding; b.advances++;
    balances.set(key, b);
  }
  return { items: shown, balances: [...balances.values()].sort((x, y) => y.outstanding - x.outstanding) };
}

export async function mine(ctx) {
  const items = await withRecoveries(ctx, await Advance.find({ tenantId: ctx.tenantId, userId: ctx.userId }).sort({ givenOn: -1 }).limit(100));
  return { items, outstanding: items.reduce((s, a) => s + a.outstanding, 0) };
}

export async function create(ctx, input) {
  const user = await assertTenantUser(ctx, input.userId, 'Employee');
  if (input.startMonth < input.givenOn.slice(0, 7)) throw ApiError.badRequest('Recovery cannot start before the month the advance is given');
  const a = await Advance.create({ ...input, userId: user._id, tenantId: ctx.tenantId, createdBy: ctx.userId, createdByName: ctx.userName });
  await audit(ctx, 'advances.create', { entity: 'Advance', entityId: a._id, summary: `Gave ${user.name} an advance of ${rs(a.amount)} (${rs(a.perMonth)}/month from ${monthLabel(a.startMonth)})` });
  await notify(ctx.tenantId, user._id, { type: 'advance.given', title: `Salary advance of ${rs(a.amount)} recorded`, body: `${rs(a.perMonth)} will be recovered each month from ${monthLabel(a.startMonth)}`, link: '/payroll' });
  changed(ctx);
  const [out] = await withRecoveries(ctx, [a]);
  return out;
}

export async function update(ctx, id, input) {
  const a = await Advance.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!a) throw ApiError.notFound('Advance not found');
  if (a.status === 'cancelled') throw ApiError.conflict('This advance is cancelled');
  const perMonth = input.perMonth ?? a.perMonth;
  if (perMonth > a.amount) throw ApiError.badRequest('Monthly recovery cannot be more than the advance');
  if (input.startMonth && input.startMonth < a.givenOn.slice(0, 7)) throw ApiError.badRequest('Recovery cannot start before the month the advance is given');
  const before = { perMonth: a.perMonth, startMonth: a.startMonth, status: a.status };
  Object.assign(a, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
  await a.save();
  const changes = Object.fromEntries(Object.keys(before).filter((k) => before[k] !== a[k]).map((k) => [k, { from: before[k], to: a[k] }]));
  await audit(ctx, 'advances.update', { entity: 'Advance', entityId: a._id, summary: `Updated advance given ${a.givenOn}${a.status !== before.status ? ` (${a.status})` : ''}`, changes });
  if (a.status !== before.status) {
    await notify(ctx.tenantId, a.userId, { type: 'advance.updated', title: `Advance recovery ${a.status === 'active' ? 'resumed' : a.status}`, body: `Advance of ${rs(a.amount)} given ${a.givenOn}`, link: '/payroll' });
  }
  changed(ctx);
  const [out] = await withRecoveries(ctx, [a]);
  return out;
}

/** Remove an advance recorded by mistake (only while nothing was recovered in a finalised month). */
export async function remove(ctx, id) {
  const a = await Advance.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!a) throw ApiError.notFound('Advance not found');
  const [info] = await withRecoveries(ctx, [a]);
  if (info.recovered > 0) throw ApiError.conflict('Part of this advance was recovered in a finalised month. Cancel it instead.');
  await PayAdjustment.updateMany({ tenantId: ctx.tenantId, kind: 'advance_recovery', 'ref.kind': 'Advance', 'ref.id': a._id }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } });
  a.deletedAt = new Date(); a.deletedBy = ctx.userId;
  await a.save();
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: a.userId }).select('name');
  await audit(ctx, 'advances.delete', { entity: 'Advance', entityId: a._id, summary: `Deleted advance of ${rs(a.amount)} for ${user?.name || 'a former member'}` });
  changed(ctx);
}
