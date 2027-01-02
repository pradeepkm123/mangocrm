import mongoose from 'mongoose';
import { Service, Payment, BillingDoc, Customer, Product, User, nextSeq } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import * as billing from '../../services/billing.service.js';
import { openableIds } from '../../services/openable.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { resolveRange } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { can, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex } from '../../utils/query.js';
import { computeTotals } from '../../utils/money.js';
import { emitToTenant } from '../../realtime/socket.js';
import { MaterialIssue, FieldCollection, WarrantyCase } from './model.js';
import { raiseIssues } from './materials.service.js';
import { ensureReport, waFor } from './report.service.js';
import { voiceList, lastAssignedAt } from './visits.service.js';
import { OPEN_WORK, due, outstanding, loadTicket, isCrew, assertCrewOr, assertOpen, history, notifyPerm, rupeesText, ticketOwners } from './common.js';

const ORDER = { 'In Progress': 0, Assigned: 1, 'Work Pending': 2 };
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
const mine = (ctx) => ({ $or: [{ technicianId: ctx.userId }, { helperId: ctx.userId }] });
const CARD_POP = [
  { path: 'customerId', select: 'name company phone whatsapp address city' },
  { path: 'technicianId', select: 'name phone' },
  { path: 'helperId', select: 'name phone' },
];

/** Compact job card for the technician's lists. */
function card(ctx, s) {
  const o = s.toJSON();
  return {
    id: o.id, ticketNo: o.ticketNo, kind: o.kind, status: o.status, priority: o.priority, issueType: o.issueType, description: o.description,
    scheduledAt: o.scheduledAt, startedAt: o.startedAt, doneAt: o.doneAt, createdAt: o.createdAt, address: o.address,
    customer: o.customerId, technician: o.technicianId, helper: o.helperId, siteLocation: o.siteLocation, mapUrl: o.mapUrl,
    role: String(s.technicianId?._id || s.technicianId) === String(ctx.userId) ? 'tech' : 'helper',
    charges: o.charges, discount: o.discount, paid: o.paid, due: due(s), pendingReason: o.pendingReason,
    discountPending: o.discountRequest?.status === 'pending',
    custody: (s.materials || []).reduce((a, m) => a + (outstanding(m) > 0 ? 1 : 0), 0),
  };
}

// ---------------- Technician dashboard & My Jobs ----------------

export async function dashboard(ctx) {
  const today = resolveRange({ range: 'today' });
  const month = resolveRange({ range: 'month' });
  const m = mine(ctx);
  const doneIn = (r) => ({ $or: [{ doneAt: { $gte: r.from, $lt: r.to } }, { doneAt: null, status: 'Resolved', completedAt: { $gte: r.from, $lt: r.to } }] });
  const [byStatus, doneToday, doneMonth, todayJobs, upcoming, collected, withMe, custodyRows, openIssues, myDiscounts, toDecide, myRequests] = await Promise.all([
    Service.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, ...m } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Service.countDocuments({ tenantId: ctx.tenantId, $and: [m, doneIn(today)] }),
    Service.countDocuments({ tenantId: ctx.tenantId, $and: [m, doneIn(month)] }),
    Service.find({ tenantId: ctx.tenantId, ...m, status: { $in: OPEN_WORK }, $and: [{ $or: [{ scheduledAt: null }, { scheduledAt: { $lt: today.to } }, { status: 'In Progress' }] }] })
      .sort({ status: 1, scheduledAt: 1, createdAt: 1 }).limit(50).populate(CARD_POP),
    Service.find({ tenantId: ctx.tenantId, ...m, status: { $in: ['Assigned', 'Work Pending'] }, scheduledAt: { $gte: today.to, $lt: new Date(today.to.getTime() + 14 * 864e5) } })
      .sort({ scheduledAt: 1 }).limit(30).populate(CARD_POP),
    Payment.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, receivedBy: ctx.userId, receivedAt: { $gte: today.from, $lt: today.to } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    FieldCollection.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, userId: ctx.userId, status: 'with_collector' } },
      { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: 'p' } },
      { $match: { 'p.0': { $exists: true }, 'p.deletedAt': null } },
      { $group: { _id: '$mode', total: { $sum: '$amount' }, n: { $sum: 1 } } },
    ]),
    Service.find({ tenantId: ctx.tenantId, ...m, 'materials.status': 'issued' }).select('ticketNo status materials').limit(200),
    MaterialIssue.countDocuments({ tenantId: ctx.tenantId, status: { $ne: 'closed' }, ...m }),
    Service.find({ tenantId: ctx.tenantId, ...m, 'discountRequest.status': 'pending' }).select('ticketNo discountRequest').limit(20),
    can(ctx, 'services.assign') ? Service.countDocuments({ tenantId: ctx.tenantId, 'discountRequest.status': 'pending' }) : 0,
    Service.countDocuments({ tenantId: ctx.tenantId, ...m, materials: { $elemMatch: { status: 'requested', requestedBy: ctx.userId } } }),
  ]);
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  const custody = custodyRows.flatMap((s) => s.materials.filter((x) => outstanding(x) > 0).map((x) => ({ serviceId: String(s._id), ticketNo: s.ticketNo, name: x.name, qty: outstanding(x), unit: x.unit })));
  return {
    date: today.today,
    counts: {
      new: counts.Assigned || 0, inProgress: counts['In Progress'] || 0, pending: counts['Work Pending'] || 0,
      awaiting: counts['Awaiting Payment'] || 0, doneToday, doneMonth, doneTotal: counts.Resolved || 0,
    },
    today: todayJobs.map((s) => card(ctx, s)).sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9)),
    upcoming: upcoming.map((s) => card(ctx, s)),
    collections: { today: collected[0]?.total || 0, todayCount: collected[0]?.n || 0, withMe: withMe.reduce((a, r) => a + r.total, 0), withMeByMode: withMe.map((r) => ({ mode: r._id, total: r.total, n: r.n })) },
    custody,
    openIssues,
    discounts: { mine: myDiscounts.map((s) => ({ serviceId: String(s._id), ticketNo: s.ticketNo, amount: s.discountRequest.amount, reason: s.discountRequest.reason, at: s.discountRequest.requestedAt })), toDecide },
    materialRequests: myRequests,
  };
}

export async function myJobs(ctx, { tab = 'open', role = 'all', q }) {
  const today = resolveRange({ range: 'today' });
  const TAB = {
    today: { status: { $in: OPEN_WORK }, $or: [{ scheduledAt: null }, { scheduledAt: { $lt: today.to } }, { status: 'In Progress' }] },
    upcoming: { status: { $in: ['Assigned', 'Work Pending'] }, scheduledAt: { $gte: today.to } },
    open: { status: { $in: [...OPEN_WORK, 'Awaiting Payment'] } },
    new: { status: 'Assigned' },
    in_progress: { status: 'In Progress' },
    pending: { status: 'Work Pending' },
    awaiting: { status: 'Awaiting Payment' },
    done: { status: 'Resolved' },
  }[tab];
  const { $or: tabOr, ...tabRest } = TAB;
  const base = { tenantId: ctx.tenantId, ...tabRest };
  const and = tabOr ? [{ $or: tabOr }] : [];
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    const custIds = (await Customer.find({ tenantId: ctx.tenantId, $or: [{ name: rx }, { phone: rx }, { company: rx }] }).limit(200).select('_id')).map((c) => c._id);
    and.push({ $or: [{ customerId: { $in: custIds } }, { issueType: rx }, ...(/^\d+$/.test(q) ? [{ ticketNo: Number(q) }] : [])] });
  }
  const who = role === 'tech' ? { technicianId: ctx.userId } : role === 'helper' ? { helperId: ctx.userId } : mine(ctx);
  const sort = tab === 'done' ? { completedAt: -1 } : tab === 'upcoming' ? { scheduledAt: 1 } : { scheduledAt: 1, createdAt: -1 };
  const [rows, tech, helper] = await Promise.all([
    Service.find({ ...base, $and: [...and, who] }).sort(sort).limit(100).populate(CARD_POP).select('-notes -history -photos'),
    Service.countDocuments({ ...base, $and: [...and, { technicianId: ctx.userId }] }),
    Service.countDocuments({ ...base, $and: [...and, { helperId: ctx.userId }] }),
  ]);
  const data = rows.map((s) => card(ctx, s));
  if (tab === 'today' || tab === 'open') data.sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9)); // stable: keeps visit-time order within a status
  return { data, roles: { tech, helper } };
}

// ---------------- Ticket workflow block ----------------

/** Where the customer is: this ticket's pin, else the latest pin on another ticket of the customer. */
async function customerLocation(ctx, s) {
  let pin = s.siteLocation?.lat != null ? { ...s.siteLocation.toObject(), fromTicketNo: null } : null;
  if (!pin) {
    const other = await Service.findOne({ tenantId: ctx.tenantId, customerId: s.customerId, _id: { $ne: s._id }, 'siteLocation.lat': { $ne: null } })
      .sort({ 'siteLocation.at': -1 }).select('ticketNo siteLocation');
    if (other) pin = { ...other.siteLocation.toObject(), fromTicketNo: other.ticketNo };
  }
  if (pin && !pin.byName && pin.by) pin.byName = (await User.findOne({ tenantId: ctx.tenantId, _id: pin.by }).select('name'))?.name;
  return pin ? { lat: pin.lat, lng: pin.lng, accuracy: pin.accuracy, at: pin.at, byName: pin.byName || null, source: pin.source || null, fromTicketNo: pin.fromTicketNo } : null;
}

const photoOf = (byId) => (p) => byId.get(String(p.fileId)) && { ...byId.get(String(p.fileId)), stage: p.stage, at: p.at, by: String(p.by || '') };

export async function jobDetail(ctx, id) {
  const s = await loadTicket(ctx, id);
  const allocPhotos = s.allocations.flatMap((a) => a.photos.map((p) => p.fileId));
  const [photos, signs, issues, cases, collections, previous, creator, voice, location, wa] = await Promise.all([
    loadFiles(ctx, [...s.photos.map((p) => p.fileId), ...allocPhotos]),
    loadFiles(ctx, [s.signature?.fileId, s.engineerSignature?.fileId].filter(Boolean)),
    MaterialIssue.find({ tenantId: ctx.tenantId, serviceId: s._id }).sort({ createdAt: -1 }),
    can(ctx, 'warranty.view') ? WarrantyCase.find({ tenantId: ctx.tenantId, $or: [{ serviceId: s._id }, { convertedServiceId: s._id }] }).select('caseNo item status partnerId serviceId').populate({ path: 'partnerId', select: 'name' }) : [],
    FieldCollection.find({ tenantId: ctx.tenantId, serviceId: s._id }).populate({ path: 'userId', select: 'name' }),
    Service.countDocuments({ tenantId: ctx.tenantId, customerId: s.customerId, _id: { $ne: s._id } }).setOptions({ allBranches: true }),
    s.createdBy ? User.findOne({ tenantId: ctx.tenantId, _id: s.createdBy }).select('name title roleId').populate({ path: 'roleId', select: 'name' }) : null,
    voiceList(ctx, s),
    customerLocation(ctx, s),
    waFor(ctx, s),
  ]);
  const byId = new Map(photos.map((f) => [f.id, f]));
  const signFile = (x) => (x?.fileId ? signs.find((f) => f.id === String(x.fileId)) : null);
  const crew = isCrew(ctx, s);
  const report = s.doneAt && s.status !== 'Cancelled' ? await ensureReport(ctx, s) : null;
  // What the store holds now of each stocked product on the work form.
  const stockIds = [...new Set(s.materials.filter((m) => m.productId).map((m) => String(m.productId)))];
  const stocked = stockIds.length ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: stockIds }, trackStock: true }).select('stock') : [];
  return {
    photos: s.photos.map(photoOf(byId)).filter(Boolean),
    signature: signFile(s.signature) ? { ...signFile(s.signature), name: s.signature.name, at: s.signature.at } : null,
    engineerSignature: signFile(s.engineerSignature) ? { ...signFile(s.engineerSignature), name: s.engineerSignature.name, at: s.engineerSignature.at } : null,
    parts: desk.chargeParts(s),
    issues,
    // A case on this ticket can belong to another engineer: listed, but marked so it is not linked.
    cases: await (async () => {
      const open = await openableIds(ctx, 'warranty', cases.map((c) => c._id));
      return cases.map((c) => (open.has(String(c._id)) ? c : { ...c.toJSON(), open: false }));
    })(),
    collections,
    previous,
    createdByName: creator?.name || null,
    // As chat shows people: their job title, else their role.
    createdByRole: creator?.title || creator?.roleId?.name || null,
    assignedAt: lastAssignedAt(s),
    allocations: s.allocations.map((a) => ({ ...a.toJSON(), photos: a.photos.map(photoOf(byId)).filter(Boolean) })),
    voice,
    location,
    wa,
    report,
    custody: s.materials.filter((m) => outstanding(m) > 0).map((m) => ({ id: String(m._id), name: m.name, qty: outstanding(m), unit: m.unit })),
    stock: Object.fromEntries(stocked.map((p) => [String(p._id), p.stock])),
    // Office billing: lines to start the quotation from, and whether finished work waits for the bill
    // (the Billing stage; work re-opened or re-allocated is not waiting yet).
    quoteSuggest: suggestedLines(s),
    awaitingBill: s.status === 'Awaiting Payment' && awaitingBill(s),
    can: {
      crew,
      work: crew || can(ctx, 'services.assign'),
      decide: can(ctx, 'services.assign'),
      issue: can(ctx, 'materials.approve'),
      request: can(ctx, 'materials.use') && (crew || can(ctx, 'materials.approve')),
      price: can(ctx, 'materials.approve') || can(ctx, 'services.assign'),
      collect: can(ctx, 'payments.create') || (crew && can(ctx, 'services.edit')),
      bill: can(ctx, 'billing.create'),
      quote: can(ctx, 'services.assign') || can(ctx, 'billing.create'),
      confirmCollection: can(ctx, 'payments.create'),
      warranty: can(ctx, 'warranty.create'),
      reallocate: can(ctx, 'services.assign'),
      editCustomer: can(ctx, 'customers.edit'),
      voice: crew || can(ctx, 'services.assign'),
      approveReview: can(ctx, 'services.assign'),
      cancel: can(ctx, 'services.edit') && (crew || can(ctx, 'services.assign')),
      remove: can(ctx, 'services.delete'),
    },
  };
}

export async function start(ctx, id, { lat, lng, accuracy, note }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  if (s.status === 'In Progress') throw ApiError.conflict('Work has already started');
  if (!['Assigned', 'Work Pending'].includes(s.status)) throw ApiError.badRequest(`A ticket that is "${s.status}" cannot be started`);
  const resumed = s.status === 'Work Pending';
  const point = lat != null ? { lat, lng, accuracy, at: new Date(), by: ctx.userId, byName: ctx.userName } : null;
  const where = point ? `at ${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy ? ` (±${Math.round(accuracy)} m)` : ''}` : '(location not shared)';
  await desk.changeStatus(ctx, id, { status: 'In Progress', note: [resumed ? `Work resumed ${where}` : `Work started ${where}`, note].filter(Boolean).join(' — ') });
  const set = {};
  const push = [];
  if (point && (!s.startLocation?.lat || resumed)) set.startLocation = point;
  // On-site work: the technician's GPS at the start is the customer's location (first pin, or an update).
  if (point && (s.visitMode || 'onsite') === 'onsite') {
    const moved = s.siteLocation?.lat != null && (Math.abs(s.siteLocation.lat - lat) > 1e-4 || Math.abs(s.siteLocation.lng - lng) > 1e-4);
    if (!s.siteLocation?.lat || moved) {
      set.siteLocation = { ...point, source: 'work_start' };
      push.push({ from: 'In Progress', to: 'In Progress', by: ctx.userId, byName: ctx.userName, at: new Date(), note: moved ? 'Customer location updated from the site GPS at work start' : 'Customer location pinned from the site GPS at work start' });
    }
  }
  await Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, {
    ...(Object.keys(set).length ? { $set: set } : {}), $unset: { pendingReason: 1 }, ...(push.length ? { $push: { history: { $each: push } } } : {}),
  });
  return desk.get(ctx, id);
}

export async function pinLocation(ctx, id, { lat, lng, accuracy }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  s.siteLocation = { lat, lng, accuracy, at: new Date(), by: ctx.userId, byName: ctx.userName, source: 'manual' };
  history(ctx, s, `Customer location pinned (${lat.toFixed(5)}, ${lng.toFixed(5)})`);
  await s.save();
  changed(ctx);
  return desk.get(ctx, id);
}

const STAGE_LABEL = { before: 'Before', after: 'After', report: 'Report' };

export async function addPhotos(ctx, id, { fileIds, stage }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  if (s.status === 'Cancelled') throw ApiError.badRequest('This ticket is cancelled');
  const files = await assertFiles(ctx, fileIds, { purpose: 'service.photo' });
  if (files.some((f) => !f.mime.startsWith('image/'))) throw ApiError.badRequest('Only photos can be added here');
  const have = new Set(s.photos.map((p) => String(p.fileId)));
  const fresh = files.filter((f) => !have.has(String(f._id)));
  if (s.photos.length + fresh.length > 30) throw ApiError.badRequest('A job can have up to 30 photos');
  for (const f of fresh) s.photos.push({ fileId: f._id, stage, by: ctx.userId, at: new Date() });
  if (fresh.length) history(ctx, s, `${fresh.length > 1 ? `${fresh.length} photos` : 'Photo'} uploaded (${STAGE_LABEL[stage] || stage})`);
  await s.save();
  await linkFiles(ctx, fresh, { kind: 'Service', id: s._id });
  changed(ctx);
  return jobDetail(ctx, id);
}

export async function removePhoto(ctx, id, fileId) {
  const s = await loadTicket(ctx, id);
  const p = s.photos.find((x) => String(x.fileId) === String(fileId));
  if (!p) throw ApiError.notFound('Photo not found');
  if (String(p.by) !== String(ctx.userId) && !can(ctx, 'services.assign')) throw ApiError.forbidden('Only the person who added the photo can remove it');
  s.photos = s.photos.filter((x) => String(x.fileId) !== String(fileId));
  history(ctx, s, `Photo removed (${STAGE_LABEL[p.stage] || p.stage || 'job'})`);
  await s.save();
  changed(ctx);
  return jobDetail(ctx, id);
}

/**
 * Extra work at the site, with a charge when there is one (0 = work only). The crew is told, unless
 * they added it themselves.
 */
export async function addExtra(ctx, id, { label, amount = 0 }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  assertOpen(s);
  if (amount > 0) assertNotBilled(s);
  s.extras.push({ label, amount, by: ctx.userId, byName: ctx.userName, at: new Date() });
  s.charges += amount;
  const what = amount > 0 ? `Extra charge: ${label} ${rupeesText(amount)}` : `Extra work: ${label}`;
  history(ctx, s, what);
  await s.save();
  await audit(ctx, 'service.extra', { entity: 'Service', entityId: s._id, summary: `${what} on #${s.ticketNo}` });
  const crew = [s.technicianId, s.helperId].filter(Boolean).map(String).filter((u) => u !== String(ctx.userId));
  for (const u of [...new Set(crew)]) {
    await notify(ctx.tenantId, u, { type: 'service.extra', title: `Extra work on #${s.ticketNo}`, body: `${label}${amount > 0 ? ` · ${rupeesText(amount)}` : ''} — added by ${ctx.userName}`, link: `/services/${s._id}` });
  }
  changed(ctx);
  return desk.get(ctx, id);
}

export async function removeExtra(ctx, id, extraId) {
  const s = await loadTicket(ctx, id);
  assertOpen(s);
  assertNotBilled(s);
  const e = s.extras.id(assertId(extraId));
  if (!e) throw ApiError.notFound('Charge not found');
  if (String(e.by) !== String(ctx.userId) && !can(ctx, 'services.assign')) throw ApiError.forbidden('Only the person who added the charge can remove it');
  if (s.charges - e.amount - s.discount < s.paid) throw ApiError.conflict('Payments already received exceed the total without this charge');
  if (s.charges - e.amount < s.discount) throw ApiError.conflict('The approved discount is more than the total without this charge');
  s.charges -= e.amount;
  history(ctx, s, `Extra charge removed: ${e.label} ${rupeesText(e.amount)}`);
  s.extras.pull(e._id);
  await s.save();
  changed(ctx);
  return desk.get(ctx, id);
}

// ---------------- Discounts: technician asks, a services.assign holder decides ----------------

export async function requestDiscount(ctx, id, { amount, reason }) {
  const s = await loadTicket(ctx, id);
  if (!isCrew(ctx, s)) throw ApiError.forbidden('Only the technician or helper on this job can ask for a discount');
  assertOpen(s);
  if (s.discountRequest?.status === 'pending') throw ApiError.conflict('A discount request is already waiting for a decision');
  if (amount > due(s)) throw ApiError.badRequest(`The discount cannot be more than the balance due (${rupeesText(due(s))})`);
  s.discountRequest = { amount, reason, status: 'pending', requestedBy: ctx.userId, requestedByName: ctx.userName, requestedAt: new Date() };
  history(ctx, s, `Discount of ${rupeesText(amount)} requested: ${reason}`);
  await s.save();
  // The people who decide discounts in the ticket's branch, and whose role covers the ticket's people (its crew or its creator).
  await notifyPerm(ctx, 'services.assign', { type: 'service.discount', title: `Discount request on #${s.ticketNo}: ${rupeesText(amount)}`, body: `${ctx.userName}: ${reason}`, link: `/services/${s._id}`, ownerId: ticketOwners(s) }, { exclude: [ctx.userId], branchId: s.branchId, limit: 0 });
  changed(ctx);
  return desk.get(ctx, id);
}

export async function withdrawDiscount(ctx, id) {
  const s = await loadTicket(ctx, id);
  if (s.discountRequest?.status !== 'pending') throw ApiError.conflict('There is no waiting discount request');
  if (String(s.discountRequest.requestedBy) !== String(ctx.userId)) throw ApiError.forbidden('Only the person who asked can withdraw it');
  s.discountRequest.status = 'withdrawn';
  history(ctx, s, 'Discount request withdrawn');
  await s.save();
  changed(ctx);
  return desk.get(ctx, id);
}

export async function decideDiscount(ctx, id, { approve, amount, note }) {
  const s = await loadTicket(ctx, id);
  const dr = s.discountRequest;
  if (dr?.status !== 'pending') throw ApiError.conflict('There is no discount request waiting for a decision');
  if (approve) {
    const value = amount ?? dr.amount;
    if (!(value > 0)) throw ApiError.badRequest('Approved amount must be more than zero');
    if (value > due(s)) throw ApiError.badRequest(`The discount cannot be more than the balance due (${rupeesText(due(s))})`);
    s.discount += value;
    Object.assign(dr, { status: 'approved', approvedAmount: value });
  } else {
    dr.status = 'rejected';
  }
  Object.assign(dr, { note, decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date() });
  history(ctx, s, approve ? `Discount approved: ${rupeesText(dr.approvedAmount)}${note ? ` — ${note}` : ''}` : `Discount declined${note ? `: ${note}` : ''}`);
  await s.save();
  await audit(ctx, 'service.discount', { entity: 'Service', entityId: s._id, summary: `${approve ? 'Approved' : 'Declined'} discount on #${s.ticketNo}` });
  // Told to the person who asked (not when they decided it themselves), unless the job has since gone to someone else (ownerId: they no longer read its amounts).
  if (String(dr.requestedBy) !== String(ctx.userId)) {
    await notify(ctx.tenantId, dr.requestedBy, {
      // Its own type: "service.discount" is the request the deciders are asked about.
      type: 'service.discount_decided', title: approve ? `Discount of ${rupeesText(dr.approvedAmount)} approved on #${s.ticketNo}` : `Discount declined on #${s.ticketNo}`,
      body: note || (approve ? 'Collect the reduced amount.' : 'Collect the full amount.'), link: `/services/${s._id}`, ownerId: ticketOwners(s),
    });
  }
  changed(ctx);
  return desk.get(ctx, id);
}

export async function pendingDiscounts(ctx) {
  const rows = await Service.find({ tenantId: ctx.tenantId, 'discountRequest.status': 'pending' }).sort({ 'discountRequest.requestedAt': 1 }).limit(100)
    .populate([{ path: 'customerId', select: 'name' }]).select('ticketNo status customerId charges discount paid discountRequest');
  // A ticket of the branch may still not be this login's to open (nobody from the branch is on it): named, not linked.
  const open = await openableIds(ctx, 'service', rows.map((s) => s._id));
  return rows.map((s) => ({ serviceId: String(s._id), ticketNo: s.ticketNo, status: s.status, customer: s.customerId?.name, due: due(s), request: s.toJSON().discountRequest, ...(open.has(String(s._id)) ? {} : { open: false }) }));
}

// ---------------- Signature, work done, pending, review ----------------

/** Customer's sign-off, or the engineer's own signature for the service report (crew only). */
export async function sign(ctx, id, { fileId, name, who = 'customer' }) {
  const s = await loadTicket(ctx, id);
  if (who === 'engineer') {
    if (!isCrew(ctx, s)) throw ApiError.forbidden('Only the technician or helper on this job can sign as the engineer');
  } else assertCrewOr(ctx, s, 'services.assign');
  if (s.status === 'Cancelled') throw ApiError.badRequest('This ticket is cancelled');
  const [f] = await assertFiles(ctx, [fileId], { purpose: 'service.signature' });
  if (!/^image\/(png|jpeg|webp)$/.test(f.mime)) throw ApiError.badRequest('The signature must be an image');
  if (who === 'engineer') s.engineerSignature = { fileId: f._id, name, by: ctx.userId, at: new Date() };
  else s.signature = { fileId: f._id, name, by: ctx.userId, at: new Date() };
  history(ctx, s, who === 'engineer' ? `Engineer signed: ${name}` : `Signed by ${name}`);
  await s.save();
  await linkFiles(ctx, [f], { kind: 'Service', id: s._id });
  changed(ctx);
  return jobDetail(ctx, id);
}

export async function done(ctx, id, { resolution, billing: billingMode }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  if (s.status !== 'In Progress') throw ApiError.badRequest('Start the work before marking it done');
  if (s.materials.some((m) => m.status === 'requested')) throw ApiError.conflict('A material request is still waiting. Wait for it or withdraw it.');
  if (s.discountRequest?.status === 'pending') throw ApiError.conflict('A discount request is waiting for a decision');
  s.doneAt = new Date();
  s.doneBy = ctx.userId;
  s.resolution = resolution;
  // Office billing: the office prices the work and makes the bill before payment ("Billing" stage).
  const office = billingMode === 'office' && !s.bill?.no;
  if (billingMode) s.billing = billingMode;
  await s.save();
  await ensureReport(ctx, s); // report number and the customer's link
  const raised = await raiseIssues(ctx, s);
  const open = raised.length > 0 || Boolean(await MaterialIssue.exists({ tenantId: ctx.tenantId, serviceId: s._id, status: { $ne: 'closed' } }));
  const to = due(s) <= 0 && !open && !office ? 'Resolved' : 'Awaiting Payment';
  const note = [raised.length ? `Work done — ${raised.length} material item(s) not returned` : 'Work done', office ? 'sent to the office for billing' : null].filter(Boolean).join('; ');
  await desk.changeStatus(ctx, id, { status: to, note, resolution });
  if (office) await notifyPerm(ctx, 'billing.create', { type: 'service.billing', title: `Ticket #${s.ticketNo} is ready for billing`, body: s.issueType || s.kind, link: `/services?tab=billing`, ownerId: ticketOwners(s) }, { exclude: [ctx.userId], branchId: s.branchId, limit: 0 });
  return { service: await desk.get(ctx, id), issues: raised.length, status: to };
}

export async function markPending(ctx, id, { reason }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  if (s.status !== 'In Progress') throw ApiError.badRequest('Only work in progress can be put on hold');
  await desk.changeStatus(ctx, id, { status: 'Work Pending', note: reason });
  await Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, { $set: { pendingReason: reason } });
  return desk.get(ctx, id);
}

/** The customer's rating of the company (and, optionally, of the engineer), with a comment. */
export async function review(ctx, id, { rating, engineerRating, comment }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  if (!['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status)) throw ApiError.badRequest('Record the customer review once work has started');
  s.review = { rating, engineerRating, comment, by: ctx.userId, byName: ctx.userName, at: new Date() };
  history(ctx, s, `Customer rated ${rating}/5${engineerRating ? `, engineer ${engineerRating}/5` : ''}${comment ? `: ${comment}` : ''}`.slice(0, 500));
  await s.save();
  changed(ctx);
  return desk.get(ctx, id);
}

// ---------------- Payment collection ----------------

/**
 * Record a payment for the ticket. Accounts staff (payments.create) record office receipts; the
 * technician or helper on the job records what they collected on site, which stays "with the
 * collector" until accounts confirm the hand-over. A fully paid ticket waiting for payment resolves.
 */
export async function settle(ctx, id, { amount, mode, reference, note, accountId, proofFileIds }) {
  const s = await loadTicket(ctx, id);
  const office = can(ctx, 'payments.create');
  const crew = isCrew(ctx, s) && can(ctx, 'services.edit');
  if (!office && !crew) throw ApiError.forbidden('Only the technician on this job or the accounts team can record a payment');
  if (['New', 'Cancelled'].includes(s.status)) throw ApiError.badRequest(`Payments cannot be recorded on a ${s.status.toLowerCase()} ticket`);
  if (amount > due(s)) throw ApiError.badRequest(`Amount exceeds the balance due of ${rupeesText(due(s))}`);
  let docId;
  if (s.billDocId) {
    const d = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: s.billDocId });
    if (d && d.status !== 'Cancelled' && d.totals.grandTotal - d.amountPaid >= amount) docId = String(d._id);
  }
  const payment = await billing.recordPayment(ctx, {
    serviceId: String(s._id), docId, amount, mode, reference, accountId, proofFileIds,
    note: note || (office ? `Ticket #${s.ticketNo}` : `Collected on site by ${ctx.userName} (ticket #${s.ticketNo})`),
  });
  if (!office) await FieldCollection.create({ tenantId: ctx.tenantId, paymentId: payment._id, serviceId: s._id, ticketNo: s.ticketNo, userId: ctx.userId, amount, mode, reference });
  await Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, { $push: { history: { from: s.status, to: s.status, by: ctx.userId, byName: ctx.userName, note: `${office ? 'Payment received' : 'Collected on site'}: ${rupeesText(amount)} by ${mode}` } } });
  const fresh = await Service.findOne({ tenantId: ctx.tenantId, _id: s._id });
  let resolved = false, message;
  const waitNote = (text) => Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, { $push: { history: { from: fresh.status, to: fresh.status, by: ctx.userId, byName: ctx.userName, note: text } } });
  if (fresh.status === 'Awaiting Payment' && due(fresh) <= 0 && awaitingBill(fresh)) {
    message = 'Payment saved. The ticket moves on once the office makes the bill.';
    await waitNote('Payment saved — the ticket moves on once the office makes the bill');
  } else if (fresh.status === 'Awaiting Payment' && due(fresh) <= 0) {
    if (await MaterialIssue.exists({ tenantId: ctx.tenantId, serviceId: s._id, status: { $ne: 'closed' } })) {
      message = 'Payment saved. The ticket resolves once its material issue is closed.';
      await waitNote('Payment saved — the ticket stays open till the material issue is closed');
    } else {
      await desk.changeStatus(ctx, id, { status: 'Resolved', note: 'Paid in full' });
      resolved = true;
    }
  }
  if (!office) await notifyPerm(ctx, 'payments.create', { type: 'service.collection', title: `${ctx.userName} collected ${rupeesText(amount)} (${mode})`, body: `Ticket #${s.ticketNo}`, link: '/payments?tab=collections' }, { exclude: [ctx.userId], branchId: s.branchId, limit: 0 });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'collections' });
  changed(ctx);
  return { payment, resolved, message, service: await desk.get(ctx, id) };
}

// ---------------- Work bill (GST invoice from the ticket) ----------------

const invoiceStatus = (paid, total) => (paid <= 0 ? 'Unpaid' : paid >= total ? 'Paid' : 'Partially Paid');

/**
 * Turn the ticket into a GST invoice through billing.createDoc: charged materials, extra charges
 * and the service charge become line items (ticket amounts are GST inclusive, so unit prices are
 * back-calculated). Payments already received on the ticket are linked to the new invoice.
 */
export async function workbill(ctx, id, { gst = true, notes }) {
  const s = await loadTicket(ctx, id);
  if (s.status === 'Cancelled') throw ApiError.badRequest('This ticket is cancelled');
  const existing = await BillingDoc.findOne({ tenantId: ctx.tenantId, type: 'invoice', status: { $ne: 'Cancelled' }, $or: [{ _id: s.billDocId || null }, { serviceId: s._id }] }).select('number');
  if (existing) throw ApiError.conflict(`Invoice ${existing.number} already exists for this ticket`);
  const parts = desk.chargeParts(s);
  const svcRate = gst ? 18 : 0;
  const excl = (amount, rate) => (rate ? Math.round((amount * 100) / (100 + rate)) : amount);
  const pids = s.materials.filter((m) => m.productId).map((m) => m.productId);
  const products = new Map((await Product.find({ tenantId: ctx.tenantId, _id: { $in: pids } }).select('hsn')).map((p) => [String(p._id), p]));
  const items = [];
  if (s.bill?.lines?.length) {
    // The office's bill is the price list: invoice exactly its lines.
    const billPids = s.bill.lines.filter((l) => l.productId).map((l) => l.productId);
    const billProducts = new Map((await Product.find({ tenantId: ctx.tenantId, _id: { $in: billPids } }).select('hsn')).map((p) => [String(p._id), p]));
    for (const l of s.bill.lines) {
      if (!(l.qty > 0) || !(l.rate > 0)) continue;
      const rate = gst ? l.gstRate ?? 18 : 0;
      items.push({ productId: l.productId ? String(l.productId) : undefined, name: l.label, hsn: billProducts.get(String(l.productId))?.hsn, qty: l.qty, unit: l.unit || (l.productId ? 'Nos' : 'Job'), unitPrice: excl(l.rate, rate), gstRate: rate });
    }
  } else {
    for (const m of s.materials) {
      if (!(m.charged > 0) || !(m.used > 0)) continue;
      const rate = gst ? m.gstRate ?? 18 : 0;
      items.push({ productId: m.productId ? String(m.productId) : undefined, name: m.name, hsn: products.get(String(m.productId))?.hsn, qty: m.used, unit: m.unit, unitPrice: excl(m.rate, rate), gstRate: rate });
    }
    for (const e of s.extras) items.push({ name: e.label, qty: 1, unit: 'Job', unitPrice: excl(e.amount, svcRate), gstRate: svcRate });
    if (parts.base > 0) items.push({ name: `Service charges — ${s.issueType || s.kind} (ticket #${s.ticketNo})`, qty: 1, unit: 'Job', unitPrice: excl(parts.base, svcRate), gstRate: svcRate });
  }
  if (!items.length) throw ApiError.badRequest('Nothing to bill yet: add a service charge, extra charges or chargeable material');
  const preview = computeTotals(items, { extraDiscount: s.discount }).totals.grandTotal;
  if (preview < s.paid) throw ApiError.conflict('Payments on this ticket are more than the invoice total. Check the charges first.');

  const doc = await billing.createDoc(ctx, { type: 'invoice', customerId: String(s.customerId), serviceId: String(s._id), items, extraDiscount: s.discount, stockMode: 'none', notes: notes || `Work bill for ${s.kind.toLowerCase()} #${s.ticketNo}` });
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const prior = await Payment.find({ tenantId: ctx.tenantId, serviceId: s._id, docId: null }).session(session);
      const sum = prior.reduce((a, p) => a + p.amount, 0);
      if (prior.length) {
        await Payment.updateMany({ tenantId: ctx.tenantId, _id: { $in: prior.map((p) => p._id) } }, { $set: { docId: doc._id } }, { session });
        await BillingDoc.updateOne({ tenantId: ctx.tenantId, _id: doc._id }, { $set: { amountPaid: sum, status: invoiceStatus(sum, doc.totals.grandTotal) } }, { session });
      }
      const t = await Service.findOne({ tenantId: ctx.tenantId, _id: s._id }).session(session);
      t.billDocId = doc._id;
      const net = t.charges - t.discount;
      const diff = doc.totals.grandTotal - net;
      if (diff) t.charges += diff; // follow the invoice's rupee rounding
      t.history.push({ from: t.status, to: t.status, by: ctx.userId, byName: ctx.userName, note: `Invoice ${doc.number} created (${rupeesText(doc.totals.grandTotal)})${diff ? `; total rounded by ${rupeesText(diff)}` : ''}` });
      await t.save({ session });
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'service.workbill', { entity: 'Service', entityId: s._id, summary: `Work bill ${doc.number} for #${s.ticketNo}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  changed(ctx);
  return { doc: { id: String(doc._id), number: doc.number, total: doc.totals.grandTotal }, service: await desk.get(ctx, id) };
}

// ---------------- Office billing: quotation → bill ----------------

/** Office billing done, bill not made yet: the ticket sits in the "Billing" stage. */
export const awaitingBill = (s) => s.billing === 'office' && !s.bill?.no;

export function assertNotBilled(s) {
  if (s.bill?.no) throw ApiError.conflict(`Bill #${s.bill.no} is already made for this ticket. Charges cannot change now.`);
}

const lineTotal = (l) => Math.round((l.qty || 0) * (l.rate || 0));
const linesTotal = (lines) => lines.reduce((a, l) => a + lineTotal(l), 0);

/** The ticket's charges as bill lines: charged materials, extra charges and the service charge. */
export function suggestedLines(s) {
  const lines = [];
  for (const m of s.materials || []) {
    if (!(m.charged > 0) || !(m.used > 0)) continue;
    lines.push({ label: m.name, qty: m.used, unit: m.unit || 'Nos', rate: m.rate, productId: m.productId ? String(m.productId) : undefined, gstRate: m.gstRate ?? 18 });
  }
  for (const e of s.extras || []) lines.push({ label: e.label, qty: 1, unit: 'Job', rate: e.amount, gstRate: 18 });
  const parts = desk.chargeParts(s);
  if (parts.base > 0 || !lines.length) lines.push({ label: `Service charges — ${s.issueType || s.kind}`, qty: 1, unit: 'Job', rate: parts.base, gstRate: 18 });
  return lines;
}

async function checkLines(ctx, lines) {
  const pids = [...new Set(lines.filter((l) => l.productId).map((l) => String(l.productId)))];
  if (pids.length) {
    const found = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: pids } });
    if (found !== pids.length) throw ApiError.badRequest('A product on a line was not found');
  }
  return lines.map((l) => ({ label: l.label, qty: l.qty, unit: l.unit, rate: l.rate, productId: l.productId || undefined, gstRate: l.gstRate }));
}

/** Save (or replace) the office's quotation for the ticket. Nothing about the charges changes yet. */
export async function saveQuote(ctx, id, { lines, notes }) {
  const s = await loadTicket(ctx, id);
  if (s.status === 'Cancelled') throw ApiError.badRequest('This ticket is cancelled');
  assertNotBilled(s);
  s.quote = { lines: await checkLines(ctx, lines), notes, savedAt: new Date(), savedByName: ctx.userName };
  history(ctx, s, `Quotation saved (${rupeesText(linesTotal(lines))}, ${lines.length} line${lines.length === 1 ? '' : 's'})`);
  await s.save();
  await audit(ctx, 'service.quote', { entity: 'Service', entityId: s._id, summary: `Quotation for #${s.ticketNo}: ${rupeesText(linesTotal(lines))}` });
  changed(ctx);
  return desk.get(ctx, id);
}

/**
 * Convert the quotation into the ticket's bill: the bill gets the next bill number, its total
 * becomes the ticket's charges, and the ticket moves on to payment (or resolves when nothing is
 * due). Only for finished work waiting for payment, and only once.
 */
export async function makeBill(ctx, id, { lines, notes }) {
  const s = await loadTicket(ctx, id);
  assertNotBilled(s);
  if (s.status !== 'Awaiting Payment') throw ApiError.badRequest('A bill is made once the work is done and the ticket is waiting for payment');
  if (s.discountRequest?.status === 'pending') throw ApiError.conflict('A discount request is waiting for a decision');
  const clean = await checkLines(ctx, lines);
  const total = linesTotal(clean);
  if (total < (s.discount || 0)) throw ApiError.badRequest(`The bill total is less than the approved discount of ${rupeesText(s.discount)}`);
  if (total - (s.discount || 0) < (s.paid || 0)) throw ApiError.badRequest(`The bill total is less than the ${rupeesText(s.paid)} already paid`);
  const no = await nextSeq(ctx.tenantId, 'service_bill');
  const before = s.charges;
  s.bill = { no, lines: clean, total, notes, at: new Date(), by: ctx.userId, byName: ctx.userName };
  s.quote = { lines: clean, notes, savedAt: new Date(), savedByName: ctx.userName };
  s.charges = total;
  history(ctx, s, `Bill #${no} made: ${rupeesText(total)}${before !== total ? ` (was ${rupeesText(before)})` : ''}`);
  await s.save();
  await audit(ctx, 'service.bill', { entity: 'Service', entityId: s._id, summary: `Bill #${no} for #${s.ticketNo}: ${rupeesText(total)}` });
  let status = s.status;
  if (due(s) <= 0 && !(await MaterialIssue.exists({ tenantId: ctx.tenantId, serviceId: s._id, status: { $ne: 'closed' } }))) {
    await desk.changeStatus(ctx, id, { status: 'Resolved', note: `Bill #${no} — nothing due` });
    status = 'Resolved';
  }
  for (const u of [s.technicianId, s.helperId].filter((x) => x && String(x) !== String(ctx.userId))) {
    await notify(ctx.tenantId, u, { type: 'service.billed', title: `Bill #${no} made for ticket #${s.ticketNo}`, body: `${rupeesText(total - s.discount - s.paid)} to collect`, link: `/services/${s._id}` });
  }
  changed(ctx);
  return { bill: { no, total }, status, service: await desk.get(ctx, id) };
}

/** Billing stage guard: a ticket sent for office billing cannot resolve before its bill exists. */
export async function billingGuard(_ctx, s, to) {
  if (to === 'Resolved' && s.status === 'Awaiting Payment' && awaitingBill(s)) {
    throw ApiError.conflict('This ticket is waiting for the office bill. Make the bill first.');
  }
}
