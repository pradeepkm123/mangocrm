import { User, Role, Tenant } from '../../models/index.js';
import { entitlement, platformConfig } from '../../services/plan.service.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, scopeFilter } from '../../middleware/auth.js';
import { resolveRange, toCsv } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import * as leads from '../../services/lead.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { randomToken, sha256 } from '../../utils/crypto.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { findByPhone, normalizePhone, displayPhone } from './phone.js';
import { CallDevice, CallLog, CALL_STATUSES } from './model.js';

const SETTINGS_KEY = 'calls.settings';
export const DEFAULT_REASONS = ['Personal call', 'Wrong number', 'Spam / promotional call', 'Vendor or supplier', 'Existing customer – no new enquiry', 'Job enquiry'];
export const DEFAULT_SETTINGS = { minCallMinutes: 1, reasons: DEFAULT_REASONS };
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'calls' });
const POP = [{ path: 'userId', select: 'name' }, { path: 'leadId', select: 'leadNo firstName lastName stage' }, { path: 'requestedBy', select: 'name' }, { path: 'decidedBy', select: 'name' }];
const MAX_DEVICES = 5;

export const getSettings = (ctx) => getSetting(ctx, SETTINGS_KEY, DEFAULT_SETTINGS);

export async function updateSettings(ctx, data) {
  if (data.reasons) data.reasons = [...new Set(data.reasons.map((r) => r.trim()).filter(Boolean))];
  const s = await setSetting(ctx, SETTINGS_KEY, data);
  await audit(ctx, 'calls.settings', { entity: 'Setting', summary: `Updated call lead settings (minimum ${s.minCallMinutes} min, ${s.reasons?.length ?? 0} ignore reasons)` });
  changed(ctx.tenantId);
  return { ...DEFAULT_SETTINGS, ...s };
}

// ---------- Visibility ----------

/** Filter for whose calls the caller sees: their own, or their scope with calls.view_team. */
async function whoFilter(ctx, userId) {
  if (userId && String(userId) !== String(ctx.userId)) {
    const u = await User.exists({ tenantId: ctx.tenantId, _id: assertId(userId) });
    if (!u) throw ApiError.notFound('Person not found');
    if (!can(ctx, 'calls.view_team')) throw ApiError.forbidden('You can only see your own calls');
    const ids = ctx.scope === 'all' ? null : ctx.scope === 'team' ? [ctx.userId, ...ctx.teamIds] : [ctx.userId];
    if (ids && !ids.some((x) => String(x) === String(userId))) throw ApiError.forbidden('You can only see calls of your own team');
    return { userId: assertId(userId) };
  }
  if (userId) return { userId: ctx.userId };
  return can(ctx, 'calls.view_team') ? scopeFilter(ctx, ['userId']) : { userId: ctx.userId };
}

async function visibleCall(ctx, id) {
  const c = await CallLog.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...(await whoFilter(ctx)) });
  if (!c) throw ApiError.notFound('Call not found');
  return c;
}

// ---------- Classification (shared by device ingestion and manual logging) ----------

/**
 * Decide what a call is. Incoming calls at least `minSeconds` long from numbers that are not a
 * lead, customer or staff member become call leads (pending review). Incoming calls from an
 * existing lead are marked "already a lead". Everything else is just logged.
 */
export async function classify(ctx, { phone, direction, durationSec }, minSeconds, cache = new Map()) {
  if (!cache.has(phone)) cache.set(phone, await findByPhone(ctx, phone, { staff: true, limit: 1 }));
  const found = cache.get(phone);
  const m = found.find((x) => x.kind === 'lead') || found.find((x) => x.kind === 'customer') || found.find((x) => x.kind === 'staff') || null;
  const match = m ? { kind: m.kind, id: m.doc._id, label: m.label } : { kind: null };
  let status = null, leadId;
  if (direction === 'incoming' && durationSec >= minSeconds) {
    if (!m) status = 'pending';
    else if (m.kind === 'lead') { status = 'existing'; leadId = m.doc._id; }
  }
  return { match, status, leadId };
}

const minSecondsOf = (s) => Math.round((Number(s.minCallMinutes) || 0) * 60);

// ---------- Devices ----------

const deviceJson = (d) => ({
  id: String(d._id), name: d.name, tokenTail: d.tokenTail, user: d.userId?.name ? { id: String(d.userId._id), name: d.userId.name } : { id: String(d.userId) },
  lastSeenAt: d.lastSeenAt || null, lastBatch: d.lastBatch?.at ? d.lastBatch : null, totalCalls: d.totalCalls, createdAt: d.createdAt,
});

export async function listDevices(ctx) {
  const f = { tenantId: ctx.tenantId, revokedAt: null, ...(can(ctx, 'calls.view_team') || can(ctx, 'calls.manage') ? scopeFilter(ctx, ['userId']) : { userId: ctx.userId }) };
  const items = await CallDevice.find(f).sort({ createdAt: -1 }).populate({ path: 'userId', select: 'name' });
  return items.map(deviceJson);
}

/** Register a phone; the token is returned once and never again. */
export async function registerDevice(ctx, { name, userId }) {
  let owner = ctx.userId;
  if (userId && String(userId) !== String(ctx.userId)) {
    if (!can(ctx, 'calls.manage')) throw ApiError.forbidden('You can only register your own phone');
    const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), status: 'active' }).select('roleId name');
    if (!u) throw ApiError.badRequest('This person is not an active member of your organization');
    const role = await Role.findOne({ tenantId: ctx.tenantId, _id: u.roleId }).select('permissions');
    if (!role?.permissions.includes('calls.view')) throw ApiError.badRequest(`${u.name} does not have access to call leads`);
    owner = u._id;
  }
  if ((await CallDevice.countDocuments({ tenantId: ctx.tenantId, userId: owner, revokedAt: null })) >= MAX_DEVICES) throw ApiError.conflict(`At most ${MAX_DEVICES} phones per person. Remove an old one first.`);
  const token = `cdv_${randomToken(32)}`;
  const d = await CallDevice.create({ tenantId: ctx.tenantId, userId: owner, name, tokenHash: sha256(token), tokenTail: token.slice(-4), createdBy: ctx.userId });
  await audit(ctx, 'calls.device_register', { entity: 'CallDevice', entityId: d._id, summary: `Registered phone "${name}" for call capture` });
  changed(ctx.tenantId);
  await d.populate({ path: 'userId', select: 'name' });
  return { device: deviceJson(d), token };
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
    const role = await Role.findOne({ _id: user.roleId, tenantId: device.tenantId }).setOptions(X).select('permissions');
    if (!role?.permissions.includes('calls.view')) throw ApiError.forbidden('This staff member no longer has access to call leads');
    req.device = device;
    req.ctx = { tenantId: device.tenantId, userId: user._id, userName: user.name, ip: req.ip, device: true };
    tenantStore.run({ tenantId: device.tenantId }, () => next());
  } catch (e) { next(e); }
}

/** What the companion app needs to know: who it reports for and the minimum call length. */
export async function deviceStatus(ctx, device) {
  const s = await getSettings(ctx);
  return { device: { id: String(device._id), name: device.name, lastSeenAt: device.lastSeenAt || null }, user: { id: String(ctx.userId), name: ctx.userName }, minCallSeconds: minSecondsOf(s) };
}

/** Store a batch of call log entries from a phone. Idempotent by device + number + start time. */
export async function ingest(ctx, device, calls) {
  const s = await getSettings(ctx);
  const minSeconds = minSecondsOf(s);
  const latest = Date.now() + 5 * 60_000;
  const cache = new Map();
  const ops = [];
  let invalid = 0;
  for (const c of calls) {
    const phone = normalizePhone(c.number);
    const startedAt = new Date(c.startedAt);
    if (phone.length < 3 || phone.length > 15 || startedAt.getTime() > latest) { invalid++; continue; }
    const durationSec = c.direction === 'missed' ? 0 : c.durationSec;
    const k = await classify(ctx, { phone, direction: c.direction, durationSec }, minSeconds, cache);
    ops.push({
      updateOne: {
        filter: { tenantId: ctx.tenantId, deviceId: device._id, phone, startedAt },
        update: { $setOnInsert: { userId: ctx.userId, source: 'device', rawNumber: c.number, contactName: c.name, direction: c.direction, durationSec, match: k.match, status: k.status, leadId: k.leadId, deletedAt: null } },
        upsert: true,
      },
    });
  }
  let created = 0, callLeads = 0;
  if (ops.length) {
    const r = await CallLog.bulkWrite(ops, { ordered: true });
    created = r.upsertedCount;
    callLeads = Object.keys(r.upsertedIds || {}).filter((i) => ops[i].updateOne.update.$setOnInsert.status === 'pending').length;
  }
  const now = new Date();
  await CallDevice.updateOne({ tenantId: ctx.tenantId, _id: device._id }, { $set: { lastSeenAt: now, lastBatch: { received: calls.length, created, at: now } }, $inc: { totalCalls: created } });
  if (callLeads) await notify(ctx.tenantId, ctx.userId, { type: 'calls.new', title: `${callLeads} new call lead${callLeads === 1 ? '' : 's'} to review`, link: '/calls' });
  if (created) changed(ctx.tenantId);
  return { received: calls.length, created, duplicates: ops.length - created, invalid, callLeads };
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

export async function list(ctx, q) {
  const who = await whoFilter(ctx, q.userId);
  const filter = listFilter(ctx, who, q);
  const paging = parsePaging(q, { defaultLimit: 30 });
  const [items, total] = await Promise.all([
    CallLog.find(filter).sort({ startedAt: -1 }).skip(paging.skip).limit(paging.limit).populate(POP),
    CallLog.countDocuments(filter),
  ]);
  return { data: items, meta: pageMeta(total, paging) };
}

export async function counts(ctx, { userId }) {
  const who = await whoFilter(ctx, userId);
  const rows = await CallLog.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, ...who } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const out = Object.fromEntries(CALL_STATUSES.map((s) => [s, 0]));
  let all = 0;
  for (const r of rows) { if (r._id) out[r._id] = r.n; all += r.n; }
  return { ...out, all };
}

export async function logManual(ctx, input) {
  const phone = normalizePhone(input.phone);
  if (phone.length < 3) throw ApiError.badRequest('Enter a valid phone number');
  const s = await getSettings(ctx);
  const durationSec = input.direction === 'missed' ? 0 : input.durationSec;
  const k = await classify(ctx, { phone, direction: input.direction, durationSec }, minSecondsOf(s));
  const c = await CallLog.create({
    tenantId: ctx.tenantId, userId: ctx.userId, source: 'manual', phone, rawNumber: input.phone, contactName: input.contactName,
    direction: input.direction, startedAt: input.startedAt, durationSec, note: input.note, ...k,
  });
  await audit(ctx, 'calls.log', { entity: 'CallLog', entityId: c._id, summary: `Logged a ${c.direction} call with ${input.phone}` });
  changed(ctx.tenantId);
  return c.populate(POP);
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
  if (c.status !== null && c.status !== 'pending') throw ApiError.conflict(c.status === 'accepted' || c.status === 'existing' ? 'This call is already linked to a lead' : 'Undo the ignore before adding this call to leads');
  const markExisting = async (lead) => {
    c.status = 'existing'; c.leadId = lead._id; c.reviewedBy = ctx.userId; c.reviewedAt = new Date();
    await c.save();
    changed(ctx.tenantId);
    return { status: 'existing', lead: { id: String(lead._id), leadNo: lead.leadNo, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), stage: lead.stage }, call: await c.populate(POP) };
  };
  const dup = (await findByPhone(ctx, c.phone, { customers: false, limit: 1 }))[0];
  if (dup) return markExisting(dup.doc);
  const when = c.startedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  let lead;
  try {
    lead = await leads.create(ctx, {
      firstName: input.firstName, lastName: input.lastName, company: input.company, interest: input.interest, location: input.location,
      phone: displayPhone(c.rawNumber || c.phone), source: input.source || 'Phone call',
      note: [`From a ${c.direction} call on ${when} (${Math.round(c.durationSec / 60)} min).`, input.note].filter(Boolean).join(' '),
    });
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.details?.duplicates?.length) return markExisting(e.details.duplicates[0]);
    throw e;
  }
  c.status = 'accepted'; c.leadId = lead._id; c.reviewedBy = ctx.userId; c.reviewedAt = new Date();
  c.match = { kind: 'lead', id: lead._id, label: `#${lead.leadNo} ${[lead.firstName, lead.lastName].filter(Boolean).join(' ')}` };
  await c.save();
  changed(ctx.tenantId);
  return { status: 'accepted', lead: { id: String(lead._id), leadNo: lead.leadNo, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), stage: lead.stage }, call: await c.populate(POP) };
}

async function managers(ctx) {
  const roles = await Role.find({ tenantId: ctx.tenantId, permissions: 'calls.manage' }).select('_id');
  return User.find({ tenantId: ctx.tenantId, status: 'active', roleId: { $in: roles.map((r) => r._id) } }).select('_id');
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
    for (const m of await managers(ctx)) {
      if (String(m._id) !== String(ctx.userId)) await notify(ctx.tenantId, m._id, { type: 'calls.ignore_request', title: 'Approve ignoring a call', body: `${ctx.userName}: ${c.rawNumber || c.phone} — ${reason}`, link: '/calls?status=ignore_requested' });
    }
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
  const who = await whoFilter(ctx, userId);
  const r = resolveRange({ range: 'custom', from, to });
  const match = { tenantId: ctx.tenantId, deletedAt: null, startedAt: { $gte: r.from, $lt: r.to }, ...who };
  const [byUser, byDay] = await Promise.all([
    CallLog.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$userId', calls: { $sum: 1 }, incoming: cnt({ $eq: ['$direction', 'incoming'] }), outgoing: cnt({ $eq: ['$direction', 'outgoing'] }), missed: cnt({ $eq: ['$direction', 'missed'] }),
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
