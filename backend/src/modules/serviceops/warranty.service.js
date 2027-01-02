import { Customer, Service, Payment, nextSeq } from '../../models/index.js';
import { branchMatch } from '../../models/plugins.js';
import * as desk from '../../services/service.service.js';
import * as billing from '../../services/billing.service.js';
import { openableIds } from '../../services/openable.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { findScoped, assertTenantRef, assertTenantUser, localDate } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { judge } from '../../services/notification-guard.js';
import { can, scopeFilter, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { emitToTenant } from '../../realtime/socket.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { WarrantyCase, ServicePartner, PartnerPayment, CASE_STATUSES, OPEN_CASE_STATUSES, DONE_CASE_STATUSES, READY_CASE_STATUSES } from './model.js';
import { usersWithPerm, rupeesText } from './common.js';
import { lookupGstin, stateOfGstin } from './gstin.js';
import { engineers as engineersBoard } from './ops.service.js';
import { AccountEntry, BillingAccount } from '../billing-plus/model.js';
import { vendorCoverOf } from '../procure/lifecycle.js';

const SCOPE = ['engineerId', 'createdBy'];
/** Whose cases a role sees (also read by the file-by-id guard, services/file-guards.js). */
export const WARRANTY_SCOPE = SCOPE;
const POP = [
  { path: 'customerId', select: 'name company phone whatsapp address city' },
  { path: 'engineerId', select: 'name phone' },
  { path: 'partnerId', select: 'name company phone turnaroundDays' },
  { path: 'serviceId', select: 'ticketNo status startedAt' },
  { path: 'convertedServiceId', select: 'ticketNo status startedAt' },
  { path: 'createdBy', select: 'name' },
];
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'warranty' });
const today = () => localDate();
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const log = (ctx, c, text, extra = {}) => c.history.push({ text, by: ctx.userId, byName: ctx.userName, at: new Date(), ...extra });
const label = (c) => `W&S #${c.caseNo}`;

/** A step of a case opened from a ticket also goes on that ticket's timeline. */
async function ticketLog(ctx, c, text) {
  if (!c.serviceId) return;
  const t = await Service.findOne({ tenantId: ctx.tenantId, _id: idOf(c.serviceId) }).select('status');
  if (!t) return;
  await Service.updateOne({ tenantId: ctx.tenantId, _id: t._id }, { $push: { history: { from: t.status, to: t.status, by: ctx.userId, byName: ctx.userName, at: new Date(), note: `${label(c)}: ${text}`.slice(0, 1000) } } });
}
const idOf = (v) => v && String(v._id || v);
/** Status names as the UI shows them (the stored names stay, e.g. "With partner"). */
const STATUS_TEXT = { Received: 'New', 'In repair': 'In progress', 'With partner': 'With vendor', 'Back from partner': 'Back from vendor' };
const statusText = (s) => STATUS_TEXT[s] || s;
const AT_LABEL = { with_us: 'material with us', with_customer: 'material returned to customer', with_partner: 'material with the W&S vendor' };
const WORK_TEXT = { not_started: 'Work not started', started: 'Work started', done: 'Work done' };
/** Off site: where the product is between us and the W&S vendor. */
const materialText = (c) => (c.status === 'With partner' ? 'Material with vendor' : c.backOn ? 'Material returned to us' : 'Material not sent');
/** Fields whose change is written to the history as one line, e.g. "Service · Handled on site · Engineer: X · Work not started · Paid by customer ₹600". */
const SUMMARY_FIELDS = ['kind', 'handling', 'engineerId', 'workStatus', 'partnerId', 'docketNo', 'chargeType', 'customerCharge', 'partnerCharge'];
function handlingSummary(c) {
  const parts = [c.kind === 'Repair' ? 'Service' : 'Warranty'];
  if (c.handling === 'onsite') parts.push('Handled on site', `Engineer: ${c.engineerId?.name || 'not chosen'}`, WORK_TEXT[c.workStatus || 'not_started']);
  else if (c.handling === 'offsite') parts.push('Handled off site', `W&S vendor: ${c.partnerId?.name || 'not chosen'}`, c.docketNo && `Docket ${c.docketNo}`, materialText(c), c.partnerCharge > 0 && `Vendor charges ${rupeesText(c.partnerCharge)}`);
  else parts.push('Handling not decided');
  parts.push(c.chargeType === 'paid' ? `Paid by customer${c.customerCharge ? ` ${rupeesText(c.customerCharge)}` : ''}` : 'Free for customer');
  return parts.filter(Boolean).join(' · ');
}
/** What a linked service visit means for the case: has the engineer started? */
const JOB_STATE = { New: 'Not started', Assigned: 'Not started', 'In Progress': 'In progress', 'Work Pending': 'On hold', 'Awaiting Payment': 'Awaiting payment', Resolved: 'Done', Cancelled: 'Cancelled' };

/**
 * Allowed status changes. Pending states: "In repair" (our engineer) and "Awaiting customer" (approval, pickup or payment).
 * Close and Cancel are open from every open status (each needs a reason and where the material is). "Converted" is
 * reached only by converting the case to a service visit.
 */
export const CASE_FLOW = {
  Received: ['In repair', 'With partner', 'Awaiting customer', 'Delivered', 'Closed', 'Cancelled'],
  'In repair': ['Awaiting customer', 'Delivered', 'With partner', 'Closed', 'Cancelled'],
  'With partner': ['Back from partner', 'Closed', 'Cancelled'],
  'Back from partner': ['Awaiting customer', 'Delivered', 'With partner', 'In repair', 'Closed', 'Cancelled'],
  'Awaiting customer': ['Delivered', 'In repair', 'With partner', 'Closed', 'Cancelled'],
  Delivered: ['Closed', 'Cancelled'],
  Closed: [],
  Cancelled: [],
  Converted: [],
};
const TABS = {
  open: { status: { $in: OPEN_CASE_STATUSES } },
  ready: { status: { $in: READY_CASE_STATUSES } },
  closed: { status: { $in: DONE_CASE_STATUSES } },
  all: {},
};
const SORTS = { updated: { updatedAt: -1 }, newest: { receivedOn: -1, caseNo: -1 }, oldest: { receivedOn: 1, caseNo: 1 }, caseNo: { caseNo: 1 } };
const overdueFilter = () => ({ status: 'With partner', expectedBackOn: { $lt: today() } });
const loadCase = (ctx, id) => findScoped(WarrantyCase, ctx, id, SCOPE);
const isEngineer = (ctx, c) => !!c.engineerId && idOf(c.engineerId) === String(ctx.userId);
const isCreator = (ctx, c) => !!c.createdBy && idOf(c.createdBy) === String(ctx.userId);
/** The warranty desk, the engineer on the case, or whoever opened it (an engineer collecting it on site). */
const canAddMedia = (ctx, c) => can(ctx, 'warranty.edit') || isEngineer(ctx, c) || isCreator(ctx, c);
const assertNotDone = (c) => { if (DONE_CASE_STATUSES.includes(c.status)) throw ApiError.badRequest(`This case is ${c.status.toLowerCase()}`); };

/** The service visit linked to an on-site (or converted) case, with its state, e.g. "Not started". */
function jobOf(c) {
  if (c.handling !== 'onsite' && !c.convertedServiceId) return null;
  const s = c.convertedServiceId?.ticketNo ? c.convertedServiceId : c.serviceId?.ticketNo ? c.serviceId : null;
  return s ? { id: String(s._id), ticketNo: s.ticketNo, status: s.status, state: JOB_STATE[s.status] || s.status } : null;
}

/** "Closed: <reason> · material with us" for closed and cancelled cases. */
function finalNote(c) {
  const at = c.materialAt ? ` · ${AT_LABEL[c.materialAt]}` : '';
  if (c.status === 'Closed') return `Closed${c.closeNote ? `: ${c.closeNote}` : ''}${at}`;
  if (c.status === 'Cancelled') return `Cancelled${c.cancelReason ? `: ${c.cancelReason}` : ''}${at}`;
  return null;
}

async function receivedFor(ctx, cases) {
  const ids = cases.flatMap((c) => c.customerPaymentIds || []);
  if (!ids.length) return new Map();
  const pays = await Payment.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('amount');
  const amount = new Map(pays.map((p) => [String(p._id), p.amount]));
  return new Map(cases.map((c) => [String(c._id), (c.customerPaymentIds || []).reduce((a, i) => a + (amount.get(String(i)) || 0), 0)]));
}

function money(c, received, partnerPaid) {
  const charge = c.chargeType === 'paid' ? c.customerCharge || 0 : 0;
  return { customerCharge: charge, received, customerDue: Math.max(0, charge - received), partnerCharge: c.partnerCharge || 0, partnerPaid, partnerDue: Math.max(0, (c.partnerCharge || 0) - partnerPaid) };
}

// ---------------- Cases ----------------

export async function list(ctx, q) {
  const base = { tenantId: ctx.tenantId, ...scopeFilter(ctx, SCOPE) };
  const tab = q.tab || 'open';
  const f = { ...base, ...(tab === 'overdue' ? overdueFilter() : TABS[tab] || { status: tab }) };
  if (q.partnerId) f.partnerId = assertId(q.partnerId);
  if (q.handling) f.handling = q.handling;
  if (q.kind) f.kind = q.kind;
  if (q.engineerId) f.engineerId = assertId(q.engineerId);
  if (q.from || q.to) f.receivedOn = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.leg === 'none') f['transport.0'] = { $exists: false };
  else if (q.leg) f['transport.leg'] = q.leg;
  if (q.serviceId) f.$and = [{ $or: [{ serviceId: assertId(q.serviceId) }, { convertedServiceId: assertId(q.serviceId) }] }];
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const [custs, partners] = await Promise.all([
      Customer.find({ tenantId: ctx.tenantId, $or: [{ name: rx }, { phone: rx }, { company: rx }] }).limit(200).select('_id'),
      ServicePartner.find({ tenantId: ctx.tenantId, $or: [{ name: rx }, { company: rx }] }).limit(100).select('_id'),
    ]);
    const or = [{ item: rx }, { brand: rx }, { model: rx }, { serial: rx }, { docketNo: rx }, { customerId: { $in: custs.map((c) => c._id) } }, { partnerId: { $in: partners.map((p) => p._id) } }];
    if (/^\d+$/.test(q.q)) or.push({ caseNo: Number(q.q) });
    f.$and = [...(f.$and || []), { $or: or }];
  }
  const paging = parsePaging(q);
  const [rows, total, byStatus, overdue] = await Promise.all([
    WarrantyCase.find(f).sort(SORTS[q.sort] || SORTS.updated).skip(paging.skip).limit(paging.limit).populate(POP).select('-history -transport'),
    WarrantyCase.countDocuments(f),
    WarrantyCase.aggregate([{ $match: { ...base, deletedAt: null, ...branchMatch() } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    WarrantyCase.countDocuments({ ...base, ...overdueFilter() }),
  ]);
  const [received, thumbs] = await Promise.all([receivedFor(ctx, rows), loadFiles(ctx, rows.map((c) => c.photoIds?.[0]).filter(Boolean))]);
  const thumbOf = new Map(thumbs.map((f) => [f.id, f]));
  // Every tile count comes from this one aggregation (scoped like the list).
  const counts = Object.fromEntries(CASE_STATUSES.map((s) => [s, 0]));
  for (const r of byStatus) counts[r._id] = r.n;
  const sum = (list) => list.reduce((a, s) => a + (counts[s] || 0), 0);
  Object.assign(counts, { open: sum(OPEN_CASE_STATUSES), ready: sum(READY_CASE_STATUSES), closed: sum(DONE_CASE_STATUSES), all: byStatus.reduce((a, r) => a + r.n, 0), overdue });
  const t = today();
  const data = rows.map((c) => ({
    ...c.toJSON(), overdue: c.status === 'With partner' && !!c.expectedBackOn && c.expectedBackOn < t, received: received.get(String(c._id)) || 0,
    thumb: thumbOf.get(idOf(c.photoIds?.[0])) || null, photoCount: c.photoIds?.length || 0, voiceCount: c.voiceIds?.length || 0, job: jobOf(c), finalNote: finalNote(c),
  }));
  return { data, meta: { ...pageMeta(total, paging), counts } };
}

export async function get(ctx, id) {
  const c = await loadCase(ctx, id);
  await c.populate(POP);
  const [photos, voices, payments, partnerPayments, legPhotos, vendorWarranty] = await Promise.all([
    loadFiles(ctx, c.photoIds),
    loadFiles(ctx, c.voiceIds),
    c.customerPaymentIds?.length ? Payment.find({ tenantId: ctx.tenantId, _id: { $in: c.customerPaymentIds } }).sort({ receivedAt: -1 }).populate({ path: 'receivedBy', select: 'name' }) : [],
    PartnerPayment.find({ tenantId: ctx.tenantId, caseId: c._id }).sort({ paidOn: -1 }).populate({ path: 'accountId', select: 'name kind' }),
    loadFiles(ctx, c.transport.map((t) => t.photoId).filter(Boolean)),
    // The vendor's warranty on the unit, when it was bought on a purchase order (VENDOR_SCM_PLAN phase 7).
    vendorCoverOf(ctx, c.serial, c.createdAt),
  ]);
  const legPhoto = new Map(legPhotos.map((f) => [String(f.id), f]));
  const json = c.toJSON();
  const received = payments.reduce((a, p) => a + p.amount, 0);
  const partnerPaid = partnerPayments.reduce((a, p) => a + p.amount, 0);
  const edit = can(ctx, 'warranty.edit');
  const done = DONE_CASE_STATUSES.includes(c.status);
  // A linked ticket can be another engineer's: its number shows, without a link.
  const job = jobOf(c);
  const open = await openableIds(ctx, 'service', [json.serviceId?.id, json.convertedServiceId?.id, job?.id]);
  const mark = (t) => (t && !open.has(String(t.id)) ? { ...t, open: false } : t);
  return {
    ...json, serviceId: mark(json.serviceId), convertedServiceId: mark(json.convertedServiceId), transport: (json.transport || []).map((t) => ({ ...t, photo: (t.photoId && legPhoto.get(String(t.photoId))) || null })),
    photos, voices, payments, partnerPayments, money: money(c, received, partnerPaid), vendorWarranty,
    overdue: c.status === 'With partner' && !!c.expectedBackOn && c.expectedBackOn < today(),
    next: edit ? CASE_FLOW[c.status] : [], job: mark(job), finalNote: finalNote(c),
    can: {
      edit, engineer: isEngineer(ctx, c), creator: isCreator(ctx, c), delete: can(ctx, 'warranty.delete'), pay: edit && can(ctx, 'payments.create'),
      convert: edit && can(ctx, 'services.create') && !c.convertedServiceId && OPEN_CASE_STATUSES.includes(c.status),
      note: canAddMedia(ctx, c), media: canAddMedia(ctx, c) && !done, removeMedia: edit && !done,
    },
  };
}

async function validateRefs(ctx, body) {
  if (body.engineerId) await assertTenantUser(ctx, body.engineerId, 'Engineer');
  if (body.partnerId) {
    const p = await assertTenantRef(ServicePartner, ctx, body.partnerId, 'W&S vendor');
    if (!p.active) throw ApiError.badRequest('This W&S vendor is inactive');
    return p;
  }
  return null;
}

export async function create(ctx, body) {
  const customer = await assertTenantRef(Customer, ctx, body.customerId, 'Customer');
  if (body.serviceId) {
    const s = await findScoped(Service, ctx, body.serviceId, desk.SCOPE);
    if (String(s.customerId) !== String(customer._id)) throw ApiError.badRequest('The ticket belongs to a different customer');
  }
  const { giveNow, sentOn, ...data } = body;
  const partner = await validateRefs(ctx, data);
  const [photos, voices] = await Promise.all([assertFiles(ctx, data.photoIds || [], { purpose: 'warranty.photo' }), assertFiles(ctx, data.voiceIds || [], { purpose: 'warranty.voice' })]);
  const handling = giveNow ? 'offsite' : data.handling || (data.partnerId ? 'offsite' : data.engineerId ? 'onsite' : 'undecided');
  // Given to the vendor on an earlier day: it was with us by then at the latest.
  const receivedOn = data.receivedOn || (giveNow && sentOn && sentOn < today() ? sentOn : today());
  const history = [{ to: 'Received', text: data.serviceId ? 'Case opened from a service ticket' : 'Case opened', by: ctx.userId, byName: ctx.userName }];
  const handover = {};
  if (giveNow) {
    // Handed to the vendor straight away: the case starts "With partner" and the turnaround runs from that day.
    const on = sentOn || today();
    if (on < receivedOn) throw ApiError.badRequest('The date given to the vendor cannot be before the date received');
    const { overdueDays } = await getSetting(ctx, 'service.config', { overdueDays: 15 });
    Object.assign(handover, { status: 'With partner', sentOn: on, expectedBackOn: data.expectedBackOn || addDays(on, partner.turnaroundDays || overdueDays || 15) });
    history.push({ from: 'Received', to: 'With partner', text: `Given to ${partner.name} when the case was opened`, by: ctx.userId, byName: ctx.userName });
  }
  const caseNo = await nextSeq(ctx.tenantId, 'warranty');
  const c = await WarrantyCase.create({
    ...data, handling, tenantId: ctx.tenantId, caseNo, status: 'Received', receivedOn, createdBy: ctx.userId, ...handover,
    photoIds: photos.map((f) => f._id), voiceIds: voices.map((f) => f._id), customerCharge: data.chargeType === 'paid' ? data.customerCharge || 0 : 0,
    history,
  });
  await linkFiles(ctx, [...photos, ...voices], { kind: 'WarrantyCase', id: c._id });
  await ticketLog(ctx, c, `${c.kind === 'Repair' ? 'service' : 'warranty'} material received · ${c.item}${photos.length ? ` · ${photos.length} photo${photos.length === 1 ? '' : 's'}` : ''}${giveNow ? ' · given to the W&S vendor' : ''}`);
  await audit(ctx, 'warranty.create', { entity: 'WarrantyCase', entityId: c._id, summary: `Opened ${label(c)} for ${customer.name}: ${c.item}` });
  if (c.engineerId && String(c.engineerId) !== String(ctx.userId)) await notify(ctx.tenantId, c.engineerId, { type: 'warranty.assigned', title: `${label(c)} assigned to you`, body: c.item, link: `/warranty/${c._id}` });
  changed(ctx);
  return c;
}

export async function update(ctx, id, body) {
  const c = await loadCase(ctx, id);
  if (DONE_CASE_STATUSES.includes(c.status)) throw ApiError.badRequest(`A ${c.status.toLowerCase()} case cannot be edited`);
  await validateRefs(ctx, body);
  if (c.status === 'With partner' && body.partnerId === null) throw ApiError.badRequest('The product is with the W&S vendor; record it back first');
  const prevEngineer = c.engineerId && String(c.engineerId);
  const prevNote = c.customerNote || '';
  const prevKind = c.kind;
  const prevWork = c.workStatus || 'not_started';
  const before = Object.fromEntries(SUMMARY_FIELDS.map((k) => [k, String(c[k] ?? '')]));
  Object.assign(c, body);
  if (body.chargeType === 'free') c.customerCharge = 0;
  if (body.partnerId) c.handling = body.handling || 'offsite';
  if (body.engineerId && !body.partnerId && c.handling === 'undecided') c.handling = 'onsite';
  const [received] = (await receivedFor(ctx, [c])).values();
  if ((received || 0) > (c.chargeType === 'paid' ? c.customerCharge : 0)) throw ApiError.badRequest('The charge cannot be less than what the customer already paid');
  // Our engineer's work on an on-site case. Starting it moves the case to In repair; finishing it makes it ready for the customer.
  let move = null;
  if (body.workStatus && body.workStatus !== prevWork) {
    if (c.handling !== 'onsite') throw ApiError.badRequest('Work status is only for cases handled on site by our engineer', { fieldErrors: { workStatus: ['Handle it on site first'] } });
    if (body.workStatus !== 'not_started' && !c.engineerId) throw ApiError.badRequest('Choose the service engineer taking care of it first', { fieldErrors: { engineerId: ['Choose the engineer'] } });
    if (body.workStatus === 'started' && c.status !== 'In repair' && CASE_FLOW[c.status]?.includes('In repair')) move = 'In repair';
    if (body.workStatus === 'done' && ['Received', 'In repair', 'Back from partner'].includes(c.status)) move = 'Awaiting customer';
  }
  if (SUMMARY_FIELDS.some((k) => String(c[k] ?? '') !== before[k])) {
    await c.populate([{ path: 'engineerId', select: 'name' }, { path: 'partnerId', select: 'name' }]);
    log(ctx, c, handlingSummary(c));
  } else log(ctx, c, 'Details updated');
  if (body.kind && body.kind !== prevKind) log(ctx, c, `Type changed to ${body.kind === 'Repair' ? 'Service (paid repair)' : 'Warranty'}`);
  if ('customerNote' in body && (body.customerNote || '') !== prevNote) log(ctx, c, body.customerNote ? `Note for the customer: ${body.customerNote}` : 'Note for the customer removed');
  await c.save();
  await audit(ctx, 'warranty.update', { entity: 'WarrantyCase', entityId: c._id, summary: `Updated ${label(c)}` });
  const engineer = idOf(c.engineerId);
  if (engineer && engineer !== prevEngineer && engineer !== String(ctx.userId)) await notify(ctx.tenantId, engineer, { type: 'warranty.assigned', title: `${label(c)} assigned to you`, body: c.item, link: `/warranty/${c._id}` });
  if (move) return setStatus(ctx, id, { status: move, note: WORK_TEXT[c.workStatus] });
  changed(ctx);
  return get(ctx, id);
}

export async function setStatus(ctx, id, { status, note, date, materialAt, confirmDue }) {
  const c = await loadCase(ctx, id);
  if (c.status === status) return get(ctx, id);
  if (!CASE_FLOW[c.status]?.includes(status)) throw ApiError.badRequest(`Cannot move from "${c.status}" to "${status}"`);
  const on = date || today();
  let text = note;
  if (status === 'With partner') {
    if (!c.partnerId) throw ApiError.badRequest('Choose the W&S vendor first');
    const partner = await ServicePartner.findOne({ tenantId: ctx.tenantId, _id: c.partnerId });
    const { overdueDays } = await getSetting(ctx, 'service.config', { overdueDays: 15 });
    c.handling = 'offsite';
    c.sentOn = on;
    c.backOn = undefined;
    c.expectedBackOn = addDays(on, partner?.turnaroundDays || overdueDays || 15);
  }
  if (status === 'In repair') {
    if (!c.engineerId) throw ApiError.badRequest('Choose the engineer who will repair it first');
    c.handling = 'onsite';
  }
  if (status === 'Back from partner') c.backOn = on;
  if (status === 'Delivered') c.deliveredOn = on;
  // The engineer's work follows the case: repairing means started, ready or delivered straight from repair means done.
  if (status === 'In repair') c.workStatus = 'started';
  if (c.handling === 'onsite' && ['Awaiting customer', 'Delivered'].includes(status) && ['Received', 'In repair'].includes(c.status)) c.workStatus = 'done';
  if (status === 'Closed' || status === 'Cancelled') {
    // Both need a reason and where the material is; a delivered product is with the customer.
    const reason = note?.trim();
    if (!reason) throw ApiError.badRequest(`Give a reason for ${status === 'Closed' ? 'closing' : 'cancelling'}`, { fieldErrors: { note: ['Give a reason'] } });
    const at = materialAt || (c.status === 'Delivered' ? 'with_customer' : null);
    if (!at) throw ApiError.badRequest('Where is the material? With us, returned to the customer or with the W&S vendor', { fieldErrors: { materialAt: ['Where is the material?'] } });
    if (at === 'with_partner' && !c.partnerId) throw ApiError.badRequest('This case has no W&S vendor');
    let extra = '';
    if (status === 'Closed') {
      const [received] = (await receivedFor(ctx, [c])).values();
      const left = (c.chargeType === 'paid' ? c.customerCharge : 0) - (received || 0);
      // Not a hard block: the desk confirms after seeing what is still due.
      if (left > 0 && !confirmDue) throw ApiError.conflict(`${rupeesText(left)} is still due from the customer. Confirm to close anyway.`, { customerDue: left });
      if (left > 0) extra = ` · closed with ${rupeesText(left)} still due`;
      c.closeNote = reason;
    } else c.cancelReason = reason;
    c.materialAt = at;
    c.closedOn = on;
    text = `${reason} · ${AT_LABEL[at]}${extra}`;
  }
  log(ctx, c, text, { from: c.status, to: status });
  c.status = status;
  await c.save();
  await ticketLog(ctx, c, `${statusText(status)}${text ? ` · ${text}` : ''}`);
  await audit(ctx, 'warranty.status', { entity: 'WarrantyCase', entityId: c._id, summary: `${label(c)} → ${statusText(status)}` });
  if (c.createdBy && String(c.createdBy) !== String(ctx.userId)) await notify(ctx.tenantId, c.createdBy, { type: 'warranty.status', title: `${label(c)} is now ${statusText(status)}`, body: c.item, link: `/warranty/${c._id}` });
  changed(ctx);
  return get(ctx, id);
}

export async function addNote(ctx, id, { text }) {
  const c = await loadCase(ctx, id);
  if (!canAddMedia(ctx, c)) throw ApiError.forbidden('Only the engineer on this case or the warranty desk can add notes');
  log(ctx, c, text);
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

const LEG_TEXT = { from_customer: 'Material received from customer', to_partner: 'Sent to W&S vendor', from_partner: 'Material returned from W&S vendor', to_customer: 'Material sent to customer' };
/** e.g. "Sent to W&S vendor: VRL Logistics · tracking LR5521 · vehicle TN 09 AB 1234 · 2026-12-08". */
function legText(t) {
  const how = (t.mode === 'hand' ? [t.person && `by hand (${t.person})`] : [t.courier, t.docket && `tracking ${t.docket}`, t.vehicle && `vehicle ${t.vehicle}`]).filter(Boolean);
  return `${LEG_TEXT[t.leg]}${how.length ? `: ${how.join(' · ')}` : ''} · ${t.date}`;
}
/** With "also move the case": the status a recorded movement leads to. */
const LEG_MOVE = { to_partner: 'With partner', from_partner: 'Back from partner', to_customer: 'Delivered' };

/** Vendor legs only make sense when the case is handled off site with a W&S vendor; customer legs always. */
function assertLeg(c, leg) {
  if (['to_partner', 'from_partner'].includes(leg) && (c.handling !== 'offsite' || !c.partnerId)) throw ApiError.badRequest('Vendor movements are only for cases handled off site by a W&S vendor');
}
/** The entry as stored: a hand delivery has no courier, docket or vehicle, a courier no person. */
const legFields = (b) => {
  const hand = b.mode === 'hand';
  return {
    leg: b.leg, date: b.date, mode: hand ? 'hand' : 'courier', courier: hand ? undefined : b.courier, docket: hand ? undefined : b.docket,
    vehicle: hand ? undefined : b.vehicle, person: hand ? b.person : undefined, note: b.note, photoId: b.photoId || undefined,
  };
};
/** A new photo on an entry: one the caller uploaded for a warranty case. A photo already on the entry is kept as it is. */
async function legPhotoFile(ctx, photoId, current) {
  if (!photoId || String(photoId) === String(current || '')) return null;
  const [f] = await assertFiles(ctx, [photoId], { purpose: 'warranty.photo' });
  return f;
}
/** "Also move the case" after recording a movement, when the flow allows that step. */
function moveAfterLeg(ctx, c, body, t) {
  const to = body.moveStatus && LEG_MOVE[t.leg];
  if (!to || c.status === to || !CASE_FLOW[c.status]?.includes(to)) return null;
  return setStatus(ctx, String(c._id), { status: to, date: t.date });
}

export async function addTransport(ctx, id, body) {
  const c = await loadCase(ctx, id);
  if (c.status === 'Cancelled') throw ApiError.badRequest('This case is cancelled');
  assertLeg(c, body.leg);
  const t = legFields(body);
  const photo = await legPhotoFile(ctx, t.photoId);
  c.transport.push({ ...t, by: ctx.userId, byName: ctx.userName, at: new Date() });
  if (t.leg === 'to_partner' && t.docket && !c.docketNo) c.docketNo = t.docket;
  log(ctx, c, legText(t));
  await c.save();
  if (photo) await linkFiles(ctx, [photo], { kind: 'WarrantyCase', id: c._id });
  const moved = await moveAfterLeg(ctx, c, body, t);
  if (moved) return moved;
  changed(ctx);
  return get(ctx, id);
}

export async function updateTransport(ctx, id, tid, body) {
  const c = await loadCase(ctx, id);
  if (c.status === 'Cancelled') throw ApiError.badRequest('This case is cancelled');
  const entry = c.transport.id(assertId(tid));
  if (!entry) throw ApiError.notFound('Transport entry not found');
  assertLeg(c, body.leg);
  const t = legFields(body);
  const photo = await legPhotoFile(ctx, t.photoId, entry.photoId);
  entry.set({ ...t, editedByName: ctx.userName, editedAt: new Date() });
  if (t.leg === 'to_partner' && t.docket && !c.docketNo) c.docketNo = t.docket;
  log(ctx, c, `Transport entry edited: ${legText(t)}`);
  await c.save();
  if (photo) await linkFiles(ctx, [photo], { kind: 'WarrantyCase', id: c._id });
  const moved = await moveAfterLeg(ctx, c, body, t);
  if (moved) return moved;
  changed(ctx);
  return get(ctx, id);
}

export async function removeTransport(ctx, id, tid) {
  const c = await loadCase(ctx, id);
  const t = c.transport.id(assertId(tid));
  if (!t) throw ApiError.notFound('Transport entry not found');
  c.transport.pull(t._id);
  log(ctx, c, `Transport entry removed: ${legText(t)}`);
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

/** Photos and voice notes: the desk, the engineer on the case or whoever opened it may add; editors may remove. */
const MEDIA = {
  photo: { field: 'photoIds', purpose: 'warranty.photo', max: 16, one: 'photo', many: 'photos' },
  voice: { field: 'voiceIds', purpose: 'warranty.voice', max: 10, one: 'voice note', many: 'voice notes' },
};

async function addMedia(ctx, id, fileIds, kind) {
  const m = MEDIA[kind];
  const c = await loadCase(ctx, id);
  if (!canAddMedia(ctx, c)) throw ApiError.forbidden(`Only the engineer on this case or the warranty desk can add ${m.many}`);
  assertNotDone(c);
  const files = await assertFiles(ctx, fileIds, { purpose: m.purpose });
  const have = new Set(c[m.field].map(String));
  const fresh = files.filter((f) => !have.has(String(f._id)));
  if (c[m.field].length + fresh.length > m.max) throw ApiError.badRequest(`A case can have up to ${m.max} ${m.many}`);
  if (!fresh.length) return get(ctx, id);
  c[m.field].push(...fresh.map((f) => f._id));
  log(ctx, c, fresh.length === 1 ? `Added a ${m.one}` : `Added ${fresh.length} ${m.many}`);
  await c.save();
  await linkFiles(ctx, fresh, { kind: 'WarrantyCase', id: c._id });
  changed(ctx);
  return get(ctx, id);
}

async function removeMedia(ctx, id, fileId, kind) {
  const m = MEDIA[kind];
  const c = await loadCase(ctx, id);
  assertNotDone(c);
  if (!c[m.field].some((f) => String(f) === String(fileId))) throw ApiError.notFound(`That ${m.one} is not on this case`);
  c[m.field] = c[m.field].filter((f) => String(f) !== String(fileId));
  log(ctx, c, `Removed a ${m.one}`);
  await c.save();
  await audit(ctx, `warranty.${kind}_remove`, { entity: 'WarrantyCase', entityId: c._id, summary: `Removed a ${m.one} from ${label(c)}` });
  changed(ctx);
  return get(ctx, id);
}

export const addPhotos = (ctx, id, { fileIds }) => addMedia(ctx, id, fileIds, 'photo');
export const removePhoto = (ctx, id, fileId) => removeMedia(ctx, id, fileId, 'photo');
export const addVoice = (ctx, id, { fileIds }) => addMedia(ctx, id, fileIds, 'voice');
export const removeVoice = (ctx, id, fileId) => removeMedia(ctx, id, fileId, 'voice');

/** Payment from the customer for a chargeable repair, recorded through billing (Payments ledger). */
export async function customerPayment(ctx, id, { amount, mode, reference, receivedAt, accountId }) {
  const c = await loadCase(ctx, id);
  if (c.chargeType !== 'paid') throw ApiError.badRequest('This case is free for the customer');
  if (c.status === 'Cancelled') throw ApiError.badRequest('This case is cancelled');
  const [received] = (await receivedFor(ctx, [c])).values();
  const left = c.customerCharge - (received || 0);
  if (amount > left) throw ApiError.badRequest(`Amount exceeds the balance of ${rupeesText(Math.max(0, left))}`);
  const p = await billing.recordPayment(ctx, { customerId: String(c.customerId), amount, mode, reference, receivedAt, accountId, note: `${label(c)}: ${c.item}` });
  c.customerPaymentIds.push(p._id);
  log(ctx, c, `Received ${rupeesText(amount)} from the customer (${mode})`);
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

/** Convert the case to a service visit: a ticket for the engineer, and the case ends as "Converted". */
export async function convert(ctx, id) {
  const c = await loadCase(ctx, id);
  if (c.convertedServiceId) throw ApiError.conflict('This case is already converted to a service visit');
  if (!OPEN_CASE_STATUSES.includes(c.status)) throw ApiError.badRequest(`A ${c.status.toLowerCase()} case cannot be converted`);
  const what = [c.item, c.brand, c.model].filter(Boolean).join(' ');
  const s = await desk.create(ctx, {
    customerId: String(c.customerId), kind: 'Service', issueType: c.kind === 'Warranty' ? 'Warranty' : 'Repair', priority: 'Normal',
    description: `From ${label(c)}: ${what}${c.serial ? ` (S/N ${c.serial})` : ''}${c.problem ? ` — ${c.problem}` : ''}`.slice(0, 4000),
    technicianId: c.engineerId && can(ctx, 'services.assign') ? String(c.engineerId) : undefined,
  });
  // The ticket's history records where it came from.
  await Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, { $push: { history: { from: s.status, to: s.status, by: ctx.userId, byName: ctx.userName, at: new Date(), note: `Converted from ${label(c)}: ${what}`.slice(0, 1000) } } });
  c.convertedServiceId = s._id;
  log(ctx, c, `Converted to a service visit: ticket #${s.ticketNo}`, { from: c.status, to: 'Converted' });
  c.status = 'Converted';
  c.closedOn = today();
  await c.save();
  await audit(ctx, 'warranty.convert', { entity: 'WarrantyCase', entityId: c._id, summary: `${label(c)} converted to service visit #${s.ticketNo}` });
  if (c.createdBy && String(c.createdBy) !== String(ctx.userId)) await notify(ctx.tenantId, c.createdBy, { type: 'warranty.status', title: `${label(c)} is now a service visit (#${s.ticketNo})`, body: c.item, link: `/warranty/${c._id}` });
  changed(ctx);
  return { case: await get(ctx, id), service: { id: String(s._id), ticketNo: s.ticketNo } };
}

export async function remove(ctx, id) {
  const c = await loadCase(ctx, id);
  const [received] = (await receivedFor(ctx, [c])).values();
  if (received > 0 || (await PartnerPayment.exists({ tenantId: ctx.tenantId, caseId: c._id }))) throw ApiError.conflict('This case has payments. Cancel it instead.');
  c.deletedAt = new Date();
  c.deletedBy = ctx.userId;
  await c.save();
  await audit(ctx, 'warranty.delete', { entity: 'WarrantyCase', entityId: c._id, summary: `Deleted ${label(c)}` });
  changed(ctx);
}

// ---------------- Service partners ----------------

/**
 * Per vendor: cases, products with them now, charges, payments and the balance to pay. The opening
 * balance (what we owed them before using the CRM) counts in the balance.
 */
async function partnerTotals(ctx, partners) {
  if (!partners.length) return new Map();
  const ids = partners.map((p) => p._id);
  const holdingNow = { $eq: ['$status', 'With partner'] };
  const [cases, pays] = await Promise.all([
    WarrantyCase.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, partnerId: { $in: ids }, status: { $ne: 'Cancelled' } } },
      { $group: { _id: '$partnerId', cases: { $sum: 1 }, charges: { $sum: '$partnerCharge' }, holding: { $sum: { $cond: [holdingNow, 1, 0] } }, items: { $sum: { $cond: [holdingNow, { $ifNull: ['$qty', 1] }, 0] } } } },
    ]),
    PartnerPayment.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, partnerId: { $in: ids } } }, { $group: { _id: '$partnerId', paid: { $sum: '$amount' } } }]),
  ]);
  const out = new Map(partners.map((p) => [String(p._id), { cases: 0, charges: 0, holding: 0, items: 0, paid: 0, opening: p.openingBalance || 0 }]));
  for (const r of cases) Object.assign(out.get(String(r._id)), { cases: r.cases, charges: r.charges, holding: r.holding, items: r.items });
  for (const r of pays) out.get(String(r._id)).paid = r.paid;
  for (const v of out.values()) v.balance = v.opening + v.charges - v.paid;
  return out;
}

export async function listPartners(ctx, { q, active } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (active === 'true') f.active = true;
  if (q) { const rx = new RegExp(escapeRegex(q), 'i'); f.$or = [{ name: rx }, { company: rx }, { phone: rx }, { handles: rx }, { city: rx }, { gstin: rx }]; }
  const rows = await ServicePartner.find(f).sort({ active: -1, name: 1 }).limit(300);
  const totals = await partnerTotals(ctx, rows);
  return rows.map((p) => ({ ...p.toJSON(), ...totals.get(String(p._id)) }));
}

export async function getPartner(ctx, id) {
  const p = await findScoped(ServicePartner, ctx, id);
  const [cases, payments, totals] = await Promise.all([
    WarrantyCase.find({ tenantId: ctx.tenantId, partnerId: p._id }).sort({ updatedAt: -1 }).limit(200).populate({ path: 'customerId', select: 'name' }).select('caseNo item brand model qty status partnerCharge sentOn expectedBackOn backOn customerId'),
    PartnerPayment.find({ tenantId: ctx.tenantId, partnerId: p._id }).sort({ paidOn: -1, createdAt: -1 }).limit(200).populate([{ path: 'caseId', select: 'caseNo' }, { path: 'accountId', select: 'name kind' }]),
    partnerTotals(ctx, [p]),
  ]);
  // Every case with this vendor is listed; another engineer's is marked, so it is not linked.
  const open = await openableIds(ctx, 'warranty', cases.map((c) => c._id));
  return { partner: p, cases: cases.map((c) => (open.has(String(c._id)) ? c : { ...c.toJSON(), open: false })), payments, totals: totals.get(String(p._id)) };
}

/** GSTIN: no two vendors share one; the state follows the GSTIN's state code unless chosen. */
async function partnerFields(ctx, body, selfId) {
  const data = { ...body };
  if (data.gstin) {
    const dup = await ServicePartner.findOne({ tenantId: ctx.tenantId, gstin: data.gstin, ...(selfId ? { _id: { $ne: selfId } } : {}) }).select('name');
    if (dup) throw ApiError.conflict(`${dup.name} already uses this GSTIN`, { fieldErrors: { gstin: ['Another W&S vendor uses this GSTIN'] } });
    if (!data.state) data.state = stateOfGstin(data.gstin) || undefined;
  }
  return data;
}

export async function createPartner(ctx, body) {
  const p = await ServicePartner.create({ ...(await partnerFields(ctx, body)), tenantId: ctx.tenantId });
  await audit(ctx, 'warranty.partner_create', { entity: 'ServicePartner', entityId: p._id, summary: `Added W&S vendor ${p.name}` });
  changed(ctx);
  return p;
}

export async function updatePartner(ctx, id, body) {
  const p = await findScoped(ServicePartner, ctx, id);
  Object.assign(p, await partnerFields(ctx, body, p._id));
  await p.save();
  await audit(ctx, 'warranty.partner_update', { entity: 'ServicePartner', entityId: p._id, summary: `Updated W&S vendor ${p.name}` });
  changed(ctx);
  return p;
}

/** GSTIN check (format, check digit, state) and, only when a GST data provider is configured, its legal name and address. */
export const gstin = (_ctx, { gstin: g }) => lookupGstin(g);

/**
 * Money paid to a W&S vendor. Paid from a cash or bank account (Settings → Bank & cash accounts), it also
 * posts a "money out" entry to that account, so the account's balance and ledger show it.
 */
export async function payPartner(ctx, id, body) {
  const p = await findScoped(ServicePartner, ctx, id);
  const mode = body.mode || 'Bank transfer';
  let acc = null;
  if (body.accountId) {
    acc = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: assertId(body.accountId), active: true }).select('name kind');
    if (!acc) throw ApiError.badRequest('Account not found', { fieldErrors: { accountId: ['Pick an active account'] } });
    const cash = mode === 'Cash';
    if (cash !== (acc.kind === 'cash')) {
      const msg = cash ? 'Pick a cash account for a cash payment' : 'Pick a bank account for a bank payment';
      throw ApiError.badRequest(msg, { fieldErrors: { accountId: [msg] } });
    }
  }
  let c = null;
  if (body.caseId) {
    c = await loadCase(ctx, body.caseId);
    if (String(c.partnerId) !== String(p._id)) throw ApiError.badRequest('That case is not with this W&S vendor');
    log(ctx, c, `Paid ${rupeesText(body.amount)} to ${p.name}${acc ? ` from ${acc.name}` : ''}`);
    await c.save();
  }
  const pay = await PartnerPayment.create({ ...body, mode, accountId: acc?._id, caseId: body.caseId || undefined, tenantId: ctx.tenantId, partnerId: p._id, by: ctx.userId, byName: ctx.userName });
  if (acc) {
    const note = ['W&S vendor payment', c && label(c), body.reference, body.note].filter(Boolean).join(' · ').slice(0, 500);
    const entry = await AccountEntry.create({ tenantId: ctx.tenantId, kind: 'payment', date: new Date(`${pay.paidOn}T12:00:00+05:30`), accountId: acc._id, amount: pay.amount, party: p.name, note, createdBy: ctx.userId });
    pay.entryId = entry._id;
    await pay.save();
    emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  }
  await audit(ctx, 'warranty.partner_pay', { entity: 'PartnerPayment', entityId: pay._id, summary: `Paid ${rupeesText(pay.amount)} to ${p.name}${acc ? ` from ${acc.name}` : ''}` });
  changed(ctx);
  return pay;
}

export async function removePartnerPayment(ctx, id) {
  const pay = await findScoped(PartnerPayment, ctx, id);
  pay.deletedAt = new Date();
  pay.deletedBy = ctx.userId;
  await pay.save();
  // Its "money out" entry leaves the account too.
  if (pay.entryId) {
    await AccountEntry.updateOne({ tenantId: ctx.tenantId, _id: pay.entryId, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  }
  await audit(ctx, 'warranty.partner_pay_delete', { entity: 'PartnerPayment', entityId: pay._id, summary: `Deleted a W&S vendor payment of ${rupeesText(pay.amount)}` });
  changed(ctx);
}

// ---------------- Engineers to pick for an on-site case ----------------

/**
 * Service engineers with how available they are today: free, busy (open jobs), away (leave,
 * week-off, or with attendance on not checked in yet / checked out) and short permission. Only
 * counts, no job or customer details, so the warranty desk sees no more than it needs to choose who
 * takes care of a product. presence: 'in', 'out' or 'not_in' today; null when attendance is off.
 */
export async function engineerChoices(ctx) {
  const board = await engineersBoard(ctx);
  const presence = (e) => (!board.attendance ? null : e.checkOut ? 'out' : e.checkIn ? 'in' : 'not_in');
  return board.engineers.map((e) => ({ id: e.id, name: e.name, role: e.role, state: e.state, jobs: e.jobs.length, leave: e.leave, permission: e.permission || null, presence: presence(e) }));
}

// ---------------- Overdue alerts (module job) ----------------

/** Once a day, tell the warranty desk which cases are overdue with W&S vendors. */
export function overdueDigest({ tenantId, now = new Date() }) {
  return runWithTenant(tenantId, () => digest(tenantId, now));
}

async function digest(tenantId, now) {
  const ctx = { tenantId };
  const day = localDate('Asia/Kolkata', now);
  const late = await WarrantyCase.find({ tenantId, status: 'With partner', expectedBackOn: { $lt: day } }).populate({ path: 'partnerId', select: 'name' }).select('caseNo item partnerId expectedBackOn branchId engineerId createdBy').limit(50);
  if (!late.length) return 0;
  const sent = await getSetting(ctx, 'warranty.alerts', {});
  if (sent.digestOn === day) return 0;
  await setSetting(ctx, 'warranty.alerts', { digestOn: day });
  // The warranty desk: everyone who may update cases now. Each one hears only about the cases the guard lets that login be told of: those of
  // the branches they work in (every branch for an organization-wide role) and, for a role that covers only its own or its team's cases,
  // those whose engineer or creator it covers.
  const desk = await usersWithPerm(ctx, 'warranty.edit', { limit: 0 });
  const ids = desk.map((u) => u._id);
  const mayRead = new Map(); // case → the desk logins that may be told of it
  for (const c of late) {
    const verdicts = await judge(tenantId, ids, { type: 'warranty.overdue', branchId: c.branchId, ownerId: [c.engineerId, c.createdBy] });
    mayRead.set(String(c._id), new Set([...verdicts].filter(([, d]) => d.ok).map(([id]) => id)));
  }
  let told = 0;
  for (const u of desk) {
    const mine = late.filter((c) => mayRead.get(String(c._id))?.has(String(u._id)));
    if (!mine.length) continue;
    const body = mine.slice(0, 5).map((c) => `#${c.caseNo} ${c.item} (${c.partnerId?.name || 'vendor'}, due ${c.expectedBackOn})`).join('; ');
    const n = await notify(tenantId, u._id, { type: 'warranty.overdue', title: `${mine.length} warranty case(s) overdue with W&S vendors`, body, link: '/warranty?tab=overdue' });
    if (n) told += 1;
  }
  return told;
}
