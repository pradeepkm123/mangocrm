import { User, Role } from '../../models/index.js';
import { getSetting } from '../../services/settings.service.js';
import { localDate } from '../../services/helpers.js';
import { can, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { currentBranchId } from '../../utils/tenantContext.js';
import { Holiday } from '../holidays/model.js';
import { Attendance, LeaveRequest, CompanyLeave, HrProfile, PayrollRun } from './models.js';

/**
 * Shared HR calendar logic: IST date helpers, attendance settings, who-can-see-whom, and the
 * day-status rules that turn punches, approved leave, company leave, holidays and week-offs
 * into the monthly register. Payroll reads the same register, so both always agree.
 */

export const TZ = 'Asia/Kolkata';
export const todayYmd = () => localDate(TZ);
export const currentMonth = () => todayYmd().slice(0, 7);
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0 = Sunday
export const monthOf = (ymd) => ymd.slice(0, 7);
export const istHM = (date) => new Date(date).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const atIST = (ymd, hm) => new Date(`${ymd}T${hm}:00+05:30`);
export const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
export const fromMin = (n) => `${String(Math.floor(n / 60) % 24).padStart(2, '0')}:${String(Math.round(n) % 60).padStart(2, '0')}`;

export function monthBounds(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw ApiError.badRequest('Use a month like 2026-04');
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(days).padStart(2, '0')}`, days };
}

export function daysBetween(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export const monthsBetween = (from, to) => [...new Set(daysBetween(from, to).map(monthOf))];

export const monthLabel = (month) => new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Great-circle distance in metres. */
export function distanceM(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** The office closest to a point, with the distance in whole metres. */
export function nearestOffice(offices, point) {
  let best = null;
  for (const o of offices || []) {
    const m = distanceM(o, point);
    if (!best || m < best.distanceM) best = { office: o, distanceM: Math.round(m) };
  }
  return best;
}

/** Beyond the office radius? GPS accuracy (capped at 100 m) is given the benefit of the doubt. */
export const isOutside = (near, accuracy) => Boolean(near) && near.distanceM - Math.min(Number(accuracy) || 0, 100) > near.office.radius;

export const fmtDistance = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

// ---------- Settings ----------
export const ATT_KEY = 'attendance.office';
export const ATT_DEFAULTS = {
  offices: [], // [{ id, name, lat, lng, radius (m) }]; empty = no location check
  geofence: 'flag', // outside the radius: 'flag' the punch, or 'block' it
  selfie: 'optional', // 'off' | 'optional' | 'required'
  shiftStart: '09:30',
  shiftEnd: '18:30',
  graceMinutes: 15,
  halfDayHours: 4, // fewer worked hours than this = half day (0 turns it off)
  weeklyOff: [0], // 0 = Sunday … 6 = Saturday
  leaveTypes: [
    { name: 'Casual Leave', paid: true },
    { name: 'Sick Leave', paid: true },
    { name: 'Earned Leave', paid: true },
    { name: 'Unpaid Leave', paid: false },
  ],
};
export const attSettings = (ctx) => getSetting(ctx, ATT_KEY, ATT_DEFAULTS);

export const RULE_KEYS = ['shiftStart', 'shiftEnd', 'graceMinutes', 'weeklyOff'];

/**
 * A person's shift rules: their HrProfile.attendanceRules laid over the organization's settings.
 * Unset fields fall back to the organization; weeklyOff [] means the person has no week-off.
 */
export function effectiveRules(settings, personal) {
  if (!personal) return settings;
  const p = typeof personal.toObject === 'function' ? personal.toObject() : personal;
  const r = { ...settings };
  if (p.shiftStart) r.shiftStart = p.shiftStart;
  if (p.shiftEnd) r.shiftEnd = p.shiftEnd;
  if (p.graceMinutes != null) r.graceMinutes = p.graceMinutes;
  if (Array.isArray(p.weeklyOff)) r.weeklyOff = [...p.weeklyOff];
  return r;
}

/** The organization's settings with one person's own rules applied. */
export async function rulesFor(ctx, userId, settings) {
  const base = settings || (await attSettings(ctx));
  const p = await HrProfile.findOne({ tenantId: ctx.tenantId, userId }).select('attendanceRules').lean();
  return effectiveRules(base, p?.attendanceRules);
}

/** Minutes after midnight from which a check-in counts as late. */
export const lateAfterMin = (rules) => toMin(rules.shiftStart) + Number(rules.graceMinutes || 0);

export function lateInfo(settings, inHM) {
  const start = toMin(settings.shiftStart);
  const t = toMin(inHM);
  return t > start + Number(settings.graceMinutes || 0) ? { late: true, lateMinutes: t - start } : { late: false, lateMinutes: 0 };
}

/** Morning permission = it starts by the late-after time (come in late); otherwise evening (leave early). */
export const permissionSlot = (rules, fromHM) => (fromHM && toMin(fromHM) <= lateAfterMin(rules) ? 'morning' : 'evening');

/** Monday of the Monday–Sunday week that contains the date. */
export const weekStart = (ymd) => addDays(ymd, -((dow(ymd) + 6) % 7));

/** The usual week-off days (per the rules) in the Monday–Sunday week of the date. */
export const usualOffsInWeek = (rules, ymd) => {
  const mon = weekStart(ymd);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i)).filter((d) => (rules.weeklyOff || []).includes(dow(d)));
};

// ---------- Visibility ----------
/** User ids whose attendance the caller may see (null = everyone in the organization). */
export function visibleIds(ctx) {
  if (can(ctx, 'attendance.manage') || ctx.scope === 'all') return null;
  if (ctx.scope === 'team') return [ctx.userId, ...ctx.teamIds];
  return [ctx.userId];
}
export const inScope = (ctx, userId) => {
  const ids = visibleIds(ctx);
  return !ids || ids.some((x) => String(x) === String(userId));
};

/**
 * Active people the caller may see. While a branch is picked in the topbar switcher, only that
 * branch's people (and people with no branch) are listed, like every other list.
 */
export async function scopedUsers(ctx, { all = false } = {}) {
  const ids = all ? null : visibleIds(ctx);
  const b = currentBranchId();
  return User.find({
    tenantId: ctx.tenantId, status: 'active',
    ...(ids ? { _id: { $in: ids } } : {}),
    ...(b ? { branchId: { $in: [b, null] } } : {}),
  }).sort({ name: 1 }).select('name title email managerId roleId branchId photoFileId');
}

/** Person cards for attendance screens: name, title, role name, home branch and photo. */
export async function personRefs(ctx, users) {
  const roles = await Role.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(users.map((u) => String(u.roleId)).filter(Boolean))] } }).select('name');
  const roleName = new Map(roles.map((r) => [String(r._id), r.name]));
  return users.map((u) => ({
    id: String(u._id), name: u.name, title: u.title || null, role: roleName.get(String(u.roleId)) || null,
    branchId: u.branchId ? String(u.branchId) : null, photoUrl: u.photoUrl || null,
  }));
}

/** Resolve whose attendance to show; others need view_team (scope-aware) or manage. */
export async function resolveSubject(ctx, userId) {
  const fields = 'name title roleId branchId photoFileId';
  if (!userId || String(userId) === String(ctx.userId)) return User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).select(fields);
  if (!can(ctx, 'attendance.view_team') && !can(ctx, 'attendance.manage')) throw ApiError.forbidden('You can only see your own attendance');
  const id = assertId(userId);
  if (!inScope(ctx, id)) throw ApiError.notFound('Person not found');
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: id }).select(fields);
  if (!u) throw ApiError.notFound('Person not found');
  return u;
}

// ---------- Payroll month lock ----------
export async function isLocked(ctx, month) {
  return Boolean(await PayrollRun.exists({ tenantId: ctx.tenantId, month, status: 'finalised' }));
}
export async function assertOpen(ctx, months) {
  for (const m of new Set(months)) {
    if (await isLocked(ctx, m)) throw ApiError.conflict(`Payroll for ${monthLabel(m)} is finalised. Reopen that month in Payroll before changing it.`);
  }
}

// ---------- Register ----------
/** Load everything that shapes the given people's days between two dates (inclusive). */
export async function loadPeriod(ctx, userIds, from, to) {
  const ids = userIds.map((x) => assertId(String(x)));
  const [records, leaves, grants, holidays, profiles, people] = await Promise.all([
    Attendance.find({ tenantId: ctx.tenantId, userId: { $in: ids }, date: { $gte: from, $lte: to } }),
    // Week-off swaps whose working day falls in the period count too, even if the day off does not.
    LeaveRequest.find({
      tenantId: ctx.tenantId, userId: { $in: ids }, status: { $in: ['pending', 'approved'] },
      $or: [{ from: { $lte: to }, to: { $gte: from } }, { kind: 'weekoff', workDate: { $gte: from, $lte: to } }],
    }),
    CompanyLeave.find({ tenantId: ctx.tenantId, status: 'active', userIds: { $in: ids }, from: { $lte: to }, to: { $gte: from } }),
    Holiday.find({ tenantId: ctx.tenantId, date: { $gte: from, $lte: to } }).sort({ date: 1 }),
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: ids } }).select('userId joinDate attendanceRules'),
    User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('branchId').setOptions({ withDeleted: true }),
  ]);
  const rec = new Map(records.map((r) => [`${r.userId}|${r.date}`, r]));
  const group = (list, key) => {
    const m = new Map();
    for (const x of list) for (const k of key(x)) m.set(k, [...(m.get(k) || []), x]);
    return m;
  };
  const leaveBy = group(leaves, (l) => [String(l.userId)]);
  const grantBy = group(grants, (g) => g.userIds.map(String));
  const holidayBy = group(holidays, (h) => [h.date]);
  const joinBy = new Map(profiles.map((p) => [String(p.userId), p.joinDate]));
  const rulesBy = new Map(profiles.filter((p) => p.attendanceRules).map((p) => [String(p.userId), p.attendanceRules]));
  const branchBy = new Map(people.map((u) => [String(u._id), u.branchId ? String(u.branchId) : null]));
  return {
    from, to, holidays,
    record: (uid, d) => rec.get(`${uid}|${d}`),
    leaves: (uid) => leaveBy.get(String(uid)) || [],
    grants: (uid) => grantBy.get(String(uid)) || [],
    holiday: (d) => holidayBy.get(d) || [],
    /** Days on the list that apply to this person: all-branch days and their own branch's days. */
    holidaysFor: (uid, d) => (holidayBy.get(d) || []).filter((h) => !h.branchId || String(h.branchId) === branchBy.get(String(uid))),
    joinDate: (uid) => joinBy.get(String(uid)) || null,
    rules: (uid) => rulesBy.get(String(uid)) || null,
  };
}

const covers = (x, d) => x.from <= d && x.to >= d;

/**
 * Status of one person's day. `settings` are the person's effective rules (effectiveRules).
 * Fractions (present / absent / leave) add up to at most one working day and drive both the
 * register summary and payroll loss-of-pay. Order of precedence:
 * not yet joined → admin override → punches → company leave → office holiday → week-off
 * (moved by an approved week-off swap) → approved leave → future / today / absent.
 */
export function dayStatus({ date, today, settings, rec, leaves = [], grants = [], holidays = [], joinDate }) {
  const d = {
    date, code: 'absent', present: 0, absent: 0, leave: 0, paidLeave: 0, unpaidLeave: 0, off: null, extra: false,
    late: false, lateMinutes: 0, in: null, out: null, minutes: 0, outside: false, missingOut: false, distanceM: null, site: null,
    leaveType: null, holiday: holidays.map((h) => h.name).join(', ') || null, permissions: [], pending: [], override: null, swap: null,
  };
  if (joinDate && date < joinDate) { d.code = 'na'; return d; }

  const approved = leaves.filter((l) => l.status === 'approved');
  const fullLeave = approved.find((l) => l.kind === 'leave' && !l.half && covers(l, date));
  const halfLeave = approved.find((l) => l.kind === 'leave' && l.half && l.from === date);
  const grant = grants.find((g) => g.kind === 'leave' && covers(g, date));
  d.permissions = [
    ...approved.filter((l) => l.kind === 'permission' && l.from === date)
      .map((l) => ({ from: l.fromTime, to: l.toTime, company: false, slot: l.slot || permissionSlot(settings, l.fromTime) })),
    ...grants.filter((g) => g.kind === 'permission' && covers(g, date))
      .map((g) => ({ from: g.fromTime, to: g.toTime, company: true, reason: g.reason, slot: permissionSlot(settings, g.fromTime) })),
  ];
  d.pending = leaves.filter((l) => l.status === 'pending' && (covers(l, date) || (l.kind === 'weekoff' && l.workDate === date))).map((l) => l.kind);
  const officeHoliday = holidays.find((h) => h.isHoliday);
  const swaps = approved.filter((l) => l.kind === 'weekoff');
  const swapOff = swaps.some((l) => l.from === date);
  const swapWork = !swapOff && swaps.some((l) => l.workDate === date);
  d.swap = swapOff ? 'off' : swapWork ? 'work' : null;
  const weekOff = swapOff || ((settings.weeklyOff || []).includes(dow(date)) && !swapWork);
  const offKind = grant ? 'company' : officeHoliday ? 'holiday' : weekOff ? 'weekoff' : null;
  const leaveFrac = (l, f) => {
    d.leave = f; d.leaveType = l.leaveType + (l.half ? ` (${l.half} half)` : '');
    if (l.paid === false) d.unpaidLeave = f; else d.paidLeave = f;
  };

  if (rec?.checkIn?.at) {
    d.in = istHM(rec.checkIn.at);
    d.outside = Boolean(rec.checkIn.outside || rec.checkOut?.outside);
    d.distanceM = rec.checkIn.distanceM ?? null;
    if (rec.checkIn.by === 'request' || rec.checkOut?.by === 'request') {
      d.site = { place: (rec.checkIn.by === 'request' ? rec.checkIn.place : rec.checkOut.place) || null, in: rec.checkIn.by === 'request', out: rec.checkOut?.by === 'request' };
    }
    const lateAfter = lateAfterMin(settings);
    const morningPermission = d.permissions.some((p) => p.from && toMin(p.from) <= lateAfter);
    d.late = Boolean(rec.late) && !morningPermission && !offKind;
    d.lateMinutes = d.late ? rec.lateMinutes || 0 : 0;
    if (rec.checkOut?.at) {
      d.out = istHM(rec.checkOut.at);
      d.minutes = Math.max(0, Math.round((rec.checkOut.at - rec.checkIn.at) / 60000));
    } else if (date < today) d.missingOut = true;
  }

  const ov = rec?.override?.status;
  if (ov) {
    d.override = { status: ov, reason: rec.override.reason, byName: rec.override.byName };
    if (ov === 'present') { d.code = 'present'; d.present = 1; }
    else if (ov === 'half') { d.code = 'half'; d.present = 0.5; d.absent = 0.5; }
    else if (ov === 'absent') { d.code = 'absent'; d.absent = 1; }
    else if (ov === 'leave') { d.code = 'leave'; d.leave = 1; d.paidLeave = 1; d.leaveType = 'Leave (marked by admin)'; }
    else { d.code = ov; d.off = ov; }
    return d;
  }

  if (d.in) {
    const short = d.out && Number(settings.halfDayHours) > 0 && d.minutes < Number(settings.halfDayHours) * 60;
    if (offKind) { d.code = 'present'; d.off = offKind; d.extra = true; return d; } // worked on a day off
    if (halfLeave) { d.code = 'leave_half'; d.present = 0.5; leaveFrac(halfLeave, 0.5); return d; }
    if (short) { d.code = 'half'; d.present = 0.5; d.absent = 0.5; return d; }
    d.code = 'present'; d.present = 1;
    return d;
  }
  if (offKind) { d.off = offKind; d.code = offKind === 'company' ? 'company_leave' : offKind; return d; }
  if (fullLeave) { d.code = 'leave'; leaveFrac(fullLeave, 1); return d; }
  if (halfLeave) {
    d.code = 'leave_half'; leaveFrac(halfLeave, 0.5);
    if (date < today) d.absent = 0.5;
    return d;
  }
  if (date > today) { d.code = 'future'; return d; }
  if (date === today) { d.code = 'today'; return d; }
  d.absent = 1;
  return d;
}

/**
 * Days of one person between from and to, using a loaded period. `settings` are the
 * organization's; the person's own rules (HrProfile.attendanceRules) are applied here.
 */
export function buildDays(period, settings, userId, from, to, today = todayYmd()) {
  const rules = effectiveRules(settings, period.rules?.(userId));
  return daysBetween(from, to).map((date) => dayStatus({
    date, today, settings: rules,
    rec: period.record(userId, date),
    leaves: period.leaves(userId),
    grants: period.grants(userId),
    holidays: period.holidaysFor ? period.holidaysFor(userId, date) : period.holiday(date),
    joinDate: period.joinDate(userId),
  }));
}

const r1 = (n) => Math.round(n * 10) / 10;

/** Month totals for a list of days. `pct` = present ÷ working days so far. */
export function summarise(days, today = todayYmd()) {
  const s = {
    days: days.length, workingDays: 0, elapsedWorking: 0, notJoined: 0, present: 0, halfDays: 0, absent: 0, leave: 0, paidLeave: 0, unpaidLeave: 0,
    holidays: 0, weekOffs: 0, companyLeave: 0, extraDays: 0, late: 0, lateMinutes: 0, permissions: 0, morningPerms: 0, eveningPerms: 0,
    minutes: 0, missingOut: 0, outside: 0, siteDays: 0, pendingDays: 0,
  };
  const ins = [];
  for (const d of days) {
    if (d.code === 'na') { s.notJoined++; continue; }
    if (d.off === 'holiday') s.holidays++;
    else if (d.off === 'weekoff') s.weekOffs++;
    else if (d.off === 'company') s.companyLeave++;
    else {
      s.workingDays++;
      if (d.date <= today) s.elapsedWorking++;
    }
    s.present += d.present; s.absent += d.absent; s.leave += d.leave; s.paidLeave += d.paidLeave; s.unpaidLeave += d.unpaidLeave;
    if (d.code === 'half') s.halfDays++;
    if (d.extra) s.extraDays++;
    if (d.late) { s.late++; s.lateMinutes += d.lateMinutes; }
    if (d.in && !d.extra) ins.push(toMin(d.in));
    if (d.missingOut) s.missingOut++;
    if (d.outside) s.outside++;
    if (d.site) s.siteDays++;
    if (d.pending.length) s.pendingDays++;
    for (const p of d.permissions) {
      if (p.company) continue;
      s.permissions++;
      if (p.slot === 'morning') s.morningPerms++; else s.eveningPerms++;
    }
    s.minutes += d.minutes;
  }
  s.present = r1(s.present); s.absent = r1(s.absent); s.leave = r1(s.leave); s.paidLeave = r1(s.paidLeave); s.unpaidLeave = r1(s.unpaidLeave);
  s.hours = r1(s.minutes / 60);
  s.avgIn = ins.length ? fromMin(Math.round(ins.reduce((a, b) => a + b, 0) / ins.length)) : null;
  const worked = days.filter((d) => d.minutes > 0).length;
  s.avgHours = worked ? r1(s.minutes / 60 / worked) : 0;
  s.pct = s.elapsedWorking ? Math.min(100, Math.round((100 * s.present) / s.elapsedWorking)) : null;
  s.lopDays = r1(s.absent + s.unpaidLeave);
  return s;
}

/** Working days (not week-off, not an all-branch office holiday) in a date range, by the given rules. */
export async function workingDaysIn(ctx, settings, from, to) {
  const holidays = await Holiday.find({ tenantId: ctx.tenantId, isHoliday: true, branchId: null, date: { $gte: from, $lte: to } }).select('date');
  const off = new Set(holidays.map((h) => h.date));
  return daysBetween(from, to).filter((d) => !off.has(d) && !(settings.weeklyOff || []).includes(dow(d))).length;
}

/**
 * One person's working days in a range, from their register: their own week-off (and approved
 * swaps), office holidays of their branch and company leave are not counted.
 */
export async function workingDaysFor(ctx, userId, from, to) {
  const settings = await attSettings(ctx);
  const period = await loadPeriod(ctx, [userId], from, to);
  const days = buildDays(period, settings, userId, from, to);
  const off = days.filter((d) => d.code !== 'na' && d.off);
  return {
    days: days.filter((d) => d.code !== 'na' && !d.off).length,
    weekOffs: off.filter((d) => d.off === 'weekoff').length,
    holidays: off.filter((d) => d.off === 'holiday').map((d) => ({ date: d.date, name: d.holiday })),
    companyLeave: off.filter((d) => d.off === 'company').length,
    rules: effectiveRules(settings, period.rules(userId)),
  };
}
