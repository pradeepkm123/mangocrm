import { ApiError } from '../../utils/errors.js';
import { branchMatch } from '../../models/plugins.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped, assertTenantRef } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { resolveAccount } from '../../services/billing.service.js';
import { setSetting } from '../../services/settings.service.js';
import { User } from '../../models/index.js';
import { Expense, Vendor } from './model.js';
import { getBillingSettings, SETTINGS_KEY } from './settings.js';
import { ymdBounds } from './util.js';

/** Input GST on an expense (amount is excl. GST): CGST + SGST, or IGST for another state. */
export function expenseTax(amount, rate = 0, interState = false) {
  const tax = Math.round((amount * (Number(rate) || 0)) / 100);
  const cgst = interState ? 0 : Math.round(tax / 2);
  return { cgst, sgst: interState ? 0 : tax - cgst, igst: interState ? tax : 0, total: amount + tax };
}

export function expenseFilter(ctx, q) {
  // The branch being viewed (expenses are branch-tagged), for the list and its totals alike.
  const f = { tenantId: ctx.tenantId, ...branchMatch() };
  if (q.category) f.category = q.category;
  if (q.accountId) f.accountId = assertId(q.accountId);
  if (q.from || q.to) { const b = ymdBounds(q, { defaultFrom: null }); f.date = { ...(b.from ? { $gte: b.from } : {}), $lt: b.to }; }
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); f.$or = [{ payee: rx }, { description: rx }, { category: rx }, { reference: rx }]; }
  return f;
}

export async function listExpenses(ctx, q) {
  const f = expenseFilter(ctx, q);
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const [rows, total, byCat] = await Promise.all([
    Expense.find(f).sort({ date: -1, createdAt: -1 }).skip(paging.skip).limit(paging.limit).populate([{ path: 'accountId', select: 'name kind' }, { path: 'vendorId', select: 'name' }, { path: 'paidById', select: 'name' }]),
    Expense.countDocuments(f),
    Expense.aggregate([{ $match: { ...f, deletedAt: null } }, { $group: { _id: '$category', total: { $sum: '$total' }, gst: { $sum: { $add: ['$cgst', '$sgst', '$igst'] } }, n: { $sum: 1 } } }, { $sort: { total: -1 } }]),
  ]);
  const files = await loadFiles(ctx, rows.flatMap((e) => e.receiptIds || []));
  const byId = new Map(files.map((x) => [x.id, x]));
  const data = rows.map((e) => ({ ...e.toJSON(), receipts: (e.receiptIds || []).map((i) => byId.get(String(i))).filter(Boolean) }));
  return { data, meta: { ...pageMeta(total, paging), byCategory: byCat.map((c) => ({ category: c._id, total: c.total, gst: c.gst, n: c.n })), amount: byCat.reduce((a, c) => a + c.total, 0) } };
}

async function prepare(ctx, input, existing) {
  const s = await getBillingSettings(ctx);
  const category = input.category ?? existing?.category;
  if (input.category && !s.expenseCategories.includes(input.category)) throw ApiError.badRequest(`Unknown category “${input.category}”. Add it in the expense categories first.`);
  if (input.vendorId) await assertTenantRef(Vendor, ctx, input.vendorId, 'Vendor');
  if (input.paidById) await assertTenantRef(User, ctx, input.paidById, 'Staff member');
  const fresh = (input.receiptIds || []).filter((f) => !(existing?.receiptIds || []).map(String).includes(f));
  if (fresh.length) await assertFiles(ctx, fresh, { purpose: 'expense.receipt' });
  const rate = Number(input.gstRate ?? existing?.gstRate ?? 0);
  const inter = input.interState ?? existing?.interState ?? false;
  const included = (input.gstIncluded ?? existing?.gstIncluded ?? false) && rate > 0;
  // Entered with GST in it: the amount sent is the bill total, split so the total stays exact.
  const gross = input.amount ?? (existing ? (included ? existing.total : existing.amount) : undefined);
  const amount = included ? Math.round((gross * 100) / (100 + rate)) : gross;
  let tax = expenseTax(amount, rate, inter);
  if (included) {
    const t = gross - amount;
    const cgst = inter ? 0 : Math.round(t / 2);
    tax = { cgst, sgst: inter ? 0 : t - cgst, igst: inter ? t : 0, total: gross };
  }
  const mode = input.mode ?? existing?.mode ?? 'Cash';
  const accountId = input.accountId !== undefined || input.mode !== undefined || !existing
    ? (await resolveAccount(ctx, { accountId: input.accountId, mode }))?._id || null
    : existing.accountId;
  return { category, tax, accountId, fresh, mode, amount, gstIncluded: included };
}

export async function createExpense(ctx, input) {
  const { category, tax, accountId, fresh, mode, amount, gstIncluded } = await prepare(ctx, input);
  const e = await Expense.create({ ...input, amount, gstIncluded, category, mode, ...tax, accountId, tenantId: ctx.tenantId, createdBy: ctx.userId });
  if (fresh.length) await linkFiles(ctx, fresh, { kind: 'Expense', id: e._id });
  await audit(ctx, 'expense.create', { entity: 'Expense', entityId: e._id, summary: `Recorded ${category} expense ₹${(e.total / 100).toLocaleString('en-IN')}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return e;
}

export async function updateExpense(ctx, id, input) {
  const e = await findScoped(Expense, ctx, id);
  const { category, tax, accountId, fresh, mode, amount, gstIncluded } = await prepare(ctx, input, e);
  Object.assign(e, input, { amount, gstIncluded, category, mode, ...tax, accountId });
  await e.save();
  if (fresh.length) await linkFiles(ctx, fresh, { kind: 'Expense', id: e._id });
  await audit(ctx, 'expense.update', { entity: 'Expense', entityId: e._id, summary: `Edited ${e.category} expense` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return e;
}

export async function removeExpense(ctx, id) {
  const e = await findScoped(Expense, ctx, id);
  e.deletedAt = new Date(); e.deletedBy = ctx.userId;
  await e.save();
  await audit(ctx, 'expense.delete', { entity: 'Expense', entityId: e._id, summary: `Deleted ${e.category} expense ₹${(e.total / 100).toLocaleString('en-IN')}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

export async function getCategories(ctx) {
  return (await getBillingSettings(ctx)).expenseCategories;
}

export async function setCategories(ctx, { categories }) {
  const list = [...new Set(categories.map((c) => c.trim()).filter(Boolean))];
  await setSetting(ctx, SETTINGS_KEY, { expenseCategories: list });
  await audit(ctx, 'expense.categories', { entity: 'Setting', summary: `Updated expense categories (${list.length})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return list;
}
