import mongoose from 'mongoose';
import { Service, Customer, User, Payment, nextSeq } from '../models/index.js';
import { branchMatch } from '../models/plugins.js';
import { effectivePermissions, OVERRIDE_FIELDS } from './access.service.js';
import { SERVICE_STATUSES, OPEN_SERVICE_STATUSES } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../utils/query.js';
import { scopeFilter, can, assertId } from '../middleware/auth.js';
import { findScoped, assertTenantUser, assertTenantRef, resolveRange } from './helpers.js';
import { audit } from './audit.service.js';
import { notify } from './notification.service.js';
import * as customers from './customer.service.js';
import { emitToTenant } from '../realtime/socket.js';
import { emitEvent } from '../jobs/events.js';
import { coordsFromMapsLink } from '../utils/maps.js';
import { isRealDay } from '../validators/index.js';
import { recordPeopleChanged } from '../modules/chat/service.js';

// Technicians (scope "own") see tickets where they are technician or helper.
export const SCOPE = ['technicianId', 'helperId', 'createdBy'];
export const POP = [
  { path: 'customerId', select: 'name company phone whatsapp address city' },
  { path: 'technicianId', select: 'name phone' },
  { path: 'helperId', select: 'name phone' },
];

/**
 * Checks run before every status change: `guard(ctx, ticket, toStatus)` throws an ApiError to
 * refuse. Feature modules register them, e.g. the service operations module refuses to resolve
 * while a material issue is open, or to cancel while issued material is still with the technician.
 */
export const statusGuards = [];

/** `charges` is the grand total: base service charge + extra charges + charged materials. */
export function chargeParts(s) {
  const extras = (s.extras || []).reduce((a, e) => a + (e.amount || 0), 0);
  const materials = (s.materials || []).reduce((a, m) => a + (m.charged || 0), 0);
  return { base: Math.max(0, (s.charges || 0) - extras - materials), extras, materials, total: s.charges || 0 };
}

/** Allowed status transitions (service desk workflow). */
const FLOW = {
  New: ['Assigned', 'Cancelled'],
  Assigned: ['In Progress', 'New', 'Cancelled'],
  'In Progress': ['Work Pending', 'Awaiting Payment', 'Resolved', 'Cancelled'],
  'Work Pending': ['In Progress', 'Cancelled'],
  'Awaiting Payment': ['Resolved', 'In Progress'],
  Resolved: ['In Progress'],
  Cancelled: ['New'],
};

// Office billing that is not billed yet: the "Billing" stage of Awaiting Payment.
const BILLING_WAIT = { billing: 'office', 'bill.no': null };

/** Desk tabs (status cards). "all" is every ticket; with a period, closed ones count by when they closed. */
export const TABS = [
  { key: 'all', label: 'All', filter: {} },
  { key: 'open', label: 'All open', filter: { status: { $in: OPEN_SERVICE_STATUSES } } },
  { key: 'unassigned', label: 'Not assigned', filter: { status: 'New', technicianId: null } },
  { key: 'new', label: 'New', filter: { status: 'New' } },
  { key: 'assigned', label: 'Assigned', filter: { status: 'Assigned' } },
  { key: 'in_progress', label: 'On-process', filter: { status: 'In Progress' } },
  { key: 'pending', label: 'Pending', filter: { status: 'Work Pending' } },
  { key: 'billing', label: 'Billing', filter: { status: 'Awaiting Payment', ...BILLING_WAIT } },
  { key: 'payment', label: 'Payment', filter: { status: 'Awaiting Payment', $nor: [BILLING_WAIT] } },
  { key: 'awaiting', label: 'Awaiting payment', filter: { status: 'Awaiting Payment' } },
  { key: 'resolved', label: 'Resolved', filter: { status: 'Resolved' } },
  { key: 'cancelled', label: 'Cancelled', filter: { status: 'Cancelled' } },
];
/** Pipeline columns, in work order. */
export const STAGES = ['new', 'assigned', 'in_progress', 'pending', 'billing', 'payment', 'resolved', 'cancelled'];
export const PERIODS = ['today', 'week', 'month', 'last_month', 'year', 'custom', 'all'];

/** The stage key of one ticket (the same rules as the tab filters). */
export function stageOf(s) {
  if (s.status === 'New') return 'new';
  if (s.status === 'Assigned') return 'assigned';
  if (s.status === 'In Progress') return 'in_progress';
  if (s.status === 'Work Pending') return 'pending';
  if (s.status === 'Awaiting Payment') return s.billing === 'office' && !s.bill?.no ? 'billing' : 'payment';
  return s.status === 'Resolved' ? 'resolved' : 'cancelled';
}

function base(ctx) { return { tenantId: ctx.tenantId, ...scopeFilter(ctx, SCOPE) }; }

/** From/to of a desk period, or null for all time. */
export function periodRange(q) {
  const p = PERIODS.includes(q.period) ? q.period : 'all';
  if (p === 'all') return null;
  if (p === 'custom') {
    if (!isRealDay(q.from) || !isRealDay(q.to) || q.from > q.to) throw ApiError.badRequest('Pick a from and to date for a custom period');
    return resolveRange({ range: 'custom', from: q.from, to: q.to });
  }
  if (p === 'last_month') {
    const lastDay = new Date(Date.parse(`${resolveRange({ range: 'month' }).fromYmd}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
    return resolveRange({ range: 'custom', from: `${lastDay.slice(0, 8)}01`, to: lastDay });
  }
  return resolveRange({ range: p });
}

/**
 * The filters shared by the list, the counts and the pipeline: search, kind, issue type, the
 * technician (as technician or helper), the customer and the period. Open tickets always show;
 * closed ones only when they closed inside the period.
 */
async function filters(ctx, q) {
  const and = [];
  const f = base(ctx);
  if (q.kind === 'Service' || q.kind === 'Job') f.kind = q.kind;
  // A ticket can have several issue types ("Camera Issue, Automation Issue"): match any one of them.
  if (q.issueType && typeof q.issueType === 'string') f.issueType = new RegExp(`(^|,)\\s*${escapeRegex(q.issueType.trim().slice(0, 100))}\\s*(,|$)`, 'i');
  if (q.technicianId) { const t = assertId(q.technicianId); and.push({ $or: [{ technicianId: t }, { helperId: t }] }); }
  if (q.customerId) f.customerId = assertId(q.customerId);
  if (q.q && typeof q.q === 'string') {
    const rx = new RegExp(escapeRegex(q.q.trim().slice(0, 100)), 'i');
    const digits = q.q.replace(/\D/g, '');
    const custOr = [{ name: rx }, { phone: rx }, { company: rx }];
    if (digits.length >= 4) custOr.push({ phone: new RegExp(escapeRegex(digits)) }, { whatsapp: new RegExp(escapeRegex(digits)) });
    const custIds = (await Customer.find({ tenantId: ctx.tenantId, $or: custOr }).limit(200).select('_id')).map((c) => c._id);
    const or = [{ customerId: { $in: custIds } }, { issueType: rx }, { description: rx }];
    if (/^#?\d+$/.test(q.q.trim())) or.push({ ticketNo: Number(q.q.trim().replace('#', '')) });
    and.push({ $or: or });
  }
  const r = periodRange(q);
  if (r) {
    const R = { $gte: r.from, $lt: r.to };
    and.push({ $or: [
      { status: { $in: OPEN_SERVICE_STATUSES } },
      { closedAt: R },
      // Tickets closed before closedAt existed: when they were resolved, else when last changed.
      { closedAt: null, completedAt: R },
      { closedAt: null, completedAt: null, updatedAt: R },
    ] });
  }
  if (and.length) f.$and = and;
  return f;
}

const withTab = (f, tab) => {
  const { $nor, ...rest } = tab.filter;
  const out = { ...f, ...rest };
  if ($nor) out.$and = [...(f.$and || []), { $nor }];
  return out;
};

export async function counts(ctx, q = {}) {
  const f = await filters(ctx, q);
  const res = await Promise.all(TABS.map((t) => Service.countDocuments(withTab(f, t))));
  return Object.fromEntries(TABS.map((t, i) => [t.key, res[i]]));
}

// Who raised the ticket, with their job title or role ("From MD" on the desk's cards).
const LIST_POP = [...POP, { path: 'createdBy', select: 'name title roleId', populate: { path: 'roleId', select: 'name' } }];
const LIST_SELECT = '-notes -history -photos -allocations -voiceNotes -quote -signature -engineerSignature -startLocation';

function listItem(s) {
  const o = s.toJSON();
  const by = s.createdBy;
  return {
    ...o,
    stage: stageOf(s),
    due: (s.charges || 0) - (s.discount || 0) - (s.paid || 0),
    createdBy: by?._id ? String(by._id) : by ? String(by) : null,
    createdByName: by?.name || null,
    createdByRole: by?.title || by?.roleId?.name || null,
  };
}

export async function list(ctx, q) {
  const tab = TABS.find((t) => t.key === q.tab) || TABS.find((t) => t.key === 'open');
  const f = withTab(await filters(ctx, q), tab);
  const paging = parsePaging(q);
  const [items, total] = await Promise.all([
    Service.find(f).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).populate(LIST_POP).select(LIST_SELECT),
    Service.countDocuments(f),
  ]);
  return { data: items.map(listItem), meta: pageMeta(total, paging) };
}

/** Pipeline board: each stage's count and its newest tickets, with the same filters as the list. */
export async function pipeline(ctx, q) {
  const f = await filters(ctx, q);
  const per = Math.min(Math.max(Number(q.per) || 20, 1), 50);
  const stages = await Promise.all(STAGES.map(async (key) => {
    const tab = TABS.find((t) => t.key === key);
    const where = withTab(f, tab);
    const [items, count] = await Promise.all([
      Service.find(where).sort({ createdAt: -1 }).limit(per).populate(LIST_POP).select(LIST_SELECT),
      Service.countDocuments(where),
    ]);
    return { key, label: tab.label, count, items: items.map(listItem) };
  }));
  return { stages };
}

/** Issue types in use (for the desk's issue filter), most used first. */
export async function issueTypes(ctx) {
  const rows = await Service.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, issueType: { $nin: [null, ''] }, ...branchMatch() } },
    // A ticket with several issue types counts once for each of them.
    { $project: { part: { $map: { input: { $split: ['$issueType', ','] }, in: { $trim: { input: '$$this' } } } } } },
    { $unwind: '$part' },
    { $match: { part: { $ne: '' } } },
    { $group: { _id: { $toLower: '$part' }, name: { $first: '$part' }, n: { $sum: 1 } } },
    { $sort: { n: -1, name: 1 } },
    { $limit: 100 },
  ]);
  return rows.map((r) => ({ name: r.name, count: r.n }));
}

export async function get(ctx, id) {
  const s = await findScoped(Service, ctx, id, SCOPE);
  await s.populate([...POP, { path: 'billDocId', select: 'type number status totals.grandTotal amountPaid' }]);
  // With the cash / bank account each payment went into, when accounts are in use.
  const pq = Payment.find({ tenantId: ctx.tenantId, serviceId: s._id }).sort({ receivedAt: -1 });
  if (mongoose.models.BillingAccount) pq.populate({ path: 'accountId', select: 'name kind' });
  const payments = await pq;
  return { ...s.toJSON(), payments };
}

/** Technicians with their current open-job load (for assignment dropdowns). */
export async function technicians(ctx) {
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active' }).populate({ path: 'roleId', select: 'key name permissions' }).select(`name phone ${OVERRIDE_FIELDS}`);
  const load = await Service.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] }, technicianId: { $ne: null } } },
    { $group: { _id: '$technicianId', n: { $sum: 1 } } },
  ]);
  const m = new Map(load.map((l) => [String(l._id), l.n]));
  return users
    .filter((u) => effectivePermissions(u.roleId, u).has('services.edit'))
    .map((u) => ({ id: String(u._id), name: u.name, phone: u.phone, role: u.roleId?.name, openJobs: m.get(String(u._id)) || 0 }))
    .sort((a, b) => a.openJobs - b.openJobs);
}

export async function create(ctx, input) {
  let customerId = input.customerId;
  if (!customerId) customerId = (await customers.create(ctx, input.customer))._id;
  else await assertTenantRef(Customer, ctx, customerId, 'Customer');
  const assigning = input.technicianId || input.helperId;
  if (assigning && !can(ctx, 'services.assign')) throw ApiError.forbidden('You cannot assign technicians');
  const tech = await assertTenantUser(ctx, input.technicianId, 'Technician');
  await assertTenantUser(ctx, input.helperId, 'Helper');
  const ticketNo = await nextSeq(ctx.tenantId, 'service');
  const status = tech ? 'Assigned' : 'New';
  const { customer: _c, ...rest } = input;
  // A Google Maps link with coordinates in it pins the site; a short share link is kept as a link only.
  const pin = coordsFromMapsLink(input.mapUrl);
  const history = [{ to: status, by: ctx.userId, byName: ctx.userName, note: `${input.kind || 'Service'} created` }];
  if (pin) history.push({ from: status, to: status, by: ctx.userId, byName: ctx.userName, note: 'Customer location pinned from the Google Maps link' });
  const s = await Service.create({
    ...rest, customerId, tenantId: ctx.tenantId, ticketNo, status, createdBy: ctx.userId, history,
    ...(pin ? { siteLocation: { ...pin, at: new Date(), by: ctx.userId, byName: ctx.userName, source: 'link' } } : {}),
  });
  await audit(ctx, 'service.create', { entity: 'Service', entityId: s._id, summary: `Created ${s.kind.toLowerCase()} #${ticketNo}` });
  if (tech && String(tech._id) !== String(ctx.userId)) await notify(ctx.tenantId, tech._id, { type: 'service.assigned', title: `New job #${ticketNo} assigned to you`, body: s.issueType, link: `/services/${s._id}` });
  await recordPeopleChanged(ctx, 'service', s, { created: true });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
  emitEvent('service.created', ctx, { serviceId: String(s._id) });
  return s;
}

export async function update(ctx, id, input) {
  const s = await findScoped(Service, ctx, id, SCOPE);
  const data = { ...input };
  if (s.bill?.no && data.charges != null && data.charges + chargeParts(s).extras + chargeParts(s).materials !== s.charges) {
    throw ApiError.conflict(`Bill #${s.bill.no} is already made for this ticket. Charges cannot change now.`);
  }
  const parts = chargeParts(s);
  // The client edits the base service charge; extras and charged materials stay on top of it.
  if (data.charges != null) {
    if (data.charges < parts.base && !can(ctx, 'services.assign')) throw ApiError.forbidden('Lowering the service charge needs approval. Ask for a discount instead.');
    data.charges = data.charges + parts.extras + parts.materials;
  }
  if (data.discount != null && data.discount !== s.discount && !can(ctx, 'services.assign')) throw ApiError.forbidden('Discounts need approval. Send a discount request instead.');
  const charges = data.charges ?? s.charges, discount = data.discount ?? s.discount;
  if (discount > charges) throw ApiError.badRequest('Discount cannot exceed the charges');
  if (charges - discount < s.paid) throw ApiError.badRequest('The total cannot be less than the amount already paid');
  Object.assign(s, data);
  await s.save();
  await audit(ctx, 'service.update', { entity: 'Service', entityId: s._id, summary: `Updated #${s.ticketNo}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
  return get(ctx, id);
}

export async function assign(ctx, id, { technicianId, helperId }) {
  const s = await findScoped(Service, ctx, id, SCOPE);
  if (['Resolved', 'Cancelled'].includes(s.status)) throw ApiError.badRequest('This ticket is closed');
  const tech = await assertTenantUser(ctx, technicianId, 'Technician');
  await assertTenantUser(ctx, helperId, 'Helper');
  if (helperId && String(helperId) === String(technicianId)) throw ApiError.badRequest('Helper must be a different person');
  const prev = s.technicianId;
  const prevHelper = s.helperId;
  const custody = (s.materials || []).some((m) => m.status === 'issued' && !m.bought && m.issued - m.used - m.returned > 0);
  if (custody && String(prev || '') !== String(tech?._id || '')) throw ApiError.conflict('Material issued for this job is still with the technician. Record its return before changing the technician.');
  s.technicianId = tech?._id || null;
  s.helperId = helperId || null;
  if (tech && s.status === 'New') { s.history.push({ from: 'New', to: 'Assigned', by: ctx.userId, byName: ctx.userName, note: `Assigned to ${tech.name}` }); s.status = 'Assigned'; }
  if (!tech && s.status === 'Assigned') { s.history.push({ from: 'Assigned', to: 'New', by: ctx.userId, byName: ctx.userName, note: 'Unassigned' }); s.status = 'New'; }
  await s.save();
  await audit(ctx, 'service.assign', { entity: 'Service', entityId: s._id, summary: `#${s.ticketNo} assigned to ${tech?.name || 'nobody'}` });
  if (tech && String(prev) !== String(tech._id) && String(tech._id) !== String(ctx.userId)) await notify(ctx.tenantId, tech._id, { type: 'service.assigned', title: `Job #${s.ticketNo} assigned to you`, body: s.issueType, link: `/services/${s._id}` });
  if (String(prev || '') !== String(s.technicianId || '') || String(prevHelper || '') !== String(s.helperId || '')) await recordPeopleChanged(ctx, 'service', s);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
  return get(ctx, id);
}

export async function changeStatus(ctx, id, { status, note, resolution, cancelReason }) {
  const s = await findScoped(Service, ctx, id, SCOPE);
  if (!SERVICE_STATUSES.includes(status)) throw ApiError.badRequest('Unknown status');
  if (s.status === status) return get(ctx, id);
  if (!FLOW[s.status]?.includes(status)) throw ApiError.badRequest(`Cannot move from "${s.status}" to "${status}"`);
  if (status === 'Assigned' && !s.technicianId) throw ApiError.badRequest('Assign a technician first');
  if (status === 'Cancelled' && !cancelReason) throw ApiError.badRequest('Give a reason for cancelling');
  if (status === 'Resolved') {
    const due = (s.charges || 0) - (s.discount || 0) - (s.paid || 0);
    if (due > 0 && !can(ctx, 'payments.create') && !can(ctx, 'billing.approve')) throw ApiError.badRequest('Payment is still due. Move to "Awaiting Payment" instead.');
    s.completedAt = new Date();
  }
  for (const guard of statusGuards) await guard(ctx, s, status);
  if (status === 'In Progress' && !s.startedAt) s.startedAt = new Date();
  const from = s.status;
  s.history.push({ from, to: status, by: ctx.userId, byName: ctx.userName, note });
  s.status = status;
  s.closedAt = ['Resolved', 'Cancelled'].includes(status) ? new Date() : undefined;
  if (resolution) s.resolution = resolution;
  if (cancelReason) s.cancelReason = cancelReason;
  await s.save();
  await audit(ctx, 'service.status', { entity: 'Service', entityId: s._id, summary: `#${s.ticketNo}: ${from} → ${status}` });
  if (s.createdBy && String(s.createdBy) !== String(ctx.userId)) {
    await notify(ctx.tenantId, s.createdBy, { type: 'service.status', title: `#${s.ticketNo} is now ${status}`, link: `/services/${s._id}` });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
  emitEvent('service.status_changed', ctx, { serviceId: String(s._id), from, to: status });
  return get(ctx, id);
}

export async function addNote(ctx, id, text) {
  const s = await findScoped(Service, ctx, id, SCOPE);
  s.notes.push({ text, by: ctx.userId, byName: ctx.userName });
  await s.save();
  return s.notes.at(-1);
}

export async function remove(ctx, id) {
  const s = await findScoped(Service, ctx, id, SCOPE);
  if (s.paid > 0) throw ApiError.conflict('This ticket has payments recorded. Cancel it instead.');
  if ((s.materials || []).some((m) => m.status === 'issued' && m.issued > 0)) throw ApiError.conflict('Material was issued for this ticket. Cancel it instead.');
  s.deletedAt = new Date(); s.deletedBy = ctx.userId;
  await s.save();
  await audit(ctx, 'service.delete', { entity: 'Service', entityId: s._id, summary: `Deleted #${s.ticketNo}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
}
