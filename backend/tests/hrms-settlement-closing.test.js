import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { partMonthWords } from '../src/modules/hrms/settlement-calc.js';

useTestApp();

/**
 * The closing round of the settlement area (docs/HRMS_PLAN.md, track C): the list says which way a recorded payment went (so a settlement closed with
 * nothing paid is not shown as "Paid"), and the line of the final salary is named in words from the real dates. Each test was red before the change.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});

let org;
let admin;
let hr1;
let hr2;
let hr3; // the third hand that records the payment

const newEmp = async (pay = 20000) => {
  const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
  if (pay) ok(await put(org, `/payroll/employees/${e.id}`, { joinDate: '2024-01-01', salary: { mode: 'monthly', monthly: pay, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' }, rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 } }));
  return e;
};
async function approvedCase(emp, lastDay = ymd(0)) {
  const c = ok(await post(hr1, '/hrms/exits', { userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), 201);
  ok(await post(hr2, `/hrms/exits/${c.id}/review`, {}));
  ok(await post(admin, `/hrms/exits/${c.id}/approve`, {}));
  await Resignation.updateOne({ _id: c.id }, { $set: { lastDay, confirmedLastDay: lastDay, proposedLastDay: lastDay } }).setOptions(X);
  return c;
}
const read = async (id, who = hr1) => ok(await get(who, `/hrms/settlements/${id}`));
const confirm = async (s) => {
  let cur = s;
  for (const step of ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']) cur = ok(await post(hr1, `/hrms/settlements/${s.id}/verify`, { step, version: s.version }));
  return cur;
};
/** A settlement through the three confirmations and both approvals (prepared by HR 1, approved by HR 2 and the Super Admin), ready to be paid. */
async function approved(emp, edit) {
  const c = await approvedCase(emp);
  let s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
  if (edit) s = ok(await put(hr1, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: await edit(s) }));
  s = await confirm(s);
  ok(await post(hr2, `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }));
  s = await read(s.id);
  ok(await post(admin, `/hrms/settlements/${s.id}/approve`, { version: s.version }));
  return read(s.id);
}
const pay = (s) => post(hr3, `/hrms/settlements/${s.id}/payment`, { reference: `UTR-${crypto.randomBytes(4).toString('hex')}`, date: ymd(0), mode: 'bank', version: s.version });
const rowOf = async (id, query = {}) => ok(await get(hr1, '/hrms/settlements', { limit: 100, ...query })).items.find((r) => r.id === id);

beforeAll(async () => {
  org = await newOrg('SettleClosing');
  await setOrgPlan(org, 'enterprise');
  admin = { ...org, id: org.user.id };
  hr1 = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  hr3 = await addMember(org, 'hr');
}, 120000);

// =====================================================================================================
describe('C3b: the list rows say which way the recorded payment went', () => {
  it('a row carries no direction until a payment is recorded, then the direction of what was recorded, and never an amount', async () => {
    const s = await approved(await newEmp());
    expect(s.totals.direction).toBe('to_employee');
    expect((await rowOf(s.id)).direction).toBeNull();
    ok(await pay(s));
    const row = await rowOf(s.id);
    expect(row).toMatchObject({ status: 'paid', direction: 'to_employee' });
    expect(JSON.stringify(row)).not.toMatch(/Paise|amount/i);
    // The list filtered by status or by a search word carries the same words.
    expect((await rowOf(s.id, { status: 'paid' })).direction).toBe('to_employee');
    expect((await rowOf(s.id, { q: s.settlementNo })).direction).toBe('to_employee');
  });

  it('a settlement whose employee owes the company is closed with nothing paid: the row says from_employee', async () => {
    const s = await approved(await newEmp(), () => [{ op: 'add', side: 'deduction', topic: 'other', label: 'Advance paid outside payroll', amount: 900000, reason: 'Approved by the finance head, recovered in full' }]);
    expect(s.totals.direction).toBe('from_employee');
    ok(await pay(s));
    expect(await rowOf(s.id)).toMatchObject({ status: 'paid', direction: 'from_employee' });
  });

  it('a settlement whose net is nil is closed with nothing paid: the row says nil', async () => {
    // The final salary is whatever the calculation gives; a deduction of exactly that brings the net to nothing.
    const s = await approved(await newEmp(), (first) => [{ op: 'add', side: 'deduction', topic: 'other', label: 'Recovered in full', amount: (first.totals.netPaise / 100).toFixed(2), reason: 'Everything owed is set against what the employee owes' }]);
    expect(s.totals).toMatchObject({ netPaise: 0, direction: 'nil' });
    const paid = ok(await pay(s));
    expect(paid.payment).toMatchObject({ direction: 'nil', netPaise: 0 });
    expect(await rowOf(s.id)).toMatchObject({ status: 'paid', direction: 'nil' });
  });

  it('a settlement that is not paid has no direction, whatever its lines add up to', async () => {
    const e = await newEmp();
    const c = await approvedCase(e);
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    ok(await put(hr1, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: [{ op: 'add', side: 'deduction', topic: 'other', label: 'Large recovery', amount: 900000, reason: 'Approved by the finance head, recovered in full' }] }));
    expect((await read(s.id)).totals.direction).toBe('from_employee');
    expect((await rowOf(s.id)).direction).toBeNull();
  });
});

// =====================================================================================================
describe('C3c: the line of the final salary is named in words, from the real dates', () => {
  it('a part-month reads "Final salary for November 2026 (1 to 15 November)", not "2026-11 (1 to 15)"', async () => {
    const c = await approvedCase(await newEmp(), '2026-11-15');
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    const final = s.lines.find((l) => l.key === 'final_salary');
    expect(final.label).toBe('Final salary for November 2026 (1 to 15 November)');
    expect(final.basis).toMatchObject({ month: '2026-11' }); // the key and the basis keep the machine-readable month
  });

  it('the first and the last day of a month, a leap-year February and a year end are written from the date', async () => {
    const cases = [['2026-12-01', 'Final salary for December 2026 (1 to 1 December)'], ['2026-12-31', 'Final salary for December 2026 (1 to 31 December)'], ['2028-02-29', 'Final salary for February 2028 (1 to 29 February)'], ['2026-01-09', 'Final salary for January 2026 (1 to 9 January)']];
    for (const [lastDay, label] of cases) {
      const c = await approvedCase(await newEmp(), lastDay);
      const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
      expect(s.lines.find((l) => l.key === 'final_salary').label, lastDay).toBe(label);
    }
  });

  it('a person with no salary set has the same month in words, and no line reads like a machine month', async () => {
    const c = await approvedCase(await newEmp(0), '2026-11-20');
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    const final = s.lines.find((l) => l.key === 'final_salary');
    expect(final.label).toBe('Final salary for November 2026');
    for (const l of s.lines) expect(l.label, l.key).not.toMatch(/\b\d{4}-\d{2}\b|\(1 to \d{2}\)/);
  });

  it('the words come from the date itself: every month, and a day written without a leading zero', () => {
    const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    names.forEach((n, i) => expect(partMonthWords(`2027-${String(i + 1).padStart(2, '0')}-07`)).toBe(`1 to 7 ${n}`));
  });
});
