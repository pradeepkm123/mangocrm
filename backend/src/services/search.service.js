import { Lead, Customer, Service, BillingDoc, Product, Task } from '../models/index.js';
import { escapeRegex } from '../utils/query.js';
import { can, hasFeature, scopeFilter } from '../middleware/auth.js';

/**
 * Global search. Each source is queried only if the caller has its view permission, always with
 * the caller's tenantId and record scope, so results can never include another tenant's data.
 */
export async function search(ctx, q) {
  const term = String(q || '').trim();
  if (term.length < 2) return [];
  const rx = new RegExp(escapeRegex(term), 'i');
  const num = /^\d+$/.test(term) ? Number(term) : null;
  const t = { tenantId: ctx.tenantId };
  const tasks = [];

  if (can(ctx, 'leads.view') && hasFeature(ctx, 'leads')) tasks.push(Lead.find({ ...t, $and: [scopeFilter(ctx, ['assigneeId', 'ownerId']), { $or: [{ firstName: rx }, { lastName: rx }, { company: rx }, { phone: rx }, { email: rx }, ...(num ? [{ leadNo: num }] : [])] }] })
    .limit(6).select('leadNo firstName lastName company phone stage')
    .then((r) => r.map((l) => ({ kind: 'lead', id: String(l._id), title: [l.firstName, l.lastName].filter(Boolean).join(' '), sub: [`#${l.leadNo}`, l.company, l.phone, l.stage].filter(Boolean).join(' · '), link: `/leads/${l._id}` }))));
  if (can(ctx, 'customers.view')) tasks.push(Customer.find({ ...t, $or: [{ name: rx }, { company: rx }, { phone: rx }, { email: rx }, { gstin: rx }] })
    .limit(6).select('name company phone')
    .then((r) => r.map((c) => ({ kind: 'customer', id: String(c._id), title: c.name, sub: [c.company, c.phone].filter(Boolean).join(' · '), link: `/customers/${c._id}` }))));
  if (can(ctx, 'services.view') && hasFeature(ctx, 'service')) tasks.push(Service.find({ ...t, $and: [scopeFilter(ctx, ['technicianId', 'helperId', 'createdBy']), { $or: [{ issueType: rx }, { description: rx }, ...(num ? [{ ticketNo: num }] : [])] }] })
    .limit(6).select('ticketNo issueType status kind').populate({ path: 'customerId', select: 'name' })
    .then((r) => r.map((s) => ({ kind: 'service', id: String(s._id), title: `#${s.ticketNo} ${s.customerId?.name || ''}`, sub: [s.kind, s.issueType, s.status].filter(Boolean).join(' · '), link: `/services/${s._id}` }))));
  if (can(ctx, 'billing.view') && hasFeature(ctx, 'billing')) tasks.push(BillingDoc.find({ ...t, $or: [{ number: rx }, { 'customerSnapshot.name': rx }] })
    .limit(6).select('number type customerSnapshot.name status')
    .then((r) => r.map((d) => ({ kind: 'document', id: String(d._id), title: d.number, sub: [d.type.replace('_', ' '), d.customerSnapshot?.name, d.status].filter(Boolean).join(' · '), link: `/billing/${d._id}`, docType: d.type }))));
  if (can(ctx, 'products.view') && can(ctx, 'billing.view') && hasFeature(ctx, 'billing')) tasks.push(Product.find({ ...t, $or: [{ name: rx }, { sku: rx }] })
    .limit(4).select('name sku price')
    .then((r) => r.map((p) => ({ kind: 'product', id: String(p._id), title: p.name, sub: p.sku || '', link: `/billing?tab=products&q=${encodeURIComponent(p.name)}` }))));
  if (can(ctx, 'tasks.view')) tasks.push(Task.find({ ...t, ...scopeFilter(ctx, ['assigneeId', 'createdBy']), title: rx })
    .limit(4).select('title date done')
    .then((r) => r.map((k) => ({ kind: 'task', id: String(k._id), title: k.title, sub: `${k.date}${k.done ? ' · done' : ''}`, link: `/todo?date=${k.date}` }))));

  return (await Promise.all(tasks)).flat();
}
