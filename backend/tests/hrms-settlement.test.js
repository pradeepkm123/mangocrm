import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification, User, Counter } from '../src/models/index.js';
import { Expense } from '../src/modules/billing-plus/model.js';
import { Payslip } from '../src/modules/hr/models.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { seedExits } from '../src/modules/hrms/exit-seed.js';
import { registerExitProvider, getExitProvider, readSettlement } from '../src/modules/hrms/exit-registry.js';
import { Settlement } from '../src/modules/hrms/settlement-models.js';
import { settlementProvider } from '../src/modules/hrms/settlement-index.js';
import { settlementBackupFilters } from '../src/modules/hrms/settlement-backup.js';
import { seedSettlements } from '../src/modules/hrms/settlement-seed.js';
import { totalsOf, applyOps, mergeRecalc, staleness, unexplained } from '../src/modules/hrms/settlement-lines.js';
import { LEGAL_BANNER, NEGATIVE_NOTICE, ASSET_NOTICE, DEFAULT_SETTINGS } from '../src/modules/hrms/settlement-catalog.js';
import { buildContext } from '../src/middleware/auth.js';

useTestApp();

/**
 * Phase H5 of the HRMS (docs/HRMS_PLAN.md): the full and final settlement of a leaver. HR and the Super Admin run all of it; the
 * employee whose exit it is has no page and is told nothing. Every figure a line carries is compared with a calculation made here,
 * independently of the code under test (the payroll result, the leave balance, the advance, the notice).
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const daysIn = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).getUTCDate(); };
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const month = ymd(0).slice(0, 7);
const prevMonth = shiftMonth(month, -1);
const monthDates = (m) => Array.from({ length: daysIn(m) }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`);
/** Last month's Monday to Saturday days (Sunday is the default week-off). */
const prevWorking = monthDates(prevMonth).filter((d) => dow(d) !== 0);
/** A YYYY-MM month in words ("December 2026"), or the month alone. */
const longMonth = (m, withYear = true) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const roundRupee = (p) => Math.round(p / 100) * 100;
/** A sum of money as the statement prints it. */
const rs = (paise) => `Rs. ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const binary = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const fetchUrl = (url) => api.get(url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse(binary);

/** The text of a PDF made by pdfkit: every shown string of every page, one per line. */
function pdfText(buf) {
  const s = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    let body;
    try { body = zlib.inflateSync(buf.subarray(start, end)).toString('latin1'); } catch { continue; }
    for (const t of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      let line = '';
      for (const h of t[1].matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], 'hex').toString('latin1');
      out.push(line);
    }
  }
  return out.join('\n');
}

let A; // the main company (billing on)
let other, otherHr, vendor, finance, granted, plain, keeper, auditor;
let tenantId;
let E1; // monthly salary with a leave day and an absent day last month
let E2; // structured salary with provident fund, a whole month present
const st = {}; // what one test leaves for the next (tests run in order)
const told = (userId, type) => Notification.find({ tenantId, userId, ...(type ? { type } : {}) }).setOptions(X).lean();
const auditRows = (id) => AuditLog.find({ tenantId, entity: 'Settlement', entityId: id }).sort({ createdAt: 1, _id: 1 }).setOptions(X).lean();

/** A new employee of the main company (with a sign-in). */
const newEmp = (extra = {}, role = 'sales_executive') => addMember(A.org, role, { title: 'Sales Executive', ...extra });
const setPay = async (emp, salary, rules = { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 }, org = A.org) => ok(await api.put(`${V}/payroll/employees/${emp.id}`).set(org.auth).send({ joinDate: '2024-01-01', salary, rules }));
const MONTHLY = { mode: 'monthly', pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' };
const mark = (userId, date, status, org = A.org) => api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId, date, status, reason: 'Test register' });
/** Marks a list of days, a few at a time. */
async function register(userId, days, status = 'present', org = A.org) {
  for (let i = 0; i < days.length; i += 6) {
    const rs6 = await Promise.all(days.slice(i, i + 6).map((d) => mark(userId, d, status, org)));
    for (const r of rs6) expect(r.status).toBe(200);
  }
}

/** A resignation recorded by HR, given 2 days ago with the company's 30 days of notice. */
const mkCase = async (emp, body = {}, who = A.hr) => ok(await post(who, '/hrms/exits', {
  userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', ...body,
}), 201);
const setLastDay = (c, day) => Resignation.updateOne({ _id: c.id }, { $set: { lastDay: day, confirmedLastDay: day, proposedLastDay: day } }).setOptions(X);
/** Reviewed by the second HR person, approved by the Super Admin, and its last working day moved to `lastDay` (tests set dates on the model). */
async function approvedCase(emp, { lastDay = ymd(0), body = {}, org = A } = {}) {
  const c = await mkCase(emp, body, org.hr);
  ok(await post(org.hr2, `/hrms/exits/${c.id}/review`, {}));
  ok(await post(org.admin, `/hrms/exits/${c.id}/approve`, {}));
  await setLastDay(c, lastDay);
  return c;
}
const start = (c, who = A.hr) => post(who, `/hrms/exits/${c.id}/settlement`, {});
const open = async (c, who = A.hr) => ok(await start(c, who), 201);
const read = async (id, who = A.hr) => ok(await get(who, `/hrms/settlements/${id}`));
const line = (s, key) => s.lines.find((l) => l.key === key);
const sum = (lines, side) => lines.filter((l) => l.side === side).reduce((a, l) => a + l.amountPaise, 0);
const lines = (who, s, ops, version = s.version) => put(who, `/hrms/settlements/${s.id}/lines`, { version, ops });
const confirm = async (s, who = A.hr) => {
  let cur = s;
  for (const step of ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']) cur = ok(await post(who, `/hrms/settlements/${s.id}/verify`, { step, version: s.version }));
  return cur;
};
const hrApprove = (s, who = A.hr2) => post(who, `/hrms/settlements/${s.id}/hr-approve`, { version: s.version });
const saApprove = (s, who = A.admin) => post(who, `/hrms/settlements/${s.id}/approve`, { version: s.version });
/** A settlement through to the Super Admin's approval (prepared by HR, approved by HR 2 and the Super Admin); `edit` is a list of line operations made before the confirmations. */
async function approvedSettlement(emp, opts = {}) {
  const org = opts.org || A;
  const c = await approvedCase(emp, { ...opts, org });
  let s = await open(c, org.hr);
  if (opts.edit) s = ok(await lines(org.hr, s, opts.edit));
  s = await confirm(s, org.hr);
  ok(await hrApprove(s, org.hr2));
  s = await read(s.id, org.hr);
  ok(await saApprove(s, org.admin));
  return { c, s: await read(s.id, org.hr) };
}
/** An earning typed by HR, so that the net is above zero whatever day of the month it is. */
const INCENTIVE = [{ op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 5000, reason: 'Approved by the sales head' }];
// The payment is recorded by a third person: not who prepared the figures (A.hr in these flows) and not who gave the HR approval (A.hr2), unless Super Admin.
const pay = (s, body = {}, who = A.hr3) => post(who, `/hrms/settlements/${s.id}/payment`, { reference: `UTR-${crypto.randomBytes(4).toString('hex')}`, date: ymd(0), mode: 'bank', version: s.version, ...body });
const pdfOf = async (who, id, mode) => {
  const o = ok(await get(who, `/hrms/settlements/${id}/statement/open`, mode ? { mode } : {}));
  const r = await fetchUrl(o.url);
  expect(r.status).toBe(200);
  return r.body;
};

beforeAll(async () => {
  const o = await newOrg('Settle');
  await setOrgPlan(o, 'enterprise');
  A = { org: o, admin: { ...o, id: o.user.id }, tenantId: o.user.tenantId };
  tenantId = new mongoose.Types.ObjectId(A.tenantId);
  A.hr = await addMember(o, 'hr');
  A.hr2 = await addMember(o, 'hr');
  A.hr3 = await addMember(o, 'hr');
  finance = await addMember(o, 'finance');
  granted = await addMember(o, 'sales_executive');
  const base = ok(await get(o, `/users/${granted.id}/features`));
  ok(await put(o, `/users/${granted.id}/features`, { permissions: [...base.effective, 'hrms.manage'] }));
  const plainRole = ok(await post(o, '/roles', { name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'payroll.manage'] }), 201);
  const email = `plain.${Date.now()}@example.com`;
  const created = ok(await post(o, '/users', { name: 'Plain Role', email, roleId: plainRole.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  plain = { id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` } };
  auditor = await addMember(o, 'sales_executive');
  keeper = await addMember(o, 'sales_executive');
  for (const [who, perm] of [[auditor, 'audit.view'], [keeper, 'settings.manage']]) {
    const b = ok(await get(o, `/users/${who.id}/features`));
    ok(await put(o, `/users/${who.id}/features`, { permissions: [...b.effective, perm] }));
  }
  other = await newOrg('SettleNeighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
  const v = ok(await post(o, '/billing/vendors', { name: 'Settle Vendor', phone: '9840077001' }), 201);
  const lg = ok(await post(o, `/partners/vendor/${v.id}/logins`, { name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
  const token = new URL(lg.devInviteLink).searchParams.get('token');
  vendor = { auth: { Authorization: `Bearer ${ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken}` } };

  // E1: 30,000 a month, no statutory lines. Last month every working day present, but one of leave and one with no attendance (absent): one free day, so one day is cut.
  E1 = await newEmp();
  await setPay(E1, { ...MONTHLY, monthly: 30000 });
  await register(E1.id, prevWorking.filter((d) => d !== prevWorking[1] && d !== prevWorking[2]));
  ok(await mark(E1.id, prevWorking[1], 'leave'));
  // E2: structured salary with provident fund, every working day of last month present.
  E2 = await newEmp();
  await setPay(E2, { mode: 'structured', basic: 15000, hra: 6000, allowances: 4000, pfEnabled: true, esiEnabled: false, ptEnabled: true, tdsMode: 'none' });
  await register(E2.id, prevWorking);
}, 240000);

afterEach(() => { vi.restoreAllMocks(); registerExitProvider('settlement', settlementProvider); });

// =====================================================================================================
describe('the exit area reads the settlement through ONE provider', () => {
  it('is registered when the module loads, under the name the exit area knows', () => {
    expect(getExitProvider('settlement')).toBe(settlementProvider);
    expect(() => registerExitProvider('settlement', settlementProvider)).not.toThrow();
  });
});

// =====================================================================================================
describe('the lines of a settlement, each against a calculation made here', () => {
  it('a part-month: the final salary is the month cut at the last working day, less the cuts for leave and absence', async () => {
    const c = await approvedCase(E1, { lastDay: `${prevMonth}-15` });
    const s = await open(c);
    st.c1 = c; st.s1 = s;
    expect(s).toMatchObject({ status: 'draft', version: 1, lastDay: `${prevMonth}-15`, caseNo: c.caseNo, employee: { id: E1.id } });
    expect(s.settlementNo).toMatch(/^SET-\d{4}-0001$/);
    const D = daysIn(prevMonth);
    const S = 3_000_000; // 30,000 rupees in paise
    const monthSalary = roundRupee((S * 15) / D); // 15 of the days are worked; the rest are "not employed"
    const cuts = roundRupee(((1 + 1) - 1) * (S / 30)); // one day of leave and one absent day, one of them free
    const final = line(s, 'final_salary');
    expect(final).toMatchObject({ side: 'earning', topic: 'salary', kind: 'system', amountPaise: monthSalary - cuts, systemPaise: monthSalary - cuts });
    expect(final.basis).toMatchObject({ month: prevMonth, daysInMonth: D, daysPaidFor: 15, leaveDays: 1, absentDays: 1, monthSalaryPaise: monthSalary, cutsPaise: cuts });
    expect(final.basis.summary).toMatch(/15 of \d+ days/);
    // The name of the line reads in words, from the real dates: the month and the days that are paid for, never "2026-12" or "1 to 01".
    expect(final.label).toBe(`Final salary for ${longMonth(prevMonth)} (1 to 15 ${longMonth(prevMonth, false)})`);
    // Nothing else is computed for this person: no statutory line, no overtime, no encashment, no advance, no asset.
    expect(s.lines.map((l) => l.key)).toEqual(['final_salary']);
    expect(s.totals).toEqual({ earningsPaise: monthSalary - cuts, deductionsPaise: 0, netPaise: monthSalary - cuts, direction: 'to_employee' });
    expect(s.notes.join(' ')).toMatch(/overtime|encash/i);
  });

  it('a part-month that ends on the last day of the month gives exactly the payroll result, for a monthly salary and for a structured one', async () => {
    // Monthly: the settlement for the whole of last month against the live payroll month.
    const live = ok(await get(A.org, `/payroll/months/${prevMonth}`));
    const row1 = live.rows.find((r) => r.userId === E1.id);
    await setLastDay(st.c1, `${prevMonth}-${String(daysIn(prevMonth)).padStart(2, '0')}`);
    const re = ok(await post(A.hr, `/hrms/settlements/${st.s1.id}/recalculate`, {}));
    expect(line(re, 'final_salary').amountPaise).toBe(row1.monthSalary - row1.cuts);
    expect(line(re, 'final_salary').label).toBe(`Final salary for ${longMonth(prevMonth)} (1 to ${daysIn(prevMonth)} ${longMonth(prevMonth, false)})`);
    expect(line(re, 'final_salary').basis).toMatchObject({ daysPaidFor: daysIn(prevMonth), cutsPaise: row1.cuts, leaveDays: row1.leave, absentDays: row1.absent });
    // Structured with provident fund and professional tax: the final salary and every statutory line are the payslip's.
    const c2 = await approvedCase(E2, { lastDay: `${prevMonth}-${String(daysIn(prevMonth)).padStart(2, '0')}` });
    const s2 = await open(c2);
    const slip = ok(await get(A.org, `/payroll/months/${prevMonth}/people/${E2.id}`));
    expect(line(s2, 'final_salary').amountPaise).toBe(slip.earned);
    expect(slip.earned).toBe(2_500_000); // 15,000 + 6,000 + 4,000, nobody absent
    const statutory = slip.deductions.filter((d) => ['pf', 'esi', 'pt', 'tds'].includes(d.key));
    expect(statutory.length).toBeGreaterThanOrEqual(1);
    expect(s2.lines.filter((l) => l.key.startsWith('stat:')).map((l) => [l.key, l.amountPaise]).sort()).toEqual(statutory.map((d) => [`stat:${d.key}`, d.amount]).sort());
    const pf = line(s2, 'stat:pf');
    expect(pf).toMatchObject({ side: 'deduction', topic: 'statutory', kind: 'system' });
    expect(pf.amountPaise).toBe(Math.round(1_500_000 * 0.12)); // provident fund is 12% of the basic of 15,000
    expect(s2.totals.netPaise).toBe(slip.earned - statutory.reduce((a, d) => a + d.amount, 0));
  });
});

// =====================================================================================================
describe('leave encashment, advances, payroll adjustments, notice and assets', () => {
  const setSettings = (body) => put(A.hr, '/hrms/settlements/settings', body);

  it('leave encashment: the balance of the year of the last day times the daily rate, for the leave types the company listed, capped and divided as the settings say', async () => {
    // Nothing is paid out until the company lists a type: the default is empty, and the note says why there is no line.
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 24000 });
    ok(await put(A.org, '/attendance/settings', { leaveTypes: [{ name: 'Casual Leave', paid: true, perYear: 12 }, { name: 'Sick Leave', paid: true }, { name: 'Earned Leave', paid: true, perYear: 15 }, { name: 'Unpaid Leave', paid: false }] }));
    const c = await approvedCase(e, { lastDay: `${prevMonth}-20` });
    let s = await open(c);
    expect(line(s, 'leave_encashment')).toBeUndefined();
    expect(s.notes.join(' ')).toMatch(/No leave type is marked as encashable/);
    // Two approved days and one waiting, all of Earned Leave, in the year of the last working day.
    const year = `${prevMonth}-20`.slice(0, 4);
    const apply = async (from, to) => ok(await api.post(`${V}/leave`).set(e.auth).send({ kind: 'leave', leaveType: 'Earned Leave', from, to, reason: 'Family function' }), 201);
    const first = await apply(prevWorking[5], prevWorking[6]);
    ok(await post(A.org, `/leave/${first.id}/decide`, { status: 'approved' }));
    await apply(prevWorking[8], prevWorking[8]); // stays pending: a pending request counts against the balance too
    const balances = ok(await get(e, '/leave/balances', { year }));
    const earned = balances.types.find((t) => t.type === 'Earned Leave');
    expect(earned).toMatchObject({ perYear: 15, taken: 2, pending: 1, left: 12 });
    // The company lists Earned Leave. The daily rate is the monthly salary over 30.
    expect(ok(await setSettings({ encashableLeaveTypes: ['Earned Leave'] }))).toMatchObject({ encashableLeaveTypes: ['Earned Leave'], dailyRateDays: 30, encashCapDays: null, recoverShortNotice: false });
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    const gross = 2_400_000;
    expect(line(s, 'leave_encashment')).toMatchObject({ side: 'earning', topic: 'leave_encashment', kind: 'system', amountPaise: Math.round((earned.left * gross) / 30) });
    expect(line(s, 'leave_encashment').amountPaise).toBe(960_000);
    expect(line(s, 'leave_encashment').basis).toMatchObject({ year, days: 12, availableDays: 12, capped: false, dailyRateDays: 30, dailyRatePaise: 80_000, monthlySalaryPaise: gross });
    expect(line(s, 'leave_encashment').basis.types).toEqual([{ type: 'Earned Leave', perYear: 15, taken: 2, pending: 1, left: 12 }]);
    // A cap on the days, and another divisor.
    ok(await setSettings({ encashCapDays: 5 }));
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(line(s, 'leave_encashment')).toMatchObject({ amountPaise: Math.round((5 * gross) / 30) });
    expect(line(s, 'leave_encashment').basis).toMatchObject({ days: 5, availableDays: 12, capped: true, capDays: 5 });
    expect(line(s, 'leave_encashment').basis.summary).toMatch(/capped at 5 days/);
    ok(await setSettings({ dailyRateDays: 26 }));
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(line(s, 'leave_encashment').amountPaise).toBe(Math.round((5 * gross) / 26));
    // Unpaid leave can not be listed, nor a type the company does not have; null puts the defaults back.
    expect((await setSettings({ encashableLeaveTypes: ['Unpaid Leave'] })).status).toBe(400);
    expect((await setSettings({ encashableLeaveTypes: ['Made Up Leave'] })).status).toBe(400);
    ok(await setSettings({ encashableLeaveTypes: [], dailyRateDays: null, encashCapDays: null }));
    expect(ok(await get(A.hr, '/hrms/settlements/settings'))).toMatchObject({ encashableLeaveTypes: [], dailyRateDays: DEFAULT_SETTINGS.dailyRateDays, encashCapDays: null });
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(line(s, 'leave_encashment')).toBeUndefined();
  }, 120000);

  it('an advance is what is still owed of it; payroll adjustments not paid yet come in as bonus, reimbursement and deduction lines; only an override LOWERS an advance', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    const adv = ok(await post(A.org, '/advances', { userId: e.id, amount: 6000, givenOn: ymd(0), note: 'Fuel and rent' }), 201);
    const bonus = ok(await post(A.org, '/payroll/adjustments', { userId: e.id, month: prevMonth, kind: 'bonus', amount: 1000, reason: 'Festival bonus' }), 201);
    const refund = ok(await post(A.org, '/payroll/adjustments', { userId: e.id, month: prevMonth, kind: 'reimbursement', amount: 300, reason: 'Travel bill' }), 201);
    const cut = ok(await post(A.org, '/payroll/adjustments', { userId: e.id, month, kind: 'deduction', amount: 250, reason: 'Damaged tool' }), 201);
    const c = await approvedCase(e, { lastDay: ymd(0) });
    let s = await open(c);
    const a = line(s, `advance:${adv.id}`);
    expect(a).toMatchObject({ side: 'deduction', topic: 'advance', kind: 'system', amountPaise: 600_000, capped: true, info: false });
    expect(a.basis).toMatchObject({ advanceId: adv.id, amountPaise: 600_000, recoveredPaise: 0, balancePaise: 600_000 });
    expect(line(s, `adj:${bonus.id}`)).toMatchObject({ side: 'earning', topic: 'bonus', amountPaise: 100_000 });
    expect(line(s, `adj:${refund.id}`)).toMatchObject({ side: 'earning', topic: 'reimbursement', amountPaise: 30_000 });
    expect(line(s, `adj:${cut.id}`)).toMatchObject({ side: 'deduction', topic: 'other', amountPaise: 25_000 });
    expect(line(s, `adj:${bonus.id}`).basis).toMatchObject({ kind: 'bonus', month: prevMonth, reason: 'Festival bonus' });
    // The totals are the sum of the lines: this is the independent addition.
    const earn = s.lines.filter((l) => l.side === 'earning').reduce((x, l) => x + l.amountPaise, 0);
    const ded = s.lines.filter((l) => l.side === 'deduction').reduce((x, l) => x + l.amountPaise, 0);
    expect(s.totals).toMatchObject({ earningsPaise: earn, deductionsPaise: ded, netPaise: earn - ded });
    expect(ded).toBeGreaterThanOrEqual(600_000 + 25_000);
    // The advance may be lowered with a reason (part of it was written off), never raised, and never removed.
    const over = await lines(A.hr, s, [{ op: 'override', key: a.key, amount: 6001, reason: 'Trying to raise it' }]);
    expect(over.status).toBe(400);
    expect(over.body.error.message).toMatch(/never raised/);
    expect((await lines(A.hr, s, [{ op: 'override', key: a.key, amount: 4000, reason: 'ok' }])).status).toBe(400);
    expect((await lines(A.hr, s, [{ op: 'remove', key: a.key }])).status).toBe(400);
    s = ok(await lines(A.hr, s, [{ op: 'override', key: a.key, amount: 4000, reason: 'Two thousand written off by the director' }]));
    expect(line(s, a.key)).toMatchObject({ amountPaise: 400_000, systemPaise: 600_000, override: { reason: 'Two thousand written off by the director', originalPaise: 600_000 } });
    expect(s.version).toBe(2);
    // Recalculating keeps the override.
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(line(s, a.key)).toMatchObject({ amountPaise: 400_000, override: { originalPaise: 600_000 } });
    s = ok(await lines(A.hr, s, [{ op: 'restore', key: a.key }]));
    expect(line(s, a.key)).toMatchObject({ amountPaise: 600_000, override: null });
    // A source that is gone leaves the line: the advance is cancelled in payroll (written off).
    ok(await api.patch(`${V}/advances/${adv.id}`).set(A.org.auth).send({ status: 'cancelled' }));
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(line(s, a.key)).toBeUndefined();
    expect(s.lines.find((l) => l.key === `adj:${bonus.id}`)).toBeTruthy();
  }, 120000);

  it('a notice that was not served is recovered at the daily rate only when the company says so, never when the notice was waived, and only ever lowered', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 30000 });
    const c = await approvedCase(e, { lastDay: `${prevMonth}-20` });
    let s = await open(c);
    expect(line(s, 'notice_recovery')).toBeUndefined(); // the company has not switched it on
    ok(await put(A.hr, '/hrms/settlements/settings', { recoverShortNotice: true }));
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    const r = await Resignation.findById(c.id).setOptions(X).lean();
    const endsOn = new Date(Date.parse(`${r.resignationDate}T00:00:00Z`) + r.noticePeriodDays * 864e5).toISOString().slice(0, 10);
    const shortBy = dayDiff(`${prevMonth}-20`, endsOn);
    expect(shortBy).toBeGreaterThan(0);
    expect(line(s, 'notice_recovery')).toMatchObject({ side: 'deduction', topic: 'notice', capped: true, amountPaise: shortBy * 100_000 });
    expect(line(s, 'notice_recovery').basis).toMatchObject({ noticeDays: 30, shortByDays: shortBy, dailyRatePaise: 100_000 });
    expect((await lines(A.hr, s, [{ op: 'override', key: 'notice_recovery', amount: shortBy * 1000 + 1, reason: 'Raised by mistake' }])).status).toBe(400);
    s = ok(await lines(A.hr, s, [{ op: 'override', key: 'notice_recovery', amount: 0, reason: 'The director waived the recovery' }]));
    expect(line(s, 'notice_recovery').amountPaise).toBe(0);
    // A waiver by the Super Admin takes the line away.
    await Resignation.updateOne({ _id: c.id }, { $set: { noticeWaiver: { waivedBy: A.admin.id, reason: 'Agreed', newLastDay: `${prevMonth}-20`, previousLastDay: r.lastDay, at: new Date() } } }).setOptions(X);
    s = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(line(s, 'notice_recovery')).toBeUndefined();
    expect(s.notes.join(' ')).toMatch(/waived the notice/);
    ok(await put(A.hr, '/hrms/settlements/settings', { recoverShortNotice: null }));
    expect(ok(await get(A.hr, '/hrms/settlements/settings')).recoverShortNotice).toBe(false);
  }, 120000);

  it('an unreturned asset is shown with no amount at all: its purchase value is in no figure and nowhere in the answer, and a recovery is a figure HR approves, naming the asset', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    const serial = `LT-${crypto.randomBytes(4).toString('hex')}`;
    const asset = ok(await post(A.hr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial, purchaseValue: 73456.78 }), 201);
    ok(await post(A.hr, `/hrms/assets/${asset.id}/assign`, { userId: e.id }), 201);
    const c = await approvedCase(e, { lastDay: ymd(0) });
    let s = await open(c);
    const row = s.lines.find((l) => l.key.startsWith('asset:'));
    expect(row).toMatchObject({ side: 'deduction', topic: 'asset', kind: 'system', amountPaise: 0, info: true });
    expect(row.basis).toMatchObject({ tag: asset.tag, notice: ASSET_NOTICE });
    expect(ASSET_NOTICE).toBe('Recovery amount: enter only an approved figure with a reason');
    // An information row can not be overridden or removed, and its purchase value is nowhere: not in a line, a basis or a summary.
    expect((await lines(A.hr, s, [{ op: 'override', key: row.key, amount: 500, reason: 'Purchase value of the laptop' }])).status).toBe(400);
    const everything = JSON.stringify(s) + JSON.stringify(await Settlement.findById(s.id).setOptions(X).lean());
    expect(everything).not.toMatch(/73456|73,456|7345678/);
    // A recovery: an approved figure with a reason that names the asset tag.
    const noTag = await lines(A.hr, s, [{ op: 'add', side: 'deduction', topic: 'asset', label: 'Laptop recovery', amount: 1200, reason: 'Laptop not returned in time' }]);
    expect(noTag.status).toBe(400);
    expect(noTag.body.error.message).toContain(asset.tag);
    s = ok(await lines(A.hr, s, [{ op: 'add', side: 'deduction', topic: 'asset', label: 'Laptop recovery', amount: 1200, reason: `Approved by the director for ${asset.tag}, charger missing` }]));
    const rec = s.lines.find((l) => l.kind === 'manual');
    expect(rec).toMatchObject({ side: 'deduction', topic: 'asset', amountPaise: 120_000 });
    expect(s.totals.deductionsPaise).toBe(120_000);
    expect(JSON.stringify(s)).not.toMatch(/73456|73,456|7345678/);
    // Someone who holds no asset has no asset recovery to enter.
    const e2 = await newEmp();
    await setPay(e2, { ...MONTHLY, monthly: 20000 });
    const none = await lines(A.hr, await open(await approvedCase(e2, { lastDay: ymd(0) })), [{ op: 'add', side: 'deduction', topic: 'asset', label: 'Laptop recovery', amount: 1200, reason: 'LT-0001 was not returned' }]);
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/no unreturned, damaged or missing asset/);
  }, 120000);
});

// =====================================================================================================
describe('who may use the settlements area', () => {
  it('HR and the Super Admin work every route; everybody else gets 403, a partner login too, and nothing changes', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    const c = await approvedCase(e, { lastDay: ymd(0) });
    const s = await open(c);
    const probes = [
      ['get', '/hrms/settlements'], ['get', '/hrms/settlements/settings'], ['put', '/hrms/settlements/settings', { recoverShortNotice: true }], ['post', `/hrms/exits/${c.id}/settlement`],
      ['get', `/hrms/settlements/${s.id}`], ['put', `/hrms/settlements/${s.id}/lines`, { version: 1, ops: [{ op: 'remove', key: 'manual-none' }] }], ['post', `/hrms/settlements/${s.id}/recalculate`],
      ['post', `/hrms/settlements/${s.id}/verify`, { step: 'attendanceSalary', version: 1 }], ['post', `/hrms/settlements/${s.id}/hr-approve`, { version: 1 }], ['post', `/hrms/settlements/${s.id}/approve`, { version: 1 }],
      ['post', `/hrms/settlements/${s.id}/payment`, { reference: 'UTR-1', date: ymd(0), mode: 'bank', version: 1 }], ['post', `/hrms/settlements/${s.id}/finance`], ['post', `/hrms/settlements/${s.id}/statement`],
      ['get', `/hrms/settlements/${s.id}/statement/open`], ['post', `/hrms/settlements/${s.id}/cancel`, { reason: 'Not needed any more' }],
    ];
    const before = { count: await Settlement.countDocuments({ tenantId }).setOptions(X), one: await Settlement.findById(s.id).setOptions(X).lean(), audit: await AuditLog.countDocuments({ tenantId, action: /^hrms\.settlement/ }).setOptions(X) };
    const people = { 'the person themselves': e, 'finance with payroll.manage': finance, 'a personal grant of hrms.manage': granted, 'a custom role listing hrms.manage': plain, 'a settings manager': keeper, 'an auditor': auditor };
    for (const [label, who] of Object.entries(people)) {
      for (const [method, path, body] of probes) {
        const r = await (method === 'get' ? get(who, path) : api[method](`${V}${path}`).set(who.auth).send(body || {}));
        expect(r.status, `${label} ${method} ${path}`).toBe(403);
        expect(r.body.error.message).toMatch(/hrms\.manage/);
      }
    }
    for (const [method, path, body] of probes) {
      const r = await (method === 'get' ? get(vendor, path) : api[method](`${V}${path}`).set(vendor.auth).send(body || {}));
      expect(r.status, `vendor ${method} ${path}`).toBe(403);
      expect(r.body.error.message).toMatch(/partner portal/i);
      expect((await (method === 'get' ? api.get(`${V}${path}`) : api[method](`${V}${path}`).send(body || {}))).status).toBe(401);
    }
    expect(await Settlement.countDocuments({ tenantId }).setOptions(X)).toBe(before.count);
    expect(await Settlement.findById(s.id).setOptions(X).lean()).toEqual(before.one);
    expect(await AuditLog.countDocuments({ tenantId, action: /^hrms\.settlement/ }).setOptions(X)).toBe(before.audit);
    // HR and the Super Admin reach the reading routes and the list.
    for (const who of [A.hr, A.admin]) {
      expect((await get(who, '/hrms/settlements')).status).toBe(200);
      expect((await get(who, `/hrms/settlements/${s.id}`)).status).toBe(200);
      expect((await get(who, '/hrms/settlements/settings')).status).toBe(200);
    }
    // The employee is told nothing, and the settlement of someone else's company is not found.
    expect(await Notification.countDocuments({ tenantId, userId: e.id, type: /^hrms\.settlement/ }).setOptions(X)).toBe(0);
    for (const who of [other, otherHr]) {
      expect((await get(who, `/hrms/settlements/${s.id}`)).status).toBe(404);
      expect((await start(c, who)).status).toBe(404);
      expect((await lines(who, s, [{ op: 'remove', key: 'manual-none' }])).status).toBe(404);
      expect((await post(who, `/hrms/settlements/${s.id}/cancel`, { reason: 'Not theirs to cancel' })).status).toBe(404);
      expect(ok(await get(who, '/hrms/settlements')).items).toEqual([]);
    }
  }, 120000);

  it('an HR person who is leaving does not find their own settlement: not by id, not in the list, not in a backup; the Super Admin may', async () => {
    const leaver = await addMember(A.org, 'hr');
    await setPay(leaver, { ...MONTHLY, monthly: 40000 });
    const c = await approvedCase(leaver, { lastDay: ymd(0) });
    expect((await start(c, leaver)).status).toBe(404); // not their own case
    expect((await start(c, leaver)).body.error.message).toMatch(/not found/i);
    const s = await open(c, A.hr2);
    expect((await get(leaver, `/hrms/settlements/${s.id}`)).status).toBe(404);
    expect((await put(leaver, `/hrms/settlements/${s.id}/lines`, { version: 1, ops: [{ op: 'remove', key: 'manual-none' }] })).status).toBe(404);
    expect((await post(leaver, `/hrms/settlements/${s.id}/verify`, { step: 'attendanceSalary', version: 1 })).status).toBe(404);
    expect((await post(leaver, `/hrms/settlements/${s.id}/cancel`, { reason: 'It is my own settlement' })).status).toBe(404);
    expect(ok(await get(leaver, '/hrms/settlements')).items.map((i) => i.id)).not.toContain(s.id);
    expect(ok(await get(A.hr2, '/hrms/settlements')).items.map((i) => i.id)).toContain(s.id);
    expect((await get(A.admin, `/hrms/settlements/${s.id}`)).status).toBe(200);
    // The filters of a backup leave it out for the person, and for anyone who is not HR; the Super Admin gets it.
    const ctx = (over) => ({ tenantId, userId: leaver.id, permissions: new Set(['hrms.manage']), roleKey: 'hr', ...over });
    expect(await settlementBackupFilters.Settlement(ctx())).toEqual({ userId: { $ne: leaver.id } });
    expect(await settlementBackupFilters.Settlement(ctx({ roleKey: 'tenant_admin' }))).toEqual({});
    expect(await settlementBackupFilters.Settlement(ctx({ permissions: new Set() }))).toEqual({ _id: { $in: [] } });
    const auditCut = await settlementBackupFilters.AuditLog(ctx());
    expect(JSON.stringify(auditCut)).toContain('Settlement');
    expect(await settlementBackupFilters.AuditLog(ctx({ userId: A.hr2.id }))).toEqual({});
  }, 120000);
});

// =====================================================================================================
describe('starting a settlement', () => {
  it('needs an approved resignation; one settlement per resignation even when two people start it at once; numbers run on', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    const c = await mkCase(e);
    // Recorded, reviewed: not yet.
    let r = await start(c);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/approved resignation/);
    ok(await post(A.hr2, `/hrms/exits/${c.id}/review`, {}));
    expect((await start(c)).status).toBe(409);
    ok(await post(A.admin, `/hrms/exits/${c.id}/approve`, {}));
    await setLastDay(c, ymd(0));
    // Nobody starts one for a resignation that does not exist.
    expect((await post(A.hr, `/hrms/exits/${NOBODY}/settlement`, {})).status).toBe(404);
    expect((await post(A.hr, '/hrms/exits/not-an-id/settlement', {})).status).toBeGreaterThanOrEqual(400);
    // Two requests at once: one settlement.
    const both = await Promise.all([start(c, A.hr), start(c, A.hr2)]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await Settlement.countDocuments({ tenantId, resignationId: c.id }).setOptions(X)).toBe(1);
    r = await start(c);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/already has a settlement \(SET-\d{4}-\d{4}\)/);
    const made = await Settlement.findOne({ tenantId, resignationId: c.id }).setOptions(X).lean();
    expect(made).toMatchObject({ status: 'draft', version: 1, caseNo: c.caseNo, sample: false });
    expect(String(made.userId)).toBe(e.id);
    expect(made.history.map((h) => h.type)).toEqual(['created']);
    // Numbers run on, per company and year, from a counter.
    const e2 = await newEmp();
    const s2 = await open(await approvedCase(e2, { lastDay: ymd(0) }));
    const n = (no) => Number(no.split('-')[2]);
    // (the request that lost the race for the same resignation may have used a number: a gap is possible, a repeat is not)
    expect(n(s2.settlementNo)).toBeGreaterThan(n(made.settlementNo));
    expect(await Counter.countDocuments({ tenantId, key: new RegExp(`^settlement:${ymd(0).slice(0, 4)}$`) }).setOptions(X)).toBe(1);
    // A withdrawn resignation has no settlement.
    const e3 = await newEmp();
    const c3 = await mkCase(e3);
    ok(await post(A.hr, `/hrms/exits/${c3.id}/withdraw`, { reason: 'They decided to stay' }));
    expect((await start(c3)).status).toBe(409);
  }, 120000);

  it('the list has no amounts, filters by status and search word, and refuses a NUL character; the counts follow the same rule', async () => {
    const e = await newEmp({ name: 'Zelda Quillfeather' });
    const s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    const list = ok(await get(A.hr, '/hrms/settlements', { q: 'Quillfeather' }));
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: s.id, settlementNo: s.settlementNo, status: 'draft', statusLabel: 'Draft', employee: { id: e.id }, confirmations: { done: 0, of: 3 }, hasStatement: false });
    expect(JSON.stringify(list)).not.toMatch(/amountPaise|totals|netPaise|earnings|Rs\./);
    expect(list.counts.draft).toBeGreaterThanOrEqual(1);
    expect(list.counts.all).toBe(Object.entries(list.counts).filter(([k]) => k !== 'all').reduce((a, [, v]) => a + v, 0));
    expect(ok(await get(A.hr, '/hrms/settlements', { status: 'paid', q: 'Quillfeather' })).items).toEqual([]);
    expect(ok(await get(A.hr, '/hrms/settlements', { q: s.caseNo })).items.map((i) => i.id)).toEqual([s.id]);
    expect((await get(A.hr, '/hrms/settlements', { q: 'a\u0000b' })).status).toBe(422);
    expect((await get(A.hr, '/hrms/settlements', { status: 'nonsense' })).status).toBe(422);
    expect((await get(A.hr, '/hrms/settlements', { limit: 1000 })).status).toBe(422);
  }, 60000);
});

// =====================================================================================================
describe('editing the lines', () => {
  it('the totals are always worked out on the server: a figure sent by the client is refused, and the totals equal the sum of the lines after every change', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    let s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    const op = { op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 1500, reason: 'Approved by the sales head' };
    for (const extra of [{ totals: { netPaise: 99 } }, { netPaise: 99 }, { earningsPaise: 1 }, { total: 5 }]) {
      const r = await put(A.hr, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: [op], ...extra });
      expect(r.status, JSON.stringify(extra)).toBe(422);
    }
    // Nor inside an operation: a line's amount is in rupees as `amount`, never paise.
    expect((await put(A.hr, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: [{ ...op, amountPaise: 150000 }] })).status).toBe(422);
    expect((await put(A.hr, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: [{ ...op, totals: 1 }] })).status).toBe(422);
    expect((await Settlement.findById(s.id).setOptions(X).lean()).version).toBe(1);
    // A real change: the totals are the lines' sum, in integer paise (rupees in, paise stored).
    const before = s.totals;
    s = ok(await lines(A.hr, s, [op, { op: 'add', side: 'deduction', topic: 'other', label: 'Canteen dues', amount: 99.99, reason: 'Unpaid canteen bill, approved by HR' }]));
    expect(s.version).toBe(2);
    expect(line(s, s.lines.find((l) => l.label === 'Quarter incentive').key).amountPaise).toBe(150_000);
    expect(s.lines.find((l) => l.label === 'Canteen dues').amountPaise).toBe(9_999);
    expect(s.totals).toEqual({ earningsPaise: sum(s.lines, 'earning'), deductionsPaise: sum(s.lines, 'deduction'), netPaise: sum(s.lines, 'earning') - sum(s.lines, 'deduction'), direction: 'to_employee' });
    expect(s.totals.netPaise).toBe(before.netPaise + 150_000 - 9_999);
    const stored = await Settlement.findById(s.id).setOptions(X).lean();
    expect(stored.totals).toEqual({ earningsPaise: s.totals.earningsPaise, deductionsPaise: s.totals.deductionsPaise, netPaise: s.totals.netPaise });
    // The pure function agrees with the server.
    expect(totalsOf(stored.lines)).toEqual(stored.totals);
  }, 60000);

  it('a manual line needs a reason of a few words, a name, a real amount and a topic HR may type; computed lines can only be overridden, with a reason', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    let s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    const base = { op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 1500, reason: 'Approved by the sales head' };
    const bad = async (patchIt, status, match) => {
      const r = await lines(A.hr, s, [{ ...base, ...patchIt }]);
      expect(r.status, JSON.stringify(patchIt)).toBe(status);
      if (match) expect(r.body.error.message).toMatch(match);
    };
    await bad({ reason: 'ok' }, 400, /Say why this line is there/);
    await bad({ reason: '   \n  ' }, 400, /Say why/);
    await bad({ reason: undefined }, 422);
    await bad({ amount: 0 }, 400, /above zero/);
    await bad({ amount: -5 }, 422);
    await bad({ label: '   ' }, 422);
    await bad({ topic: 'salary' }, 400, /typed by hand is one of/);
    await bad({ topic: 'leave_encashment' }, 400);
    await bad({ side: 'deduction', topic: 'incentive' }, 400);
    await bad({ side: 'sideways' }, 422);
    await bad({ amount: 1e9 }, 422);
    // The reason of one line typed with line breaks stays one line.
    s = ok(await lines(A.hr, s, [{ ...base, reason: 'Approved by the\nsales head\r\nlast week' }]));
    const typed = s.lines.find((l) => l.kind === 'manual');
    expect(typed.reason).toBe('Approved by the sales head last week');
    // Change it: a shorter reason is refused; the others keep.
    expect((await lines(A.hr, s, [{ op: 'change', key: typed.key, reason: 'no' }])).status).toBe(400);
    expect((await lines(A.hr, s, [{ op: 'change', key: typed.key, amount: 0 }])).status).toBe(400);
    s = ok(await lines(A.hr, s, [{ op: 'change', key: typed.key, amount: 2000, label: 'Quarter incentive (revised)' }]));
    expect(line(s, typed.key)).toMatchObject({ amountPaise: 200_000, label: 'Quarter incentive (revised)', reason: 'Approved by the sales head last week' });
    // A computed line: changed only by an override with a reason; never removed; a manual one is removed, not overridden.
    expect((await lines(A.hr, s, [{ op: 'change', key: 'final_salary', amount: 100 }])).status).toBe(400);
    expect((await lines(A.hr, s, [{ op: 'remove', key: 'final_salary' }])).status).toBe(400);
    expect((await lines(A.hr, s, [{ op: 'override', key: 'final_salary', amount: 100, reason: 'no' }])).status).toBe(400);
    expect((await lines(A.hr, s, [{ op: 'override', key: typed.key, amount: 100, reason: 'Trying to override a typed line' }])).status).toBe(400);
    expect((await lines(A.hr, s, [{ op: 'restore', key: 'final_salary' }])).status).toBe(409);
    expect((await lines(A.hr, s, [{ op: 'remove', key: 'manual-deadbeef' }])).status).toBe(404);
    expect((await lines(A.hr, s, [{ op: 'change', key: typed.key, label: 'Quarter incentive (revised)' }])).status).toBe(400); // nothing changed
    const was = line(s, 'final_salary');
    s = ok(await lines(A.hr, s, [{ op: 'override', key: 'final_salary', amount: was.amountPaise / 100 + 500, reason: 'Agreed with the employee in writing' }]));
    expect(line(s, 'final_salary')).toMatchObject({ amountPaise: was.amountPaise + 50_000, systemPaise: was.systemPaise, kind: 'system', override: { reason: 'Agreed with the employee in writing', originalPaise: was.systemPaise } });
    s = ok(await lines(A.hr, s, [{ op: 'remove', key: typed.key }]));
    expect(s.lines.find((l) => l.kind === 'manual')).toBeUndefined();
    // Too many changes at once, none at all, and an empty string that is not a figure.
    expect((await lines(A.hr, s, Array.from({ length: 51 }, () => base))).status).toBe(422);
    expect((await lines(A.hr, s, [])).status).toBe(422);
    expect((await lines(A.hr, s, [{ op: 'add', side: 'earning', topic: 'incentive', label: 'x', amount: '', reason: 'Approved by the sales head' }])).status).toBe(422); // refused before it is read as a figure (an override could empty a line; see hrms-settlement-review)
    // Every change is in the history with the figures before and after.
    const hist = (await read(s.id)).history.filter((h) => h.type === 'lines_changed');
    expect(hist.length).toBe(4);
    expect(hist.at(-1).lines).toEqual([expect.objectContaining({ change: 'removed', before: expect.objectContaining({ amountPaise: 200_000 }) })]);
    expect(hist.find((h) => h.lines.some((l) => l.key === 'final_salary')).lines[0]).toMatchObject({ change: 'changed', before: { amountPaise: was.amountPaise }, after: { amountPaise: was.amountPaise + 50_000, overridden: true } });
  }, 120000);

  it('a screen that looked at older figures can not save over them, and two saves at once give one winner', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    const s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    const add = (amount) => lines(A.hr, s, [{ op: 'add', side: 'earning', topic: 'bonus', label: `Bonus ${amount}`, amount, reason: 'Approved by the director' }], 1);
    const race = await Promise.all([add(100), add(200), add(300)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const won = race.find((r) => r.status === 200).body.data;
    expect(won.version).toBe(2);
    expect(won.lines.filter((l) => l.kind === 'manual')).toHaveLength(1);
    const lost = race.find((r) => r.status === 409);
    expect(lost.body.error.message).toMatch(/changed by someone else/);
    const later = await add(400); // the same stale screen, a moment later: told which version is current
    expect(later.status).toBe(409);
    expect(later.body.error.details).toMatchObject({ version: 2 });
    expect((await Settlement.findById(s.id).setOptions(X).lean()).lines.filter((l) => l.kind === 'manual')).toHaveLength(1);
    // A stale recalculation, too.
    expect((await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, { version: 1 })).status).toBe(409);
  }, 60000);
});

// =====================================================================================================
describe('confirming and approving', () => {
  const flowEmp = async () => { const e = await newEmp(); await setPay(e, { ...MONTHLY, monthly: 20000 }); return e; };
  const verify = (s, step, who = A.hr, extra = {}) => post(who, `/hrms/settlements/${s.id}/verify`, { step, version: s.version, ...extra });

  it('three separate confirmations, then HR (not the person who prepared the figures), then the Super Admin (and only the Super Admin); each is told in the bell with no amount', async () => {
    const e = await flowEmp();
    const c = await approvedCase(e, { lastDay: ymd(0) });
    const s = await open(c); // prepared by HR
    expect(s.approvals.preparedBy).toMatchObject({ id: A.hr.id });
    expect(s.can).toMatchObject({ verify: true, hrApprove: false, superAdminApprove: false });
    // Too early.
    expect((await hrApprove(s)).status).toBe(409);
    expect((await saApprove(s, A.hr)).status).toBe(403);
    expect((await saApprove(s, A.admin)).status).toBe(409);
    expect((await verify(s, 'attendanceSalary', A.hr, { version: 9 })).status).toBe(409);
    expect((await verify(s, 'nonsense')).status).toBe(422);
    expect((await post(A.hr, `/hrms/settlements/${s.id}/verify`, { step: 'attendanceSalary' })).status).toBe(422);
    // Confirmation one, with a note: recorded with the person and the time.
    let v = ok(await verify(s, 'attendanceSalary', A.hr2, { note: 'Checked against the register' }));
    expect(v.status).toBe('draft');
    expect(v.verification.find((x) => x.key === 'attendanceSalary')).toMatchObject({ done: true, by: { id: A.hr2.id }, note: 'Checked against the register', at: expect.any(String) });
    expect(v.verification.filter((x) => x.done)).toHaveLength(1);
    expect((await verify(s, 'attendanceSalary', A.hr2)).status).toBe(409); // again
    expect((await hrApprove(s)).status).toBe(409); // two of three is not enough
    v = ok(await verify(s, 'incentivesClaims', A.hr));
    expect(v.status).toBe('draft');
    expect((await hrApprove(s)).status).toBe(409);
    const mine = async (who, type) => (await told(who.id, type)).filter((n) => n.body.startsWith(s.settlementNo));
    expect(await mine(A.hr2, 'hrms.settlement.approval')).toHaveLength(0);
    v = ok(await verify(s, 'benefitsDeductions', A.hr));
    expect(v.status).toBe('verified');
    expect(v.can).toMatchObject({ hrApprove: false, verify: false }); // the preparer is looking: the approval is another person's
    expect((await read(s.id, A.hr2)).can).toMatchObject({ hrApprove: true, verify: false });
    // The third confirmation tells the other HR people (not the person who prepared it, not the employee, not finance).
    const note = await mine(A.hr2, 'hrms.settlement.approval');
    expect(note).toHaveLength(1);
    expect(note[0]).toMatchObject({ title: 'A settlement needs your approval', body: `${s.settlementNo} (${c.caseNo})`, link: `/hrms/settlements?settlement=${s.id}` });
    expect(await mine(A.hr, 'hrms.settlement.approval')).toHaveLength(0);
    for (const who of [e, finance, keeper, granted, auditor]) expect(await told(who.id, 'hrms.settlement.approval'), who.id).toHaveLength(0);
    // The preparer can not approve their own figures; another HR person can.
    const self = await hrApprove(s, A.hr);
    expect(self.status).toBe(403);
    expect(self.body.error.message).toMatch(/prepared the figures/);
    const hrOk = ok(await hrApprove(s, A.hr2));
    expect(hrOk).toMatchObject({ status: 'hr_approved' });
    expect(hrOk.approvals.hr).toMatchObject({ by: { id: A.hr2.id }, at: expect.any(String) });
    expect(await mine(A.admin, 'hrms.settlement.approval')).toHaveLength(1); // the Super Admin is asked
    expect((await hrApprove(s, A.hr2)).status).toBe(409); // again
    // The Super Admin's step is the Super Admin's: no HR person gives it, whoever they are.
    for (const who of [A.hr, A.hr2]) {
      const r = await saApprove(s, who);
      expect(r.status).toBe(403);
      expect(r.body.error.message).toMatch(/Only the Super Admin/);
    }
    expect((await Settlement.findById(s.id).setOptions(X).lean()).status).toBe('hr_approved');
    const done = ok(await saApprove(s, A.admin));
    expect(done).toMatchObject({ status: 'approved', approvals: { superAdmin: { by: { id: A.admin.id } } }, can: { pay: true, edit: true, statement: true } });
    expect((await saApprove(s, A.admin)).status).toBe(409);
    expect((await mine(A.hr, 'hrms.settlement.approved'))[0]).toMatchObject({ title: 'A settlement is approved: record the payment', body: `${s.settlementNo} (${c.caseNo})` });
    expect(await mine(A.admin, 'hrms.settlement.approved')).toHaveLength(0); // not the person who did it
    expect(await told(e.id)).toEqual([]);
    // The history names each step; the audit entries carry ids and actions, never a figure or a sentence anyone typed.
    expect((await read(s.id)).history.map((h) => h.type)).toEqual(['created', 'verified', 'verified', 'verified', 'verified', 'hr_approved', 'sa_approved']);
    const rows = await auditRows(s.id);
    expect(rows.map((r) => r.action).filter((x) => x !== 'hrms.settlement.view')).toEqual(['hrms.settlement.create', 'hrms.settlement.verify', 'hrms.settlement.verify', 'hrms.settlement.verify', 'hrms.settlement.verify', 'hrms.settlement.approve.hr', 'hrms.settlement.approve.sa']);
    expect(rows.filter((r) => r.action === 'hrms.settlement.view').length).toBe(2); // the two looks above, each recorded
    expect(rows.map((r) => `${r.summary} ${JSON.stringify(r.changes || '')}`).join(' ')).not.toMatch(/Rs\.|₹|amount|paise|\d{5,}/i);
    expect(rows.every((r) => r.changes === undefined)).toBe(true);
    const bells = await Notification.find({ tenantId, type: /^hrms\.settlement/ }).setOptions(X).lean();
    expect(bells.length).toBeGreaterThanOrEqual(3);
    expect(bells.every((b) => /^SET-\d{4}-\d{4} \(EXT-\d{4}-\d{4}\)$/.test(b.body))).toBe(true);
  }, 120000);

  it('the Super Admin may give both approvals of figures they prepared themselves', async () => {
    const e = await flowEmp();
    let s = await open(await approvedCase(e, { lastDay: ymd(0) }), A.admin);
    s = await confirm(s, A.admin);
    expect(s.can.hrApprove).toBe(true);
    expect(ok(await hrApprove(s, A.admin)).status).toBe('hr_approved');
    expect(ok(await saApprove(s, A.admin)).status).toBe('approved');
  }, 60000);

  it('nothing is approved while a line is unexplained, or while the last working day is still to come', async () => {
    // A person with no salary on record: the final salary needs someone to confirm the figure (0 is a figure).
    const none = await newEmp();
    let s = await open(await approvedCase(none, { lastDay: ymd(0) }));
    expect(line(s, 'final_salary')).toMatchObject({ amountPaise: 0, needsConfirmation: true, confirmed: false });
    expect(s.readiness.map((b) => b.code)).toContain('verification');
    s = await confirm(s);
    const r = await hrApprove(s, A.hr2);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('SETTLEMENT_NOT_READY');
    expect(r.body.error.details.blockers).toEqual([expect.objectContaining({ code: 'unexplained', key: 'final_salary' })]);
    expect(r.body.error.message).toMatch(/Confirm this line/);
    expect((await unexplained(s.lines)).length).toBe(1);
    s = ok(await lines(A.hr, s, [{ op: 'override', key: 'final_salary', amount: 0, reason: 'No salary on record: nothing is owed' }]));
    expect(line(s, 'final_salary')).toMatchObject({ confirmed: true, amountPaise: 0 });
    expect(s.status).toBe('draft'); // the figures changed: confirm again
    s = await confirm(s);
    expect(ok(await hrApprove(s, A.hr2)).status).toBe('hr_approved');
    // A last working day that has not come: the figures are an estimate.
    const soon = await flowEmp();
    const c = await approvedCase(soon, { lastDay: ymd(5) });
    s = await open(c);
    expect(s.readiness.map((b) => b.code)).toContain('last_day');
    s = await confirm(s);
    const early = await hrApprove(s, A.hr2);
    expect(early.status).toBe(409);
    expect(early.body.error.details.blockers.map((b) => b.code)).toEqual(['last_day']);
    // The day comes (the last day is moved up): a recalculation sees the new day and asks for the confirmations again.
    await setLastDay(c, ymd(0));
    const re = ok(await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(re).toMatchObject({ status: 'draft', lastDay: ymd(0), version: 2 });
    expect(re.verification.every((x) => !x.done)).toBe(true);
    s = await confirm(re);
    expect(ok(await hrApprove(s, A.hr2)).status).toBe('hr_approved');
  }, 120000);

  it('a source that changed since the figures were made is found at each approval: 409 with the differences, and a recalculation starts again', async () => {
    const e = await flowEmp();
    let s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    s = await confirm(s);
    expect(ok(await get(A.hr, `/hrms/settlements/${s.id}`)).freshness).toMatchObject({ stale: false, differences: [] });
    // A bonus is recorded in payroll for a month payroll has not paid.
    const bonus = ok(await post(A.org, '/payroll/adjustments', { userId: e.id, month: ymd(0).slice(0, 7), kind: 'bonus', amount: 700, reason: 'Late bonus' }), 201);
    const seen = ok(await get(A.hr, `/hrms/settlements/${s.id}`));
    expect(seen.freshness).toMatchObject({ stale: true, differences: [{ key: `adj:${bonus.id}`, change: 'new', nowPaise: 70_000 }] });
    const r = await hrApprove(s, A.hr2);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('SETTLEMENT_STALE');
    expect(r.body.error.details.differences).toEqual([expect.objectContaining({ key: `adj:${bonus.id}`, change: 'new' })]);
    expect((await Settlement.findById(s.id).setOptions(X).lean()).status).toBe('verified'); // nothing moved
    // Recalculate: the new line is in, the confirmations are cleared (a figure changed).
    let re = ok(await post(A.hr2, `/hrms/settlements/${s.id}/recalculate`, {}));
    expect(re).toMatchObject({ status: 'draft', version: 2 });
    expect(line(re, `adj:${bonus.id}`).amountPaise).toBe(70_000);
    expect(re.history.at(-1)).toMatchObject({ type: 'recalculated', lines: [expect.objectContaining({ key: `adj:${bonus.id}`, change: 'added' })] });
    re = await confirm(re, A.hr);
    expect((await hrApprove(re, A.hr2)).status).toBe(403); // HR 2 made the recalculation: they prepared these figures
    expect(ok(await hrApprove(re, A.hr)).status).toBe('hr_approved');
  }, 120000);

  it('any change after the confirmations or approvals clears them, and the person who changed the figures is then the preparer', async () => {
    const e = await flowEmp();
    let s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    s = await confirm(s);
    const second = ok(await hrApprove(s, A.hr2));
    expect(second.status).toBe('hr_approved');
    // HR 2 adds a line: back to a draft, nothing confirmed, nothing approved; the old version can approve nothing.
    const edited = ok(await lines(A.hr2, second, [{ op: 'add', side: 'earning', topic: 'bonus', label: 'Goodwill', amount: 100, reason: 'Approved by the director' }]));
    expect(edited).toMatchObject({ status: 'draft', version: second.version + 1, approvals: { hr: null, superAdmin: null, preparedBy: { id: A.hr2.id } } });
    expect(edited.verification.every((x) => !x.done)).toBe(true);
    const stored = await Settlement.findById(s.id).setOptions(X).lean();
    expect(stored).toMatchObject({ status: 'draft', hrApprovedBy: null, hrApprovedAt: null, saApprovedBy: null });
    expect(stored.verification?.attendanceSalary).toBeUndefined();
    expect(edited.history.at(-1).summary).toMatch(/confirmations and approvals were cleared/);
    expect((await saApprove(second, A.admin)).status).toBe(409);
    // HR 2 prepared it now: HR 2 can not approve, HR 1 can.
    const again = await confirm(edited, A.hr);
    expect((await hrApprove(again, A.hr2)).status).toBe(403);
    expect(ok(await hrApprove(again, A.hr)).status).toBe('hr_approved');
  }, 120000);

  it('two people confirming the same step, approving or giving the last approval at once: one wins, the other gets 409', async () => {
    const e = await flowEmp();
    let s = await open(await approvedCase(e, { lastDay: ymd(0) }));
    const twice = await Promise.all([verify(s, 'attendanceSalary', A.hr), verify(s, 'attendanceSalary', A.hr2)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Settlement.findById(s.id).setOptions(X).lean()).history.filter((h) => h.type === 'verified')).toHaveLength(1);
    await verify(s, 'incentivesClaims', A.hr);
    // The third confirmation made by two people at the same moment: the settlement is verified exactly once.
    const last = await Promise.all([verify(s, 'benefitsDeductions', A.hr), verify(s, 'benefitsDeductions', A.hr2)]);
    expect(last.map((r) => r.status).sort()).toEqual([200, 409]);
    s = await read(s.id);
    expect(s.status).toBe('verified');
    expect(s.history.filter((h) => h.summary.startsWith('All three'))).toHaveLength(1);
    expect((await told(A.hr2.id, 'hrms.settlement.approval')).filter((n) => n.body.startsWith(s.settlementNo))).toHaveLength(1);
    const appr = await Promise.all([hrApprove(s, A.hr2), hrApprove(s, A.admin)]);
    expect(appr.map((r) => r.status).sort()).toEqual([200, 409]);
    s = await read(s.id);
    expect(s.status).toBe('hr_approved');
    const sa = await Promise.all([saApprove(s, A.admin), saApprove(s, A.admin)]);
    expect(sa.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await read(s.id)).status).toBe('approved');
  }, 120000);
});

// =====================================================================================================
describe('the payment, and what Finance is told', () => {
  let B; // a company whose plan has no billing
  const flowEmp = async (org = A) => { const e = await addMember(org.org, 'sales_executive', { title: 'Sales Executive' }); await setPay(e, { ...MONTHLY, monthly: 20000 }, undefined, org.org); return e; };
  const expensesOf = (s) => Expense.find({ tenantId, category: 'Employee settlement', description: `Full and final settlement ${s.settlementNo}` }).setOptions(X).lean();
  beforeAll(async () => {
    const o = await newOrg('SettleFree');
    await setOrgPlan(o, 'free');
    B = { org: o, admin: { ...o, id: o.user.id } };
    B.hr = await addMember(o, 'hr');
    B.hr2 = await addMember(o, 'hr');
    B.hr3 = await addMember(o, 'hr');
  }, 60000);

  it('is one move from approved to paid: a wrong day, mode or reference is refused, and three people recording it at once give one winner', async () => {
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE });
    const net = s.totals.netPaise;
    expect(net).toBeGreaterThanOrEqual(500_000);
    // A settlement that is not approved yet is not paid.
    const draft = await open(await approvedCase(await flowEmp(), { lastDay: ymd(0) }));
    expect((await pay(draft)).status).toBe(409);
    for (const [body, status] of [[{ reference: '' }, 422], [{ reference: '   ' }, 422], [{ mode: 'barter' }, 422], [{ date: ymd(1) }, 422], [{ date: ymd(-3) }, 422], [{ date: 'yesterday' }, 422], [{ version: 99 }, 409], [{ note: 'x'.repeat(301) }, 422], [{ reference: 'R'.repeat(61) }, 422]]) {
      expect((await pay(s, body)).status, JSON.stringify(body)).toBe(status);
    }
    expect((await post(A.hr, `/hrms/settlements/${s.id}/payment`, { reference: 'UTR-X', date: ymd(0), mode: 'bank' })).status).toBe(422); // the version is part of it
    expect((await Settlement.findById(s.id).setOptions(X).lean()).status).toBe('approved');
    const race = await Promise.all([pay(s, { reference: 'UTR-A 100' }), pay(s, { reference: 'UTR-B 200', mode: 'upi' }), pay(s, { reference: 'UTR-C 300', mode: 'cash' }, A.admin)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const paid = race.find((r) => r.status === 200).body.data;
    expect(paid).toMatchObject({ status: 'paid', payment: { date: ymd(0), netPaise: net, direction: 'to_employee', finance: { state: 'posted' }, recordedBy: { id: expect.any(String) } } });
    const stored = await Settlement.findById(s.id).setOptions(X).lean();
    expect(stored.status).toBe('paid');
    expect(stored.payment.referenceKey).toBe(stored.payment.reference.replace(/\s+/g, '').toLowerCase());
    expect(stored.history.filter((h) => h.type === 'paid')).toHaveLength(1);
    expect((await pay(s, { reference: 'UTR-D 400' })).status).toBe(409); // again
    // Nothing can change a paid settlement.
    expect((await lines(A.hr, paid, [{ op: 'add', side: 'earning', topic: 'bonus', label: 'Late', amount: 5, reason: 'Added after payment' }])).status).toBe(409);
    expect((await post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: 'Cancelled after the payment' })).status).toBe(409);
    expect((await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {})).status).toBe(409);
    expect((await confirm(paid).catch((err) => ({ status: /409/.test(String(err)) ? 409 : 0 }))).status).toBe(409);
    expect((await hrApprove(paid)).status).toBe(409);
    // The audit entry names the mode, never the reference or an amount.
    const row = (await auditRows(s.id)).find((r) => r.action === 'hrms.settlement.payment');
    expect(row.summary).toMatch(/^Recorded the payment \((bank|upi|cash)\) \(SET-\d{4}-\d{4}\)$/);
    // Every other person who works HR is told (the Super Admin too); the one who recorded it is not.
    const by = paid.payment.recordedBy.id;
    const mine = async (who) => (await told(who.id, 'hrms.settlement.paid')).filter((n) => n.body.startsWith(s.settlementNo));
    for (const who of [A.hr, A.hr2, A.hr3, A.admin]) expect(await mine(who), who.id).toHaveLength(who.id === by ? 0 : 1);
  }, 120000);

  it('is recorded by a third hand: not the person who prepared the figures, not the one who gave the HR approval, unless the Super Admin', async () => {
    // Before this rule any HR person, the preparer included, could record the payment, so one person could prepare the figures and pay them
    // (with a second to approve): now the figures are prepared, approved and paid by three different people.
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE }); // prepared by HR, HR-approved by HR 2, approved by the Super Admin
    expect(s.approvals).toMatchObject({ preparedBy: { id: A.hr.id }, hr: { by: { id: A.hr2.id } }, superAdmin: { by: { id: A.admin.id } } });
    for (const who of [A.hr, A.hr2]) {
      const r = await pay(s, {}, who);
      expect(r.status, who.id).toBe(403);
      expect(r.body.error.message).toMatch(/three different people/);
      expect((await read(s.id, who)).can.pay, who.id).toBe(false);
    }
    expect((await read(s.id, A.hr3)).can.pay).toBe(true);
    expect((await read(s.id, A.admin)).can.pay).toBe(true);
    const stored = await Settlement.findById(s.id).setOptions(X).lean();
    expect(stored.status).toBe('approved'); // nothing was recorded, no entry was made
    expect(stored.history.filter((h) => h.type === 'paid')).toHaveLength(0);
    expect(await expensesOf(s)).toHaveLength(0);
    // A third HR person records it.
    const paid = ok(await pay(s, {}, A.hr3));
    expect(paid.payment.recordedBy.id).toBe(A.hr3.id);
    // The Super Admin may record a payment too, whoever prepared and approved the figures.
    const two = await approvedSettlement(await flowEmp(), { lastDay: ymd(0), edit: INCENTIVE });
    expect(ok(await pay(two.s, {}, A.admin)).payment.recordedBy.id).toBe(A.admin.id);
  }, 120000);

  it('a settlement the Super Admin prepared and approved themselves is paid by an HR person: the rule shuts out only the preparer and the HR approver', async () => {
    const e = await flowEmp();
    const c = await approvedCase(e, { lastDay: ymd(0) });
    let s = await open(c, A.admin); // the Super Admin prepares (and so may give the HR approval as well)
    s = ok(await lines(A.admin, s, INCENTIVE));
    s = await confirm(s, A.admin);
    ok(await hrApprove(s, A.admin));
    s = await read(s.id, A.admin);
    ok(await saApprove(s, A.admin));
    s = await read(s.id, A.admin);
    expect((await pay(s, {}, A.hr)).status).toBe(200); // HR was neither the preparer nor the HR approver
  }, 120000);

  it('one expense entry, made once: the net, the reference and the day, in the category Employee settlement; retried any number of times it stays one', async () => {
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE });
    const net = s.totals.netPaise;
    const paid = ok(await pay(s, { reference: 'NEFT 778899', mode: 'bank' }));
    expect(paid.payment.finance).toMatchObject({ state: 'posted', label: 'Recorded in Finance as one expense entry.', expenseId: expect.any(String) });
    let rows = await expensesOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'Employee settlement', amount: net, total: net, reference: 'NEFT 778899', mode: 'Bank transfer', payee: (await User.findById(e.id).setOptions(X).lean()).name });
    expect(String(rows[0]._id)).toBe(paid.payment.finance.expenseId);
    expect(rows[0].date.toISOString()).toBe(new Date(`${ymd(0)}T00:00:00+05:30`).toISOString());
    // The category was added to the company's list, once.
    const categories = ok(await get(A.org, '/billing/expense-categories'));
    expect(categories.filter((c) => c === 'Employee settlement')).toHaveLength(1);
    // A retry, ten retries, and ten at once: still one entry, and the same answer.
    expect(ok(await post(A.hr, `/hrms/settlements/${s.id}/finance`, {})).payment.finance.state).toBe('posted');
    const many = await Promise.all(Array.from({ length: 5 }, (_, i) => post(i % 2 ? A.hr : A.hr2, `/hrms/settlements/${s.id}/finance`, {})));
    expect(many.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    rows = await expensesOf(s);
    expect(rows).toHaveLength(1);
    // Not before the payment.
    const later = await open(await approvedCase(await flowEmp(), { lastDay: ymd(0) }));
    expect((await post(A.hr, `/hrms/settlements/${later.id}/finance`, {})).status).toBe(409);
  }, 120000);

  it('what is shown, printed, paid and entered in Finance is what the lines add up to, even if a stored total were wrong', async () => {
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE });
    const net = s.totals.netPaise;
    expect(net).toBeGreaterThan(0);
    expect(net).toBe(sum(s.lines, 'earning') - sum(s.lines, 'deduction'));
    // The stored figure is made wrong behind the application's back.
    await Settlement.updateOne({ _id: s.id }, { $set: { 'totals.netPaise': 123, 'totals.earningsPaise': 456 } }).setOptions(X);
    expect((await read(s.id)).totals).toMatchObject({ netPaise: net, earningsPaise: sum(s.lines, 'earning'), deductionsPaise: sum(s.lines, 'deduction') });
    const text = pdfText(await (async () => { ok(await post(A.hr, `/hrms/settlements/${s.id}/statement`, {}), 201); return pdfOf(A.hr, s.id); })());
    expect(text).toContain(rs(net));
    expect(text).not.toContain(rs(123));
    const paid = ok(await pay(s));
    expect(paid.payment).toMatchObject({ netPaise: net });
    expect(paid.totals.netPaise).toBe(net);
    expect((await expensesOf(s))[0]).toMatchObject({ amount: net });
  }, 120000);

  it('a failure of the entry does not undo the payment: it says so, and the retry makes exactly one', async () => {
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE });
    vi.spyOn(Expense, 'create').mockRejectedValueOnce(new Error('the database is down'));
    const paid = ok(await pay(s));
    expect(paid.status).toBe('paid');
    expect(paid.payment.finance).toMatchObject({ state: 'failed', label: 'The expense entry could not be made. Try again.' });
    expect(await expensesOf(s)).toHaveLength(0);
    const retried = ok(await post(A.hr, `/hrms/settlements/${s.id}/finance`, {}));
    expect(retried.payment.finance.state).toBe('posted');
    expect(await expensesOf(s)).toHaveLength(1);
    ok(await post(A.hr, `/hrms/settlements/${s.id}/finance`, {}));
    expect(await expensesOf(s)).toHaveLength(1);
    // A request that died after making the entry (the claim is old and the state says pending): the entry found is taken, a second is not made.
    const e2 = await flowEmp();
    const two = await approvedSettlement(e2, { lastDay: ymd(0), edit: INCENTIVE });
    ok(await pay(two.s));
    const made = (await expensesOf(two.s))[0];
    await Settlement.updateOne({ _id: two.s.id }, { $set: { 'payment.financeState': 'pending', 'payment.financeClaimedAt': new Date(Date.now() - 10 * 60_000), 'payment.financeExpenseId': null } }).setOptions(X);
    const taken = ok(await post(A.hr, `/hrms/settlements/${two.s.id}/finance`, {}));
    expect(taken.payment.finance).toMatchObject({ state: 'posted', expenseId: String(made._id) });
    expect(await expensesOf(two.s)).toHaveLength(1);
    // A fresh claim (a request still at it) is not taken over, and makes nothing.
    await Settlement.updateOne({ _id: two.s.id }, { $set: { 'payment.financeState': 'pending', 'payment.financeClaimedAt': new Date(), 'payment.financeExpenseId': null } }).setOptions(X);
    expect(ok(await post(A.hr, `/hrms/settlements/${two.s.id}/finance`, {})).payment.finance.state).toBe('pending');
    expect(await expensesOf(two.s)).toHaveLength(1);
  }, 120000);

  it('a payment reference is used once in a company (spaces and capitals do not make it another)', async () => {
    const a = await approvedSettlement(await flowEmp(), { lastDay: ymd(0), edit: INCENTIVE });
    const b = await approvedSettlement(await flowEmp(), { lastDay: ymd(0), edit: INCENTIVE });
    ok(await pay(a.s, { reference: 'HDFC UTR 5566' }));
    const r = await pay(b.s, { reference: ' hdfc utr5566 ' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/already used for another settlement/);
    expect((await Settlement.findById(b.s.id).setOptions(X).lean()).status).toBe('approved');
    // Two settlements racing for the same reference: the unique index decides.
    const c = await approvedSettlement(await flowEmp(), { lastDay: ymd(0), edit: INCENTIVE });
    const race = await Promise.all([pay(b.s, { reference: 'RACE-1' }), pay(c.s, { reference: 'race-1' })]);
    expect(race.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await Settlement.countDocuments({ tenantId, 'payment.referenceKey': 'race-1' }).setOptions(X)).toBe(1);
    // Another company may use the same reference.
    expect(await Settlement.countDocuments({ 'payment.referenceKey': 'race-1' }).setOptions(X)).toBe(1);
  }, 120000);

  it('the figures are checked against their sources once more before the money moves', async () => {
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE });
    ok(await post(A.org, '/advances', { userId: e.id, amount: 1000, givenOn: ymd(0) }), 201); // given after the approvals
    const r = await pay(s);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('SETTLEMENT_STALE');
    expect(r.body.error.details.differences[0]).toMatchObject({ change: 'new', nowPaise: 100_000 });
    expect((await Settlement.findById(s.id).setOptions(X).lean()).status).toBe('approved');
    expect(await Expense.countDocuments({ tenantId, description: `Full and final settlement ${s.settlementNo}` }).setOptions(X)).toBe(0);
    // The resignation is withdrawn after the approval: no payment.
    const f = await flowEmp();
    const two = await approvedSettlement(f, { lastDay: ymd(0), edit: INCENTIVE });
    await Resignation.updateOne({ _id: two.c.id }, { $set: { status: 'withdrawn', open: false } }).setOptions(X);
    const w = await pay(two.s);
    expect(w.status).toBe(409);
    expect(w.body.error.message).toMatch(/not approved any more/);
  }, 120000);

  it('a negative net is an amount the employee owes: it says so, records the settlement as closed, makes no expense entry, and collects nothing', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 10000 });
    ok(await post(A.org, '/advances', { userId: e.id, amount: 50000, givenOn: ymd(0) }), 201);
    const { s } = await approvedSettlement(e, { lastDay: ymd(0) });
    expect(s.totals.netPaise).toBeLessThan(0);
    expect(s.totals).toMatchObject({ direction: 'from_employee', deductionsPaise: expect.any(Number) });
    expect(s.totals.netPaise).toBe(s.totals.earningsPaise - s.totals.deductionsPaise);
    expect(s.totals.deductionsPaise).toBeGreaterThanOrEqual(5_000_000);
    expect(s.negativeNotice).toBe(NEGATIVE_NOTICE);
    expect(NEGATIVE_NOTICE).toMatch(/not collect or recover/);
    const paid = ok(await pay(s, { reference: 'CLOSED-NIL-1', mode: 'other', note: 'Recovery arranged with the employee outside the system' }));
    expect(paid).toMatchObject({ status: 'paid', payment: { direction: 'from_employee', netPaise: s.totals.netPaise } });
    expect(paid.payment.finance).toMatchObject({ state: 'not_needed' });
    expect(paid.payment.finance.label).toMatch(/outside MangoFlo/);
    expect(await expensesOf(s)).toHaveLength(0);
    // A settlement that nets to exactly nothing is closed the same way.
    const z = await newEmp();
    await setPay(z, { ...MONTHLY, monthly: 10000 });
    const zero = await approvedSettlement(z, { lastDay: ymd(0), edit: [{ op: 'override', key: 'final_salary', amount: 0, reason: 'Paid for the whole month in advance, see the payroll file' }] });
    expect(zero.s.totals).toMatchObject({ netPaise: 0, direction: 'nil' });
    const nil = ok(await pay(zero.s, { reference: 'NIL-CLOSE-1', mode: 'other' }));
    expect(nil).toMatchObject({ status: 'paid', payment: { direction: 'nil', netPaise: 0 } });
    expect(nil.payment.finance.state).toBe('not_needed');
    expect(await expensesOf(zero.s)).toHaveLength(0);
  }, 120000);

  it('a company whose plan has no billing records nothing in Finance, and the reply says so plainly', async () => {
    const e = await addMember(B.org, 'sales_executive', { title: 'Sales Executive' });
    await setPay(e, { ...MONTHLY, monthly: 20000 }, undefined, B.org);
    const { s } = await approvedSettlement(e, { org: B, lastDay: ymd(0), edit: INCENTIVE });
    const paid = ok(await pay(s, {}, B.hr3));
    expect(paid.status).toBe('paid');
    expect(paid.payment.finance).toMatchObject({ state: 'billing_off' });
    expect(paid.payment.finance.label).toBe('Your plan does not include billing, so no expense entry was made. Record the payment in your own books.');
    expect(await Expense.countDocuments({ tenantId: new mongoose.Types.ObjectId(B.org.user.tenantId) }).setOptions(X)).toBe(0);
    expect(ok(await post(B.hr, `/hrms/settlements/${s.id}/finance`, {})).payment.finance.state).toBe('billing_off');
    expect(await Expense.countDocuments({ tenantId: new mongoose.Types.ObjectId(B.org.user.tenantId) }).setOptions(X)).toBe(0);
  }, 120000);
});

// =====================================================================================================
describe('the statement', () => {
  const flowEmp = async () => { const e = await newEmp(); await setPay(e, { ...MONTHLY, monthly: 20000 }); return e; };
  const statement = (s, who = A.hr, body = {}) => post(who, `/hrms/settlements/${s.id}/statement`, body);
  const vaultOf = (e) => EmployeeDocument.find({ tenantId, userId: e.id, type: 'fnf_statement' }).setOptions(X).lean();

  it('is a real PDF of the stored figures: a DRAFT before the payment, a clean one after it, kept in the vault as fnf_statement and released through the documents routes', async () => {
    const e = await flowEmp();
    const asset = ok(await post(A.hr, '/hrms/assets', { category: 'laptop', brand: 'Lenovo', model: 'ThinkPad', serial: `TP-${crypto.randomBytes(4).toString('hex')}`, purchaseValue: 88765.43 }), 201);
    ok(await post(A.hr, `/hrms/assets/${asset.id}/assign`, { userId: e.id }), 201);
    const edit = [...INCENTIVE, { op: 'add', side: 'deduction', topic: 'other', label: 'Canteen dues', amount: 320.5, reason: 'Unpaid canteen bill approved by HR' }];
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit });
    // Not before the Super Admin has approved.
    const early = await open(await approvedCase(await flowEmp(), { lastDay: ymd(0) }));
    const tooEarly = await statement(early);
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.error.message).toMatch(/after the Super Admin's approval/);
    expect((await get(A.hr, `/hrms/settlements/${early.id}/statement/open`)).status).toBe(404);
    // A draft: watermarked, in the vault as a draft document, with a reference of its own.
    const made = ok(await statement(s), 201);
    expect(made.statement).toMatchObject({ final: false, documentStatus: 'draft', version: 1, outdated: false, referenceNo: expect.stringMatching(/^FNF\/\d{4}\/\d{4}$/), printsNetPaise: s.totals.netPaise });
    const vault = await vaultOf(e);
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({ type: 'fnf_statement', status: 'draft', source: 'generated', currentVersion: 1, referenceNo: made.statement.referenceNo });
    expect(String(vault[0]._id)).toBe(made.statement.documentId);
    const bytes = await pdfOf(A.hr, s.id);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    let text = pdfText(bytes);
    expect(text).toContain('DRAFT');
    expect(text).toContain('Full and Final Settlement Statement');
    expect(text).toContain(`Ref: ${made.statement.referenceNo}`);
    expect(text).toContain(`Settlement ${s.settlementNo} - Exit case ${s.caseNo}`);
    // Every figure is the stored one: each line, the totals (worked out again from the lines) and the net.
    for (const l of s.lines.filter((x) => !x.info)) {
      expect(text, l.label).toContain(rs(l.amountPaise));
      expect(text, l.label).toContain(l.label);
    }
    expect(text).toContain('Total earnings');
    expect(text).toContain(rs(s.totals.earningsPaise));
    expect(text).toContain(rs(s.totals.deductionsPaise));
    expect(text).toContain(rs(Math.abs(s.totals.netPaise)));
    expect(text).toContain('Net payable to the employee');
    expect(totalsOf(s.lines)).toEqual({ earningsPaise: s.totals.earningsPaise, deductionsPaise: s.totals.deductionsPaise, netPaise: s.totals.netPaise });
    // Reasons, approvers and the banner are on it; the purchase value of the laptop is not anywhere.
    expect(text).toContain('Approved by the sales head');
    expect(text).toContain('Unpaid canteen bill approved by HR');
    expect(text).toMatch(/Prepared by/);
    expect(text).toContain(LEGAL_BANNER.slice(0, 40));
    expect(text).toContain(asset.tag);
    expect(text).not.toMatch(/88,?765|8876543/);
    // Again before the payment: a second version of the SAME document, with the same reference number.
    const again = ok(await statement(s), 201);
    expect(again.statement).toMatchObject({ version: 2, referenceNo: made.statement.referenceNo, documentId: made.statement.documentId });
    expect(await vaultOf(e)).toHaveLength(1);
    // The payment: the draft is outdated; the final one is clean, approved in the vault and ready to release.
    ok(await pay(s));
    const paid = await read(s.id);
    expect(paid.statement).toMatchObject({ final: false, outdated: true });
    const final = ok(await statement(s, A.hr2, {}), 201);
    expect(final.statement).toMatchObject({ final: true, outdated: false, version: 3, documentStatus: 'approved', referenceNo: made.statement.referenceNo });
    text = pdfText(await pdfOf(A.hr, s.id));
    expect(text).not.toContain('DRAFT');
    expect(text).toContain('Payment reference');
    expect(text).toContain(rs(s.totals.earningsPaise));
    expect(text).toContain(rs(s.totals.deductionsPaise));
    expect((await vaultOf(e))[0]).toMatchObject({ status: 'approved', currentVersion: 3 });
    // The older version stays readable, and a download is audited as such.
    const dl = ok(await get(A.hr, `/hrms/settlements/${s.id}/statement/open`, { mode: 'download' }));
    expect(dl).toMatchObject({ document: { version: 3, status: 'approved' } });
    expect(await AuditLog.countDocuments({ tenantId, entityId: vault[0]._id, action: 'hrms.document.download' }).setOptions(X)).toBe(1);
    // Release goes through the documents routes; the settlement then reads "released".
    const rel = ok(await post(A.hr, `/hrms/documents/${made.statement.documentId}/release`, {}));
    expect(rel.document.status).toBe('released');
    const released = await read(s.id);
    expect(released).toMatchObject({ status: 'released', statusLabel: 'Paid, statement released', statement: { documentStatus: 'released' } });
    expect((await Settlement.findById(s.id).setOptions(X).lean()).status).toBe('released');
    expect(ok(await get(A.hr, '/hrms/settlements', { status: 'released', q: s.settlementNo })).items).toHaveLength(1);
    // It is not changed any more.
    const regen = await statement(s);
    expect(regen.status).toBe(409);
    expect(regen.body.error.message).toMatch(/released/);
    expect((await pay(s)).status).toBe(409);
  }, 240000);

  it('figures changed after a statement make it outdated, and a cancelled settlement takes its statement out of use', async () => {
    const e = await flowEmp();
    const { s } = await approvedSettlement(e, { lastDay: ymd(0), edit: INCENTIVE });
    const made = ok(await statement(s), 201);
    const docId = made.statement.documentId;
    // HR edits the figures: the statement is of the older ones, and a new one can not be made until it is approved again.
    const edited = ok(await lines(A.hr, s, [{ op: 'add', side: 'earning', topic: 'bonus', label: 'Goodwill', amount: 10, reason: 'Approved by the director' }]));
    expect(edited.status).toBe('draft');
    expect(edited.statement).toMatchObject({ outdated: true, final: false });
    expect((await statement(edited)).status).toBe(409);
    // Confirm and approve again, then cancel: the vault document is revoked, with the record kept.
    let again = await confirm(edited, A.hr);
    ok(await hrApprove(again, A.hr2)); // HR prepared the new figures: HR 2 approves
    again = await read(s.id);
    ok(await saApprove(again, A.admin));
    const cancelled = ok(await post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: 'The employee withdrew the resignation' }));
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelled: { reason: 'The employee withdrew the resignation', from: 'approved', by: { id: A.hr.id } } });
    expect((await EmployeeDocument.findById(docId).setOptions(X).lean()).status).toBe('revoked');
    expect(cancelled.statement.documentStatus).toBe('revoked');
  }, 240000);
});

// =====================================================================================================
describe('cancelling and starting again', () => {
  const flowEmp = async () => { const e = await newEmp(); await setPay(e, { ...MONTHLY, monthly: 20000 }); return e; };

  it('is possible until the payment, needs a reason, closes every way forward, and the same record is started again with its history kept', async () => {
    const e = await flowEmp();
    const c = await approvedCase(e, { lastDay: ymd(0) });
    let s = await open(c);
    s = await confirm(s);
    ok(await hrApprove(s, A.hr2));
    // A reason is needed.
    expect((await post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: '' })).status).toBe(422);
    expect((await post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: 'no' })).status).toBe(422);
    expect((await post(A.hr, `/hrms/settlements/${s.id}/cancel`, {})).status).toBe(422);
    expect((await post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: 'Cancelled by mistake', version: 99 })).status).toBe(409);
    // Two at once: one.
    const both = await Promise.all([post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: 'Raised in error' }), post(A.hr2, `/hrms/settlements/${s.id}/cancel`, { reason: 'Raised in error' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const gone = await read(s.id);
    expect(gone).toMatchObject({ status: 'cancelled', statusLabel: 'Cancelled', can: { edit: false, pay: false, cancel: false, hrApprove: false } });
    for (const r of [await lines(A.hr, gone, INCENTIVE), await post(A.hr, `/hrms/settlements/${s.id}/recalculate`, {}), await post(A.hr, `/hrms/settlements/${s.id}/verify`, { step: 'attendanceSalary', version: gone.version }),
      await hrApprove(gone), await saApprove(gone), await pay(gone), await post(A.hr, `/hrms/settlements/${s.id}/statement`, {}), await post(A.hr, `/hrms/settlements/${s.id}/cancel`, { reason: 'Cancelled again' })]) {
      expect(r.status).toBe(409);
    }
    expect((await post(A.hr, `/hrms/settlements/${s.id}/finance`, {})).status).toBe(409);
    expect(ok(await get(A.hr, '/hrms/settlements', { status: 'cancelled', q: s.settlementNo })).items).toHaveLength(1);
    // Start again: the same record, a draft, the figures taken again, nothing confirmed or approved, the history kept.
    const twice = await Promise.all([start(c, A.hr), start(c, A.hr2)]);
    expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);
    const back = await read(s.id);
    expect(back).toMatchObject({ id: s.id, settlementNo: s.settlementNo, status: 'draft', cancelled: null, payment: null, statement: null, approvals: { hr: null, superAdmin: null } });
    expect(back.version).toBeGreaterThan(gone.version);
    expect(back.verification.every((x) => !x.done)).toBe(true);
    expect(back.history.map((h) => h.type)).toEqual(['created', 'verified', 'verified', 'verified', 'verified', 'hr_approved', 'cancelled', 'restarted']);
    expect(await Settlement.countDocuments({ tenantId, resignationId: c.id }).setOptions(X)).toBe(1);
    // And it goes all the way again.
    // Whoever won the race prepared the new figures; the other one approves them.
    const approver = String(back.approvals.preparedBy.id) === String(A.hr.id) ? A.hr2 : A.hr;
    const again = await confirm(back, approver);
    expect(ok(await hrApprove(again, approver)).status).toBe('hr_approved');
  }, 120000);

  it('the exit case reads the settlement at every step; the relieving letter waits for the payment', async () => {
    const e = await flowEmp();
    const c = await approvedCase(e, { lastDay: ymd(0) });
    const step = async () => ok(await get(A.hr, `/hrms/exits/${c.id}`)).tracker.steps.find((x) => x.key === 'settlement');
    expect(await step()).toMatchObject({ n: 9, state: expect.stringMatching(/current|pending/), settlementState: 'not_started', detail: 'Not started' });
    const letter = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' });
    expect(letter.status).toBe(409);
    expect(letter.body.error.message).toMatch(/Full and final settlement: Not started/);
    let s = await open(c);
    expect(await step()).toMatchObject({ settlementState: 'draft', detail: 'Draft, being prepared' });
    s = await confirm(s);
    expect(await step()).toMatchObject({ settlementState: 'draft', detail: 'Verified, waiting for HR approval' });
    ok(await hrApprove(s, A.hr2));
    expect(await step()).toMatchObject({ settlementState: 'draft', detail: 'HR approved, waiting for the Super Admin' });
    s = await read(s.id);
    ok(await saApprove(s));
    expect(await step()).toMatchObject({ state: expect.stringMatching(/current|pending/), settlementState: 'approved', detail: 'Approved, waiting for payment' });
    expect((await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' })).body.error.message).toMatch(/Full and final settlement: Approved, waiting for payment/);
    s = await read(s.id);
    ok(await pay(s));
    expect(await step()).toMatchObject({ state: 'done', settlementState: 'paid', detail: 'Paid' });
    // With the payment made the settlement is no longer what holds the letter back.
    const after = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' });
    expect(after.body?.error?.message || '').not.toMatch(/Full and final settlement/);
    // A cancelled settlement is "not started" again.
    const e2 = await flowEmp();
    const c2 = await approvedCase(e2, { lastDay: ymd(0) });
    const s2 = await open(c2);
    ok(await post(A.hr, `/hrms/settlements/${s2.id}/cancel`, { reason: 'Started for the wrong person' }));
    const st2 = ok(await get(A.hr, `/hrms/exits/${c2.id}`)).tracker.steps.find((x) => x.key === 'settlement');
    expect(st2).toMatchObject({ settlementState: 'not_started', detail: 'Cancelled: start it again' });
    // The provider is the one the exit area reads: answers for every status.
    const ctx = { tenantId };
    expect(await settlementProvider(ctx, { id: String(c.id) })).toEqual({ state: 'paid', label: 'Paid' });
    expect(await settlementProvider(ctx, { id: NOBODY })).toEqual({ state: 'not_started', label: 'Not started' });
    expect((await readSettlement(ctx, { _id: c.id, caseNo: c.caseNo })).paid).toBe(true); // the exit area reads it through the registry
    expect((await readSettlement(ctx, { _id: c2.id, caseNo: c2.caseNo })).paid).toBe(false);
  }, 240000);
});

// =====================================================================================================
describe('a company whose payroll has already run', () => {
  let P; // its own company: last month's payroll is finalised
  let F1; let F2; let F3;
  beforeAll(async () => {
    const o = await newOrg('SettlePaid');
    await setOrgPlan(o, 'enterprise');
    P = { org: o, admin: { ...o, id: o.user.id } };
    P.hr = await addMember(o, 'hr');
    P.hr2 = await addMember(o, 'hr');
    F1 = await addMember(o, 'sales_executive');
    F2 = await addMember(o, 'sales_executive');
    F3 = await addMember(o, 'sales_executive');
    // Attendance of a finalised month can not be changed, so the registers are made first.
    for (const f of [F1, F2, F3]) await register(f.id, prevWorking, 'present', o);
    for (const f of [F1, F3]) await setPay(f, { ...MONTHLY, monthly: 30000 }, undefined, o);
    // F1 was given 6,000, recovered 2,000 a month from last month.
    ok(await api.post(`${V}/advances`).set(o.auth).send({ userId: F1.id, amount: 6000, givenOn: `${prevMonth}-05`, perMonth: 2000, startMonth: prevMonth, note: 'Rent advance' }), 201);
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(o.auth));
    // F2 got a salary only after the run: last month has no slip of theirs.
    await setPay(F2, { ...MONTHLY, monthly: 20000 }, undefined, o);
  }, 240000);

  it('an advance is what is still owed after the recoveries of finalised months', async () => {
    const adv = ok(await get(P.org, '/advances', { userId: F1.id })).items[0];
    expect(adv).toMatchObject({ amount: 600_000, recovered: 200_000 });
    const c = await approvedCase(F1, { lastDay: ymd(0), org: P });
    const s = await open(c, P.hr);
    const a = line(s, `advance:${adv.id}`);
    expect(a).toMatchObject({ amountPaise: 400_000, capped: true });
    expect(a.basis).toMatchObject({ amountPaise: 600_000, recoveredPaise: 200_000, balancePaise: 400_000 });
    expect(a.basis.summary).toMatch(/recovered in finalised payroll/);
    // Last month is paid by payroll: nothing is asked of HR for it.
    expect(s.lines.filter((l) => l.key.startsWith('unpaid_month'))).toEqual([]);
  }, 120000);

  it('a month payroll has not paid is a line HR confirms with the amount owed (the suggestion is from the register), and nothing is approved until it is', async () => {
    const c = await approvedCase(F2, { lastDay: ymd(0), org: P });
    let s = await open(c, P.hr);
    const u = line(s, `unpaid_month:${prevMonth}`);
    expect(u).toMatchObject({ side: 'earning', topic: 'unpaid_month', amountPaise: 0, needsConfirmation: true, confirmed: false, info: false });
    expect(u.label).toBe(`Salary for ${longMonth(prevMonth)}: no finalised payslip`);
    expect(u.basis).toMatchObject({ month: prevMonth, payrollRun: 'finalised_without_slip', suggestedPaise: 2_000_000 });
    expect(u.basis.summary).toMatch(/finalised without a slip for this person/);
    expect(s.readiness.some((b) => b.code === 'unexplained' && b.key === u.key)).toBe(true);
    s = await confirm(s, P.hr);
    const blocked = await hrApprove(s, P.hr2);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.blockers[0]).toMatchObject({ code: 'unexplained', key: u.key });
    // HR confirms: the amount owed (the suggestion, or what they know), with the reason.
    s = ok(await put(P.hr, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: [{ op: 'override', key: u.key, amount: 20000, reason: 'Salary of last month was never paid: the register agrees' }] }));
    expect(line(s, u.key)).toMatchObject({ confirmed: true, amountPaise: 2_000_000, systemPaise: 0 });
    expect(s.totals.earningsPaise).toBeGreaterThanOrEqual(2_000_000);
    s = await confirm(s, P.hr);
    expect(ok(await hrApprove(s, P.hr2)).status).toBe('hr_approved');
  }, 120000);

  it('a last month that payroll already paid is not paid again: the final salary is nil, with a warning, and the slip it refers to', async () => {
    const c = await approvedCase(F3, { lastDay: `${prevMonth}-20`, org: P });
    const s = await open(c, P.hr);
    const slip = await Payslip.findOne({ tenantId: new mongoose.Types.ObjectId(P.org.user.tenantId), userId: F3.id, month: prevMonth }).setOptions(X).lean();
    expect(slip.status).toBe('finalised');
    expect(slip.net).toBeGreaterThan(0);
    expect(line(s, 'final_salary')).toMatchObject({ amountPaise: 0, systemPaise: 0, needsConfirmation: false });
    expect(line(s, 'final_salary').basis).toMatchObject({ alreadyPaid: true, slipNetPaise: slip.net, month: prevMonth });
    const seen = ok(await get(P.hr, `/hrms/settlements/${s.id}`));
    expect(seen.warnings.map((w) => w.code)).toContain('month_already_paid');
    expect(seen.lines.filter((l) => l.topic === 'salary' && l.amountPaise !== 0)).toEqual([]);
  }, 120000);
});

// =====================================================================================================
describe('a look is recorded before it is answered', () => {
  const flowEmp = async () => { const e = await newEmp(); await setPay(e, { ...MONTHLY, monthly: 20000 }); return e; };

  it('no audit entry, no answer: a settlement and its statement are refused with 503 when the look can not be written', async () => {
    const { s } = await approvedSettlement(await flowEmp(), { lastDay: ymd(0), edit: INCENTIVE });
    ok(await post(A.hr, `/hrms/settlements/${s.id}/statement`, {}), 201);
    const views = () => AuditLog.countDocuments({ tenantId, action: 'hrms.settlement.view', entityId: s.id }).setOptions(X);
    const before = await views();
    ok(await get(A.hr, `/hrms/settlements/${s.id}`));
    expect(await views()).toBe(before + 1);
    const row = await AuditLog.findOne({ tenantId, action: 'hrms.settlement.view', entityId: s.id }).setOptions(X).lean();
    expect(row).toMatchObject({ entity: 'Settlement', userId: expect.anything(), summary: `Opened settlement ${s.settlementNo} (${s.caseNo})` });
    expect(row.changes).toBeUndefined();
    vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('the audit log is down'));
    const blocked = await get(A.hr, `/hrms/settlements/${s.id}`);
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(blocked.body)).not.toMatch(/amountPaise|totals|lines|Rs\./);
    const file = await get(A.hr, `/hrms/settlements/${s.id}/statement/open`);
    expect(file.status).toBe(503);
    expect(JSON.stringify(file.body)).not.toMatch(/url|http/);
    // The list carries no figure, so it does not need the entry.
    expect((await get(A.hr, '/hrms/settlements')).status).toBe(200);
    vi.restoreAllMocks();
    expect(await views()).toBe(before + 1);
    expect((await get(A.hr, `/hrms/settlements/${s.id}`)).status).toBe(200);
    expect(await views()).toBe(before + 2);
  }, 120000);
});

// =====================================================================================================
describe('the settings', () => {
  const settingsRows = (tid) => AuditLog.find({ tenantId: tid, action: 'hrms.settlement.settings' }).sort({ createdAt: 1 }).setOptions(X).lean();

  it('start from the documented defaults; a change is audited once, a repeat is not; an empty box is "nothing", never zero', async () => {
    const tid = new mongoose.Types.ObjectId(other.user.tenantId);
    const first = ok(await get(otherHr, '/hrms/settlements/settings'));
    expect(first).toMatchObject({ ...DEFAULT_SETTINGS, own: { encashableLeaveTypes: false, dailyRateDays: false, encashCapDays: false, recoverShortNotice: false }, defaults: DEFAULT_SETTINGS });
    expect(first.leaveTypes.map((t) => t.name)).toEqual(['Casual Leave', 'Sick Leave', 'Earned Leave', 'Unpaid Leave']);
    expect(first.notes.join(' ')).toMatch(/not legal advice/);
    expect(DEFAULT_SETTINGS).toEqual({ encashableLeaveTypes: [], dailyRateDays: 30, encashCapDays: null, recoverShortNotice: false });
    // Refused: each with the reason, nothing saved.
    for (const body of [{ dailyRateDays: 0 }, { dailyRateDays: 32 }, { dailyRateDays: 2.5 }, { dailyRateDays: 'x' }, { encashCapDays: -1 }, { encashCapDays: 400 }, { encashCapDays: 1.5 },
      { recoverShortNotice: 'yes' }, { encashableLeaveTypes: 'Earned Leave' }, { encashableLeaveTypes: [''] }, { foo: 1 }, { encashableLeaveTypes: Array.from({ length: 21 }, (_, i) => `T${i}`) }]) {
      expect((await put(otherHr, '/hrms/settlements/settings', body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await settingsRows(tid)).toHaveLength(0);
    // A change.
    const saved = ok(await put(otherHr, '/hrms/settlements/settings', { dailyRateDays: 26, encashCapDays: 10, recoverShortNotice: true }));
    expect(saved).toMatchObject({ dailyRateDays: 26, encashCapDays: 10, recoverShortNotice: true, own: { dailyRateDays: true, encashCapDays: true, recoverShortNotice: true } });
    let rows = await settingsRows(tid);
    expect(rows).toHaveLength(1);
    expect(rows[0].changes).toMatchObject({ dailyRateDays: { from: 30, to: 26 }, encashCapDays: { from: null, to: 10 }, recoverShortNotice: { from: false, to: true } });
    // The same again changes nothing and writes nothing.
    ok(await put(otherHr, '/hrms/settlements/settings', { dailyRateDays: 26, encashCapDays: 10, recoverShortNotice: true }));
    ok(await put(otherHr, '/hrms/settlements/settings', {}));
    expect(await settingsRows(tid)).toHaveLength(1);
    // An empty box clears the cap (no cap), it does not make it zero; null puts the defaults back.
    expect(ok(await put(otherHr, '/hrms/settlements/settings', { encashCapDays: '' })).encashCapDays).toBeNull();
    expect(ok(await put(otherHr, '/hrms/settlements/settings', { encashCapDays: 0 })).encashCapDays).toBe(0);
    const back = ok(await put(otherHr, '/hrms/settlements/settings', { dailyRateDays: null, encashCapDays: '', recoverShortNotice: null }));
    expect(back).toMatchObject({ dailyRateDays: 30, encashCapDays: null, recoverShortNotice: false, own: { dailyRateDays: false, recoverShortNotice: false } });
    rows = await settingsRows(tid);
    expect(rows.length).toBe(4);
    expect(JSON.stringify(rows)).not.toMatch(/Rs\.|₹/);
    // Another company is not touched.
    expect(ok(await get(A.hr, '/hrms/settlements/settings')).dailyRateDays).toBe(30);
  }, 120000);
});

// =====================================================================================================
describe('a backup', () => {
  const download = async (who) => {
    const r = await api.get(`${V}/backup/download`).set(who.auth).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    const z = unzipSync(new Uint8Array(r.body));
    const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
    return [
      ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
      ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
    ].join('\n');
  };

  it('leaves the settlements, their notices, their numbering and their traces out for someone who is not HR; the Super Admin gets them', async () => {
    const e = await newEmp();
    await setPay(e, { ...MONTHLY, monthly: 20000 });
    const { s } = await approvedSettlement(e, {
      lastDay: ymd(0),
      edit: [{ op: 'add', side: 'earning', topic: 'incentive', label: 'Kestrelbonus quarter', amount: 5000, reason: 'Plovermark approved by the sales head' }],
    });
    ok(await post(A.hr, `/hrms/settlements/${s.id}/statement`, {}), 201);
    const markers = /Kestrelbonus|Plovermark|hrms\.settlement\.[a-z]|settlement:\d{4}/;
    const others = await download(keeper);
    const hit = markers.exec(others);
    expect(hit ? others.slice(Math.max(0, hit.index - 200), hit.index + 200) : null).toBeNull();
    for (const word of [s.settlementNo, 'FNF/']) expect(others, word).not.toContain(word);
    const own = await download(A.admin);
    for (const word of ['Kestrelbonus quarter', 'Plovermark', s.settlementNo]) expect(own, word).toContain(word);
    expect(own).toMatch(/settlement:\d{4}/);
    expect(own).toMatch(/hrms\.settlement\.[a-z]/);
  }, 120000);

  it('keeps an HR person\'s own settlement out of what they could download, and nothing out of the Super Admin\'s', async () => {
    const leaver = await addMember(A.org, 'hr');
    const c = await approvedCase(leaver);
    const s = await open(c, A.hr2);
    const ctx = (over) => ({ tenantId, userId: new mongoose.Types.ObjectId(leaver.id), roleKey: 'hr', permissions: new Set(['hrms.manage']), ...over });
    const F = settlementBackupFilters;
    expect(await F.Settlement(ctx())).toEqual({ userId: { $ne: new mongoose.Types.ObjectId(leaver.id) } });
    expect(await F.Settlement(ctx({ roleKey: 'tenant_admin' }))).toEqual({});
    expect(await F.Settlement(ctx({ permissions: new Set() }))).toEqual({ _id: { $in: [] } });
    const audit = await F.AuditLog(ctx());
    expect(audit.$nor[0]).toMatchObject({ entity: 'Settlement' });
    expect(audit.$nor[0].entityId.$in.map(String)).toEqual([s.id]);
    expect(await F.AuditLog(ctx({ roleKey: 'tenant_admin' }))).toEqual({});
    expect(await F.AuditLog(ctx({ permissions: new Set() }))).toEqual({});
    expect((await F.Notification(ctx({ permissions: new Set() }))).type.$not.test('hrms.settlement.verified')).toBe(true);
    expect((await F.Notification(ctx())).type).toBeUndefined();
    expect((await F.Counter(ctx({ permissions: new Set() }))).key.$not.test('settlement:2027')).toBe(true);
    expect(await Counter.countDocuments({ tenantId, key: /^settlement:/ }).setOptions(X)).toBeGreaterThanOrEqual(1);
  }, 120000);
});

// =====================================================================================================
describe('the demo seed', () => {
  it('makes ONE sample draft for the approved sample resignation, once, through the real calculation', async () => {
    const o = await newOrg('SettleSeed');
    await setOrgPlan(o, 'enterprise');
    const tid = new mongoose.Types.ObjectId(o.user.tenantId);
    const hr = await addMember(o, 'hr');
    const team = [];
    const tokens = new Map();
    for (const key of ['hr', 'karthik', 'divya', 'prakash', 'finance', 'staff']) {
      const m = key === 'hr' ? hr : await addMember(o, key === 'finance' ? 'finance' : key === 'staff' ? 'staff' : 'sales_executive');
      await User.updateOne({ _id: m.id }, { $set: { email: `${key}@demo.local` } }).setOptions(X);
      team.push({ _id: m.id, email: `${key}@demo.local` });
      tokens.set(String(m.id), m.token);
    }
    tokens.set(String(o.user.id), o.token);
    const users = { admin: { _id: o.user.id, email: 'admin@demo.local' }, team };
    const ctxFor = (u) => buildContext(tokens.get(String(u._id)));
    // Without the exit demo there is nothing to settle: nothing is made, and nothing fails.
    await seedSettlements({ users, ctxFor });
    expect(await Settlement.countDocuments({ tenantId: tid }).setOptions(X)).toBe(0);
    await seedExits({ users, ctxFor });
    await seedSettlements({ users, ctxFor });
    const rows = await Settlement.find({ tenantId: tid }).setOptions(X).lean();
    expect(rows).toHaveLength(1);
    const karthik = team.find((u) => u.email === 'karthik@demo.local');
    expect(String(rows[0].userId)).toBe(String(karthik._id));
    expect(rows[0]).toMatchObject({ status: 'draft', sample: true });
    expect(rows[0].lines.length).toBeGreaterThan(0);
    expect(rows[0].payment?.reference).toBeFalsy();
    expect(rows[0].hrApproval?.at).toBeFalsy();
    expect((await Resignation.findOne({ tenantId: tid, userId: karthik._id }).setOptions(X).lean()).status).toBe('approved');
    expect(await AuditLog.countDocuments({ tenantId: tid, action: 'hrms.settlement.create', entityId: rows[0]._id }).setOptions(X)).toBe(1);
    // Run again: nothing is added, nothing is recalculated.
    await seedSettlements({ users, ctxFor });
    expect(await Settlement.countDocuments({ tenantId: tid }).setOptions(X)).toBe(1);
    expect((await Settlement.findOne({ tenantId: tid }).setOptions(X).lean()).version).toBe(rows[0].version);
  }, 120000);
});

// =====================================================================================================
describe('the rules of the lines, with nothing else around them', () => {
  const sysLine = (over = {}) => ({ key: 'final_salary', side: 'earning', topic: 'salary', label: 'Final salary', kind: 'system', amountPaise: 100_000, systemPaise: 100_000, order: 0, info: false, capped: false, needsConfirmation: false, ...over });
  const cappedLine = (over = {}) => sysLine({ key: 'advance:1', side: 'deduction', topic: 'advance', label: 'Advance', amountPaise: 50_000, systemPaise: 50_000, capped: true, ...over });
  const ADD = { op: 'add', side: 'earning', topic: 'incentive', label: 'Incentive', amountPaise: 2_500, reason: 'Agreed with the sales head' };
  const refused = (fn, re) => { let err; try { fn(); } catch (e) { err = e; } expect(err, 'it should be refused').toBeDefined(); expect(err.message).toMatch(re); return err; };

  it('the totals are the lines added up; a negative net is a figure, not an error', () => {
    expect(totalsOf([])).toEqual({ earningsPaise: 0, deductionsPaise: 0, netPaise: 0 });
    expect(totalsOf([sysLine(), sysLine({ key: 'x', amountPaise: 2_500 }), cappedLine({ amountPaise: 30_000 })])).toEqual({ earningsPaise: 102_500, deductionsPaise: 30_000, netPaise: 72_500 });
    expect(totalsOf([sysLine({ amountPaise: 10_000 }), cappedLine({ amountPaise: 30_000 })])).toEqual({ earningsPaise: 10_000, deductionsPaise: 30_000, netPaise: -20_000 });
  });

  it('a typed line needs a topic of its side, an amount above nothing and a reason; a computed line can not be changed or removed as if typed', () => {
    const base = [sysLine(), cappedLine()];
    const { lines: added, changes } = applyOps(base, [ADD], { userId: 'u1' });
    const typed = added.find((l) => l.kind === 'manual');
    expect(typed).toMatchObject({ side: 'earning', topic: 'incentive', amountPaise: 2_500, systemPaise: null, source: 'Entered by HR' });
    expect(changes).toEqual([{ key: typed.key, label: 'Incentive', change: 'added', after: { amountPaise: 2_500, kind: 'manual' } }]);
    refused(() => applyOps(base, [{ ...ADD, topic: 'salary' }], {}), /one of/);
    refused(() => applyOps(base, [{ ...ADD, side: 'deduction', topic: 'incentive' }], {}), /one of/);
    refused(() => applyOps(base, [{ ...ADD, amountPaise: 0 }], {}), /above zero/);
    refused(() => applyOps(base, [{ ...ADD, reason: 'ok' }], {}), /why this line is there/);
    refused(() => applyOps(base, [{ ...ADD, reason: '   ' }], {}), /why this line is there/);
    refused(() => applyOps(base, [{ ...ADD, label: '  ' }], {}), /Give the line a name/);
    refused(() => applyOps(added, [{ op: 'change', key: 'final_salary', amountPaise: 1 }], {}), /is computed/);
    refused(() => applyOps(added, [{ op: 'remove', key: 'final_salary' }], {}), /can not be removed/);
    refused(() => applyOps(added, [{ op: 'change', key: 'nope', amountPaise: 1 }], {}), /no line "nope"/);
    // A typed line may be changed and removed.
    const changed = applyOps(added, [{ op: 'change', key: typed.key, amountPaise: 9_000, reason: 'Revised by the sales head' }], {}).lines.find((l) => l.key === typed.key);
    expect(changed).toMatchObject({ amountPaise: 9_000, reason: 'Revised by the sales head' });
    expect(applyOps(added, [{ op: 'remove', key: typed.key }], {}).lines.map((l) => l.key)).toEqual(['final_salary', 'advance:1']);
  });

  it('an asset recovery names an asset that is on record, by its tag, and no purchase value is asked for', () => {
    const AS = { op: 'add', side: 'deduction', topic: 'asset', label: 'Laptop recovery', amountPaise: 4_000_00, reason: 'Laptop LT-0042 returned damaged, approved by the head' };
    refused(() => applyOps([], [AS], { assetTags: [] }), /no unreturned, damaged or missing asset/);
    refused(() => applyOps([], [AS], { assetTags: ['PH-0001'] }), /Name the asset tag/);
    const { lines } = applyOps([], [AS], { assetTags: ['LT-0042'] });
    expect(lines[0]).toMatchObject({ topic: 'asset', amountPaise: 400_000 });
    // Changing the reason or the amount of it keeps the rule.
    refused(() => applyOps(lines, [{ op: 'change', key: lines[0].key, reason: 'Damaged, approved by the head' }], { assetTags: ['LT-0042'] }), /Name the asset tag/);
  });

  it('an override needs a reason; a capped line is lowered, never raised; an information line has no amount; a restore needs an override', () => {
    const base = [sysLine(), cappedLine(), sysLine({ key: 'asset:9:lost', side: 'deduction', topic: 'asset', label: 'Lost laptop', amountPaise: 0, systemPaise: 0, info: true })];
    const o = (key, amountPaise, reason = 'Checked with the accounts head') => applyOps(base, [{ op: 'override', key, amountPaise, reason }], { userId: 'u1', at: new Date('2027-01-01T00:00:00Z') });
    refused(() => o('final_salary', 90_000, 'no'), /why the figure is changed/);
    refused(() => o('advance:1', 50_001), /never raised/);
    refused(() => o('asset:9:lost', 100), /shown for information/);
    refused(() => o('final_salary', -1), /can not be negative/);
    const up = o('final_salary', 120_000).lines.find((l) => l.key === 'final_salary');
    expect(up).toMatchObject({ amountPaise: 120_000, systemPaise: 100_000, override: { reason: 'Checked with the accounts head', originalPaise: 100_000, by: 'u1' } });
    const down = o('advance:1', 0).lines.find((l) => l.key === 'advance:1');
    expect(down).toMatchObject({ amountPaise: 0, systemPaise: 50_000 });
    const back = applyOps(o('final_salary', 120_000).lines, [{ op: 'restore', key: 'final_salary' }], {}).lines.find((l) => l.key === 'final_salary');
    expect(back.amountPaise).toBe(100_000);
    expect(back.override).toBeUndefined();
    let err; try { applyOps(base, [{ op: 'restore', key: 'final_salary' }], {}); } catch (e) { err = e; }
    expect(err.status).toBe(409);
    // A line typed by hand is changed, not overridden.
    const typed = applyOps(base, [ADD], {}).lines.find((l) => l.kind === 'manual');
    refused(() => applyOps([typed], [{ op: 'override', key: typed.key, amountPaise: 1, reason: 'Some good reason' }], {}), /typed by hand/);
  });

  it('a recalculation keeps what HR typed and HR\'s overrides, but never keeps a capped override above what the new figure allows; a source that is gone drops its line', () => {
    const typed = applyOps([], [ADD], {}).lines[0];
    const existing = [
      sysLine({ amountPaise: 120_000, override: { reason: 'Agreed with the head', originalPaise: 100_000 } }),
      cappedLine({ amountPaise: 30_000, override: { reason: 'Part waived by the head', originalPaise: 50_000 } }),
      cappedLine({ key: 'advance:gone', label: 'Repaid advance', amountPaise: 10_000, systemPaise: 10_000 }),
      typed,
    ];
    const fresh = [sysLine({ amountPaise: 110_000, systemPaise: 110_000 }), cappedLine({ amountPaise: 20_000, systemPaise: 20_000 }), sysLine({ key: 'overtime', topic: 'overtime', amountPaise: 700, systemPaise: 700 })];
    const { lines, changes } = mergeRecalc(existing, fresh);
    const by = (k) => lines.find((l) => l.key === k);
    // HR's figure stays (an override is HR's), with the new computed figure beside it.
    expect(by('final_salary')).toMatchObject({ amountPaise: 120_000, systemPaise: 110_000, override: { originalPaise: 110_000, reason: 'Agreed with the head' } });
    // 30,000 was kept by HR; the advance now owes only 20,000: it is never above that.
    expect(by('advance:1')).toMatchObject({ amountPaise: 20_000, systemPaise: 20_000, override: { originalPaise: 20_000 } });
    expect(by('advance:gone')).toBeUndefined();
    expect(by(typed.key)).toMatchObject({ kind: 'manual', amountPaise: 2_500 });
    expect(by('overtime').amountPaise).toBe(700);
    expect(changes.map((c) => `${c.key}:${c.change}`).sort()).toEqual(['advance:1:changed', 'advance:gone:removed', 'final_salary:changed', 'overtime:added']);
    // An information line is never given an amount from an earlier override.
    const info = sysLine({ key: 'asset:1:lost', side: 'deduction', topic: 'asset', amountPaise: 0, systemPaise: 0, info: true });
    expect(mergeRecalc([{ ...info, amountPaise: 5_000, override: { reason: 'x', originalPaise: 0 } }], [info]).lines[0].amountPaise).toBe(0);
  });

  it('what still needs a person: a typed line without a reason, an override without one, a month nobody confirmed', () => {
    const typed = { ...applyOps([], [ADD], {}).lines[0] };
    const month = sysLine({ key: 'unpaid_month:2026-12', topic: 'unpaid_month', label: 'Salary for 2026-12', amountPaise: 0, systemPaise: 0, needsConfirmation: true });
    expect(unexplained([typed, sysLine(), month]).map((x) => x.key)).toEqual([month.key]);
    expect(unexplained([{ ...month, override: { reason: 'Paid in cash, see the register', originalPaise: 0 }, amountPaise: 0 }])).toEqual([]);
    expect(unexplained([{ ...typed, reason: 'abc' }])[0].why).toMatch(/needs a reason/);
    expect(unexplained([sysLine({ override: { reason: '', originalPaise: 100_000 }, amountPaise: 1 })])[0].why).toMatch(/changed figure needs a reason/);
  });

  it('a stored calculation is stale when what the system says has changed, not when HR\'s figure differs', () => {
    const stored = [sysLine({ amountPaise: 99_999, override: { reason: 'Agreed with the head', originalPaise: 100_000 } }), cappedLine(), sysLine({ key: 'gone:1', amountPaise: 5, systemPaise: 5 }), applyOps([], [ADD], {}).lines[0]];
    const same = [sysLine(), cappedLine(), sysLine({ key: 'gone:1', amountPaise: 5, systemPaise: 5 })];
    expect(staleness(stored, same)).toEqual([]);
    const now = [sysLine({ systemPaise: 100_100, amountPaise: 100_100 }), cappedLine(), sysLine({ key: 'new:1', amountPaise: 7, systemPaise: 7 })];
    expect(staleness(stored, now)).toEqual([
      { key: 'final_salary', label: 'Final salary', change: 'changed', storedPaise: 100_000, nowPaise: 100_100 },
      { key: 'new:1', label: 'Final salary', change: 'new', nowPaise: 7 },
      { key: 'gone:1', label: 'Final salary', change: 'gone', storedPaise: 5 },
    ]);
  });
});
