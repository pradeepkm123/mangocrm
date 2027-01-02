import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import * as socket from '../src/realtime/socket.js';
import { onNotify } from '../src/services/notification.service.js';
import { Notification, User } from '../src/models/index.js';
import { Attendance, HrProfile, Payslip } from '../src/modules/hr/models.js';
import { Holiday } from '../src/modules/holidays/model.js';
import { runGreetings } from '../src/modules/holidays/jobs.js';
import { runBirthdayAutomation } from '../src/modules/birthdays/jobs.js';
import { runEngagement } from '../src/modules/hrms/jobs.js';
import { runExitAlerts } from '../src/modules/hrms/exit-jobs.js';
import { runWarrantyAlerts } from '../src/modules/hrms/assets-jobs.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { CustomerNotice } from '../src/modules/mypages/model.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

// The mailer is a switch the payroll test flips: whether outgoing email is set up, and the addresses it was asked to send to.
const mail = vi.hoisted(() => ({ configured: false, sent: [] }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  return {
    ...real,
    mailConfigured: () => mail.configured,
    sendMail: async (m) => { if (!mail.configured) return { delivered: false, reason: 'SMTP_NOT_CONFIGURED' }; mail.sent.push(m); return { delivered: true }; },
  };
});

useTestApp();
vi.setConfig({ testTimeout: 180_000, hookTimeout: 300_000 });

/**
 * WHO GETS WHAT, LOGIN BY LOGIN, for everything the people side of the CRM notifies about: attendance, leave, advances, payroll,
 * holidays, birthdays and the HR module (news, events, feedback and complaints, exits, assets).
 *
 * Every test performs the real action through the API as the real actor on the DEMO company (about 100 logins in six branches,
 * plus a vendor, a distributor and a dealer portal login), then reads every notification row the action stored and asserts the
 * EXACT set of logins that got each type: nobody else in the company (partner logins, other branches, people without the
 * permission, people who are switched off, the person who did it) and nobody in another company. The live event and the push
 * hook are checked against the same rows: what was stored is what was pushed, to the same logins.
 */
const V = '/api/v1';
const X = { crossTenant: true, withDeleted: true, withPartners: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const TODAY = ymd();
/** The first Tuesday to Thursday on or after `n` days from today (leave on a week-off or a holiday is not leave). */
const workday = (n) => { let d = n; while (![2, 3, 4].includes(new Date(`${ymd(d)}T12:00:00Z`).getUTCDay())) d += 1; return ymd(d); };
const iso = (d) => d.toISOString();
const inHours = (h) => new Date(Date.now() + h * 3_600_000);

const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const del = (who, path) => api.delete(`${V}${path}`).set(who.auth);

let demo, tenantId, other, otherBefore, started;
const W = {}; // the signed-in logins, by the first part of their address
const keyById = new Map();
const idOf = {};
const keyOf = (id) => keyById.get(String(id)) || String(id);
const pushed = [];
let emitSpy;

const CAST = ['admin', 'hr', 'finance', 'manager', 'leader', 'support', 'sales', 'sales2', 'tech', 'tech2', 'staff', 'karthik', 'ganesh', 'selvi', 'suresh', 'divya', 'rajesh', 'vendor', 'distributor', 'dealer'];
const PARTNERS = ['vendor', 'distributor', 'dealer'];

const staffRows = () => User.find({ tenantId, status: 'active', tradePartnerId: null }).setOptions(X).lean();
/** Every active staff login (never a partner login, never a switched-off one), as keys, minus `except`. */
const everyone = async (...except) => (await staffRows()).map((u) => keyOf(u._id)).filter((k) => !except.includes(k)).sort();

/** Performs an action and reads back every notification it stored, the live events and the push calls that went with it. */
async function act(run) {
  const marker = new mongoose.Types.ObjectId();
  const liveFrom = emitSpy.mock.calls.length;
  const pushFrom = pushed.length;
  const res = await run();
  await new Promise((r) => setTimeout(r, 40)); // the push hooks run just after the row is stored
  const rows = await Notification.find({ _id: { $gt: marker } }).setOptions(X).lean();
  const events = emitSpy.mock.calls.slice(liveFrom).filter((c) => c[1] === 'notification');
  return { res, rows, live: events.map((c) => ({ userId: String(c[0]), id: String(c[2]?.id ?? c[2]?._id) })), pushed: pushed.slice(pushFrom) };
}
const byType = (r) => {
  const out = {};
  for (const n of r.rows) (out[n.type] ||= new Set()).add(keyOf(n.userId));
  return Object.fromEntries(Object.entries(out).map(([t, s]) => [t, [...s].sort()]));
};
/** The exact set of logins that got each type, and the live event and the push went to the same rows. */
function expectTold(r, expected, { repeat = false, only = null } = {}) {
  const want = Object.fromEntries(Object.entries(expected).map(([t, ks]) => [t, [...new Set(ks)].sort()]));
  const got = byType(r);
  expect(only ? Object.fromEntries(Object.entries(got).filter(([t]) => only.includes(t))) : got).toEqual(want);
  expect(r.rows.every((n) => String(n.tenantId) === String(tenantId)), 'every notice stays inside the company').toBe(true);
  if (!repeat) for (const t of Object.keys(want)) expect(r.rows.filter((n) => n.type === t).length, `${t}: one row per login`).toBe(want[t].length);
  const ids = r.rows.map((n) => `${n.userId}:${n._id}`).sort();
  expect(r.live.map((e) => `${e.userId}:${e.id}`).sort(), 'the live event went to the same logins').toEqual(ids);
  expect(r.pushed.map((p) => `${p.userId}:${p.id}`).sort(), 'the push went to the same logins').toEqual(ids);
}
const nobody = (r) => expectTold(r, {});

beforeAll(async () => {
  const { seedDemo } = await import('../src/scripts/seed-lib.js');
  demo = await seedDemo();
  expect(demo?.failures ?? []).toEqual([]);
  tenantId = (await User.findOne({ email: 'admin@demo.local' }).setOptions(X)).tenantId;
  for (const u of await User.find({ tenantId }).setOptions(X).lean()) { keyById.set(String(u._id), u.email.split('@')[0]); idOf[u.email.split('@')[0]] = String(u._id); }
  emitSpy = vi.spyOn(socket, 'emitToUser');
  onNotify((n) => { pushed.push({ id: String(n._id), userId: String(n.userId), type: n.type }); });
  for (const k of CAST) {
    const res = await api.post(`${V}/auth/login`).send({ email: `${k}@demo.local`, password: demo.password });
    if (res.status !== 200) throw new Error(`sign-in of ${k} failed ${res.status} ${JSON.stringify(res.body)}`);
    const token = res.body.data.accessToken;
    W[k] = { key: k, id: idOf[k], auth: { Authorization: `Bearer ${token}` } };
  }
  // Another company with its own people: nothing below may reach it.
  other = await newOrg('Neighbour');
  other.hr = await addMember(other, 'hr');
  otherBefore = await Notification.countDocuments({ tenantId: other.user.tenantId }).setOptions(X);
  started = new mongoose.Types.ObjectId();
}, 300_000);

// ======================================================================================================
// Attendance and leave
// ======================================================================================================

describe('attendance and leave: the people who decide, and the person it is about', () => {
  let leaveType, cbe, approver;
  const apply = (who, body) => post(who, '/leave', { kind: 'leave', leaveType, reason: 'A family function', ...body });

  beforeAll(async () => {
    leaveType = ok(await get(W.hr, '/attendance/settings')).leaveTypes[0].name;
    cbe = String((await User.findOne({ tenantId, email: 'suresh@demo.local' }).setOptions(X)).branchId);
    // A company role that works like HR but is held to one branch and does not run attendance: it decides requests of its own branch only.
    const role = ok(await post(W.admin, '/roles', {
      name: 'Branch approver', worksLike: 'hr', scope: 'branch',
      permissions: ['leave.approve', 'leave.apply', 'attendance.mark', 'holidays.view', 'payroll.self', 'chat.use', 'hrms.self'],
    }), 201);
    expect(role.permissions).toContain('leave.approve');
    expect(role.permissions).not.toContain('attendance.manage');
    const created = ok(await post(W.admin, '/users', { name: 'Branch Approver', email: 'approver@demo.local', roleId: role.id, password: 'Passw0rd!', branchId: cbe }), 201);
    keyById.set(created.user.id, 'approver');
    idOf.approver = created.user.id;
    const login = ok(await api.post(`${V}/auth/login`).send({ email: 'approver@demo.local', password: 'Passw0rd!' }));
    approver = { key: 'approver', id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` } };
    W.approver = approver;
  });

  it('a request goes to HR and the Super Admin, not to the applicant, managers, staff, partner logins or an approver of another branch', async () => {
    const r = await act(() => apply(W.sales, { from: workday(130) }));
    expectTold(r, { 'leave.request': ['admin', 'hr'] });
    // The notice carries what HR needs to decide, and a link that opens the requests page.
    const row = r.rows.find((n) => keyOf(n.userId) === 'hr');
    expect(row).toMatchObject({ link: '/attendance?tab=requests' });
    expect(row.title).toContain('request from');
  });

  it('the approver held to a branch is told of requests inside its branch and decides them, and is not told of the others', async () => {
    const mine = await act(() => apply(W.divya, { from: workday(132) }));
    expectTold(mine, { 'leave.request': ['admin', 'hr', 'approver'] });
    const id = ok(mine.res, 201).id;
    // The same person decides it (their role covers the branch) ...
    const decided = await act(() => post(approver, `/leave/${id}/decide`, { status: 'approved', note: 'Fine' }));
    expect(decided.res.status).toBe(200);
    expectTold(decided, { 'leave.approved': ['divya'] });
    // ... and cannot decide a request of another branch: no decision, nobody told.
    const theirs = await act(() => apply(W.sales2, { from: workday(133) }));
    expectTold(theirs, { 'leave.request': ['admin', 'hr'] });
    const refused = await act(() => post(approver, `/leave/${ok(theirs.res, 201).id}/decide`, { status: 'approved' }));
    expect([403, 404]).toContain(refused.res.status); // not theirs to decide: refused, or not even visible
    nobody(refused);
  });

  it('HR’s own request goes to the Super Admin alone; the Super Admin’s goes to HR alone; a request made for someone goes to the rest and tells the person', async () => {
    expectTold(await act(() => apply(W.hr, { from: workday(135) })), { 'leave.request': ['admin'] });
    expectTold(await act(() => apply(W.admin, { from: workday(136) })), { 'leave.request': ['hr'] });
    const forStaff = await act(() => apply(W.hr, { from: workday(137), userId: W.staff.id }));
    expectTold(forStaff, { 'leave.request': ['admin'], 'leave.applied_for_you': ['staff'] });
  });

  it('the decision goes to the applicant alone; a manager who may not decide changes nothing and tells nobody', async () => {
    const mk = async (who, n) => ok((await apply(who, { from: workday(140 + n) })), 201).id;
    const a = await mk(W.sales, 0);
    const b = await mk(W.tech, 1);
    const c = await mk(W.hr, 2);
    expectTold(await act(() => post(W.hr, `/leave/${a}/decide`, { status: 'approved' })), { 'leave.approved': ['sales'] });
    expectTold(await act(() => post(W.hr, `/leave/${b}/decide`, { status: 'rejected', note: 'Busy week' })), { 'leave.rejected': ['tech'] });
    expectTold(await act(() => post(W.admin, `/leave/${c}/decide`, { status: 'approved' })), { 'leave.approved': ['hr'] });
    const d = await mk(W.staff, 3);
    for (const who of [W.manager, W.leader, W.support, W.finance]) {
      const r = await act(() => post(who, `/leave/${d}/decide`, { status: 'approved' }));
      expect(r.res.status, who.key).toBe(403);
      nobody(r);
    }
    // The Super Admin decides their own; only they are told.
    const e = await mk(W.admin, 4);
    expectTold(await act(() => post(W.admin, `/leave/${e}/decide`, { status: 'approved' })), { 'leave.approved': ['admin'] });
  });

  it('cancelling an approved leave asks the deciders again, and the answer goes to the person; removing one tells the person', async () => {
    const id = ok(await apply(W.sales2, { from: workday(150) }), 201).id;
    ok(await post(W.hr, `/leave/${id}/decide`, { status: 'approved' }));
    expectTold(await act(() => post(W.sales2, `/leave/${id}/cancel`, { reason: 'Plans changed' })), { 'leave.request': ['admin', 'hr'] });
    expectTold(await act(() => post(W.hr, `/leave/${id}/cancel-decide`, { approve: true, note: 'Ok' })), { 'leave.cancel_decided': ['sales2'] });
    const gone = ok(await apply(W.tech2, { from: workday(152) }), 201).id;
    expectTold(await act(() => del(W.hr, `/leave/${gone}`)), { 'leave.deleted': ['tech2'] });
  });

  it('special leave and permission: every active login of the company once; a cancellation only the people it is taken from', async () => {
    const day = workday(160);
    const all = await act(() => post(W.hr, '/company-leave', { kind: 'leave', from: day, reason: 'Office pooja', everyone: true }));
    expect(ok(all.res, 201).notified).toBe(ok(all.res, 201).count);
    expectTold(all, { 'leave.company': await everyone() });
    const id = ok(all.res, 201).grant.id;
    const cancelled = await act(() => post(W.hr, `/company-leave/${id}/cancel`, { userIds: [W.tech.id, W.staff.id] }));
    expectTold(cancelled, { 'leave.company_cancelled': ['tech', 'staff'] });
    expect(ok(cancelled.res, 200).notified).toBe(2);
    const some = await act(() => post(W.hr, '/company-leave', { kind: 'permission', from: workday(161), fromTime: '16:30', toTime: '18:30', reason: 'Power cut', everyone: false, userIds: [W.tech.id, W.staff.id] }));
    expectTold(some, { 'leave.company': ['tech', 'staff'] });
    // Only those who run attendance may give it.
    expect((await post(W.manager, '/company-leave', { kind: 'leave', from: day, reason: 'Nope', everyone: true })).status).toBe(403);
  });

  it('a change to someone’s shift or attendance tells that person and nobody else', async () => {
    expectTold(await act(() => put(W.hr, `/attendance/rules/${W.tech.id}`, { rules: { shiftStart: '10:00', shiftEnd: '19:00' } })), { 'attendance.rules': ['tech'] });
    await Attendance.deleteMany({ tenantId, userId: W.tech.id, date: TODAY }).setOptions(X);
    const fixed = await act(() => post(W.hr, '/attendance/corrections', { userId: W.tech.id, date: TODAY, checkIn: '09:40', checkOut: '18:10', reason: 'Forgot to punch' }));
    expect(fixed.res.status).toBe(200);
    expectTold(fixed, { 'attendance.corrected': ['tech'] });
    // Corrections to one's own record tell no one else either way.
    await Attendance.deleteMany({ tenantId, userId: W.hr.id, date: TODAY }).setOptions(X);
    nobody(await act(() => post(W.hr, '/attendance/corrections', { userId: W.hr.id, date: TODAY, checkIn: '09:30', reason: 'Fix my own' })));
  });

  it('a check-in outside the office tells the deciders of that person; at the office it tells nobody', async () => {
    const OFFICE = { lat: 13.0827, lng: 80.2707 };
    ok(await put(W.hr, '/attendance/settings', { offices: [{ name: 'Head Office', ...OFFICE, radius: 100 }], geofence: 'flag' }));
    for (const who of [W.tech2, W.rajesh]) await Attendance.deleteMany({ tenantId, userId: who.id, date: TODAY }).setOptions(X);
    const far = { lat: OFFICE.lat + 0.3, lng: OFFICE.lng + 0.3, accuracy: 20 };
    const inside = await act(() => post(W.rajesh, '/attendance/check-in', { ...OFFICE, accuracy: 10 }));
    expect(inside.res.status).toBe(201);
    nobody(inside);
    await Attendance.deleteMany({ tenantId, userId: W.rajesh.id, date: TODAY }).setOptions(X);
    const chennai = await act(() => post(W.tech2, '/attendance/check-in', far));
    expect(chennai.res.status).toBe(201);
    expectTold(chennai, { 'attendance.outside': ['admin', 'hr'] });
    expect(chennai.rows[0].link).toBe('/attendance?tab=overview');
    // Someone of Coimbatore: the approver held to that branch is told too.
    const coimbatore = await act(() => post(W.rajesh, '/attendance/check-in', far));
    expectTold(coimbatore, { 'attendance.outside': ['admin', 'hr', 'approver'] });
    expectTold(await act(() => post(W.tech2, '/attendance/check-out', far)), { 'attendance.outside': ['admin', 'hr'] });
  });

  it('an attendance request goes to the deciders and its answer to the person', async () => {
    ok(await put(W.hr, '/attendance/settings', { geofence: 'request' }));
    await Attendance.deleteMany({ tenantId, userId: W.tech.id, date: TODAY }).setOptions(X);
    const sent = await act(() => post(W.tech, '/attendance/requests', { type: 'in', lat: 13.4, lng: 80.6, accuracy: 20, where: 'other', place: 'Customer site, Ennore', reason: 'Site visit' }));
    expect([200, 201]).toContain(sent.res.status);
    expectTold(sent, { 'leave.request': ['admin', 'hr'] });
    const id = ok(sent.res, sent.res.status).id;
    expectTold(await act(() => post(W.hr, `/leave/${id}/decide`, { status: 'approved' })), { 'leave.approved': ['tech'] });
    ok(await put(W.hr, '/attendance/settings', { geofence: 'flag' }));
  });
});

// ======================================================================================================
// Advances and payroll
// ======================================================================================================

describe('advances and salary slips: the person the money is about, and nobody else', () => {
  let advanceId;
  it('an advance and a change to it tell the employee alone, and the screen is told whether they were', async () => {
    const given = await act(() => post(W.hr, '/advances', { userId: W.staff.id, kind: 'advance', amount: 1500, givenOn: TODAY, note: 'Medical' }));
    expect(ok(given.res, 201)).toMatchObject({ notified: true });
    advanceId = ok(given.res, 201).id;
    expectTold(given, { 'advance.given': ['staff'] });
    expect(given.rows[0].link).toMatch(/^\/payroll\?tab=mine/);
    expectTold(await act(() => patch(W.hr, `/advances/${advanceId}`, { status: 'paused' })), { 'advance.updated': ['staff'] });
    // Only those who run advances give them.
    for (const who of [W.manager, W.staff, W.sales]) expect((await post(who, '/advances', { userId: W.staff.id, amount: 100, givenOn: TODAY })).status).toBe(403);
  });

  it('a login whose permission to read salary was taken away a minute ago is not told, and the answer says so', async () => {
    const base = ok(await get(W.admin, `/users/${idOf.selvi}/features`)).effective;
    ok(await put(W.admin, `/users/${idOf.selvi}/features`, { permissions: base.filter((p) => p !== 'payroll.self') }));
    const given = await act(() => post(W.hr, '/advances', { userId: idOf.selvi, kind: 'petrol', amount: 400, givenOn: TODAY, note: 'Fuel' }));
    expect(ok(given.res, 201)).toMatchObject({ notified: false });
    nobody(given);
    // Given back: told again.
    ok(await put(W.admin, `/users/${idOf.selvi}/features`, { reset: true }));
    const again = await act(() => post(W.hr, '/advances', { userId: idOf.selvi, kind: 'petrol', amount: 300, givenOn: TODAY, note: 'Fuel' }));
    expect(ok(again.res, 201)).toMatchObject({ notified: true });
    expectTold(again, { 'advance.given': ['selvi'] });
  });

  it('sending a finalised month’s slips tells each employee of their own slip, emails the address they have now, and skips a login that was switched off', async () => {
    // One person's address changed after the month was run; another was switched off since.
    await User.updateOne({ _id: W.karthik.id }, { $set: { email: 'karthik.moved@demo.local' } }).setOptions(X);
    ok(await patch(W.admin, `/users/${idOf.ganesh}`, { status: 'disabled' }));
    mail.sent = []; mail.configured = true;
    let r;
    try {
      r = await act(() => post(W.hr, '/payroll/months/2026-12/send-slips'));
    } finally { mail.configured = false; }
    const slips = await Payslip.find({ tenantId, month: '2026-12' }).setOptions(X).lean();
    const owners = new Set(slips.map((s) => keyOf(s.userId)));
    const want = (await everyone()).filter((k) => owners.has(k));
    expect(want.length).toBeGreaterThan(50);
    expect(want).not.toContain('ganesh');
    expectTold(r, { 'payroll.slip': want });
    const data = ok(r.res);
    expect(data).toMatchObject({ final: true, notified: want.length, email: { delivered: true, sent: want.length, failed: 0 } });
    expect(data.email.skipped).toBe(slips.length - want.length);
    // The mails went to the logins that were told, at their current address, and to nobody else.
    const sentTo = mail.sent.map((m) => m.to).sort();
    const addr = async () => (await User.find({ tenantId, _id: { $in: want.map((k) => idOf[k]) } }).setOptions(X).select('email').lean()).map((u) => u.email).sort();
    expect(sentTo).toEqual(await addr());
    expect(sentTo).toContain('karthik.moved@demo.local');
    expect(sentTo).not.toContain('karthik@demo.local');
    expect(sentTo).not.toContain('ganesh@demo.local');
    for (const p of PARTNERS) expect(sentTo).not.toContain(`${p}@demo.local`);
    // With email not set up, nobody is emailed and the answer says why.
    const none = await act(() => post(W.hr, '/payroll/months/2026-12/send-slips'));
    expect(ok(none.res).email).toMatchObject({ delivered: false, reason: 'SMTP_NOT_CONFIGURED' });
    expectTold(none, { 'payroll.slip': want }, { repeat: true });
  });

  it('“salary so far” goes to each active employee who has a salary, and to no login without the right to read salary', async () => {
    const profiles = await HrProfile.find({ tenantId, 'salary.gross': { $gt: 0 } }).setOptions(X).lean();
    const month = TODAY.slice(0, 7);
    const lastDay = `${month}-31`;
    const has = new Set(profiles.filter((p) => !p.joinDate || p.joinDate <= lastDay).map((p) => keyOf(p.userId)));
    const want = (await everyone()).filter((k) => has.has(k));
    const r = await act(() => post(W.finance, `/payroll/months/${month}/send-slips`));
    expect(ok(r.res)).toMatchObject({ final: false, notified: want.length });
    expectTold(r, { 'payroll.slip': want });
    expect(want).toEqual(expect.arrayContaining(['admin', 'hr', 'finance', 'staff']));
    // Not everyone may send them.
    for (const who of [W.staff, W.manager]) expect((await post(who, `/payroll/months/${month}/send-slips`)).status).toBe(403);
  });
});

// ======================================================================================================
// Holidays and birthdays
// ======================================================================================================

describe('holidays and birthdays: the company’s people, each once, never a partner login', () => {
  it('a holiday greeting and the evening-before reminder go to every active login, or to the people of the holiday’s own branch', async () => {
    const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
    const taken = new Set((await Holiday.find({ tenantId }).setOptions(X).select('date').lean()).map((h) => h.date));
    let wishDay = '2027-05-03';
    while ([0, 1, 2].some((i) => taken.has(addDay(wishDay, i)))) wishDay = addDay(wishDay, 1);
    const offDay = addDay(wishDay, 1), branchDay = addDay(wishDay, 2);
    const cbe = String((await User.findOne({ tenantId, email: 'suresh@demo.local' }).setOptions(X)).branchId);
    ok(await post(W.admin, '/holidays', { date: wishDay, name: 'Founders day', kind: 'special', isHoliday: false, emoji: '🎉', greeting: 'Thank you all!' }), 201);
    ok(await post(W.admin, '/holidays', { date: offDay, name: 'Anniversary', kind: 'festival', isHoliday: true }), 201);
    ok(await post(W.admin, '/holidays', { date: branchDay, name: 'Coimbatore fair', kind: 'special', isHoliday: true, branchId: cbe }), 201);
    const greet = async (now) => act(() => runWithTenant(tenantId, () => runGreetings({ tenantId, now })));
    const at = (day, hm) => new Date(`${day}T${hm}:00+05:30`);
    // The morning of the day greets everyone; the evening before an office holiday reminds everyone; the branch's own holiday, its own people.
    expectTold(await greet(at(wishDay, '09:00')), { 'holiday.wish': await everyone() });
    expectTold(await greet(at(wishDay, '18:00')), { 'holiday.reminder': await everyone() });
    expectTold(await greet(at(offDay, '09:00')), { 'holiday.wish': await everyone() });
    const home = (await staffRows()).filter((u) => String(u.branchId) === cbe).map((u) => keyOf(u._id));
    expect(home.length).toBeGreaterThan(5);
    expectTold(await greet(at(offDay, '18:00')), { 'holiday.reminder': home });
    // Run again: nobody is told twice.
    nobody(await greet(at(offDay, '18:30')));
    const branchMorning = await greet(at(branchDay, '09:00'));
    expectTold(branchMorning, { 'holiday.wish': home });
  });

  it('a birthday wishes the person and tells every other active login; nobody outside the company and no partner login', async () => {
    const day = '2027-08-21';
    ok(await put(W.admin, '/birthday-automation/settings', { enabled: true, time: '09:00', timezone: 'Asia/Kolkata', channels: { whatsapp: false, email: false }, subject: 'Happy Birthday, {first_name}!', message: 'Dear {name}, happy birthday from {company}!' }));
    await HrProfile.updateOne({ tenantId, userId: W.tech2.id }, { $set: { dob: '1994-08-21' } }).setOptions(X);
    const celebrating = (await HrProfile.find({ tenantId, dob: /-08-21$/ }).setOptions(X).lean()).map((p) => keyOf(p.userId));
    expect(celebrating).toContain('tech2');
    const early = await act(() => runWithTenant(tenantId, () => runBirthdayAutomation({ tenantId, now: new Date(`${day}T08:00:00+05:30`) })));
    nobody(early); // before the sending time
    const r = await act(() => runWithTenant(tenantId, () => runBirthdayAutomation({ tenantId, now: new Date(`${day}T10:00:00+05:30`) })));
    // Everyone still active who has a birthday today is wished; every other active login is told about each of them.
    const staff = await everyone();
    const star = celebrating.filter((k) => staff.includes(k));
    const heardToday = staff.filter((k) => star.some((c) => c !== k));
    expect(star).toContain('tech2');
    expectTold(r, { 'birthday.wish': star, 'birthday.today': heardToday }, { repeat: true });
    for (const n of r.rows.filter((x) => x.type === 'birthday.today' && keyOf(x.userId) === 'tech2')) expect(n.title).not.toContain('tech2');
    nobody(await act(() => runWithTenant(tenantId, () => runBirthdayAutomation({ tenantId, now: new Date(`${day}T11:00:00+05:30`) }))));
  });
});

// ======================================================================================================
// The HR module: news, events, feedback and complaints
// ======================================================================================================

describe('the HR module: news and events go to employees; what HR works on goes to HR and the Super Admin', () => {
  let cbe;
  beforeAll(async () => { cbe = String((await User.findOne({ tenantId, email: 'suresh@demo.local' }).setOptions(X)).branchId); });
  const news = (body = {}) => post(W.hr, '/hrms/announcements', { title: 'Office timings', body: 'The office opens at nine from Monday.', category: 'company_news', publish: 'now', ...body });

  it('an announcement goes to every active employee but the publisher, or only to the branch it is for; a draft tells nobody', async () => {
    nobody(await act(() => post(W.hr, '/hrms/announcements', { title: 'Draft', body: 'Not yet.', category: 'company_news' })));
    const all = await act(() => news());
    expect(all.res.status).toBe(201);
    expectTold(all, { 'hrms.announcement': await everyone('hr') });
    expect(all.rows[0]).toMatchObject({ title: 'Office timings' });
    const branch = await act(() => news({ title: 'Coimbatore notice', audience: { mode: 'branches', branchIds: [cbe] } }));
    const home = (await staffRows()).filter((u) => String(u.branchId) === cbe).map((u) => keyOf(u._id));
    expectTold(branch, { 'hrms.announcement': home });
    // Only HR and the Super Admin write news.
    expect((await post(W.manager, '/hrms/announcements', { title: 'Mine', body: 'Not allowed.', category: 'company_news', publish: 'now' })).status).toBe(403);
  });

  it('a reminder goes only to those who still have to acknowledge it', async () => {
    const id = ok(await news({ title: 'Read and sign', ackRequired: true }), 201).id;
    for (const who of [W.sales, W.tech]) ok(await post(who, `/hrms/my/updates/${id}/acknowledge`));
    const r = await act(() => post(W.hr, `/hrms/announcements/${id}/remind`));
    expect(r.res.status).toBe(200);
    expectTold(r, { 'hrms.announcement.reminder': await everyone('hr', 'sales', 'tech') });
  });

  it('an event invites every employee but the organiser, tells those still coming when it moves or is cancelled, and reminds the day before', async () => {
    const start = inHours(100);
    const moved = inHours(200);
    const made = await act(() => post(W.hr, '/hrms/events', { name: 'Team lunch', description: 'Lunch for everyone.', place: 'Head Office', startsAt: iso(start), remindMinutes: [1440], publish: 'now' }));
    expect(made.res.status).toBe(201);
    expectTold(made, { 'hrms.event.invite': await everyone('hr') });
    const id = ok(made.res, 201).id;
    ok(await put(W.tech, `/hrms/my/events/${id}/rsvp`, { response: 'not_attending' }));
    expectTold(await act(() => patch(W.hr, `/hrms/events/${id}`, { startsAt: iso(moved), place: 'The terrace' })), { 'hrms.event.update': await everyone('hr', 'tech') });
    nobody(await act(() => patch(W.hr, `/hrms/events/${id}`, { description: 'Bring a friend.' })));
    const reminder = await act(() => runWithTenant(tenantId, () => runEngagement({ tenantId, now: new Date(moved.getTime() - 1440 * 60_000 + 30_000) })));
    // The same run also publishes whatever was scheduled to go out by then: those rows go to employees only.
    expectTold(reminder, { 'hrms.event.reminder': await everyone('tech') }, { only: ['hrms.event.reminder'], repeat: true });
    const staffNow = await everyone();
    for (const [type, keys] of Object.entries(byType(reminder))) expect(keys.every((k) => staffNow.includes(k)), type).toBe(true);
    expectTold(await act(() => post(W.hr, `/hrms/events/${id}/cancel`, { reason: 'The venue is not free' })), { 'hrms.event.cancel': await everyone('hr', 'tech') });
  });

  it('feedback: an ordinary complaint goes to HR and the Super Admin; about HR, to the Super Admin alone; about the Super Admin, to HR alone; a sensitive one to the Super Admin alone', async () => {
    const send = (who, extra) => post(who, '/hrms/my/feedback', { category: 'workplace_complaint', subject: 'The pantry tap leaks', description: 'The tap in the pantry leaks and the floor is wet.', ...extra });
    const ordinary = await act(() => send(W.staff, {}));
    expect(ordinary.res.status).toBe(201);
    expectTold(ordinary, { 'hrms.grievance.new': ['admin', 'hr'] });
    expectTold(await act(() => send(W.staff, { concerns: 'hr' })), { 'hrms.grievance.new': ['admin'] });
    expectTold(await act(() => send(W.staff, { concerns: 'super_admin' })), { 'hrms.grievance.new': ['hr'] });
    const secret = await act(() => send(W.sales, { category: 'harassment' }));
    expectTold(secret, { 'hrms.grievance.new': ['admin'] });
    // The words of a confidential ticket are not in the notice.
    expect(secret.rows[0].title).not.toMatch(/tap|harass|pantry/i);
    // HR's own complaint about HR reaches the Super Admin and nobody in HR, the submitter included.
    expectTold(await act(() => send(W.hr, { concerns: 'hr' })), { 'hrms.grievance.new': ['admin'] });
    // A manager, Finance and the partner logins cannot read the inbox.
    for (const who of [W.manager, W.finance, W.vendor, W.dealer]) expect((await get(who, '/hrms/grievances')).status, who.key).toBe(403);
  });

  it('working a ticket: the officer who owns it is told of activity, the employee of each answer and never what was written', async () => {
    const mine = ok(await post(W.staff, '/hrms/my/feedback', { category: 'salary_concern', subject: 'Salary date', description: 'My salary came late twice this year.' }), 201);
    const base = `/hrms/grievances/${mine.id}`;
    const step = async (run, expected) => { const r = await act(run); expect(r.res.status, JSON.stringify(r.res.body)).toBeLessThan(300); expectTold(r, expected); return r; };
    await step(() => post(W.hr, `${base}/assign`, { userId: idOf.admin }), { 'hrms.grievance.assigned': ['admin'] });
    await step(() => post(W.hr, `${base}/reply`, { text: 'We are looking into it.' }), { 'hrms.grievance.reply': ['staff'] });
    await step(() => post(W.staff, `/hrms/my/feedback/${mine.id}/reply`, { text: 'Thank you.' }), { 'hrms.grievance.activity': ['admin'] });
    await step(() => post(W.hr, `${base}/status`, { to: 'waiting_employee' }), { 'hrms.grievance.status': ['staff'] });
    const resolved = await step(() => post(W.hr, `${base}/resolve`, { resolution: 'Salary is paid on the 5th.' }), { 'hrms.grievance.resolved': ['staff'] });
    expect(resolved.rows[0].body || '').not.toMatch(/salary is paid|late twice/i);
    await step(() => post(W.hr, `${base}/close`, { reason: 'Done' }), { 'hrms.grievance.closed': ['staff'] });
    await step(() => post(W.staff, `/hrms/my/feedback/${mine.id}/reopen-request`, { reason: 'It happened again' }), { 'hrms.grievance.activity': ['admin'] });
    await step(() => post(W.hr, `${base}/reopen/decide`, { decision: 'approve' }), { 'hrms.grievance.reopen': ['staff'] });
  });

  it('a complaint about HR reaches an HR officer only when the Super Admin has named them as the escalation contact', async () => {
    const send = (extra) => post(W.staff, '/hrms/my/feedback', { category: 'workplace_complaint', subject: 'About the HR desk', description: 'A complaint about how the HR desk handled a request.', concerns: 'hr', ...extra });
    ok(await put(W.admin, '/hrms/grievances/settings', { escalationUserId: idOf.hr }));
    try {
      expectTold(await act(() => send()), { 'hrms.grievance.new': ['admin', 'hr'] });
    } finally { ok(await put(W.admin, '/hrms/grievances/settings', { escalationUserId: null })); }
    expectTold(await act(() => send()), { 'hrms.grievance.new': ['admin'] });
  });
});

// ======================================================================================================
// The HR module: exits and assets (HR and the Super Admin only; the leaver is told nothing)
// ======================================================================================================

describe('exits and assets: HR and the Super Admin, never the person leaving, never anybody else', () => {
  const record = (who, emp, extra = {}) => post(who, '/hrms/exits', { userId: idOf[emp], resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', ...extra });
  let caseA, caseB, leaverA, leaverB;

  it('a resignation: recording tells the other side, a review tells the Super Admin, approval and a waiver tell HR; the leaver and everybody else hear nothing', async () => {
    const open = new Set((await Resignation.find({ tenantId, open: true }).setOptions(X).select('userId').lean()).map((c) => String(c.userId)));
    [leaverA, leaverB] = ['sales2', 'anand', 'vignesh', 'dinesh', 'marketing'].filter((k) => idOf[k] && !open.has(idOf[k]));
    const a = await act(() => record(W.admin, leaverA));
    expect(a.res.status).toBe(201);
    caseA = ok(a.res, 201);
    expectTold(a, { 'hrms.exit.new': ['hr'] });
    const b = await act(() => record(W.hr, leaverB));
    caseB = ok(b.res, 201);
    expectTold(b, { 'hrms.exit.new': ['admin'] });
    expectTold(await act(() => post(W.hr, `/hrms/exits/${caseA.id}/review`, {})), { 'hrms.exit.review': ['admin'] });
    // The Super Admin reviewing is the person who would be told: nobody else is.
    nobody(await act(() => post(W.admin, `/hrms/exits/${caseB.id}/review`, {})));
    expectTold(await act(() => post(W.admin, `/hrms/exits/${caseA.id}/approve`, {})), { 'hrms.exit.approved': ['hr'] });
    expectTold(await act(() => post(W.admin, `/hrms/exits/${caseB.id}/approve`, {})), { 'hrms.exit.approved': ['hr'] });
    expectTold(await act(() => post(W.admin, `/hrms/exits/${caseA.id}/waive-notice`, { newLastDay: ymd(5), reason: 'Agreed with them' })), { 'hrms.exit.waived': ['hr'] });
    expectTold(await act(() => post(W.hr, `/hrms/exits/${caseB.id}/withdraw`, { reason: 'They stay' })), { 'hrms.exit.withdrawn': ['admin'] });
    // Nobody but HR and the Super Admin may act.
    for (const who of [W.manager, W.finance, W.support, W.vendor]) {
      const r = await act(() => post(who, `/hrms/exits/${caseA.id}/withdraw`, { reason: 'No' }));
      expect(r.res.status, who.key).toBe(403);
      nobody(r);
    }
  });

  it('an exit interview is told to the person who will hold it, and the last-day reminder goes to HR and the Super Admin, not the leaver', async () => {
    const sched = await act(() => post(W.hr, `/hrms/exits/${caseA.id}/interview/schedule`, { scheduledFor: `${ymd(3)}T10:00`, conductedBy: idOf.admin }));
    expect(sched.res.status).toBe(200);
    expectTold(sched, { 'hrms.exit.interview': ['admin'] });
    const last = ymd(5);
    const job = await act(() => runWithTenant(tenantId, () => runExitAlerts({ tenantId, now: new Date(`${last}T12:00:00+05:30`) })));
    const told = byType(job)['hrms.exit.reminder'] || [];
    expect(told).toEqual(['admin', 'hr']);
    expect(Object.keys(byType(job))).toEqual(['hrms.exit.reminder']);
    expect(told).not.toContain(leaverA);
  });

  it('an asset handed back waits for approval: the other HR people and the Super Admin are told, not the person who recorded it or the one who held it', async () => {
    const serial = `LT-${Date.now()}`;
    const asset = ok(await post(W.hr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial, warrantyExpiry: ymd(20) }), 201);
    const loan = ok(await post(W.hr, `/hrms/assets/${asset.id}/assign`, { userId: W.tech.id }), 201);
    const back = await act(() => post(W.hr, `/hrms/assets/assignments/${loan.id}/return`, { conditionIn: 'good', outcome: 'available', serialSeen: serial, note: 'As inspected' }));
    expect(back.res.status).toBe(201);
    expectTold(back, { 'hrms.asset.return': ['admin'] });
    // The warranty ends inside the alert window: HR and the Super Admin are told once.
    const warranty = await act(() => runWithTenant(tenantId, () => runWarrantyAlerts({ tenantId, now: new Date() })));
    const told = byType(warranty)['hrms.asset.warranty'] || [];
    expect(told).toEqual(['admin', 'hr']);
    expect(Object.keys(byType(warranty))).toEqual(['hrms.asset.warranty']);
    nobody(await act(() => runWithTenant(tenantId, () => runWarrantyAlerts({ tenantId, now: new Date() }))));
  });
});

// ======================================================================================================
// Settlement, closing an exit, and the letter HR has ready
// ======================================================================================================

describe('settlement, closing an exit and a letter: the HR people who did not do it are asked or told; the leaver is told only of the letter', () => {
  let c1, c2, L1, L2, chn;
  const INCENTIVE = [{ op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 5000, reason: 'Approved by the sales head' }];
  /** One step of the flow: it must be accepted, and exactly these logins are told. */
  const step = async (run, expected) => {
    const r = await act(run);
    expect(r.res.status, `${r.res.req?.method} ${r.res.req?.path} ${JSON.stringify(r.res.body)}`).toBeLessThan(300);
    expectTold(r, expected);
    return r;
  };
  const setLastDay = (c) => Resignation.updateOne({ _id: c.id }, { $set: { lastDay: TODAY, confirmedLastDay: TODAY, proposedLastDay: TODAY } }).setOptions(X);

  beforeAll(async () => {
    chn = String((await User.findOne({ tenantId, email: 'hr@demo.local' }).setOptions(X)).branchId);
    const hrRole = ok(await get(W.admin, '/roles')).roles.find((r) => r.key === 'hr').id;
    for (const k of ['hr2', 'hr3']) {
      const created = ok(await post(W.admin, '/users', { name: `HR ${k}`, email: `${k}@demo.local`, roleId: hrRole, password: 'Passw0rd!', branchId: chn }), 201);
      keyById.set(created.user.id, k);
      idOf[k] = created.user.id;
      const login = ok(await api.post(`${V}/auth/login`).send({ email: `${k}@demo.local`, password: 'Passw0rd!' }));
      W[k] = { key: k, id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` } };
    }
    const open = new Set((await Resignation.find({ tenantId, open: true }).setOptions(X).select('userId').lean()).map((c) => String(c.userId)));
    [L1, L2] = ['anand', 'vignesh', 'dinesh', 'marketing', 'karuppasamy', 'muthu'].filter((k) => idOf[k] && !open.has(idOf[k]));
  });

  it('a settlement goes from HR to the other HR people, to the Super Admin, back to HR for the payment and on to everyone but the payer; the leaver hears nothing', async () => {
    const rec = await step(() => post(W.hr, '/hrms/exits', { userId: idOf[L1], resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), { 'hrms.exit.new': ['admin', 'hr2', 'hr3'] });
    c1 = ok(rec.res, 201);
    await step(() => post(W.hr2, `/hrms/exits/${c1.id}/review`, {}), { 'hrms.exit.review': ['admin'] });
    await step(() => post(W.admin, `/hrms/exits/${c1.id}/approve`, {}), { 'hrms.exit.approved': ['hr', 'hr2', 'hr3'] });
    await setLastDay(c1);
    const started = await step(() => post(W.hr, `/hrms/exits/${c1.id}/settlement`, {}), {});
    let sett = ok(started.res, 201);
    sett = ok((await step(() => put(W.hr, `/hrms/settlements/${sett.id}/lines`, { version: sett.version, ops: INCENTIVE }), {})).res);
    const verify = (stepKey) => step(() => post(W.hr, `/hrms/settlements/${sett.id}/verify`, { step: stepKey, version: sett.version }), stepKey === 'benefitsDeductions' ? { 'hrms.settlement.approval': ['hr2', 'hr3'] } : {});
    await verify('attendanceSalary');
    await verify('incentivesClaims');
    await verify('benefitsDeductions');
    await step(() => post(W.hr2, `/hrms/settlements/${sett.id}/hr-approve`, { version: sett.version }), { 'hrms.settlement.approval': ['admin'] });
    const fresh = ok(await get(W.hr, `/hrms/settlements/${sett.id}`));
    await step(() => post(W.admin, `/hrms/settlements/${sett.id}/approve`, { version: fresh.version }), { 'hrms.settlement.approved': ['hr', 'hr2', 'hr3'] });
    const approved = ok(await get(W.hr, `/hrms/settlements/${sett.id}`));
    await step(() => post(W.hr3, `/hrms/settlements/${sett.id}/payment`, { reference: `UTR-${Date.now()}`, date: TODAY, mode: 'bank', version: approved.version }), { 'hrms.settlement.paid': ['hr', 'hr2', 'admin'] });
    // Nobody else may touch it.
    for (const who of [W.manager, W.finance, W.vendor]) {
      const r = await act(() => post(who, `/hrms/settlements/${sett.id}/cancel`, { reason: 'Not mine to cancel' }));
      expect([403, 404], who.key).toContain(r.res.status);
      nobody(r);
    }
  });

  it('a letter released to the person is the one notice of the exit the leaver gets, in the app and only then', async () => {
    ok(await patch(W.hr, `/hrms/employees/${idOf[L1]}/profile`, { employeeCode: `EMP-${idOf[L1].slice(-6)}`, department: 'Sales', joinDate: ymd(-400) }));
    // The letter needs who signs it and an approved template (approved by a second person).
    ok(await put(W.hr, '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }));
    await post(W.hr, '/hrms/templates/defaults', {});
    for (const t of ok(await get(W.hr, '/hrms/templates')).items.filter((x) => x.type === 'relieving_letter' && x.status === 'draft')) ok(await post(W.hr2, `/hrms/templates/${t.id}/approve`));
    // A letter is made once the clearance is done: each item is cleared by HR, the handover is waived with its reason (the same people hold no other file).
    for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await put(W.hr, `/hrms/exits/${c1.id}/clearance/${key}`, { status: 'cleared' }));
    ok(await put(W.hr, `/hrms/exits/${c1.id}/clearance/work_handover`, { status: 'waived', reason: 'Handed over in person' }));
    ok(await put(W.hr, `/hrms/exits/${c1.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
    const made = ok(await post(W.hr, `/hrms/exits/${c1.id}/letters`, { type: 'relieving_letter' }), 201);
    await step(() => post(W.hr2, `/hrms/documents/${made.document.id}/approve`, {}), {});
    const released = await step(() => post(W.hr, `/hrms/documents/${made.document.id}/release`, {}), { 'hrms.document.ready': [L1] });
    expect(ok(released.res)).toMatchObject({ notified: true });
    expect(released.rows[0].link || '').toBe('');
  });

  it('cancelling a settlement asks everyone but the canceller; closing an exit early tells HR, switches the login off, and the closed login is told nothing after', async () => {
    const rec = await step(() => post(W.admin, '/hrms/exits', { userId: idOf[L2], resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), { 'hrms.exit.new': ['hr', 'hr2', 'hr3'] });
    c2 = ok(rec.res, 201);
    await step(() => post(W.hr, `/hrms/exits/${c2.id}/review`, {}), { 'hrms.exit.review': ['admin'] });
    await step(() => post(W.admin, `/hrms/exits/${c2.id}/approve`, {}), { 'hrms.exit.approved': ['hr', 'hr2', 'hr3'] });
    await setLastDay(c2);
    const sett = ok((await step(() => post(W.hr, `/hrms/exits/${c2.id}/settlement`, {}), {})).res, 201);
    await step(() => post(W.hr, `/hrms/settlements/${sett.id}/cancel`, { reason: 'Started for the wrong person' }), { 'hrms.settlement.cancelled': ['hr2', 'hr3', 'admin'] });
    await step(() => post(W.admin, `/hrms/exits/${c2.id}/complete`, { force: true, forceReason: 'Left without a handover' }), { 'hrms.exit.completed': ['hr', 'hr2', 'hr3'] });
    expect((await User.findOne({ _id: idOf[L2] }).setOptions(X)).status).toBe('disabled');
    // The closed login is in nobody's list any more: not the news, not a special day, not the salary slips.
    const news = await act(() => post(W.hr, '/hrms/announcements', { title: 'After the exit', body: 'Only for people still here.', category: 'company_news', publish: 'now' }));
    expect(byType(news)['hrms.announcement']).not.toContain(L2);
    expectTold(news, { 'hrms.announcement': await everyone('hr') });
  });
});

// ======================================================================================================
// After everything above
// ======================================================================================================

describe('the company at the end of it', () => {
  it('another company got nothing, the customer notices are untouched, and a partner login never got a notice of the people side', async () => {
    expect(await Notification.countDocuments({ tenantId: other.user.tenantId }).setOptions(X)).toBe(otherBefore);
    expect(await CustomerNotice.countDocuments({ tenantId }).setOptions(X)).toBe(0);
    const partnerIds = PARTNERS.map((k) => idOf[k]);
    const peopleSide = /^(attendance|leave|advance|payroll|holiday|birthday|hrms)\./;
    const leaked = await Notification.find({ tenantId, userId: { $in: partnerIds }, type: peopleSide, _id: { $gt: started } }).setOptions(X).lean();
    expect(leaked.map((n) => n.type)).toEqual([]);
  });

  it('the bell of each login lists only what it may read: nothing of HR’s administration for an employee, nothing of staff for a partner login', async () => {
    const adminTypes = /^hrms\.(exit|settlement|asset|grievance\.(new|assigned|activity))/;
    for (const key of ['staff', 'sales', 'manager', 'finance', 'tech', 'support']) {
      const items = ok(await get(W[key], '/notifications')).items;
      expect(items.filter((n) => adminTypes.test(n.type)).map((n) => n.type), key).toEqual([]);
    }
    for (const key of PARTNERS) {
      const items = ok(await get(W[key], '/notifications')).items;
      expect(items.filter((n) => /^(attendance|leave|advance|payroll|holiday|birthday|hrms)\./.test(n.type)).map((n) => n.type), key).toEqual([]);
    }
    const hrItems = ok(await get(W.hr, '/notifications')).items;
    expect(hrItems.some((n) => adminTypes.test(n.type))).toBe(true);
  });
});
