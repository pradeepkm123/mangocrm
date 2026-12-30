import { BillingDoc, Customer, Payment } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { audit, diff } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { BillingProfile, Purchase, Vendor, VendorPayment } from './model.js';
import { customerBalances, vendorBalances, LEDGER_PAYMENT } from './balances.js';
import { ymdBounds } from './util.js';
import { TradePartner } from '../partners/model.js';
import { noteCreditChange } from '../finance/history.js';

// ---------------- Vendors ----------------
export async function listVendors(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); f.$or = [{ name: rx }, { company: rx }, { phone: rx }, { gstin: rx }, { city: rx }]; }
  if (q.status === 'active') f.active = true;
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const [rows, total] = await Promise.all([Vendor.find(f).sort({ name: 1 }).skip(paging.skip).limit(paging.limit), Vendor.countDocuments(f)]);
  const bal = await vendorBalances(ctx, rows.map((v) => v._id));
  const data = rows.map((v) => ({ ...v.toJSON(), ...(bal.get(String(v._id)) || { purchased: 0, paid: 0, balance: v.openingBalance || 0, bills: 0 }) }));
  const all = await vendorBalances(ctx);
  const payable = [...all.values()].reduce((a, r) => a + Math.max(0, r.balance), 0);
  return { data, meta: { ...pageMeta(total, paging), payable } };
}

export async function getVendor(ctx, id) {
  const v = await findScoped(Vendor, ctx, id);
  const bal = (await vendorBalances(ctx, [v._id])).get(String(v._id));
  return { ...v.toJSON(), ...bal };
}

export async function createVendor(ctx, data) {
  if (data.gstin) {
    const dup = await Vendor.findOne({ tenantId: ctx.tenantId, gstin: data.gstin }).select('name');
    if (dup) throw ApiError.conflict(`${dup.name} already uses this GSTIN`);
  }
  const v = await Vendor.create({ ...data, tenantId: ctx.tenantId });
  await audit(ctx, 'vendor.create', { entity: 'Vendor', entityId: v._id, summary: `Added vendor ${v.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return v;
}

export async function updateVendor(ctx, id, data) {
  const v = await findScoped(Vendor, ctx, id);
  // A vendor with portal access decides the credit it gives: its limit changes only through a
  // request it approves (docs/VENDOR_SCM_PLAN.md, decision 3).
  if (data.creditLimit !== undefined && data.creditLimit !== (v.creditLimit || 0) && await TradePartner.exists({ tenantId: ctx.tenantId, vendorId: v._id, status: 'active' })) {
    throw ApiError.conflict(`${v.name} has portal access: ask for a new credit limit (Request credit limit increase) and ${v.name} approves it`, { fieldErrors: { creditLimit: 'Changed only when the vendor approves' } });
  }
  const before = v.toObject();
  Object.assign(v, data);
  await v.save();
  // The vendor's credit to the company: its history (finance/history.js).
  await noteCreditChange(ctx, { kind: 'vendor', vendorId: v._id, from: { limit: before.creditLimit, days: before.creditDays }, to: { limit: v.creditLimit, days: v.creditDays }, why: 'edit' });
  await audit(ctx, 'vendor.update', { entity: 'Vendor', entityId: v._id, summary: `Updated vendor ${v.name}`, changes: diff(before, v, ['name', 'gstin', 'state', 'phone', 'openingBalance', 'creditDays', 'creditLimit', 'warrantyMonths', 'active']) });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return v;
}

export async function removeVendor(ctx, id) {
  const v = await findScoped(Vendor, ctx, id);
  const open = await Purchase.countDocuments({ tenantId: ctx.tenantId, vendorId: v._id, status: { $in: ['Unpaid', 'Partially Paid'] } });
  if (open) throw ApiError.conflict(`${v.name} has ${open} unpaid purchase bill${open === 1 ? '' : 's'}. Settle or cancel them first.`);
  v.deletedAt = new Date(); v.deletedBy = ctx.userId;
  await v.save();
  await audit(ctx, 'vendor.delete', { entity: 'Vendor', entityId: v._id, summary: `Archived vendor ${v.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
}

// ---------------- Customers (billing view) ----------------
export async function listCustomers(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); f.$or = [{ name: rx }, { company: rx }, { phone: rx }, { gstin: rx }, { city: rx }]; }
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  if (q.status === 'due') {
    // Only customers who owe money: balances first, then page over them.
    const all = await customerBalances(ctx);
    const owing = [...all.entries()].filter(([, r]) => r.balance > 0).sort((a, b) => b[1].balance - a[1].balance).map(([k]) => assertId(k));
    f._id = { $in: owing };
  }
  const [rows, total] = await Promise.all([Customer.find(f).sort({ name: 1 }).skip(paging.skip).limit(paging.limit).select('name company phone email gstin city state'), Customer.countDocuments(f)]);
  const bal = await customerBalances(ctx, rows.map((c) => c._id));
  const empty = { opening: 0, billed: 0, invoices: 0, credited: 0, received: 0, balance: 0, creditLimit: 0, creditDays: 0 };
  const data = rows.map((c) => ({ ...c.toJSON(), ...(bal.get(String(c._id)) || empty) }));
  const all = q.status === 'due' ? null : await customerBalances(ctx);
  const receivable = all ? [...all.values()].reduce((a, r) => a + Math.max(0, r.balance), 0) : undefined;
  return { data, meta: { ...pageMeta(total, paging), receivable } };
}

export async function getProfile(ctx, customerId) {
  const c = await findScoped(Customer, ctx, customerId);
  const p = await BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: c._id });
  return { customerId: String(c._id), openingBalance: p?.openingBalance || 0, creditLimit: p?.creditLimit || 0, creditDays: p?.creditDays || 0, blockOverdue: p?.blockOverdue ?? null };
}

export async function setProfile(ctx, customerId, input) {
  const { reason, ...data } = input;
  const c = await findScoped(Customer, ctx, customerId);
  const was = await BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: c._id }).select('creditLimit creditDays').lean();
  const p = await BillingProfile.findOneAndUpdate({ tenantId: ctx.tenantId, customerId: c._id }, { $set: data }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
  // A change of the credit limit or days goes in the account's history (finance/history.js), with
  // the partner whose account it is when the customer is a distributor or dealer.
  if ((was?.creditLimit || 0) !== (p.creditLimit || 0) || (was?.creditDays || 0) !== (p.creditDays || 0)) {
    const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, customerId: c._id }).select('_id').lean();
    await noteCreditChange(ctx, { kind: 'company', customerId: c._id, partnerId: tp?._id || null, from: { limit: was?.creditLimit, days: was?.creditDays }, to: { limit: p.creditLimit, days: p.creditDays }, why: 'edit', note: reason });
  }
  const rule = p.blockOverdue == null ? '' : p.blockOverdue ? ', overdue invoices stop new credit' : ', overdue invoices do not stop new credit';
  await audit(ctx, 'customer.credit', { entity: 'Customer', entityId: c._id, summary: `Updated billing terms of ${c.name} (limit ₹${((p.creditLimit || 0) / 100).toLocaleString('en-IN')}, ${p.creditDays || 0} days${rule})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return { customerId: String(c._id), openingBalance: p.openingBalance, creditLimit: p.creditLimit, creditDays: p.creditDays, blockOverdue: p.blockOverdue ?? null };
}

// ---------------- Ledgers ----------------
function running(opening, rows) {
  let bal = opening;
  rows.sort((a, b) => new Date(a.date) - new Date(b.date) || a.order - b.order);
  for (const r of rows) { bal += r.debit - r.credit; r.balance = bal; delete r.order; }
  return bal;
}

/** Customer statement: debit = invoices, credit = credit notes and payments; balance = what they owe. */
export async function customerLedger(ctx, customerId, q = {}) {
  const c = await findScoped(Customer, ctx, customerId);
  const { from, to, fromYmd, toYmd } = ymdBounds(q, { defaultFrom: null });
  const before = from ? (await customerBalances(ctx, [c._id], { before: from })).get(String(c._id)) : null;
  const profile = await BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: c._id });
  const opening = before ? before.balance : profile?.openingBalance || 0;
  const t = { tenantId: ctx.tenantId, customerId: c._id };
  const dr = { ...(from ? { $gte: from } : {}), $lt: to };
  const [docs, pays] = await Promise.all([
    BillingDoc.find({ ...t, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: dr }).select('type number date totals.grandTotal againstDocId dueDate'),
    Payment.find({ ...t, ...LEDGER_PAYMENT, receivedAt: dr }).populate({ path: 'docId', select: 'number' }).select('amount mode reference receivedAt docId'),
  ]);
  const rows = [
    ...docs.map((d) => ({ date: d.date, order: d.type === 'invoice' ? 0 : 1, kind: d.type, ref: d.number, refId: String(d._id), note: d.type === 'invoice' && d.dueDate ? `Due ${d.dueDate.toISOString().slice(0, 10)}` : '', debit: d.type === 'invoice' ? d.totals.grandTotal : 0, credit: d.type === 'credit_note' ? d.totals.grandTotal : 0 })),
    ...pays.map((p) => ({ date: p.receivedAt, order: 2, kind: 'payment', ref: p.docId?.number ? `Payment · ${p.docId.number}` : 'Payment on account', refId: p.docId ? String(p.docId._id) : null, note: [p.mode, p.reference].filter(Boolean).join(' · '), debit: 0, credit: p.amount })),
  ];
  const closing = running(opening, rows);
  return {
    party: { id: String(c._id), name: c.name, company: c.company, phone: c.phone, gstin: c.gstin, address: c.address, state: c.state, kind: 'customer' },
    from: fromYmd, to: toYmd, opening, rows, closing,
    totals: { debit: rows.reduce((a, r) => a + r.debit, 0), credit: rows.reduce((a, r) => a + r.credit, 0) },
  };
}

/** Vendor statement: credit = purchase bills (we owe), debit = payments made; balance = what we owe. */
export async function vendorLedger(ctx, vendorId, q = {}) {
  const v = await findScoped(Vendor, ctx, vendorId);
  const { from, to, fromYmd, toYmd } = ymdBounds(q, { defaultFrom: null });
  const before = from ? (await vendorBalances(ctx, [v._id], { before: from })).get(String(v._id)) : null;
  const opening = before ? before.balance : v.openingBalance || 0;
  const t = { tenantId: ctx.tenantId, vendorId: v._id };
  const dr = { ...(from ? { $gte: from } : {}), $lt: to };
  const [bills, pays] = await Promise.all([
    Purchase.find({ ...t, status: { $ne: 'Cancelled' }, date: dr }).select('number billNo date totals.grandTotal'),
    VendorPayment.find({ ...t, paidAt: dr }).populate({ path: 'purchaseId', select: 'number billNo' }).select('amount mode reference paidAt purchaseId kind'),
  ]);
  // For a vendor statement the balance runs as payable: bills add, payments (and approved debit or credit notes) subtract.
  const payRef = (p) => (p.kind === 'note'
    ? `${p.mode} ${p.reference || ''}${p.purchaseId ? ` · ${p.purchaseId.number}` : ' on account'}`
    : p.purchaseId ? `Payment · ${p.purchaseId.number}` : 'Payment on account');
  const rows = [
    ...bills.map((b) => ({ date: b.date, order: 0, kind: 'purchase', ref: b.billNo ? `${b.number} · bill ${b.billNo}` : b.number, refId: String(b._id), note: '', debit: b.totals.grandTotal, credit: 0 })),
    ...pays.map((p) => ({ date: p.paidAt, order: 1, kind: p.kind === 'note' ? 'note' : 'payment', ref: payRef(p), refId: p.purchaseId ? String(p.purchaseId._id) : null, note: p.kind === 'note' ? '' : [p.mode, p.reference].filter(Boolean).join(' · '), debit: 0, credit: p.amount })),
  ];
  const closing = running(opening, rows);
  return {
    party: { id: String(v._id), name: v.name, company: v.company, phone: v.phone, gstin: v.gstin, address: v.address, state: v.state, kind: 'vendor' },
    from: fromYmd, to: toYmd, opening, rows, closing,
    totals: { debit: rows.reduce((a, r) => a + r.debit, 0), credit: rows.reduce((a, r) => a + r.credit, 0) },
  };
}
