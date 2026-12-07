import mongoose from 'mongoose';
import { BillingDoc, Product, Customer, Payment, Service, Tenant, nextSeq } from '../models/index.js';
import { DOC_PREFIX } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { computeTotals } from '../utils/money.js';
import { escapeRegex, parsePaging, pageMeta } from '../utils/query.js';
import { can, assertId } from '../middleware/auth.js';
import { findScoped, assertTenantRef, toCsv } from './helpers.js';
import { audit } from './audit.service.js';
import { emitToTenant } from '../realtime/socket.js';
import { emitEvent } from '../jobs/events.js';

// ---------------- Products ----------------
export async function listProducts(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); f.$or = [{ name: rx }, { sku: rx }, { category: rx }, { hsn: rx }]; }
  if (q.active === 'true') f.active = true;
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const [data, total] = await Promise.all([Product.find(f).sort({ name: 1 }).skip(paging.skip).limit(paging.limit), Product.countDocuments(f)]);
  return { data, meta: pageMeta(total, paging) };
}
export async function createProduct(ctx, data) {
  const p = await Product.create({ ...data, tenantId: ctx.tenantId });
  await audit(ctx, 'product.create', { entity: 'Product', entityId: p._id, summary: `Created product ${p.name}` });
  return p;
}
export async function updateProduct(ctx, id, data) {
  const p = await findScoped(Product, ctx, id);
  Object.assign(p, data);
  await p.save();
  await audit(ctx, 'product.update', { entity: 'Product', entityId: p._id, summary: `Updated product ${p.name}` });
  return p;
}
export async function removeProduct(ctx, id) {
  const p = await findScoped(Product, ctx, id);
  p.deletedAt = new Date(); p.deletedBy = ctx.userId;
  await p.save();
  await audit(ctx, 'product.delete', { entity: 'Product', entityId: p._id, summary: `Archived product ${p.name}` });
}

// ---------------- Documents ----------------
/** Indian financial year label, e.g. 2026-27 for any date from 1 Apr 2026 to 31 Mar 2027. */
export function fyLabel(d = new Date()) {
  const ist = new Date(d.getTime() + 330 * 6e4);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

async function buildDoc(ctx, input, existing) {
  const customer = await assertTenantRef(Customer, ctx, input.customerId ?? existing?.customerId, 'Customer');
  if (input.serviceId) await assertTenantRef(Service, ctx, input.serviceId, 'Service');
  const tenant = await Tenant.findById(ctx.tenantId);
  const items = input.items ?? existing.items.map((i) => i.toObject());
  // Validate product references belong to this tenant.
  const pids = items.map((i) => i.productId).filter(Boolean);
  if (pids.length) {
    const n = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: pids.map(assertId) } });
    if (n !== new Set(pids.map(String)).size) throw ApiError.badRequest('One or more products were not found');
  }
  const interState = input.interState ?? (customer.state && tenant.settings?.state
    ? customer.state.trim().toLowerCase() !== tenant.settings.state.trim().toLowerCase()
    : existing?.interState ?? false);
  const { lines, totals } = computeTotals(items, { interState, extraDiscount: input.extraDiscount ?? existing?.extraDiscount ?? 0 });
  return {
    customer, interState, items: lines, totals,
    customerSnapshot: { name: customer.name, company: customer.company, gstin: customer.gstin, address: customer.address, state: customer.state, phone: customer.phone, email: customer.email },
    terms: input.terms ?? existing?.terms ?? tenant.settings?.invoiceTerms,
  };
}

function docFilter(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.type) f.type = { $in: String(q.type).split(',') };
  if (q.status) f.status = q.status;
  if (q.customerId) f.customerId = assertId(q.customerId);
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    f.$or = [{ number: rx }, { 'customerSnapshot.name': rx }, { 'customerSnapshot.company': rx }, { 'customerSnapshot.phone': rx }];
  }
  return f;
}

export async function listDocs(ctx, q) {
  const f = docFilter(ctx, q);
  const paging = parsePaging(q);
  const [data, total] = await Promise.all([BillingDoc.find(f).sort({ date: -1, seq: -1 }).skip(paging.skip).limit(paging.limit).select('-items'), BillingDoc.countDocuments(f)]);
  return { data, meta: pageMeta(total, paging) };
}

export async function docCounts(ctx) {
  const rows = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null } },
    { $group: { _id: '$type', n: { $sum: 1 }, total: { $sum: '$totals.grandTotal' }, paid: { $sum: '$amountPaid' } } },
  ]);
  return Object.fromEntries(rows.map((r) => [r._id, { n: r.n, total: r.total, paid: r.paid }]));
}

export async function getDoc(ctx, id) {
  const d = await findScoped(BillingDoc, ctx, id);
  const payments = d.type === 'invoice' ? await Payment.find({ tenantId: ctx.tenantId, docId: d._id }).sort({ receivedAt: -1 }) : [];
  return { ...d.toJSON(), payments };
}

export async function createDoc(ctx, input) {
  const built = await buildDoc(ctx, input);
  const fy = fyLabel(input.date || new Date());
  const seq = await nextSeq(ctx.tenantId, `doc:${input.type}:${fy}`);
  const number = `${DOC_PREFIX[input.type]}/${fy}/${String(seq).padStart(4, '0')}`;
  const doc = await BillingDoc.create({
    ...input, ...built, customerId: built.customer._id, tenantId: ctx.tenantId, seq, number, createdBy: ctx.userId,
    status: input.type === 'invoice' ? 'Unpaid' : 'Draft',
  });
  await audit(ctx, 'billing.create', { entity: 'BillingDoc', entityId: doc._id, summary: `Created ${input.type.replace('_', ' ')} ${number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return doc;
}

export async function updateDoc(ctx, id, input) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (['Cancelled', 'Converted', 'Paid'].includes(doc.status) || doc.amountPaid > 0) throw ApiError.conflict(`A ${doc.status.toLowerCase()} document cannot be edited`);
  if (doc.status === 'Approved' && !can(ctx, 'billing.approve')) throw ApiError.forbidden('Approved documents can only be edited by an approver');
  const built = await buildDoc(ctx, input, doc);
  Object.assign(doc, input, { ...built, customerId: built.customer._id });
  if (doc.type === 'quotation' && doc.status === 'Approved') doc.status = 'Draft'; // edits require re-approval
  await doc.save();
  await audit(ctx, 'billing.update', { entity: 'BillingDoc', entityId: doc._id, summary: `Edited ${doc.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return doc;
}

export async function setDocStatus(ctx, id, { status }) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (['Approved', 'Rejected'].includes(status)) {
    if (doc.type !== 'quotation') throw ApiError.badRequest('Only quotations are approved');
    if (!can(ctx, 'billing.approve')) throw ApiError.forbidden('You cannot approve quotations');
    doc.approvedBy = ctx.userId; doc.approvedAt = new Date();
  }
  if (status === 'Cancelled' && doc.amountPaid > 0) throw ApiError.conflict('Remove the payments before cancelling this invoice');
  if (doc.status === 'Converted' || doc.status === 'Cancelled') throw ApiError.conflict(`Document is already ${doc.status.toLowerCase()}`);
  if (status === 'Sent' && doc.type === 'invoice') throw ApiError.badRequest('Invoices track payment status instead');
  const from = doc.status;
  doc.status = status;
  await doc.save();
  await audit(ctx, 'billing.status', { entity: 'BillingDoc', entityId: doc._id, summary: `${doc.number}: ${from} → ${status}` });
  if (status === 'Approved') emitEvent('quotation.approved', ctx, { docId: String(doc._id) });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return doc;
}

/** Convert a quotation/proforma into an invoice (or challan). Prevents double conversion. */
export async function convertDoc(ctx, id, { to }) {
  const src = await findScoped(BillingDoc, ctx, id);
  if (!['quotation', 'proforma'].includes(src.type)) throw ApiError.badRequest('Only quotations and proformas can be converted');
  if (src.status === 'Converted') throw ApiError.conflict('This document has already been converted');
  if (src.type === 'quotation' && to === 'invoice' && src.status !== 'Approved') throw ApiError.badRequest('Approve the quotation before invoicing it');
  const doc = await createDoc(ctx, {
    type: to, customerId: String(src.customerId), serviceId: src.serviceId ? String(src.serviceId) : undefined, leadId: src.leadId ? String(src.leadId) : undefined,
    items: src.items.map((i) => ({ productId: i.productId ? String(i.productId) : undefined, name: i.name, hsn: i.hsn, qty: i.qty, unit: i.unit, unitPrice: i.unitPrice, discountPct: i.discountPct, gstRate: i.gstRate })),
    extraDiscount: src.extraDiscount, notes: src.notes, terms: src.terms, interState: src.interState,
  });
  doc.sourceDocId = src._id;
  await doc.save();
  src.status = 'Converted';
  await src.save();
  await audit(ctx, 'billing.convert', { entity: 'BillingDoc', entityId: src._id, summary: `${src.number} converted to ${doc.number}` });
  return doc;
}

export async function removeDoc(ctx, id) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (doc.amountPaid > 0) throw ApiError.conflict('Documents with payments cannot be deleted');
  if (doc.type === 'invoice' && doc.status !== 'Cancelled') throw ApiError.conflict('Cancel the invoice before deleting it (invoice numbers must stay continuous)');
  doc.deletedAt = new Date(); doc.deletedBy = ctx.userId;
  await doc.save();
  await audit(ctx, 'billing.delete', { entity: 'BillingDoc', entityId: doc._id, summary: `Deleted ${doc.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

// ---------------- Payments ----------------
const invoiceStatus = (doc) => (doc.amountPaid <= 0 ? 'Unpaid' : doc.amountPaid >= doc.totals.grandTotal ? 'Paid' : 'Partially Paid');

/** Record a payment against an invoice and/or service ticket, atomically updating balances. */
export async function recordPayment(ctx, input) {
  const session = await mongoose.startSession();
  let payment;
  try {
    await session.withTransaction(async () => {
      let customerId = input.customerId ? assertId(input.customerId) : null;
      let doc = null, svc = null;
      if (input.docId) {
        doc = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(input.docId) }).session(session);
        if (!doc) throw ApiError.badRequest('Invoice not found');
        if (doc.type !== 'invoice') throw ApiError.badRequest('Payments can only be recorded against invoices');
        if (doc.status === 'Cancelled') throw ApiError.badRequest('This invoice is cancelled');
        const balance = doc.totals.grandTotal - doc.amountPaid;
        if (input.amount > balance) throw ApiError.badRequest(`Amount exceeds the balance of ₹${(balance / 100).toLocaleString('en-IN')}`);
        customerId = doc.customerId;
      }
      if (input.serviceId) {
        svc = await Service.findOne({ tenantId: ctx.tenantId, _id: assertId(input.serviceId) }).session(session);
        if (!svc) throw ApiError.badRequest('Service ticket not found');
        if (!doc) {
          const due = (svc.charges || 0) - (svc.discount || 0) - (svc.paid || 0);
          if (input.amount > due) throw ApiError.badRequest(`Amount exceeds the amount due of ₹${(due / 100).toLocaleString('en-IN')}`);
        }
        customerId = customerId || svc.customerId;
      }
      if (!customerId) throw ApiError.badRequest('Customer is required');
      const cust = await Customer.findOne({ tenantId: ctx.tenantId, _id: customerId }).session(session);
      if (!cust) throw ApiError.badRequest('Customer not found');
      [payment] = await Payment.create([{ ...input, tenantId: ctx.tenantId, customerId, docId: doc?._id, serviceId: svc?._id, receivedBy: ctx.userId }], { session });
      if (doc) { doc.amountPaid += input.amount; doc.status = invoiceStatus(doc); await doc.save({ session }); }
      if (svc) { svc.paid += input.amount; await svc.save({ session }); }
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'payment.create', { entity: 'Payment', entityId: payment._id, summary: `Received ₹${(payment.amount / 100).toLocaleString('en-IN')} (${payment.mode})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return payment;
}

export async function removePayment(ctx, id) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const p = await Payment.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).session(session);
      if (!p) throw ApiError.notFound('Payment not found');
      if (p.docId) {
        const doc = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: p.docId }).session(session);
        if (doc) { doc.amountPaid = Math.max(0, doc.amountPaid - p.amount); doc.status = invoiceStatus(doc); await doc.save({ session }); }
      }
      if (p.serviceId) {
        const s = await Service.findOne({ tenantId: ctx.tenantId, _id: p.serviceId }).session(session);
        if (s) { s.paid = Math.max(0, s.paid - p.amount); await s.save({ session }); }
      }
      p.deletedAt = new Date(); p.deletedBy = ctx.userId;
      await p.save({ session });
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'payment.delete', { entity: 'Payment', entityId: assertId(id), summary: 'Deleted a payment' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

export async function listPayments(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.from || q.to) f.receivedAt = { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lt: new Date(q.to) } : {}) };
  if (q.mode) f.mode = q.mode;
  const paging = parsePaging(q);
  const [data, total, sum] = await Promise.all([
    Payment.find(f).sort({ receivedAt: -1 }).skip(paging.skip).limit(paging.limit).populate([{ path: 'customerId', select: 'name phone' }, { path: 'docId', select: 'number' }, { path: 'serviceId', select: 'ticketNo' }, { path: 'receivedBy', select: 'name' }]),
    Payment.countDocuments(f),
    Payment.aggregate([{ $match: { ...f, deletedAt: null } }, { $group: { _id: '$mode', total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
  ]);
  return { data, meta: { ...pageMeta(total, paging), byMode: sum } };
}

export async function exportDocsCsv(ctx, q) {
  const all = await BillingDoc.find(docFilter(ctx, q)).sort({ date: 1, seq: 1 }).limit(50000).select('-items');
  await audit(ctx, 'billing.export', { entity: 'BillingDoc', summary: `Exported ${all.length} documents` });
  const r = (v) => ((v || 0) / 100).toFixed(2);
  return toCsv(all, [
    { label: 'Number', get: (d) => d.number }, { label: 'Type', get: (d) => d.type }, { label: 'Date', get: (d) => d.date?.toISOString().slice(0, 10) },
    { label: 'Customer', get: (d) => d.customerSnapshot?.name }, { label: 'GSTIN', get: (d) => d.customerSnapshot?.gstin }, { label: 'Status', get: (d) => d.status },
    { label: 'Taxable', get: (d) => r(d.totals?.taxable) }, { label: 'CGST', get: (d) => r(d.totals?.cgst) }, { label: 'SGST', get: (d) => r(d.totals?.sgst) },
    { label: 'IGST', get: (d) => r(d.totals?.igst) }, { label: 'Total', get: (d) => r(d.totals?.grandTotal) }, { label: 'Paid', get: (d) => r(d.amountPaid) },
  ]);
}
