import { BillingDoc, Customer, Payment } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { emitEvent } from '../../jobs/events.js';
import { resolveAccount, withTxn } from '../../services/billing.service.js';
import { tellVendorOfPayments, tellCustomerOfPayment } from '../partners/notices.js';
import { Purchase, Vendor, VendorPayment } from './model.js';
import { prepareCheck, saveCheck } from '../payproof/checks.js';

/**
 * One payment spread over several open invoices (from a customer) or bills (to a vendor), in one
 * MongoDB transaction: the invoices chosen, in that order, else the oldest due first. Each invoice
 * gets its own payment record (so its balance, statement and receipt work as today), all with the
 * same mode, reference and date; what is left over stays on account as an advance.
 */
const rs = (p) => `₹${(p / 100).toLocaleString('en-IN')}`;
const invoiceDue = (d) => Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0));
const billDue = (p) => Math.max(0, (p.totals?.grandTotal || 0) - (p.amountPaid || 0));
const invoiceStatus = (d) => {
  const settled = (d.amountPaid || 0) + (d.amountCredited || 0);
  return settled <= 0 ? 'Unpaid' : settled >= d.totals.grandTotal ? 'Paid' : 'Partially Paid';
};
const billStatus = (p) => (p.amountPaid <= 0 ? 'Unpaid' : p.amountPaid >= p.totals.grandTotal ? 'Paid' : 'Partially Paid');
const byDue = (a, b) => new Date(a.dueDate || a.date) - new Date(b.dueDate || b.date) || new Date(a.date) - new Date(b.date);

/** The open documents in the order the money goes to them. */
function inOrder(docs, ids) {
  if (!ids?.length) return [...docs].sort(byDue);
  const want = [...new Set(ids)];
  if (docs.length !== want.length) throw ApiError.badRequest('Choose open bills of this party only');
  return want.map((id) => docs.find((d) => String(d._id) === id));
}

/** Splits `amount` over `docs`: [{ doc, take }] and what is left. */
function split(amount, docs, dueOf) {
  let left = amount;
  const parts = [];
  for (const doc of docs) {
    if (left <= 0) break;
    const take = Math.min(left, dueOf(doc));
    if (take > 0) { parts.push({ doc, take }); left -= take; }
  }
  return { parts, left };
}

const spreadNote = (input, n) => [input.note, n > 1 ? `Part of one payment of ${rs(input.amount)} over ${n} bills` : null].filter(Boolean).join(' · ') || undefined;

/**
 * `fromCheck` (modules/payproof, set by the server, never from a request body): a payment a partner
 * reported and the company now verifies; its check gets these receipts, and its proof and reference stand.
 */
export async function receiveAcross(ctx, customerId, input, { fromCheck, decisionNote } = {}) {
  const c = await findScoped(Customer, ctx, customerId);
  const prep = fromCheck ? null : await prepareCheck(ctx, { mode: input.mode || 'Cash', reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, partyId: c._id });
  const out = await withTxn(async (session) => {
    const f = { tenantId: ctx.tenantId, customerId: c._id, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } };
    if (input.docIds?.length) f._id = { $in: input.docIds.map(assertId) };
    const docs = inOrder(await BillingDoc.find(f).session(session), input.docIds);
    const { parts, left } = split(input.amount, docs, invoiceDue);
    const account = await resolveAccount(ctx, { accountId: input.accountId, mode: input.mode || 'Cash' }, session);
    const base = { tenantId: ctx.tenantId, customerId: c._id, mode: input.mode || 'Cash', reference: input.reference, receivedAt: input.date || new Date(), receivedBy: ctx.userId, accountId: account?._id || null, note: spreadNote(input, parts.length + (left > 0 ? 1 : 0)) };
    const rows = [...parts.map((p) => ({ ...base, docId: p.doc._id, amount: p.take })), ...(left > 0 ? [{ ...base, amount: left }] : [])];
    const payments = await Payment.create(rows, { session, ordered: true });
    for (const p of parts) { p.doc.amountPaid += p.take; p.doc.status = invoiceStatus(p.doc); await p.doc.save({ session }); }
    const check = await saveCheck(ctx, prep, { kind: 'receipt', paymentIds: payments.map((x) => x._id), customerId: c._id, partyName: c.name, amount: input.amount, paidAt: base.receivedAt, note: input.note, docIds: parts.map((p) => p.doc._id), fromCheck, decisionNote }, session);
    return { payments, parts, left, check };
  });
  await audit(ctx, 'payment.spread', { entity: 'Customer', entityId: c._id, summary: `Received ${rs(input.amount)} from ${c.name} over ${out.parts.length} invoice${out.parts.length === 1 ? '' : 's'}${out.left > 0 ? ` (${rs(out.left)} on account)` : ''}` });
  for (const p of out.payments) emitEvent('payment.recorded', ctx, { paymentId: String(p._id), docId: p.docId ? String(p.docId) : null, customerId: String(p.customerId), amount: p.amount });
  await tellCustomerOfPayment(ctx, c._id, input.amount, out.parts.map((p) => p.doc.number).join(', ') || null);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return {
    amount: input.amount, onAccount: out.left, check: { id: String(out.check._id), state: out.check.state },
    invoices: out.parts.map((p) => ({ id: String(p.doc._id), number: p.doc.number, paid: p.take, balance: invoiceDue(p.doc), status: p.doc.status })),
  };
}

export async function payAcross(ctx, vendorId, input) {
  const prep = await prepareCheck(ctx, { mode: input.mode || 'Bank transfer', reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, partyId: ctx.tenantId });
  const out = await withTxn(async (session) => {
    const vendor = await Vendor.findOne({ tenantId: ctx.tenantId, _id: assertId(vendorId) }).session(session);
    if (!vendor) throw ApiError.notFound('Vendor not found');
    const f = { tenantId: ctx.tenantId, vendorId: vendor._id, status: { $in: ['Unpaid', 'Partially Paid'] } };
    if (input.docIds?.length) f._id = { $in: input.docIds.map(assertId) };
    const bills = inOrder(await Purchase.find(f).session(session), input.docIds);
    const { parts, left } = split(input.amount, bills, billDue);
    const account = await resolveAccount(ctx, { accountId: input.accountId, mode: input.mode || 'Bank transfer' }, session);
    const base = { tenantId: ctx.tenantId, vendorId: vendor._id, mode: input.mode || 'Bank transfer', reference: input.reference, paidAt: input.date || new Date(), paidBy: ctx.userId, accountId: account?._id || null, note: spreadNote(input, parts.length + (left > 0 ? 1 : 0)) };
    // A payment against a bill belongs to the bill's branch.
    const rows = [...parts.map((p) => ({ ...base, purchaseId: p.doc._id, amount: p.take, ...(p.doc.branchId ? { branchId: p.doc.branchId } : {}) })), ...(left > 0 ? [{ ...base, amount: left }] : [])];
    const payments = await VendorPayment.create(rows, { session, ordered: true });
    for (const p of parts) { p.doc.amountPaid += p.take; p.doc.status = billStatus(p.doc); await p.doc.save({ session }); }
    const check = await saveCheck(ctx, prep, { kind: 'vendor', paymentIds: payments.map((x) => x._id), vendorId: vendor._id, partyName: vendor.name, amount: input.amount, paidAt: base.paidAt, note: input.note }, session);
    return { vendor, payments, parts, left, check };
  });
  await audit(ctx, 'purchase.pay_spread', { entity: 'Vendor', entityId: out.vendor._id, summary: `Paid ${out.vendor.name} ${rs(input.amount)} over ${out.parts.length} bill${out.parts.length === 1 ? '' : 's'}${out.left > 0 ? ` (${rs(out.left)} on account)` : ''}` });
  await tellVendorOfPayments(ctx, out.vendor._id, out.payments);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return {
    amount: input.amount, onAccount: out.left, check: { id: String(out.check._id), state: out.check.state },
    bills: out.parts.map((p) => ({ id: String(p.doc._id), number: p.doc.number, billNo: p.doc.billNo || '', paid: p.take, balance: billDue(p.doc), status: p.doc.status })),
  };
}
