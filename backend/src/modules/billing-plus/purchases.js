import { Product, Tenant, nextSeq } from '../../models/index.js';
import { branchMatch } from '../../models/plugins.js';
import { ApiError } from '../../utils/errors.js';
import { clampCreditDays } from '../../utils/creditDays.js';
import { computeTotals } from '../../utils/money.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped, assertTenantRef } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { fyLabel, resolveAccount, withTxn, listPaise, listSort, creatorNames } from '../../services/billing.service.js';
import { Purchase, Vendor, VendorPayment } from './model.js';
import { VendorInvoice } from '../procure/models.js';
import { linesEffect, syncRefStock, assertStockAvailable, loggedEffect } from './stock-sync.js';
import { getBillingSettings } from './settings.js';
import { ymdBounds } from './util.js';
import { lateDaysExpr, lateFilter } from './bill-due.js';
import { tellVendorOfPayments } from '../partners/notices.js';
import { prepareCheck, saveCheck, paymentsRemoved } from '../payproof/checks.js';

const status = (p) => (p.status === 'Cancelled' ? 'Cancelled' : p.amountPaid <= 0 ? 'Unpaid' : p.amountPaid >= p.totals.grandTotal ? 'Paid' : 'Partially Paid');
const ref = (p) => ({ kind: 'Purchase', id: p._id, label: p.billNo ? `${p.number} (bill ${p.billNo})` : p.number });
// A bill for a purchase order brings in no stock: the order's goods receipts did.
const wantOf = (p) => (p.deletedAt || p.status === 'Cancelled' || p.orderId ? new Map() : linesEffect(p.items, 1));
/** Landed unit cost per product: taxable value / qty (excl. GST, after discount). */
const unitCosts = (items) => new Map(items.filter((i) => i.productId && i.qty > 0).map((i) => [String(i.productId), Math.round(i.taxable / i.qty)]));

async function sync(ctx, p, settings, session, note) {
  await syncRefStock(ctx, { ref: ref(p), kind: 'purchase', want: wantOf(p), unitCosts: unitCosts(p.items), note, allowNegative: settings.allowNegativeStock, reversalCanGoNegative: false, session });
}

/** A state compared by its letters only, so "Tamil Nadu", "TamilNadu" and "tamil nadu" are one state (a vendor's state is also filled from its GSTIN, spelt as the GST list spells it). */
const stateKey = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');

async function build(ctx, input, existing) {
  const vendor = await assertTenantRef(Vendor, ctx, input.vendorId ?? existing?.vendorId, 'Vendor');
  const tenant = await Tenant.findById(ctx.tenantId);
  const items = input.items ?? existing.items.map((i) => i.toObject());
  const pids = [...new Set(items.map((i) => i.productId).filter(Boolean).map(String))];
  if (pids.length) {
    const n = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: pids.map(assertId) } });
    if (n !== pids.length) throw ApiError.badRequest('One or more products were not found');
  }
  // Input GST: IGST when the vendor is in another state, else CGST + SGST.
  const interState = input.interState ?? (vendor.state && tenant.settings?.state
    ? stateKey(vendor.state) !== stateKey(tenant.settings.state)
    : existing?.interState ?? false);
  const { lines, totals } = computeTotals(items, { interState, extraDiscount: input.extraDiscount ?? existing?.extraDiscount ?? 0 });
  return { vendor, interState, items: lines, totals, vendorSnapshot: { name: vendor.name, company: vendor.company, gstin: vendor.gstin, address: vendor.address, state: vendor.state, phone: vendor.phone } };
}

async function updateCosts(ctx, items, session) {
  for (const [id, cost] of unitCosts(items)) await Product.updateOne({ tenantId: ctx.tenantId, _id: id }, { $set: { purchasePrice: cost } }).session(session);
}

const PAYABLE = ['Unpaid', 'Partially Paid'];
/** The status tabs of the purchase list. Purchases have no drafts: a bill is recorded as Unpaid. */
export const PURCHASE_TABS = { unpaid: ['Unpaid'], partial: ['Partially Paid'], paid: ['Paid'], overdue: PAYABLE, cancelled: ['Cancelled'] };
const PURCHASE_SORT = { amount: 'totals.grandTotal', status: 'status', number: 'number', vendor: 'vendorSnapshot.name', date: 'date' };

export function purchaseFilter(ctx, q, { withTab = true } = {}) {
  // The branch being viewed (purchases are branch-tagged), for the list and its totals alike.
  const f = { tenantId: ctx.tenantId, ...branchMatch() };
  const and = [];
  if (q.status) and.push({ status: String(q.status) });
  if (q.vendorId) f.vendorId = assertId(q.vendorId);
  if (q.from || q.to) {
    const b = ymdBounds(q, { defaultFrom: null });
    f.date = { ...(b.from ? { $gte: b.from } : {}), $lt: b.to };
  }
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); f.$or = [{ number: rx }, { billNo: rx }, { 'vendorSnapshot.name': rx }, { 'vendorSnapshot.company': rx }, { 'vendorSnapshot.gstin': rx }, { 'vendorSnapshot.phone': rx }]; }
  // Bill #: our number or the vendor's bill number.
  if (q.number) { const rx = new RegExp(escapeRegex(q.number), 'i'); and.push({ $or: [{ number: rx }, { billNo: rx }] }); }
  if (q.vendor) { const rx = new RegExp(escapeRegex(q.vendor), 'i'); and.push({ $or: [{ 'vendorSnapshot.name': rx }, { 'vendorSnapshot.company': rx }, { 'vendorSnapshot.phone': rx }] }); }
  const min = listPaise(q.amountMin, 'Amount from');
  const max = listPaise(q.amountMax, 'Amount to');
  if (min !== undefined || max !== undefined) and.push({ 'totals.grandTotal': { ...(min !== undefined ? { $gte: min } : {}), ...(max !== undefined ? { $lte: max } : {}) } });
  if (withTab && q.tab && q.tab !== 'all') {
    if (!PURCHASE_TABS[q.tab]) throw ApiError.badRequest('Unknown status tab for this list');
    and.push({ status: { $in: PURCHASE_TABS[q.tab] }, ...(q.tab === 'overdue' ? lateFilter() : {}) });
  }
  if (and.length) f.$and = and;
  return f;
}

/** Each status tab's count over the same search and filters, and the totals of the purchases in view. */
async function purchaseSummary(ctx, q) {
  const now = new Date();
  const live = q.tab === 'cancelled' ? true : { $ne: ['$status', 'Cancelled'] };
  const [rows, sums] = await Promise.all([
    Purchase.aggregate([
      { $match: { ...purchaseFilter(ctx, q, { withTab: false }), deletedAt: null } },
      { $group: { _id: { s: '$status', o: { $and: [{ $in: ['$status', PAYABLE] }, { $gte: [lateDaysExpr(now), 1] }] } }, n: { $sum: 1 } } },
    ]),
    Purchase.aggregate([
      { $match: { ...purchaseFilter(ctx, q), deletedAt: null } },
      { $group: {
        _id: null,
        total: { $sum: { $cond: [live, '$totals.grandTotal', 0] } },
        paid: { $sum: { $cond: [live, '$amountPaid', 0] } },
        due: { $sum: { $cond: [{ $in: ['$status', PAYABLE] }, { $max: [0, { $subtract: ['$totals.grandTotal', '$amountPaid'] }] }, 0] } },
      } },
    ]),
  ]);
  const tabs = { all: rows.reduce((s, r) => s + r.n, 0) };
  for (const [key, statuses] of Object.entries(PURCHASE_TABS)) tabs[key] = rows.filter((r) => statuses.includes(r._id.s) && (key !== 'overdue' || r._id.o)).reduce((s, r) => s + r.n, 0);
  return { tabs, sums: { total: sums[0]?.total || 0, paid: sums[0]?.paid || 0, due: sums[0]?.due || 0 } };
}

export async function listPurchases(ctx, q) {
  const f = purchaseFilter(ctx, q);
  const paging = parsePaging(q);
  const sort = listSort(q.sort, PURCHASE_SORT, { date: -1, seq: -1, _id: -1 });
  const find = Purchase.find(f).sort(sort).skip(paging.skip).limit(paging.limit).select('-items');
  if (['number', 'vendor'].includes(String(q.sort || '').replace(/^-/, ''))) find.collation({ locale: 'en', numericOrdering: true, strength: 2 });
  const summary = q.summary === true || q.summary === 'true' || q.summary === '1';
  const [rows, total, sum, more] = await Promise.all([
    find,
    Purchase.countDocuments(f),
    Purchase.aggregate([{ $match: { ...f, deletedAt: null, status: { $ne: 'Cancelled' } } }, { $group: { _id: null, total: { $sum: '$totals.grandTotal' }, paid: { $sum: '$amountPaid' }, n: { $sum: 1 } } }]),
    summary ? purchaseSummary(ctx, q) : null,
  ]);
  const names = await creatorNames(ctx, rows);
  const data = rows.map((p) => ({ ...p.toJSON(), createdByName: names.get(String(p.createdBy)) || null }));
  return { data, meta: { ...pageMeta(total, paging), amount: sum[0]?.total || 0, paid: sum[0]?.paid || 0, ...(more || {}) } };
}

export async function getPurchase(ctx, id) {
  const p = await findScoped(Purchase, ctx, id);
  const [payments, attachments] = await Promise.all([
    VendorPayment.find({ tenantId: ctx.tenantId, purchaseId: p._id }).sort({ paidAt: -1 }).populate({ path: 'accountId', select: 'name kind' }),
    loadFiles(ctx, p.attachmentIds || []),
  ]);
  return { ...p.toJSON(), payments, attachments };
}

/**
 * A bill recorded from the vendor. `creditCheck` (the default): a bill typed in is owed to the vendor, so the vendor's
 * credit limit binds (procure/credit.js takeCredit, inside the same transaction). A bill made from an order
 * (`orderId`) is not checked again: its goods were counted when the order was made (on credit) or are paid for
 * some other way (advance, on delivery). Only data seeding turns the check off.
 */
export async function createPurchase(ctx, input, { creditCheck = true } = {}) {
  const settings = await getBillingSettings(ctx);
  const built = await build(ctx, input);
  if (input.attachmentIds?.length) await assertFiles(ctx, input.attachmentIds, { purpose: 'purchase.bill' });
  const date = input.date || new Date();
  // No due date typed: the bill date plus the credit days the vendor gives us (when set; at most 30, a vendor stored with more is cut).
  // A typed due date is the vendor's own paper and is never refused: the 30-day limit is on what this company gives, not on what it is given.
  const vendorDays = clampCreditDays(built.vendor.creditDays);
  const dueDate = input.dueDate || (vendorDays > 0 ? new Date(new Date(date).getTime() + vendorDays * 864e5) : input.dueDate);
  const fy = fyLabel(date);
  const seq = await nextSeq(ctx.tenantId, `purchase:${fy}`);
  const number = `PUR/${fy}/${String(seq).padStart(4, '0')}`;
  const { updateCost, ...rest } = input;
  const credit = creditCheck && !input.orderId ? await import('../procure/credit.js') : null;
  let taken = null;
  const p = await withTxn(async (session) => {
    taken = credit ? await credit.takeCredit(ctx, built.vendor._id, built.totals.grandTotal, session) : null;
    const [doc] = await Purchase.create([{ ...rest, ...built, vendorId: built.vendor._id, date, dueDate, number, seq, tenantId: ctx.tenantId, createdBy: ctx.userId, status: 'Unpaid' }], { session });
    await sync(ctx, doc, settings, session, `Purchase ${number}`);
    if (updateCost !== false) await updateCosts(ctx, doc.items, session);
    return doc;
  });
  if (input.attachmentIds?.length) await linkFiles(ctx, input.attachmentIds, { kind: 'Purchase', id: p._id });
  await audit(ctx, 'purchase.create', { entity: 'Purchase', entityId: p._id, summary: `Recorded purchase ${number} from ${built.vendor.name} (₹${(p.totals.grandTotal / 100).toLocaleString('en-IN')})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  // At 80% of the vendor's limit now: both sides are told, once. The screen shows it with the bill (the controller reads it).
  if (credit) p.$locals.creditAlert = await credit.tellCrossing(ctx, taken);
  return p;
}

export async function updatePurchase(ctx, id, input) {
  const p = await findScoped(Purchase, ctx, id);
  if (p.status === 'Cancelled') throw ApiError.conflict('A cancelled purchase cannot be edited');
  const settings = await getBillingSettings(ctx);
  const built = await build(ctx, input, p);
  if (built.totals.grandTotal < p.amountPaid) throw ApiError.badRequest('The new total is less than what has already been paid to the vendor');
  const fresh = (input.attachmentIds || []).filter((f) => !(p.attachmentIds || []).map(String).includes(f));
  if (fresh.length) await assertFiles(ctx, fresh, { purpose: 'purchase.bill' });
  const { updateCost, ...rest } = input;
  await assertStockAvailable(ctx, linesEffect(built.items, 1), { allowNegative: settings.allowNegativeStock, previous: await loggedEffect(ctx, ref(p)) });
  // Owing the vendor more than before takes credit from it, so the limit binds here too. A bill made from an order stays with
  // the order's vendor, and what its order already counted (goods received and not billed yet) is not taken twice: only what the
  // bill grows past that is new credit (credit.beyondOrder). Without this an order's bill was a way round the limit.
  if (p.orderId && String(p.vendorId) !== String(built.vendor._id)) throw ApiError.conflict('A bill made from a purchase order stays with the vendor of that order');
  const grown = String(p.vendorId) === String(built.vendor._id) ? built.totals.grandTotal - (p.totals?.grandTotal || 0) : built.totals.grandTotal;
  const credit = grown > 0 ? await import('../procure/credit.js') : null;
  const more = credit && p.orderId ? await credit.beyondOrder(ctx, p, grown) : grown;
  let taken = null;
  Object.assign(p, rest, { ...built, vendorId: built.vendor._id });
  p.status = status(p);
  await withTxn(async (session) => {
    taken = credit && more > 0 ? await credit.takeCredit(ctx, built.vendor._id, more, session) : null;
    await p.save({ session });
    await sync(ctx, p, settings, session, `Purchase ${p.number} edited`);
    if (updateCost !== false) await updateCosts(ctx, p.items, session);
  });
  if (fresh.length) await linkFiles(ctx, fresh, { kind: 'Purchase', id: p._id });
  await audit(ctx, 'purchase.update', { entity: 'Purchase', entityId: p._id, summary: `Edited purchase ${p.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  if (credit) p.$locals.creditAlert = await credit.tellCrossing(ctx, taken);
  return p;
}

/**
 * A purchase order's bill gone (cancelled or deleted): the vendor's invoice it billed is open again for
 * the order's next bill (procure/dispatch.js linkBillToInvoice), and the order's status is read again
 * (billed → received).
 */
async function orderBillGone(ctx, p) {
  if (!p.orderId) return;
  await VendorInvoice.updateMany({ tenantId: ctx.tenantId, orderId: p.orderId, purchaseId: p._id }, { $set: { purchaseId: null } });
  // The bill is gone already (and its stock taken back): an order too busy to settle its status now does not
  // fail the cancel or delete, its audit line and notice still go out, and the job settles it (settleOrderStatus).
  const { settleOrderStatus } = await import('../procure/service.js');
  await settleOrderStatus(ctx, p.orderId);
}

async function takeBack(ctx, p, settings, what) {
  await assertStockAvailable(ctx, new Map(), { allowNegative: settings.allowNegativeStock, previous: await loggedEffect(ctx, ref(p)) }).catch((e) => {
    throw ApiError.conflict(`${e.message}. Some of these goods were already sold or used, so the purchase cannot be ${what}.`);
  });
}

export async function cancelPurchase(ctx, id) {
  const p = await findScoped(Purchase, ctx, id);
  if (p.status === 'Cancelled') throw ApiError.conflict('This purchase is already cancelled');
  if (p.amountPaid > 0) throw ApiError.conflict('Remove the payments to the vendor before cancelling this purchase');
  const settings = await getBillingSettings(ctx);
  await takeBack(ctx, p, settings, 'cancelled');
  p.status = 'Cancelled';
  await withTxn(async (session) => {
    await p.save({ session });
    await sync(ctx, p, settings, session, `Purchase ${p.number} cancelled`);
  });
  await orderBillGone(ctx, p);
  await audit(ctx, 'purchase.cancel', { entity: 'Purchase', entityId: p._id, summary: `Cancelled purchase ${p.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return p;
}

export async function removePurchase(ctx, id) {
  const p = await findScoped(Purchase, ctx, id);
  if (p.amountPaid > 0) throw ApiError.conflict('Purchases with payments cannot be deleted');
  const settings = await getBillingSettings(ctx);
  await takeBack(ctx, p, settings, 'deleted');
  p.deletedAt = new Date(); p.deletedBy = ctx.userId;
  await withTxn(async (session) => {
    await p.save({ session });
    await sync(ctx, p, settings, session, `Purchase ${p.number} deleted`);
  });
  await orderBillGone(ctx, p);
  await audit(ctx, 'purchase.delete', { entity: 'Purchase', entityId: p._id, summary: `Deleted purchase ${p.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

/** Pay a vendor, against a purchase bill or on account. */
export async function payVendor(ctx, input) {
  // Proof and reference checks (modules/payproof), before the transaction. The company wrote the cheque.
  const prep = await prepareCheck(ctx, { mode: input.mode || 'Bank transfer', reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, partyId: ctx.tenantId });
  const { proofFileIds: _proof, ...fields } = input;
  let pay;
  await withTxn(async (session) => {
    let purchase = null;
    let vendorId = input.vendorId ? assertId(input.vendorId) : null;
    if (input.purchaseId) {
      purchase = await Purchase.findOne({ tenantId: ctx.tenantId, _id: assertId(String(input.purchaseId)) }).session(session);
      if (!purchase) throw ApiError.notFound('Purchase not found');
      if (purchase.status === 'Cancelled') throw ApiError.badRequest('This purchase is cancelled');
      const balance = purchase.totals.grandTotal - purchase.amountPaid;
      if (input.amount > balance) throw ApiError.badRequest(`Amount exceeds the balance of ₹${(balance / 100).toLocaleString('en-IN')}`);
      vendorId = purchase.vendorId;
    }
    const vendor = await Vendor.findOne({ tenantId: ctx.tenantId, _id: vendorId }).session(session);
    if (!vendor) throw ApiError.badRequest('Vendor not found');
    const account = await resolveAccount(ctx, { accountId: input.accountId, mode: input.mode || 'Bank transfer' }, session);
    // A payment against a bill belongs to the bill's branch.
    [pay] = await VendorPayment.create([{ ...fields, vendorId: vendor._id, purchaseId: purchase?._id, tenantId: ctx.tenantId, paidBy: ctx.userId, accountId: account?._id || null, ...(purchase?.branchId ? { branchId: purchase.branchId } : {}) }], { session });
    if (purchase) { purchase.amountPaid += input.amount; purchase.status = status(purchase); await purchase.save({ session }); }
    await saveCheck(ctx, prep, { kind: 'vendor', paymentIds: [pay._id], vendorId: vendor._id, partyName: vendor.name, amount: input.amount, paidAt: pay.paidAt, note: input.note }, session);
  });
  await audit(ctx, 'purchase.pay', { entity: 'VendorPayment', entityId: pay._id, summary: `Paid vendor ₹${(pay.amount / 100).toLocaleString('en-IN')} (${pay.mode})` });
  await tellVendorOfPayments(ctx, pay.vendorId, [pay]);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return pay;
}

/** Takes one payment to a vendor off its bill and deletes it, inside the caller's transaction. */
export async function undoVendorPayment(ctx, pay, session) {
  if (pay.purchaseId) {
    const p = await Purchase.findOne({ tenantId: ctx.tenantId, _id: pay.purchaseId }).session(session);
    if (p) { p.amountPaid = Math.max(0, p.amountPaid - pay.amount); p.status = status(p); await p.save({ session }); }
  }
  pay.deletedAt = new Date(); pay.deletedBy = ctx.userId;
  await pay.save({ session });
}

export async function removeVendorPayment(ctx, id) {
  await withTxn(async (session) => {
    const pay = await VendorPayment.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).session(session);
    if (!pay) throw ApiError.notFound('Payment not found');
    if (pay.kind === 'note') throw ApiError.conflict(`This is ${pay.mode === 'Credit note' ? 'a credit' : 'a debit'} note (${pay.reference}): cancel the note instead`);
    await undoVendorPayment(ctx, pay, session);
    await paymentsRemoved(ctx, 'vendor', [pay._id], session);
  });
  await audit(ctx, 'purchase.unpay', { entity: 'VendorPayment', entityId: assertId(id), summary: 'Deleted a payment to a vendor' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

export async function listVendorPayments(ctx, q) {
  const f = { tenantId: ctx.tenantId, kind: { $ne: 'note' } }; // money paid only: notes are on the bill and the ledger
  if (q.vendorId) f.vendorId = assertId(q.vendorId);
  if (q.from || q.to) { const b = ymdBounds(q, { defaultFrom: null }); f.paidAt = { ...(b.from ? { $gte: b.from } : {}), $lt: b.to }; }
  const paging = parsePaging(q);
  const [data, total] = await Promise.all([
    VendorPayment.find(f).sort({ paidAt: -1 }).skip(paging.skip).limit(paging.limit).populate([{ path: 'vendorId', select: 'name' }, { path: 'purchaseId', select: 'number billNo' }, { path: 'accountId', select: 'name kind' }]),
    VendorPayment.countDocuments(f),
  ]);
  return { data, meta: pageMeta(total, paging) };
}
