import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { unregisterExitProvider } from '../src/modules/hrms/exit-registry.js';

useTestApp();

/**
 * Closing round, item A10: `POST /hrms/documents/:id/regenerate` against the open-exit rule (modules/hrms/documents-exit-gate.js).
 *
 * The rule, in one table: the relieving letter and the experience certificate of a person whose exit is OPEN are made, made again,
 * approved and released only when the exit area would make them (the resignation approved, the clearance complete, the settlement paid).
 * `generate` and the filing of a scan refuse while the exit is open (409 EXIT_IN_PROGRESS: go to the exit area); a letter that already
 * exists (`regenerate`, `approve`, `release`) waits for the same conditions (409 EXIT_NOT_READY, listing what is missing). Regenerate
 * is therefore gated like its neighbours, and what it produces is only ever a DRAFT with the DRAFT watermark: it never approves
 * or releases, and it tells the employee nothing. A person with no exit, or whose exit is completed or withdrawn, is not held.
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

let A;
let tenantId;
async function newEmp({ role = 'sales_executive' } = {}) {
  const e = await addMember(A.org, role, { title: 'Sales Executive' });
  ok(await patch(A.hr, `/hrms/employees/${e.id}/profile`, { employeeCode: `EMP-${e.id.slice(-6)}`, department: 'Sales', joinDate: ymd(-400) }));
  return e;
}
const mkCase = async (emp, who = A.hr) => ok(await post(who, '/hrms/exits', { userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), 201);
const generate = (emp, type, by = A.hr) => post(by, '/hrms/documents/generate', { userId: emp.id, type, extra: { last_working_day: '31 Mar 2027' }, title: `${type} ${emp.id.slice(-4)}` });
const regenerate = (id, by = A.hr2) => post(by, `/hrms/documents/${id}/regenerate`, { extra: { last_working_day: '30 Apr 2027' }, note: 'Date moved' });
const mark = (c, key, body) => put(A.hr, `/hrms/exits/${c.id}/clearance/${key}`, body);
async function readyForLetters(c) {
  ok(await post(A.hr2, `/hrms/exits/${c.id}/review`));
  ok(await post(A.admin, `/hrms/exits/${c.id}/approve`));
  for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c, key, { status: 'cleared' }));
  ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
}
const stored = (id) => EmployeeDocument.findById(id).setOptions(X).lean();

beforeAll(async () => {
  const o = await newOrg('RegenGate');
  await setOrgPlan(o, 'enterprise');
  A = { org: o, admin: { ...o, id: o.user.id } };
  tenantId = new mongoose.Types.ObjectId(o.user.tenantId);
  A.hr = await addMember(o, 'hr');
  A.hr2 = await addMember(o, 'hr');
  A.hr3 = await addMember(o, 'hr');
  ok(await put(A.hr, '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }));
  await post(A.hr, '/hrms/templates/defaults', {});
  const templates = ok(await get(A.hr, '/hrms/templates')).items;
  for (const t of templates.filter((x) => ['relieving_letter', 'experience_certificate', 'nda'].includes(x.type) && x.status === 'draft')) ok(await post(A.hr2, `/hrms/templates/${t.id}/approve`));
  for (const who of [A.hr, A.hr2, A.hr3, A.admin]) ok(await patch(A.hr2, `/hrms/employees/${who.id}/profile`, { employeeCode: `EMP-${who.id.slice(-6)}`, joinDate: ymd(-900) }));
  unregisterExitProvider('settlement');
}, 180000);
afterEach(() => { unregisterExitProvider('settlement'); });

describe('regenerate is held by the open exit like approve and release, for both exit letters', () => {
  it.each(['relieving_letter', 'experience_certificate'])('%s: a draft made before the exit was recorded', async (type) => {
    const e = await newEmp();
    const draft = ok(await generate(e, type), 201);
    expect(draft.status).toBe('draft');
    // No exit case yet: made again at once (somebody who left before MangoFlo, or a letter made ahead).
    expect(ok(await regenerate(draft.id)).currentVersion).toBe(2);

    const c = await mkCase(e);
    // Open, not ready: every road to the letter is shut, each with its own words.
    const again = await regenerate(draft.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('EXIT_NOT_READY');
    expect(again.body.error.details.missing.map((m) => m.key)).toContain('approval');
    expect(again.body.error.message).toContain(c.caseNo);
    expect((await stored(draft.id)).currentVersion).toBe(2);
    const create = await generate(e, type);
    expect(create.status).toBe(409);
    expect(create.body.error.code).toBe('EXIT_IN_PROGRESS');
    for (const path of ['approve', 'release']) {
      const r = await post(A.hr3, `/hrms/documents/${draft.id}/${path}`, {});
      expect(r.status, path).toBe(409);
      expect(r.body.error.code, path).toBe('EXIT_NOT_READY');
    }
    // Open and ready: what the exit area would make, so regenerate goes on; it makes a DRAFT and nothing more.
    await readyForLetters(c);
    const before = await Notification.countDocuments({ tenantId, userId: e.id, type: 'hrms.document.ready' }).setOptions(X);
    const made = ok(await regenerate(draft.id));
    expect(made.currentVersion).toBe(3);
    expect(made.status).toBe('draft');
    const row = await stored(draft.id);
    const last = row.versions.find((v) => v.n === 3);
    expect(row.status).toBe('draft');
    expect(last.final).toBeFalsy();
    expect(last.approvedAt || null).toBeNull();
    expect(row.approvedAt || null).toBeNull();
    expect(row.releasedAt || null).toBeNull();
    expect(await Notification.countDocuments({ tenantId, userId: e.id, type: 'hrms.document.ready' }).setOptions(X)).toBe(before);
    // Not approved, not released: the same person cannot approve it, and another approves and releases it through the gate.
    expect((await post(A.hr2, `/hrms/documents/${draft.id}/approve`)).status).toBe(403);
    expect(ok(await post(A.hr3, `/hrms/documents/${draft.id}/approve`)).status).toBe('approved');
    expect(ok(await post(A.hr, `/hrms/documents/${draft.id}/release`, {})).document.status).toBe('released');
  });

  it('a withdrawn exit and a completed one do not hold it: a letter issued again, a copy, and still only a draft', async () => {
    const withdrawn = await newEmp();
    const d1 = ok(await generate(withdrawn, 'relieving_letter'), 201);
    const w = await mkCase(withdrawn);
    expect((await regenerate(d1.id)).status).toBe(409);
    ok(await post(A.hr, `/hrms/exits/${w.id}/withdraw`, { reason: 'They decided to stay' }));
    const a = ok(await regenerate(d1.id));
    expect(a).toMatchObject({ currentVersion: 2, status: 'draft' });

    const done = await newEmp();
    const d2 = ok(await generate(done, 'experience_certificate'), 201);
    const c = await mkCase(done);
    expect((await regenerate(d2.id)).status).toBe(409);
    await Resignation.updateOne({ _id: c.id }, { $set: { status: 'completed', open: false } }).setOptions(X);
    const b = ok(await regenerate(d2.id));
    expect(b).toMatchObject({ currentVersion: 2, status: 'draft' });
    expect((await stored(d2.id)).releasedAt || null).toBeNull();
  });

  it('a released letter made again while the exit is open and not ready stays as it was, and releasing waits for the exit too', async () => {
    const e = await newEmp();
    const d = ok(await generate(e, 'relieving_letter'), 201);
    ok(await post(A.hr2, `/hrms/documents/${d.id}/approve`));
    ok(await post(A.hr3, `/hrms/documents/${d.id}/release`, {}));
    await mkCase(e);
    const r = await regenerate(d.id);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('EXIT_NOT_READY');
    const row = await stored(d.id);
    expect(row.status).toBe('released');
    expect(row.currentVersion).toBe(1);
  });

  it('the person whose own exit it is (an HR person leaving) is not told the case, and cannot regenerate their own letter', async () => {
    const e = await newEmp({ role: 'hr' });
    const d = ok(await generate(e, 'relieving_letter', A.hr2), 201);
    await mkCase(e, A.hr2);
    const r = await post(e, `/hrms/documents/${d.id}/regenerate`, { extra: { last_working_day: '31 Mar 2027' } });
    expect([403, 404, 409]).toContain(r.status);
    expect(JSON.stringify(r.body)).not.toMatch(/RES-|EXT-|caseNo/);
    expect((await stored(d.id)).currentVersion).toBe(1);
  });

  it('other papers are not held by an open exit, and the statement of a settlement is not made from a template at all', async () => {
    const e = await newEmp();
    const nda = ok(await post(A.hr, '/hrms/documents/generate', { userId: e.id, type: 'nda', title: 'NDA for a leaver' }), 201);
    await mkCase(e);
    expect(ok(await post(A.hr2, `/hrms/documents/${nda.id}/regenerate`, {})).currentVersion).toBe(2);
    const fnf = await EmployeeDocument.collection.insertOne({
      _id: new mongoose.Types.ObjectId(), tenantId, userId: new mongoose.Types.ObjectId(e.id), type: 'fnf_statement', title: 'Statement', referenceNo: 'FNF/TEST/1', status: 'draft', source: 'generated',
      versions: [{ n: 1, createdAt: new Date(), createdBy: new mongoose.Types.ObjectId(A.hr.id) }], currentVersion: 1, createdAt: new Date(), updatedAt: new Date(),
    });
    const r = await post(A.hr2, `/hrms/documents/${fnf.insertedId}/regenerate`, {});
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Only a letter made from a template/);
  });
});
