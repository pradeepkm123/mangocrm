import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification } from '../src/models/index.js';
import { Expense } from '../src/modules/billing-plus/model.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { Settlement } from '../src/modules/hrms/settlement-models.js';
import * as socket from '../src/realtime/socket.js';

useTestApp();

/**
 * The adversarial review of phase H5 (full and final settlement): requests that got through the first build and must stay
 * refused. Each test was red before its fix.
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
let tenantId;
let admin;
let hr1;
let hr2;
let hr3; // the third hand: records the payments (the preparer and the HR approver may not, see "recorded by a third person" in hrms-settlement.test.js)

const newEmp = async (role = 'sales_executive', pay = 20000) => {
  const e = await addMember(org, role, { title: 'Sales Executive' });
  ok(await put(org, `/payroll/employees/${e.id}`, { joinDate: '2024-01-01', salary: { mode: 'monthly', monthly: pay, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' }, rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 } }));
  return e;
};
/** A resignation recorded, reviewed by a second HR person, approved by the Super Admin, its last working day set to today. */
async function approvedCase(emp) {
  const c = ok(await post(hr1, '/hrms/exits', { userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), 201);
  ok(await post(hr2, `/hrms/exits/${c.id}/review`, {}));
  ok(await post(admin, `/hrms/exits/${c.id}/approve`, {}));
  await Resignation.updateOne({ _id: c.id }, { $set: { lastDay: ymd(0), confirmedLastDay: ymd(0), proposedLastDay: ymd(0) } }).setOptions(X);
  return c;
}
const INCENTIVE = [{ op: 'add', side: 'earning', topic: 'incentive', label: 'Quarter incentive', amount: 5000, reason: 'Approved by the sales head' }];
const lines = (who, s, ops, version = s.version) => put(who, `/hrms/settlements/${s.id}/lines`, { version, ops });
const read = async (id, who = hr1) => ok(await get(who, `/hrms/settlements/${id}`));
const confirm = async (s, who = hr1) => {
  let cur = s;
  for (const step of ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']) cur = ok(await post(who, `/hrms/settlements/${s.id}/verify`, { step, version: s.version }));
  return cur;
};
/** A settlement through to the Super Admin's approval (prepared by HR 1, approved by HR 2 and the Super Admin). */
async function approvedSettlement(emp, ops = INCENTIVE) {
  const c = await approvedCase(emp);
  let s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
  s = ok(await lines(hr1, s, ops));
  s = await confirm(s);
  ok(await post(hr2, `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }));
  s = await read(s.id);
  ok(await post(admin, `/hrms/settlements/${s.id}/approve`, { version: s.version }));
  return { c, s: await read(s.id) };
}
const pay = (s, body = {}, who = hr3) => post(who, `/hrms/settlements/${s.id}/payment`, { reference: `UTR-${crypto.randomBytes(4).toString('hex')}`, date: ymd(0), mode: 'bank', version: s.version, ...body });

beforeAll(async () => {
  org = await newOrg('SettleReview');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  hr1 = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  hr3 = await addMember(org, 'hr');
}, 120000);

afterEach(() => { vi.restoreAllMocks(); });

// =====================================================================================================
describe('the person whose settlement it is learns nothing, also from the audit readers and the live channel', () => {
  it('an HR person who is leaving finds no trace of their own settlement in the HR audit history, the overview, the dashboard or the audit log', async () => {
    const leaver = await addMember(org, 'hr');
    const base = ok(await get(org, `/users/${leaver.id}/features`));
    ok(await put(org, `/users/${leaver.id}/features`, { permissions: [...base.effective, 'audit.view', 'reports.view'] }));
    const other = await approvedCase(await newEmp());
    const otherSettlement = ok(await post(hr1, `/hrms/exits/${other.id}/settlement`, {}), 201);
    await setPayAndCase(leaver);
    const c = await approvedCase(leaver);
    let s = ok(await post(hr2, `/hrms/exits/${c.id}/settlement`, {}), 201);
    s = ok(await lines(hr1, s, INCENTIVE));
    s = await confirm(s, hr2);
    // The last thing written is about the leaver's settlement, so the overview's latest five would show it.
    const mine = (i) => i.entityId === s.id || JSON.stringify(i).includes(s.settlementNo);

    const history = ok(await get(leaver, '/hrms/audit', { limit: 100 }));
    expect(history.items.filter(mine)).toEqual([]);
    expect(JSON.stringify(history)).not.toContain(s.settlementNo);
    expect(history.items.some((i) => i.entityId === otherSettlement.id)).toBe(true); // other people's settlements are still theirs to read
    expect(ok(await get(leaver, '/hrms/audit', { action: 'hrms.settlement', limit: 100 })).items.filter(mine)).toEqual([]);
    expect(JSON.stringify(ok(await get(leaver, '/hrms/overview')).recent)).not.toContain(s.settlementNo);
    expect(JSON.stringify(ok(await get(leaver, '/dashboard')).activity ?? [])).not.toContain(s.settlementNo);
    expect(JSON.stringify(ok(await get(leaver, '/audit-logs', { limit: 100 })))).not.toContain(s.settlementNo);
    expect(JSON.stringify(ok(await get(leaver, `/staff-report/people/${hr2.id}/history`)))).not.toContain(s.settlementNo);
    // Their own settlement is in no list and no count either.
    const mineList = ok(await get(leaver, '/hrms/settlements'));
    const hrList = ok(await get(hr1, '/hrms/settlements'));
    expect(hrList.counts.all - mineList.counts.all).toBe(1);
    // The others who work HR still read it, and so does the Super Admin.
    for (const who of [hr1, hr2, admin]) {
      expect(ok(await get(who, '/hrms/audit', { limit: 100 })).items.some(mine), who.id).toBe(true);
    }
    expect(JSON.stringify(ok(await get(admin, '/audit-logs', { limit: 100 })))).toContain(s.settlementNo);
  }, 180000);

  it('the open pages of the person who is leaving are not told to refresh when their own settlement is worked', async () => {
    const leaver = await addMember(org, 'hr');
    await setPayAndCase(leaver);
    const c = await approvedCase(leaver);
    const toUser = vi.spyOn(socket, 'emitToUser');
    let s = ok(await post(hr2, `/hrms/exits/${c.id}/settlement`, {}), 201);
    s = ok(await lines(hr1, s, INCENTIVE));
    s = ok(await post(hr2, `/hrms/settlements/${s.id}/recalculate`, {}));
    s = await confirm(s, hr2);
    ok(await post(hr2, `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }));
    s = await read(s.id, hr1);
    ok(await post(admin, `/hrms/settlements/${s.id}/approve`, { version: s.version }));
    s = await read(s.id, hr1);
    ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    ok(await pay(s, {}, hr3));
    s = await read(s.id, hr1);
    ok(await post(hr1, `/hrms/settlements/${s.id}/finance`, {}));
    const told = new Set(toUser.mock.calls.filter(([, event]) => event === 'changed').map(([id]) => String(id)));
    expect(told.has(hr1.id)).toBe(true);
    expect(told.has(hr2.id)).toBe(true);
    expect(told.has(leaver.id)).toBe(false);
  }, 180000);
});

/** A leaver needs a salary for the calculation to have a figure. */
async function setPayAndCase(emp) {
  ok(await put(org, `/payroll/employees/${emp.id}`, { joinDate: '2024-01-01', salary: { mode: 'monthly', monthly: 30000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' }, rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 } }));
}

// =====================================================================================================
describe('the statement in the vault is the settlement\'s own', () => {
  it('a draft statement is not approved or released through the documents routes: the settlement approves it when the payment is recorded', async () => {
    const e = await newEmp();
    const { s } = await approvedSettlement(e);
    const made = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    expect(made.statement.final).toBe(false);
    const docId = made.statement.documentId;
    // A second HR person, and the Super Admin, try to push the DRAFT (watermarked, before the payment) out to the employee.
    for (const who of [hr2, admin]) {
      const r = await post(who, `/hrms/documents/${docId}/approve`, {});
      expect(r.status, 'approve').toBe(409);
      expect((await post(who, `/hrms/documents/${docId}/release`, {})).status, 'release').toBe(409);
    }
    expect((await EmployeeDocument.findById(docId).setOptions(X).lean()).status).toBe('draft');
    expect(await Notification.countDocuments({ tenantId, userId: e.id, type: 'hrms.document.ready' }).setOptions(X)).toBe(0);
    // After the payment the settlement makes the final statement approved itself, and the documents route releases it.
    ok(await pay(s));
    const finalMade = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    expect(finalMade.statement.final).toBe(true);
    expect((await EmployeeDocument.findById(docId).setOptions(X).lean()).status).toBe('approved');
    ok(await post(hr2, `/hrms/documents/${docId}/release`, {}));
    expect((await read(s.id)).status).toBe('released');
    expect(await Notification.countDocuments({ tenantId, userId: e.id, type: 'hrms.document.ready' }).setOptions(X)).toBe(1);
  }, 180000);

  it('a statement that went out of date stays a draft nobody can approve: figures changed after it was made', async () => {
    const e = await newEmp();
    const { s } = await approvedSettlement(e);
    const made = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    // The figures change: the settlement goes back to a draft, the statement is out of date.
    const changed = ok(await lines(hr2, s, [{ op: 'add', side: 'earning', topic: 'bonus', label: 'Late bonus', amount: 100, reason: 'Added after the statement' }]));
    expect(changed.status).toBe('draft');
    expect((await post(hr2, `/hrms/documents/${made.statement.documentId}/approve`, {})).status).toBe(409);
  }, 180000);

  it('an HR person who is leaving does not find their own statement in the vault: not by id, not in a list, not in their own vault; everyone else and the Super Admin do', async () => {
    const leaver = await addMember(org, 'hr');
    await setPayAndCase(leaver);
    const c = await approvedCase(leaver);
    let s = ok(await post(hr2, `/hrms/exits/${c.id}/settlement`, {}), 201);
    s = ok(await lines(hr2, s, INCENTIVE));
    s = await confirm(s, hr2);
    ok(await post(hr1, `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }));
    s = await read(s.id, hr1);
    ok(await post(admin, `/hrms/settlements/${s.id}/approve`, { version: s.version }));
    const made = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    const docId = made.statement.documentId;
    // The route of the settlement is closed to them (selfFilter); so must the documents routes be.
    expect((await get(leaver, `/hrms/settlements/${s.id}/statement/open`)).status).toBe(404);
    for (const [method, path, body] of [
      ['get', `/hrms/documents/${docId}`], ['get', `/hrms/documents/${docId}/open`], ['get', `/hrms/documents/${docId}/access-log`],
      ['post', `/hrms/documents/${docId}/revoke`, { reason: 'It is my own statement' }], ['patch', `/hrms/documents/${docId}`, { title: 'Mine now' }],
    ]) {
      const r = await (method === 'get' ? get(leaver, path) : api[method](`${V}${path}`).set(leaver.auth).send(body || {}));
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    const listed = ok(await get(leaver, '/hrms/documents', { userId: leaver.id, limit: 100 }));
    expect(listed.items.filter((d) => d.type === 'fnf_statement')).toEqual([]);
    expect(ok(await get(leaver, '/hrms/documents', { type: 'fnf_statement', limit: 100 })).items.filter((d) => d.userId === leaver.id)).toEqual([]);
    expect(ok(await get(leaver, `/hrms/employees/${leaver.id}/documents`)).documents.filter((d) => d.type === 'fnf_statement')).toEqual([]);
    for (const who of [hr1, hr2, admin]) {
      expect((await get(who, `/hrms/documents/${docId}`)).status, who.id).toBe(200);
      expect(ok(await get(who, `/hrms/employees/${leaver.id}/documents`)).documents.some((d) => d.id === docId)).toBe(true);
    }
    // Their own settings of the document are unchanged.
    expect((await EmployeeDocument.findById(docId).setOptions(X).lean()).status).toBe('draft');
  }, 180000);
});

// =====================================================================================================
describe('an amount is a figure', () => {
  it('a blank, empty or non-numeric amount is refused; it is never read as zero (an override could empty the final salary of a leaver)', async () => {
    const e = await newEmp();
    const c = await approvedCase(e);
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    const salary = s.lines.find((l) => l.key === 'final_salary');
    expect(salary.amountPaise).toBeGreaterThan(0);
    for (const bad of ['', '   ', null, [], false, true, {}]) {
      const r = await lines(hr1, s, [{ op: 'override', key: 'final_salary', amount: bad, reason: 'A blank amount is not nothing' }]);
      expect(r.status, JSON.stringify(bad)).toBe(422);
      const a = await lines(hr1, s, [{ op: 'add', side: 'earning', topic: 'bonus', label: 'Blank', amount: bad, reason: 'A blank amount is not a figure' }]);
      expect(a.status, `add ${JSON.stringify(bad)}`).toBe(422);
    }
    const stored = await Settlement.findById(s.id).setOptions(X).lean();
    expect(stored.version).toBe(1);
    expect(stored.lines.find((l) => l.key === 'final_salary').amountPaise).toBe(salary.amountPaise);
    // A real zero is still a figure HR may choose, with its reason.
    const zero = ok(await lines(hr1, s, [{ op: 'override', key: 'final_salary', amount: 0, reason: 'Paid another way in cash' }]));
    expect(zero.lines.find((l) => l.key === 'final_salary')).toMatchObject({ amountPaise: 0 });
    const text = ok(await lines(hr2, zero, [{ op: 'override', key: 'final_salary', amount: '1250.50', reason: 'The amount typed as text' }]));
    expect(text.lines.find((l) => l.key === 'final_salary')).toMatchObject({ amountPaise: 125050 });
  }, 120000);
});

// =====================================================================================================
describe('Finance', () => {
  it('an expense somebody else made with the same words does not stand in for the settlement\'s entry: it is the payment\'s amount and reference that identify it', async () => {
    const e = await newEmp();
    const { s } = await approvedSettlement(e);
    // A person with no part in the settlement makes an expense with the words the entry will have (the number is not a secret).
    const { tenantStore } = await import('../src/utils/tenantContext.js');
    const forged = await tenantStore.run({ tenantId }, () => Expense.create({
      tenantId, category: 'Employee settlement', description: `Full and final settlement ${s.settlementNo}`, payee: 'Somebody', amount: 100, total: 100, mode: 'Cash',
    }));
    const paid = ok(await pay(s, { reference: 'NEFT 445566' }));
    expect(paid.payment.finance.state).toBe('posted');
    expect(paid.payment.finance.expenseId).not.toBe(String(forged._id));
    const mine = await Expense.findById(paid.payment.finance.expenseId).setOptions(X).lean();
    expect(mine).toMatchObject({ amount: paid.payment.netPaise, reference: 'NEFT 445566' });
  }, 180000);
});

// =====================================================================================================
describe('what the payment leaves in the audit log and on the dashboard', () => {
  it('the expense entry of a settlement is in the audit log without its amount: the readers of the audit log and the dashboard are not all Finance', async () => {
    const e = await newEmp();
    const { s } = await approvedSettlement(e);
    const reader = await addMember(org, 'sales_executive');
    const base = ok(await get(org, `/users/${reader.id}/features`));
    ok(await put(org, `/users/${reader.id}/features`, { permissions: [...base.effective, 'audit.view'] }));
    const paid = ok(await pay(s, { reference: 'NEFT 990011' }));
    expect(paid.payment.finance.state).toBe('posted');
    const net = paid.payment.netPaise;
    const amount = `₹${(net / 100).toLocaleString('en-IN')}`;
    const rows = await AuditLog.find({ tenantId, entity: 'Expense', entityId: paid.payment.finance.expenseId }).setOptions(X).lean();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(rows)).not.toContain(amount);
    expect(JSON.stringify(rows)).not.toContain('990011');
    for (const path of ['/audit-logs', '/dashboard']) {
      const text = JSON.stringify(ok(await get(reader, path, path === '/audit-logs' ? { limit: 100 } : {})));
      expect(text, path).not.toContain(amount);
      expect(text, path).not.toContain('990011');
    }
    // The entry itself is in Finance, with its amount: that is what Finance is told.
    expect(await Expense.findById(paid.payment.finance.expenseId).setOptions(X).lean()).toMatchObject({ amount: net });
  }, 180000);
});

// =====================================================================================================
describe('a look is recorded before the record is given back, also by a step that changes nothing', () => {
  const views = (id) => AuditLog.countDocuments({ tenantId, action: 'hrms.settlement.view', entityId: id }).setOptions(X);

  it('"record in Finance" again, on a settlement whose entry is already made, answers with the whole record only after the look is written (503 when it can not be)', async () => {
    const { s } = await approvedSettlement(await newEmp());
    const paid = ok(await pay(s));
    expect(paid.payment.finance.state).toBe('posted');
    const before = await views(s.id);
    const again = ok(await post(hr1, `/hrms/settlements/${s.id}/finance`, {}));
    expect(again.lines.length).toBeGreaterThan(0);
    expect(await views(s.id)).toBe(before + 1);
    vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('the audit log is down'));
    const blocked = await post(hr2, `/hrms/settlements/${s.id}/finance`, {});
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(blocked.body)).not.toMatch(/amountPaise|totals|lines|Rs\./);
  }, 180000);

  it('the same for a settlement that owes nothing to Finance (a net the employee owes): nothing to record, and still the look is written first', async () => {
    const owes = [{ op: 'add', side: 'deduction', topic: 'other', label: 'Recovery', amount: 90000, reason: 'Agreed in writing with the employee' }];
    const { s } = await approvedSettlement(await newEmp(), owes);
    const paid = ok(await pay(s));
    expect(paid.payment).toMatchObject({ direction: 'from_employee', finance: { state: 'not_needed' } });
    const before = await views(s.id);
    ok(await post(hr1, `/hrms/settlements/${s.id}/finance`, {}));
    expect(await views(s.id)).toBe(before + 1);
    vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('the audit log is down'));
    expect((await post(hr2, `/hrms/settlements/${s.id}/finance`, {})).status).toBe(503);
  }, 180000);
});

// =====================================================================================================
describe('a statement HR has to take back', () => {
  it('a released statement that is revoked in the documents area can be made again: the settlement is paid again, it is not stuck as released', async () => {
    const e = await newEmp();
    const { s } = await approvedSettlement(e);
    ok(await pay(s));
    const made = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    const docId = made.statement.documentId;
    ok(await post(hr2, `/hrms/documents/${docId}/release`, {}));
    expect((await read(s.id)).status).toBe('released');
    ok(await post(hr2, `/hrms/documents/${docId}/revoke`, { reason: 'Printed with a wrong name' }));
    const back = await read(s.id);
    expect(back.status).toBe('paid');
    expect(back.history.at(-1)).toMatchObject({ type: 'statement' });
    const again = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    expect(again.statement.documentId).not.toBe(docId);
    expect(again.statement).toMatchObject({ final: true, documentStatus: 'approved', outdated: false });
    ok(await post(hr2, `/hrms/documents/${again.statement.documentId}/release`, {}));
    expect((await read(s.id)).status).toBe('released');
  }, 180000);
});

// =====================================================================================================
describe('the live channel', () => {
  it('making, releasing and revoking a statement does not tell every connected employee that HR changed something: only the people who work HR are told', async () => {
    const e = await newEmp();
    const { s } = await approvedSettlement(e);
    ok(await pay(s));
    const tenantWide = vi.spyOn(socket, 'emitToTenant');
    const toUser = vi.spyOn(socket, 'emitToUser');
    const made = ok(await post(hr1, `/hrms/settlements/${s.id}/statement`, {}), 201);
    ok(await post(hr2, `/hrms/documents/${made.statement.documentId}/release`, {}));
    ok(await post(hr2, `/hrms/documents/${made.statement.documentId}/revoke`, { reason: 'Printed with a wrong name' }));
    const wide = tenantWide.mock.calls.filter(([, event, payload]) => event === 'changed' && payload?.entity === 'hrms');
    expect(wide).toEqual([]);
    const told = new Set(toUser.mock.calls.filter(([, event]) => event === 'changed').map(([id]) => String(id)));
    expect(told.has(hr1.id)).toBe(true);
    expect(told.has(hr2.id)).toBe(true);
    expect(told.has(e.id)).toBe(false);
  }, 180000);
});
