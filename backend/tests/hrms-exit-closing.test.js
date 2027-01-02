import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { ExitClearanceItem } from '../src/modules/hrms/exit-models.js';

useTestApp();

/**
 * The closing round of the exit area (docs/HRMS_PLAN.md, track C): a clearance item carries a version, so that two HR people who edit the
 * notes or the reason of one item do not overwrite each other without knowing. Each test was red before the change.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const STALE = 'Someone changed this item; read it again.';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const upload = (who) => api.post(`${V}/files`).set(who.auth).field('purpose', 'hr.exit').attach('file', PDF_BYTES, { filename: 'proof.pdf', contentType: 'application/pdf' });

let org;
let tenantId;
let hr1;
let hr2;
const item = (c, key) => c.clearance.items.find((i) => i.key === key);
const mark = (c, key, body, who = hr1) => put(who, `/hrms/exits/${c.id}/clearance/${key}`, body);
const caseOf = async (who, id) => ok(await get(who, `/hrms/exits/${id}`));
const mkCase = async () => {
  const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
  return ok(await post(hr1, '/hrms/exits', { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), 201);
};

beforeAll(async () => {
  org = await newOrg('ExitClosing');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  hr1 = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
}, 120000);

// =====================================================================================================
describe('C1: a clearance item refuses a save made over someone else\'s newer change', () => {
  it('every item of a case carries its version, 0 to begin with, and reading a case does not move it', async () => {
    const c = await mkCase();
    const first = await caseOf(hr1, c.id);
    expect(first.clearance.items).toHaveLength(10);
    expect(first.clearance.items.every((i) => i.version === 0)).toBe(true);
    // The handover items clear themselves on a read (the system writes the day): that is not a person's change.
    const again = await caseOf(hr2, c.id);
    expect(item(again, 'work_handover')).toMatchObject({ status: 'cleared', auto: true, version: 0 });
    expect(again.clearance.items.every((i) => i.version === 0)).toBe(true);
  });

  it('two people who read the same version: the first save is taken, the second is a plain 409 and the first one\'s words stay', async () => {
    const c = await mkCase();
    const read1 = item(await caseOf(hr1, c.id), 'access_revoked');
    const read2 = item(await caseOf(hr2, c.id), 'access_revoked');
    expect([read1.version, read2.version]).toEqual([0, 0]);

    const saved = ok(await mark(c, 'access_revoked', { notes: 'Laptop login closed by HR 1', version: read1.version }));
    expect(saved.item).toMatchObject({ notes: 'Laptop login closed by HR 1', version: 1 });

    const refused = await mark(c, 'access_revoked', { notes: 'HR 2 typed this from an older page', version: read2.version }, hr2);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(STALE);
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: 'Laptop login closed by HR 1', version: 1 });

    // After reading it again the second person's save goes through, and moves the version on.
    const fresh = item(await caseOf(hr2, c.id), 'access_revoked');
    expect(fresh.version).toBe(1);
    const next = ok(await mark(c, 'access_revoked', { notes: 'HR 2 has read the first note and adds to it', version: fresh.version }, hr2));
    expect(next.item).toMatchObject({ notes: 'HR 2 has read the first note and adds to it', version: 2 });
  });

  it('the reason of a waiver and a change of status are held to the version too', async () => {
    const c = await mkCase();
    const v0 = item(await caseOf(hr1, c.id), 'financial_clearance');
    ok(await mark(c, 'financial_clearance', { status: 'not_applicable', reason: 'No dues for a trainee', version: v0.version }));
    // HR 2 still holds version 0 and wants to clear the item: the item is no longer what they read.
    const refused = await mark(c, 'financial_clearance', { status: 'cleared', version: v0.version }, hr2);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(STALE);
    expect(item(await caseOf(hr1, c.id), 'financial_clearance')).toMatchObject({ status: 'not_applicable', reason: 'No dues for a trainee' });
  });

  it('a caller that sends no version is not held back (older callers keep working), and the version still moves', async () => {
    const c = await mkCase();
    ok(await mark(c, 'pending_expense_claims', { notes: 'First' }));
    const second = ok(await mark(c, 'pending_expense_claims', { notes: 'Second, from a caller that knows nothing of versions' }, hr2));
    expect(second.item).toMatchObject({ notes: 'Second, from a caller that knows nothing of versions', version: 2 });
  });

  it('a save that changes nothing is answered with the item as it is now, whatever version it carries', async () => {
    const c = await mkCase();
    ok(await mark(c, 'access_revoked', { notes: 'Same words' }));
    const res = await mark(c, 'access_revoked', { notes: 'Same words', version: 0 }, hr2);
    expect(res.status).toBe(200);
    expect(res.body.data.item).toMatchObject({ notes: 'Same words', version: 1 });
    expect(res.body.data.changed).toBeUndefined();
  });

  it('a row made before the version existed has none, and is version 0', async () => {
    const c = await mkCase();
    await ExitClearanceItem.updateOne({ tenantId, resignationId: c.id, key: 'access_revoked' }, { $unset: { rev: 1 } }).setOptions(X);
    const stored = await ExitClearanceItem.findOne({ tenantId, resignationId: c.id, key: 'access_revoked' }).setOptions(X).lean();
    expect(stored.rev).toBeUndefined();
    expect(item(await caseOf(hr1, c.id), 'access_revoked').version).toBe(0);
    const saved = ok(await mark(c, 'access_revoked', { notes: 'Written on an old row', version: 0 }));
    expect(saved.item.version).toBe(1);
  });

  it('a stale save is refused before any file is taken: the evidence it carried can still be attached', async () => {
    const c = await mkCase();
    ok(await mark(c, 'access_revoked', { notes: 'Someone was here first' }));
    const up = ok(await upload(hr2), 201);
    const refused = await mark(c, 'access_revoked', { notes: 'Older page', evidenceFileIds: [up.id], version: 0 }, hr2);
    expect(refused.status).toBe(409);
    const attached = ok(await mark(c, 'access_revoked', { evidenceFileIds: [up.id], version: 1 }, hr2));
    expect(attached.item).toMatchObject({ evidenceCount: 1, version: 2 });
  });

  it('two saves of the same version at the same moment: one is taken and the other is a 409 (the write itself names the version)', async () => {
    const c = await mkCase();
    const [a, b] = await Promise.all([
      mark(c, 'access_revoked', { notes: 'From HR 1', version: 0 }, hr1),
      mark(c, 'access_revoked', { notes: 'From HR 2', version: 0 }, hr2),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const refused = a.status === 409 ? a : b;
    expect(refused.body.error.message).toBe(STALE);
    const won = a.status === 200 ? 'From HR 1' : 'From HR 2';
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: won, version: 1 });
  });

  it('the version is a whole number: anything else is a 422 and nothing is written', async () => {
    const c = await mkCase();
    for (const version of ['abc', -1, 1.5, '0x1', '1e3', '', null, []]) {
      const res = await mark(c, 'access_revoked', { notes: 'Never written', version });
      expect(res.status, JSON.stringify(version)).toBe(422);
    }
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: null, version: 0 });
    // A version written out in digits is read as the number.
    expect(ok(await mark(c, 'access_revoked', { notes: 'Digits', version: '0' })).item.version).toBe(1);
  });

  it('a version that was right is refused once a newer write is in, also for the person who made that write', async () => {
    const c = await mkCase();
    ok(await mark(c, 'access_revoked', { notes: 'One', version: 0 }));
    const again = await mark(c, 'access_revoked', { notes: 'Two', version: 0 });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe(STALE);
  });
});

// =====================================================================================================
describe('C2: the exit interview read names its case, so a panel opened from another page of the list still knows the person', () => {
  it('carries the person, their code and the last working day, and nothing else about them', async () => {
    const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
    const code = `CL-${e.id.slice(-6)}`;
    ok(await patch(hr1, `/hrms/employees/${e.id}/profile`, { employeeCode: code, department: 'Sales', joinDate: ymd(-400) }));
    const c = ok(await post(hr1, '/hrms/exits', { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), 201);
    const read = ok(await get(hr2, `/hrms/exits/${c.id}/interview`));
    expect(read.case).toMatchObject({ id: c.id, caseNo: c.caseNo, status: 'recorded', lastWorkingDay: ymd(28), employee: { id: e.id, name: expect.any(String), employeeCode: code } });
    expect(Object.keys(read.case.employee).sort()).toEqual(['employeeCode', 'id', 'name']);
    // A case with no interview yet (so no row in the interview list) is named all the same.
    expect(read.interview).toBeNull();
  });
});
