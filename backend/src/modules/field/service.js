import { User, Customer, Lead } from '../../models/index.js';
import { userHasPermission, permissionFilter } from '../../services/access.service.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, scopeFilter, scopeIds } from '../../middleware/auth.js';
import { findScoped, localDate, toCsv, peopleInView } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import * as customers from '../../services/customer.service.js';
import * as leads from '../../services/lead.service.js';
import * as tasks from '../../services/task.service.js';
import { openableIds } from '../../services/openable.js';
import { emitToTenant } from '../../realtime/socket.js';
import { escapeRegex } from '../../utils/query.js';
import { findByPhone, publicMatch, displayPhone } from '../calls/phone.js';
import { FieldDay, FieldPoint, FieldVisit, FieldPlan, OUTCOMES, PURPOSES } from './model.js';
import { filterTrack, pathKm, round1, downsample } from './geo.js';

const SETTINGS_KEY = 'field.settings';
/** ratePerKm and petrolPerKm are paise per km; petrolPerKm 0 means no petrol amount. */
export const DEFAULT_SETTINGS = { ratePerKm: 0, petrolPerKm: 0, minAccuracyM: 100, maxSpeedKmh: 150, requireCheckinPhoto: false, trackingIntervalSec: 60 };
const LEAD_SCOPE = ['assigneeId', 'ownerId'];
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'field' });
const leadName = (l) => [l.firstName, l.lastName].filter(Boolean).join(' ');
const rupees = (paise) => `₹${((paise || 0) / 100).toFixed(2)}`;

export const getSettings = (ctx) => getSetting(ctx, SETTINGS_KEY, DEFAULT_SETTINGS);

export async function updateSettings(ctx, data) {
  const s = { ...DEFAULT_SETTINGS, ...(await setSetting(ctx, SETTINGS_KEY, data)) };
  await audit(ctx, 'field.settings', { entity: 'Setting', summary: `Updated field visit settings (rate ${rupees(s.ratePerKm)}/km, petrol ${s.petrolPerKm ? `${rupees(s.petrolPerKm)}/km` : 'off'})` });
  changed(ctx);
  return s;
}

// ---------- Who can see whom ----------

/** User ids whose field data the caller may see; null means everyone in the tenant. */
export function teamScope(ctx) {
  if (!can(ctx, 'field.view_team')) return [ctx.userId];
  return scopeIds(ctx);
}
const inScope = (ids, id) => !ids || ids.some((x) => String(x) === String(id));

/** The person a request is about: the caller, or a teammate in scope (404 outside the tenant, 403 outside the team). */
async function resolveUser(ctx, userId) {
  if (!userId || String(userId) === String(ctx.userId)) return { _id: ctx.userId, name: ctx.userName };
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId) }).select('name title');
  if (!u) throw ApiError.notFound('Person not found');
  if (!inScope(teamScope(ctx), u._id)) throw ApiError.forbidden('You can only see field visits of your own team');
  return u;
}

/** Active users whose role uses field visits, limited to the caller's scope and the branch picked in the topbar switcher. */
export async function fieldStaff(ctx) {
  const ids = await peopleInView(ctx, teamScope(ctx));
  const f = { tenantId: ctx.tenantId, status: 'active', ...(await permissionFilter(ctx.tenantId, 'field.use')) };
  if (ids) f._id = { $in: ids };
  return User.find(f).sort({ name: 1 }).select('name title phone');
}

export async function meta(ctx) {
  const s = await getSettings(ctx);
  return {
    today: localDate(),
    settings: s,
    outcomes: OUTCOMES,
    purposes: PURPOSES,
    staff: can(ctx, 'field.view_team') ? (await fieldStaff(ctx)).map((u) => ({ id: String(u._id), name: u.name, title: u.title })) : [],
  };
}

// ---------- Views ----------

const fix = (p) => (p?.lat != null ? { lat: p.lat, lng: p.lng, accuracy: p.acc, at: p.at } : null);
/** Any kilometres noted by hand: an override of the whole day, or km added during the day. */
const hasHandKm = (d) => d.manualKm != null || (d.addedKm || 0) > 0;
/** The kilometres that count: the override when set, else GPS + km added by hand. */
const countedKm = (d) => d.manualKm ?? (d.trackKm || 0) + (d.addedKm || 0);
/** Kilometres noted by hand that differ from the GPS track by more than 2 km and 20 %. */
const kmFlag = (d) => hasHandKm(d) && Math.abs(countedKm(d) - (d.trackKm || 0)) > Math.max(2, (d.trackKm || 0) * 0.2);
/** Travel claim (paise) = allowance + petrol. */
const claimOf = (d) => (d?.allowance || 0) + (d?.petrol || 0);

function dayJson(d, files = new Map()) {
  if (!d) return null;
  return {
    id: String(d._id), date: d.date, startedAt: d.startedAt, endedAt: d.endedAt || null, autoEnded: d.autoEnded,
    start: fix(d.start), end: fix(d.end), lastPoint: fix(d.lastPoint),
    startPhoto: files.get(String(d.startPhotoId)) || null, endPhoto: files.get(String(d.endPhotoId)) || null,
    startOdometer: d.startOdometer ?? null, endOdometer: d.endOdometer ?? null,
    trackKm: round1(d.trackKm), manualKm: d.manualKm ?? null, manualReason: d.manualReason || null, km: round1(d.km),
    addedKm: round1(d.addedKm), kmEntries: (d.kmEntries || []).map((e) => ({ km: e.km, note: e.note || null, at: e.at })),
    rate: d.rate, allowance: d.allowance, petrolRate: d.petrolRate || 0, petrol: d.petrol || 0, claim: claimOf(d),
    points: d.points, dropped: d.dropped, kmFlag: kmFlag(d),
  };
}

/** A visit / plan target. `location` is where the last check-in at this customer or lead was made, when known. */
const targetJson = (t, location) => ({
  kind: t.kind, id: String(t.id), label: t.label, name: t.name || null, company: t.company || null, phone: t.phone, address: t.address,
  location: location || null,
});

function visitJson(v, files = new Map()) {
  const photos = [...(v.checkInPhotoIds || []), ...(v.checkOutPhotoIds || [])].map((id) => files.get(String(id))).filter(Boolean);
  return {
    id: String(v._id), date: v.date, planId: v.planId ? String(v.planId) : null,
    target: targetJson(v.target),
    createdHere: v.createdHere, purpose: v.purpose || null, checkIn: fix(v.checkIn), checkOut: fix(v.checkOut),
    outcome: v.outcome || null, notes: v.notes || null, nextStep: v.nextStep?.kind ? { kind: v.nextStep.kind, date: v.nextStep.date, title: v.nextStep.title, taskId: v.nextStep.taskId ? String(v.nextStep.taskId) : null } : null,
    minutes: v.checkOut?.at ? v.minutes : Math.round((Date.now() - v.checkIn.at) / 60_000), open: !v.checkOut?.at, autoClosed: v.autoClosed, photos,
  };
}

/** `asOf`: the date being looked at; a plan still planned for an earlier date is overdue. */
const planJson = (p, { locations = new Map(), asOf } = {}) => ({
  id: String(p._id), date: p.date, status: p.status, note: p.note || null, cancelReason: p.cancelReason || null,
  overdue: !!asOf && p.status === 'planned' && p.date < asOf,
  target: targetJson(p.target, locations.get(String(p.target.id))),
  user: p.userId?.name ? { id: String(p.userId._id), name: p.userId.name } : { id: String(p.userId) },
  createdBy: p.createdBy?.name ? { id: String(p.createdBy._id), name: p.createdBy.name } : null,
  visitId: p.visitId ? String(p.visitId) : null,
});

/**
 * Sets `target.open = false` where this login cannot open the customer or lead itself (a manager can plan a visit
 * to a lead the visitor does not own), so the screens name it without a link.
 */
async function markTargets(ctx, ...lists) {
  const rows = lists.flat().filter((x) => x?.target?.id);
  for (const kind of ['customer', 'lead']) {
    const ofKind = rows.filter((x) => x.target.kind === kind);
    const open = await openableIds(ctx, kind, ofKind.map((x) => x.target.id));
    for (const x of ofKind) if (!open.has(String(x.target.id))) x.target.open = false;
  }
}

/** Where the latest check-in at each customer / lead was made: a saved location to navigate to. */
async function savedLocations(ctx, targetIds) {
  if (!targetIds.length) return new Map();
  const rows = await FieldVisit.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, 'target.id': { $in: targetIds } } },
    { $sort: { 'checkIn.at': -1 } },
    { $group: { _id: '$target.id', lat: { $first: '$checkIn.lat' }, lng: { $first: '$checkIn.lng' } } },
  ]);
  return new Map(rows.filter((r) => r.lat != null && r.lng != null).map((r) => [String(r._id), { lat: r.lat, lng: r.lng }]));
}

/** Plans still waiting from before `date` for these people (oldest first). */
const overdueFilter = (ctx, userIds, date) => ({ tenantId: ctx.tenantId, userId: { $in: userIds }, date: { $lt: date }, status: 'planned' });

const statusOf = (day, open) => (!day ? 'not_started' : day.endedAt ? 'ended' : open ? 'at_site' : 'active');

/** One person's day: status, distance, claim, visits, track, the day's plans and earlier plans still not done. */
export async function dayView(ctx, { date, userId } = {}) {
  const today = localDate();
  const d = date || today;
  const user = await resolveUser(ctx, userId);
  const [day, plans, overdue] = await Promise.all([
    FieldDay.findOne({ tenantId: ctx.tenantId, userId: user._id, date: d }),
    FieldPlan.find({ tenantId: ctx.tenantId, userId: user._id, date: d }).sort({ status: 1, createdAt: 1 }).populate({ path: 'createdBy', select: 'name' }),
    FieldPlan.find(overdueFilter(ctx, [user._id], d)).sort({ date: 1, createdAt: 1 }).limit(50).populate({ path: 'createdBy', select: 'name' }),
  ]);
  const locations = await savedLocations(ctx, [...plans, ...overdue].filter((p) => p.status === 'planned').map((p) => p.target.id));
  const [visits, points] = day
    ? await Promise.all([
      FieldVisit.find({ tenantId: ctx.tenantId, dayId: day._id }).sort({ 'checkIn.at': 1 }),
      FieldPoint.find({ tenantId: ctx.tenantId, dayId: day._id }).sort({ at: 1 }).select('lat lng at').lean(),
    ])
    : [[], []];
  const fileIds = [day?.startPhotoId, day?.endPhotoId, ...visits.flatMap((v) => [...v.checkInPhotoIds, ...v.checkOutPhotoIds])].filter(Boolean);
  const files = new Map((await loadFiles(ctx, fileIds)).map((f) => [f.id, f]));
  const open = visits.find((v) => !v.checkOut?.at) || null;
  const track = day ? downsample([fix(day.start), ...points.map((p) => ({ lat: p.lat, lng: p.lng, at: p.at })), ...(day.end?.lat != null ? [fix(day.end)] : [])].filter(Boolean)) : [];
  const vs = visits.map((v) => visitJson(v, files));
  const now = open ? visitJson(open, files) : null;
  const planned = plans.map((p) => planJson(p, { locations, asOf: d }));
  const late = overdue.map((p) => planJson(p, { locations, asOf: d }));
  await markTargets(ctx, vs, now ? [now] : [], planned, late);
  return {
    date: d, today, user: { id: String(user._id), name: user.name },
    mine: String(user._id) === String(ctx.userId),
    status: statusOf(day, open), day: dayJson(day, files), open: now,
    visits: vs, track: track.map((p) => ({ lat: p.lat, lng: p.lng, at: p.at })),
    plans: planned,
    overdue: late,
    summary: { visits: vs.length, created: vs.filter((v) => v.createdHere).length, onSiteMinutes: vs.reduce((a, v) => a + (v.minutes || 0), 0) },
  };
}

// ---------- The day ----------

async function todayOpenDay(ctx) {
  const day = await FieldDay.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, date: localDate() });
  if (!day) throw ApiError.conflict('Start your field day first');
  if (day.endedAt) throw ApiError.conflict('Your field day has already ended');
  return day;
}

const openVisitOf = (ctx, day) => FieldVisit.findOne({ tenantId: ctx.tenantId, dayId: day._id, 'checkOut.at': null });

/** km that counts, the allowance it earns at `rate` paise/km and the petrol amount at `petrolRate` paise/km. */
function settle(day, rate, petrolRate = 0) {
  day.km = round1(countedKm(day));
  day.rate = rate;
  day.allowance = Math.round(day.km * rate);
  day.petrolRate = petrolRate;
  day.petrol = Math.round(day.km * petrolRate);
}
const settleNow = (day, s) => settle(day, s.ratePerKm, s.petrolPerKm || 0);

export async function startDay(ctx, { lat, lng, accuracy, photoId, odometer }) {
  const date = localDate();
  const existing = await FieldDay.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, date });
  if (existing) throw ApiError.conflict(existing.endedAt ? 'You have already ended your field day today' : 'Your field day has already started');
  const [photo] = await assertFiles(ctx, photoId ? [photoId] : [], { purpose: 'field.' });
  const s = await getSettings(ctx);
  const at = new Date();
  const p = { lat, lng, acc: accuracy, at };
  const day = await FieldDay.create({ tenantId: ctx.tenantId, userId: ctx.userId, date, startedAt: at, start: p, lastPoint: p, startPhotoId: photo?._id, startOdometer: odometer, rate: s.ratePerKm, petrolRate: s.petrolPerKm || 0 });
  if (photo) await linkFiles(ctx, [photo], { kind: 'FieldDay', id: day._id });
  changed(ctx);
  return dayView(ctx);
}

/** Batched GPS points from the phone. Returns active:false when there is no running day, so the client stops. */
export async function track(ctx, points) {
  const day = await FieldDay.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, date: localDate(), endedAt: null });
  if (!day) return { active: false, accepted: 0, dropped: points.length };
  const s = await getSettings(ctx);
  const prev = (await FieldPoint.findOne({ tenantId: ctx.tenantId, dayId: day._id }).sort({ at: -1 })) || day.start;
  const r = filterTrack(prev, points, { minAccuracyM: s.minAccuracyM, maxSpeedKmh: s.maxSpeedKmh, notBefore: day.startedAt });
  if (r.accepted.length) await FieldPoint.insertMany(r.accepted.map((p) => ({ tenantId: ctx.tenantId, dayId: day._id, userId: ctx.userId, ...p })));
  const set = r.lastSeen && (!day.lastPoint?.at || r.lastSeen.at > day.lastPoint.at) ? { lastPoint: r.lastSeen } : {};
  const updated = await FieldDay.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: day._id },
    { $inc: { trackKm: r.km, points: r.accepted.length, dropped: r.dropped }, $set: set },
    { returnDocument: 'after' },
  );
  settleNow(updated, s);
  await updated.save();
  if (r.accepted.length || set.lastPoint) changed(ctx);
  return { active: true, accepted: r.accepted.length, dropped: r.dropped, skipped: r.skipped, km: updated.km };
}

/** Recompute the day's track distance from every stored point (authoritative, used when a day ends). */
async function recomputeTrack(ctx, day) {
  const pts = await FieldPoint.find({ tenantId: ctx.tenantId, dayId: day._id }).sort({ at: 1 }).select('lat lng at').lean();
  const path = [...(day.start?.lat != null ? [day.start] : []), ...pts, ...(day.end?.lat != null ? [day.end] : [])];
  day.trackKm = pathKm(path);
}

export async function endDay(ctx, input) {
  const day = await todayOpenDay(ctx);
  if (await openVisitOf(ctx, day)) throw ApiError.conflict('Check out of your current visit before ending the day');
  const [photo] = await assertFiles(ctx, input.photoId ? [input.photoId] : [], { purpose: 'field.' });
  const at = new Date();
  if (input.lat != null && input.lng != null) {
    day.end = { lat: input.lat, lng: input.lng, acc: input.accuracy, at };
    day.lastPoint = day.end;
  }
  if (photo) day.endPhotoId = photo._id;
  if (input.odometer != null) day.endOdometer = input.odometer;
  if (input.manualKm != null) {
    day.manualKm = round1(input.manualKm);
    day.manualReason = input.reason;
    day.manualBy = ctx.userId;
  }
  day.endedAt = at;
  await recomputeTrack(ctx, day);
  settleNow(day, await getSettings(ctx));
  await day.save();
  if (photo) await linkFiles(ctx, [photo], { kind: 'FieldDay', id: day._id });
  await audit(ctx, 'field.day_end', { entity: 'FieldDay', entityId: day._id, summary: `Ended field day ${day.date}: ${day.km} km, travel claim ${rupees(claimOf(day))} (petrol ${rupees(day.petrol)})` });
  changed(ctx);
  return dayView(ctx);
}

/**
 * Kilometres noted by hand while the caller's day is running (e.g. the phone lost GPS for a
 * stretch). They add to the GPS distance; the GPS-vs-hand flag compares the total with the track.
 */
export async function addKm(ctx, { km, note }) {
  const day = await todayOpenDay(ctx);
  if (day.manualKm != null) throw ApiError.conflict('The kilometres for today are already set by hand; change them with Correct km');
  const add = round1(km);
  const updated = await FieldDay.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: day._id, endedAt: null },
    { $inc: { addedKm: add }, $push: { kmEntries: { km: add, note, at: new Date(), by: ctx.userId } } },
    { returnDocument: 'after' },
  );
  if (!updated) throw ApiError.conflict('Your field day has already ended');
  updated.addedKm = round1(updated.addedKm);
  settleNow(updated, await getSettings(ctx));
  await updated.save();
  await audit(ctx, 'field.add_km', { entity: 'FieldDay', entityId: day._id, summary: `Added ${add} km by hand to ${day.date}${note ? `: ${note}` : ''}`, changes: { km: { from: day.km, to: updated.km } } });
  changed(ctx);
  return dayView(ctx);
}

/** Manual kilometre override (with a reason). Own day with field.use; anyone's with field.manage. Pass km=null to clear. */
export async function setManualKm(ctx, dayId, { km, reason }) {
  const day = await FieldDay.findOne({ tenantId: ctx.tenantId, _id: assertId(dayId) });
  if (!day) throw ApiError.notFound('Field day not found');
  const own = String(day.userId) === String(ctx.userId);
  if (!own && !can(ctx, 'field.manage')) {
    if (inScope(teamScope(ctx), day.userId)) throw ApiError.forbidden('Only the person or an administrator can change the kilometres');
    throw ApiError.notFound('Field day not found');
  }
  const before = day.km;
  day.manualKm = km == null ? null : round1(km);
  day.manualReason = km == null ? undefined : reason;
  day.manualBy = km == null ? undefined : ctx.userId;
  if (day.endedAt) settle(day, day.rate, day.petrolRate || 0);
  else settleNow(day, await getSettings(ctx));
  await day.save();
  await audit(ctx, 'field.manual_km', { entity: 'FieldDay', entityId: day._id, summary: km == null ? `Cleared manual km for ${day.date}` : `Set ${day.km} km for ${day.date}: ${reason}`, changes: { km: { from: before, to: day.km } } });
  changed(ctx);
  return dayJson(day);
}

/** Close days that were left running on a previous date (job). Open visits are closed at the last known time. */
export async function autoEnd({ tenantId, now = new Date() }) {
  const ctx = { tenantId };
  const today = localDate('Asia/Kolkata', now);
  const days = await FieldDay.find({ tenantId, endedAt: null, date: { $lt: today } }).limit(200);
  if (!days.length) return 0;
  const s = await getSettings(ctx);
  for (const day of days) {
    const at = day.lastPoint?.at || day.startedAt;
    const open = await FieldVisit.find({ tenantId, dayId: day._id, 'checkOut.at': null });
    for (const v of open) {
      v.checkOut = { lat: v.checkIn.lat, lng: v.checkIn.lng, acc: v.checkIn.acc, at: at > v.checkIn.at ? at : v.checkIn.at };
      v.minutes = Math.round((v.checkOut.at - v.checkIn.at) / 60_000);
      v.autoClosed = true;
      await v.save();
    }
    day.endedAt = at;
    day.autoEnded = true;
    await recomputeTrack(ctx, day);
    settleNow(day, s);
    await day.save();
  }
  emitToTenant(tenantId, 'changed', { entity: 'field' });
  return days.length;
}

// ---------- Customers and leads for check-in ----------

/** A customer's address with the city added, unless the address already names it. */
const placeOf = (c) => (c.city && c.address?.toLowerCase().includes(c.city.toLowerCase()) ? c.address : [c.address, c.city].filter(Boolean).join(', '));

/** A customer or lead the caller may visit (permissions and lead scope apply). */
async function resolveTarget(ctx, { kind, id }) {
  if (kind === 'customer') {
    if (!can(ctx, 'customers.view')) throw ApiError.forbidden('You cannot view customers');
    const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
    if (!c) throw ApiError.notFound('Customer not found');
    const company = c.company && c.company !== c.name ? c.company : undefined;
    return { kind, id: c._id, label: company ? `${c.name} · ${company}` : c.name, name: c.name, company, phone: c.phone, address: placeOf(c) };
  }
  if (!can(ctx, 'leads.view')) throw ApiError.forbidden('You cannot view leads');
  return leadTarget(await findScoped(Lead, ctx, id, LEAD_SCOPE));
}

const leadTarget = (l) => ({ kind: 'lead', id: l._id, label: `#${l.leadNo} ${leadName(l)}${l.company ? ` · ${l.company}` : ''}`, name: leadName(l), company: l.company || undefined, phone: l.phone, address: l.location });

/** New customer or lead created at the door, after a duplicate-phone check across customers and leads. */
async function createTarget(ctx, c) {
  const perm = c.kind === 'customer' ? 'customers.create' : 'leads.create';
  if (!can(ctx, perm)) throw ApiError.forbidden(`You cannot create ${c.kind}s`);
  if (c.phone && !c.allowDuplicate) {
    const dups = await findByPhone(ctx, c.phone);
    if (dups.length) throw ApiError.conflict('This phone number already belongs to a customer or lead', { duplicates: dups.map(publicMatch) });
  }
  const phone = c.phone ? displayPhone(c.phone) : undefined;
  if (c.kind === 'customer') {
    const doc = await customers.create(ctx, { name: c.name, company: c.company, phone, address: c.address });
    return resolveTarget(ctx, { kind: 'customer', id: String(doc._id) });
  }
  const [firstName, ...rest] = c.name.split(/\s+/);
  const doc = await leads.create(ctx, { firstName, lastName: rest.join(' ') || undefined, company: c.company, phone, location: c.address, source: 'Field visit', allowDuplicate: c.allowDuplicate }, { skipDuplicateCheck: !!c.allowDuplicate });
  return leadTarget(doc);
}

/** Would the caller's lead scope include this lead? */
function leadVisible(ctx, l) {
  const list = scopeIds(ctx);
  if (!list) return true;
  const ids = list.map(String);
  return LEAD_SCOPE.some((f) => l[f] && ids.includes(String(l[f])));
}

/**
 * Customers and leads to visit, most recently updated first, with what helps pick one: company,
 * phone, address, a lead's stage, priority and assignee, and past visits. With `q` (2+ characters)
 * it searches name, company, phone and area; without, it lists the latest ones, so the picker shows
 * a list as soon as it opens. `kind` keeps one of the two; `limit` (default 20) is the most returned.
 * `phone` runs the duplicate check for a new record. Permissions and lead scope apply.
 */
export async function targets(ctx, { q, phone, kind, limit = 20 }) {
  if (phone) {
    return (await findByPhone(ctx, phone)).map((m) => ({ ...publicMatch(m), visible: m.kind === 'customer' ? can(ctx, 'customers.view') : can(ctx, 'leads.view') && leadVisible(ctx, m.doc) }));
  }
  const rx = q && q.trim().length >= 2 ? new RegExp(escapeRegex(q.trim()), 'i') : null;
  const [cs, ls] = await Promise.all([
    kind !== 'lead' && can(ctx, 'customers.view')
      ? Customer.find({ tenantId: ctx.tenantId, ...(rx ? { $or: [{ name: rx }, { company: rx }, { phone: rx }, { city: rx }] } : {}) }).sort({ updatedAt: -1 }).limit(limit).select('name company phone address city updatedAt')
      : [],
    kind !== 'customer' && can(ctx, 'leads.view')
      ? Lead.find({ tenantId: ctx.tenantId, $and: [scopeFilter(ctx, LEAD_SCOPE), ...(rx ? [{ $or: [{ firstName: rx }, { lastName: rx }, { company: rx }, { phone: rx }, { location: rx }] }] : [])] })
        .sort({ updatedAt: -1 }).limit(limit).select('leadNo firstName lastName company phone location stage priority assigneeId updatedAt').populate({ path: 'assigneeId', select: 'name' })
      : [],
  ]);
  // Both lists are newest first, so the newest `limit` of the two together are among these.
  const rows = [
    ...cs.map((c) => ({ at: c.updatedAt, hit: { kind: 'customer', id: String(c._id), label: c.name, company: c.company, phone: c.phone, address: placeOf(c) } })),
    ...ls.map((l) => ({ at: l.updatedAt, hit: { kind: 'lead', id: String(l._id), label: `#${l.leadNo} ${leadName(l)}`, company: l.company, phone: l.phone, address: l.location, stage: l.stage, priority: l.priority, assignee: l.assigneeId?.name || null } })),
  ].sort((a, b) => b.at - a.at).slice(0, limit).map((r) => r.hit);
  const shown = new Set(rows.map((r) => r.id));
  const visits = await FieldVisit.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, 'target.id': { $in: [...cs, ...ls].filter((x) => shown.has(String(x._id))).map((x) => x._id) } } },
    { $group: { _id: '$target.id', n: { $sum: 1 }, last: { $max: '$date' } } },
  ]);
  const vm = new Map(visits.map((v) => [String(v._id), v]));
  return rows.map((r) => ({ ...r, visits: vm.get(r.id)?.n || 0, lastVisit: vm.get(r.id)?.last || null, visible: true }));
}

// ---------- Visits ----------

export async function checkIn(ctx, input) {
  const day = await todayOpenDay(ctx);
  if (await openVisitOf(ctx, day)) throw ApiError.conflict('Check out of your current visit first');
  const s = await getSettings(ctx);
  const photos = await assertFiles(ctx, input.photoIds, { purpose: 'field.' });
  if (s.requireCheckinPhoto && !photos.length) throw ApiError.badRequest('A photo is required to check in');
  let plan = null, target, createdHere = false;
  if (input.planId) {
    plan = await FieldPlan.findOne({ tenantId: ctx.tenantId, _id: assertId(input.planId), userId: ctx.userId });
    if (!plan) throw ApiError.notFound('Planned visit not found');
    if (plan.status !== 'planned') throw ApiError.conflict(plan.status === 'visited' ? 'This planned visit is already done' : 'This planned visit was cancelled');
    target = plan.target.toObject();
  } else if (input.target) {
    target = await resolveTarget(ctx, input.target);
  } else if (input.create) {
    target = await createTarget(ctx, input.create);
    createdHere = true;
  } else {
    throw ApiError.badRequest('Choose a customer or lead, or add a new one');
  }
  const at = new Date();
  const p = { lat: input.lat, lng: input.lng, acc: input.accuracy, at };
  const visit = await FieldVisit.create({
    tenantId: ctx.tenantId, dayId: day._id, userId: ctx.userId, date: day.date, planId: plan?._id, target, createdHere,
    purpose: input.purpose, checkIn: p, checkInPhotoIds: photos.map((f) => f._id),
  });
  await linkFiles(ctx, photos, { kind: 'FieldVisit', id: visit._id });
  if (plan) { plan.status = 'visited'; plan.visitId = visit._id; await plan.save(); }
  await FieldDay.updateOne({ tenantId: ctx.tenantId, _id: day._id }, { $set: { lastPoint: p } });
  changed(ctx);
  return visitJson(visit, new Map((await loadFiles(ctx, visit.checkInPhotoIds)).map((f) => [f.id, f])));
}

export async function checkOut(ctx, id, input) {
  const v = await FieldVisit.findOne({ tenantId: ctx.tenantId, _id: assertId(id), userId: ctx.userId });
  if (!v) throw ApiError.notFound('Visit not found');
  if (v.checkOut?.at) throw ApiError.conflict('You have already checked out of this visit');
  const photos = await assertFiles(ctx, input.photoIds, { purpose: 'field.' });
  const next = input.nextStep;
  if (next?.kind === 'followup') {
    if (v.target.kind !== 'lead') throw ApiError.badRequest('A follow-up date can only be set on a lead. Add a to-do instead.');
    if (!can(ctx, 'leads.edit')) throw ApiError.forbidden('You cannot edit leads');
  }
  if (next?.kind === 'task' && !can(ctx, 'tasks.create')) throw ApiError.forbidden('You cannot create to-dos');
  if (next && next.date < localDate()) throw ApiError.badRequest('The next step date cannot be in the past');

  const at = new Date();
  v.checkOut = { lat: input.lat, lng: input.lng, acc: input.accuracy, at };
  v.checkOutPhotoIds = photos.map((f) => f._id);
  v.outcome = input.outcome;
  v.notes = input.notes;
  v.minutes = Math.max(0, Math.round((at - v.checkIn.at) / 60_000));
  if (next?.kind === 'task') {
    const t = await tasks.create(ctx, { title: next.title || `Follow up: ${v.target.label}`, date: next.date, type: 'Follow-up', related: { kind: v.target.kind, id: String(v.target.id) } });
    v.nextStep = { kind: 'task', date: next.date, title: t.title, taskId: t._id };
  } else if (next?.kind === 'followup') {
    const lead = await Lead.findOne({ tenantId: ctx.tenantId, _id: v.target.id });
    if (!lead) throw ApiError.notFound('Lead not found');
    const from = lead.followUp || null;
    lead.followUp = next.date;
    await lead.save();
    await audit(ctx, 'lead.update', { entity: 'Lead', entityId: lead._id, summary: `Follow-up set from field visit for lead #${lead.leadNo}`, changes: { followUp: { from, to: next.date } } });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
    v.nextStep = { kind: 'followup', date: next.date };
  }
  await v.save();
  await linkFiles(ctx, photos, { kind: 'FieldVisit', id: v._id });
  // Leave the visit on the record's notes so the lead / customer page shows it.
  const note = { text: `Field visit · ${v.outcome}${v.notes ? ` — ${v.notes}` : ''}`, by: ctx.userId, byName: ctx.userName, at };
  if (v.target.kind === 'lead' && can(ctx, 'leads.edit')) await Lead.updateOne({ tenantId: ctx.tenantId, _id: v.target.id }, { $push: { notes: note } });
  if (v.target.kind === 'customer' && can(ctx, 'customers.edit')) await Customer.updateOne({ tenantId: ctx.tenantId, _id: v.target.id }, { $push: { notes: note } });
  await FieldDay.updateOne({ tenantId: ctx.tenantId, _id: v.dayId }, { $set: { lastPoint: v.checkOut } });
  changed(ctx);
  const files = new Map((await loadFiles(ctx, [...v.checkInPhotoIds, ...v.checkOutPhotoIds])).map((f) => [f.id, f]));
  return visitJson(v, files);
}

// ---------- Team, month and report ----------

/** Per-person rows for a date (status, last location, visits, new records, km, allowance, petrol, claim) and their totals. */
async function dayRows(ctx, d, staff) {
  const ids = staff.map((u) => u._id);
  const [days, visits] = await Promise.all([
    FieldDay.find({ tenantId: ctx.tenantId, date: d, userId: { $in: ids } }),
    FieldVisit.find({ tenantId: ctx.tenantId, date: d, userId: { $in: ids } }).sort({ 'checkIn.at': 1 }).select('userId target checkIn checkOut outcome createdHere'),
  ]);
  const dm = new Map(days.map((x) => [String(x.userId), x]));
  const rows = staff.map((u) => {
    const day = dm.get(String(u._id));
    const vs = visits.filter((v) => String(v.userId) === String(u._id));
    const open = vs.find((v) => !v.checkOut?.at);
    const outs = vs.map((v) => v.checkOut?.at).filter(Boolean);
    return {
      user: { id: String(u._id), name: u.name, title: u.title || null },
      status: statusOf(day, open), at: open ? open.target.label : null,
      startedAt: day?.startedAt || null, endedAt: day?.endedAt || null, lastPoint: fix(day?.lastPoint),
      visits: vs.length, created: vs.filter((v) => v.createdHere).length,
      km: round1(day?.km || 0), allowance: day?.allowance || 0, petrol: day?.petrol || 0, claim: claimOf(day), kmFlag: day ? kmFlag(day) : false,
      firstIn: vs[0]?.checkIn.at || null, lastOut: outs.length ? new Date(Math.max(...outs.map(Number))) : null,
    };
  });
  const ORDER = { at_site: 0, active: 1, ended: 2, not_started: 3 };
  rows.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.user.name.localeCompare(b.user.name));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  return {
    rows,
    totals: { staff: rows.length, onField: rows.filter((r) => r.status !== 'not_started').length, visits: sum('visits'), created: sum('created'), km: round1(sum('km')), allowance: sum('allowance'), petrol: sum('petrol'), claim: sum('claim') },
    visits,
  };
}

/** Live today: how many people are at a site, on the move, done for the day, or not started. */
const liveOf = (rows) => ({
  atSite: rows.filter((r) => r.status === 'at_site').length,
  moving: rows.filter((r) => r.status === 'active').length,
  ended: rows.filter((r) => r.status === 'ended').length,
  notStarted: rows.filter((r) => r.status === 'not_started').length,
});

/** How the day's visits went: visits per recorded outcome, the ones still open, and those with none recorded. */
function outcomesOf(visits) {
  const by = new Map();
  for (const v of visits) {
    const k = !v.checkOut?.at ? 'In progress' : (v.outcome || '').trim() || 'Not recorded';
    by.set(k, (by.get(k) || 0) + 1);
  }
  return [...by].map(([outcome, count]) => ({ outcome, count })).sort((a, b) => b.count - a.count || a.outcome.localeCompare(b.outcome));
}

/** Everyone on the field for a date: status, last known location, visits, km, allowance, petrol and claim. */
export async function team(ctx, { date }) {
  const d = date || localDate();
  const { visits: _visits, ...day } = await dayRows(ctx, d, await fieldStaff(ctx));
  return { date: d, ...day };
}

const shiftYmd = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * The field dashboard for a date: who is out of how many, visits, km, travel claim and new
 * customers; the day's planned visits and the overdue ones; one line per person; and visits
 * over the 7 days ending on the date. Team viewers see their team (scope applies); everyone
 * else sees only themselves.
 */
export async function dashboard(ctx, { date }) {
  const today = localDate();
  const d = date || today;
  const teamView = can(ctx, 'field.view_team');
  let staff;
  if (teamView) staff = await fieldStaff(ctx);
  else staff = [(await User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).select('name title')) || { _id: ctx.userId, name: ctx.userName }];
  const ids = staff.map((u) => u._id);
  const from = shiftYmd(d, -6);
  const populate = [{ path: 'userId', select: 'name' }, { path: 'createdBy', select: 'name' }];
  const [summary, dayPlans, overdueCount, overdue, trend] = await Promise.all([
    dayRows(ctx, d, staff),
    FieldPlan.find({ tenantId: ctx.tenantId, userId: { $in: ids }, date: d, status: { $ne: 'cancelled' } }).sort({ status: 1, createdAt: 1 }).limit(200).populate(populate),
    FieldPlan.countDocuments(overdueFilter(ctx, ids, d)),
    FieldPlan.find(overdueFilter(ctx, ids, d)).sort({ date: 1, createdAt: 1 }).limit(20).populate(populate),
    FieldVisit.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, userId: { $in: ids }, date: { $gte: from, $lte: d } } },
      { $group: { _id: '$date', n: { $sum: 1 } } },
    ]),
  ]);
  const tm = new Map(trend.map((t) => [t._id, t.n]));
  const visited = dayPlans.filter((p) => p.status === 'visited').length;
  const names = new Map(staff.map((u) => [String(u._id), u.name]));
  // Latest visits of the day, newest first.
  const latest = [...summary.visits].sort((a, b) => b.checkIn.at - a.checkIn.at).slice(0, 8).map((v) => ({
    id: String(v._id), user: { id: String(v.userId), name: names.get(String(v.userId)) || '' }, target: { kind: v.target.kind, id: v.target.id ? String(v.target.id) : null, label: v.target.label },
    at: v.checkIn.at, outAt: v.checkOut?.at || null, outcome: v.outcome || null, createdHere: !!v.createdHere,
  }));
  const items = [...overdue, ...dayPlans].map((p) => planJson(p, { asOf: d }));
  await markTargets(ctx, items, latest);
  return {
    date: d, today, self: !teamView,
    totals: summary.totals,
    plans: {
      total: dayPlans.length, visited, pending: dayPlans.length - visited, overdue: overdueCount,
      items,
    },
    rows: summary.rows,
    live: liveOf(summary.rows),
    outcomes: outcomesOf(summary.visits),
    latest,
    trend: Array.from({ length: 7 }, (_, i) => shiftYmd(from, i)).map((x) => ({ date: x, visits: tm.get(x) || 0 })),
  };
}

const monthBounds = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return { from: `${m}-01`, to: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) };
};

/** One person's month, day by day. */
export async function month(ctx, { month: m, userId }) {
  const mm = m || localDate().slice(0, 7);
  const user = await resolveUser(ctx, userId);
  const { from, to } = monthBounds(mm);
  const [days, visits] = await Promise.all([
    FieldDay.find({ tenantId: ctx.tenantId, userId: user._id, date: { $gte: from, $lte: to } }).sort({ date: 1 }),
    FieldVisit.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, userId: user._id, date: { $gte: from, $lte: to } } },
      { $group: { _id: '$date', n: { $sum: 1 }, created: { $sum: { $cond: ['$createdHere', 1, 0] } }, minutes: { $sum: '$minutes' } } },
    ]),
  ]);
  const vm = new Map(visits.map((v) => [v._id, v]));
  const rows = days.map((d) => ({
    date: d.date, startedAt: d.startedAt, endedAt: d.endedAt || null, autoEnded: d.autoEnded, visits: vm.get(d.date)?.n || 0, created: vm.get(d.date)?.created || 0,
    onSiteMinutes: vm.get(d.date)?.minutes || 0, trackKm: round1(d.trackKm), manualKm: d.manualKm ?? null, addedKm: round1(d.addedKm), km: round1(d.km),
    allowance: d.allowance, petrol: d.petrol || 0, claim: claimOf(d), kmFlag: kmFlag(d),
  }));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  return {
    month: mm, user: { id: String(user._id), name: user.name }, rows,
    totals: { days: rows.length, visits: sum('visits'), km: round1(sum('km')), allowance: sum('allowance'), petrol: sum('petrol'), claim: sum('claim') },
  };
}

/** Per-person totals for a date range: days on the field, visits, new records, time on site, km, allowance, petrol and claim. */
export async function report(ctx, { from, to, userId }) {
  let ids;
  if (userId) ids = [(await resolveUser(ctx, userId))._id];
  else ids = (await fieldStaff(ctx)).map((u) => u._id);
  const scope = await peopleInView(ctx, teamScope(ctx));
  const match = { tenantId: ctx.tenantId, deletedAt: null, date: { $gte: from, $lte: to } };
  // People who left field roles still appear for days they worked.
  const userMatch = userId ? { userId: { $in: ids } } : scope ? { userId: { $in: scope } } : {};
  const [days, visits] = await Promise.all([
    FieldDay.aggregate([{ $match: { ...match, ...userMatch } }, {
      $group: {
        _id: '$userId', days: { $sum: 1 }, km: { $sum: '$km' }, trackKm: { $sum: '$trackKm' }, allowance: { $sum: '$allowance' }, petrol: { $sum: '$petrol' },
        // Days with kilometres noted by hand: an override, or km added during the day.
        flagged: { $sum: { $cond: [{ $or: [{ $ne: ['$manualKm', null] }, { $gt: [{ $ifNull: ['$addedKm', 0] }, 0] }] }, 1, 0] } },
      },
    }]),
    FieldVisit.aggregate([{ $match: { ...match, ...userMatch } }, { $group: { _id: '$userId', visits: { $sum: 1 }, created: { $sum: { $cond: ['$createdHere', 1, 0] } }, minutes: { $sum: '$minutes' } } }]),
  ]);
  const all = [...new Set([...ids.map(String), ...days.map((d) => String(d._id))])];
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: all } }).select('name title');
  const dm = new Map(days.map((d) => [String(d._id), d]));
  const vm = new Map(visits.map((v) => [String(v._id), v]));
  const rows = users.map((u) => {
    const d = dm.get(String(u._id)), v = vm.get(String(u._id));
    const allowance = d?.allowance || 0, petrol = d?.petrol || 0;
    return { user: { id: String(u._id), name: u.name, title: u.title || null }, days: d?.days || 0, visits: v?.visits || 0, created: v?.created || 0, onSiteMinutes: v?.minutes || 0, trackKm: round1(d?.trackKm || 0), km: round1(d?.km || 0), manualDays: d?.flagged || 0, allowance, petrol, claim: allowance + petrol };
  }).sort((a, b) => b.km - a.km || a.user.name.localeCompare(b.user.name));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  return { from, to, rows, totals: { days: sum('days'), visits: sum('visits'), created: sum('created'), onSiteMinutes: sum('onSiteMinutes'), km: round1(sum('km')), allowance: sum('allowance'), petrol: sum('petrol'), claim: sum('claim') } };
}

const inrCell = (paise) => (paise / 100).toFixed(2);
const CSV_COLS = [
  { label: 'Person', get: (r) => r.user.name },
  { label: 'Days on field', get: (r) => r.days },
  { label: 'Visits', get: (r) => r.visits },
  { label: 'New customers / leads', get: (r) => r.created },
  { label: 'Time on site (min)', get: (r) => r.onSiteMinutes },
  { label: 'GPS km', get: (r) => r.trackKm },
  { label: 'Km counted', get: (r) => r.km },
  { label: 'Days with manual km', get: (r) => r.manualDays },
  { label: 'Travel allowance (INR)', get: (r) => inrCell(r.allowance) },
  { label: 'Petrol (INR)', get: (r) => inrCell(r.petrol) },
  { label: 'Travel claim (INR)', get: (r) => inrCell(r.claim) },
];

export async function exportReport(ctx, q) {
  const r = await report(ctx, q);
  await audit(ctx, 'field.export', { entity: 'FieldDay', summary: `Exported field visit report ${q.from} to ${q.to} (${r.rows.length} people)` });
  const total = { user: { name: 'Total' }, ...r.totals, trackKm: round1(r.rows.reduce((a, x) => a + x.trackKm, 0)), manualDays: r.rows.reduce((a, x) => a + x.manualDays, 0) };
  return toCsv([...r.rows, total], CSV_COLS);
}

// ---------- Visit plans ----------

export async function listPlans(ctx, { date, from, to, userId, status }) {
  const f = { tenantId: ctx.tenantId };
  if (userId) f.userId = (await resolveUser(ctx, userId))._id;
  else {
    const ids = await peopleInView(ctx, teamScope(ctx));
    if (ids) f.userId = { $in: ids };
  }
  if (date) f.date = date;
  else if (from || to) f.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  if (status) f.status = status;
  const items = await FieldPlan.find(f).sort({ date: 1, createdAt: 1 }).limit(500).populate([{ path: 'userId', select: 'name' }, { path: 'createdBy', select: 'name' }]);
  const out = items.map((p) => planJson(p));
  await markTargets(ctx, out);
  return out;
}

/**
 * Planned and done visits at one customer or lead (the lead panel), newest first: the record must be
 * visible to the caller, and only visits of people in their field scope are listed.
 */
export async function forTarget(ctx, { kind, id }) {
  const t = await resolveTarget(ctx, { kind, id });
  const ids = teamScope(ctx);
  const f = { tenantId: ctx.tenantId, 'target.kind': kind, 'target.id': t.id, ...(ids ? { userId: { $in: ids } } : {}) };
  const [plans, visits] = await Promise.all([
    FieldPlan.find(f).sort({ date: -1, createdAt: -1 }).limit(50).populate([{ path: 'userId', select: 'name' }, { path: 'createdBy', select: 'name' }]),
    FieldVisit.find(f).sort({ 'checkIn.at': -1 }).limit(50).populate({ path: 'userId', select: 'name' }),
  ]);
  const files = new Map((await loadFiles(ctx, visits.flatMap((v) => [...v.checkInPhotoIds, ...v.checkOutPhotoIds]))).map((x) => [x.id, x]));
  const userOf = (u) => (u?.name ? { id: String(u._id), name: u.name } : { id: String(u?._id || u) });
  return {
    plans: plans.map((p) => planJson(p, { asOf: localDate() })),
    visits: visits.map((v) => ({ ...visitJson(v, files), user: userOf(v.userId) })),
  };
}

export async function createPlan(ctx, { userId, date, target, note }) {
  if (date < localDate()) throw ApiError.badRequest('Plan visits for today or a later date');
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), status: 'active' }).select('name roleId');
  if (!u) throw ApiError.badRequest('This person is not an active member of your organization');
  if (!inScope(teamScope(ctx), u._id)) throw ApiError.forbidden('You can only plan visits for your own team');
  if (!(await userHasPermission(ctx.tenantId, u._id, 'field.use'))) throw ApiError.badRequest(`${u.name} does not use field visits`);
  const t = await resolveTarget(ctx, target);
  if (await FieldPlan.exists({ tenantId: ctx.tenantId, userId: u._id, date, 'target.id': t.id, status: 'planned' })) throw ApiError.conflict('This visit is already planned for that day');
  const plan = await FieldPlan.create({ tenantId: ctx.tenantId, userId: u._id, date, target: t, note, createdBy: ctx.userId });
  await audit(ctx, 'field.plan_create', { entity: 'FieldPlan', entityId: plan._id, summary: `Planned a visit to ${t.label} for ${u.name} on ${date}` });
  if (String(u._id) !== String(ctx.userId)) await notify(ctx.tenantId, u._id, { type: 'field.plan', title: 'New field visit planned for you', body: `${t.label} · ${date}`, link: '/field-visits' });
  changed(ctx);
  await plan.populate([{ path: 'userId', select: 'name' }, { path: 'createdBy', select: 'name' }]);
  return planJson(plan);
}

async function managedPlan(ctx, id) {
  const plan = await FieldPlan.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!plan || !inScope(teamScope(ctx), plan.userId)) throw ApiError.notFound('Planned visit not found');
  return plan;
}

export async function updatePlan(ctx, id, data) {
  const plan = await managedPlan(ctx, id);
  if (plan.status !== 'planned') throw ApiError.conflict('Only planned visits can be changed');
  if (data.date) {
    if (data.date < localDate()) throw ApiError.badRequest('Plan visits for today or a later date');
    plan.date = data.date;
  }
  if (data.note !== undefined) plan.note = data.note;
  if (data.status === 'cancelled') { plan.status = 'cancelled'; plan.cancelReason = data.cancelReason; }
  await plan.save();
  await audit(ctx, data.status === 'cancelled' ? 'field.plan_cancel' : 'field.plan_update', { entity: 'FieldPlan', entityId: plan._id, summary: `${data.status === 'cancelled' ? 'Cancelled' : 'Updated'} planned visit to ${plan.target.label} (${plan.date})` });
  if (data.status === 'cancelled' && String(plan.userId) !== String(ctx.userId)) await notify(ctx.tenantId, plan.userId, { type: 'field.plan', title: 'Planned visit cancelled', body: `${plan.target.label} · ${plan.date}`, link: '/field-visits' });
  changed(ctx);
  await plan.populate([{ path: 'userId', select: 'name' }, { path: 'createdBy', select: 'name' }]);
  return planJson(plan);
}

export async function removePlan(ctx, id) {
  const plan = await managedPlan(ctx, id);
  if (plan.status === 'visited') throw ApiError.conflict('A visited plan is part of the visit history and cannot be deleted');
  plan.deletedAt = new Date(); plan.deletedBy = ctx.userId;
  await plan.save();
  await audit(ctx, 'field.plan_delete', { entity: 'FieldPlan', entityId: plan._id, summary: `Deleted planned visit to ${plan.target.label} (${plan.date})` });
  changed(ctx);
}
