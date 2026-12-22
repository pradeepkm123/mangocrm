import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { computeSlip, ptFor, PAY_DEFAULTS } from '../src/modules/hr/payroll.service.js';
import { dayStatus, summarise, ATT_DEFAULTS } from '../src/modules/hr/calendar.js';
import { localDate } from '../src/services/helpers.js';
import { lastSaturdays } from '../src/modules/holidays/service.js';

useTestApp();

const V = '/api/v1';
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const prevMonth = (() => { const [y, m] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); })();
const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const monthDates = (month) => Array.from({ length: daysIn(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
/** Weekdays (Mon–Sat; Sunday is the default week-off) of last month. */
const prevWorking = monthDates(prevMonth).filter((d) => dow(d) !== 0);
/** Future Mon–Sat dates (next week onward). */
const futureWorking = Array.from({ length: 30 }, (_, i) => addDays(today, i + 7)).filter((d) => dow(d) !== 0);
const OFFICE = { name: 'HQ', lat: 13.0604, lng: 80.2496, radius: 200 };

async function setOffice(org, extra = {}) {
  const r = await api.put(`${V}/attendance/settings`).set(org.auth).send({ offices: [OFFICE], geofence: 'flag', selfie: 'optional', ...extra });
  expect(r.status).toBe(200);
  return r.body.data;
}
const register = async (who, q) => api.get(`${V}/attendance/register`).query(q).set(who.auth);

// ---------------------------------------------------------------------------------------------
describe('payroll calculation (pure)', () => {
  const structure = { basic: 2000000, hra: 800000, allowances: 1200000, gross: 4000000, pfEnabled: true, pfCapped: true, esiEnabled: true, ptEnabled: true, tds: 100000 };

  it('prorates for loss of pay, caps PF, skips ESI above the limit and applies PT, TDS and adjustments', () => {
    const s = computeSlip({ structure, daysInMonth: 30, unpaidDays: 3, rules: PAY_DEFAULTS, adjustments: [{ kind: 'bonus', amount: 50000, reason: 'Diwali' }, { kind: 'advance_recovery', amount: 250000, reason: 'Advance' }] });
    expect(s.paidDays).toBe(27);
    expect(s.earned).toBe(3600000); // 90% of ₹40,000
    const by = Object.fromEntries(s.deductions.map((d) => [d.key, d.amount]));
    expect(by.pf).toBe(180000); // 12% of the ₹15,000 ceiling
    expect(by.esi).toBeUndefined(); // gross ₹40,000 is above the ₹21,000 ESI limit
    // Default PT is the Tamil Nadu half-year slab: ₹36,000 × 6 is above ₹75,000 → ₹1,250 ÷ 6 = ₹208 a month.
    expect(by.pt).toBe(20800);
    expect(by.tds).toBe(100000);
    expect(by.advance_recovery).toBe(250000);
    expect(s.additions).toBe(50000);
    expect(s.net).toBe(3600000 + 50000 - 550800);
  });

  it('charges ESI (rounded up) under the limit and PF on uncapped basic', () => {
    const s = computeSlip({ structure: { basic: 900000, hra: 360000, allowances: 540000, gross: 1800000, pfEnabled: true, pfCapped: false, esiEnabled: true, ptEnabled: false, tds: 0 }, daysInMonth: 31, unpaidDays: 0, rules: PAY_DEFAULTS });
    const by = Object.fromEntries(s.deductions.map((d) => [d.key, d.amount]));
    expect(by.pf).toBe(108000);
    expect(by.esi).toBe(13500); // 0.75% of ₹18,000 = ₹135
    expect(s.net).toBe(1800000 - 121500);
  });

  it('picks the professional tax slab', () => {
    const slabs = [{ upTo: 1500000, amount: 0 }, { upTo: null, amount: 20000 }, { upTo: 2000000, amount: 15000 }];
    expect(ptFor(1000000, slabs)).toBe(0);
    expect(ptFor(1800000, slabs)).toBe(15000);
    expect(ptFor(5000000, slabs)).toBe(20000);
  });
});

describe('day status rules (pure)', () => {
  const settings = { ...ATT_DEFAULTS, shiftStart: '09:30', graceMinutes: 15, halfDayHours: 4, weeklyOff: [0] };
  const punch = (date, inT, outT) => ({
    checkIn: { at: new Date(`${date}T${inT}:00+05:30`) },
    ...(outT ? { checkOut: { at: new Date(`${date}T${outT}:00+05:30`) } } : {}),
    late: inT > '09:45', lateMinutes: 0,
  });
  const past = '2026-03-10'; // a Tuesday
  const ref = '2026-03-20';

  it('holiday wins over leave, half day under the threshold, absent otherwise', () => {
    const leave = { kind: 'leave', status: 'approved', from: past, to: past, leaveType: 'Casual Leave', paid: true };
    expect(dayStatus({ date: past, today: ref, settings, leaves: [leave], holidays: [{ name: 'Festival', isHoliday: true }] }).code).toBe('holiday');
    expect(dayStatus({ date: past, today: ref, settings, leaves: [leave] })).toMatchObject({ code: 'leave', leave: 1, paidLeave: 1 });
    expect(dayStatus({ date: past, today: ref, settings, rec: punch(past, '09:20', '12:00') })).toMatchObject({ code: 'half', present: 0.5, absent: 0.5 });
    expect(dayStatus({ date: past, today: ref, settings })).toMatchObject({ code: 'absent', absent: 1 });
    expect(dayStatus({ date: '2026-03-25', today: ref, settings }).code).toBe('future');
  });

  it('morning permission cancels the late mark; work on a week-off is extra, not present', () => {
    const lateIn = { ...punch(past, '10:30', '18:40'), late: true, lateMinutes: 60 };
    expect(dayStatus({ date: past, today: ref, settings, rec: lateIn }).late).toBe(true);
    const perm = { kind: 'permission', status: 'approved', from: past, to: past, fromTime: '09:30', toTime: '10:30' };
    expect(dayStatus({ date: past, today: ref, settings, rec: lateIn, leaves: [perm] }).late).toBe(false);
    const sunday = '2026-03-15';
    const s = dayStatus({ date: sunday, today: ref, settings, rec: punch(sunday, '10:00', '14:00') });
    expect(s).toMatchObject({ code: 'present', extra: true, present: 0, off: 'weekoff' });
    const sum = summarise([s, dayStatus({ date: past, today: ref, settings })], ref);
    expect(sum).toMatchObject({ weekOffs: 1, extraDays: 1, absent: 1, present: 0, pct: 0, lopDays: 1 });
  });

  it('unpaid half-day leave without work is half leave plus half absent', () => {
    const half = { kind: 'leave', status: 'approved', from: past, to: past, half: 'first', leaveType: 'Unpaid Leave', paid: false };
    expect(dayStatus({ date: past, today: ref, settings, leaves: [half] })).toMatchObject({ code: 'leave_half', leave: 0.5, unpaidLeave: 0.5, absent: 0.5 });
  });
});

// ---------------------------------------------------------------------------------------------
describe('attendance check-in and settings', () => {
  let org;
  beforeAll(async () => { org = await newOrg('Attend'); });

  it('lets everyone read settings but only managers change them', async () => {
    const staff = await addMember(org, 'staff');
    expect((await api.get(`${V}/attendance/settings`).set(staff.auth)).status).toBe(200);
    expect((await api.put(`${V}/attendance/settings`).set(staff.auth).send({ graceMinutes: 30 })).status).toBe(403);
    const s = await setOffice(org, { shiftStart: '09:30', shiftEnd: '18:30', graceMinutes: 10 });
    expect(s.offices[0]).toMatchObject({ name: 'HQ', radius: 200 });
    expect(s.offices[0].id).toBeTruthy();
    expect(s.graceMinutes).toBe(10);
    const bad = await api.put(`${V}/attendance/settings`).set(org.auth).send({ shiftStart: '18:00', shiftEnd: '09:00' });
    expect(bad.status).toBe(400);
  });

  it('checks in at the office once, flags punches outside the radius, then checks out', async () => {
    await setOffice(org);
    const a = await addMember(org, 'sales_executive');
    const inside = await api.post(`${V}/attendance/check-in`).set(a.auth).send({ lat: 13.0605, lng: 80.2497, accuracy: 12 });
    expect(inside.status).toBe(201);
    expect(inside.body.data.checkIn).toMatchObject({ outside: false, officeName: 'HQ' });
    expect(inside.body.data.checkIn.distanceM).toBeLessThan(50);
    expect((await api.post(`${V}/attendance/check-in`).set(a.auth).send({ lat: 13.0605, lng: 80.2497 })).status).toBe(409);
    const out = await api.post(`${V}/attendance/check-out`).set(a.auth).send({ lat: 13.0604, lng: 80.2496, accuracy: 10 });
    expect(out.status).toBe(200);
    expect(out.body.data.checkOut.time).toMatch(/^\d{2}:\d{2}$/);
    expect((await api.post(`${V}/attendance/check-out`).set(a.auth).send({ lat: 13.0604, lng: 80.2496 })).status).toBe(409);

    const b = await addMember(org, 'technician');
    expect((await api.post(`${V}/attendance/check-out`).set(b.auth).send({})).status).toBe(400); // not checked in
    const far = await api.post(`${V}/attendance/check-in`).set(b.auth).send({ lat: 13.09, lng: 80.27, accuracy: 20 });
    expect(far.status).toBe(201);
    expect(far.body.data.checkIn.outside).toBe(true);
    expect(far.body.data.checkIn.distanceM).toBeGreaterThan(3000);
  });

  it('saves an outside check-in and check-out with no approval and tells HR and the Super Admin', async () => {
    const o = await newOrg('Outside'); // the trial plan allows five people per organization
    await setOffice(o); // "Allow and flag"
    const hr = await addMember(o, 'hr');
    const staff = await addMember(o, 'sales_executive');
    const mate = await addMember(o, 'technician');
    const outside = (who) => api.get(`${V}/notifications`).set(who.auth)
      .then((r) => r.body.data.items.filter((n) => n.type === 'attendance.outside'));

    // At the office: saved, and no one is told.
    const near = await api.post(`${V}/attendance/check-in`).set(mate.auth).send({ lat: 13.0605, lng: 80.2497 });
    expect(near.status).toBe(201);
    expect(await outside(hr)).toHaveLength(0);
    expect(await outside(o)).toHaveLength(0);

    // About 4 km away: the punch itself, not a request to approve.
    const inn = await api.post(`${V}/attendance/check-in`).set(staff.auth).send({ lat: 13.09, lng: 80.27, accuracy: 20 });
    expect(inn.status).toBe(201);
    expect(inn.body.data.checkIn).toMatchObject({ outside: true, officeName: 'HQ' });
    expect(inn.body.data.siteRequests ?? []).toHaveLength(0);
    for (const who of [hr, o]) {
      const [n] = await outside(who);
      expect(n.title).toMatch(/^sales_executive \d+ checked in outside the office$/);
      expect(n.body).toMatch(/^\d+\.\d km from HQ at \d{1,2}:\d{2} (am|pm)$/);
      expect(n.link).toBe('/attendance?tab=overview');
    }
    // The person who punched and other staff are not told.
    expect(await outside(staff)).toHaveLength(0);
    expect(await outside(mate)).toHaveLength(0);

    const out = await api.post(`${V}/attendance/check-out`).set(staff.auth).send({ lat: 13.09, lng: 80.27 });
    expect(out.status).toBe(200);
    expect(out.body.data.checkOut.outside).toBe(true);
    for (const who of [hr, o]) {
      const titles = (await outside(who)).map((n) => n.title);
      expect(titles).toHaveLength(2);
      expect(titles.some((t) => /checked out outside the office$/.test(t))).toBe(true);
    }
    expect(await outside(mate)).toHaveLength(0);

    // HR's own outside punch tells the Super Admin, not HR.
    expect((await api.post(`${V}/attendance/check-in`).set(hr.auth).send({ lat: 13.09, lng: 80.27 })).status).toBe(201);
    expect(await outside(hr)).toHaveLength(2);
    expect((await outside(o)).some((n) => /^hr \d+ checked in/.test(n.title))).toBe(true);
  });

  it('blocks outside punches in block mode and requires location when an office is set', async () => {
    await setOffice(org, { geofence: 'block' });
    const c = await addMember(org, 'technician');
    const far = await api.post(`${V}/attendance/check-in`).set(c.auth).send({ lat: 13.2, lng: 80.3 });
    expect(far.status).toBe(400);
    expect(far.body.error.code).toBe('OUTSIDE_OFFICE');
    expect(far.body.error.details.radius).toBe(200);
    expect((await api.post(`${V}/attendance/check-in`).set(c.auth).send({})).status).toBe(400);
    expect((await api.post(`${V}/attendance/check-in`).set(c.auth).send({ lat: 13.2 })).status).toBe(422);
  });

  it('requires a selfie uploaded for attendance when the setting says so', async () => {
    const o = await newOrg('Selfie'); // the trial plan allows five people per organization
    await setOffice(o, { selfie: 'required' });
    const d = await addMember(o, 'staff');
    const at = { lat: 13.0604, lng: 80.2496, accuracy: 5 };
    expect((await api.post(`${V}/attendance/check-in`).set(d.auth).send(at)).status).toBe(400);
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const wrong = await api.post(`${V}/files`).set(d.auth).field('purpose', 'service.photo').attach('file', PNG, { filename: 's.png', contentType: 'image/png' });
    expect((await api.post(`${V}/attendance/check-in`).set(d.auth).send({ ...at, selfieId: wrong.body.data.id })).status).toBe(400);
    const selfie = await api.post(`${V}/files`).set(d.auth).field('purpose', 'attendance.selfie').attach('file', PNG, { filename: 's.png', contentType: 'image/png' });
    const ok = await api.post(`${V}/attendance/check-in`).set(d.auth).send({ ...at, selfieId: selfie.body.data.id });
    expect(ok.status).toBe(201);
    expect(ok.body.data.selfies).toHaveLength(1);
    const reg = await register(d, { month: today.slice(0, 7) });
    expect(reg.body.data.days.find((x) => x.date === today).checkIn.selfie.url).toContain('/raw?');
  });

  it('is gated by the attendance plan feature while holidays are not', async () => {
    const o = await newOrg('NoAttendance');
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: o.user.tenantId }, { $set: { plan: 'starter' } }).setOptions({ crossTenant: true });
    const login = await api.post(`${V}/auth/login`).send({ email: o.email, password: 'Passw0rd!' });
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    const res = await api.get(`${V}/attendance/today`).set(auth);
    expect(res.status).toBe(402);
    expect((await api.get(`${V}/payroll/my`).set(auth)).status).toBe(402);
    expect((await api.get(`${V}/holidays`).set(auth)).status).toBe(200);
    expect((await api.get(`${V}/birthdays`).set(auth)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------
describe('register, corrections and team views', () => {
  let org, leader, mate, other, sales;
  beforeAll(async () => {
    org = await newOrg('Register');
    leader = await addMember(org, 'team_leader');
    mate = await addMember(org, 'sales_executive', { managerId: leader.id });
    other = await addMember(org, 'sales_executive');
    sales = await addMember(org, 'staff');
  });

  it('builds the month from punches, approved leave, holidays and week-offs', async () => {
    const [hol, leaveDay, lateDay, halfDay] = prevWorking.slice(1, 5);
    expect((await api.post(`${V}/holidays`).set(org.auth).send({ date: hol, name: 'Local festival', kind: 'festival', isHoliday: true })).status).toBe(201);
    const lv = await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Sick Leave', from: leaveDay, reason: 'Fever and cold' });
    expect(lv.status).toBe(201);
    expect(lv.body.data).toMatchObject({ status: 'pending', days: 1, paid: true });
    expect((await api.post(`${V}/leave/${lv.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);
    const late = await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: mate.id, date: lateDay, checkIn: '10:20', checkOut: '18:45', reason: 'Biometric was down' });
    expect(late.status).toBe(200);
    expect(late.body.data).toMatchObject({ code: 'present', late: true, in: '10:20', out: '18:45' });
    const half = await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: mate.id, date: halfDay, checkIn: '09:15', checkOut: '12:30', reason: 'Forgot to punch' });
    expect(half.body.data.code).toBe('half');

    const reg = await register(mate, { month: prevMonth });
    expect(reg.status).toBe(200);
    const code = (d) => reg.body.data.days.find((x) => x.date === d).code;
    expect(code(hol)).toBe('holiday');
    expect(code(leaveDay)).toBe('leave');
    expect(code(lateDay)).toBe('present');
    expect(code(halfDay)).toBe('half');
    const sunday = monthDates(prevMonth).find((d) => dow(d) === 0);
    expect(code(sunday)).toBe('weekoff');
    const s = reg.body.data.summary;
    expect(s).toMatchObject({ holidays: 1, late: 1, halfDays: 1, paidLeave: 1, present: 1.5 });
    expect(s.absent).toBe(prevWorking.length - 4 + 0.5); // working days minus holiday, leave, present and half day, plus the half-day's absent half
    expect(reg.body.data.days.find((x) => x.date === lateDay).corrections[0].reason).toBe('Biometric was down');

    const { AuditLog } = await import('../src/models/index.js');
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'attendance.correct' }).setOptions({ crossTenant: true })).toBe(2);
    const notes = await api.get(`${V}/notifications`).set(mate.auth);
    expect(notes.body.data.items.some((n) => n.type === 'attendance.corrected')).toBe(true);
  });

  it('refuses corrections without permission, a reason, or for future days', async () => {
    const d = prevWorking[6];
    expect((await api.post(`${V}/attendance/corrections`).set(leader.auth).send({ userId: mate.id, date: d, status: 'present', reason: 'Was on site' })).status).toBe(403);
    expect((await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: mate.id, date: d, status: 'present' })).status).toBe(422);
    expect((await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: mate.id, date: addDays(today, 2), status: 'present', reason: 'Advance marking' })).status).toBe(400);
    expect((await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: mate.id, date: d, checkOut: '18:00', reason: 'No check-in yet' })).status).toBe(400);
    const marked = await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: mate.id, date: d, status: 'present', reason: 'On customer site all day' });
    expect(marked.body.data).toMatchObject({ code: 'present', override: { status: 'present', reason: 'On customer site all day' } });
  });

  it('scopes team views: leaders see their reports, others need permission', async () => {
    const team = await api.get(`${V}/attendance/team`).query({ month: prevMonth }).set(leader.auth);
    expect(team.status).toBe(200);
    const ids = team.body.data.rows.map((r) => r.user.id);
    expect(ids).toEqual(expect.arrayContaining([leader.id, mate.id]));
    expect(ids).not.toContain(other.id);
    expect(team.body.data.rankings.mostLate[0]).toMatchObject({ user: { id: mate.id }, value: 1 });
    expect((await register(leader, { month: prevMonth, userId: mate.id })).status).toBe(200);
    expect((await register(leader, { month: prevMonth, userId: other.id })).status).toBe(404);
    expect((await register(other, { month: prevMonth, userId: mate.id })).status).toBe(403);
    expect((await api.get(`${V}/attendance/board`).set(sales.auth)).status).toBe(403);
    const board = await api.get(`${V}/attendance/board`).set(leader.auth);
    expect(board.status).toBe(200);
    expect(board.body.data.counts.total).toBe(2);
    expect((await api.get(`${V}/attendance/overview`).set(leader.auth)).status).toBe(403);
    const ov = await api.get(`${V}/attendance/overview`).query({ month: prevMonth }).set(org.auth);
    expect(ov.status).toBe(200);
    expect(ov.body.data.staff).toBe(5);
    expect(ov.body.data.daily).toHaveLength(daysIn(prevMonth));
    expect(ov.body.data.totals.late).toBe(1);
    const csv = await api.get(`${V}/attendance/team/export`).query({ month: prevMonth }).set(org.auth);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Attendance %');
  });

  it('keeps registers and corrections inside the tenant', async () => {
    const b = await newOrg('RegisterOther');
    expect((await register(b, { month: prevMonth, userId: mate.id })).status).toBe(404);
    expect((await api.post(`${V}/attendance/corrections`).set(b.auth).send({ userId: mate.id, date: prevWorking[0], status: 'absent', reason: 'Cross tenant' })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe('leave and permission workflow', () => {
  let org, leader, mate, other;
  beforeAll(async () => {
    org = await newOrg('Leave');
    leader = await addMember(org, 'team_leader');
    mate = await addMember(org, 'sales_executive', { managerId: leader.id });
    other = await addMember(org, 'technician');
  });

  it('notifies the Super Admin, shows the request to the team leader, and lets only HR or the Super Admin decide', async () => {
    const r = await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[0], to: futureWorking[1], reason: 'Family function' });
    expect(r.status).toBe(201);
    expect(r.body.data.days).toBe(2);
    const adminNotes = await api.get(`${V}/notifications`).set(org.auth);
    expect(adminNotes.body.data.items.some((n) => n.type === 'leave.request')).toBe(true);
    // The team leader no longer decides leave: no request to decide in the bell.
    const leaderNotes = await api.get(`${V}/notifications`).set(leader.auth);
    expect(leaderNotes.body.data.items.some((n) => n.type === 'leave.request')).toBe(false);
    expect((await api.post(`${V}/leave/${r.body.data.id}/decide`).set(mate.auth).send({ status: 'approved' })).status).toBe(403); // no leave.approve
    // The leader still sees the team's request, without the approve buttons.
    const waiting = await api.get(`${V}/leave`).query({ scope: 'team', status: 'waiting' }).set(leader.auth);
    expect(waiting.body.data.find((x) => x.id === r.body.data.id).canDecide).toBe(false);
    expect((await api.post(`${V}/leave/${r.body.data.id}/decide`).set(leader.auth).send({ status: 'approved' })).status).toBe(403);
    const ok = await api.post(`${V}/leave/${r.body.data.id}/decide`).set(org.auth).send({ status: 'approved', note: 'Enjoy' });
    expect(ok.body.data.status).toBe('approved');
    expect((await api.post(`${V}/leave/${r.body.data.id}/decide`).set(org.auth).send({ status: 'rejected' })).status).toBe(409);
    const notes = await api.get(`${V}/notifications`).set(mate.auth);
    expect(notes.body.data.items.some((n) => n.type === 'leave.approved')).toBe(true);
    const clash = await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Sick Leave', from: futureWorking[1], reason: 'Overlap test' });
    expect(clash.status).toBe(409);
    expect(clash.body.error.details.clash.id).toBe(r.body.data.id);
  });

  it('cancels pending at once and approved only after approval', async () => {
    const p = (await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[5], reason: 'Bank work' })).body.data;
    expect((await api.post(`${V}/leave/${p.id}/cancel`).set(leader.auth).send({})).status).toBe(403);
    expect((await api.post(`${V}/leave/${p.id}/cancel`).set(mate.auth).send({})).body.data.status).toBe('cancelled');

    const a = (await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[7], half: 'second', reason: 'Doctor visit' })).body.data;
    expect(a.days).toBe(0.5);
    await api.post(`${V}/leave/${a.id}/decide`).set(org.auth).send({ status: 'approved' });
    expect((await api.post(`${V}/leave/${a.id}/cancel`).set(mate.auth).send({})).status).toBe(400); // reason needed
    const asked = await api.post(`${V}/leave/${a.id}/cancel`).set(mate.auth).send({ reason: 'Appointment moved' });
    expect(asked.body.data).toMatchObject({ status: 'approved', cancelRequest: { reason: 'Appointment moved' } });
    expect((await api.post(`${V}/leave/${a.id}/cancel`).set(mate.auth).send({ reason: 'again' })).status).toBe(409);
    expect((await api.post(`${V}/leave/${a.id}/cancel-decide`).set(leader.auth).send({ approve: true })).status).toBe(403);
    const done = await api.post(`${V}/leave/${a.id}/cancel-decide`).set(org.auth).send({ approve: true });
    expect(done.body.data.status).toBe('cancelled');
    expect((await api.post(`${V}/leave/${a.id}/cancel-decide`).set(org.auth).send({ approve: true })).status).toBe(409);
  });

  it('handles short permissions and their limits', async () => {
    const d = futureWorking[10];
    const p = await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'permission', date: d, fromTime: '09:30', toTime: '11:00', reason: 'Bank work' });
    expect(p.status).toBe(201);
    expect((await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'permission', date: d, fromTime: '10:30', toTime: '11:30', reason: 'Overlap' })).status).toBe(409);
    expect((await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'permission', date: d, fromTime: '13:00', toTime: '18:00', reason: 'Too long' })).status).toBe(400);
    expect((await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'permission', date: d, fromTime: '11:00', toTime: '10:00', reason: 'Backwards' })).status).toBe(400);
    expect((await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Vacation', from: d, reason: 'Unknown type' })).status).toBe(400);
  });

  it('leaves deciding to HR and the Super Admin, even for the leader’s own leave', async () => {
    const o = (await api.post(`${V}/leave`).set(other.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[3], reason: 'Personal' })).body.data;
    expect((await api.post(`${V}/leave/${o.id}/decide`).set(leader.auth).send({ status: 'approved' })).status).toBe(403);
    const own = (await api.post(`${V}/leave`).set(leader.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[4], reason: 'Personal' })).body.data;
    expect((await api.post(`${V}/leave/${own.id}/decide`).set(leader.auth).send({ status: 'approved' })).status).toBe(403);
    const rej = await api.post(`${V}/leave/${o.id}/decide`).set(org.auth).send({ status: 'rejected', note: 'Busy week' });
    expect(rej.body.data).toMatchObject({ status: 'rejected', decisionNote: 'Busy week' });
    const notes = await api.get(`${V}/notifications`).set(other.auth);
    expect(notes.body.data.items.some((n) => n.type === 'leave.rejected')).toBe(true);
    const b = await newOrg('LeaveOther');
    expect((await api.post(`${V}/leave/${own.id}/decide`).set(b.auth).send({ status: 'approved' })).status).toBe(404);
    expect((await api.get(`${V}/leave`).query({ scope: 'mine' }).set(mate.auth)).body.data.every((x) => x.mine)).toBe(true);
  });

  it('gives company leave to everyone, shows it in the register and cancels it for all', async () => {
    const day = prevWorking[8];
    const staff = await addMember(org, 'staff');
    expect((await api.post(`${V}/company-leave`).set(staff.auth).send({ kind: 'leave', from: day, reason: 'Festival', everyone: true })).status).toBe(403);
    const g = await api.post(`${V}/company-leave`).set(org.auth).send({ kind: 'leave', from: day, reason: 'Office anniversary', everyone: true });
    expect(g.status).toBe(201);
    expect(g.body.data.count).toBe(5);
    const reg = async () => (await register(staff, { month: prevMonth })).body.data.days.find((x) => x.date === day);
    expect((await reg()).code).toBe('company_leave');
    const list = await api.get(`${V}/company-leave`).query({ year: Number(day.slice(0, 4)) }).set(org.auth);
    expect(list.body.data.items[0].people).toHaveLength(5);
    const one = await api.post(`${V}/company-leave/${g.body.data.grant.id}/cancel`).set(org.auth).send({ userIds: [staff.id] });
    expect(one.body.data).toMatchObject({ cancelled: 1, status: 'active' });
    expect((await reg()).code).toBe('absent');
    const all = await api.post(`${V}/company-leave/${g.body.data.grant.id}/cancel`).set(org.auth).send({});
    expect(all.body.data).toMatchObject({ cancelled: 4, status: 'cancelled' });
    const b = await newOrg('CompanyOther');
    expect((await api.post(`${V}/company-leave`).set(org.auth).send({ kind: 'leave', from: day, reason: 'Wrong people', everyone: false, userIds: [b.user.id] })).status).toBe(400);
    expect((await api.post(`${V}/company-leave/${g.body.data.grant.id}/cancel`).set(b.auth).send({})).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
describe('holidays and birthdays', () => {
  let org, staff;
  beforeAll(async () => { org = await newOrg('Holidays'); staff = await addMember(org, 'staff'); });

  it('lets managers maintain the list and everyone read it', async () => {
    const y = Number(today.slice(0, 4));
    const date = `${y}-12-25`;
    expect((await api.post(`${V}/holidays`).set(staff.auth).send({ date, name: 'Christmas', kind: 'festival', isHoliday: true })).status).toBe(403);
    const h = await api.post(`${V}/holidays`).set(org.auth).send({ date, name: 'Christmas', kind: 'festival', isHoliday: true, greeting: 'Merry Christmas!' });
    expect(h.status).toBe(201);
    expect((await api.post(`${V}/holidays`).set(org.auth).send({ date, name: 'christmas', kind: 'festival', isHoliday: true })).status).toBe(409);
    const list = await api.get(`${V}/holidays`).query({ year: y }).set(staff.auth);
    expect(list.body.data.items.map((x) => x.name)).toContain('Christmas');
    const upd = await api.patch(`${V}/holidays/${h.body.data.id}`).set(org.auth).send({ date, name: 'Christmas Day', kind: 'festival', isHoliday: true });
    expect(upd.body.data.name).toBe('Christmas Day');
    const copy = await api.post(`${V}/holidays/copy`).set(org.auth).send({ from: y, to: y + 1 });
    expect(copy.body.data.copied).toBe(1);
    expect((await api.post(`${V}/holidays/copy`).set(org.auth).send({ from: y, to: y + 1 })).body.data.copied).toBe(0);
    const b = await newOrg('HolidaysOther');
    expect((await api.patch(`${V}/holidays/${h.body.data.id}`).set(b.auth).send({ date, name: 'Hijack', kind: 'festival', isHoliday: true })).status).toBe(404);
    expect((await api.delete(`${V}/holidays/${h.body.data.id}`).set(b.auth)).status).toBe(404);
    expect((await api.delete(`${V}/holidays/${h.body.data.id}`).set(org.auth)).status).toBe(204);
  });

  it('finds the last Saturday of every month', () => {
    expect(lastSaturdays(2026)).toEqual(['2026-01-31', '2026-02-28', '2026-03-28', '2026-04-25', '2026-05-30', '2026-06-27', '2026-07-25', '2026-08-29', '2026-09-26', '2026-10-31', '2026-11-28', '2026-12-26']);
    for (const y of [2027, 2028]) {
      for (const d of lastSaturdays(y)) {
        expect(dow(d)).toBe(6);
        expect(addDays(d, 7).slice(0, 7)).not.toBe(d.slice(0, 7)); // no later Saturday in the month
      }
    }
  });

  it('makes every last Saturday an office holiday from today on, editable like any day, and copies them onto next year’s last Saturdays', async () => {
    const o = await newOrg('LastSaturday');
    const s = await addMember(o, 'staff');
    const y = Number(today.slice(0, 4));
    const next = lastSaturdays(y + 1);
    const add = (who, body) => api.post(`${V}/holidays/last-saturdays`).set(who.auth).send(body);
    expect((await add(s, { year: y + 1 })).status).toBe(403);
    expect((await add(o, { year: y - 1 })).status).toBe(400);

    // A day that is already an office holiday stays as it is.
    expect((await api.post(`${V}/holidays`).set(o.auth).send({ date: next[2], name: 'Company Day', kind: 'special', isHoliday: true })).status).toBe(201);
    const r = await add(o, { year: y + 1 });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ added: 11, skipped: 1 });
    expect(r.body.data.dates).toEqual(next.filter((d) => d !== next[2]));
    expect((await add(o, { year: y + 1 })).body.data).toMatchObject({ added: 0, skipped: 12 });
    // This year: only today on, so earlier months' attendance and payroll stay as they were.
    expect((await add(o, { year: y })).body.data.dates).toEqual(lastSaturdays(y).filter((d) => d >= today));

    // The register shows it as a holiday, by name, for the staff.
    const reg = await register(s, { month: next[0].slice(0, 7) });
    expect(reg.body.data.days.find((d) => d.date === next[0])).toMatchObject({ code: 'holiday', off: 'holiday', holiday: 'Last Saturday holiday' });
    const list = (await api.get(`${V}/holidays`).query({ year: y + 1 }).set(s.auth)).body.data.items;
    const jan = list.find((h) => h.date === next[0]);
    expect(jan).toMatchObject({ name: 'Last Saturday holiday', isHoliday: true, kind: 'special', repeat: 'last-saturday' });

    // Moved to the Friday: an ordinary edit.
    const fri = addDays(next[0], -1);
    expect((await api.patch(`${V}/holidays/${jan.id}`).set(o.auth).send({ date: fri, name: jan.name, kind: jan.kind, isHoliday: true })).status).toBe(200);
    const moved = (await register(s, { month: next[0].slice(0, 7) })).body.data.days;
    expect(moved.find((d) => d.date === fri).code).toBe('holiday');
    expect(moved.find((d) => d.date === next[0]).code).not.toBe('holiday');

    // Copying the year puts the days on the next year's last Saturdays, not the same dates.
    const copy = await api.post(`${V}/holidays/copy`).set(o.auth).send({ from: y + 1, to: y + 2 });
    expect(copy.body.data.copied).toBe(13); // Company Day + 12 last Saturdays
    const after = (await api.get(`${V}/holidays`).query({ year: y + 2 }).set(o.auth)).body.data.items;
    expect(after.filter((h) => h.repeat === 'last-saturday').map((h) => h.date)).toEqual(lastSaturdays(y + 2));
    expect((await api.post(`${V}/holidays/copy`).set(o.auth).send({ from: y + 1, to: y + 2 })).body.data.copied).toBe(0);
  });

  it('shows today’s birthdays from the HR profile without the birth year', async () => {
    expect((await api.put(`${V}/birthdays/me`).set(staff.auth).send({ dob: addDays(today, 3) })).status).toBe(400); // future
    const dob = `1994-${today.slice(5)}`;
    const set = await api.put(`${V}/birthdays/me`).set(staff.auth).send({ dob: dob.endsWith('02-29') ? '1996-02-29' : dob });
    expect(set.status).toBe(200);
    const bd = await api.get(`${V}/birthdays`).set(org.auth);
    const mine = bd.body.data.todayList.find((x) => x.user.id === staff.id);
    if (!today.endsWith('02-29')) expect(mine).toBeTruthy();
    expect(JSON.stringify(bd.body.data)).not.toContain('1994-');
    expect((await api.put(`${V}/birthdays/${staff.id}`).set(staff.auth).send({ dob: '1990-01-01' })).status).toBe(403);
    expect((await api.put(`${V}/birthdays/${staff.id}`).set(org.auth).send({ dob: '1990-01-01' })).status).toBe(200);
    expect((await api.get(`${V}/birthdays/me`).set(staff.auth)).body.data.dob).toBe('1990-01-01');
  });
});

// ---------------------------------------------------------------------------------------------
describe('payroll, slips and advances', () => {
  let org, emp, peer, b;
  const presentDays = prevWorking.slice(0, 3);
  beforeAll(async () => {
    org = await newOrg('Payroll');
    emp = await addMember(org, 'staff');
    peer = await addMember(org, 'staff');
    b = await newOrg('PayrollOther');
  });

  it('stores salary structures with the bank account encrypted and masked', async () => {
    const body = {
      employeeCode: 'E-7', joinDate: '2024-04-01', dob: '1991-08-20',
      salary: { basic: 15000, hra: 6000, allowances: 9000, pfEnabled: true, pfCapped: true, esiEnabled: true, ptEnabled: true, tds: 0 },
      bank: { accountName: 'Test Person', bankName: 'State Bank of India', accountNumber: '123456789012', ifsc: 'sbin0000812', branch: 'Anna Salai', upi: 'test@okaxis' },
    };
    expect((await api.put(`${V}/payroll/employees/${emp.id}`).set(emp.auth).send(body)).status).toBe(403);
    expect((await api.put(`${V}/payroll/employees/${emp.id}`).set(org.auth).send({ ...body, bank: { ...body.bank, ifsc: 'BAD' } })).status).toBe(422);
    const r = await api.put(`${V}/payroll/employees/${emp.id}`).set(org.auth).send(body);
    expect(r.status).toBe(200);
    expect(r.body.data.profile.salary).toMatchObject({ basic: 1500000, hra: 600000, allowances: 900000, gross: 3000000 });
    expect(r.body.data.profile.bank).toMatchObject({ accountMasked: 'XXXX9012', ifsc: 'SBIN0000812' });
    expect(JSON.stringify(r.body)).not.toContain('123456789012');
    const { HrProfile } = await import('../src/modules/hr/models.js');
    const raw = await HrProfile.findOne({ tenantId: org.user.tenantId, userId: emp.id }).select('+bank.accountEnc').lean().setOptions({ crossTenant: true });
    expect(raw.bank.accountEnc).toBeTruthy();
    expect(raw.bank.accountEnc).not.toContain('123456789012');
    // Keeping the stored number when it is omitted.
    const keep = await api.put(`${V}/payroll/employees/${emp.id}`).set(org.auth).send({ bank: { accountName: 'Test Person', bankName: 'SBI', ifsc: 'SBIN0000812' } });
    expect(keep.body.data.profile.bank.accountMasked).toBe('XXXX9012');
    const list = await api.get(`${V}/payroll/employees`).set(org.auth);
    expect(list.body.data.find((x) => x.user.id === emp.id).profile.employeeCode).toBe('E-7');
    expect((await api.put(`${V}/payroll/employees/${emp.id}`).set(b.auth).send(body)).status).toBe(400);
  });

  it('runs the month from attendance with adjustments and advance recoveries', async () => {
    for (const d of presentDays) {
      expect((await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: emp.id, date: d, checkIn: '09:20', checkOut: '18:40', reason: 'Seeding present days' })).status).toBe(200);
    }
    expect((await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: emp.id, month: prevMonth, kind: 'bonus', amount: 1000, reason: 'Festival bonus' })).status).toBe(201);
    expect((await api.post(`${V}/advances`).set(emp.auth).send({ userId: emp.id, amount: 6000, givenOn: `${prevMonth}-02`, perMonth: 2500, startMonth: prevMonth })).status).toBe(403);
    expect((await api.post(`${V}/advances`).set(org.auth).send({ userId: emp.id, amount: 6000, givenOn: `${prevMonth}-02`, perMonth: 7000, startMonth: prevMonth })).status).toBe(422);
    const adv = await api.post(`${V}/advances`).set(org.auth).send({ userId: emp.id, amount: 6000, givenOn: `${prevMonth}-02`, perMonth: 2500, startMonth: prevMonth, note: 'Medical' });
    expect(adv.status).toBe(201);

    const run = await api.post(`${V}/payroll/runs`).set(org.auth).send({ month: prevMonth });
    expect(run.status).toBe(200);
    expect(run.body.data.run.status).toBe('draft');
    expect(run.body.data.missing.map((m) => m.id)).toEqual(expect.arrayContaining([peer.id]));
    const slipRow = run.body.data.slips.find((s) => s.userId === emp.id);
    const days = daysIn(prevMonth);
    const absent = prevWorking.length - presentDays.length;
    expect(slipRow.attendance).toMatchObject({ daysInMonth: days, present: 3, absent, lopDays: absent, paidDays: days - absent });
    const expected = computeSlip({
      structure: { basic: 1500000, hra: 600000, allowances: 900000, gross: 3000000, pfEnabled: true, pfCapped: true, esiEnabled: true, ptEnabled: true, tds: 0 },
      daysInMonth: days, unpaidDays: absent, rules: PAY_DEFAULTS,
      adjustments: [{ kind: 'bonus', amount: 100000, reason: 'x' }, { kind: 'advance_recovery', amount: 250000, reason: 'y' }],
    });
    expect(slipRow.earned).toBe(expected.earned);
    expect(slipRow.net).toBe(expected.net);
    expect(slipRow.earned).toBe(Math.round(1500000 * (days - absent) / days) + Math.round(600000 * (days - absent) / days) + Math.round(900000 * (days - absent) / days));

    const adj = await api.get(`${V}/payroll/adjustments`).query({ month: prevMonth }).set(org.auth);
    expect(adj.body.data.filter((a) => a.kind === 'advance_recovery').map((a) => a.amount)).toEqual([250000]);
    // Recomputing is idempotent; pausing the advance drops its recovery from the draft month.
    await api.post(`${V}/payroll/runs`).set(org.auth).send({ month: prevMonth });
    expect((await api.get(`${V}/payroll/adjustments`).query({ month: prevMonth }).set(org.auth)).body.data.filter((a) => a.kind === 'advance_recovery')).toHaveLength(1);
    await api.patch(`${V}/advances/${adv.body.data.id}`).set(org.auth).send({ status: 'paused' });
    await api.post(`${V}/payroll/runs`).set(org.auth).send({ month: prevMonth });
    expect((await api.get(`${V}/payroll/adjustments`).query({ month: prevMonth }).set(org.auth)).body.data.filter((a) => a.kind === 'advance_recovery')).toHaveLength(0);
    await api.patch(`${V}/advances/${adv.body.data.id}`).set(org.auth).send({ status: 'active' });
    const again = await api.post(`${V}/payroll/runs`).set(org.auth).send({ month: prevMonth });
    expect(again.body.data.slips.find((s) => s.userId === emp.id).net).toBe(expected.net);
    const recovery = (await api.get(`${V}/payroll/adjustments`).query({ month: prevMonth }).set(org.auth)).body.data.find((a) => a.kind === 'advance_recovery');
    expect((await api.delete(`${V}/payroll/adjustments/${recovery.id}`).set(org.auth)).status).toBe(400);

    const advs = await api.get(`${V}/advances`).set(org.auth);
    expect(advs.body.data.items[0]).toMatchObject({ amount: 600000, scheduled: 250000, recovered: 0, outstanding: 350000 });
    expect(advs.body.data.balances[0]).toMatchObject({ user: { id: emp.id }, outstanding: 350000 });
    expect((await api.post(`${V}/payroll/runs`).set(org.auth).send({ month: '2099-01' })).status).toBe(400);
  });

  it('hides drafts from staff, then finalises, locks the month and notifies', async () => {
    const run = (await api.get(`${V}/payroll/runs/${prevMonth}`).set(org.auth)).body.data;
    const slipId = run.slips.find((s) => s.userId === emp.id).id;
    expect((await api.get(`${V}/payroll/my`).set(emp.auth)).body.data.slips).toHaveLength(0);
    expect((await api.get(`${V}/payroll/slips/${slipId}`).set(emp.auth)).status).toBe(404);
    expect((await api.post(`${V}/payroll/runs/${prevMonth}/notify`).set(org.auth)).status).toBe(409); // not finalised

    const fin = await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(org.auth);
    expect(fin.status).toBe(200);
    expect(fin.body.data.run.status).toBe('finalised');
    expect((await api.post(`${V}/payroll/runs`).set(org.auth).send({ month: prevMonth })).status).toBe(409);
    expect((await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: emp.id, month: prevMonth, kind: 'deduction', amount: 100, reason: 'Late fine' })).status).toBe(409);
    expect((await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: emp.id, date: prevWorking[10], status: 'present', reason: 'After lock' })).status).toBe(409);

    const sent = await api.post(`${V}/payroll/runs/${prevMonth}/notify`).set(org.auth);
    expect(sent.status).toBe(200);
    expect(sent.body.data).toMatchObject({ notified: 1, email: { delivered: false, reason: 'SMTP_NOT_CONFIGURED' } });
    const notes = await api.get(`${V}/notifications`).set(emp.auth);
    expect(notes.body.data.items.some((n) => n.type === 'payroll.slip')).toBe(true);

    const my = await api.get(`${V}/payroll/my`).set(emp.auth);
    expect(my.body.data.slips).toHaveLength(1);
    expect(my.body.data.profile.bank.accountMasked).toBe('XXXX9012');
    const slip = await api.get(`${V}/payroll/slips/${slipId}`).set(emp.auth);
    expect(slip.status).toBe(200);
    expect(slip.body.data).toMatchObject({ status: 'finalised', bank: { accountMasked: 'XXXX9012' } });
    expect(JSON.stringify(slip.body.data)).not.toContain('123456789012');
    expect((await api.get(`${V}/payroll/slips/${slipId}`).set(peer.auth)).status).toBe(404);
    expect((await api.get(`${V}/payroll/slips/${slipId}`).set(b.auth)).status).toBe(404);
    expect((await api.get(`${V}/payroll/runs`).set(emp.auth)).status).toBe(403);
    expect((await api.get(`${V}/payroll/runs/${prevMonth}/bank-csv`).set(emp.auth)).status).toBe(403);

    const bank = await api.get(`${V}/payroll/runs/${prevMonth}/bank-csv`).set(org.auth);
    expect(bank.headers['content-type']).toContain('text/csv');
    expect(bank.text).toContain('123456789012');
    const { AuditLog } = await import('../src/models/index.js');
    expect(await AuditLog.exists({ tenantId: org.user.tenantId, action: 'payroll.export' }).setOptions({ crossTenant: true })).toBeTruthy();

    const advs = await api.get(`${V}/advances`).set(org.auth);
    expect(advs.body.data.items[0]).toMatchObject({ recovered: 250000, scheduled: 0, outstanding: 350000 });
    expect((await api.delete(`${V}/advances/${advs.body.data.items[0].id}`).set(org.auth)).status).toBe(409);
    expect((await api.get(`${V}/advances/my`).set(emp.auth)).body.data.outstanding).toBe(350000);
    expect((await api.get(`${V}/advances`).set(emp.auth)).status).toBe(403);
    expect((await api.patch(`${V}/advances/${advs.body.data.items[0].id}`).set(b.auth).send({ status: 'paused' })).status).toBe(404);

    const reopened = await api.post(`${V}/payroll/runs/${prevMonth}/reopen`).set(org.auth);
    expect(reopened.body.data.run.status).toBe('draft');
    expect((await api.get(`${V}/payroll/my`).set(emp.auth)).body.data.slips).toHaveLength(0);
  });

  it('keeps deduction rates editable by payroll managers only', async () => {
    expect((await api.get(`${V}/payroll/settings`).set(emp.auth)).status).toBe(403);
    const s = await api.put(`${V}/payroll/settings`).set(org.auth).send({ esiLimit: 25000, ptSlabs: [{ upTo: null, amount: 200 }, { upTo: 15000, amount: 0 }] });
    expect(s.status).toBe(200);
    expect(s.body.data.esiLimit).toBe(2500000);
    expect(s.body.data.ptSlabs).toEqual([{ upTo: 1500000, amount: 0 }, { upTo: null, amount: 20000 }]);
    expect((await api.put(`${V}/payroll/settings`).set(org.auth).send({ ptSlabs: [{ upTo: null, amount: 1 }, { upTo: null, amount: 2 }] })).status).toBe(400);
  });
});
