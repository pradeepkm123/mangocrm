import { User, Tenant, Setting } from '../../models/index.js';
import { userHasPermission } from '../../services/access.service.js';
import { entitlement, platformConfig } from '../../services/plan.service.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, scopeFilter, inScope } from '../../middleware/auth.js';
import { resolveRange, toCsv, peopleInView } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { notify, notifyMany, recipientsWithPerm } from '../../services/notification.service.js';
import * as leads from '../../services/lead.service.js';
import { openableIds } from '../../services/openable.js';
import { emitToTenant } from '../../realtime/socket.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { randomToken, sha256 } from '../../utils/crypto.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { findByPhone, normalizePhone, displayPhone } from './phone.js';
import { CallDevice, CallLog, CALL_STATUSES } from './model.js';

const SETTINGS_KEY = 'calls.settings';
const TRACK_KEY = 'calls.track'; // per staff member (Setting.userId)
export const DEFAULT_REASONS = ['Personal call', 'Wrong number', 'Spam / promotional call', 'Vendor or supplier', 'Existing customer – no new enquiry', 'Job enquiry'];
/** Outgoing capture is off by default so existing organizations keep their behaviour until a manager turns it on. */
export const DEFAULT_SETTINGS = { minCallMinutes: 1, reasons: DEFAULT_REASONS, incomingCalls: true, outgoingCalls: false, missedCalls: true };
/** Source stored on leads created from a call, like the other plain-text lead sources ("Walk-in", "Field visit"). */
export const LEAD_SOURCE = 'Call';
const TRACK_LABEL = { all: 'All SIMs', sim1: 'SIM 1', sim2: 'SIM 2' };
const MISSED = ['missed', 'rejected'];
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'calls' });
const POP = [
  { path: 'userId', select: 'name' }, { path: 'leadId', select: 'leadNo firstName lastName stage' }, { path: 'requestedBy', select: 'name' },
  { path: 'decidedBy', select: 'name' }, { path: 'calledBackBy', select: 'name' },
];
const MAX_DEVICES = 5;
const DAY_MS = 864e5;

export const getSettings = (ctx) => getSetting(ctx, SETTINGS_KEY, DEFAULT_SETTINGS);

/**
 * Where staff download the companion app, from CALLS_APP_DOWNLOAD_URL. Only http(s) links are
 * passed on; without one the page tells staff to ask their admin.
 */
export function appDownloadUrl() {
  const raw = (process.env.CALLS_APP_DOWNLOAD_URL || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Settings as the web page reads them: stored values plus the deployment's app download link. */
export const publicSettings = async (ctx) => ({ ...(await getSettings(ctx)), appDownloadUrl: appDownloadUrl() });

export async function updateSettings(ctx, data) {
  if (data.reasons) data.reasons = [...new Set(data.reasons.map((r) => r.trim()).filter(Boolean))];
  const s = { ...DEFAULT_SETTINGS, ...(await setSetting(ctx, SETTINGS_KEY, data)) };
  const on = [s.incomingCalls && 'incoming', s.outgoingCalls && 'outgoing', s.missedCalls && 'missed'].filter(Boolean);
  await audit(ctx, 'calls.settings', { entity: 'Setting', summary: `Updated call lead settings (minimum ${s.minCallMinutes} min, ${s.reasons?.length ?? 0} ignore reasons, capturing ${on.join(', ') || 'no'} calls)` });
  changed(ctx.tenantId);
  return { ...s, appDownloadUrl: appDownloadUrl() };
}

// ---------- SIM tracking (per staff member) ----------

const trackSlot = (track) => (track === 'sim1' ? 1 : track === 'sim2' ? 2 : null);

/** A call from an untracked SIM is stored but never becomes a call lead. Calls without SIM data count as tracked. */
export const simTracked = (track, simSlot) => !trackSlot(track) || !simSlot || simSlot === trackSlot(track);

/** "SIM 1", "SIM 1 (Jio)" or the phone's own SIM name. */
export function simName(slot, label) {
  if (!slot) return label || null;
  return label && !/^sim\s*\d$/i.test(label) ? `SIM ${slot} (${label})` : `SIM ${slot}`;
}

export async function trackOf(ctx, userId) {
  return (await getSetting(ctx, TRACK_KEY, { track: 'all' }, { userId })).track;
}

async function tracksOf(ctx, userIds) {
  const rows = await Setting.find({ tenantId: ctx.tenantId, key: TRACK_KEY, userId: { $in: userIds } }).select('userId value');
  return new Map(rows.map((r) => [String(r.userId), r.value?.track || 'all']));
}

/** Managers (calls.manage) choose which SIM of a person's phones produces call leads. */
export async function setTrack(ctx, userId, { track }) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId) }).select('name');
  if (!u) throw ApiError.notFound('Person not found');
  if (!inScope(ctx, u._id)) throw ApiError.forbidden('You can only change tracking for your own team');
  await setSetting(ctx, TRACK_KEY, { track }, { userId: u._id });
  await audit(ctx, 'calls.track', { entity: 'User', entityId: u._id, summary: `Call leads for ${u.name} now come from ${TRACK_LABEL[track]}` });
  if (String(u._id) !== String(ctx.userId)) {
    await notify(ctx.tenantId, u._id, { type: 'calls.track', title: 'Call tracking changed', body: `Call leads now come from ${TRACK_LABEL[track]} on your phone`, link: '/calls?tab=phones' });
  }
  changed(ctx.tenantId);
  return { userId: String(u._id), track };
}

// ---------- Visibility ----------

/** Filter for whose calls the caller sees: their own, or their scope with calls.view_team. */
async function whoFilter(ctx, userId) {
  if (userId && String(userId) !== String(ctx.userId)) {
    const u = await User.exists({ tenantId: ctx.tenantId, _id: assertId(userId) });
    if (!u) throw ApiError.notFound('Person not found');
    if (!can(ctx, 'calls.view_team')) throw ApiError.forbidden('You can only see your own calls');
    if (!inScope(ctx, userId)) throw ApiError.forbidden('You can only see calls of your own team');
    return { userId: assertId(userId) };
  }
  if (userId) return { userId: ctx.userId };
  return can(ctx, 'calls.view_team') ? scopeFilter(ctx, ['userId']) : { userId: ctx.userId };
}

/** whoFilter for lists and counts: a team view is also kept to the branch picked in the topbar switcher. */
async function listWho(ctx, userId) {
  const who = await whoFilter(ctx, userId);
  if (userId || !can(ctx, 'calls.view_team')) return who;
  const ids = await peopleInView(ctx);
  return ids ? { userId: { $in: ids } } : who;
}

async function visibleCall(ctx, id) {
  const c = await CallLog.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...(await whoFilter(ctx)) });
  if (!c) throw ApiError.notFound('Call not found');
  return c;
}

// ---------- Classification (shared by device ingestion and manual logging) ----------

/**
 * Decide what a call is, by the call settings and the person's tracked SIM:
 * - a call from an untracked SIM is only logged;
 * - missed and rejected calls (Missed on) wait under "Missed — call back", whatever their length;
 * - incoming (Incoming on) and outgoing (Outgoing on) calls at least the minimum length with a
 *   number that is not a lead, customer or staff member become call leads (pending review), and
 *   with an existing lead's number are marked "already a lead";
 * - everything else is just logged for the report.
 */
export async function classify(ctx, { phone, direction, durationSec, simSlot }, { settings, track = 'all' }, cache = new Map()) {
  if (!cache.has(phone)) cache.set(phone, await findByPhone(ctx, phone, { staff: true, limit: 1 }));
  const found = cache.get(phone);
  const m = found.find((x) => x.kind === 'lead') || found.find((x) => x.kind === 'customer') || found.find((x) => x.kind === 'staff') || null;
  const match = m ? { kind: m.kind, id: m.doc._id, label: m.label } : { kind: null };
  let status = null, leadId;
  if (!simTracked(track, simSlot)) return { match, status, leadId };
  if (MISSED.includes(direction)) {
    if (settings.missedCalls) { status = 'missed'; if (m?.kind === 'lead') leadId = m.doc._id; }
  } else if ((direction === 'incoming' ? settings.incomingCalls : settings.outgoingCalls) && durationSec >= minSecondsOf(settings)) {
    if (!m) status = 'pending';
    else if (m.kind === 'lead') { status = 'existing'; leadId = m.doc._id; }
  }
  return { match, status, leadId };
}

const minSecondsOf = (s) => Math.round((Number(s.minCallMinutes) || 0) * 60);

/**
 * A missed call clears itself once anyone in the company has a later outgoing call, or an answered
 * incoming call, with the same number — uploaded by a phone or logged by hand. The first such call
 * is recorded as the call-back. Safe to run repeatedly: only calls still "missed" change.
 */
export async function resolveMissed(ctx, phones) {
  const list = [...new Set(phones)].filter(Boolean);
  if (!list.length) return 0;
  const open = await CallLog.find({ tenantId: ctx.tenantId, status: 'missed', phone: { $in: list } }).select('phone startedAt').sort({ startedAt: 1 });
  if (!open.length) return 0;
  const contacts = await CallLog.find({
    tenantId: ctx.tenantId, phone: { $in: [...new Set(open.map((o) => o.phone))] }, direction: { $in: ['outgoing', 'incoming'] }, startedAt: { $gt: open[0].startedAt },
  }).select('phone startedAt userId').sort({ startedAt: 1 });
  const ops = [];
  for (const m of open) {
    const c = contacts.find((x) => x.phone === m.phone && x.startedAt > m.startedAt);
    if (c) ops.push({ updateOne: { filter: { tenantId: ctx.tenantId, _id: m._id, status: 'missed' }, update: { $set: { status: 'called_back', calledBackAt: c.startedAt, calledBackBy: c.userId, calledBackCallId: c._id } } } });
  }
  if (!ops.length) return 0;
  return (await CallLog.bulkWrite(ops, { ordered: false })).modifiedCount;
}

// ---------- Devices ----------

const USER_POP = { path: 'userId', select: 'name roleId photoFileId', populate: { path: 'roleId', select: 'name' } };
const deviceJson = (d, track = 'all') => {
  const u = d.userId;
  const lastSync = d.lastSeenAt || null;
  return {
    id: String(d._id), name: d.name, tokenTail: d.tokenTail, deviceModel: d.deviceModel || null, sims: d.sims || [],
    user: u?.name ? { id: String(u._id), name: u.name, role: u.roleId?.name || null, photoUrl: u.photoUrl || null, track } : { id: String(u), track },
    lastSeenAt: lastSync, lastBatch: d.lastBatch?.at ? d.lastBatch : null, totalCalls: d.totalCalls, createdAt: d.createdAt,
    // No upload for over a day (or never, a day after registering): the app is probably stopped by battery saving.
    stale: Date.now() - new Date(lastSync || d.createdAt).getTime() > DAY_MS,
  };
};

/** Registered phones: managers (calls.view_team / calls.manage) see their scope's phones, others only their own. */
export async function listDevices(ctx) {
  const team = can(ctx, 'calls.view_team') || can(ctx, 'calls.manage');
  // A team's phones are kept to the branch picked in the topbar switcher.
  const ids = team ? await peopleInView(ctx) : null;
  const f = { tenantId: ctx.tenantId, revokedAt: null, ...(team ? (ids ? { userId: { $in: ids } } : {}) : { userId: ctx.userId }) };
  const items = await CallDevice.find(f).sort({ createdAt: -1 }).populate(USER_POP);
  const tracks = await tracksOf(ctx, [...new Set(items.map((d) => String(d.userId?._id || d.userId)))]);
  return items.map((d) => deviceJson(d, tracks.get(String(d.userId?._id || d.userId)) || 'all'));
}

/**
 * Register a phone; the token is returned once and never again. The companion app calls this
 * itself after the staff member signs in with their CRM username and password ("Set up").
 */
export async function registerDevice(ctx, { name, userId, deviceModel }) {
  let owner = ctx.userId;
  if (userId && String(userId) !== String(ctx.userId)) {
    if (!can(ctx, 'calls.manage')) throw ApiError.forbidden('You can only register your own phone');
    const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), status: 'active' }).select('roleId name');
    if (!u) throw ApiError.badRequest('This person is not an active member of your organization');
    if (!(await userHasPermission(ctx.tenantId, u._id, 'calls.view'))) throw ApiError.badRequest(`${u.name} does not have access to call leads`);
    owner = u._id;
  }
  if ((await CallDevice.countDocuments({ tenantId: ctx.tenantId, userId: owner, revokedAt: null })) >= MAX_DEVICES) throw ApiError.conflict(`At most ${MAX_DEVICES} phones per person. Remove an old one first.`);
  const token = `cdv_${randomToken(32)}`;
  const d = await CallDevice.create({ tenantId: ctx.tenantId, userId: owner, name, deviceModel, tokenHash: sha256(token), tokenTail: token.slice(-4), createdBy: ctx.userId });
  await audit(ctx, 'calls.device_register', { entity: 'CallDevice', entityId: d._id, summary: `Registered phone "${name}" for call capture` });
  changed(ctx.tenantId);
  await d.populate(USER_POP);
  return { device: deviceJson(d, await trackOf(ctx, owner)), token };
}

export async function revokeDevice(ctx, id) {
  const d = await CallDevice.findOne({ tenantId: ctx.tenantId, _id: assertId(id), revokedAt: null });
  if (!d) throw ApiError.notFound('Phone not found');
  if (String(d.userId) !== String(ctx.userId) && !can(ctx, 'calls.manage')) throw ApiError.forbidden('Only the owner or an administrator can remove this phone');
  d.revokedAt = new Date(); d.revokedBy = ctx.userId;
  await d.save();
  await audit(ctx, 'calls.device_revoke', { entity: 'CallDevice', entityId: d._id, summary: `Signed out phone "${d.name}"` });
  changed(ctx.tenantId);
}

// ---------- Companion-app ingestion (device token, no session) ----------

export const tokenFrom = (req) => {
  const h = req.get('authorization') || '';
  return (h.startsWith('Device ') ? h.slice(7) : req.get('x-device-token') || '').trim();
};

/**
 * Authenticates the companion app by its device token and runs the rest of the request inside
 * the device's tenant. Refuses revoked phones, disabled staff, suspended organizations, plans
 * without leads and roles without call access — the same rules a signed-in user would meet.
 */
export async function deviceAuth(req, _res, next) {
  try {
    const token = tokenFrom(req);
    if (!token.startsWith('cdv_')) throw ApiError.unauthorized('Send the device token as "Authorization: Device <token>"');
    const device = await CallDevice.findOne({ tokenHash: sha256(token) }).setOptions({ crossTenant: true });
    if (!device || device.revokedAt) throw ApiError.unauthorized('This phone is not registered or was signed out');
    const X = { crossTenant: true };
    const [user, tenant] = await Promise.all([
      User.findOne({ _id: device.userId, tenantId: device.tenantId }).setOptions(X).select('name status roleId'),
      Tenant.findById(device.tenantId),
    ]);
    if (!user || user.status !== 'active') throw ApiError.unauthorized('The staff account for this phone is not active');
    if (!tenant || tenant.status !== 'active') throw ApiError.forbidden('Your organization is suspended');
    if (!entitlement(tenant, await platformConfig()).modules.includes('leads')) throw new ApiError(402, 'PLAN_UPGRADE_REQUIRED', 'Your plan does not include leads. Upgrade to use call leads.');
    if (!(await userHasPermission(device.tenantId, user._id, 'calls.view', { crossTenant: true }))) throw ApiError.forbidden('This staff member no longer has access to call leads');
    req.device = device;
    req.ctx = { tenantId: device.tenantId, userId: user._id, userName: user.name, ip: req.ip, device: true };
    tenantStore.run({ tenantId: device.tenantId }, () => next());
  } catch (e) { next(e); }
}

/**
 * What the companion app needs to know: who it reports for, the minimum call length, which calls
 * the organization captures, and which SIM this person's calls are tracked on.
 */
export async function deviceStatus(ctx, device) {
  const [s, track] = await Promise.all([getSettings(ctx), trackOf(ctx, ctx.userId)]);
  return {
    device: { id: String(device._id), name: device.name, deviceModel: device.deviceModel || null, lastSeenAt: device.lastSeenAt || null },
    user: { id: String(ctx.userId), name: ctx.userName },
    minCallSeconds: minSecondsOf(s),
    capture: { incoming: !!s.incomingCalls, outgoing: !!s.outgoingCalls, missed: !!s.missedCalls },
    track, trackSimSlot: trackSlot(track),
  };
}

/** SIM slot from the payload, or from a label such as "SIM 2" when the slot is not sent. */
const slotOf = (c) => c.simSlot || Number(/^sim\s*([1-4])$/i.exec(c.simLabel || '')?.[1]) || undefined;

/**
 * Store a batch of call log entries from a phone. Idempotent by device + number + start time:
 * a call sent again is not stored twice and keeps its review state.
 */
export async function ingest(ctx, device, calls, { deviceModel } = {}) {
  const [settings, track] = await Promise.all([getSettings(ctx), trackOf(ctx, ctx.userId)]);
  const latest = Date.now() + 5 * 60_000;
  const cache = new Map();
  const ops = [];
  const sims = new Set();
  let invalid = 0;
  for (const c of calls) {
    const phone = normalizePhone(c.number);
    const startedAt = new Date(c.startedAt);
    if (phone.length < 3 || phone.length > 15 || startedAt.getTime() > latest) { invalid++; continue; }
    const durationSec = MISSED.includes(c.direction) ? 0 : c.durationSec;
    const simSlot = slotOf(c);
    const sim = simName(simSlot, c.simLabel);
    if (sim) sims.add(sim);
    const k = await classify(ctx, { phone, direction: c.direction, durationSec, simSlot }, { settings, track }, cache);
    ops.push({
      updateOne: {
        filter: { tenantId: ctx.tenantId, deviceId: device._id, phone, startedAt },
        update: { $setOnInsert: { userId: ctx.userId, source: 'device', rawNumber: c.number, contactName: c.name, direction: c.direction, durationSec, simSlot, simLabel: c.simLabel, match: k.match, status: k.status, leadId: k.leadId, deletedAt: null } },
        upsert: true,
      },
    });
  }
  let created = 0, callLeads = 0, missed = 0, calledBack = 0;
  if (ops.length) {
    const r = await CallLog.bulkWrite(ops, { ordered: true });
    created = r.upsertedCount;
    const inserted = Object.entries(r.upsertedIds || {}).map(([i, id]) => ({ id, ...ops[i].updateOne }));
    callLeads = inserted.filter((x) => x.update.$setOnInsert.status === 'pending').length;
    calledBack = await resolveMissed(ctx, inserted.map((x) => x.filter.phone));
    const missedIds = inserted.filter((x) => x.update.$setOnInsert.status === 'missed').map((x) => x.id);
    if (missedIds.length) missed = await CallLog.countDocuments({ tenantId: ctx.tenantId, _id: { $in: missedIds }, status: 'missed' });
  }
  const now = new Date();
  await CallDevice.updateOne({ tenantId: ctx.tenantId, _id: device._id }, {
    $set: { lastSeenAt: now, lastBatch: { received: calls.length, created, at: now }, ...(deviceModel ? { deviceModel } : {}) },
    $inc: { totalCalls: created },
    ...(sims.size ? { $addToSet: { sims: { $each: [...sims] } } } : {}),
  });
  if (callLeads) await notify(ctx.tenantId, ctx.userId, { type: 'calls.new', title: `${callLeads} new call lead${callLeads === 1 ? '' : 's'} to review`, link: '/calls' });
  if (missed) await notify(ctx.tenantId, ctx.userId, { type: 'calls.missed', title: `${missed} missed call${missed === 1 ? '' : 's'} to call back`, link: '/calls?status=missed' });
  if (created) changed(ctx.tenantId);
  return { received: calls.length, created, duplicates: ops.length - created, invalid, callLeads, missed, calledBack };
}

// ---------- Calls ----------

function listFilter(ctx, who, q) {
  const f = { tenantId: ctx.tenantId, ...who };
  const status = q.status || 'pending';
  if (status !== 'all') f.status = status;
  if (q.direction) f.direction = q.direction;
  if (q.from || q.to) {
    const r = resolveRange({ range: 'custom', from: q.from || q.to, to: q.to || q.from });
    f.startedAt = { $gte: r.from, $lt: r.to };
  }
  if (q.q) {
    const digits = q.q.replace(/\D/g, '');
    const rx = new RegExp(escapeRegex(q.q), 'i');
    f.$and = [{ $or: [{ contactName: rx }, { 'match.label': rx }, ...(digits.length >= 3 ? [{ phone: new RegExp(digits) }] : [])] }];
  }
  return f;
}

/** A call can be tied to another person's lead (the number matched it): that lead is named, not linked. */
async function markLeads(ctx, calls) {
  const out = calls.map((c) => c.toJSON());
  const open = await openableIds(ctx, 'lead', out.map((c) => c.leadId?.id));
  return out.map((c) => (c.leadId?.id && !open.has(String(c.leadId.id)) ? { ...c, leadId: { ...c.leadId, open: false } } : c));
}

export async function list(ctx, q) {
  const who = await listWho(ctx, q.userId);
  const filter = listFilter(ctx, who, q);
  const paging = parsePaging(q, { defaultLimit: 30 });
  const [items, total] = await Promise.all([
    CallLog.find(filter).sort({ startedAt: -1 }).skip(paging.skip).limit(paging.limit).populate(POP),
    CallLog.countDocuments(filter),
  ]);
  return { data: await markLeads(ctx, items), meta: pageMeta(total, paging) };
}

export async function counts(ctx, { userId }) {
  const who = await listWho(ctx, userId);
  const rows = await CallLog.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, ...who } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const out = Object.fromEntries(CALL_STATUSES.map((s) => [s, 0]));
  let all = 0;
  for (const r of rows) { if (r._id) out[r._id] = r.n; all += r.n; }
  return { ...out, all };
}

export async function logManual(ctx, input) {
  const phone = normalizePhone(input.phone);
  if (phone.length < 3) throw ApiError.badRequest('Enter a valid phone number');
  const settings = await getSettings(ctx);
  const durationSec = MISSED.includes(input.direction) ? 0 : input.durationSec;
  // A call logged by hand has no SIM, so the person's tracked SIM does not filter it.
  const k = await classify(ctx, { phone, direction: input.direction, durationSec }, { settings });
  const c = await CallLog.create({
    tenantId: ctx.tenantId, userId: ctx.userId, source: 'manual', phone, rawNumber: input.phone, contactName: input.contactName,
    direction: input.direction, startedAt: input.startedAt, durationSec, note: input.note, ...k,
  });
  await audit(ctx, 'calls.log', { entity: 'CallLog', entityId: c._id, summary: `Logged a ${c.direction} call with ${input.phone}` });
  // Logging the call-back by hand clears earlier missed calls; a missed call logged late may already be answered.
  await resolveMissed(ctx, [phone]);
  changed(ctx.tenantId);
  return CallLog.findOne({ tenantId: ctx.tenantId, _id: c._id }).populate(POP);
}

/**
 * "Mark called back" for a missed call when the call-back is not in the call log (another phone,
 * WhatsApp call). Clears every open missed call from that number, like a real call-back would.
 */
export async function markCalledBack(ctx, id) {
  const c = await visibleCall(ctx, id);
  if (c.status !== 'missed') throw ApiError.conflict(c.status === 'called_back' ? 'This number was already called back' : 'Only missed calls can be marked as called back');
  const now = new Date();
  const r = await CallLog.updateMany(
    { tenantId: ctx.tenantId, phone: c.phone, status: 'missed', startedAt: { $lte: now } },
    { $set: { status: 'called_back', calledBackAt: now, calledBackBy: ctx.userId }, $unset: { calledBackCallId: 1 } },
  );
  await audit(ctx, 'calls.called_back', { entity: 'CallLog', entityId: c._id, summary: `Marked missed call${r.modifiedCount > 1 ? `s (${r.modifiedCount})` : ''} from ${c.rawNumber || c.phone} as called back` });
  changed(ctx.tenantId);
  return CallLog.findOne({ tenantId: ctx.tenantId, _id: c._id }).populate(POP);
}

/** Undo a manual entry (device entries come from the phone's own log and cannot be removed). */
export async function removeManual(ctx, id) {
  const c = await visibleCall(ctx, id);
  if (c.source !== 'manual') throw ApiError.badRequest('Calls captured by the phone app cannot be deleted. Ignore them instead.');
  if (String(c.userId) !== String(ctx.userId) && !can(ctx, 'calls.manage')) throw ApiError.forbidden('Only the person who logged this call can delete it');
  c.deletedAt = new Date(); c.deletedBy = ctx.userId;
  await c.save();
  await audit(ctx, 'calls.delete', { entity: 'CallLog', entityId: c._id, summary: `Deleted manually logged call with ${c.rawNumber || c.phone}${c.leadId ? ' (the lead stays)' : ''}` });
  changed(ctx.tenantId);
}

/** "Add to leads": creates the lead through the lead service, or links the existing lead with this number. */
export async function accept(ctx, id, input) {
  const c = await visibleCall(ctx, id);
  if (c.status === 'accepted' || c.status === 'existing') throw ApiError.conflict('This call is already linked to a lead');
  if (c.status === 'missed') throw ApiError.conflict('Call this number back before adding it to leads');
  if (c.status !== null && c.status !== 'pending' && c.status !== 'called_back') throw ApiError.conflict('Undo the ignore before adding this call to leads');
  const markExisting = async (lead) => {
    c.status = 'existing'; c.leadId = lead._id; c.reviewedBy = ctx.userId; c.reviewedAt = new Date();
    await c.save();
    changed(ctx.tenantId);
    const open = (await openableIds(ctx, 'lead', [lead._id])).has(String(lead._id));
    return { status: 'existing', lead: { id: String(lead._id), leadNo: lead.leadNo, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), stage: lead.stage, ...(open ? {} : { open }) }, call: await c.populate(POP) };
  };
  const dup = (await findByPhone(ctx, c.phone, { customers: false, limit: 1 }))[0];
  if (dup) return markExisting(dup.doc);
  const when = c.startedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  let lead;
  try {
    lead = await leads.create(ctx, {
      firstName: input.firstName, lastName: input.lastName, company: input.company, interest: input.interest, location: input.location,
      phone: displayPhone(c.rawNumber || c.phone), source: input.source || LEAD_SOURCE,
      note: [`From a ${c.direction} call on ${when} (${Math.round(c.durationSec / 60)} min).`, input.note].filter(Boolean).join(' '),
    });
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.details?.duplicates?.length) return markExisting(e.details.duplicates[0]);
    throw e;
  }
  c.status = 'accepted'; c.leadId = lead._id; c.reviewedBy = ctx.userId; c.reviewedAt = new Date();
  c.match = { kind: 'lead', id: lead._id, label: `#${lead.leadNo} ${[lead.firstName, lead.lastName].filter(Boolean).join(' ')}` };
  await c.save();
  if (lead.source === LEAD_SOURCE) await offerLeadSource(ctx);
  changed(ctx.tenantId);
  return { status: 'accepted', lead: { id: String(lead._id), leadNo: lead.leadNo, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), stage: lead.stage }, call: await c.populate(POP) };
}

/**
 * Leads from calls carry the source "Call". When the organization keeps a list of lead sources
 * (Settings → Lead sources) without it, add it so lead forms and filters can show it.
 */
async function offerLeadSource(ctx) {
  const t = await Tenant.findById(ctx.tenantId).select('settings.leadSources');
  const list = t?.settings?.leadSources;
  if (!list?.length || list.includes(LEAD_SOURCE) || list.length >= 50) return;
  await Tenant.updateOne({ _id: ctx.tenantId }, { $addToSet: { 'settings.leadSources': LEAD_SOURCE } });
  await audit(ctx, 'calls.lead_source', { entity: 'Tenant', entityId: ctx.tenantId, summary: `Added "${LEAD_SOURCE}" to the lead sources for leads created from calls` });
}

/**
 * Who is asked to approve an ignore: the people who hold calls.manage AND may see the calls of the person it came from
 * (calls.view_team; whether that person is inside their scope is checked by the notice, as `ownerId`). A manager who could not
 * open the call is not told its number or the reason. Never the person asking.
 */
async function approversOf(ctx) {
  const teamViewers = new Set((await recipientsWithPerm(ctx, 'calls.view_team', { exclude: [ctx.userId], limit: 0 })).map((u) => String(u._id)));
  return (await recipientsWithPerm(ctx, 'calls.manage', { exclude: [ctx.userId], limit: 0 })).map((u) => u._id).filter((id) => teamViewers.has(String(id)));
}

/** Ignore with a reason. Managers ignore at once; anyone else's ignore waits for a manager's approval. */
export async function ignore(ctx, id, { reason, note }) {
  const c = await visibleCall(ctx, id);
  if (c.status !== 'pending') throw ApiError.conflict('Only calls waiting for review can be ignored');
  const s = await getSettings(ctx);
  if (s.reasons?.length && !s.reasons.includes(reason)) throw ApiError.badRequest('Choose a reason from the list');
  c.ignoreReason = reason; c.ignoreNote = note;
  if (can(ctx, 'calls.manage')) {
    c.status = 'ignored'; c.decidedBy = ctx.userId; c.decidedAt = new Date();
  } else {
    c.status = 'ignore_requested'; c.requestedBy = ctx.userId; c.requestedAt = new Date();
    await notifyMany(ctx.tenantId, await approversOf(ctx), {
      type: 'calls.ignore_request', title: 'Approve ignoring a call', body: `${ctx.userName}: ${c.rawNumber || c.phone} — ${reason}`, link: '/calls?status=ignore_requested',
      needs: 'calls.manage', ownerId: c.userId,
    });
  }
  await c.save();
  await audit(ctx, c.status === 'ignored' ? 'calls.ignore' : 'calls.ignore_request', { entity: 'CallLog', entityId: c._id, summary: `${c.status === 'ignored' ? 'Ignored' : 'Asked to ignore'} call from ${c.rawNumber || c.phone}: ${reason}` });
  changed(ctx.tenantId);
  return c.populate(POP);
}

export async function decide(ctx, id, { approve, note }) {
  const c = await visibleCall(ctx, id);
  if (c.status !== 'ignore_requested') throw ApiError.conflict('This call is not waiting for approval');
  c.decidedBy = ctx.userId; c.decidedAt = new Date(); c.decisionNote = note;
  c.status = approve ? 'ignored' : 'pending';
  await c.save();
  await audit(ctx, approve ? 'calls.ignore_approve' : 'calls.ignore_reject', { entity: 'CallLog', entityId: c._id, summary: `${approve ? 'Approved' : 'Rejected'} ignoring call from ${c.rawNumber || c.phone}` });
  if (c.requestedBy && String(c.requestedBy) !== String(ctx.userId)) {
    await notify(ctx.tenantId, c.requestedBy, approve
      ? { type: 'calls.ignore_approved', title: 'Ignore approved', body: `${c.rawNumber || c.phone} is ignored`, link: '/calls?status=ignored' }
      : { type: 'calls.ignore_rejected', title: 'Please review this call again', body: `${c.rawNumber || c.phone}${note ? ` — ${note}` : ''}`, link: '/calls' });
  }
  changed(ctx.tenantId);
  return c.populate(POP);
}

/** Undo an ignore (or a pending ignore request) and put the call back for review. */
export async function undo(ctx, id) {
  const c = await visibleCall(ctx, id);
  if (c.status === 'ignore_requested') {
    if (String(c.requestedBy) !== String(ctx.userId) && !can(ctx, 'calls.manage')) throw ApiError.forbidden('Only the person who asked, or a manager, can withdraw this request');
  } else if (c.status === 'ignored') {
    if (!can(ctx, 'calls.manage')) throw ApiError.forbidden('Ask a manager to undo an approved ignore');
  } else {
    throw ApiError.conflict('Only ignored calls can be undone');
  }
  const was = c.status;
  c.status = 'pending';
  for (const k of ['ignoreReason', 'ignoreNote', 'requestedBy', 'requestedAt', 'decidedBy', 'decidedAt', 'decisionNote']) c[k] = undefined;
  await c.save();
  await audit(ctx, 'calls.undo', { entity: 'CallLog', entityId: c._id, summary: `Undid ${was === 'ignored' ? 'ignore' : 'ignore request'} for call from ${c.rawNumber || c.phone}` });
  changed(ctx.tenantId);
  return c.populate(POP);
}

// ---------- Report ----------

const cnt = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });

/** Per person for a date range: incoming, outgoing, missed, talk time, and what happened to the call leads. */
export async function report(ctx, { from, to, userId }) {
  const who = await listWho(ctx, userId);
  const r = resolveRange({ range: 'custom', from, to });
  const match = { tenantId: ctx.tenantId, deletedAt: null, startedAt: { $gte: r.from, $lt: r.to }, ...who };
  const [byUser, byDay] = await Promise.all([
    CallLog.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$userId', calls: { $sum: 1 }, incoming: cnt({ $eq: ['$direction', 'incoming'] }), outgoing: cnt({ $eq: ['$direction', 'outgoing'] }), missed: cnt({ $in: ['$direction', MISSED] }),
          talkSec: { $sum: '$durationSec' }, accepted: cnt({ $eq: ['$status', 'accepted'] }), existing: cnt({ $eq: ['$status', 'existing'] }), ignored: cnt({ $eq: ['$status', 'ignored'] }),
          ignoreRequested: cnt({ $eq: ['$status', 'ignore_requested'] }), pending: cnt({ $eq: ['$status', 'pending'] }),
        },
      },
    ]),
    CallLog.aggregate([
      { $match: match },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$startedAt', timezone: 'Asia/Kolkata' } }, calls: { $sum: 1 }, accepted: cnt({ $eq: ['$status', 'accepted'] }) } },
      { $sort: { _id: 1 } },
    ]),
  ]);
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: byUser.map((u) => u._id) } }).select('name');
  const names = new Map(users.map((u) => [String(u._id), u.name]));
  const KEYS = ['calls', 'incoming', 'outgoing', 'missed', 'talkSec', 'accepted', 'existing', 'ignored', 'ignoreRequested', 'pending'];
  const rows = byUser.map((u) => ({ user: { id: String(u._id), name: names.get(String(u._id)) || 'Former member' }, ...Object.fromEntries(KEYS.map((k) => [k, u[k]])) }))
    .sort((a, b) => b.calls - a.calls || a.user.name.localeCompare(b.user.name));
  const totals = Object.fromEntries(KEYS.map((k) => [k, rows.reduce((a, x) => a + x[k], 0)]));
  return { from: r.fromYmd, to: r.toYmd, rows, totals, days: byDay.map((d) => ({ date: d._id, calls: d.calls, accepted: d.accepted })) };
}

const CSV_COLS = [
  { label: 'Person', get: (r) => r.user.name },
  { label: 'Calls', get: (r) => r.calls },
  { label: 'Incoming', get: (r) => r.incoming },
  { label: 'Outgoing', get: (r) => r.outgoing },
  { label: 'Missed', get: (r) => r.missed },
  { label: 'Talk time (min)', get: (r) => Math.round(r.talkSec / 60) },
  { label: 'Added to leads', get: (r) => r.accepted },
  { label: 'Already leads', get: (r) => r.existing },
  { label: 'Ignored', get: (r) => r.ignored },
  { label: 'Ignore waiting approval', get: (r) => r.ignoreRequested },
  { label: 'Waiting review', get: (r) => r.pending },
];

export async function exportReport(ctx, q) {
  const r = await report(ctx, q);
  await audit(ctx, 'calls.export', { entity: 'CallLog', summary: `Exported call report ${r.from} to ${r.to}` });
  return toCsv(r.rows, CSV_COLS);
}
