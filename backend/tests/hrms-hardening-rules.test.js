import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Lead, Customer, Task } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { Asset } from '../src/modules/hrms/assets-models.js';
import * as docs from '../src/modules/hrms/documents.js';
import { unregisterExitProvider } from '../src/modules/hrms/exit-registry.js';
import { parsePaise, parseWhole, parseDecimal } from '../src/modules/hrms/numbers.js';
import { linesBody } from '../src/modules/hrms/settlement-validators.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * Hardening of the HRMS: the rules the reviewers left open. Each block is one rule and says what it was before.
 *  (a) a paper about the approver or releaser is approved and released by the Super Admin only
 *  (b) the H3 route does not make a relieving letter or an experience certificate for a person whose exit is open
 *  (c) a lost asset keeps the clearance item of its group pending until HR waives it with a reason, or it is found
 *  (d) a handover goes only where the person can hold it (branch, and the CRM permission of the thing)
 *  (e) a return approved with another outcome needs a written reason, and a failed form does not leak its error
 *  (f) every amount and quantity is plain digits: no hex, no exponent, no empty box that is zero
 *  (i) the directory does not count a leaver's own settlement statement
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const PW = 'Passw0rd!';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});

let A;
let tenantId;
let north;
let south;
let deskHr; // a branch-locked HR person of North
let northSales;
let southSales;
let northHelper; // an employee of North who works with nothing in the CRM
let sn = 0;
let leadNo = 9000;
const serial = () => `HR-${crypto.randomBytes(3).toString('hex')}-${(sn += 1)}`;
const inTenant = (fn) => tenantStore.run({ tenantId }, fn);
const caseOf = async (who, id) => ok(await get(who, `/hrms/exits/${id}`));
const item = (c, key) => c.clearance.items.find((i) => i.key === key);
const steps = (c) => Object.fromEntries(c.tracker.steps.map((s) => [s.key, s]));

/** A user of a custom role (a role made on the Roles page), signed in. */
async function userOfRole(roleId, extra = {}) {
  const email = `custom.${Date.now()}.${(sn += 1)}@example.com`;
  const created = ok(await post(A.org, '/users', { name: `Custom ${sn}`, email, roleId, password: PW, ...extra }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: PW }));
  return { id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` }, token: login.accessToken, email };
}

/** A new employee of the company, with the profile the letters need when asked. */
async function newEmp({ role = 'sales_executive', letters = false, extra = {} } = {}) {
  const e = await addMember(A.org, role, { title: 'Sales Executive', ...extra });
  if (letters) ok(await patch(A.hr, `/hrms/employees/${e.id}/profile`, { employeeCode: `EMP-${e.id.slice(-6)}`, department: 'Sales', joinDate: ymd(-400) }));
  return e;
}
const mkCase = async (emp, body = {}, who = A.hr) => ok(await post(who, '/hrms/exits', {
  userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', ...body,
}), 201);
/** Recorded by HR, reviewed by the second HR person, approved by the Super Admin. */
async function approved(emp, body = {}) {
  const c = await mkCase(emp, body);
  ok(await post(A.hr2, `/hrms/exits/${c.id}/review`));
  return ok(await post(A.admin, `/hrms/exits/${c.id}/approve`));
}

const lead = (userId, extra = {}) => inTenant(() => Lead.create({ tenantId, leadNo: (leadNo += 1), firstName: 'Lead', lastName: `No${leadNo}`, assigneeId: userId, ownerId: userId, stage: 'New Enquiry', ...extra }));
const customer = (userId, extra = {}) => inTenant(() => Customer.create({ tenantId, name: `Customer ${(leadNo += 1)}`, ownerId: userId, ...extra }));
const todo = (userId, extra = {}) => inTenant(() => Task.create({ tenantId, title: `Call ${(leadNo += 1)}`, date: ymd(1), assigneeId: userId, ...extra }));

const tagOf = async (asset) => (await Asset.findById(asset.id).setOptions(X).lean()).assetTag;
const mkAsset = async (extra = {}) => ok(await post(A.hr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: serial(), ...extra }), 201);
const holds = async (asset, emp) => ok(await post(A.hr, `/hrms/assets/${asset.id}/assign`, { userId: emp.id }), 201);
const setStatus = (asset, to, note = 'Because it is needed') => post(A.hr, `/hrms/assets/${asset.id}/status`, { to, note });
const mark = (c, key, body, who = A.hr) => put(who, `/hrms/exits/${c.id}/clearance/${key}`, body);

beforeAll(async () => {
  const o = await newOrg('Hardening');
  await setOrgPlan(o, 'enterprise');
  A = { org: o, admin: { ...o, id: o.user.id } };
  tenantId = new mongoose.Types.ObjectId(o.user.tenantId);
  A.hr = await addMember(o, 'hr');
  A.hr2 = await addMember(o, 'hr');
  A.hr3 = await addMember(o, 'hr');
  north = ok(await post(o, '/branches', { name: 'North' }), 201).id;
  south = ok(await post(o, '/branches', { name: 'South' }), 201).id;
  const desk = ok(await post(o, '/roles', { name: 'North people desk', worksLike: 'hr', scope: 'branch' }), 201);
  deskHr = await userOfRole(desk.id, { branchId: north });
  northSales = await addMember(o, 'sales_executive', { branchId: north });
  southSales = await addMember(o, 'sales_executive', { branchId: south });
  const helpers = ok(await post(o, '/roles', { name: 'Floor helpers', worksLike: 'staff', permissions: ['hrms.self'] }), 201);
  northHelper = await userOfRole(helpers.id, { branchId: north });
  // Letters: who signs, and the templates the tests need approved by a second person.
  ok(await put(A.hr, '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }));
  await post(A.hr, '/hrms/templates/defaults', {});
  const templates = ok(await get(A.hr, '/hrms/templates')).items;
  for (const t of templates.filter((x) => ['nda', 'relieving_letter', 'experience_certificate'].includes(x.type) && x.status === 'draft')) ok(await post(A.hr2, `/hrms/templates/${t.id}/approve`));
  for (const who of [A.hr, A.hr2, A.hr3, A.admin]) ok(await patch(A.hr2, `/hrms/employees/${who.id}/profile`, { employeeCode: `EMP-${who.id.slice(-6)}`, joinDate: ymd(-900) }));
  unregisterExitProvider('settlement');
}, 180000);

afterEach(() => { vi.restoreAllMocks(); unregisterExitProvider('settlement'); });

// =====================================================================================================
describe('(a) a paper about the approver or the releaser is approved and released by the Super Admin only', () => {
  const make = (about, by = A.hr2) => post(by, '/hrms/documents/generate', { userId: about.id, type: 'nda', title: `NDA of ${about.id.slice(-4)}` });

  it('an HR person cannot approve or release a paper about themselves; another HR person can', async () => {
    const d = ok(await make(A.hr), 201);
    const approve = await post(A.hr, `/hrms/documents/${d.id}/approve`);
    expect(approve.status).toBe(403);
    expect(approve.body.error.message).toMatch(/about you/);
    expect((await EmployeeDocument.findById(d.id).setOptions(X).lean()).status).toBe('draft');
    expect(ok(await post(A.hr3, `/hrms/documents/${d.id}/approve`)).status).toBe('approved');
    const release = await post(A.hr, `/hrms/documents/${d.id}/release`, {});
    expect(release.status).toBe(403);
    expect(release.body.error.message).toMatch(/about you/);
    expect((await EmployeeDocument.findById(d.id).setOptions(X).lean()).status).toBe('approved');
    expect(ok(await post(A.hr3, `/hrms/documents/${d.id}/release`, {})).document.status).toBe('released');
  });

  it('the Super Admin may approve and release a paper about themselves, as they may for one they made', async () => {
    const d = ok(await make(A.admin), 201);
    expect(ok(await post(A.admin, `/hrms/documents/${d.id}/approve`)).status).toBe('approved');
    expect(ok(await post(A.admin, `/hrms/documents/${d.id}/release`, {})).document.status).toBe('released');
  });

  it('the rule is on the service as well, and a paper about someone else is not affected', async () => {
    const ctx = await buildContext(A.hr.token);
    const about = ok(await make(A.hr3), 201);
    await expect(inTenant(() => docs.approve(ctx, about.id))).resolves.toMatchObject({ status: 'approved' }); // A.hr is not the subject (A.hr3 is)
    const mine = ok(await make(A.hr), 201);
    await expect(inTenant(() => docs.approve(ctx, mine.id))).rejects.toMatchObject({ status: 403 });
    // (A statement of a settlement is still refused by this route: hrms-settlement-review.test.js, where a second HR person and the Super Admin both get 409.)
  });
});

// =====================================================================================================
describe('(b) the H3 route does not make exit letters for a person whose exit is open', () => {
  const generate = (emp, type, by = A.hr) => post(by, '/hrms/documents/generate', { userId: emp.id, type, extra: { last_working_day: '31 Mar 2027' }, title: `${type} ${emp.id.slice(-4)}` });
  const lettersOf = (emp, type) => EmployeeDocument.countDocuments({ tenantId, userId: emp.id, type }).setOptions(X);

  it('refuses both letters while the exit is recorded, reviewed or approved, and makes none; other papers are unaffected', async () => {
    const e = await newEmp({ letters: true });
    const c = await mkCase(e);
    for (const type of ['relieving_letter', 'experience_certificate']) {
      const r = await generate(e, type);
      expect(r.status, `${type} when recorded`).toBe(409);
      expect(r.body.error.code).toBe('EXIT_IN_PROGRESS');
      expect(r.body.error.message).toMatch(/exit area/);
      expect(r.body.error.message).toContain(c.caseNo);
      expect(await lettersOf(e, type)).toBe(0);
    }
    expect((await generate(e, 'nda')).status).toBe(201); // an NDA is not an exit letter
    ok(await post(A.hr2, `/hrms/exits/${c.id}/review`));
    expect((await generate(e, 'relieving_letter')).status).toBe(409);
    ok(await post(A.admin, `/hrms/exits/${c.id}/approve`));
    const r = await generate(e, 'experience_certificate');
    expect(r.status).toBe(409);
    expect(r.body.error.details).toMatchObject({ caseNo: c.caseNo, status: 'approved' });
    expect(await lettersOf(e, 'relieving_letter')).toBe(0);
    expect(await lettersOf(e, 'experience_certificate')).toBe(0);
    // the exit area's own letter button is the way, and it is not stopped by this rule
    for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c, key, { status: 'cleared' }));
    ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
    const made = ok(await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' }), 201);
    expect(made.document).toMatchObject({ type: 'relieving_letter' });
    expect(await lettersOf(e, 'relieving_letter')).toBe(1);
  });

  it('the person whose own exit it is is not told the case number; a stranger is still 404', async () => {
    const e = await newEmp({ role: 'hr', letters: true });
    await mkCase(e, {}, A.hr2);
    const own = await generate(e, 'relieving_letter', e);
    expect([403, 409]).toContain(own.status); // an HR person generating a paper about themselves is refused either way; never a case number
    expect(JSON.stringify(own.body)).not.toMatch(/RES-|EXT-|caseNo/);
    expect((await post(A.hr, '/hrms/documents/generate', { userId: NOBODY, type: 'relieving_letter', extra: { last_working_day: '31 Mar 2027' } })).status).toBe(404);
  });

  it('is open for a person with no exit case, a withdrawn one and a completed one', async () => {
    const none = await newEmp({ letters: true });
    expect((await generate(none, 'relieving_letter')).status).toBe(201);
    const withdrawn = await newEmp({ letters: true });
    const w = await mkCase(withdrawn);
    ok(await post(A.hr, `/hrms/exits/${w.id}/withdraw`, { reason: 'They decided to stay' }));
    expect((await generate(withdrawn, 'experience_certificate')).status).toBe(201);
    const done = await newEmp({ letters: true });
    const c = await mkCase(done);
    await Resignation.updateOne({ _id: c.id }, { $set: { status: 'completed', open: false } }).setOptions(X);
    expect((await generate(done, 'relieving_letter')).status).toBe(201);
    expect((await generate(done, 'experience_certificate')).status).toBe(201);
  });
});

// =====================================================================================================
describe('(c) a lost asset keeps its clearance item pending until HR waives it with a reason, or it is found', () => {
  const laptop = (c) => item(c, 'laptop_returned');

  it('a laptop lost while held: pending with the loss listed, no recovery amount; waived only with a reason; a later loss is not covered', async () => {
    const e = await newEmp();
    const l1 = await mkAsset({ purchaseValue: 55000 });
    await holds(l1, e);
    const c = await approved(e);
    expect(laptop(await caseOf(A.hr, c.id))).toMatchObject({ status: 'pending', waivable: false });
    const holding = await mark(c, 'laptop_returned', { status: 'waived', reason: 'Still has the laptop' });
    expect(holding.status).toBe(409);
    expect(holding.body.error.message).toMatch(/still holds/);

    ok(await setStatus(l1, 'missing', 'Lost on a site visit'));
    const tag1 = await tagOf(l1);
    const lostCase = await caseOf(A.hr, c.id);
    const it1 = laptop(lostCase);
    expect(it1).toMatchObject({ status: 'pending', auto: false, waivable: true, outstanding: [] });
    expect(it1.lost).toEqual([expect.objectContaining({ id: l1.id, tag: tag1 })]);
    expect(it1.concerns).toEqual([expect.objectContaining({ tag: tag1, state: 'missing' })]);
    // The purchase value is never an amount to recover: the list of what was lost carries none, and what the concern says is that people decide it.
    expect(JSON.stringify(it1.lost)).not.toMatch(/55000|5500000/);
    expect(it1.concerns[0].note).toMatch(/Any recovery from an employee is decided by people/);
    expect(Object.keys(it1).filter((k) => /amount|recover|deduct|paise/i.test(k))).toEqual([]);
    expect(steps(lostCase).assets.state).not.toBe('done');
    expect(steps(lostCase).assets.detail).toMatch(/1 asset lost/);

    expect((await mark(c, 'laptop_returned', { status: 'waived' })).status).toBe(422); // a reason is needed
    const waived = ok(await mark(c, 'laptop_returned', { status: 'waived', reason: 'Lost; the employee signed a declaration' }));
    expect(waived.item).toMatchObject({ status: 'waived', reason: 'Lost; the employee signed a declaration' });
    expect(laptop(await caseOf(A.hr, c.id))).toMatchObject({ status: 'waived', waivable: true });

    // a second laptop given and lost after the waiver is not covered by it
    const l2 = await mkAsset();
    await holds(l2, e);
    expect(laptop(await caseOf(A.hr, c.id)).status).toBe('pending');
    expect((await mark(c, 'laptop_returned', { status: 'waived', reason: 'Trying to waive it while held' })).status).toBe(409);
    ok(await setStatus(l2, 'missing', 'Lost as well'));
    const tag2 = await tagOf(l2);
    const again = laptop(await caseOf(A.hr, c.id));
    expect(again).toMatchObject({ status: 'pending', waivable: true });
    expect(again.lost.map((x) => x.tag).sort()).toEqual([tag1, tag2].sort());
    expect(ok(await mark(c, 'laptop_returned', { status: 'waived', reason: 'Both lost; declarations signed' })).item.status).toBe('waived');
    expect(laptop(await caseOf(A.hr, c.id)).status).toBe('waived');
  });

  it('a laptop lost through its return (outcome missing) is treated the same; found again, the item clears itself', async () => {
    const e = await newEmp();
    const l = await mkAsset();
    const loan = await holds(l, e);
    const c = await approved(e);
    ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/return`, { outcome: 'missing', note: 'Lost on a site visit' }), 201);
    ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    expect(laptop(await caseOf(A.hr, c.id))).toMatchObject({ status: 'pending', waivable: true });
    ok(await setStatus(l, 'available', 'Found under a desk'));
    expect(laptop(await caseOf(A.hr, c.id))).toMatchObject({ status: 'cleared', auto: true, lost: [], waivable: false });
  });

  it('a laptop lost and then retired from the register still counts as lost', async () => {
    const e = await newEmp();
    const l = await mkAsset();
    await holds(l, e);
    const c = await approved(e);
    ok(await setStatus(l, 'missing', 'Lost on the road'));
    ok(await setStatus(l, 'retired', 'Written off'));
    expect(laptop(await caseOf(A.hr, c.id))).toMatchObject({ status: 'pending', waivable: true });
    expect(ok(await mark(c, 'laptop_returned', { status: 'waived', reason: 'Written off by the director' })).item.status).toBe('waived');
  });

  it('nothing lost means nothing to waive: a person who returned it, or never held one', async () => {
    const e = await newEmp();
    const l = await mkAsset();
    const loan = await holds(l, e);
    const c = await approved(e);
    ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/return`, { conditionIn: 'good', outcome: 'available', serialSeen: l.serial, note: 'As inspected' }), 201);
    ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    expect(laptop(await caseOf(A.hr, c.id)).status).toBe('cleared');
    const r = await mark(c, 'laptop_returned', { status: 'waived', reason: 'Nothing was lost' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Nothing of this kind was lost/);
    const never = await approved(await newEmp());
    expect((await mark(never, 'mobile_returned', { status: 'waived', reason: 'Never had a phone' })).status).toBe(409);
    expect(ok(await mark(never, 'mobile_returned', { status: 'not_applicable', reason: 'Never had a phone' })).item.status).toBe('not_applicable'); // that one is still the way
  });
});

// =====================================================================================================
describe('(d) a handover goes only where the person can hold it', () => {
  it('a branch-locked HR person hands over to a colleague of their own branch who can hold the kind; others may go across branches', async () => {
    const leaver = await newEmp({ extra: { branchId: north } });
    const leads = [await lead(leaver.id, { branchId: north }), await lead(leaver.id, { branchId: north })];
    await customer(leaver.id, { branchId: north });
    await todo(leaver.id);
    const c = await approved(leaver);
    const give = (who, kind, to) => post(who, `/hrms/exits/${c.id}/handover/reassign`, { kind, all: true, toUserId: to.id });
    const held = () => Lead.countDocuments({ tenantId, assigneeId: leaver.id }).setOptions({ ...X, allBranches: true });

    const south1 = await give(deskHr, 'leads', southSales);
    expect(south1.status).toBe(422);
    expect(south1.body.error.details.fieldErrors.toUserId[0]).toMatch(/own branch/);
    expect(await held()).toBe(2);
    expect((await give(deskHr, 'tasks', southSales)).status).toBe(422); // any kind: the colleague is of another branch
    const noCrm = await give(deskHr, 'leads', northHelper);
    expect(noCrm.status).toBe(422);
    expect(noCrm.body.error.details.fieldErrors.toUserId[0]).toMatch(/cannot see leads/);
    expect((await give(deskHr, 'customers', northHelper)).status).toBe(422);
    expect(await held()).toBe(2);

    // to-dos need no CRM permission: any active colleague of the branch
    expect(ok(await give(deskHr, 'tasks', northHelper)).moved).toBe(1);
    expect(ok(await give(deskHr, 'leads', northSales)).moved).toBe(2);
    expect(String((await Lead.findById(leads[0]._id).setOptions({ ...X, allBranches: true }).lean()).assigneeId)).toBe(northSales.id);

    // not held to a branch: a colleague of another branch is fine, a colleague who cannot hold customers is not
    expect((await give(A.hr, 'customers', northHelper)).status).toBe(422);
    expect(ok(await give(A.hr, 'customers', southSales)).moved).toBe(1);
    expect(await Customer.countDocuments({ tenantId, ownerId: southSales.id }).setOptions({ ...X, allBranches: true })).toBe(1);
  });
});

// =====================================================================================================
describe('(e) the return, and the form of an assignment', () => {
  async function pendingReturn(outcome = 'available') {
    const e = await newEmp();
    const a = await mkAsset();
    const loan = await holds(a, e);
    ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/return`, { conditionIn: 'good', outcome, serialSeen: a.serial, note: 'As inspected' }), 201);
    return { a, loan };
  }
  const approve = (loan, body) => post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`, body);

  it('changing the outcome the inspection proposed needs a note of 5 letters or more, on the server', async () => {
    const { a, loan } = await pendingReturn('available');
    for (const body of [{ outcome: 'quarantine' }, { outcome: 'quarantine', note: '' }, { outcome: 'quarantine', note: 'abc' }, { outcome: 'quarantine', note: '  ab  ' }, { outcome: 'quarantine', note: null }]) {
      const r = await approve(loan, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.body.error.details.fieldErrors.note[0]).toMatch(/Say why you change the outcome/);
    }
    expect((await Asset.findById(a.id).setOptions(X).lean()).status).toBe('assigned'); // nothing was approved
    const done = ok(await approve(loan, { outcome: 'quarantine', note: 'Fails the battery check' }));
    expect(done.return.outcome).toBe('quarantine');
    expect((await Asset.findById(a.id).setOptions(X).lean()).status).toBe('quarantine');
  });

  it('the outcome as proposed, or none named, needs no note', async () => {
    const one = await pendingReturn('available');
    expect((await approve(one.loan, { outcome: 'available' })).status).toBe(200);
    const two = await pendingReturn('repair');
    expect((await approve(two.loan, {})).status).toBe(200);
  });

  it('a form that cannot be stored tells the client a general sentence, not the error of the database', async () => {
    const e = await newEmp();
    const a = await mkAsset();
    vi.spyOn(EmployeeDocument, 'create').mockRejectedValueOnce(new Error('E11000 duplicate key error collection: crm.employeedocuments index: secret_idx'));
    const loan = await holds(a, e);
    expect(loan.handoverForm).toMatchObject({ stored: false, reason: 'The form could not be made' });
    expect(JSON.stringify(loan)).not.toMatch(/E11000|secret_idx|employeedocuments/);
    vi.spyOn(EmployeeDocument, 'create').mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.7:27017'));
    const again = await post(A.hr, `/hrms/assets/assignments/${loan.id}/handover`);
    expect(again.status).toBe(400);
    expect(again.body.error.message).toBe('The form could not be made');
    expect(JSON.stringify(again.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.7/);
    vi.restoreAllMocks();
    expect(ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/handover`), 201)).toMatchObject({ form: { stored: true } });
  });
});

// =====================================================================================================
describe('(f) amounts and quantities are plain digits', () => {
  const register = (purchaseValue) => post(A.hr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: serial(), purchaseValue });
  const paiseOf = async (id) => (await Asset.findById(id).setOptions(X).lean()).purchaseValuePaise;

  it('the numbers module reads only what a person would write', () => {
    for (const bad of ['0x10', '1e3', '1E3', ' ', '', '1,500', 'Infinity', '-Infinity', 'NaN', '1500.', '.5', '12.345', '+5', [5], { a: 1 }, true, null, undefined, Infinity, NaN, 12.345, 0.1 + 0.2, 1e21]) {
      expect(parsePaise(bad), String(bad)).toBeNull();
    }
    expect(parsePaise('1500.50')).toBe(150050);
    expect(parsePaise(' 5 ')).toBe(500);
    expect(parsePaise(1500.5)).toBe(150050);
    expect(parsePaise('0')).toBe(0);
    expect(parsePaise('-3.05')).toBe(-305);
    expect(parsePaise('19.99')).toBe(1999); // exact: 19.99 * 100 is 1998.9999999999998 as a float
    expect(parseWhole('0x10')).toBeNull();
    expect(parseWhole('1e3')).toBeNull();
    expect(parseWhole('7.5')).toBeNull();
    expect(parseWhole('30')).toBe(30);
    expect(parseDecimal('12.5')).toBe(12.5);
    expect(parseDecimal('0b11')).toBeNull();
  });

  it('the purchase value of an asset: hex, exponent, blank, three decimals and the rest are refused (422); digits are kept exactly', async () => {
    for (const bad of ['0x10', '1e3', ' ', 12.345, '1,500', 'Infinity', '1500.', [5], true, -5, 1e11]) {
      const r = await register(bad);
      expect(r.status, String(bad)).toBe(422);
      expect(JSON.stringify(r.body)).toMatch(/purchaseValue/);
    }
    for (const [sent, paise] of [['1500.50', 150050], [1500.5, 150050], ['  700 ', 70000], ['0', 0]]) {
      const made = ok(await register(sent), 201);
      expect(await paiseOf(made.id), String(sent)).toBe(paise);
    }
    const cleared = ok(await register(''), 201); // an empty box is "not recorded", never zero
    expect(await paiseOf(cleared.id)).toBeNull();
    const a = await mkAsset({ purchaseValue: 100 });
    expect((await patch(A.hr, `/hrms/assets/${a.id}`, { purchaseValue: '0x10' })).status).toBe(422);
    expect(await paiseOf(a.id)).toBe(10000);
  });

  it('the cost of a repair', async () => {
    const a = await mkAsset();
    const r = ok(await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Screen is cracked' }), 201);
    ok(await post(A.hr, `/hrms/assets/repairs/${r.id}/start`, { provider: 'Repair shop' }));
    for (const bad of ['0x10', '1e3', ' ', 12.345]) expect((await post(A.hr, `/hrms/assets/repairs/${r.id}/complete`, { conditionAfter: 'good', cost: bad })).status, String(bad)).toBe(422);
    const done = ok(await post(A.hr, `/hrms/assets/repairs/${r.id}/complete`, { conditionAfter: 'good', cost: '250.75' }));
    expect(JSON.stringify(done)).toMatch(/25075|250\.75/);
  });

  it('the lines and the settings of a settlement, and the notice days of an exit', async () => {
    const line = (amount) => ({ version: 1, ops: [{ op: 'override', key: 'basic', amount, reason: 'Agreed with the employee' }] });
    for (const bad of ['0x10', '1e3', ' ', '', null, [1], true, 12.345]) {
      expect(linesBody.safeParse(line(bad)).success, String(bad)).toBe(false);
      expect((await put(A.hr, `/hrms/settlements/${NOBODY}/lines`, line(bad))).status, String(bad)).toBe(422);
    }
    expect(linesBody.safeParse(line('1500.50')).success).toBe(true);
    expect((await put(A.hr, `/hrms/settlements/${NOBODY}/lines`, line('1500.50'))).status).toBe(404); // valid: it gets as far as looking for the settlement
    expect((await put(A.hr, `/hrms/settlements/${NOBODY}/lines`, { ...line(5), version: '0x10' })).status).toBe(422);
    const before = ok(await get(A.hr, '/hrms/settlements/settings'));
    expect((await put(A.hr, '/hrms/settlements/settings', { dailyRateDays: '0x1F' })).status).toBe(422);
    expect((await put(A.hr, '/hrms/settlements/settings', { encashCapDays: '1e2' })).status).toBe(422);
    expect(ok(await get(A.hr, '/hrms/settlements/settings'))).toEqual(before);
    expect((await put(A.hr, '/hrms/exits/settings', { noticeDays: '0x10' })).status).toBe(422);
    expect((await put(A.hr, '/hrms/exits/settings', { noticeDays: '30' })).status).toBe(200);
    const e = await newEmp();
    expect((await post(A.hr, '/hrms/exits', { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', noticeDays: '1e1' })).status).toBe(422);
    expect(await Resignation.countDocuments({ tenantId, userId: e.id }).setOptions(X)).toBe(0);
  });
});

// =====================================================================================================
describe('(i) the directory does not count a leaver\'s own settlement statement', () => {
  it('an HR person who is leaving does not see their own statement in the count; everybody else does', async () => {
    const leaver = await addMember(A.org, 'hr');
    ok(await patch(A.hr2, `/hrms/employees/${leaver.id}/profile`, { employeeCode: `EMP-${leaver.id.slice(-6)}`, joinDate: ymd(-900) }));
    const nda = ok(await post(A.hr2, '/hrms/documents/generate', { userId: leaver.id, type: 'nda', title: 'NDA for the leaver' }), 201);
    expect(nda.id).toBeTruthy();
    const ctx = await buildContext(A.hr2.token);
    await inTenant(async () => docs.saveGeneratedPdf(ctx, { userId: leaver.id, type: 'fnf_statement', title: 'Full and final statement', buffer: Buffer.from('%PDF-1.4\n%a\n%%EOF'), referenceNo: await docs.allocateReference(ctx, 'fnf_statement') }));
    const countFor = async (who) => ok(await get(who, '/hrms/employees', { q: leaver.email })).items.find((x) => x.id === leaver.id).documentCount;
    const oneFor = async (who) => ok(await get(who, `/hrms/employees/${leaver.id}`)).documents.count;
    expect(await countFor(A.hr2)).toBe(2);
    expect(await countFor(A.admin)).toBe(2);
    expect(await oneFor(A.hr2)).toBe(2);
    expect(await countFor(leaver)).toBe(1); // their own statement is not theirs to see, or to count
    expect(await oneFor(leaver)).toBe(1);
    expect(await oneFor(A.admin)).toBe(2);
  });
});
