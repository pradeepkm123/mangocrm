import mongoose from 'mongoose';
import { Customer, Lead, Service, BillingDoc, Payment, Task, AuditLog } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { escapeRegex, parsePaging, parseSort, pageMeta } from '../utils/query.js';
import { assertId, can } from '../middleware/auth.js';
import { findScoped, toCsv } from './helpers.js';
import { openableIds } from './openable.js';
import { audit, diff } from './audit.service.js';
import { emitToTenant } from '../realtime/socket.js';

function filterFor(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    f.$or = [{ name: rx }, { company: rx }, { phone: rx }, { email: rx }, { city: rx }, { gstin: rx }];
  }
  if (q.tag) f.tags = q.tag;
  return f;
}

export async function list(ctx, q) {
  const paging = parsePaging(q);
  const filter = filterFor(ctx, q);
  const sort = parseSort(q.sort, ['name', 'createdAt', 'updatedAt'], { updatedAt: -1 });
  const [items, total] = await Promise.all([Customer.find(filter).sort(sort).skip(paging.skip).limit(paging.limit).select('-notes'), Customer.countDocuments(filter)]);
  // Attach open ticket counts and balances in one aggregation each (no N+1).
  const ids = items.map((c) => c._id);
  const [tickets, dues] = await Promise.all([
    Service.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, customerId: { $in: ids } } }, { $group: { _id: '$customerId', n: { $sum: 1 } } }]),
    BillingDoc.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, customerId: { $in: ids }, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } } },
      { $group: { _id: '$customerId', due: { $sum: { $subtract: ['$totals.grandTotal', '$amountPaid'] } } } },
    ]),
  ]);
  const tMap = new Map(tickets.map((t) => [String(t._id), t.n]));
  const dMap = new Map(dues.map((d) => [String(d._id), d.due]));
  const data = items.map((c) => ({ ...c.toJSON(), tickets: tMap.get(String(c._id)) || 0, due: dMap.get(String(c._id)) || 0 }));
  return { data, meta: pageMeta(total, paging) };
}

export async function picker(ctx, q) {
  const rx = q ? new RegExp(escapeRegex(q), 'i') : null;
  const items = await Customer.find({ tenantId: ctx.tenantId, ...(rx ? { $or: [{ name: rx }, { phone: rx }, { company: rx }, { address: rx }, { city: rx }] } : {}) })
    .sort({ updatedAt: -1 }).limit(30).select('name company phone email gstin address city state branchId createdAt');
  // Each customer's ticket count (and how many are open), for the new-ticket form's customer list.
  const counts = await Service.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, customerId: { $in: items.map((c) => c._id) } } },
    { $group: { _id: '$customerId', n: { $sum: 1 }, open: { $sum: { $cond: [{ $in: ['$status', ['Resolved', 'Cancelled']] }, 0, 1] } } } },
  ]);
  const by = new Map(counts.map((t) => [String(t._id), t]));
  return items.map((c) => ({ ...c.toJSON(), tickets: by.get(String(c._id))?.n || 0, openTickets: by.get(String(c._id))?.open || 0 }));
}

export async function get(ctx, id) { return findScoped(Customer, ctx, id); }

/** Customer 360° — everything related to this customer, each query tenant-scoped. */
export async function full(ctx, id) {
  const c = await findScoped(Customer, ctx, id);
  const t = { tenantId: ctx.tenantId, customerId: c._id };
  const [leads, services, docs, payments, tasks] = await Promise.all([
    can(ctx, 'leads.view') ? Lead.find({ tenantId: ctx.tenantId, $or: [{ customerId: c._id }, ...(c.phone ? [{ phone: c.phone }] : [])] }).sort({ createdAt: -1 }).limit(50).select('leadNo firstName lastName stage value createdAt') : [],
    can(ctx, 'services.view') ? Service.find(t).sort({ createdAt: -1 }).limit(100).populate({ path: 'technicianId', select: 'name' }).select('-notes -history') : [],
    can(ctx, 'billing.view') ? BillingDoc.find(t).sort({ date: -1 }).limit(100).select('type number date status totals amountPaid') : [],
    can(ctx, 'payments.view') || can(ctx, 'billing.view') ? Payment.find(t).sort({ receivedAt: -1 }).limit(100) : [],
    Task.find({ tenantId: ctx.tenantId, 'related.kind': 'customer', 'related.id': c._id }).sort({ date: -1 }).limit(50),
  ]);
  // Activity timeline: audit entries for the customer and every related ticket / document / lead.
  const relatedIds = [c._id, ...services.map((x) => x._id), ...docs.map((x) => x._id), ...leads.map((x) => x._id)];
  const timeline = await AuditLog.find({ tenantId: ctx.tenantId, entityId: { $in: relatedIds } }).sort({ createdAt: -1 }).limit(100);
  const invoices = docs.filter((d) => d.type === 'invoice' && !['Cancelled', 'Draft'].includes(d.status));
  const billed = invoices.reduce((a, d) => a + (d.totals?.grandTotal || 0), 0);
  const paid = payments.reduce((a, p) => a + p.amount, 0);
  const outstanding = invoices.reduce((a, d) => a + Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0)), 0);
  // Every lead, ticket and bill of the customer is listed; one this login may not open (another person's, another crew's, or outside its plan) is marked, so it is not linked.
  const [openLeads, openServices, openDocs] = await Promise.all([openableIds(ctx, 'lead', leads.map((l) => l._id)), openableIds(ctx, 'service', services.map((x) => x._id)), openableIds(ctx, 'doc', docs.map((d) => d._id))]);
  const marked = (rows, open) => rows.map((x) => (open.has(String(x._id)) ? x : { ...x.toJSON(), open: false }));
  return { customer: c, leads: marked(leads, openLeads), services: marked(services, openServices), docs: marked(docs, openDocs), payments, tasks, timeline, summary: { billed, paid, outstanding, tickets: services.length, openTickets: services.filter((s) => !['Resolved', 'Cancelled'].includes(s.status)).length } };
}

export async function create(ctx, data) {
  if (data.phone) {
    const dup = await Customer.findOne({ tenantId: ctx.tenantId, phone: data.phone }).select('name phone');
    if (dup) throw ApiError.conflict(`${dup.name} already uses this phone number`, { duplicates: [dup] });
  }
  const c = await Customer.create({ ...data, tenantId: ctx.tenantId, ownerId: data.ownerId || ctx.userId });
  await audit(ctx, 'customer.create', { entity: 'Customer', entityId: c._id, summary: `Created customer ${c.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'customer' });
  return c;
}

export async function update(ctx, id, data) {
  const c = await findScoped(Customer, ctx, id);
  const before = c.toObject();
  if (data.phone && data.phone !== c.phone) {
    const dup = await Customer.findOne({ tenantId: ctx.tenantId, phone: data.phone, _id: { $ne: c._id } }).select('name');
    if (dup) throw ApiError.conflict(`${dup.name} already uses this phone number`);
  }
  Object.assign(c, data);
  await c.save();
  const changes = diff(before, c.toObject(), ['name', 'company', 'phone', 'email', 'gstin', 'address', 'city', 'pincode', 'state']);
  if (changes) await audit(ctx, 'customer.update', { entity: 'Customer', entityId: c._id, summary: `Updated customer ${c.name}`, changes });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'customer' });
  return c;
}

export async function remove(ctx, id) {
  const c = await findScoped(Customer, ctx, id);
  const open = await Service.countDocuments({ tenantId: ctx.tenantId, customerId: c._id, status: { $nin: ['Resolved', 'Cancelled'] } });
  if (open) throw ApiError.conflict(`This customer has ${open} open service ticket(s). Close them first.`);
  c.deletedAt = new Date(); c.deletedBy = ctx.userId;
  await c.save();
  await audit(ctx, 'customer.delete', { entity: 'Customer', entityId: c._id, summary: `Archived customer ${c.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'customer' });
}

/** Merge `sourceId` into `id`: re-point every related record, union tags/notes, archive the source. */
export async function merge(ctx, id, sourceId) {
  if (String(id) === String(sourceId)) throw ApiError.badRequest('Choose a different customer to merge');
  const session = await mongoose.startSession();
  let target;
  try {
    await session.withTransaction(async () => {
      target = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).session(session);
      const source = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(sourceId) }).session(session);
      if (!target || !source) throw ApiError.notFound('Customer not found');
      const f = { tenantId: ctx.tenantId, customerId: source._id };
      const set = { $set: { customerId: target._id } };
      await Promise.all([Service.updateMany(f, set, { session }), BillingDoc.updateMany(f, set, { session }), Payment.updateMany(f, set, { session }), Lead.updateMany(f, set, { session })]);
      for (const k of ['company', 'email', 'phone', 'whatsapp', 'gstin', 'address', 'city', 'state']) if (!target[k] && source[k]) target[k] = source[k];
      target.tags = [...new Set([...(target.tags || []), ...(source.tags || [])])];
      target.notes.push(...source.notes.map((n) => ({ text: n.text, by: n.by, byName: n.byName, at: n.at })));
      source.deletedAt = new Date(); source.deletedBy = ctx.userId;
      await source.save({ session });
      await target.save({ session });
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'customer.merge', { entity: 'Customer', entityId: target._id, summary: `Merged customer ${sourceId} into ${target.name}` });
  return target;
}

export async function addNote(ctx, id, text) {
  const c = await findScoped(Customer, ctx, id);
  c.notes.push({ text, by: ctx.userId, byName: ctx.userName });
  await c.save();
  return c.notes.at(-1);
}

export async function exportCsv(ctx, q) {
  const rows = await Customer.find(filterFor(ctx, q)).sort({ name: 1 }).limit(50000);
  await audit(ctx, 'customer.export', { entity: 'Customer', summary: `Exported ${rows.length} customers` });
  return toCsv(rows, [
    { label: 'Name', get: (c) => c.name }, { label: 'Company', get: (c) => c.company }, { label: 'Phone', get: (c) => c.phone },
    { label: 'Email', get: (c) => c.email }, { label: 'GSTIN', get: (c) => c.gstin }, { label: 'Address', get: (c) => c.address },
    { label: 'City', get: (c) => c.city }, { label: 'Pincode', get: (c) => c.pincode }, { label: 'State', get: (c) => c.state }, { label: 'Tags', get: (c) => (c.tags || []).join('; ') },
  ]);
}
