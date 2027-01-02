import { BillingDoc, Payment, Customer } from '../../models/index.js';
import { branchValue } from '../../models/plugins.js';
import { BillingProfile, Purchase, Vendor, VendorPayment } from './model.js';

/**
 * Customer and vendor balances, computed from the documents (never stored twice).
 *
 * Customer (receivable) = opening balance + issued invoices − issued credit notes − payments
 *   received against invoices or on account. Payments for service tickets that have no invoice
 *   belong to the service desk and are not part of the billing ledger.
 * Vendor (payable) = opening balance + purchase bills − payments made.
 */
export const LEDGER_PAYMENT = { $or: [{ docId: { $ne: null } }, { serviceId: null }] };
const ACTIVE_SALES = { type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] } };

/** While one branch is viewed: the ids of its customers (for summaries of what customers owe); null = all. */
export async function branchCustomerIds(ctx) {
  const v = branchValue();
  return v ? Customer.distinct('_id', { tenantId: ctx.tenantId, deletedAt: null, branchId: v }) : null;
}

export async function customerBalances(ctx, customerIds = null, { before } = {}) {
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const ids = customerIds ? { customerId: { $in: customerIds } } : {};
  const [docs, pays, profiles] = await Promise.all([
    BillingDoc.aggregate([
      { $match: { ...t, ...ids, ...ACTIVE_SALES, ...(before ? { date: { $lt: before } } : {}) } },
      { $group: { _id: { c: '$customerId', t: '$type' }, total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } },
    ]),
    Payment.aggregate([
      { $match: { ...t, ...ids, ...LEDGER_PAYMENT, ...(before ? { receivedAt: { $lt: before } } : {}) } },
      { $group: { _id: '$customerId', total: { $sum: '$amount' } } },
    ]),
    BillingProfile.find({ tenantId: ctx.tenantId, ...ids }).select('customerId openingBalance creditLimit creditPeriod creditDays blockOverdue'),
  ]);
  const out = new Map();
  const row = (id) => {
    const k = String(id);
    if (!out.has(k)) out.set(k, { opening: 0, billed: 0, invoices: 0, credited: 0, received: 0, balance: 0, creditLimit: 0, creditPeriod: 'total', creditDays: 0, blockOverdue: null });
    return out.get(k);
  };
  for (const p of profiles) Object.assign(row(p.customerId), { opening: p.openingBalance || 0, creditLimit: p.creditLimit || 0, creditPeriod: p.creditPeriod || 'total', creditDays: p.creditDays || 0, blockOverdue: p.blockOverdue ?? null });
  for (const d of docs) {
    const r = row(d._id.c);
    if (d._id.t === 'invoice') { r.billed += d.total; r.invoices += d.n; } else r.credited += d.total;
  }
  for (const p of pays) row(p._id).received += p.total;
  for (const r of out.values()) r.balance = r.opening + r.billed - r.credited - r.received;
  return out;
}

export async function customerBalance(ctx, customerId) {
  const m = await customerBalances(ctx, [customerId]);
  return m.get(String(customerId)) || { opening: 0, billed: 0, invoices: 0, credited: 0, received: 0, balance: 0, creditLimit: 0, creditPeriod: 'total', creditDays: 0, blockOverdue: null };
}

/** Open invoices whose due date (plus grace days) has passed. */
export async function overdueInvoices(ctx, customerId, { graceDays = 0 } = {}) {
  const cutoff = new Date(Date.now() - graceDays * 864e5);
  return BillingDoc.find({ tenantId: ctx.tenantId, customerId, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: cutoff } })
    .select('number date dueDate totals amountPaid amountCredited').sort({ dueDate: 1 }).limit(50);
}

/**
 * What is overdue now on each of these customers, for every one at once: the open invoices whose due date has passed, as a count and
 * what is left on them (`{ n, amount }` by customer id). All of them, whichever branch is viewed and however many there are: the
 * figure Credit accounts and the partner lists both show, where `overdueInvoices` above lists the oldest 50 for a screen to read.
 */
export async function overdueByCustomer(ctx, customerIds, now = new Date()) {
  if (!customerIds?.length) return new Map();
  const rows = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, customerId: { $in: customerIds }, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: now } } },
    { $group: { _id: '$customerId', n: { $sum: 1 }, amount: { $sum: { $max: [0, { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $add: [{ $ifNull: ['$amountPaid', 0] }, { $ifNull: ['$amountCredited', 0] }] }] }] } } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), { n: r.n, amount: r.amount }]));
}

export async function vendorBalances(ctx, vendorIds = null, { before } = {}) {
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const ids = vendorIds ? { vendorId: { $in: vendorIds } } : {};
  const [bills, pays, vendors] = await Promise.all([
    Purchase.aggregate([
      { $match: { ...t, ...ids, status: { $ne: 'Cancelled' }, ...(before ? { date: { $lt: before } } : {}) } },
      { $group: { _id: '$vendorId', total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } },
    ]),
    VendorPayment.aggregate([
      { $match: { ...t, ...ids, ...(before ? { paidAt: { $lt: before } } : {}) } },
      // Money paid, and debit or credit notes (they settle bills but are not money), apart.
      { $group: { _id: { v: '$vendorId', note: { $eq: ['$kind', 'note'] } }, total: { $sum: '$amount' } } },
    ]),
    Vendor.find({ tenantId: ctx.tenantId, ...(vendorIds ? { _id: { $in: vendorIds } } : {}) }).select('openingBalance'),
  ]);
  const out = new Map();
  const row = (id) => {
    const k = String(id);
    // noteTotal is the debit and credit notes (not 'notes': the row is spread over the vendor, whose own notes text must stay).
    if (!out.has(k)) out.set(k, { opening: 0, purchased: 0, bills: 0, paid: 0, noteTotal: 0, balance: 0 });
    return out.get(k);
  };
  for (const v of vendors) row(v._id).opening = v.openingBalance || 0;
  for (const b of bills) Object.assign(row(b._id), { purchased: b.total, bills: b.n });
  for (const p of pays) row(p._id.v)[p._id.note ? 'noteTotal' : 'paid'] += p.total;
  for (const r of out.values()) r.balance = r.opening + r.purchased - r.paid - r.noteTotal;
  return out;
}
