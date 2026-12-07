import { Customer, Service, Payment, nextSeq } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import * as billing from '../../services/billing.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { findScoped, assertTenantRef, assertTenantUser, localDate } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { can, scopeFilter, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { emitToTenant } from '../../realtime/socket.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { WarrantyCase, ServicePartner, PartnerPayment, OPEN_CASE_STATUSES } from './model.js';
import { usersWithPerm, rupeesText } from './common.js';

const SCOPE = ['engineerId', 'createdBy'];
const POP = [
  { path: 'customerId', select: 'name company phone whatsapp address' },
  { path: 'engineerId', select: 'name phone' },
  { path: 'partnerId', select: 'name company phone turnaroundDays' },
  { path: 'serviceId', select: 'ticketNo status' },
  { path: 'convertedServiceId', select: 'ticketNo status' },
];
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'warranty' });
const today = () => localDate();
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const log = (ctx, c, text, extra = {}) => c.history.push({ text, by: ctx.userId, byName: ctx.userName, at: new Date(), ...extra });
const label = (c) => `W&S #${c.caseNo}`;

/** Allowed status changes. Pending states: "In repair" (our engineer) and "Awaiting customer" (approval, pickup or payment). */
export const CASE_FLOW = {
  Received: ['In repair', 'With partner', 'Awaiting customer', 'Delivered', 'Cancelled'],
  'In repair': ['Awaiting customer', 'Delivered', 'With partner', 'Cancelled'],
  'With partner': ['Back from partner'],
  'Back from partner': ['Awaiting customer', 'Delivered', 'With partner', 'In repair'],
  'Awaiting customer': ['Delivered', 'In repair', 'With partner', 'Cancelled'],
  Delivered: ['Closed'],
  Closed: [],
  Cancelled: [],
};
const TABS = {
  open: { status: { $in: OPEN_CASE_STATUSES } },
  closed: { status: { $in: ['Closed', 'Cancelled'] } },
  all: {},
};
const overdueFilter = () => ({ status: 'With partner', expectedBackOn: { $lt: today() } });
const loadCase = (ctx, id) => findScoped(WarrantyCase, ctx, id, SCOPE);
const isEngineer = (ctx, c) => c.engineerId && String(c.engineerId._id || c.engineerId) === String(ctx.userId);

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
  if (q.serviceId) f.$and = [{ $or: [{ serviceId: assertId(q.serviceId) }, { convertedServiceId: assertId(q.serviceId) }] }];
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const custIds = (await Customer.find({ tenantId: ctx.tenantId, $or: [{ name: rx }, { phone: rx }, { company: rx }] }).limit(200).select('_id')).map((c) => c._id);
    const or = [{ item: rx }, { brand: rx }, { model: rx }, { serial: rx }, { docketNo: rx }, { customerId: { $in: custIds } }];
    if (/^\d+$/.test(q.q)) or.push({ caseNo: Number(q.q) });
    f.$and = [...(f.$and || []), { $or: or }];
  }
  const paging = parsePaging(q);
  const [rows, total, byStatus, overdue] = await Promise.all([
    WarrantyCase.find(f).sort({ updatedAt: -1 }).skip(paging.skip).limit(paging.limit).populate(POP).select('-history -transport'),
    WarrantyCase.countDocuments(f),
    WarrantyCase.aggregate([{ $match: { ...base, deletedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    WarrantyCase.countDocuments({ ...base, ...overdueFilter() }),
  ]);
  const received = await receivedFor(ctx, rows);
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  counts.open = OPEN_CASE_STATUSES.reduce((a, s) => a + (counts[s] || 0), 0);
  counts.closed = (counts.Closed || 0) + (counts.Cancelled || 0);
  counts.all = byStatus.reduce((a, r) => a + r.n, 0);
  counts.overdue = overdue;
  const t = today();
  const data = rows.map((c) => ({ ...c.toJSON(), overdue: c.status === 'With partner' && !!c.expectedBackOn && c.expectedBackOn < t, received: received.get(String(c._id)) || 0 }));
  return { data, meta: { ...pageMeta(total, paging), counts } };
}

export async function get(ctx, id) {
  const c = await loadCase(ctx, id);
  await c.populate(POP);
  const [photos, payments, partnerPayments] = await Promise.all([
    loadFiles(ctx, c.photoIds),
    c.customerPaymentIds?.length ? Payment.find({ tenantId: ctx.tenantId, _id: { $in: c.customerPaymentIds } }).sort({ receivedAt: -1 }).populate({ path: 'receivedBy', select: 'name' }) : [],
    PartnerPayment.find({ tenantId: ctx.tenantId, caseId: c._id }).sort({ paidOn: -1 }),
  ]);
  const received = payments.reduce((a, p) => a + p.amount, 0);
  const partnerPaid = partnerPayments.reduce((a, p) => a + p.amount, 0);
  const edit = can(ctx, 'warranty.edit');
  return {
    ...c.toJSON(), photos, payments, partnerPayments, money: money(c, received, partnerPaid),
    overdue: c.status === 'With partner' && !!c.expectedBackOn && c.expectedBackOn < today(),
    next: edit ? CASE_FLOW[c.status] : [],
    can: { edit, engineer: isEngineer(ctx, c), delete: can(ctx, 'warranty.delete'), pay: edit && can(ctx, 'payments.create'), convert: edit && can(ctx, 'services.create') && !c.convertedServiceId },
  };
}

async function validateRefs(ctx, body) {
  if (body.engineerId) await assertTenantUser(ctx, body.engineerId, 'Engineer');
  if (body.partnerId) {
    const p = await assertTenantRef(ServicePartner, ctx, body.partnerId, 'Service partner');
    if (!p.active) throw ApiError.badRequest('This service partner is inactive');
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
  await validateRefs(ctx, body);
  const photos = await assertFiles(ctx, body.photoIds || [], { purpose: 'warranty.photo' });
  const handling = body.handling || (body.partnerId ? 'offsite' : body.engineerId ? 'onsite' : 'undecided');
  const caseNo = await nextSeq(ctx.tenantId, 'warranty');
  const c = await WarrantyCase.create({
    ...body, handling, tenantId: ctx.tenantId, caseNo, status: 'Received', receivedOn: body.receivedOn || today(), createdBy: ctx.userId,
    photoIds: photos.map((f) => f._id), customerCharge: body.chargeType === 'paid' ? body.customerCharge || 0 : 0,
    history: [{ to: 'Received', text: body.serviceId ? 'Case opened from a service ticket' : 'Case opened', by: ctx.userId, byName: ctx.userName }],
  });
  await linkFiles(ctx, photos, { kind: 'WarrantyCase', id: c._id });
  await audit(ctx, 'warranty.create', { entity: 'WarrantyCase', entityId: c._id, summary: `Opened ${label(c)} for ${customer.name}: ${c.item}` });
  if (c.engineerId && String(c.engineerId) !== String(ctx.userId)) await notify(ctx.tenantId, c.engineerId, { type: 'warranty.assigned', title: `${label(c)} assigned to you`, body: c.item, link: `/warranty/${c._id}` });
  changed(ctx);
  return c;
}

export async function update(ctx, id, body) {
  const c = await loadCase(ctx, id);
  if (['Closed', 'Cancelled'].includes(c.status)) throw ApiError.badRequest(`A ${c.status.toLowerCase()} case cannot be edited`);
  await validateRefs(ctx, body);
  if (c.status === 'With partner' && body.partnerId === null) throw ApiError.badRequest('The product is with the partner; record it back first');
  const prevEngineer = c.engineerId && String(c.engineerId);
  Object.assign(c, body);
  if (body.chargeType === 'free') c.customerCharge = 0;
  if (body.partnerId) c.handling = body.handling || 'offsite';
  if (body.engineerId && !body.partnerId && c.handling === 'undecided') c.handling = 'onsite';
  const [received] = (await receivedFor(ctx, [c])).values();
  if ((received || 0) > (c.chargeType === 'paid' ? c.customerCharge : 0)) throw ApiError.badRequest('The charge cannot be less than what the customer already paid');
  log(ctx, c, 'Details updated');
  await c.save();
  await audit(ctx, 'warranty.update', { entity: 'WarrantyCase', entityId: c._id, summary: `Updated ${label(c)}` });
  if (c.engineerId && String(c.engineerId) !== prevEngineer && String(c.engineerId) !== String(ctx.userId)) await notify(ctx.tenantId, c.engineerId, { type: 'warranty.assigned', title: `${label(c)} assigned to you`, body: c.item, link: `/warranty/${c._id}` });
  changed(ctx);
  return get(ctx, id);
}

export async function setStatus(ctx, id, { status, note, date }) {
  const c = await loadCase(ctx, id);
  if (c.status === status) return get(ctx, id);
  if (!CASE_FLOW[c.status]?.includes(status)) throw ApiError.badRequest(`Cannot move from "${c.status}" to "${status}"`);
  const on = date || today();
  if (status === 'With partner') {
    if (!c.partnerId) throw ApiError.badRequest('Choose the service partner first');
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
  if (status === 'Closed') {
    const [received] = (await receivedFor(ctx, [c])).values();
    const left = (c.chargeType === 'paid' ? c.customerCharge : 0) - (received || 0);
    if (left > 0) throw ApiError.badRequest(`Collect ${rupeesText(left)} from the customer, or mark the case free, before closing`);
    c.closeNote = note;
  }
  if (status === 'Cancelled') {
    if (!note) throw ApiError.badRequest('Give a reason for cancelling');
    c.cancelReason = note;
  }
  log(ctx, c, note || `Status: ${status}`, { from: c.status, to: status });
  c.status = status;
  await c.save();
  await audit(ctx, 'warranty.status', { entity: 'WarrantyCase', entityId: c._id, summary: `${label(c)} → ${status}` });
  if (c.createdBy && String(c.createdBy) !== String(ctx.userId)) await notify(ctx.tenantId, c.createdBy, { type: 'warranty.status', title: `${label(c)} is now ${status}`, body: c.item, link: `/warranty/${c._id}` });
  changed(ctx);
  return get(ctx, id);
}

export async function addNote(ctx, id, { text }) {
  const c = await loadCase(ctx, id);
  if (!can(ctx, 'warranty.edit') && !isEngineer(ctx, c)) throw ApiError.forbidden('Only the engineer on this case or the warranty desk can add notes');
  log(ctx, c, text);
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

export async function addTransport(ctx, id, body) {
  const c = await loadCase(ctx, id);
  if (c.status === 'Cancelled') throw ApiError.badRequest('This case is cancelled');
  if (['to_partner', 'from_partner'].includes(body.leg) && !c.partnerId) throw ApiError.badRequest('Choose the service partner first');
  c.transport.push({ ...body, by: ctx.userId, byName: ctx.userName, at: new Date() });
  if (body.leg === 'to_partner' && body.docket && !c.docketNo) c.docketNo = body.docket;
  const what = { from_customer: 'Received from customer', to_partner: 'Sent to partner', from_partner: 'Received back from partner', to_customer: 'Sent to customer' }[body.leg];
  log(ctx, c, `${what} on ${body.date}${body.courier ? ` by ${body.courier}` : body.person ? ` by hand (${body.person})` : ''}${body.docket ? `, docket ${body.docket}` : ''}`);
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

export async function removeTransport(ctx, id, tid) {
  const c = await loadCase(ctx, id);
  const t = c.transport.id(assertId(tid));
  if (!t) throw ApiError.notFound('Transport entry not found');
  c.transport.pull(t._id);
  log(ctx, c, 'Transport entry removed');
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

export async function addPhotos(ctx, id, { fileIds }) {
  const c = await loadCase(ctx, id);
  if (!can(ctx, 'warranty.edit') && !isEngineer(ctx, c)) throw ApiError.forbidden('Only the engineer on this case or the warranty desk can add photos');
  if (['Closed', 'Cancelled'].includes(c.status)) throw ApiError.badRequest('This case is closed');
  const files = await assertFiles(ctx, fileIds, { purpose: 'warranty.photo' });
  const have = new Set(c.photoIds.map(String));
  const fresh = files.filter((f) => !have.has(String(f._id)));
  if (c.photoIds.length + fresh.length > 16) throw ApiError.badRequest('A case can have up to 16 photos');
  c.photoIds.push(...fresh.map((f) => f._id));
  await c.save();
  await linkFiles(ctx, fresh, { kind: 'WarrantyCase', id: c._id });
  changed(ctx);
  return get(ctx, id);
}

/** Payment from the customer for a chargeable repair, recorded through billing (Payments ledger). */
export async function customerPayment(ctx, id, { amount, mode, reference, receivedAt }) {
  const c = await loadCase(ctx, id);
  if (c.chargeType !== 'paid') throw ApiError.badRequest('This case is free for the customer');
  if (c.status === 'Cancelled') throw ApiError.badRequest('This case is cancelled');
  const [received] = (await receivedFor(ctx, [c])).values();
  const left = c.customerCharge - (received || 0);
  if (amount > left) throw ApiError.badRequest(`Amount exceeds the balance of ${rupeesText(Math.max(0, left))}`);
  const p = await billing.recordPayment(ctx, { customerId: String(c.customerId), amount, mode, reference, receivedAt, note: `${label(c)}: ${c.item}` });
  c.customerPaymentIds.push(p._id);
  log(ctx, c, `Received ${rupeesText(amount)} from the customer (${mode})`);
  await c.save();
  changed(ctx);
  return get(ctx, id);
}

export async function convert(ctx, id) {
  const c = await loadCase(ctx, id);
  if (c.convertedServiceId) throw ApiError.conflict('This case already has a service ticket');
  if (c.status === 'Cancelled') throw ApiError.badRequest('This case is cancelled');
  const what = [c.item, c.brand, c.model].filter(Boolean).join(' ');
  const s = await desk.create(ctx, {
    customerId: String(c.customerId), kind: 'Service', issueType: c.kind === 'Warranty' ? 'Warranty' : 'Repair', priority: 'Normal',
    description: `From ${label(c)}: ${what}${c.serial ? ` (S/N ${c.serial})` : ''}${c.problem ? ` — ${c.problem}` : ''}`.slice(0, 4000),
    technicianId: c.engineerId && can(ctx, 'services.assign') ? String(c.engineerId) : undefined,
  });
  c.convertedServiceId = s._id;
  log(ctx, c, `Service ticket #${s.ticketNo} created from this case`);
  await c.save();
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

async function partnerTotals(ctx, ids) {
  if (!ids.length) return new Map();
  const [cases, pays] = await Promise.all([
    WarrantyCase.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, partnerId: { $in: ids }, status: { $ne: 'Cancelled' } } },
      { $group: { _id: '$partnerId', cases: { $sum: 1 }, charges: { $sum: '$partnerCharge' }, holding: { $sum: { $cond: [{ $eq: ['$status', 'With partner'] }, 1, 0] } } } },
    ]),
    PartnerPayment.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, partnerId: { $in: ids } } }, { $group: { _id: '$partnerId', paid: { $sum: '$amount' } } }]),
  ]);
  const out = new Map(ids.map((i) => [String(i), { cases: 0, charges: 0, holding: 0, paid: 0 }]));
  for (const r of cases) Object.assign(out.get(String(r._id)), { cases: r.cases, charges: r.charges, holding: r.holding });
  for (const r of pays) out.get(String(r._id)).paid = r.paid;
  for (const v of out.values()) v.balance = v.charges - v.paid;
  return out;
}

export async function listPartners(ctx, { q, active } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (active === 'true') f.active = true;
  if (q) { const rx = new RegExp(escapeRegex(q), 'i'); f.$or = [{ name: rx }, { company: rx }, { phone: rx }, { handles: rx }]; }
  const rows = await ServicePartner.find(f).sort({ active: -1, name: 1 }).limit(300);
  const totals = await partnerTotals(ctx, rows.map((p) => p._id));
  return rows.map((p) => ({ ...p.toJSON(), ...totals.get(String(p._id)) }));
}

export async function getPartner(ctx, id) {
  const p = await findScoped(ServicePartner, ctx, id);
  const [cases, payments, totals] = await Promise.all([
    WarrantyCase.find({ tenantId: ctx.tenantId, partnerId: p._id }).sort({ updatedAt: -1 }).limit(200).populate({ path: 'customerId', select: 'name' }).select('caseNo item brand model status partnerCharge sentOn expectedBackOn backOn customerId'),
    PartnerPayment.find({ tenantId: ctx.tenantId, partnerId: p._id }).sort({ paidOn: -1, createdAt: -1 }).limit(200).populate({ path: 'caseId', select: 'caseNo' }),
    partnerTotals(ctx, [p._id]),
  ]);
  return { partner: p, cases, payments, totals: totals.get(String(p._id)) };
}

export async function createPartner(ctx, body) {
  const p = await ServicePartner.create({ ...body, tenantId: ctx.tenantId });
  await audit(ctx, 'warranty.partner_create', { entity: 'ServicePartner', entityId: p._id, summary: `Added service partner ${p.name}` });
  changed(ctx);
  return p;
}

export async function updatePartner(ctx, id, body) {
  const p = await findScoped(ServicePartner, ctx, id);
  Object.assign(p, body);
  await p.save();
  await audit(ctx, 'warranty.partner_update', { entity: 'ServicePartner', entityId: p._id, summary: `Updated service partner ${p.name}` });
  changed(ctx);
  return p;
}

export async function payPartner(ctx, id, body) {
  const p = await findScoped(ServicePartner, ctx, id);
  if (body.caseId) {
    const c = await loadCase(ctx, body.caseId);
    if (String(c.partnerId) !== String(p._id)) throw ApiError.badRequest('That case is not with this partner');
    log(ctx, c, `Paid ${rupeesText(body.amount)} to ${p.name}`);
    await c.save();
  }
  const pay = await PartnerPayment.create({ ...body, caseId: body.caseId || undefined, tenantId: ctx.tenantId, partnerId: p._id, by: ctx.userId, byName: ctx.userName });
  await audit(ctx, 'warranty.partner_pay', { entity: 'PartnerPayment', entityId: pay._id, summary: `Paid ${rupeesText(pay.amount)} to ${p.name}` });
  changed(ctx);
  return pay;
}

export async function removePartnerPayment(ctx, id) {
  const pay = await findScoped(PartnerPayment, ctx, id);
  pay.deletedAt = new Date();
  pay.deletedBy = ctx.userId;
  await pay.save();
  await audit(ctx, 'warranty.partner_pay_delete', { entity: 'PartnerPayment', entityId: pay._id, summary: `Deleted a partner payment of ${rupeesText(pay.amount)}` });
  changed(ctx);
}

// ---------------- Overdue alerts (module job) ----------------

/** Once a day, tell the warranty desk which cases are overdue with partners. */
export function overdueDigest({ tenantId, now = new Date() }) {
  return runWithTenant(tenantId, () => digest(tenantId, now));
}

async function digest(tenantId, now) {
  const ctx = { tenantId };
  const day = localDate('Asia/Kolkata', now);
  const late = await WarrantyCase.find({ tenantId, status: 'With partner', expectedBackOn: { $lt: day } }).populate({ path: 'partnerId', select: 'name' }).select('caseNo item partnerId expectedBackOn').limit(50);
  if (!late.length) return 0;
  const sent = await getSetting(ctx, 'warranty.alerts', {});
  if (sent.digestOn === day) return 0;
  await setSetting(ctx, 'warranty.alerts', { digestOn: day });
  const body = late.slice(0, 5).map((c) => `#${c.caseNo} ${c.item} (${c.partnerId?.name || 'partner'}, due ${c.expectedBackOn})`).join('; ');
  const users = await usersWithPerm(ctx, 'warranty.edit');
  for (const u of users) await notify(tenantId, u._id, { type: 'warranty.overdue', title: `${late.length} warranty case(s) overdue with partners`, body, link: '/warranty?tab=overdue' });
  return users.length;
}
