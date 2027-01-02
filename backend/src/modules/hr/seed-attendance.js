import { User, Customer } from '../../models/index.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { Holiday } from '../holidays/model.js';
import { Branch } from '../branches/index.js';
import { Attendance, LeaveRequest, CompanyLeave, HrProfile } from './models.js';
import {
  ATT_KEY, ATT_DEFAULTS, todayYmd, addDays, dow, atIST, istHM, toMin, fromMin, lateInfo, lateAfterMin, effectiveRules,
  monthBounds, distanceM, weekStart, permissionSlot,
} from './calendar.js';

/** Used only when the organization has no office yet. */
const CHENNAI_OFFICE = { id: 'hq', name: 'Head office, Anna Salai', lat: 13.0604, lng: 80.2496, radius: 200 };

/** Customer sites around Chennai for attendance requests (made-up businesses, real areas). */
const SITES = [
  { place: 'Lakshmi Traders, T. Nagar', phone: '+91 98400 21345', lat: 13.0418, lng: 80.2341 },
  { place: 'Green Leaf Restaurant, Adyar', phone: '+91 94440 56781', lat: 13.0012, lng: 80.2565 },
  { place: 'Sunrise Apartments, Anna Nagar', phone: '+91 90030 11872', lat: 13.085, lng: 80.2101 },
  { place: 'Metro Tiles Showroom, Porur', phone: '+91 98841 77420', lat: 13.0382, lng: 80.1565 },
  { place: 'Annai Clinic, Velachery', phone: '+91 97890 33416', lat: 12.9791, lng: 80.2185 },
  { place: 'Kumaran Steels warehouse, Guindy', phone: '+91 99620 48153', lat: 13.0067, lng: 80.2206 },
];

/** A few people keep their own shift (by demo login key). */
const PERSONAL_RULES = {
  tech: { shiftStart: '10:00', shiftEnd: '20:00', graceMinutes: 10 },
  support: { shiftStart: '08:00', shiftEnd: '17:00', graceMinutes: 10, weeklyOff: [1] },
  staff: { weeklyOff: [0, 6] },
};

/** Deterministic 0..1 noise so the demo looks the same on every seed. */
const noise = (a, b) => { const x = Math.sin(a * 9301.7 + b * 49297.3) * 233280; return x - Math.floor(x); };
const prevMonth = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 2, 1)).toISOString().slice(0, 7); };
const key = (...parts) => parts.map(String).join('|');

/**
 * Demo attendance for every active person of the organization, from the 1st of last month to
 * today: punches inside the office radius (about one in ten late, a few absences, check-outs on
 * past days), attendance requests from customer sites (approved, waiting, rejected; single punches
 * and whole days sent afterwards, linked to CRM customers), leave in every status including half
 * days, morning and evening permissions, week-off changes, two special-leave grants and personal
 * shift rules for a few people. The admin has their own month too: leave, permissions and a site
 * day decided by the sales manager, one waiting, and a day they forgot to check out. Requests
 * carry the time they were sent and decided.
 *
 * Safe to run again: existing days and requests are kept, nothing is duplicated. Missing pieces
 * (no people, no office, no users map) are skipped rather than failing.
 */
export async function seedAttendance({ ctx, users = {} }) {
  const tid = ctx.tenantId;
  const people = await User.find({ tenantId: tid, status: 'active' }).sort({ createdAt: 1, _id: 1 }).select('name branchId');
  if (!people.length) return { attendance: 0, requests: 0, grants: 0 };

  // Office settings: keep what the organization has (the demo: "Allow and flag", so a punch outside
  // the office needs no approval and HR and the Super Admin are told); add the office if missing.
  let settings = await getSetting(ctx, ATT_KEY, ATT_DEFAULTS);
  if (!settings.offices?.length) settings = await setSetting(ctx, ATT_KEY, { offices: [CHENNAI_OFFICE] });
  settings = { ...ATT_DEFAULTS, ...settings };
  const office = settings.offices[0];
  // A branch with an office of its own (the office id is the branch code in lower case, as the demo's
  // Bhubaneswar and Kolkata offices are) has its people check in there; everyone else at the first office.
  const codeOf = new Map((await Branch.find({ tenantId: tid }).select('code').lean()).map((b) => [String(b._id), String(b.code || '').toLowerCase()]));
  const officeOf = (u) => settings.offices.find((o) => o.id && o.id === codeOf.get(String(u.branchId))) || office;
  const leaveTypes = (settings.leaveTypes || []).map((t) => t.name);
  const typeOf = (wanted, i = 0) => (leaveTypes.includes(wanted) ? wanted : leaveTypes[i % Math.max(1, leaveTypes.length)] || 'Leave');
  const paidOf = (name) => (settings.leaveTypes || []).find((t) => t.name === name)?.paid !== false;

  // Personal shift rules for a few demo logins.
  for (const [k, rules] of Object.entries(PERSONAL_RULES)) {
    const u = users[k];
    if (!u || !people.some((p) => String(p._id) === String(u._id))) continue;
    await HrProfile.findOneAndUpdate({ tenantId: tid, userId: u._id }, { $set: { attendanceRules: rules } }, { upsert: true, setDefaultsOnInsert: true });
  }

  const today = todayYmd();
  const month = today.slice(0, 7);
  const start = monthBounds(prevMonth(month)).from;
  const horizon = addDays(today, 30);
  const nowMin = toMin(istHM(new Date()));

  const profiles = await HrProfile.find({ tenantId: tid, userId: { $in: people.map((p) => p._id) } }).select('userId joinDate attendanceRules');
  const profileBy = new Map(profiles.map((p) => [String(p.userId), p]));
  const holidays = await Holiday.find({ tenantId: tid, isHoliday: true, date: { $gte: start, $lte: horizon } }).select('date branchId');
  const rulesOf = (u) => effectiveRules(settings, profileBy.get(String(u._id))?.attendanceRules);
  const joinOf = (u) => profileBy.get(String(u._id))?.joinDate || null;
  const holidayFor = (u, d) => holidays.some((h) => h.date === d && (!h.branchId || String(h.branchId) === String(u.branchId || '')));
  const usualWorking = (u, d) => !holidayFor(u, d) && !(rulesOf(u).weeklyOff || []).includes(dow(d)) && !(joinOf(u) && d < joinOf(u));
  const workingBetween = (u, from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) if (usualWorking(u, d)) out.push(d); return out; };

  // The admin decides; the other people get the requests. The admin's own are decided by HR (only HR
  // and the Super Admin decide requests), or by the sales manager in a demo without an HR login.
  const decider = { decidedBy: ctx.userId, decidedByName: ctx.userName || 'Admin', decidedAt: new Date() };
  const me = people.find((p) => String(p._id) === String(ctx.userId)) || null;
  const hr = (users.team || []).find((u) => String(u.email || '').split('@')[0] === 'hr');
  const second = hr || users.manager;
  const md = second ? people.find((p) => String(p._id) === String(second._id)) : null;
  const mdDecides = md ? { decidedBy: md._id, decidedByName: md.name, decidedAt: new Date() } : decider;
  // Customers near the office, for site days picked from the CRM.
  const nearby = await Customer.find({ tenantId: tid, city: /chennai/i }).sort({ createdAt: 1 }).limit(4).select('name city phone');
  const others = people.filter((p) => String(p._id) !== String(ctx.userId));
  const team = others.length ? others : people;
  const pick = (i) => team[i % team.length];
  const taken = new Map(); // person → dates already used by a seeded request
  const claim = (u, d) => { const s = taken.get(String(u._id)) || new Set(); taken.set(String(u._id), s); if (s.has(d)) return false; s.add(d); return true; };
  /** A past working day of the person, at a fraction of the period, not used by another request. */
  const pastDay = (u, frac, untilYesterday = true) => {
    const list = workingBetween(u, start, untilYesterday ? addDays(today, -1) : today);
    if (!list.length) return null;
    for (let i = Math.floor(frac * (list.length - 1)), n = 0; n < list.length; i = (i + 1) % list.length, n++) if (claim(u, list[i])) return list[i];
    return null;
  };
  const futureDay = (u, fromOffset, n = 1) => {
    const list = workingBetween(u, addDays(today, fromOffset), addDays(today, fromOffset + 21));
    for (const d of list.slice(n - 1)) if (claim(u, d)) return d;
    return null;
  };
  const todayFree = (u) => usualWorking(u, today) && claim(u, today);
  /** A working day of the person between two dates, at a fraction of them, not used by another request. */
  const dayBetween = (u, from, to, frac) => {
    const list = u && to >= from ? workingBetween(u, from, to) : [];
    for (let i = Math.floor(frac * Math.max(0, list.length - 1)), n = 0; n < list.length; i = (i + 1) % list.length, n++) if (claim(u, list[i])) return list[i];
    return null;
  };

  // ---------- Leave, permission and week-off requests ----------
  const reqs = [];
  const leave = (u, from, to, type, reason, extra = {}) => {
    if (!u || !from) return;
    const days = extra.half ? 0.5 : workingBetween(u, from, to || from).length;
    if (!days) return;
    reqs.push({ userId: u._id, kind: 'leave', leaveType: type, paid: paidOf(type), from, to: to || from, days, reason, status: 'pending', ...extra });
  };
  const permission = (u, date, fromTime, toTime, reason, extra = {}) => {
    if (!u || !date) return;
    reqs.push({ userId: u._id, kind: 'permission', slot: permissionSlot(rulesOf(u), fromTime), from: date, to: date, fromTime, toTime, days: 0, reason, status: 'pending', ...extra });
  };
  const approved = { status: 'approved', ...decider };
  const shift = (u) => rulesOf(u);
  const nextWorking = (u, d) => workingBetween(u, d, addDays(d, 14)).find((x) => claim(u, x)) || null;

  // Full and half days, every status.
  { const u = pick(0), d = pastDay(u, 0.2); if (d) { const e = nextWorking(u, addDays(d, 1)); leave(u, d, e || d, typeOf('Casual Leave'), 'Family function in my native place', approved); } }
  { const u = pick(1); leave(u, pastDay(u, 0.45), null, typeOf('Unpaid Leave', 3), 'Personal work at the passport office', approved); }
  { const u = pick(2); leave(u, pastDay(u, 0.8), null, typeOf('Sick Leave', 1), 'Fever and cold', approved); }
  { const u = pick(3); leave(u, pastDay(u, 0.3), null, typeOf('Casual Leave'), 'Hospital visit with my father', { ...approved, half: 'first' }); }
  { const u = pick(4); leave(u, pastDay(u, 0.7), null, typeOf('Casual Leave'), 'School annual day of my son', { ...approved, half: 'second' }); }
  { const u = pick(5), d = futureDay(u, 6); if (d) leave(u, d, nextWorking(u, addDays(d, 1)) || d, typeOf('Casual Leave'), 'Sister’s wedding'); }
  { const u = pick(6); leave(u, futureDay(u, 2), null, typeOf('Casual Leave'), 'Bank loan documents to sign', { half: 'first' }); }
  { const u = pick(7); leave(u, pastDay(u, 0.55), null, typeOf('Sick Leave', 1), 'Dental appointment', { status: 'rejected', ...decider, decisionNote: 'Installation scheduled that day — please pick another day' }); }
  { const u = pick(8); leave(u, futureDay(u, 3), null, typeOf('Earned Leave', 2), 'Trip to Madurai', { status: 'cancelled', cancelNote: 'Cancelled by the applicant' }); }
  { const u = pick(9), d = futureDay(u, 10); if (d) leave(u, d, workingBetween(u, d, addDays(d, 10))[2] || d, typeOf('Earned Leave', 2), 'Vacation with family', { ...approved, cancelRequest: { reason: 'Trip postponed, will apply again later', at: new Date() } }); }
  { const u = pick(10); if (todayFree(u)) leave(u, today, null, typeOf('Casual Leave'), 'Mother unwell — taking her to the doctor', approved); }

  // Morning permission = come in late, evening permission = leave early.
  { const u = pick(2), r = shift(u); permission(u, pastDay(u, 0.12), r.shiftStart, fromMin(toMin(r.shiftStart) + 90), 'Bank work in the morning', approved); }
  { const u = pick(3), r = shift(u); permission(u, pastDay(u, 0.6), fromMin(toMin(r.shiftEnd) - 120), r.shiftEnd, 'Parent–teacher meeting at school', approved); }
  { const u = pick(4), r = shift(u); permission(u, futureDay(u, 1), r.shiftStart, fromMin(toMin(r.shiftStart) + 120), 'Vehicle service appointment'); }
  { const u = pick(11), r = shift(u); if (todayFree(u)) permission(u, today, fromMin(toMin(r.shiftEnd) - 90), r.shiftEnd, 'Electricity board visit at home', approved); }
  { const u = pick(6), r = shift(u); permission(u, pastDay(u, 0.9), fromMin(toMin(r.shiftEnd) - 120), r.shiftEnd, 'Shopping for a family function', { status: 'rejected', ...decider, decisionNote: 'Month-end closing that evening' }); }

  // Week-off changes: take a weekday off and work the week's usual off day instead.
  const swapper = team.find((u, i) => i >= 7 && (rulesOf(u).weeklyOff || []).length === 1) || team.find((u) => (rulesOf(u).weeklyOff || []).length === 1);
  if (swapper) {
    const off = rulesOf(swapper).weeklyOff[0];
    const swap = (mon, status, reason) => {
      const work = Array.from({ length: 7 }, (_, i) => addDays(mon, i)).find((d) => dow(d) === off);
      const day = [2, 3, 1].map((i) => addDays(mon, i)).find((d) => usualWorking(swapper, d) && claim(swapper, d));
      if (work && day && !holidayFor(swapper, work)) reqs.push({ userId: swapper._id, kind: 'weekoff', from: day, to: day, workDate: work, days: 0, reason, ...status });
    };
    swap(addDays(weekStart(today), -14), approved, 'Housewarming at home — I will work my week-off instead');
    swap(weekStart(addDays(today, 7)), { status: 'pending' }, 'Cousin’s engagement — I can cover my week-off instead');
  }

  // ---------- The admin's own requests (My attendance → My requests / Other requests) ----------
  const forgotOut = new Set(); // person|date: checked in and forgot to check out, no request yet
  const monthStart = monthBounds(month).from, yesterday = addDays(today, -1), lastEnd = addDays(monthStart, -1);
  if (me) {
    const ok = { status: 'approved', ...mdDecides };
    const no = (note) => ({ status: 'rejected', ...mdDecides, decisionNote: note });
    const r = shift(me);
    // This month: two days of leave in a row, and a morning permission ahead (waiting).
    const sick = dayBetween(me, monthStart, yesterday, 0.15);
    if (sick) {
      leave(me, sick, null, typeOf('Sick Leave', 1), 'Fever and body pain', ok);
      const next = workingBetween(me, addDays(sick, 1), yesterday)[0];
      if (next && claim(me, next)) leave(me, next, null, typeOf('Emergency Leave', 2), 'Family emergency at home', ok);
    }
    permission(me, futureDay(me, 1), r.shiftStart, fromMin(toMin(r.shiftStart) + 120), 'Bank work in the morning');
    // Last month: approved and rejected leave and permissions.
    leave(me, dayBetween(me, start, lastEnd, 0.88), null, typeOf('Casual Leave'), 'Personal leave — kids’ health issues', ok);
    permission(me, dayBetween(me, start, lastEnd, 0.82), r.shiftStart, fromMin(toMin(r.shiftStart) + 120), 'Bank work', ok);
    permission(me, dayBetween(me, start, lastEnd, 0.74), fromMin(toMin(r.shiftEnd) - 90), r.shiftEnd, 'Karthigai Deepam pooja at home', ok);
    permission(me, dayBetween(me, start, lastEnd, 0.66), fromMin(toMin(r.shiftEnd) - 150), fromMin(toMin(r.shiftEnd) - 30), 'Need to leave early for a family visit', no('Stock audit that evening — please pick another day'));
    leave(me, dayBetween(me, start, lastEnd, 0.5), null, typeOf('Sick Leave', 1), 'Health check-up at the hospital', ok);
    leave(me, dayBetween(me, start, lastEnd, 0.38), null, typeOf('Sick Leave', 1), 'Not feeling well', no('Client review meeting that day — please take it next week'));
    // A recent day with a check-in and no check-out: what an attendance request is for. In this month when it has a past working day:
    // last month's payroll is finalised here, and a request for a finalised month is refused. Else (the first days of a month) the last days of the month before.
    const recentFrom = addDays(today, -9);
    const open = dayBetween(me, recentFrom > monthStart ? recentFrom : monthStart, yesterday, 0.5) || dayBetween(me, recentFrom, yesterday, 0.5);
    if (open) forgotOut.add(key(me._id, open));
  }

  // ---------- Attendance requests from customer sites ----------
  const site = (u, date, type, hm, s, status) => {
    if (!u || !date) return null;
    const at = atIST(date, hm);
    const m = Math.round(distanceM(office, s));
    const doc = {
      userId: u._id, kind: 'attendance', from: date, to: date, days: 0, reason: type === 'in' ? 'Installation at the customer site from the morning' : 'Finished the service call at the customer site',
      site: { type, at, place: s.place, phone: s.phone, lat: s.lat, lng: s.lng, accuracy: 9 + (m % 12), distanceM: m, officeName: office.name, outside: true },
      ...status,
    };
    reqs.push(doc);
    return doc;
  };
  /** A whole day at a customer's site, sent afterwards: check-in and check-out in one request. */
  const siteDay = (u, date, inHm, outHm, s, c, reason, status) => {
    if (!u || !date) return;
    const m = Math.round(distanceM(office, s));
    reqs.push({
      userId: u._id, kind: 'attendance', from: date, to: date, days: 0, reason,
      site: {
        type: 'both', at: atIST(date, inHm), outAt: atIST(date, outHm), customerId: c?._id, place: c ? [c.name, c.city].filter(Boolean).join(', ') : s.place,
        phone: c?.phone || s.phone, lat: s.lat, lng: s.lng, accuracy: 9 + (m % 12), distanceM: m, officeName: office.name, outside: true,
      },
      ...status,
    });
  };
  const siteFolk = [users.tech, users.tech2].filter((u) => u && team.some((p) => String(p._id) === String(u._id)));
  while (siteFolk.length < 3 && team.length > siteFolk.length) {
    const next = team.find((p) => !siteFolk.some((x) => String(x._id) === String(p._id)) && !taken.get(String(p._id))?.has(today));
    if (!next) break;
    siteFolk.push(next);
  }
  const [s0, s1, s2] = siteFolk;
  const recent = (u) => workingBetween(u, start, addDays(today, -1)).reverse().find((d) => claim(u, d)) || null;
  const lateEnough = (hm) => nowMin >= toMin(hm) + 5;
  // Two approved site check-ins today (or on the last working day when it is too early).
  for (const [i, u] of [s0, s1].entries()) {
    if (!u) continue;
    const hm = fromMin(toMin(rulesOf(u).shiftStart) - 10 + i * 25);
    const day = lateEnough(hm) && todayFree(u) ? today : recent(u);
    site(u, day, 'in', hm, SITES[i], approved);
  }
  // A check-out at a site on a past day, one waiting for approval and one rejected.
  if (s0) { const d = pastDay(s0, 0.35); if (d) site(s0, d, 'out', fromMin(toMin(rulesOf(s0).shiftEnd) - 15), SITES[3], approved); }
  if (s2) {
    const hm = fromMin(toMin(rulesOf(s2).shiftStart) + 5);
    site(s2, lateEnough(hm) && todayFree(s2) ? today : recent(s2), 'in', hm, SITES[2], { status: 'pending' });
    site(s2, pastDay(s2, 0.15), 'in', fromMin(toMin(rulesOf(s2).shiftStart) + 20), SITES[4], { status: 'rejected', ...decider, decisionNote: 'Please check in at the office first, then go to the site' });
  }
  // A second site check-in waiting for approval: someone else who went straight to a customer's warehouse.
  const s3 = team.find((p) => !siteFolk.some((x) => String(x._id) === String(p._id)) && !taken.get(String(p._id))?.has(today));
  if (s3) {
    const hm = fromMin(toMin(rulesOf(s3).shiftStart) + 15);
    site(s3, lateEnough(hm) && todayFree(s3) ? today : recent(s3), 'in', hm, SITES[5], { status: 'pending' });
  }

  // Whole days at a customer's site sent afterwards: the admin's (approved by the sales manager) and a technician's (waiting).
  if (me) {
    const r = shift(me);
    siteDay(me, dayBetween(me, monthStart, yesterday, 0.6) || dayBetween(me, start, lastEnd, 0.95), fromMin(toMin(r.shiftStart) + 5), fromMin(toMin(r.shiftEnd) - 10), SITES[1], nearby[0],
      'Forgot to check in and out — whole day at the customer site for the camera installation', { status: 'approved', ...mdDecides });
  }
  if (s1) {
    const r = shift(s1);
    siteDay(s1, recent(s1), fromMin(toMin(r.shiftStart) - 5), fromMin(toMin(r.shiftEnd) + 20), SITES[3], nearby[1], 'At the customer site all day for the DVR replacement — forgot to check in and out', { status: 'pending' });
  }

  // When each request was sent (a day or so before its date; site punches right away, whole days
  // that evening) and decided (a few hours later), never after now.
  const nowMs = Date.now();
  reqs.forEach((r, i) => {
    const sent = r.kind === 'attendance'
      ? (r.site.outAt || r.site.at).getTime() + 60e3 * (r.site.outAt ? 40 + (i * 23) % 120 : 2 + (i % 9))
      : atIST(addDays(r.from, -1 - (i % 3)), fromMin(8 * 60 + ((i * 97) % 760))).getTime();
    r.createdAt = new Date(Math.min(sent, nowMs - 60e3));
    if (r.decidedBy) {
      const sentMs = r.createdAt.getTime();
      r.decidedAt = new Date(Math.max(sentMs + 60e3, Math.min(sentMs + 60e3 * (15 + ((i * 53) % 300)), nowMs - 60e3)));
    }
  });

  // Insert what is not already there (same person, kind and reason — on a later run the dates may differ).
  const ids = people.map((p) => p._id);
  const existing = await LeaveRequest.find({ tenantId: tid, userId: { $in: ids } }).select('userId kind reason').setOptions({ withDeleted: true });
  const have = new Set(existing.map((r) => key(r.userId, r.kind, r.reason)));
  const fresh = reqs.filter((r) => !have.has(key(r.userId, r.kind, r.reason)));
  if (fresh.length) await LeaveRequest.insertMany(fresh.map((r) => ({ ...r, tenantId: tid })));

  // ---------- Special leave given by the company ----------
  const grants = [];
  const busy = new Set([...taken.values()].flatMap((set) => [...set]));
  // On the first days of a month the window is the month before, and nearly every day in it holds somebody's request: take the 9th free day, else the last free one, else any working day.
  const open = workingBetween(people[0], start, addDays(today, -1));
  const free = open.filter((d) => !busy.has(d));
  const everyoneDay = free[8] ?? free[free.length - 1] ?? open[open.length - 1];
  if (everyoneDay) grants.push({ kind: 'leave', from: everyoneDay, to: everyoneDay, reason: 'Office annual day — a day off for everyone', everyone: true, userIds: people.map((p) => p._id) });
  const chosen = [pick(1), pick(4), pick(7)].filter((u, i, a) => a.findIndex((x) => String(x._id) === String(u._id)) === i);
  const chosenDays = workingBetween(chosen[0], addDays(today, -12), addDays(today, -1)).filter((d) => d !== everyoneDay && chosen.every((u) => usualWorking(u, d)));
  const chosenDay = chosenDays.find((d) => !busy.has(d)) ?? chosenDays[0];
  if (chosenDay) grants.push({ kind: 'permission', from: chosenDay, to: chosenDay, fromTime: '16:30', toTime: settings.shiftEnd, reason: 'Leave early — worked late for the product launch', everyone: false, userIds: chosen.map((u) => u._id) });
  const grantHave = new Set((await CompanyLeave.find({ tenantId: tid }).select('reason').setOptions({ withDeleted: true })).map((g) => g.reason));
  const freshGrants = grants.filter((g) => !grantHave.has(g.reason));
  if (freshGrants.length) await CompanyLeave.insertMany(freshGrants.map((g) => ({ ...g, tenantId: tid, createdBy: ctx.userId, createdByName: ctx.userName || 'Admin' })));

  // ---------- Punches ----------
  // Built from what is saved (seeded or real), so punches never contradict a request or a grant.
  const saved = await LeaveRequest.find({
    tenantId: tid, userId: { $in: ids }, status: { $in: ['approved', 'pending'] },
    $or: [{ from: { $lte: today }, to: { $gte: start } }, { kind: 'weekoff', workDate: { $gte: start, $lte: today } }],
  });
  const activeGrants = await CompanyLeave.find({ tenantId: tid, status: 'active', from: { $lte: today }, to: { $gte: start } });
  const byUser = (u) => saved.filter((r) => r.status === 'approved' && String(r.userId) === String(u._id));
  const grantsOf = (u) => activeGrants.filter((g) => g.userIds.some((x) => String(x) === String(u._id)));
  const ops = [];
  for (const [ui, u] of people.entries()) {
    const rules = rulesOf(u);
    const home = officeOf(u);
    const mine = byUser(u);
    const myGrants = grantsOf(u);
    const lateAfter = lateAfterMin(rules);
    const startMin = toMin(rules.shiftStart), endMin = toMin(rules.shiftEnd);
    for (let d = start, di = 0; d <= today; d = addDays(d, 1), di++) {
      if (joinOf(u) && d < joinOf(u)) continue;
      const swapOff = mine.some((r) => r.kind === 'weekoff' && r.from === d);
      const swapWork = mine.some((r) => r.kind === 'weekoff' && r.workDate === d);
      const weekOff = swapOff || ((rules.weeklyOff || []).includes(dow(d)) && !swapWork);
      if (weekOff || holidayFor(u, d)) continue;
      if (myGrants.some((g) => g.kind === 'leave' && g.from <= d && g.to >= d)) continue;
      const full = mine.find((r) => r.kind === 'leave' && !r.half && r.from <= d && r.to >= d);
      if (full) continue;
      const half = mine.find((r) => r.kind === 'leave' && r.half && r.from === d);
      const morning = mine.find((r) => r.kind === 'permission' && r.from === d && (r.slot || permissionSlot(rules, r.fromTime)) === 'morning');
      const evening = mine.find((r) => r.kind === 'permission' && r.from === d && (r.slot || permissionSlot(rules, r.fromTime)) === 'evening');
      const earlyGrant = myGrants.find((g) => g.kind === 'permission' && g.from <= d && g.to >= d);
      const siteIn = mine.find((r) => r.kind === 'attendance' && r.from === d && r.site.type !== 'out');
      const siteOut = mine.find((r) => r.kind === 'attendance' && r.from === d && r.site.type !== 'in');
      const forgot = forgotOut.has(key(u._id, d));
      const pendingSite = saved.some((r) => r.kind === 'attendance' && r.status === 'pending' && String(r.userId) === String(u._id) && r.from === d);
      if (pendingSite) continue; // waiting for approval: no punch yet

      const r = noise(ui + 1, di + 1);
      const isToday = d === today;
      if (!isToday && r < 0.05 && !siteIn && !siteOut && !swapWork && !forgot) continue; // absent
      let inMin = r > 0.9 ? lateAfter + 4 + Math.floor(noise(ui, di) * 38) : startMin - 25 + Math.floor(noise(di, ui) * (25 + Number(rules.graceMinutes || 0)));
      if (half?.half === 'first') inMin = toMin('13:30') + Math.floor(noise(ui, di + 1) * 20);
      if (morning) inMin = toMin(morning.toTime) - 10 + Math.floor(noise(ui, di + 2) * 15);
      if (siteIn) inMin = toMin(istHM(siteIn.site.at));
      if (isToday && (nowMin < inMin || (r < 0.2 && !siteIn && u !== me))) continue; // not in yet today (the demo admin is, once the shift has begun)

      let outMin = endMin - 5 + Math.floor(noise(ui + 3, di) * 45);
      if (half?.half === 'second') outMin = toMin('13:15') + Math.floor(noise(ui, di + 4) * 20);
      if (evening) outMin = toMin(evening.fromTime) + Math.floor(noise(ui, di + 5) * 10);
      if (earlyGrant) outMin = toMin(earlyGrant.fromTime) + 5 + Math.floor(noise(ui, di + 6) * 20);
      if (r > 0.05 && r < 0.075 && !half && !evening) outMin = inMin + 180 + Math.floor(noise(ui, di + 7) * 40); // left early: half day

      const punch = (m) => {
        const dLat = (noise(m, ui) - 0.5) * 0.0014, dLng = (noise(ui, m) - 0.5) * 0.0014;
        const p = { lat: home.lat + dLat, lng: home.lng + dLng };
        return { at: atIST(d, fromMin(m)), ...p, accuracy: 8 + Math.floor(noise(m, di) * 25), distanceM: Math.round(distanceM(home, p)), officeName: home.name, outside: false, by: 'self' };
      };
      const fromSite = (req, out = false) => ({
        at: out && req.site.type === 'both' ? req.site.outAt : req.site.at, lat: req.site.lat, lng: req.site.lng, accuracy: req.site.accuracy, distanceM: req.site.distanceM, officeName: req.site.officeName,
        outside: true, by: 'request', place: req.site.place, requestId: req._id,
      });
      const doc = { tenantId: tid, userId: u._id, date: d, checkIn: siteIn ? fromSite(siteIn) : punch(inMin), ...lateInfo(rules, fromMin(inMin)) };
      const lastOut = d !== today || nowMin > outMin + 5;
      if (siteOut) doc.checkOut = fromSite(siteOut, true);
      else if (lastOut && d !== today && !forgot && !(r > 0.075 && r < 0.085)) doc.checkOut = punch(Math.max(outMin, inMin + 30)); // a few days without a check-out
      ops.push({ updateOne: { filter: { tenantId: tid, userId: u._id, date: d }, update: { $setOnInsert: doc }, upsert: true } });
    }
  }
  let inserted = 0;
  for (let i = 0; i < ops.length; i += 500) inserted += (await Attendance.bulkWrite(ops.slice(i, i + 500), { ordered: false })).upsertedCount || 0;
  return { attendance: inserted, requests: fresh.length, grants: freshGrants.length };
}
