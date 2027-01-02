import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { unregisterExitProvider } from '../src/modules/hrms/exit-registry.js';

useTestApp();

/**
 * Review of the hardening of the HRMS rules left open (tests/hrms-hardening-rules.test.js). Every block is a way round a rule that
 * the first round did not close, proved with real requests.
 *  (b+) the exit letters of a person whose exit is open: EVERY road to a letter, not only `generate`
 *       - filing a scan of one (POST /hrms/documents) made an approved relieving letter that could be released at once;
 *       - a draft made BEFORE the exit was recorded could be made again, approved and released in Employee documents, round the
 *         Super Admin's approval, the clearance and the settlement that the exit area checks.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const upload = (who) => api.post(`${V}/files`).set(who.auth).field('purpose', 'hr.doc').attach('file', Buffer.from('%PDF-1.4 scan'), { filename: 'paper.pdf', contentType: 'application/pdf' });

let A;
let tenantId;
let sn = 0;
const serial = () => `HR-${crypto.randomBytes(3).toString('hex')}-${(sn += 1)}`;
void serial;

async function newEmp({ role = 'sales_executive', extra = {} } = {}) {
  const e = await addMember(A.org, role, { title: 'Sales Executive', ...extra });
  ok(await patch(A.hr, `/hrms/employees/${e.id}/profile`, { employeeCode: `EMP-${e.id.slice(-6)}`, department: 'Sales', joinDate: ymd(-400) }));
  return e;
}
const mkCase = async (emp, body = {}, who = A.hr) => ok(await post(who, '/hrms/exits', {
  userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', ...body,
}), 201);
const generate = (emp, type, by = A.hr) => post(by, '/hrms/documents/generate', { userId: emp.id, type, extra: { last_working_day: '31 Mar 2027' }, title: `${type} ${emp.id.slice(-4)}` });
const mark = (c, key, body, who = A.hr) => put(who, `/hrms/exits/${c.id}/clearance/${key}`, body);
/** Everything the exit area asks before a letter: reviewed, approved by the Super Admin, the clearance complete (nobody holds anything here). */
async function readyForLetters(c) {
  ok(await post(A.hr2, `/hrms/exits/${c.id}/review`));
  ok(await post(A.admin, `/hrms/exits/${c.id}/approve`));
  for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c, key, { status: 'cleared' }));
  ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
}

beforeAll(async () => {
  const o = await newOrg('HardeningReview');
  await setOrgPlan(o, 'enterprise');
  A = { org: o, admin: { ...o, id: o.user.id } };
  tenantId = new mongoose.Types.ObjectId(o.user.tenantId);
  A.hr = await addMember(o, 'hr');
  A.hr2 = await addMember(o, 'hr');
  A.hr3 = await addMember(o, 'hr');
  ok(await put(A.hr, '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }));
  await post(A.hr, '/hrms/templates/defaults', {});
  const templates = ok(await get(A.hr, '/hrms/templates')).items;
  for (const t of templates.filter((x) => ['relieving_letter', 'experience_certificate'].includes(x.type) && x.status === 'draft')) ok(await post(A.hr2, `/hrms/templates/${t.id}/approve`));
  for (const who of [A.hr, A.hr2, A.hr3, A.admin]) ok(await patch(A.hr2, `/hrms/employees/${who.id}/profile`, { employeeCode: `EMP-${who.id.slice(-6)}`, joinDate: ymd(-900) }));
  unregisterExitProvider('settlement');
}, 180000);

afterEach(() => { unregisterExitProvider('settlement'); });

// =====================================================================================================
describe('(b+) no road to an exit letter of a person whose exit is open goes round the exit area', () => {
  const scan = (emp, type, fileId, by = A.hr) => post(by, '/hrms/documents', { userId: emp.id, type, title: `Scan of the ${type}`, fileId });
  const count = (emp, type) => EmployeeDocument.countDocuments({ tenantId, userId: emp.id, type }).setOptions(X);

  it('a scan of a relieving letter or an experience certificate is refused while the exit is open; the file stays free', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    for (const type of ['relieving_letter', 'experience_certificate']) {
      const f = ok(await upload(A.hr), 201);
      const r = await scan(e, type, f.id);
      expect(r.status, type).toBe(409);
      expect(r.body.error.code).toBe('EXIT_IN_PROGRESS');
      expect(r.body.error.message).toContain(c.caseNo);
      expect(await count(e, type)).toBe(0);
      expect((await FileObject.findById(f.id).setOptions(X).lean()).ref?.id ?? null).toBeNull(); // not claimed by a record
    }
    // the same person's other papers are not affected, and a person with no case can still have a scan filed
    const f = ok(await upload(A.hr), 201);
    expect((await post(A.hr, '/hrms/documents', { userId: e.id, type: 'personal_verification', title: 'ID proof', fileId: f.id })).status).toBe(201);
    const other = await newEmp();
    const g = ok(await upload(A.hr), 201);
    expect((await scan(other, 'relieving_letter', g.id)).status).toBe(201);
  });

  it('is open again once the exit is completed or withdrawn', async () => {
    const withdrawn = await newEmp();
    const w = await mkCase(withdrawn);
    ok(await post(A.hr, `/hrms/exits/${w.id}/withdraw`, { reason: 'They decided to stay' }));
    const done = await newEmp();
    const c = await mkCase(done);
    await Resignation.updateOne({ _id: c.id }, { $set: { status: 'completed', open: false } }).setOptions(X);
    for (const emp of [withdrawn, done]) {
      const f = ok(await upload(A.hr), 201);
      expect((await scan(emp, 'relieving_letter', f.id)).status).toBe(201);
    }
  });

  it('a draft made before the exit was recorded cannot be made again, approved or released until the exit area would allow the letter', async () => {
    const e = await newEmp();
    const draft = ok(await generate(e, 'relieving_letter'), 201); // no exit yet: allowed
    const c = await mkCase(e);
    const state = async () => (await EmployeeDocument.findById(draft.id).setOptions(X).lean());

    // recorded, not yet approved by the Super Admin: nothing moves the letter
    const again = await post(A.hr2, `/hrms/documents/${draft.id}/regenerate`, { extra: { last_working_day: '1 Jan 2030' } });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('EXIT_NOT_READY');
    expect(again.body.error.details.missing.map((m) => m.key)).toContain('approval');
    expect((await state()).currentVersion).toBe(1);
    const approve = await post(A.hr2, `/hrms/documents/${draft.id}/approve`);
    expect(approve.status).toBe(409);
    expect(approve.body.error.code).toBe('EXIT_NOT_READY');
    expect((await state()).status).toBe('draft');

    // an approved resignation is not enough: the clearance is still open
    ok(await post(A.hr2, `/hrms/exits/${c.id}/review`));
    ok(await post(A.admin, `/hrms/exits/${c.id}/approve`));
    const half = await post(A.hr2, `/hrms/documents/${draft.id}/approve`);
    expect(half.status).toBe(409);
    expect(half.body.error.details.missing.map((m) => m.key)).toContain('financial_clearance');

    // everything the exit area asks: the letter goes on, and can be released
    for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c, key, { status: 'cleared' }));
    ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
    expect(ok(await post(A.hr2, `/hrms/documents/${draft.id}/approve`)).status).toBe('approved');
    expect(ok(await post(A.hr3, `/hrms/documents/${draft.id}/release`, {})).document.status).toBe('released');
  });

  it('an approved letter (filed before the exit) is not released while the exit area would refuse it; a person with no exit is unaffected', async () => {
    const e = await newEmp();
    const f = ok(await upload(A.hr), 201);
    const filed = ok(await scan(e, 'experience_certificate', f.id), 201); // no exit yet: filed approved
    expect(filed.status).toBe('approved');
    const c = await mkCase(e);
    const refused = await post(A.hr2, `/hrms/documents/${filed.id}/release`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('EXIT_NOT_READY');
    expect((await EmployeeDocument.findById(filed.id).setOptions(X).lean()).status).toBe('approved');
    await readyForLetters(c);
    expect(ok(await post(A.hr2, `/hrms/documents/${filed.id}/release`, {})).document.status).toBe('released');
    // nobody with an exit: the same calls are as they were
    const free = await newEmp();
    const d = ok(await generate(free, 'relieving_letter'), 201);
    expect(ok(await post(A.hr2, `/hrms/documents/${d.id}/approve`)).status).toBe('approved');
    expect(ok(await post(A.hr3, `/hrms/documents/${d.id}/release`, {})).document.status).toBe('released');
  });

  it('the person whose own exit it is is not told the case; the exit area\'s own letter is not stopped', async () => {
    const e = await newEmp({ role: 'hr' });
    const d = ok(await generate(e, 'relieving_letter', A.hr2), 201);
    await mkCase(e, {}, A.hr2);
    for (const path of ['approve', 'release', 'regenerate']) {
      const r = await post(e, `/hrms/documents/${d.id}/${path}`, path === 'regenerate' ? { extra: { last_working_day: '31 Mar 2027' } } : {});
      expect([403, 404, 409], path).toContain(r.status);
      expect(JSON.stringify(r.body), path).not.toMatch(/RES-|EXT-|caseNo/);
    }
    // through the exit area: reviewed, approved, cleared, interviewed; then the letter button works and the H3 approve and release follow
    const other = await newEmp();
    const c = await mkCase(other);
    await readyForLetters(c);
    const made = ok(await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' }), 201);
    expect(ok(await post(A.hr2, `/hrms/documents/${made.document.id}/approve`)).status).toBe('approved');
    expect(ok(await post(A.hr3, `/hrms/documents/${made.document.id}/release`, {})).document.status).toBe('released');
  });
});

// =====================================================================================================
describe('(c+) every road to a lost asset keeps the clearance item pending, and the exit cannot be closed over it', () => {
  const caseOf = async (who, id) => ok(await get(who, `/hrms/exits/${id}`));
  const item = (c, key) => c.clearance.items.find((i) => i.key === key);
  const mkAsset = async (extra = {}) => ok(await post(A.hr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: serial(), ...extra }), 201);
  const holds = async (asset, emp) => ok(await post(A.hr, `/hrms/assets/${asset.id}/assign`, { userId: emp.id }), 201);
  async function approved(emp) {
    const c = await mkCase(emp);
    ok(await post(A.hr2, `/hrms/exits/${c.id}/review`));
    return ok(await post(A.admin, `/hrms/exits/${c.id}/approve`));
  }

  it('a laptop the audit found missing (applyMissing) is lost: pending until waived; the exit is not ready while it is', async () => {
    const e = await newEmp();
    const l = await mkAsset();
    await holds(l, e);
    const c = await approved(e);
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned')).toMatchObject({ status: 'pending', waivable: false });
    const run = ok(await post(A.hr, '/hrms/assets/audits', { scope: 'all', title: 'Count of the year' }), 201);
    ok(await put(A.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: l.id, result: 'missing' }] }));
    ok(await post(A.hr, `/hrms/assets/audits/${run.id}/close`, { applyMissing: true }));
    const lost = item(await caseOf(A.hr, c.id), 'laptop_returned');
    expect(lost).toMatchObject({ status: 'pending', waivable: true });
    expect(lost.lost).toHaveLength(1);
    // the exit cannot be completed with the item pending, and the list of what is missing names it
    const done = await post(A.hr, `/hrms/exits/${c.id}/complete`, {});
    expect(done.status).toBe(409);
    expect(done.body.error.details.missing.map((m) => m.key)).toContain('laptop_returned');
    // waived with a reason, the item no longer blocks it
    ok(await put(A.hr, `/hrms/exits/${c.id}/clearance/laptop_returned`, { status: 'waived', reason: 'Lost; the director has decided' }));
    const after = await post(A.hr, `/hrms/exits/${c.id}/complete`, {});
    expect(after.body.error.details.missing.map((m) => m.key)).not.toContain('laptop_returned');
  });

  it('a laptop marked missing while its return waits for approval is lost too; found again, the waiver stops mattering', async () => {
    const e = await newEmp();
    const l = await mkAsset();
    const loan = await holds(l, e);
    const c = await approved(e);
    ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/return`, { conditionIn: 'good', outcome: 'available', serialSeen: l.serial, note: 'As inspected' }), 201);
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned').status).toBe('pending'); // still held until approved
    ok(await post(A.hr, `/hrms/assets/${l.id}/status`, { to: 'missing', note: 'It is not where it was put' }));
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned')).toMatchObject({ status: 'pending', waivable: true });
    ok(await put(A.hr, `/hrms/exits/${c.id}/clearance/laptop_returned`, { status: 'waived', reason: 'Lost; the director has decided' }));
    ok(await post(A.hr, `/hrms/assets/${l.id}/status`, { to: 'available', note: 'Found in the store room' }));
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned')).toMatchObject({ status: 'cleared', waivable: false, lost: [] });
  });

  it('a laptop lost by one person, found, lent to a second person and lost by them is not the first person\'s loss any more', async () => {
    const first = await newEmp();
    const second = await newEmp();
    const l = await mkAsset();
    await holds(l, first);
    const c = await approved(first);
    ok(await post(A.hr, `/hrms/assets/${l.id}/status`, { to: 'missing', note: 'Lost on the road' }));
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned')).toMatchObject({ status: 'pending', waivable: true });
    ok(await post(A.hr, `/hrms/assets/${l.id}/status`, { to: 'available', note: 'Found in a bag' }));
    await holds(l, second);
    ok(await post(A.hr, `/hrms/assets/${l.id}/status`, { to: 'missing', note: 'Lost by the second person' }));
    // the asset is missing again, but the last loan is the second person's: the first person's laptop was found
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned')).toMatchObject({ status: 'cleared', waivable: false, lost: [] });
    const other = await approved(second);
    expect(item(await caseOf(A.hr, other.id), 'laptop_returned')).toMatchObject({ status: 'pending', waivable: true });
  });

  it('a laptop the person returned and that went missing from the store afterwards is not theirs to answer for', async () => {
    const e = await newEmp();
    const l = await mkAsset();
    const loan = await holds(l, e);
    const c = await approved(e);
    ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/return`, { conditionIn: 'good', outcome: 'available', serialSeen: l.serial, note: 'As inspected' }), 201);
    ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    ok(await post(A.hr, `/hrms/assets/${l.id}/status`, { to: 'missing', note: 'Gone from the store room' }));
    expect(item(await caseOf(A.hr, c.id), 'laptop_returned')).toMatchObject({ status: 'cleared', lost: [] });
  });
});

// =====================================================================================================
describe('(j+) the last Super Admin, with more than two people and other roads', () => {
  const PW = 'Passw0rd!';
  const admins = async (tid) => {
    const { User, Role } = await import('../src/models/index.js');
    const role = await Role.findOne({ tenantId: tid, key: 'tenant_admin' }).setOptions(X).lean();
    return User.find({ tenantId: tid, roleId: role._id, status: 'active' }).setOptions(X).lean();
  };

  it('three Super Admins disabling one another in a circle at once: two requests work, one admin is left', async () => {
    const org = await newOrg('Circle');
    await setOrgPlan(org, 'enterprise');
    const a = { id: org.user.id, auth: org.auth };
    const b = await addMember(org, 'tenant_admin');
    const c = await addMember(org, 'tenant_admin');
    for (let round = 0; round < 3; round += 1) {
      const res = await Promise.all([
        api.patch(`${V}/users/${b.id}`).set(a.auth).send({ status: 'disabled' }),
        api.patch(`${V}/users/${c.id}`).set(b.auth).send({ status: 'disabled' }),
        api.patch(`${V}/users/${a.id}`).set(c.auth).send({ status: 'disabled' }),
      ]);
      expect(res.map((r) => r.status).sort(), `round ${round}`).toEqual([200, 200, 400]);
      const left = await admins(new mongoose.Types.ObjectId(org.user.tenantId));
      expect(left, `round ${round}`).toHaveLength(1);
      // the one left switches the others on again
      const [keep] = left;
      const who = [a, b, c].find((x) => x.id === String(keep._id));
      for (const other of [a, b, c].filter((x) => x !== who)) ok(await api.patch(`${V}/users/${other.id}`).set(who.auth).send({ status: 'active' }));
      expect(await admins(new mongoose.Types.ObjectId(org.user.tenantId))).toHaveLength(3);
    }
  }, 90000);

  it('a Super Admin deleting their own account while the other one is removed: the company always keeps one', async () => {
    for (let round = 0; round < 3; round += 1) {
      const org = await newOrg(`Mixed${round}`);
      const a = { id: org.user.id, auth: org.auth };
      const b = await addMember(org, 'tenant_admin');
      const [r1, r2] = await Promise.all([
        api.post(`${V}/account/delete`).set(a.auth).send({ password: PW }),
        api.delete(`${V}/users/${a.id}`).set(b.auth),
      ]);
      expect(r1.status === 200 || r2.status === 204, `${r1.status} ${r2.status}`).toBe(true); // at least one of them took a out
      expect(await admins(new mongoose.Types.ObjectId(org.user.tenantId))).toHaveLength(1);
      // and the one left cannot be taken out by anyone
      const last = await api.patch(`${V}/users/${b.id}`).set(b.auth).send({ status: 'disabled' });
      expect(last.status).toBe(400);
    }
  }, 90000);
});

// =====================================================================================================
describe('(j++) an organization deleted for good leaves no lock row of the last-admin guard behind', () => {
  it('purgeTenant removes the row `admins:<company>` that the guard keeps (it has no tenantId path, so the sweep by tenantId missed it)', async () => {
    const { AdminGuard } = await import('../src/services/admin-guard.js');
    const { purgeTenant } = await import('../src/modules/data/service.js');
    const { Tenant } = await import('../src/models/index.js');
    const org = await newOrg('Purged');
    const b = await addMember(org, 'tenant_admin');
    ok(await api.patch(`${V}/users/${b.id}`).set(org.auth).send({ status: 'disabled' })); // takes the guard: a row is made
    expect(await AdminGuard.findById(`admins:${org.user.tenantId}`).lean()).not.toBeNull();
    await purgeTenant(org.user.tenantId);
    expect(await Tenant.findById(org.user.tenantId).setOptions(X).lean()).toBeNull();
    expect(await AdminGuard.findById(`admins:${org.user.tenantId}`).lean()).toBeNull();
    // another company's row is not touched
    const other = await newOrg('Kept');
    const c = await addMember(other, 'tenant_admin');
    ok(await api.patch(`${V}/users/${c.id}`).set(other.auth).send({ status: 'disabled' }));
    await purgeTenant(org.user.tenantId);
    expect(await AdminGuard.findById(`admins:${other.user.tenantId}`).lean()).not.toBeNull();
  }, 60000);
});
