import { User } from '../../models/index.js';
import { getSetting } from '../../services/settings.service.js';
import { localDate } from '../../services/helpers.js';
import { can, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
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

export function lateInfo(settings, inHM) {
  const start = toMin(settings.shiftStart);
  const t = toMin(inHM);
  return t > start + Number(settings.graceMinutes || 0) ? { late: true, lateMinutes: t - start } : { late: false, lateMinutes: 0 };
}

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

export async function scopedUsers(ctx, { all = false } = {}) {
  const ids = all ? null : visibleIds(ctx);
  return User.find({ tenantId: ctx.tenantId, status: 'active', ...(ids ? { _id: { $in: ids } } : {}) }).sort({ name: 1 }).select('name title email managerId');
}

/** Resolve whose attendance to show; others need view_team (scope-aware) or manage. */
export async function resolveSubject(ctx, userId) {
  if (!userId || String(userId) === String(ctx.userId)) return User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).select('name title');
  if (!can(ctx, 'attendance.view_team') && !can(ctx, 'attendance.manage')) throw ApiError.forbidden('You can only see your own attendance');
  const id = assertId(userId);
  if (!inScope(ctx, id)) throw ApiError.notFound('Person not found');
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: id }).select('name title');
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
  const [records, leaves, grants, holidays, profiles] = await Promise.all([
    Attendance.find({ tenantId: ctx.tenantId, userId: { $in: ids }, date: { $gte: from, $lte: to } }),
    LeaveRequest.find({ tenantId: ctx.tenantId, userId: { $in: ids }, status: { $in: ['pending', 'approved'] }, from: { $lte: to }, to: { $gte: from } }),
    CompanyLeave.find({ tenantId: ctx.tenantId, status: 'active', userIds: { $in: ids }, from: { $lte: to }, to: { $gte: from } }),
    Holiday.find({ tenantId: ctx.tenantId, date: { $gte: from, $lte: to } }).sort({ date: 1 }),
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: ids } }).select('userId joinDate'),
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
  return {
    from, to, holidays,
    record: (uid, d) => rec.get(`${uid}|${d}`),
    leaves: (uid) => leaveBy.get(String(uid)) || [],
    grants: (uid) => grantBy.get(String(uid)) || [],
    holiday: (d) => holidayBy.get(d) || [],
    joinDate: (uid) => joinBy.get(String(uid)) || null,
  };
}

const covers = (x, d) => x.from <= d && x.to >= d;

/**
 * Status of one person's day. Fractions (present / absent / leave) add up to at most one working
 * day and drive both the register summary and payroll loss-of-pay. Order of precedence:
 * not yet joined → admin override → punches → company leave → office holiday → week-off →
 * approved leave → future / today / absent.
 */
export function dayStatus({ date, today, settings, rec, leaves = [], grants = [], holidays = [], joinDate }) {
  const d = {
    date, code: 'absent', present: 0, absent: 0, leave: 0, paidLeave: 0, unpaidLeave: 0, off: null, extra: false,
    late: false, lateMinutes: 0, in: null, out: null, minutes: 0, outside: false, missingOut: false,
    leaveType: null, holiday: holidays.map((h) => h.name).join(', ') || null, permissions: [], pending: [], override: null,
  };
  if (joinDate && date < joinDate) { d.code = 'na'; return d; }

  const approved = leaves.filter((l) => l.status === 'approved');
  const fullLeave = approved.find((l) => l.kind === 'leave' && !l.half && covers(l, date));
  const halfLeave = approved.find((l) => l.kind === 'leave' && l.half && l.from === date);
  const grant = grants.find((g) => g.kind === 'leave' && covers(g, date));
  d.permissions = [
    ...approved.filter((l) => l.kind === 'permission' && l.from === date).map((l) => ({ from: l.fromTime, to: l.toTime, company: false })),
    ...grants.filter((g) => g.kind === 'permission' && covers(g, date)).map((g) => ({ from: g.fromTime, to: g.toTime, company: true, reason: g.reason })),
  ];
  d.pending = leaves.filter((l) => l.status === 'pending' && covers(l, date)).map((l) => l.kind);
  const officeHoliday = holidays.find((h) => h.isHoliday);
  const weekOff = (settings.weeklyOff || []).includes(dow(date));
  const offKind = grant ? 'company' : officeHoliday ? 'holiday' : weekOff ? 'weekoff' : null;
  const leaveFrac = (l, f) => {
    d.leave = f; d.leaveType = l.leaveType + (l.half ? ` (${l.half} half)` : '');
    if (l.paid === false) d.unpaidLeave = f; else d.paidLeave = f;
  };

  if (rec?.checkIn?.at) {
    d.in = istHM(rec.checkIn.at);
    d.outside = Boolean(rec.checkIn.outside || rec.checkOut?.outside);
    const lateAfter = toMin(settings.shiftStart) + Number(settings.graceMinutes || 0);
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

/** Days of one person between from and to, using a loaded period. */
export function buildDays(period, settings, userId, from, to, today = todayYmd()) {
  return daysBetween(from, to).map((date) => dayStatus({
    date, today, settings,
    rec: period.record(userId, date),
    leaves: period.leaves(userId),
    grants: period.grants(userId),
    holidays: period.holiday(date),
    joinDate: period.joinDate(userId),
  }));
}

const r1 = (n) => Math.round(n * 10) / 10;

/** Month totals for a list of days. `pct` = present ÷ working days so far. */
export function summarise(days, today = todayYmd()) {
  const s = {
    days: days.length, workingDays: 0, elapsedWorking: 0, notJoined: 0, present: 0, halfDays: 0, absent: 0, leave: 0, paidLeave: 0, unpaidLeave: 0,
    holidays: 0, weekOffs: 0, companyLeave: 0, extraDays: 0, late: 0, lateMinutes: 0, permissions: 0, minutes: 0, missingOut: 0, outside: 0, pendingDays: 0,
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
    if (d.pending.length) s.pendingDays++;
    s.permissions += d.permissions.filter((p) => !p.company).length;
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

/** Working days (not week-off, not office holiday) in a date range. */
export async function workingDaysIn(ctx, settings, from, to) {
  const holidays = await Holiday.find({ tenantId: ctx.tenantId, isHoliday: true, date: { $gte: from, $lte: to } }).select('date');
  const off = new Set(holidays.map((h) => h.date));
  return daysBetween(from, to).filter((d) => !off.has(d) && !(settings.weeklyOff || []).includes(dow(d))).length;
}
