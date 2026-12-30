import { Payment } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { AccountEntry, BillingAccount, Expense, VendorPayment } from './model.js';
import { ymdBounds } from './util.js';

/**
 * Cash and bank accounts. Balances are computed from what posted to each account:
 *   in:  customer payments (Payment.accountId), manual receipts, transfers in
 *   out: vendor payments, expenses (incl. GST), manual payments, transfers out
 * balance = opening balance + in − out.
 */
async function flowsByAccount(ctx, { from, before } = {}) {
  const t = ctx.tenantId;
  const when = (f) => (from || before ? { [f]: { ...(from ? { $gte: from } : {}), ...(before ? { $lt: before } : {}) } } : {});
  const g = (amount) => ({ $group: { _id: '$accountId', t: { $sum: amount } } });
  const base = { tenantId: t, deletedAt: null, accountId: { $ne: null } };
  const [pin, vout, xout, rin, pout, cin] = await Promise.all([
    Payment.aggregate([{ $match: { ...base, ...when('receivedAt') } }, g('$amount')]),
    VendorPayment.aggregate([{ $match: { ...base, ...when('paidAt') } }, g('$amount')]),
    Expense.aggregate([{ $match: { ...base, ...when('date') } }, g('$total')]),
    AccountEntry.aggregate([{ $match: { ...base, kind: 'receipt', ...when('date') } }, g('$amount')]),
    AccountEntry.aggregate([{ $match: { ...base, kind: { $in: ['payment', 'contra'] }, ...when('date') } }, g('$amount')]),
    AccountEntry.aggregate([{ $match: { tenantId: t, deletedAt: null, kind: 'contra', ...when('date') } }, { $group: { _id: '$toAccountId', t: { $sum: '$amount' } } }]),
  ]);
  const out = new Map();
  const add = (rows, key) => { for (const r of rows) { const k = String(r._id); if (!out.has(k)) out.set(k, { in: 0, out: 0 }); out.get(k)[key] += r.t; } };
  add(pin, 'in'); add(rin, 'in'); add(cin, 'in'); add(vout, 'out'); add(xout, 'out'); add(pout, 'out');
  return out;
}

export async function listAccounts(ctx) {
  const [accounts, flows] = await Promise.all([BillingAccount.find({ tenantId: ctx.tenantId }).sort({ kind: 1, isDefault: -1, name: 1 }), flowsByAccount(ctx)]);
  const data = accounts.map((a) => {
    const f = flows.get(String(a._id)) || { in: 0, out: 0 };
    return { ...a.toJSON(), in: f.in, out: f.out, balance: (a.openingBalance || 0) + f.in - f.out };
  });
  // Money saved without an account is not in any balance: customer payments (in), vendor payments and expenses (out).
  const none = { $match: { tenantId: ctx.tenantId, deletedAt: null, accountId: null } };
  const g = (f) => ({ $group: { _id: null, t: { $sum: f }, n: { $sum: 1 } } });
  // (Debit and credit notes settle vendor bills without money: never "unassigned money".)
  const [unassigned, uv, ux] = await Promise.all([Payment.aggregate([none, g('$amount')]), VendorPayment.aggregate([none, { $match: { kind: { $ne: 'note' } } }, g('$amount')]), Expense.aggregate([none, g('$total')])]);
  return {
    accounts: data,
    total: data.filter((a) => a.active).reduce((s, a) => s + a.balance, 0),
    cash: data.filter((a) => a.active && a.kind === 'cash').reduce((s, a) => s + a.balance, 0),
    bank: data.filter((a) => a.active && a.kind === 'bank').reduce((s, a) => s + a.balance, 0),
    unassigned: { amount: unassigned[0]?.t || 0, n: unassigned[0]?.n || 0, out: (uv[0]?.t || 0) + (ux[0]?.t || 0), nOut: (uv[0]?.n || 0) + (ux[0]?.n || 0) },
  };
}

async function onlyDefault(ctx, a) {
  if (a.isDefault) await BillingAccount.updateMany({ tenantId: ctx.tenantId, kind: a.kind, _id: { $ne: a._id } }, { $set: { isDefault: false } });
}

export async function createAccount(ctx, data) {
  const first = !(await BillingAccount.exists({ tenantId: ctx.tenantId, kind: data.kind }));
  const a = await BillingAccount.create({ ...data, isDefault: data.isDefault ?? first, tenantId: ctx.tenantId });
  await onlyDefault(ctx, a);
  await audit(ctx, 'account.create', { entity: 'BillingAccount', entityId: a._id, summary: `Added ${a.kind} account ${a.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return a;
}

export async function updateAccount(ctx, id, data) {
  const a = await findScoped(BillingAccount, ctx, id);
  Object.assign(a, data);
  await a.save();
  await onlyDefault(ctx, a);
  await audit(ctx, 'account.update', { entity: 'BillingAccount', entityId: a._id, summary: `Updated account ${a.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return a;
}

export async function removeAccount(ctx, id) {
  const a = await findScoped(BillingAccount, ctx, id);
  const used = (await Promise.all([
    Payment.exists({ tenantId: ctx.tenantId, accountId: a._id }), VendorPayment.exists({ tenantId: ctx.tenantId, accountId: a._id }),
    Expense.exists({ tenantId: ctx.tenantId, accountId: a._id }), AccountEntry.exists({ tenantId: ctx.tenantId, $or: [{ accountId: a._id }, { toAccountId: a._id }] }),
  ])).some(Boolean);
  if (used) throw ApiError.conflict('This account has transactions. Mark it inactive instead of deleting it.');
  a.deletedAt = new Date(); a.deletedBy = ctx.userId;
  await a.save();
  await audit(ctx, 'account.delete', { entity: 'BillingAccount', entityId: a._id, summary: `Deleted account ${a.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

export async function addEntry(ctx, input) {
  const acc = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: assertId(input.accountId), active: true });
  if (!acc) throw ApiError.badRequest('Account not found');
  if (input.kind === 'contra') {
    const to = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: assertId(input.toAccountId), active: true });
    if (!to) throw ApiError.badRequest('Destination account not found');
  }
  const e = await AccountEntry.create({ ...input, toAccountId: input.kind === 'contra' ? input.toAccountId : undefined, tenantId: ctx.tenantId, createdBy: ctx.userId });
  const what = { receipt: 'Money in', payment: 'Money out', contra: 'Transfer' }[e.kind];
  await audit(ctx, 'account.entry', { entity: 'AccountEntry', entityId: e._id, summary: `${what} ₹${(e.amount / 100).toLocaleString('en-IN')} · ${acc.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return e;
}

export async function removeEntry(ctx, id) {
  const e = await findScoped(AccountEntry, ctx, id);
  e.deletedAt = new Date(); e.deletedBy = ctx.userId;
  await e.save();
  await audit(ctx, 'account.entry_delete', { entity: 'AccountEntry', entityId: e._id, summary: `Deleted an account entry of ₹${(e.amount / 100).toLocaleString('en-IN')}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

/** Statement of one account for a period with opening and running balance. */
export async function statement(ctx, id, q) {
  const a = await findScoped(BillingAccount, ctx, id);
  const { from, to, fromYmd, toYmd } = ymdBounds(q, { defaultFrom: 'month' });
  const before = await flowsByAccount(ctx, { before: from });
  const b = before.get(String(a._id)) || { in: 0, out: 0 };
  const opening = (a.openingBalance || 0) + b.in - b.out;
  const t = { tenantId: ctx.tenantId };
  const r = { $gte: from, $lt: to };
  const [pays, vpays, exps, entries] = await Promise.all([
    Payment.find({ ...t, accountId: a._id, receivedAt: r }).populate([{ path: 'customerId', select: 'name' }, { path: 'docId', select: 'number' }, { path: 'serviceId', select: 'ticketNo' }]),
    VendorPayment.find({ ...t, accountId: a._id, paidAt: r }).populate([{ path: 'vendorId', select: 'name' }, { path: 'purchaseId', select: 'number' }]),
    Expense.find({ ...t, accountId: a._id, date: r }),
    AccountEntry.find({ ...t, $or: [{ accountId: a._id }, { toAccountId: a._id }], date: r }).populate([{ path: 'accountId', select: 'name' }, { path: 'toAccountId', select: 'name' }]),
  ]);
  const rows = [
    ...pays.map((p) => ({ id: String(p._id), source: 'payment', date: p.receivedAt, kind: 'Received', party: p.customerId?.name, ref: p.docId?.number || (p.serviceId ? `Ticket #${p.serviceId.ticketNo}` : 'On account'), refId: p.docId ? String(p.docId._id) : null, note: [p.mode, p.reference].filter(Boolean).join(' · '), in: p.amount, out: 0 })),
    ...vpays.map((p) => ({ id: String(p._id), source: 'vendor_payment', date: p.paidAt, kind: 'Paid to vendor', party: p.vendorId?.name, ref: p.purchaseId?.number || 'On account', refId: p.purchaseId ? String(p.purchaseId._id) : null, note: [p.mode, p.reference].filter(Boolean).join(' · '), in: 0, out: p.amount })),
    ...exps.map((e) => ({ id: String(e._id), source: 'expense', date: e.date, kind: 'Expense', party: e.payee, ref: e.category, refId: null, note: e.description || '', in: 0, out: e.total })),
    ...entries.map((e) => {
      const incoming = e.kind === 'receipt' || (e.kind === 'contra' && String(e.toAccountId?._id) === String(a._id));
      const kind = e.kind === 'contra' ? (incoming ? `Transfer from ${e.accountId?.name}` : `Transfer to ${e.toAccountId?.name}`) : e.kind === 'receipt' ? 'Money in' : 'Money out';
      return { id: String(e._id), source: 'entry', date: e.date, kind, party: e.party, ref: '', refId: null, note: e.note || '', in: incoming ? e.amount : 0, out: incoming ? 0 : e.amount };
    }),
  ].sort((x, y) => new Date(x.date) - new Date(y.date));
  let bal = opening;
  for (const row of rows) { bal += row.in - row.out; row.balance = bal; }
  return { account: a, from: fromYmd, to: toYmd, opening, rows, closing: bal, totals: { in: rows.reduce((s, x) => s + x.in, 0), out: rows.reduce((s, x) => s + x.out, 0) } };
}
