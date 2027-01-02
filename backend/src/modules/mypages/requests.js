import { Customer } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { onEvent } from '../../jobs/events.js';
import * as services from '../../services/service.service.js';
import { me, page } from '../partners/common.js';
import { raiseClaim } from '../partners/warranty.js';
import { WarrantyClaim } from '../partners/model.js';
import { ServiceRequest, OPEN_REQUEST } from './model.js';
import { requestViews, notice } from './service.js';
import { openableIds } from '../../services/openable.js';

/**
 * End customers' service requests, as those who have them handle them: the dealer that sold the unit
 * (portal, Warranty › Customer requests) raises the warranty claim from one, or closes it itself; the
 * company's service team (Customer requests) opens a service ticket from one, or closes it. From
 * then on the claim's and the ticket's own steps tell the customer (the listeners at the end).
 */
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'customer-requests' });
const byName = (ctx) => (ctx.partner ? ctx.partner.name : ctx.tenantName);
const log = (r, state, text, ctx) => r.history.push({ at: new Date(), state, text, byName: ctx.partner ? `${ctx.userName} (${ctx.partner.name})` : ctx.userName });
const filterOf = (q) => (q.state === 'open' ? { state: { $in: OPEN_REQUEST } } : q.state ? { state: q.state } : {});

async function listOf(ctx, f, q) {
  const { skip, limit } = page(q);
  const filter = { tenantId: ctx.tenantId, ...f, ...filterOf(q) };
  const [rows, total] = await Promise.all([ServiceRequest.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), ServiceRequest.countDocuments(filter)]);
  // The request was read through the partner guard; its files and claim are read for it as the company.
  return { items: await asCompany(() => requestViews(ctx.tenantId, rows, { forCustomer: false })), total, page: q.page || 1, limit };
}

// ---------------------------------------------------------------- the dealer that sold the unit

export async function dealerRequests(ctx, q) {
  const p = me(ctx, 'dealer');
  return listOf(ctx, { dealerId: p.id }, q);
}

async function dealerRequest(ctx, id) {
  const p = me(ctx, 'dealer');
  const r = await ServiceRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id), dealerId: p.id });
  if (!r) throw ApiError.notFound('Request not found');
  return r;
}

/** The dealer raises its warranty claim from the request: the customer's words, name and phone go on it. */
export async function claimFromRequest(ctx, id, { note }) {
  const r = await dealerRequest(ctx, id);
  if (r.state !== 'open') throw ApiError.conflict(`This request is already ${r.state.replace('_', ' ')}`);
  const claim = await raiseClaim(ctx, {
    serial: r.serial,
    problem: [`${r.kind === 'replacement' ? 'Replacement' : 'Repair'} asked for by the customer (${r.number}): ${r.problem}`, note].filter(Boolean).join('\n').slice(0, 1000),
    customerName: r.contact?.name, customerPhone: r.contact?.phone,
  });
  const took = await ServiceRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id, state: 'open' }, {
    $set: { state: 'claim_raised', claimId: claim.id },
    $push: { history: { at: new Date(), state: 'claim_raised', text: `Warranty claim ${claim.number} raised`, byName: `${ctx.userName} (${ctx.partner.name})` } },
  });
  if (!took.modifiedCount) throw ApiError.conflict('This request changed a moment ago. Refresh and try again.');
  await notice(ctx.tenantId, r.customerId, { title: `${r.number}: warranty claim raised`, body: `${ctx.partner.name} raised a warranty claim for your ${r.name}.`, link: `/requests/${r._id}` });
  await audit(ctx, 'customer_pages.request_claim', { entity: 'ServiceRequest', entityId: r._id, summary: `${ctx.partner.name} raised claim ${claim.number} from request ${r.number}` });
  changed(ctx.tenantId);
  return (await listOf(ctx, { _id: r._id }, {})).items[0];
}

/** Done by the shop itself (a repair at the counter), or turned down, with the reason. */
export async function closeRequest(ctx, id, { state, note }) {
  const r = ctx.partner ? await dealerRequest(ctx, id) : await companyRequest(ctx, id);
  if (r.state !== 'open') throw ApiError.conflict(r.state === 'claim_raised' || r.state === 'in_service' ? 'Its claim or ticket closes it when that is done' : `This request is already ${r.state}`);
  if (state === 'rejected' && !note) throw ApiError.badRequest('Say why it is turned down');
  r.set({ state, closedAt: new Date() });
  log(r, state, state === 'resolved' ? `Done${note ? `: ${note}` : ''}` : `Turned down: ${note}`, ctx);
  await r.save();
  await notice(ctx.tenantId, r.customerId, { title: `${r.number}: ${state === 'resolved' ? 'done' : 'turned down'}`, body: note || `${byName(ctx)} has dealt with your request.`, link: `/requests/${r._id}` });
  await audit(ctx, 'customer_pages.request_close', { entity: 'ServiceRequest', entityId: r._id, summary: `${byName(ctx)} ${state === 'resolved' ? 'closed' : 'turned down'} request ${r.number}${note ? `: ${note}` : ''}` });
  changed(ctx.tenantId);
  return (await listOf(ctx, { _id: r._id }, {})).items[0];
}

// ---------------------------------------------------------------- the company's service team

export async function companyRequests(ctx, q) {
  const f = q.to === 'company' ? { dealerId: null } : q.to === 'dealers' ? { dealerId: { $ne: null } } : {};
  const out = await listOf(ctx, f, q);
  // A request's ticket may be another crew's: its number and state show on the card, without a link.
  const open = await openableIds(ctx, 'service', out.items.map((r) => r.serviceId));
  return { ...out, items: out.items.map((r) => (r.serviceId && !open.has(r.serviceId) ? { ...r, ticketOpen: false } : r)) };
}

async function companyRequest(ctx, id) {
  const r = await ServiceRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id), dealerId: null });
  if (!r) throw ApiError.notFound('Request not found, or it is the shop’s to handle');
  return r;
}

/** A service ticket from the request: the customer is found by phone among the company's customers, or added. */
export async function ticketFromRequest(ctx, id, input = {}) {
  const r = await companyRequest(ctx, id);
  if (r.state !== 'open') throw ApiError.conflict(`This request is already ${r.state.replace('_', ' ')}`);
  // Taken first, so a second click opens no second ticket.
  const took = await ServiceRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id, state: 'open', serviceId: null }, { $set: { state: 'in_service' } });
  if (!took.modifiedCount) throw ApiError.conflict('This request changed a moment ago. Refresh and try again.');
  let s;
  try {
    const phone = String(r.contact?.phone || '').replace(/[\s-]/g, '');
    const found = phone ? await Customer.findOne({ tenantId: ctx.tenantId, phone: { $in: [phone, phone.slice(-10), r.contact.phone] } }).setOptions({ allBranches: true }).select('_id').lean() : null;
    s = await services.create(ctx, {
      ...(found ? { customerId: String(found._id) } : { customer: { name: r.contact?.name || 'Customer', phone: r.contact?.phone || undefined, email: r.contact?.email || undefined, address: r.contact?.address || undefined } }),
      issueType: r.kind === 'replacement' ? 'Replacement' : 'Repair',
      product: `${r.name || 'Product'} (${r.serial})`.slice(0, 200),
      description: `${r.problem}\n\nFrom the customer's service request ${r.number}.${input.note ? `\n${input.note}` : ''}`.slice(0, 4000),
      visitMode: r.method === 'carry_in' ? 'carry_in' : 'onsite',
      ...(r.contact?.address ? { address: r.contact.address } : {}),
    });
  } catch (err) {
    await ServiceRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id, state: 'in_service', serviceId: null }, { $set: { state: 'open' } });
    throw err;
  }
  await ServiceRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id }, { $set: { serviceId: s._id }, $push: { history: { at: new Date(), state: 'in_service', text: `Service ticket #${s.ticketNo} opened`, byName: ctx.userName } } });
  await notice(ctx.tenantId, r.customerId, { title: `${r.number}: with the service team`, body: `${ctx.tenantName} opened service ticket #${s.ticketNo} for your ${r.name}.`, link: `/requests/${r._id}` });
  await audit(ctx, 'customer_pages.request_ticket', { entity: 'ServiceRequest', entityId: r._id, summary: `Opened service ticket #${s.ticketNo} from request ${r.number}` });
  changed(ctx.tenantId);
  return (await listOf(ctx, { _id: r._id }, {})).items[0];
}

// ---------------------------------------------------------------- what the claim and the ticket tell the customer

const CLAIM_NOTE = {
  forwarded: (c) => ['passed on', `The claim for your ${c.name} went to the company's service team.`],
  accepted: (c) => ['accepted', `Your ${c.name} is in for service under warranty.`],
  resolved: (c) => ['done', c.outcome === 'replaced' ? `Your ${c.name} is replaced with serial ${c.replacementSerial}.` : `Your ${c.name} is repaired. The shop will tell you when to collect it.`],
  rejected: () => ['turned down', 'The warranty claim was turned down. The shop can tell you why.'],
};

/** A claim raised from a request moved: the request follows a closed claim, and the customer is told. */
export async function claimMoved({ tenantId, claimId }) {
  const [r, c] = await Promise.all([
    ServiceRequest.findOne({ tenantId, claimId }),
    WarrantyClaim.findOne({ tenantId, _id: claimId }).select('name state outcome replacementSerial history').lean(),
  ]);
  if (!r || !c || !CLAIM_NOTE[c.state]) return;
  if (r.history.some((h) => h.state === `claim_${c.state}`)) return; // told already (an event handled twice)
  const [word, body] = CLAIM_NOTE[c.state](c);
  const closes = c.state === 'resolved' || c.state === 'rejected';
  r.history.push({ at: new Date(), state: `claim_${c.state}`, text: `Warranty claim ${word}`, byName: '' });
  if (closes && OPEN_REQUEST.includes(r.state)) r.set({ state: c.state, closedAt: new Date() });
  await r.save();
  await notice(tenantId, r.customerId, { title: `${r.number}: ${word}`, body, link: `/requests/${r._id}` });
  changed(tenantId);
}

const TICKET_NOTE = {
  Assigned: ['a technician is assigned', 'A technician will contact you.'],
  'In Progress': ['work started', 'The technician is working on it.'],
  'Work Pending': ['waiting on parts or a visit', 'The service team will tell you the next step.'],
  Resolved: ['done', 'The service team has finished the work.'],
  Cancelled: ['closed', 'The service ticket was closed.'],
};

/** A ticket opened from a request changed status: the customer is told, and a finished ticket closes the request. */
export async function ticketMoved({ tenantId, serviceId, to }) {
  const r = await ServiceRequest.findOne({ tenantId, serviceId });
  if (!r || !TICKET_NOTE[to]) return;
  const key = `ticket_${to}`;
  if (r.history.some((h) => h.state === key && Date.now() - new Date(h.at) < 60_000)) return; // the same change, handled twice
  const [word, body] = TICKET_NOTE[to];
  r.history.push({ at: new Date(), state: key, text: `Service ticket: ${word}`, byName: '' });
  if (to === 'Resolved' && r.state === 'in_service') r.set({ state: 'resolved', closedAt: new Date() });
  if (to === 'Cancelled' && r.state === 'in_service') r.set({ state: 'closed', closedAt: new Date() });
  await r.save();
  await notice(tenantId, r.customerId, { title: `${r.number}: ${word}`, body, link: `/requests/${r._id}` });
  changed(tenantId);
}

let listening = false;
export function listen() {
  if (listening) return;
  listening = true;
  onEvent('partner.claim_changed', (e) => claimMoved({ tenantId: e.tenantId, claimId: e.claimId }), 'mypages:claim');
  onEvent('service.status_changed', (e) => ticketMoved({ tenantId: e.tenantId, serviceId: e.serviceId, to: e.to }), 'mypages:ticket');
}
