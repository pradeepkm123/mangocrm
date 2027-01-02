import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const monthOf = (d) => d.slice(0, 7);
const prevMonth = (() => { const [y, m] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); })();
const prevDates = (() => { const out = []; for (let d = `${prevMonth}-01`; monthOf(d) === prevMonth; d = addDays(d, 1)) out.push(d); return out; })();
const OFFICE = { name: 'HQ', lat: 13.0604, lng: 80.2496, radius: 200 };
const SITE = { lat: 13.0418, lng: 80.2341, accuracy: 13 }; // about 3 km from the office

async function setOffice(org, extra = {}) {
  const r = await api.put(`${V}/attendance/settings`).set(org.auth).send({ offices: [OFFICE], geofence: 'flag', ...extra });
  expect(r.status).toBe(200);
}
const register = (who, q) => api.get(`${V}/attendance/register`).query(q).set(who.auth);
const dayOf = (res, date) => res.body.data.days.find((d) => d.date === date);
async function tenantOf(org) {
  const { User } = await import('../src/models/index.js');
  return (await User.findOne({ email: org.email }).setOptions({ crossTenant: true })).tenantId;
}

// ---------------------------------------------------------------------------------------------
describe('per-person shift rules', () => {
  let org, tech, leader;
  beforeAll(async () => {
    org = await newOrg('Rules');
    await setOffice(org);
    tech = await addMember(org, 'technician');
    leader = await addMember(org, 'team_leader');
  });

  it('only attendance managers set them, and the shift must end after it starts', async () => {
    expect((await api.put(`${V}/attendance/rules/${tech.id}`).set(leader.auth).send({ rules: { shiftStart: '11:00' } })).status).toBe(403);
    expect((await api.put(`${V}/attendance/rules/${tech.id}`).set(org.auth).send({ rules: { shiftStart: '20:00', shiftEnd: '19:00' } })).status).toBe(400);
    const other = await newOrg('RulesOther');
    expect((await api.put(`${V}/attendance/rules/${tech.id}`).set(other.auth).send({ rules: { shiftStart: '11:00' } })).status).toBe(400);
  });

  it('moves the late mark and the week-off for that person only, and clears back to the organization', async () => {
    const r = await api.put(`${V}/attendance/rules/${tech.id}`).set(org.auth).send({ rules: { shiftStart: '11:00', shiftEnd: '19:00', graceMinutes: 0, weeklyOff: [3] } });
    expect(r.status).toBe(200);
    expect(r.body.data.rules).toMatchObject({ shiftStart: '11:00', lateAfter: '11:00', weeklyOff: [3] });

    // 10:30 is late by the organization's 09:30 + 15 min, on time by the personal 11:00 shift.
    const day = prevDates.find((d) => ![0, 3].includes(dow(d)));
    const fixed = await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: tech.id, date: day, checkIn: '10:30', checkOut: '19:00', reason: 'Missed punch' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.data.late).toBe(false);
    const late = await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: leader.id, date: day, checkIn: '10:30', reason: 'Missed punch' });
    expect(late.body.data.late).toBe(true);

    const reg = await register(org, { month: prevMonth, userId: tech.id });
    expect(reg.body.data.rules).toMatchObject({ shiftStart: '11:00', shiftEnd: '19:00', lateAfter: '11:00' });
    expect(reg.body.data.personal).toMatchObject({ shiftStart: '11:00', weeklyOff: [3] });
    const wed = prevDates.find((d) => dow(d) === 3), sun = prevDates.find((d) => dow(d) === 0);
    expect(dayOf(reg, wed).code).toBe('weekoff');
    expect(dayOf(reg, sun).code).not.toBe('weekoff');
    const leaderReg = await register(org, { month: prevMonth, userId: leader.id });
    expect(dayOf(leaderReg, sun).code).toBe('weekoff');

    const mine = await api.get(`${V}/attendance/today`).set(tech.auth);
    expect(mine.body.data.rules.lateAfter).toBe('11:00');

    const cleared = await api.put(`${V}/attendance/rules/${tech.id}`).set(org.auth).send({ rules: null });
    expect(cleared.body.data.personal).toBeNull();
    const back = await register(org, { month: prevMonth, userId: tech.id });
    expect(back.body.data.personal).toBeNull();
    expect(dayOf(back, sun).code).toBe('weekoff');
  });
});

// ---------------------------------------------------------------------------------------------
describe('week-off change', () => {
  let org, member;
  beforeAll(async () => {
    org = await newOrg('Swap');
    member = await addMember(org, 'sales_executive');
  });
  // A Wednesday at least a week away whose Sunday is in the same month.
  const wed = Array.from({ length: 35 }, (_, i) => addDays(today, i + 7)).find((d) => dow(d) === 3 && monthOf(d) === monthOf(addDays(d, 4)));
  const sun = addDays(wed, 4);

  it('swaps a working day with the week-off of the same week once approved', async () => {
    expect((await api.post(`${V}/leave`).set(member.auth).send({ kind: 'weekoff', date: sun, reason: 'Wedding' })).status).toBe(400);
    expect((await api.post(`${V}/leave`).set(member.auth).send({ kind: 'weekoff', date: wed, workDate: addDays(sun, 7), reason: 'Wedding' })).status).toBe(400);
    const r = await api.post(`${V}/leave`).set(member.auth).send({ kind: 'weekoff', date: wed, reason: 'Family wedding' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ kind: 'weekoff', from: wed, workDate: sun, status: 'pending' });
    expect((await api.post(`${V}/leave`).set(member.auth).send({ kind: 'weekoff', date: addDays(wed, 1), reason: 'Again' })).status).toBe(409);

    const pending = await register(member, { month: monthOf(wed) });
    expect(dayOf(pending, wed).pending).toContain('weekoff');
    expect(dayOf(pending, sun).code).toBe('weekoff');

    expect((await api.post(`${V}/leave/${r.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);
    const reg = await register(member, { month: monthOf(wed) });
    expect(dayOf(reg, wed)).toMatchObject({ code: 'weekoff', swap: 'off' });
    expect(dayOf(reg, sun)).toMatchObject({ code: 'future', swap: 'work' });

    // Leave on the swapped working day counts one working day.
    const wd = await api.get(`${V}/leave/working-days`).query({ from: wed, to: sun }).set(member.auth);
    expect(wd.status).toBe(200);
    expect(wd.body.data.days).toBe(4); // Thu, Fri, Sat and the swapped Sunday
  });

  it('lets attendance managers apply on someone’s behalf, and delete a request', async () => {
    const leader = await addMember(org, 'team_leader');
    const day = addDays(wed, 1);
    expect((await api.post(`${V}/leave`).set(leader.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: day, reason: 'Sick', userId: member.id })).status).toBe(403);
    const r = await api.post(`${V}/leave`).set(org.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: day, half: 'second', reason: 'Doctor visit', userId: member.id });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ days: 0.5, half: 'second', appliedByName: expect.any(String) });
    expect(String(r.body.data.userId)).toBe(member.id);
    // The person is told, but not as a request to decide: that pop-up is for approvers only.
    const told = (await api.get(`${V}/notifications`).set(member.auth)).body.data.items;
    expect(told.find((n) => n.type === 'leave.applied_for_you')?.title).toMatch(/applied casual leave for you$/);
    expect(told.some((n) => n.type === 'leave.request')).toBe(false);
    const mine = await api.get(`${V}/leave`).set(member.auth);
    expect(mine.body.data.map((x) => x.id)).toContain(r.body.data.id);
    expect((await api.delete(`${V}/leave/${r.body.data.id}`).set(member.auth)).status).toBe(403);
    const other = await newOrg('SwapOther');
    expect((await api.delete(`${V}/leave/${r.body.data.id}`).set(other.auth)).status).toBe(404);
    expect((await api.delete(`${V}/leave/${r.body.data.id}`).set(org.auth)).status).toBe(204);
    expect((await api.get(`${V}/leave`).set(member.auth)).body.data.map((x) => x.id)).not.toContain(r.body.data.id);
  });

  it('marks morning and evening permissions', async () => {
    const day = addDays(wed, 2);
    const m = await api.post(`${V}/leave`).set(member.auth).send({ kind: 'permission', date: day, fromTime: '09:30', toTime: '11:00', reason: 'Bank work' });
    expect(m.body.data.slot).toBe('morning');
    const e = await api.post(`${V}/leave`).set(member.auth).send({ kind: 'permission', date: day, fromTime: '16:30', toTime: '18:30', reason: 'School meeting' });
    expect(e.body.data.slot).toBe('evening');
  });
});

// ---------------------------------------------------------------------------------------------
describe('attendance requests from outside the office', () => {
  let org, member, other;
  beforeAll(async () => {
    org = await newOrg('Site');
    await setOffice(org, { geofence: 'request' });
    member = await addMember(org, 'technician');
    other = await newOrg('SiteOther');
  });

  it('offers a request when outside, becomes a punch once approved and goes when deleted', async () => {
    const far = await api.post(`${V}/attendance/check-in`).set(member.auth).send({ ...SITE });
    expect(far.status).toBe(400);
    expect(far.body.error.code).toBe('OUTSIDE_OFFICE');
    expect(far.body.error.details.request).toBe(true);

    const near = await api.post(`${V}/attendance/requests`).set(member.auth).send({ type: 'in', lat: 13.0605, lng: 80.2497, accuracy: 10, place: 'Office gate', reason: 'Testing' });
    expect(near.status).toBe(400);
    const req = await api.post(`${V}/attendance/requests`).set(member.auth).send({ type: 'in', ...SITE, place: 'Lakshmi Traders, T. Nagar', phone: '9840021345', reason: 'Installation at the customer site' });
    expect(req.status).toBe(201);
    expect(req.body.data).toMatchObject({ kind: 'attendance', status: 'pending', site: { type: 'in', place: 'Lakshmi Traders, T. Nagar', officeName: 'HQ' } });
    expect(req.body.data.site.distanceM).toBeGreaterThan(2000);
    // The approver's request says where the person is and how far that is from the office.
    const asked = (await api.get(`${V}/notifications`).set(org.auth)).body.data.items.find((n) => n.type === 'leave.request');
    expect(asked.title).toMatch(/^Attendance request from technician \d+$/);
    expect(asked.body).toMatch(/ in \d\d:\d\d at Lakshmi Traders, T\. Nagar \(\d+\.\d km from HQ\) — Installation at the customer site$/);
    expect(asked.link).toBe('/attendance?tab=requests');
    expect((await api.post(`${V}/attendance/requests`).set(member.auth).send({ type: 'in', ...SITE, place: 'Again', reason: 'Again' })).status).toBe(409);

    const waiting = await api.get(`${V}/attendance/board`).set(org.auth);
    const mineOnBoard = waiting.body.data.people.find((p) => p.user.id === member.id);
    expect(mineOnBoard.site).toMatchObject({ status: 'pending', place: 'Lakshmi Traders, T. Nagar' });
    expect(waiting.body.data.counts.waiting).toBeGreaterThanOrEqual(1);
    expect(dayOf(await register(member, {}), today).pending).toContain('attendance');

    expect((await api.post(`${V}/leave/${req.body.data.id}/decide`).set(other.auth).send({ status: 'approved' })).status).toBe(404);
    const ok = await api.post(`${V}/leave/${req.body.data.id}/decide`).set(org.auth).send({ status: 'approved' });
    expect(ok.status).toBe(200);
    const t = await api.get(`${V}/attendance/today`).set(member.auth);
    expect(t.body.data.checkIn).toMatchObject({ by: 'request', place: 'Lakshmi Traders, T. Nagar', outside: true, requestId: req.body.data.id });
    expect(t.body.data.siteRequests[0]).toMatchObject({ status: 'approved', type: 'in' });
    const board = await api.get(`${V}/attendance/board`).set(org.auth);
    const p = board.body.data.people.find((x) => x.user.id === member.id);
    expect(['in', 'late']).toContain(p.group);
    expect(p.site).toMatchObject({ status: 'approved', place: 'Lakshmi Traders, T. Nagar' });
    expect(board.body.data.counts.site).toBeGreaterThanOrEqual(1);
    expect(dayOf(await register(member, {}), today).site).toMatchObject({ place: 'Lakshmi Traders, T. Nagar', in: true });

    expect((await api.post(`${V}/attendance/check-in`).set(member.auth).send({ lat: 13.0605, lng: 80.2497, accuracy: 10 })).status).toBe(409);
    expect((await api.post(`${V}/leave/${req.body.data.id}/cancel`).set(member.auth).send({ reason: 'Oops' })).status).toBe(409);

    expect((await api.delete(`${V}/leave/${req.body.data.id}`).set(org.auth)).status).toBe(204);
    const after = await api.get(`${V}/attendance/today`).set(member.auth);
    expect(after.body.data.checkIn).toBeNull();
  });

  it('needs an office set up and attendance.mark', async () => {
    const plain = await newOrg('SiteNoOffice');
    expect((await api.post(`${V}/attendance/requests`).set(plain.auth).send({ type: 'in', ...SITE, place: 'Somewhere', reason: 'Visit' })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe('attendance request form: a customer site, or a forgotten check-in or check-out', () => {
  let org, tech, staff, other, customer;
  const istNow = () => new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const fromMin = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  /** A working day (not a Sunday) about `n` days back. */
  const back = (n) => { let d = addDays(today, -n); while (dow(d) === 0) d = addDays(d, -1); return d; };
  const ask = (who, body) => api.post(`${V}/attendance/requests`).set(who.auth).send({ ...SITE, reason: 'Camera installation at the customer site', ...body });
  const decide = (id, status = 'approved') => api.post(`${V}/leave/${id}/decide`).set(org.auth).send({ status });

  beforeAll(async () => {
    org = await newOrg('SiteForm');
    await setOffice(org);
    tech = await addMember(org, 'technician');
    staff = await addMember(org, 'staff');
    other = await newOrg('SiteFormOther');
    const c = await api.post(`${V}/customers`).set(org.auth).send({ name: 'Aravind Stores', phone: '9884243797', city: 'Kumbakonam' });
    expect(c.status).toBe(201);
    customer = c.body.data;
  });

  it('sends a whole day with the customer from the CRM; approving makes both punches and deleting takes them away', async () => {
    const d = back(3);
    const r = await ask(tech, { date: d, checkIn: '10:05', checkOut: '18:45', customerId: customer.id });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ kind: 'attendance', status: 'pending', from: d, to: d });
    expect(r.body.data.site).toMatchObject({ type: 'both', time: '10:05', outTime: '18:45', place: 'Aravind Stores, Kumbakonam', phone: customer.phone, customerId: customer.id, officeName: 'HQ', outside: true });
    // The approver is told the day, both times, the customer and how far the pin is from the office.
    const asked = (await api.get(`${V}/notifications`).set(org.auth)).body.data.items.find((n) => n.type === 'leave.request' && n.body.includes('Aravind'));
    expect(asked.body).toMatch(/Attendance request \(check-in & check-out\) · .+ in 10:05, out 18:45 at Aravind Stores, Kumbakonam \(\d+\.\d km from HQ\) — Camera installation at the customer site$/);
    expect(dayOf(await register(tech, { month: monthOf(d) }), d).pending).toContain('attendance');
    // One request per punch and day.
    expect((await ask(tech, { date: d, checkIn: '10:00', place: 'Again' })).status).toBe(409);
    expect((await ask(tech, { date: d, checkOut: '19:00', place: 'Again' })).status).toBe(409);

    expect((await api.post(`${V}/leave/${r.body.data.id}/decide`).set(other.auth).send({ status: 'approved' })).status).toBe(404);
    expect((await decide(r.body.data.id)).status).toBe(200);
    const day = dayOf(await register(tech, { month: monthOf(d) }), d);
    expect(day).toMatchObject({ in: '10:05', out: '18:45', late: true, site: { place: 'Aravind Stores, Kumbakonam', in: true, out: true } });
    expect(day.checkIn).toMatchObject({ by: 'request', requestId: r.body.data.id });
    expect(day.checkOut).toMatchObject({ by: 'request', requestId: r.body.data.id });
    expect(day.corrections.at(-1).reason).toBe('Attendance request approved (check-in and check-out at Aravind Stores, Kumbakonam)');

    expect((await api.delete(`${V}/leave/${r.body.data.id}`).set(org.auth)).status).toBe(204);
    const gone = dayOf(await register(tech, { month: monthOf(d) }), d);
    expect(gone).toMatchObject({ in: null, out: null, site: null });
  });

  it('a forgotten check-out: only after the day’s check-in, never twice; a check-out alone needs a check-in', async () => {
    const d = back(5);
    expect((await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: tech.id, date: d, checkIn: '09:20', reason: 'Punch from the register' })).status).toBe(200);
    const early = await ask(tech, { date: d, checkOut: '09:00', place: 'Head office' });
    expect(early.status).toBe(400);
    expect(early.body.error.message).toBe('The check-out must be after your check-in at 9:20 am');
    const twice = await ask(tech, { date: d, checkIn: '09:10', place: 'Head office' });
    expect(twice.status).toBe(409);
    expect(twice.body.error.message).toBe('You have already checked in that day at 9:20 am. Fill only the check-out time.');

    // From the office itself: not outside.
    const r = await ask(tech, { date: d, checkOut: '18:30', place: 'Head office', lat: 13.0605, lng: 80.2497, accuracy: 10, reason: 'Forgot to check out' });
    expect(r.status).toBe(201);
    expect(r.body.data.site).toMatchObject({ type: 'out', time: '18:30', outTime: null, outside: false });
    expect((await ask(tech, { date: d, checkOut: '18:40', place: 'Head office' })).status).toBe(409);
    expect((await decide(r.body.data.id)).status).toBe(200);
    const day = dayOf(await register(tech, { month: monthOf(d) }), d);
    expect(day).toMatchObject({ in: '09:20', out: '18:30', outside: false });

    const none = await ask(tech, { date: back(7), checkOut: '18:00', place: 'Head office' });
    expect(none.status).toBe(400);
    expect(none.body.error.message).toBe('There is no check-in that day. Fill the check-in time too.');
  });

  it('checks the date, the times and the customer', async () => {
    expect((await ask(tech, { date: addDays(today, 1), checkIn: '09:30', place: 'Site' })).status).toBe(400);
    expect((await ask(tech, { date: addDays(today, -31), checkIn: '09:30', place: 'Site' })).status).toBe(400);
    expect((await ask(tech, { date: back(9), checkIn: '18:00', checkOut: '09:30', place: 'Site' })).status).toBe(400);
    expect((await ask(tech, { date: back(9), place: 'Site' })).status).toBe(422); // no time
    expect((await ask(tech, { date: back(9), checkIn: '09:30' })).status).toBe(422); // no customer or place
    expect((await ask(tech, { type: 'in', date: back(9), checkIn: '09:30', place: 'Site' })).status).toBe(422); // not both kinds
    expect((await ask(tech, { date: back(9), checkIn: '09:30', lat: undefined, lng: undefined, place: 'Site' })).status).toBe(422); // the pin
    const nowMin = toMin(istNow());
    if (nowMin < 23 * 60) expect((await ask(tech, { date: today, checkIn: fromMin(nowMin + 30), place: 'Site' })).status).toBe(400);
    // A customer of another organization, or picking customers without customers.view.
    const theirs = (await api.post(`${V}/customers`).set(other.auth).send({ name: 'Elsewhere Ltd', phone: '9876501234' })).body.data;
    expect((await ask(tech, { date: back(9), checkIn: '09:30', customerId: theirs.id })).status).toBe(400);
    expect((await ask(staff, { date: back(9), checkIn: '09:30', customerId: customer.id })).status).toBe(403);
    // Typing the place works for everyone, and the applicant can cancel while it waits.
    const typed = await ask(staff, { date: back(9), checkIn: '09:30', place: 'New customer site, Srirangam' });
    expect(typed.status).toBe(201);
    expect(typed.body.data.site).toMatchObject({ type: 'in', place: 'New customer site, Srirangam' });
    expect(typed.body.data.site.customerId).toBeUndefined();
    expect((await api.post(`${V}/leave/${typed.body.data.id}/cancel`).set(staff.auth).send({})).body.data.status).toBe('cancelled');
    // No office set up: still possible from the form, with no distance.
    const plain = await newOrg('SiteFormNoOffice');
    const free = await ask(plain, { date: back(9), checkIn: '09:30', checkOut: '18:00', place: 'Customer site' });
    expect(free.status).toBe(201);
    expect(free.body.data.site).toMatchObject({ type: 'both', outside: false });
    expect(free.body.data.site.officeName).toBeUndefined();
  });

  it('working at the office or from home needs no customer or place', async () => {
    // From home: the place says so, the pin shows how far from the office.
    const home = await ask(staff, { date: back(11), checkIn: '09:30', checkOut: '18:00', where: 'home', reason: 'Working from home on the release' });
    expect(home.status).toBe(201);
    expect(home.body.data.site).toMatchObject({ type: 'both', where: 'home', place: 'Home (work from home)', officeName: 'HQ', outside: true });
    const asked = (await api.get(`${V}/notifications`).set(org.auth)).body.data.items.find((n) => n.type === 'leave.request' && n.body.includes('Working from home'));
    expect(asked.body).toMatch(/at Home \(work from home\) \(\d+\.\d km from HQ\) — Working from home on the release$/);
    expect((await decide(home.body.data.id)).status).toBe(200);
    expect(dayOf(await register(staff, { month: monthOf(back(11)) }), back(11))).toMatchObject({ in: '09:30', out: '18:00', site: { place: 'Home (work from home)' } });

    // At the office (forgot to check in): the office it names, else the nearest.
    const office = await ask(staff, { date: back(13), checkIn: '09:40', where: 'office', place: 'HQ', lat: 13.0605, lng: 80.2497, accuracy: 10, reason: 'Forgot to check in' });
    expect(office.status).toBe(201);
    expect(office.body.data.site).toMatchObject({ where: 'office', place: 'HQ', outside: false });
    const named = await ask(tech, { date: back(13), checkIn: '09:40', where: 'office', place: 'Somewhere else', reason: 'Forgot to check in' });
    expect(named.body.data.site).toMatchObject({ where: 'office', place: 'HQ' });
    const noOffice = await newOrg('SiteFormNoOffice2');
    expect((await ask(noOffice, { date: back(11), checkIn: '09:30', where: 'office', reason: 'Forgot to check in' })).body.data.site).toMatchObject({ where: 'office', place: 'Office' });

    // A customer site or another place still needs it; a customer goes only with "Customer site".
    expect((await ask(tech, { date: back(15), checkIn: '09:30', where: 'customer' })).status).toBe(422);
    expect((await ask(tech, { date: back(15), checkIn: '09:30', where: 'other', place: 'X' })).status).toBe(422);
    expect((await ask(tech, { date: back(15), checkIn: '09:30', where: 'home', customerId: customer.id })).status).toBe(422);
    const site = await ask(tech, { date: back(15), checkIn: '09:30', where: 'customer', customerId: customer.id });
    expect(site.body.data.site).toMatchObject({ where: 'customer', place: 'Aravind Stores, Kumbakonam' });
    // Older apps send no `where`: a customer counts as a customer site, a typed place stays as typed.
    const old = await ask(staff, { date: back(15), checkIn: '09:30', place: 'Bank, Anna Salai', reason: 'Bank work for the office' });
    expect(old.status).toBe(201);
    expect(old.body.data.site.where).toBeUndefined();
    expect(old.body.data.site.place).toBe('Bank, Anna Salai');
  });

  it('the reason is optional on an attendance request, never on leave', async () => {
    for (const [n, reason] of [[17, undefined], [19, '   ']]) {
      const r = await ask(staff, { date: back(n), checkIn: '09:30', where: 'home', reason });
      expect(r.status).toBe(201);
      expect(r.body.data.reason).toBeUndefined();
    }
    const told = (await api.get(`${V}/notifications`).set(org.auth)).body.data.items.filter((x) => x.type === 'leave.request' && x.body.includes('Home (work from home)'));
    expect(told.length).toBeGreaterThan(0);
    for (const x of told) expect(x.body).not.toMatch(/— (undefined)?$/);
    // Leave, permission and week-off still need one.
    const leave = await api.post(`${V}/leave`).set(staff.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: addDays(today, 10) });
    expect(leave.status).toBe(422);
    expect(JSON.stringify(leave.body.error)).toContain('reason');
  });

  it('shows today’s whole-day request with both times on Today and the team board', async () => {
    const nowMin = toMin(istNow());
    if (nowMin < 120) return; // too early in the day for two past times
    const r = await ask(tech, { date: today, checkIn: fromMin(nowMin - 90), checkOut: fromMin(nowMin - 20), customerId: customer.id });
    expect(r.status).toBe(201);
    const t = await api.get(`${V}/attendance/today`).set(tech.auth);
    expect(t.body.data.siteRequests.at(-1)).toMatchObject({ type: 'both', time: fromMin(nowMin - 90), outTime: fromMin(nowMin - 20), status: 'pending', place: 'Aravind Stores, Kumbakonam' });
    const board = await api.get(`${V}/attendance/board`).set(org.auth);
    expect(board.body.data.people.find((p) => p.user.id === tech.id).site).toMatchObject({ status: 'pending', place: 'Aravind Stores, Kumbakonam', time: fromMin(nowMin - 90) });
  });
});

// ---------------------------------------------------------------------------------------------
describe('management overview, ranking and CSV', () => {
  let org, late, steady, leader;
  beforeAll(async () => {
    org = await newOrg('Overview');
    late = await addMember(org, 'sales_executive', { name: 'Late Larry' });
    steady = await addMember(org, 'technician', { name: 'Steady Sita' });
    leader = await addMember(org, 'team_leader');
    const days = prevDates.filter((d) => dow(d) !== 0).slice(0, 3);
    for (const d of days) {
      await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: late.id, date: d, checkIn: '10:20', reason: 'Backfill' });
      await api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId: steady.id, date: d, checkIn: '09:20', checkOut: '18:40', reason: 'Backfill' });
    }
  });

  it('computes totals, daily bars and rankings from the register', async () => {
    expect((await api.get(`${V}/attendance/overview`).set(leader.auth)).status).toBe(403);
    const r = await api.get(`${V}/attendance/overview`).query({ month: prevMonth }).set(org.auth);
    expect(r.status).toBe(200);
    const o = r.body.data;
    expect(o.daily).toHaveLength(prevDates.length);
    expect(o.totals.late).toBe(3);
    expect(o.totals.present).toBe(6);
    expect(o.totals.hours).toBeGreaterThan(25);
    expect(o.totals).toHaveProperty('morningPerms');
    expect(o.totals.hoursPerPresentDay).toBeGreaterThan(0);
    expect(o.rankings.mostLate[0].user.name).toBe('Late Larry');
    const first = prevDates.find((d) => dow(d) !== 0);
    expect(o.daily.find((d) => d.date === first)).toMatchObject({ present: 2, late: 1 });
    expect(o.daily.find((d) => dow(d.date) === 0)?.off).toBe(true);
    const row = o.rows.find((x) => x.user.name === 'Steady Sita');
    expect(row.user).toMatchObject({ role: expect.any(String) });
    expect(row.summary.avgIn).toBe('09:20');
  });

  it('sorts the CSV the way the table is sorted', async () => {
    const byLate = await api.get(`${V}/attendance/team/export`).query({ month: prevMonth, sort: 'late' }).set(org.auth);
    expect(byLate.status).toBe(200);
    const lines = byLate.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(lines[0]).toContain('Morning permissions');
    expect(lines[1]).toContain('Late Larry');
    const byHours = await api.get(`${V}/attendance/team/export`).query({ month: prevMonth, sort: 'hours' }).set(org.auth);
    expect(byHours.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/)[1]).toContain('Steady Sita');
    expect((await api.get(`${V}/attendance/team/export`).query({ sort: 'random' }).set(org.auth)).status).toBe(422);
  });
});

// ---------------------------------------------------------------------------------------------
describe('holidays by branch', () => {
  let org, north, south, inNorth, noBranch;
  const day = Array.from({ length: 30 }, (_, i) => addDays(today, i + 3)).find((d) => dow(d) !== 0);
  beforeAll(async () => {
    org = await newOrg('Branches');
    north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data.id;
    south = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South' })).body.data.id;
    inNorth = await addMember(org, 'sales_executive', { branchId: north });
    noBranch = await addMember(org, 'technician');
  });

  it('applies a branch holiday only to that branch’s people', async () => {
    expect((await api.post(`${V}/holidays`).set(org.auth).send({ date: day, name: 'Bad', kind: 'special', isHoliday: true, branchId: '64b000000000000000000000' })).status).toBe(400);
    const h = await api.post(`${V}/holidays`).set(org.auth).send({ date: day, name: 'North local day', kind: 'special', isHoliday: true, emoji: '📍', branchId: north });
    expect(h.status).toBe(201);
    expect(h.body.data).toMatchObject({ emoji: '📍', branchId: north });

    expect(dayOf(await register(org, { month: monthOf(day), userId: inNorth.id }), day).code).toBe('holiday');
    expect(dayOf(await register(org, { month: monthOf(day), userId: noBranch.id }), day).code).not.toBe('holiday');
    expect((await api.get(`${V}/leave/working-days`).query({ from: day }).set(inNorth.auth)).body.data).toMatchObject({ days: 0, holidays: [{ date: day, name: 'North local day' }] });
    expect((await api.get(`${V}/leave/working-days`).query({ from: day }).set(noBranch.auth)).body.data.days).toBe(1);

    const y = Number(day.slice(0, 4));
    const names = async (branch) => (await api.get(`${V}/holidays`).query({ year: y }).set({ ...org.auth, ...(branch ? { 'X-Branch': branch } : {}) })).body.data.items.map((x) => x.name);
    expect(await names(null)).toContain('North local day');
    expect(await names(north)).toContain('North local day');
    expect(await names(south)).not.toContain('North local day');
    expect((await api.get(`${V}/holidays`).query({ year: y }).set(inNorth.auth)).body.data.next).toMatchObject({ name: 'North local day' });
  });
});

// ---------------------------------------------------------------------------------------------
describe('holiday greetings job', () => {
  it('wishes on the day and reminds the evening before, never twice', async () => {
    const org = await newOrg('Greetings');
    const branch = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' })).body.data.id;
    await addMember(org, 'technician', { branchId: branch });
    await addMember(org, 'sales_executive');
    const tomorrow = addDays(today, 1);
    await api.post(`${V}/holidays`).set(org.auth).send({ date: today, name: 'Founders day', kind: 'special', isHoliday: false, emoji: '🎉', greeting: 'Thank you all!' });
    await api.post(`${V}/holidays`).set(org.auth).send({ date: tomorrow, name: 'Pongal', kind: 'festival', isHoliday: true });
    await api.post(`${V}/holidays`).set(org.auth).send({ date: tomorrow, name: 'East fair', kind: 'special', isHoliday: true, branchId: branch });

    const { runGreetings } = await import('../src/modules/holidays/jobs.js');
    const { Notification } = await import('../src/models/index.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const tenantId = await tenantOf(org);
    const run = (hm) => runWithTenant(tenantId, () => runGreetings({ tenantId, now: new Date(`${today}T${hm}:00+05:30`) }));
    const count = (type) => Notification.countDocuments({ tenantId, type });

    expect(await run('07:00')).toEqual({ wished: 0, reminded: 0 });
    expect(await run('09:00')).toEqual({ wished: 1, reminded: 0 });
    expect(await count('holiday.wish')).toBe(3); // admin + 2 members
    const [a, b] = await Promise.all([run('18:00'), run('18:00')]);
    expect(a.reminded + b.reminded).toBe(2);
    expect(a.wished + b.wished).toBe(0);
    expect(await count('holiday.reminder')).toBe(3 + 1); // Pongal to everyone, the East fair to East only
    expect(await run('19:00')).toEqual({ wished: 0, reminded: 0 });
    expect(await count('holiday.wish')).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------
describe('demo seed', () => {
  it('seeds attendance, requests, special leave and holidays cleanly, and again without duplicates', async () => {
    const { logger } = await import('../src/utils/logger.js');
    const spy = vi.spyOn(logger, 'error');
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    await seedDemo({ email: `seed-${Date.now()}@demo.local` });
    const failed = spy.mock.calls.filter(([o]) => ['hr', 'holidays'].includes(o?.module));
    expect(failed.map(([o]) => String(o.err?.stack || o.err))).toEqual([]);
    spy.mockRestore();

    const { User } = await import('../src/models/index.js');
    const { Attendance, LeaveRequest, CompanyLeave, HrProfile } = await import('../src/modules/hr/models.js');
    const { Holiday } = await import('../src/modules/holidays/model.js');
    const admin = await User.findOne({ email: 'manager@demo.local' }).setOptions({ crossTenant: true });
    const tenantId = admin.tenantId;
    const q = { tenantId };
    expect(await Attendance.countDocuments(q)).toBeGreaterThan(50);
    const reqs = await LeaveRequest.find(q);
    expect(new Set(reqs.map((r) => r.kind))).toEqual(new Set(['leave', 'permission', 'weekoff', 'attendance']));
    expect(new Set(reqs.map((r) => r.status))).toEqual(new Set(['pending', 'approved', 'rejected', 'cancelled']));
    expect(reqs.some((r) => r.half)).toBe(true);
    expect(new Set(reqs.filter((r) => r.kind === 'permission').map((r) => r.slot))).toEqual(new Set(['morning', 'evening']));
    expect(reqs.filter((r) => r.kind === 'attendance' && r.status === 'approved').length).toBeGreaterThanOrEqual(2);
    expect(await CompanyLeave.countDocuments(q)).toBe(2);
    expect(await HrProfile.countDocuments({ ...q, attendanceRules: { $exists: true } })).toBe(3);
    const y = Number(today.slice(0, 4));
    expect(await Holiday.countDocuments({ ...q, date: { $gte: `${y}-01-01`, $lte: `${y}-12-31` } })).toBeGreaterThan(30);
    expect(await Holiday.countDocuments({ ...q, date: { $gte: `${y + 1}-01-01`, $lte: `${y + 1}-12-31` } })).toBeGreaterThan(30);
    // Birthday Automation: dates of birth for the demo people, and a history that is sample data only.
    const { BirthdayWish } = await import('../src/modules/birthdays/model.js');
    expect(await HrProfile.countDocuments({ ...q, dob: { $type: 'string' } })).toBeGreaterThanOrEqual(15);
    const wishes = await BirthdayWish.find(q);
    expect(wishes.length).toBeGreaterThan(10);
    expect(wishes.every((w) => w.sample)).toBe(true);
    expect(new Set(wishes.map((w) => w.status))).toEqual(new Set(['sent', 'failed']));
    // Approved site check-ins are punches.
    const site = reqs.find((r) => r.kind === 'attendance' && r.status === 'approved' && r.site.type === 'in');
    expect((await Attendance.findOne({ ...q, userId: site.userId, date: site.from })).checkIn.requestId?.toString()).toBe(String(site._id));

    // Again: nothing new.
    const { seedAttendance } = await import('../src/modules/hr/seed-attendance.js');
    const { buildContext } = await import('../src/middleware/auth.js');
    const { signAccess } = await import('../src/services/auth.service.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const owner = await User.findOne({ tenantId, email: { $regex: /^seed-/ } }).setOptions({ crossTenant: true });
    const ctx = await buildContext(signAccess(owner));
    const byMail = async (e) => User.findOne({ tenantId, email: e }).setOptions({ crossTenant: true });
    const users = { admin: owner };
    for (const k of ['manager', 'leader', 'sales', 'sales2', 'tech', 'tech2', 'support', 'staff']) users[k] = await byMail(`${k}@demo.local`);
    // The admin's own month: requests decided by HR (only HR and the Super Admin decide), a whole day at a CRM customer's
    // site sent afterwards, and a recent day checked in without a check-out.
    const mine = reqs.filter((r) => String(r.userId) === String(owner._id));
    expect(new Set(mine.map((r) => r.status))).toEqual(new Set(['approved', 'rejected', 'pending']));
    expect(new Set(mine.map((r) => r.kind))).toEqual(new Set(['leave', 'permission', 'attendance']));
    const hr = await byMail('hr@demo.local');
    expect(mine.some((r) => r.decidedBy)).toBe(true);
    expect(mine.filter((r) => r.decidedBy).every((r) => String(r.decidedBy) === String(hr._id) && r.decidedByName === hr.name)).toBe(true);
    const siteDay = mine.find((r) => r.kind === 'attendance' && r.site.type === 'both');
    expect(siteDay.site.customerId).toBeTruthy();
    const siteRec = await Attendance.findOne({ ...q, userId: owner._id, date: siteDay.from });
    expect([siteRec.checkIn.requestId?.toString(), siteRec.checkOut.requestId?.toString()]).toEqual([String(siteDay._id), String(siteDay._id)]);
    expect(reqs.some((r) => r.kind === 'attendance' && r.site.type === 'both' && r.status === 'pending')).toBe(true);
    const open = await Attendance.find({ ...q, userId: owner._id, date: { $gte: addDays(today, -9), $lt: today }, 'checkIn.at': { $exists: true }, 'checkOut.at': { $exists: false } });
    expect(open.length).toBeGreaterThanOrEqual(1);
    // Last month's payroll is finalised in the demo and a request for a finalised month is refused: with a few past working days in this
    // month, the day to ask about is in this month (on the first days of a month there is none, and it is in the month before).
    const { register } = await import('../src/modules/hr/attendance.service.js');
    const thisMonth = await runWithTenant(tenantId, () => register(ctx, {}));
    if (thisMonth.days.filter((d) => d.date < today && !d.off).length >= 5) expect(open.some((a) => a.date >= `${today.slice(0, 7)}-01`)).toBe(true);
    // Sent before the day (leave and permissions) or right after the punch (site requests); decided after being sent.
    const show = (r) => `${r.kind} ${r.from} "${r.reason}" sent ${r.createdAt.toISOString()} decided ${r.decidedAt?.toISOString()}`;
    expect(reqs.filter((r) => r.kind !== 'attendance' && r.createdAt >= new Date(`${r.from}T00:00:00+05:30`)).map(show)).toEqual([]);
    expect(reqs.filter((r) => r.kind === 'attendance' && r.createdAt < r.site.at).map(show)).toEqual([]);
    expect(reqs.filter((r) => r.decidedAt && !(r.decidedAt > r.createdAt && r.decidedAt <= new Date())).map(show)).toEqual([]);

    const again = await runWithTenant(tenantId, () => seedAttendance({ ctx, users }));
    expect(again).toMatchObject({ requests: 0, grants: 0 });
    expect(await LeaveRequest.countDocuments(q)).toBe(reqs.length);

    // The overview reads it.
    const { overview } = await import('../src/modules/hr/attendance.service.js');
    const o = await runWithTenant(tenantId, () => overview(ctx, {}));
    expect(o.staff).toBe(await User.countDocuments({ tenantId, status: 'active' }));
    // The month may have only just begun (the 1st, or a holiday): the month before is the one the demo always fills.
    const before = await runWithTenant(tenantId, () => overview(ctx, { month: prevMonth }));
    expect(before.totals.present).toBeGreaterThan(0);
  }, 180_000);
});
