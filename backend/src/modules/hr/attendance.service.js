import crypto from 'node:crypto';
import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { toCsv, assertTenantUser } from '../../services/helpers.js';
import { permissionFilter } from '../../services/access.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { Branch } from '../branches/index.js';
import { Attendance, LeaveRequest, HrProfile } from './models.js';
import {
  ATT_KEY, attSettings, todayYmd, currentMonth, monthBounds, monthOf, istHM, atIST, lateInfo, toMin,
  loadPeriod, buildDays, summarise, scopedUsers, resolveSubject, isLocked, assertOpen, addDays, monthLabel,
  rulesFor, effectiveRules, lateAfterMin, personRefs, nearestOffice, isOutside, fmtDistance, visibleIds, RULE_KEYS, fromMin,
} from './calendar.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'attendance' });
const punchPublic = (p) => (p?.at ? {
  at: p.at, time: istHM(p.at), lat: p.lat, lng: p.lng, accuracy: p.accuracy, distanceM: p.distanceM, officeName: p.officeName,
  outside: p.outside, by: p.by, selfieId: p.selfieId, place: p.place || null, requestId: p.requestId ? String(p.requestId) : null,
} : null);
const ruleView = (r) => ({ shiftStart: r.shiftStart, shiftEnd: r.shiftEnd, graceMinutes: r.graceMinutes, halfDayHours: r.halfDayHours, weeklyOff: r.weeklyOff, lateAfter: fromMin(lateAfterMin(r)) });

// ---------- Settings ----------
export const getSettings = (ctx) => attSettings(ctx);

export async function updateSettings(ctx, input) {
  const next = { ...input };
  if (next.offices) next.offices = next.offices.map((o) => ({ ...o, id: o.id || crypto.randomBytes(6).toString('hex') }));
  if (next.weeklyOff) next.weeklyOff = [...new Set(next.weeklyOff)].sort();
  if (next.leaveTypes) {
    const names = next.leaveTypes.map((t) => t.name.toLowerCase());
    if (new Set(names).size !== names.length) throw ApiError.badRequest('Leave type names must be different');
  }
  const merged = { ...(await attSettings(ctx)), ...next };
  if (toMin(merged.shiftEnd) <= toMin(merged.shiftStart)) throw ApiError.badRequest('Shift end must be after shift start (overnight shifts are not supported)');
  const saved = await setSetting(ctx, ATT_KEY, next);
  await audit(ctx, 'attendance.settings', { entity: 'Setting', summary: 'Updated attendance settings', changes: Object.keys(next) });
  changed(ctx);
  return { ...(await attSettings(ctx)), ...saved };
}

/** One person's own shift rules over the organization's (null clears them). */
export async function setPersonRules(ctx, userId, { rules }) {
  const user = await assertTenantUser(ctx, userId, 'Person');
  const settings = await attSettings(ctx);
  const clean = rules ? Object.fromEntries(RULE_KEYS.filter((k) => rules[k] !== undefined).map((k) => [k, k === 'weeklyOff' ? [...new Set(rules[k])].sort() : rules[k]])) : null;
  const merged = effectiveRules(settings, clean);
  if (toMin(merged.shiftEnd) <= toMin(merged.shiftStart)) throw ApiError.badRequest('Shift end must be after shift start (overnight shifts are not supported)');
  const update = clean && Object.keys(clean).length
    ? { $set: { attendanceRules: clean, updatedBy: ctx.userId } }
    : { $unset: { attendanceRules: 1 }, $set: { updatedBy: ctx.userId } };
  await HrProfile.findOneAndUpdate({ tenantId: ctx.tenantId, userId: user._id }, update, { upsert: true, setDefaultsOnInsert: true });
  await audit(ctx, 'attendance.rules', { entity: 'HrProfile', summary: clean ? `Set ${user.name}'s own shift: ${merged.shiftStart}–${merged.shiftEnd}, ${merged.graceMinutes} min grace` : `${user.name} follows the organization's shift again`, changes: clean || {} });
  if (String(user._id) !== String(ctx.userId)) {
    await notify(ctx.tenantId, user._id, { type: 'attendance.rules', title: 'Your shift timings were updated', body: `${merged.shiftStart}–${merged.shiftEnd} · late after ${fromMin(lateAfterMin(merged))} · by ${ctx.userName}`, link: '/attendance' });
  }
  changed(ctx);
  return { rules: ruleView(merged), personal: clean };
}

// ---------- Check in / out ----------
/**
 * Every check-in and check-out saves where the person is: without a location there is no punch.
 * With office locations set, the distance from the nearest office is saved too (and the geofence applies).
 */
async function buildPunch(ctx, settings, { lat, lng, accuracy, selfieId }, verb) {
  const offices = settings.offices || [];
  const hasLoc = Number.isFinite(lat) && Number.isFinite(lng);
  if (!hasLoc) {
    throw new ApiError(400, 'LOCATION_REQUIRED', `Turn on location to ${verb}. Your location is saved with your attendance${offices.length ? ' and checked against the office' : ''}.`);
  }
  let near = null, outside = false;
  if (offices.length) {
    near = nearestOffice(offices, { lat, lng });
    outside = isOutside(near, accuracy);
    if (outside && (settings.geofence === 'block' || settings.geofence === 'request')) {
      const request = settings.geofence === 'request';
      throw new ApiError(400, 'OUTSIDE_OFFICE',
        `You are ${fmtDistance(near.distanceM)} from ${near.office.name}. You can ${verb} within ${near.office.radius} m of the office${request ? ', or send an attendance request with the place and reason' : ''}.`,
        { distanceM: near.distanceM, radius: near.office.radius, office: near.office.name, request });
    }
  }
  if (settings.selfie === 'required' && !selfieId) throw ApiError.badRequest(`Take a selfie to ${verb}`);
  if (settings.selfie === 'off' && selfieId) throw ApiError.badRequest('Selfies are turned off for attendance');
  const [selfie] = selfieId ? await assertFiles(ctx, [selfieId], { purpose: 'attendance.selfie' }) : [];
  return {
    punch: { at: new Date(), lat, lng, accuracy, distanceM: near?.distanceM, officeName: near?.office.name, outside, selfieId: selfie?._id, by: 'self' },
    selfie, near,
  };
}

/** "14:05" → "2:05 pm". */
const ampm = (hm) => { const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };

/**
 * A check-in or check-out outside the office radius ("Allow and flag") needs no approval: it is saved
 * at once, and HR and the Super Admin (the people who decide attendance, `leave.approve`) are told
 * who punched, how far from which office and when. Punches at the office tell no one.
 */
async function tellOutside(ctx, kind, punch) {
  if (!punch.outside) return;
  const filter = await permissionFilter(ctx.tenantId, 'leave.approve');
  const people = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $ne: ctx.userId }, ...filter }).select('_id').limit(25);
  const title = `${ctx.userName} checked ${kind} outside the office`;
  const body = `${fmtDistance(punch.distanceM)} from ${punch.officeName} at ${ampm(istHM(punch.at))}`;
  for (const u of people) await notify(ctx.tenantId, u._id, { type: 'attendance.outside', title, body, link: '/attendance?tab=overview' });
}

export async function checkIn(ctx, input) {
  const settings = await attSettings(ctx);
  const rules = await rulesFor(ctx, ctx.userId, settings);
  const date = todayYmd();
  const { punch, selfie } = await buildPunch(ctx, settings, input, 'check in');
  let rec;
  try {
    rec = await Attendance.findOneAndUpdate(
      { tenantId: ctx.tenantId, userId: ctx.userId, date, 'checkIn.at': { $exists: false } },
      { $set: { checkIn: punch, ...lateInfo(rules, istHM(punch.at)) }, $setOnInsert: { tenantId: ctx.tenantId, userId: ctx.userId, date } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict('You have already checked in today');
    throw e;
  }
  if (selfie) await linkFiles(ctx, [selfie], { kind: 'Attendance', id: rec._id });
  await tellOutside(ctx, 'in', punch);
  changed(ctx);
  return today(ctx);
}

export async function checkOut(ctx, input) {
  const settings = await attSettings(ctx);
  const date = todayYmd();
  const existing = await Attendance.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, date });
  if (!existing?.checkIn?.at) throw ApiError.badRequest('Check in first');
  if (existing.checkOut?.at) throw ApiError.conflict('You have already checked out today');
  const { punch, selfie } = await buildPunch(ctx, settings, input, 'check out');
  const rec = await Attendance.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: existing._id, 'checkOut.at': { $exists: false } },
    { $set: { checkOut: punch } },
    { returnDocument: 'after' },
  );
  if (!rec) throw ApiError.conflict('You have already checked out today');
  if (selfie) await linkFiles(ctx, [selfie], { kind: 'Attendance', id: rec._id });
  await tellOutside(ctx, 'out', punch);
  changed(ctx);
  return today(ctx);
}

/** The check-in and check-out an attendance request asks for (`both` carries the two). */
export const siteInAt = (s) => (s?.type === 'out' ? null : s?.at || null);
export const siteOutAt = (s) => (s?.type === 'out' ? s.at : s?.type === 'both' ? s.outAt : null);

/**
 * Approving an attendance request turns it into the punches it asked for (marked `by: 'request'`,
 * with the place and the pin). Refused when the day already has that punch.
 */
export async function applySitePunch(ctx, req) {
  const s = req.site;
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: req.userId }).select('name');
  const rules = await rulesFor(ctx, req.userId);
  const rec = (await Attendance.findOne({ tenantId: ctx.tenantId, userId: req.userId, date: req.from })) || new Attendance({ tenantId: ctx.tenantId, userId: req.userId, date: req.from });
  const pin = { lat: s.lat, lng: s.lng, accuracy: s.accuracy, distanceM: s.distanceM, officeName: s.officeName, outside: s.outside ?? true, by: 'request', place: s.place, requestId: req._id };
  const who = user?.name || 'This person';
  const inAt = siteInAt(s), outAt = siteOutAt(s);
  const changes = {};
  if (inAt) {
    if (rec.checkIn?.at) throw ApiError.conflict(`${who} already checked in at ${istHM(rec.checkIn.at)} that day. Reject this request instead.`);
    rec.checkIn = { at: inAt, ...pin };
    Object.assign(rec, lateInfo(rules, istHM(inAt)));
    changes.in = { from: null, to: istHM(inAt) };
  }
  if (outAt) {
    if (!rec.checkIn?.at) throw ApiError.conflict(`${who} has no check-in that day yet. Approve the check-in request first.`);
    if (rec.checkOut?.at) throw ApiError.conflict(`${who} already checked out at ${istHM(rec.checkOut.at)} that day. Reject this request instead.`);
    if (outAt <= rec.checkIn.at) throw ApiError.conflict('This check-out is before the check-in of that day');
    rec.checkOut = { at: outAt, ...pin };
    changes.out = { from: null, to: istHM(outAt) };
  }
  const what = inAt && outAt ? 'check-in and check-out' : inAt ? 'check-in' : 'check-out';
  rec.corrections.push({ by: ctx.userId, byName: ctx.userName, reason: `Attendance request approved (${what} at ${s.place})`, changes });
  await rec.save();
}

/** Deleting an approved attendance request removes the punches it created (if still there). */
export async function removeSitePunch(ctx, req) {
  const rec = await Attendance.findOne({ tenantId: ctx.tenantId, userId: req.userId, date: req.from });
  if (!rec) return;
  const fromThis = (p) => String(p?.requestId || '') === String(req._id);
  const changes = {};
  if (fromThis(rec.checkIn)) {
    // No check-in, no check-out: the day's check-out goes with it.
    changes.in = { from: istHM(rec.checkIn.at), to: null };
    if (rec.checkOut?.at) changes.out = { from: istHM(rec.checkOut.at), to: null };
    rec.checkIn = undefined; rec.checkOut = undefined; rec.late = false; rec.lateMinutes = 0;
  } else if (fromThis(rec.checkOut)) {
    changes.out = { from: istHM(rec.checkOut.at), to: null };
    rec.checkOut = undefined;
  } else return;
  rec.corrections.push({ by: ctx.userId, byName: ctx.userName, reason: 'Attendance request deleted', changes });
  await rec.save();
}

/** The caller's day: punches, status (holiday / week-off / leave), today's site requests and the rules the screen needs. */
export async function today(ctx) {
  const settings = await attSettings(ctx);
  const date = todayYmd();
  const period = await loadPeriod(ctx, [ctx.userId], date, date);
  const [day] = buildDays(period, settings, ctx.userId, date, date, date);
  const rec = period.record(ctx.userId, date);
  const selfies = await loadFiles(ctx, [rec?.checkIn?.selfieId, rec?.checkOut?.selfieId].filter(Boolean));
  const [pending, siteRequests] = await Promise.all([
    LeaveRequest.countDocuments({ tenantId: ctx.tenantId, userId: ctx.userId, status: 'pending' }),
    LeaveRequest.find({ tenantId: ctx.tenantId, userId: ctx.userId, kind: 'attendance', from: date, status: { $in: ['pending', 'approved', 'rejected'] } }).sort({ createdAt: 1 }),
  ]);
  return {
    date, now: new Date(), day,
    checkIn: punchPublic(rec?.checkIn), checkOut: punchPublic(rec?.checkOut), selfies,
    settings, rules: ruleView(effectiveRules(settings, period.rules(ctx.userId))), pendingRequests: pending,
    siteRequests: siteRequests.map((r) => ({
      id: String(r._id), type: r.site.type, time: istHM(r.site.at), outTime: r.site.outAt ? istHM(r.site.outAt) : null,
      where: r.site.where || null, place: r.site.place, status: r.status, decidedByName: r.decidedByName || null,
    })),
  };
}

// ---------- Register ----------
export async function register(ctx, { month = currentMonth(), userId } = {}) {
  const user = await resolveSubject(ctx, userId);
  const { from, to } = monthBounds(month);
  const settings = await attSettings(ctx);
  const today = todayYmd();
  const period = await loadPeriod(ctx, [user._id], from, to);
  const days = buildDays(period, settings, user._id, from, to, today);
  // Attach punch details and selfies for the day sheet.
  const selfieIds = [];
  for (const d of days) {
    const rec = period.record(user._id, d.date);
    if (!rec) continue;
    d.checkIn = punchPublic(rec.checkIn);
    d.checkOut = punchPublic(rec.checkOut);
    d.corrections = rec.corrections.map((c) => ({ byName: c.byName, at: c.at, reason: c.reason }));
    for (const id of [rec.checkIn?.selfieId, rec.checkOut?.selfieId]) if (id) selfieIds.push(id);
  }
  const files = new Map((await loadFiles(ctx, selfieIds)).map((f) => [f.id, f]));
  for (const d of days) {
    if (d.checkIn?.selfieId) d.checkIn.selfie = files.get(String(d.checkIn.selfieId)) || null;
    if (d.checkOut?.selfieId) d.checkOut.selfie = files.get(String(d.checkOut.selfieId)) || null;
  }
  const requests = await LeaveRequest.find({ tenantId: ctx.tenantId, userId: user._id, from: { $lte: to }, to: { $gte: from } }).sort({ from: 1 });
  const personal = period.rules(user._id);
  const [ref] = await personRefs(ctx, [user]);
  return {
    month, today, user: ref,
    days, summary: summarise(days, today), requests,
    rules: ruleView(effectiveRules(settings, personal)),
    orgRules: ruleView(settings),
    personal: personal ? Object.fromEntries(RULE_KEYS.filter((k) => personal[k] !== undefined && personal[k] !== null).map((k) => [k, personal[k]])) : null,
    locked: await isLocked(ctx, month),
  };
}

/** Admin correction of one person's day, with a mandatory reason (audited, person notified). */
export async function correct(ctx, { userId, date, checkIn, checkOut, status, reason }) {
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId) }).select('name');
  if (!user) throw ApiError.badRequest('Person not found in your organization');
  if (date > todayYmd()) throw ApiError.badRequest('You cannot correct a future day');
  await assertOpen(ctx, [monthOf(date)]);
  const rules = await rulesFor(ctx, user._id);
  const rec = (await Attendance.findOne({ tenantId: ctx.tenantId, userId: user._id, date })) || new Attendance({ tenantId: ctx.tenantId, userId: user._id, date });
  const before = { in: rec.checkIn?.at ? istHM(rec.checkIn.at) : null, out: rec.checkOut?.at ? istHM(rec.checkOut.at) : null, status: rec.override?.status || 'auto' };

  if (checkIn !== undefined) {
    if (checkIn) {
      rec.checkIn = { ...(rec.checkIn?.toObject?.() || {}), at: atIST(date, checkIn), by: 'admin' };
      Object.assign(rec, lateInfo(rules, checkIn));
    } else {
      rec.checkIn = undefined; rec.checkOut = undefined; rec.late = false; rec.lateMinutes = 0;
    }
  }
  if (checkOut !== undefined) {
    if (checkOut) {
      if (!rec.checkIn?.at) throw ApiError.badRequest('Set a check-in time first');
      const at = atIST(date, checkOut);
      if (at <= rec.checkIn.at) throw ApiError.badRequest('Check-out must be after check-in');
      rec.checkOut = { ...(rec.checkOut?.toObject?.() || {}), at, by: 'admin' };
    } else rec.checkOut = undefined;
  } else if (checkIn && rec.checkOut?.at && rec.checkOut.at <= rec.checkIn.at) {
    throw ApiError.badRequest('Check-in must be before the existing check-out');
  }
  if (status !== undefined) {
    rec.override = status === 'auto' ? undefined : { status, reason, by: ctx.userId, byName: ctx.userName, at: new Date() };
  }
  const after = { in: rec.checkIn?.at ? istHM(rec.checkIn.at) : null, out: rec.checkOut?.at ? istHM(rec.checkOut.at) : null, status: rec.override?.status || 'auto' };
  const changes = Object.fromEntries(Object.keys(after).filter((k) => before[k] !== after[k]).map((k) => [k, { from: before[k], to: after[k] }]));
  if (!Object.keys(changes).length) throw ApiError.badRequest('Nothing changed');
  rec.corrections.push({ by: ctx.userId, byName: ctx.userName, reason, changes });
  await rec.save();
  await audit(ctx, 'attendance.correct', { entity: 'Attendance', entityId: rec._id, summary: `Corrected ${user.name}'s attendance for ${date}: ${reason}`, changes });
  if (String(user._id) !== String(ctx.userId)) {
    await notify(ctx.tenantId, user._id, { type: 'attendance.corrected', title: `Attendance for ${date} was updated`, body: `${ctx.userName}: ${reason}`, link: `/attendance?month=${monthOf(date)}` });
  }
  changed(ctx);
  const period = await loadPeriod(ctx, [user._id], date, date);
  return buildDays(period, await attSettings(ctx), user._id, date, date)[0];
}

// ---------- Team views ----------
async function monthRows(ctx, users, month) {
  const { from, to } = monthBounds(month);
  const settings = await attSettings(ctx);
  const today = todayYmd();
  const period = users.length ? await loadPeriod(ctx, users.map((u) => u._id), from, to) : null;
  const refs = await personRefs(ctx, users);
  const rows = users.map((u, i) => {
    const days = buildDays(period, settings, u._id, from, to, today);
    return { user: refs[i], summary: summarise(days, today), days };
  });
  return { rows, settings, today, from, to };
}

const top = (rows, key, dir = -1, filter = (r) => r.summary[key] > 0) =>
  rows.filter(filter).sort((a, b) => dir * ((a.summary[key] ?? -1) - (b.summary[key] ?? -1)) || a.user.name.localeCompare(b.user.name)).slice(0, 5)
    .map((r) => ({ user: r.user, value: r.summary[key], late: r.summary.late, avgIn: r.summary.avgIn }));

/** Order of the team ranking table and its CSV. */
const SORTS = {
  best: (a, b) => (b.summary.pct ?? -1) - (a.summary.pct ?? -1) || a.summary.late - b.summary.late,
  late: (a, b) => b.summary.late - a.summary.late || b.summary.lateMinutes - a.summary.lateMinutes,
  absent: (a, b) => b.summary.absent - a.summary.absent,
  hours: (a, b) => b.summary.hours - a.summary.hours,
};
export const sortRows = (rows, sort = 'best') => [...rows].sort((a, b) => (SORTS[sort] || SORTS.best)(a, b) || a.user.name.localeCompare(b.user.name));

export function rankings(rows) {
  return {
    mostAbsent: top(rows, 'absent'),
    mostLate: top(rows, 'late'),
    mostHours: top(rows, 'hours'),
    bestAttendance: sortRows(rows.filter((r) => r.summary.pct !== null), 'best').slice(0, 5)
      .map((r) => ({ user: r.user, value: r.summary.pct, late: r.summary.late, avgIn: r.summary.avgIn })),
  };
}

/** Month summary per person the caller may see (team leaders: their team), with rankings. */
export async function team(ctx, { month = currentMonth() } = {}) {
  const users = await scopedUsers(ctx);
  const { rows, today } = await monthRows(ctx, users, month);
  const todayCode = month === monthOf(today) ? (r) => r.days.find((d) => d.date === today) : () => null;
  return {
    month, today,
    rows: rows.map((r) => ({ user: r.user, summary: r.summary, today: todayCode(r) })),
    rankings: rankings(rows),
  };
}

export async function teamCsv(ctx, { month = currentMonth(), sort = 'best' } = {}) {
  const t = await team(ctx, { month });
  const branches = await Branch.find({ tenantId: ctx.tenantId }).select('name').setOptions({ withDeleted: true });
  const branchName = new Map(branches.map((b) => [String(b._id), b.name]));
  return toCsv(sortRows(t.rows, sort), [
    { label: 'Name', get: (r) => r.user.name },
    { label: 'Role', get: (r) => r.user.role || r.user.title || '' },
    { label: 'Branch', get: (r) => branchName.get(r.user.branchId) || '' },
    { label: 'Working days', get: (r) => r.summary.workingDays },
    { label: 'Working days so far', get: (r) => r.summary.elapsedWorking },
    { label: 'Present', get: (r) => r.summary.present },
    { label: 'Half days', get: (r) => r.summary.halfDays },
    { label: 'Absent', get: (r) => r.summary.absent },
    { label: 'Leave (paid)', get: (r) => r.summary.paidLeave },
    { label: 'Leave (unpaid)', get: (r) => r.summary.unpaidLeave },
    { label: 'Holidays', get: (r) => r.summary.holidays },
    { label: 'Week-offs', get: (r) => r.summary.weekOffs },
    { label: 'Company leave', get: (r) => r.summary.companyLeave },
    { label: 'Late marks', get: (r) => r.summary.late },
    { label: 'Morning permissions', get: (r) => r.summary.morningPerms },
    { label: 'Evening permissions', get: (r) => r.summary.eveningPerms },
    { label: 'Permissions', get: (r) => r.summary.permissions },
    { label: 'Hours worked', get: (r) => r.summary.hours },
    { label: 'Average in', get: (r) => r.summary.avgIn || '' },
    { label: 'Average hours a day', get: (r) => r.summary.avgHours },
    { label: 'Attendance %', get: (r) => r.summary.pct ?? '' },
  ]);
}

/**
 * Today (or a date) board for the caller's team. Everyone is in one group: in (on time), late,
 * leave, notIn, absent, off. `site` (an approved or waiting attendance request) and permissions
 * are shown on top of the group.
 */
export async function board(ctx, { date } = {}) {
  const today = todayYmd();
  const day = date || today;
  if (day > today) throw ApiError.badRequest('Pick today or an earlier date');
  const users = await scopedUsers(ctx);
  const settings = await attSettings(ctx);
  const period = users.length ? await loadPeriod(ctx, users.map((u) => u._id), day, day) : null;
  const refs = await personRefs(ctx, users);
  const nowMin = toMin(istHM(new Date()));
  const people = users.map((u, i) => {
    const rules = effectiveRules(settings, period.rules(u._id));
    const d = buildDays(period, settings, u._id, day, day, today)[0];
    const afterShift = day < today || nowMin > toMin(rules.shiftEnd);
    let group;
    if (d.in) group = d.late ? 'late' : 'in';
    else if (d.code === 'leave' || d.code === 'leave_half') group = 'leave';
    else if (d.off || d.code === 'na') group = 'off';
    else if (d.code === 'today') group = afterShift ? 'absent' : 'notIn';
    else group = 'absent';
    const siteReq = period.leaves(u._id).find((l) => l.kind === 'attendance' && l.from === day && siteInAt(l.site));
    const site = siteReq
      ? { place: siteReq.site.place || null, time: istHM(siteReq.site.at), status: siteReq.status, distanceM: siteReq.site.distanceM ?? null, requestId: String(siteReq._id) }
      : d.site?.in ? { place: d.site.place, time: d.in, status: 'approved', distanceM: d.distanceM, requestId: null } : null;
    return { user: refs[i], group, day: d, site, lateAfter: fromMin(lateAfterMin(rules)) };
  });
  const count = (g) => people.filter((p) => p.group === g).length;
  const ids = visibleIds(ctx);
  const waiting = await LeaveRequest.countDocuments({
    tenantId: ctx.tenantId, ...(ids ? { userId: { $in: ids } } : {}),
    $or: [{ status: 'pending' }, { status: 'approved', 'cancelRequest.at': { $exists: true } }],
  });
  return {
    date: day, today,
    counts: {
      total: people.length, in: count('in'), late: count('late'), notIn: count('notIn'), leave: count('leave'), absent: count('absent'), off: count('off'),
      permission: people.filter((p) => p.day.permissions.length).length, site: people.filter((p) => p.site).length, waiting,
    },
    people,
  };
}

/** Whole-organization month overview for management. */
export async function overview(ctx, { month = currentMonth() } = {}) {
  const users = await scopedUsers(ctx, { all: true });
  const { rows, today, from, to } = await monthRows(ctx, users, month);
  const totals = rows.reduce((t, r) => {
    for (const k of ['present', 'absent', 'leave', 'late', 'hours', 'permissions', 'morningPerms', 'eveningPerms', 'elapsedWorking', 'halfDays', 'missingOut', 'outside', 'siteDays']) t[k] += r.summary[k] || 0;
    return t;
  }, { present: 0, absent: 0, leave: 0, late: 0, hours: 0, permissions: 0, morningPerms: 0, eveningPerms: 0, elapsedWorking: 0, halfDays: 0, missingOut: 0, outside: 0, siteDays: 0 });
  for (const k of ['present', 'absent', 'leave']) totals[k] = Math.round(totals[k] * 10) / 10;
  totals.hours = Math.round(totals.hours * 10) / 10;
  totals.pct = totals.elapsedWorking ? Math.round((100 * totals.present) / totals.elapsedWorking) : null;
  totals.hoursPerPresentDay = totals.present ? Math.round((totals.hours / totals.present) * 10) / 10 : 0;
  const daily = [];
  for (let i = 0; i < (rows[0]?.days.length || 0); i++) {
    const date = rows[0].days[i].date;
    const ds = rows.map((r) => r.days[i]);
    const staff = ds.filter((d) => !d.off && d.code !== 'na').length;
    daily.push({
      date,
      staff,
      present: ds.filter((d) => d.present > 0).length,
      late: ds.filter((d) => d.late).length,
      leave: ds.filter((d) => d.leave > 0).length,
      absent: ds.filter((d) => d.absent >= 1).length,
      off: staff === 0 && ds.some((d) => d.off),
      holiday: ds.find((d) => d.off === 'holiday')?.holiday || null,
      future: date > today,
    });
  }
  const horizon = addDays(today, 14);
  const [upcoming, pending] = await Promise.all([
    LeaveRequest.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) }, kind: 'leave', status: 'approved', from: { $lte: horizon }, to: { $gte: today } }).sort({ from: 1 }).limit(30).populate({ path: 'userId', select: 'name' }),
    LeaveRequest.countDocuments({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) }, $or: [{ status: 'pending' }, { status: 'approved', 'cancelRequest.at': { $exists: true } }] }),
  ]);
  return {
    month, label: monthLabel(month), today, from, to, staff: rows.length, totals, daily,
    rows: sortRows(rows, 'best').map((r) => ({ user: r.user, summary: r.summary })),
    rankings: rankings(rows),
    upcoming, pending,
  };
}
