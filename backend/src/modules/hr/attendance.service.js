import crypto from 'node:crypto';
import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { toCsv } from '../../services/helpers.js';
import { emitToTenant } from '../../realtime/socket.js';
import { Attendance, LeaveRequest } from './models.js';
import {
  ATT_KEY, attSettings, todayYmd, currentMonth, monthBounds, monthOf, istHM, atIST, lateInfo, distanceM, toMin,
  loadPeriod, buildDays, summarise, scopedUsers, resolveSubject, isLocked, assertOpen, addDays, monthLabel,
} from './calendar.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'attendance' });
const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const punchPublic = (p) => (p?.at ? { at: p.at, time: istHM(p.at), lat: p.lat, lng: p.lng, accuracy: p.accuracy, distanceM: p.distanceM, officeName: p.officeName, outside: p.outside, by: p.by, selfieId: p.selfieId } : null);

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

// ---------- Check in / out ----------
function nearest(offices, point) {
  let best = null;
  for (const o of offices) {
    const m = distanceM(o, point);
    if (!best || m < best.distanceM) best = { office: o, distanceM: Math.round(m) };
  }
  return best;
}

async function buildPunch(ctx, settings, { lat, lng, accuracy, selfieId }, verb) {
  const offices = settings.offices || [];
  const hasLoc = Number.isFinite(lat) && Number.isFinite(lng);
  if (offices.length && !hasLoc) throw ApiError.badRequest(`Turn on location to ${verb}. Your organization checks your distance from the office.`);
  let near = null, outside = false;
  if (offices.length) {
    near = nearest(offices, { lat, lng });
    // GPS accuracy (capped at 100 m) is given the benefit of the doubt.
    outside = near.distanceM - Math.min(Number(accuracy) || 0, 100) > near.office.radius;
    if (outside && settings.geofence === 'block') {
      throw new ApiError(400, 'OUTSIDE_OFFICE', `You are ${fmtDist(near.distanceM)} from ${near.office.name}. You can ${verb} within ${near.office.radius} m of the office.`, { distanceM: near.distanceM, radius: near.office.radius, office: near.office.name });
    }
  }
  if (settings.selfie === 'required' && !selfieId) throw ApiError.badRequest(`Take a selfie to ${verb}`);
  if (settings.selfie === 'off' && selfieId) throw ApiError.badRequest('Selfies are turned off for attendance');
  const [selfie] = selfieId ? await assertFiles(ctx, [selfieId], { purpose: 'attendance.selfie' }) : [];
  return {
    punch: { at: new Date(), ...(hasLoc ? { lat, lng, accuracy } : {}), distanceM: near?.distanceM, officeName: near?.office.name, outside, selfieId: selfie?._id, by: 'self' },
    selfie, near,
  };
}

export async function checkIn(ctx, input) {
  const settings = await attSettings(ctx);
  const date = todayYmd();
  const { punch, selfie } = await buildPunch(ctx, settings, input, 'check in');
  let rec;
  try {
    rec = await Attendance.findOneAndUpdate(
      { tenantId: ctx.tenantId, userId: ctx.userId, date, 'checkIn.at': { $exists: false } },
      { $set: { checkIn: punch, ...lateInfo(settings, istHM(punch.at)) }, $setOnInsert: { tenantId: ctx.tenantId, userId: ctx.userId, date } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict('You have already checked in today');
    throw e;
  }
  if (selfie) await linkFiles(ctx, [selfie], { kind: 'Attendance', id: rec._id });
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
  changed(ctx);
  return today(ctx);
}

/** The caller's day: punches, status (holiday / week-off / leave) and the rules the screen needs. */
export async function today(ctx) {
  const settings = await attSettings(ctx);
  const date = todayYmd();
  const period = await loadPeriod(ctx, [ctx.userId], date, date);
  const [day] = buildDays(period, settings, ctx.userId, date, date, date);
  const rec = period.record(ctx.userId, date);
  const selfies = await loadFiles(ctx, [rec?.checkIn?.selfieId, rec?.checkOut?.selfieId].filter(Boolean));
  const pending = await LeaveRequest.countDocuments({ tenantId: ctx.tenantId, userId: ctx.userId, status: 'pending' });
  return {
    date, now: new Date(), day,
    checkIn: punchPublic(rec?.checkIn), checkOut: punchPublic(rec?.checkOut), selfies,
    settings, pendingRequests: pending,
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
  return {
    month, today, user: { id: String(user._id), name: user.name, title: user.title },
    days, summary: summarise(days, today), requests,
    rules: { shiftStart: settings.shiftStart, shiftEnd: settings.shiftEnd, graceMinutes: settings.graceMinutes, halfDayHours: settings.halfDayHours, weeklyOff: settings.weeklyOff },
    locked: await isLocked(ctx, month),
  };
}

/** Admin correction of one person's day, with a mandatory reason (audited, person notified). */
export async function correct(ctx, { userId, date, checkIn, checkOut, status, reason }) {
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId) }).select('name');
  if (!user) throw ApiError.badRequest('Person not found in your organization');
  if (date > todayYmd()) throw ApiError.badRequest('You cannot correct a future day');
  await assertOpen(ctx, [monthOf(date)]);
  const settings = await attSettings(ctx);
  const rec = (await Attendance.findOne({ tenantId: ctx.tenantId, userId: user._id, date })) || new Attendance({ tenantId: ctx.tenantId, userId: user._id, date });
  const before = { in: rec.checkIn?.at ? istHM(rec.checkIn.at) : null, out: rec.checkOut?.at ? istHM(rec.checkOut.at) : null, status: rec.override?.status || 'auto' };

  if (checkIn !== undefined) {
    if (checkIn) {
      rec.checkIn = { ...(rec.checkIn?.toObject?.() || {}), at: atIST(date, checkIn), by: 'admin' };
      Object.assign(rec, lateInfo(settings, checkIn));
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
  return buildDays(period, settings, user._id, date, date)[0];
}

// ---------- Team views ----------
async function monthRows(ctx, users, month) {
  const { from, to } = monthBounds(month);
  const settings = await attSettings(ctx);
  const today = todayYmd();
  const period = users.length ? await loadPeriod(ctx, users.map((u) => u._id), from, to) : null;
  const rows = users.map((u) => {
    const days = buildDays(period, settings, u._id, from, to, today);
    return { user: { id: String(u._id), name: u.name, title: u.title }, summary: summarise(days, today), days };
  });
  return { rows, settings, today, from, to };
}

const top = (rows, key, dir = -1, filter = (r) => r.summary[key] > 0) =>
  rows.filter(filter).sort((a, b) => dir * ((a.summary[key] ?? -1) - (b.summary[key] ?? -1)) || a.user.name.localeCompare(b.user.name)).slice(0, 5)
    .map((r) => ({ user: r.user, value: r.summary[key], late: r.summary.late }));

export function rankings(rows) {
  return {
    mostAbsent: top(rows, 'absent'),
    mostLate: top(rows, 'late'),
    mostHours: top(rows, 'hours'),
    bestAttendance: rows.filter((r) => r.summary.pct !== null)
      .sort((a, b) => b.summary.pct - a.summary.pct || a.summary.late - b.summary.late || a.user.name.localeCompare(b.user.name)).slice(0, 5)
      .map((r) => ({ user: r.user, value: r.summary.pct, late: r.summary.late })),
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

export async function teamCsv(ctx, query) {
  const t = await team(ctx, query);
  return toCsv(t.rows, [
    { label: 'Name', get: (r) => r.user.name },
    { label: 'Title', get: (r) => r.user.title },
    { label: 'Working days', get: (r) => r.summary.workingDays },
    { label: 'Present', get: (r) => r.summary.present },
    { label: 'Half days', get: (r) => r.summary.halfDays },
    { label: 'Absent', get: (r) => r.summary.absent },
    { label: 'Leave (paid)', get: (r) => r.summary.paidLeave },
    { label: 'Leave (unpaid)', get: (r) => r.summary.unpaidLeave },
    { label: 'Holidays', get: (r) => r.summary.holidays },
    { label: 'Week-offs', get: (r) => r.summary.weekOffs },
    { label: 'Company leave', get: (r) => r.summary.companyLeave },
    { label: 'Late marks', get: (r) => r.summary.late },
    { label: 'Permissions', get: (r) => r.summary.permissions },
    { label: 'Hours worked', get: (r) => r.summary.hours },
    { label: 'Attendance %', get: (r) => r.summary.pct ?? '' },
  ]);
}

/** Today (or a date) board for the caller's team: in, late, not in yet, on leave, absent, off. */
export async function board(ctx, { date } = {}) {
  const today = todayYmd();
  const day = date || today;
  if (day > today) throw ApiError.badRequest('Pick today or an earlier date');
  const users = await scopedUsers(ctx);
  const settings = await attSettings(ctx);
  const period = users.length ? await loadPeriod(ctx, users.map((u) => u._id), day, day) : null;
  const afterShift = day < today || toMin(istHM(new Date())) > toMin(settings.shiftEnd);
  const people = users.map((u) => {
    const d = buildDays(period, settings, u._id, day, day, today)[0];
    let group;
    if (d.in) group = d.late ? 'late' : 'in';
    else if (d.code === 'leave' || d.code === 'leave_half') group = 'leave';
    else if (d.off || d.code === 'na') group = 'off';
    else if (d.code === 'today') group = afterShift ? 'absent' : 'notIn';
    else group = 'absent';
    return { user: { id: String(u._id), name: u.name, title: u.title }, group, day: d };
  });
  const count = (g) => people.filter((p) => p.group === g).length;
  return {
    date: day, today,
    counts: { total: people.length, in: count('in'), late: count('late'), notIn: count('notIn'), leave: count('leave'), absent: count('absent'), off: count('off'), permission: people.filter((p) => p.day.permissions.length).length },
    people,
  };
}

/** Whole-organization month overview for management. */
export async function overview(ctx, { month = currentMonth() } = {}) {
  const users = await scopedUsers(ctx, { all: true });
  const { rows, today, from, to } = await monthRows(ctx, users, month);
  const totals = rows.reduce((t, r) => {
    for (const k of ['present', 'absent', 'leave', 'late', 'hours', 'permissions', 'elapsedWorking', 'halfDays', 'missingOut', 'outside']) t[k] += r.summary[k] || 0;
    return t;
  }, { present: 0, absent: 0, leave: 0, late: 0, hours: 0, permissions: 0, elapsedWorking: 0, halfDays: 0, missingOut: 0, outside: 0 });
  totals.hours = Math.round(totals.hours * 10) / 10;
  totals.pct = totals.elapsedWorking ? Math.round((100 * totals.present) / totals.elapsedWorking) : null;
  const daily = [];
  for (let i = 0; i < rows[0]?.days.length; i++) {
    const date = rows[0].days[i].date;
    const ds = rows.map((r) => r.days[i]);
    daily.push({
      date,
      staff: ds.filter((d) => !d.off && d.code !== 'na').length,
      present: ds.filter((d) => d.present > 0).length,
      late: ds.filter((d) => d.late).length,
      leave: ds.filter((d) => d.leave > 0).length,
      absent: ds.filter((d) => d.absent >= 1).length,
      future: date > today,
    });
  }
  const horizon = addDays(today, 14);
  const [upcoming, pending] = await Promise.all([
    LeaveRequest.find({ tenantId: ctx.tenantId, status: 'approved', from: { $lte: horizon }, to: { $gte: today } }).sort({ from: 1 }).limit(30).populate({ path: 'userId', select: 'name' }),
    LeaveRequest.countDocuments({ tenantId: ctx.tenantId, $or: [{ status: 'pending' }, { status: 'approved', 'cancelRequest.at': { $exists: true } }] }),
  ]);
  return {
    month, label: monthLabel(month), today, from, to, staff: rows.length, totals, daily,
    rows: rows.map((r) => ({ user: r.user, summary: r.summary })),
    rankings: rankings(rows),
    upcoming, pending,
    board: month === monthOf(today) ? await board(ctx, {}) : null,
  };
}
