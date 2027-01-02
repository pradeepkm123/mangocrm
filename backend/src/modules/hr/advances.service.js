import { PayAdjustment, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { assertTenantUser, branchPeopleIds } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { Advance, PayrollRun } from './models.js';
import { monthLabel, assertOpen, currentMonth } from './calendar.js';
import { buildMonth, advanceTitle } from './payroll.service.js';
import { payrollChanged } from './live.js';

// Live refresh: the people who run pay, and the employee the advance is about (hr/live.js); never the whole company.
const changed = (ctx, people) => payrollChanged(ctx, people);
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
    return { ...o, kind: o.kind || 'advance', recoveries: rows, recovered, scheduled, outstanding: a.status === 'cancelled' ? 0 : remaining, writtenOff: a.status === 'cancelled' ? remaining : 0 };
  });
}

export async function list(ctx, { userId, status } = {}) {
  const f = { tenantId: ctx.tenantId };
  // The topbar branch switcher narrows the list to that branch's people.
  const people = userId ? null : await branchPeopleIds(ctx);
  if (userId) f.userId = assertId(userId);
  else if (people) f.userId = { $in: people };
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

/** The person's salary to pay so far for a month (null when they have no salary set). */
async function salarySoFar(ctx, userId, month) {
  if (month > currentMonth()) return null;
  const { slips } = await buildMonth(ctx, month, { userIds: [userId] });
  return slips[0] ? slips[0].net : null;
}

/**
 * Give a salary or petrol advance. Without a plan (perMonth / startMonth) the whole amount comes off
 * the salary of the month it is given. `ref` (internal callers only, e.g. a missing-material
 * decision) links it to its cause: { kind: 'issue', id, label }.
 */
export async function create(ctx, input) {
  const user = await assertTenantUser(ctx, input.userId, 'Employee');
  const kind = input.kind || 'advance';
  const startMonth = input.startMonth || input.givenOn.slice(0, 7);
  const perMonth = input.perMonth || input.amount;
  if (startMonth < input.givenOn.slice(0, 7)) throw ApiError.badRequest('Recovery cannot start before the month the advance is given');
  if (perMonth > input.amount) throw ApiError.badRequest('Monthly recovery cannot be more than the advance');
  await assertOpen(ctx, [startMonth]);
  const ref = input.ref?.label ? { kind: input.ref.kind, id: input.ref.id ? assertId(String(input.ref.id)) : undefined, label: String(input.ref.label).slice(0, 200) } : undefined;
  const a = await Advance.create({
    tenantId: ctx.tenantId, userId: user._id, kind, amount: input.amount, givenOn: input.givenOn, perMonth, startMonth, note: input.note, ref,
    createdBy: ctx.userId, createdByName: ctx.userName,
  });
  const title = advanceTitle(a);
  const whole = perMonth >= a.amount;
  await audit(ctx, 'advances.create', { entity: 'Advance', entityId: a._id, summary: `Gave ${user.name} ${/^[aeiou]/i.test(title) ? 'an' : 'a'} ${title.toLowerCase()} of ${rs(a.amount)} (${whole ? `deducted from ${monthLabel(startMonth)}` : `${rs(perMonth)}/month from ${monthLabel(startMonth)}`})` });

  // Tell the person what was given and what is left of the month's salary so far.
  const left = await salarySoFar(ctx, user._id, startMonth);
  const plan = whole ? `Deducted from your ${monthLabel(startMonth)} salary.` : `${rs(perMonth)} is deducted each month from ${monthLabel(startMonth)}.`;
  const told = await notify(ctx.tenantId, user._id, {
    type: 'advance.given',
    // A missing-material salary cut is worded as such; the Issues module sends no second notice for it.
    title: a.ref?.kind === 'issue' ? `Salary cut of ${rs(a.amount)} · ${a.ref.label}` : `${title} of ${rs(a.amount)} given${a.ref?.label ? ` · ${a.ref.label}` : ''}`,
    body: `${plan}${left !== null ? ` Salary to pay so far for ${monthLabel(startMonth)}: ${rs(left)}.` : ''}`,
    link: `/payroll?tab=mine&month=${startMonth}`,
  });
  changed(ctx, [user._id]);
  const [out] = await withRecoveries(ctx, [a]);
  // `notified` says whether the person's own login was told; one that may not read salary is not (the screen must not say it was).
  return { ...out, salaryLeft: left, notified: Boolean(told) };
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
    await notify(ctx.tenantId, a.userId, { type: 'advance.updated', title: `Advance recovery ${a.status === 'active' ? 'resumed' : a.status}`, body: `${advanceTitle(a)} of ${rs(a.amount)} given ${a.givenOn}`, link: '/payroll?tab=mine' });
  }
  changed(ctx, [a.userId]);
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
  await audit(ctx, 'advances.delete', { entity: 'Advance', entityId: a._id, summary: `Deleted ${advanceTitle(a).toLowerCase()} of ${rs(a.amount)} for ${user?.name || 'a former member'}` });
  changed(ctx, [a.userId]);
}
