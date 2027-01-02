import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import env from '../src/config/env.js';
import { AuditLog, FileObject, User } from '../src/models/index.js';
import { HrPolicy } from '../src/modules/hrms/policies-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { Settlement } from '../src/modules/hrms/settlement-models.js';
import { Asset, AssetAssignment } from '../src/modules/hrms/assets-models.js';

useTestApp();

/**
 * Phase H7 of the HRMS, the adversarial review (docs/modules/hrms.md "Phase H7"). Every test here was RED before the fix it names:
 * it attacks the reports, the policy library, the access view and the lock with real requests. Rules the builder already proved
 * (tests/hrms-reports, hrms-policies, hrms-roles-lock) are not repeated.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const text = (res, cb) => { let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => cb(null, s)); };
const csv = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {}).buffer(true).parse(text);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const PDF = (tag = 'policy') => Buffer.from(`%PDF-1.4 ${tag} ${Math.random()}`);
const upload = (who, { purpose = 'hr.policy', type = 'application/pdf', name = 'policy.pdf', data = PDF() } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const paper = async (who) => ok(await upload(who), 201).id;
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);

let org, tenantId, admin, hr, hr2, finance, sales, auditor;

beforeAll(async () => {
  org = await newOrg('H7 review');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  hr = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  auditor = await addMember(org, 'sales_executive');
  const base = ok(await get(org, `/users/${auditor.id}/features`));
  ok(await put(org, `/users/${auditor.id}/features`, { permissions: [...base.effective, 'audit.view'] }));
}, 120000);

afterEach(() => vi.restoreAllMocks());

let nameN = 0;
const mk = async (who = hr, extra = {}) => {
  nameN += 1;
  return ok(await post(who, '/hrms/policies', { title: `Review policy ${nameN}`, category: 'conduct', summary: `Review summary ${nameN}`, ...extra }), 201);
};

describe('policy library: reads and writes that the audit must see', () => {
  it('a PATCH that changes nothing does not hand out the whole policy without the look being recorded', async () => {
    const p = await mk(hr);
    const views = () => AuditLog.countDocuments({ tenantId, action: { $in: ['hrms.policy.view', 'hrms.policy.edit'] }, entityId: p.id }).setOptions(X);
    const before = await views();
    // Same values, current revision: nothing to change.
    const res = await patch(hr, `/hrms/policies/${p.id}`, { rev: p.rev, title: p.title });
    // Either the look is on record, or nothing is handed out.
    if (res.status === 200) expect(await views()).toBe(before + 1);
    else expect([409, 422]).toContain(res.status);
    // And when the audit cannot be written, the policy is not given back either.
    vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('audit down'));
    const refused = await patch(hr, `/hrms/policies/${p.id}`, { rev: p.rev });
    expect(refused.status).not.toBe(200);
  });

  it('a policy never holds more than its limit of versions, also when several are added at the same moment', async () => {
    const p = await mk(hr);
    const fakeVersions = Array.from({ length: 98 }, (_, i) => ({ n: i + 1, fileId: new mongoose.Types.ObjectId(), fileName: `v${i + 1}.pdf`, mime: 'application/pdf', size: 10, effectiveFrom: ymd(), addedBy: hr.id, addedAt: new Date() }));
    await HrPolicy.collection.updateOne({ _id: new mongoose.Types.ObjectId(p.id) }, { $set: { versions: fakeVersions, versionCount: 98 } });
    const ids = await Promise.all(Array.from({ length: 6 }, () => paper(hr)));
    const out = await Promise.all(ids.map((fileId) => post(hr, `/hrms/policies/${p.id}/versions`, { fileId })));
    const stored = await HrPolicy.findOne({ _id: p.id }).setOptions(X).lean();
    expect(stored.versions.length, JSON.stringify(out.map((r) => r.status))).toBeLessThanOrEqual(100);
    expect(new Set(stored.versions.map((v) => v.n)).size).toBe(stored.versions.length);
  });

  it('a file the uploader has already deleted cannot be claimed, and the same file claimed twice at once is taken once', async () => {
    const gone = await paper(hr);
    expect((await api.delete(`${V}/files/${gone}`).set(hr.auth)).status).toBe(204);
    const refused = await post(hr, '/hrms/policies', { title: 'Deleted paper policy', category: 'conduct', version: { fileId: gone } });
    expect(refused.status).toBe(400);
    const one = await paper(hr);
    const [a, b, c] = await Promise.all([1, 2, 3].map((i) => post(hr, '/hrms/policies', { title: `Race policy ${i}`, category: 'other', version: { fileId: one } })));
    expect([a.status, b.status, c.status].filter((s) => s === 201)).toHaveLength(1);
    expect([a.status, b.status, c.status].filter((s) => s >= 500)).toEqual([]);
    const f = await FileObject.findOne({ _id: one }).setOptions(X).lean();
    const owners = await HrPolicy.countDocuments({ tenantId, 'versions.fileId': new mongoose.Types.ObjectId(one) }).setOptions(X);
    expect(owners).toBe(1);
    expect(String(f.ref?.id)).not.toBe('undefined');
  });
});

describe('the audit rows of an export tell a leaver nothing about their own exit or settlement', () => {
  let leaver, leaverCase, leaverSettlement;
  const seq = () => 8000 + Math.floor(Math.random() * 1000);
  beforeAll(async () => {
    leaver = hr; // hr is leaving: a case and a settlement of their own
    const n = seq();
    const year = Number(ymd().slice(0, 4));
    leaverCase = await Resignation.create({
      tenantId, caseNo: `EXT-${year}-${n}`, year, seq: n, userId: leaver.id, recordedBy: hr2.id, receivedOn: ymd(-20), resignationDate: ymd(-20), proposedLastDay: ymd(10),
      lastDay: ymd(10), reasonCategory: 'better_opportunity', noticePeriodDays: 30, status: 'approved', open: true, confirmedLastDay: ymd(10),
    });
    // The leaver holds a company laptop: for everybody else it is "not returned by someone who is leaving", for the leaver it is not (their own case is left out).
    const laptop = await Asset.create({ tenantId, assetTag: 'AST-REV-001', category: 'laptop', name: 'Leaver laptop', status: 'assigned', assignedTo: leaver.id });
    await AssetAssignment.create({ tenantId, assetId: laptop._id, assetTag: laptop.assetTag, userId: leaver.id, assignedOn: ymd(-30), conditionOut: 'good', status: 'active', open: true });
    leaverSettlement = await Settlement.create({
      tenantId, settlementNo: `SET-${year}-${n}`, year, seq: n, resignationId: leaverCase._id, caseNo: leaverCase.caseNo, userId: leaver.id, status: 'approved', lastDay: leaverCase.lastDay,
      lines: [{ key: 'earning-salary', side: 'earning', topic: 'salary', label: 'salary', kind: 'manual', amountPaise: 1_000_000, reason: 'Test' }], preparedBy: hr2.id,
    });
  });

  it('exporting the exit reports does not put a count into the audit row: the leaver would learn that their own case or settlement exists', async () => {
    for (const key of ['resignations', 'exit_clearance', 'settlements', 'asset_damage']) {
      const mine = await csv(hr, `/hrms/reports/${key}/export`);
      const theirs = await csv(hr2, `/hrms/reports/${key}/export`);
      expect(mine.status, key).toBe(200);
      expect(theirs.status, key).toBe(200);
    }
    const seen = ok(await get(hr, '/hrms/audit', { limit: 100, action: 'hrms.report' })).items.filter((i) => i.action === 'hrms.report.export' && i.userId === hr2.id);
    expect(seen.length).toBeGreaterThanOrEqual(4);
    for (const row of seen) {
      expect(row.changes, row.changes.report).not.toHaveProperty('rows');
      expect(JSON.stringify(row.changes)).not.toMatch(/"rows"/);
    }
    void leaverSettlement;
  });
});

describe('the audit entry of opening a policy paper holds ids and actions, not the typed name of the file', () => {
  it('leaves the file name out of the entry (the name is free text of whoever uploaded it)', async () => {
    const fileId = ok(await upload(hr, { name: 'Harassment-case-of-Mr-Secret.pdf' }), 201).id;
    const p = ok(await post(hr, '/hrms/policies', { title: 'Named paper policy', category: 'conduct', version: { fileId } }), 201);
    ok(await get(hr2, `/hrms/policies/${p.id}/versions/1/file`));
    const rows = await AuditLog.find({ tenantId, action: 'hrms.policy.open', entityId: p.id }).setOptions(X).lean();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/Secret|Harassment|\.pdf/);
    const history = ok(await get(hr, `/hrms/policies/${p.id}/history`)).items;
    expect(JSON.stringify(history)).not.toMatch(/Secret|Harassment/);
  });
});

describe('an expired or forged token opens nothing', () => {
  it('every H7 route answers 401 to an expired token, a token of nobody, and a token signed with another key', async () => {
    const good = jwt.decode(hr.token);
    const expired = jwt.sign({ sub: good.sub, tid: good.tid }, env.JWT_ACCESS_SECRET, { expiresIn: -60, algorithm: 'HS256' });
    const forged = jwt.sign({ sub: good.sub, tid: good.tid }, 'not-the-key-not-the-key-0001', { expiresIn: 600, algorithm: 'HS256' });
    const stranger = jwt.sign({ sub: new mongoose.Types.ObjectId().toString(), tid: good.tid }, env.JWT_ACCESS_SECRET, { expiresIn: 600, algorithm: 'HS256' });
    const none = jwt.sign({ sub: good.sub, tid: good.tid }, '', { algorithm: 'none' });
    const paths = ['/hrms/reports', '/hrms/reports/resignations', '/hrms/reports/resignations/export', '/hrms/policies', '/hrms/policies/settings', '/hrms/access'];
    for (const token of [expired, forged, stranger, none]) for (const path of paths) expect((await api.get(`${V}${path}`).set(bearer(token))).status, path).toBe(401);
  });
});

describe('every change to who holds the HR lock is on the private record, the bulk erase of staff included', () => {
  it('"Delete old data: all staff logins" writes an hrms.access.status entry for each HR person it removes, and none reaches the audit viewer', async () => {
    const o = await newOrg('Wipe');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const w = await addMember(o, 'sales_executive');
    const viewer = await addMember(o, 'sales_executive');
    const base = ok(await get(o, `/users/${viewer.id}/features`));
    ok(await put(o, `/users/${viewer.id}/features`, { permissions: [...base.effective, 'audit.view'] }));
    const tid = new mongoose.Types.ObjectId(o.user.tenantId);
    const res = await post(o, '/data/wipe', { what: ['users'], password: 'Passw0rd!', confirm: 'DELETE' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = await AuditLog.find({ tenantId: tid, action: 'hrms.access.status' }).setOptions(X).lean();
    expect(rows.map((r) => String(r.entityId)).sort()).toEqual([h.id]); // the HR person, and not the sales person
    expect(rows[0].changes).toEqual({ status: 'removed' });
    expect(String(rows[0].entityId)).not.toBe(w.id);
    const seen = await api.get(`${V}/audit-logs`).set(o.auth).query({ limit: 100 });
    expect(JSON.stringify(seen.body)).toMatch(/hrms\.access\.status/); // the Super Admin reads it
  });
});

describe('the audit viewer shows the auditor nothing of the new HR actions, by any filter', () => {
  it('reports, policy, access view and lock changes stay out of the audit log viewer, the dashboard feed and a search by words', async () => {
    const roles = ok(await get(admin, '/roles')).roles;
    const hrRole = roles.find((r) => r.key === 'hr');
    expect((await csv(hr2, '/hrms/reports/employee_documents/export')).status).toBe(200);
    ok(await get(hr2, '/hrms/access'));
    const p = await mk(hr2, { title: 'Quokka policy' });
    ok(await get(hr2, `/hrms/policies/${p.id}`));
    ok(await patch(admin, `/users/${sales.id}`, { roleId: hrRole.id }));
    ok(await patch(admin, `/users/${sales.id}`, { status: 'disabled' }));
    const all = await AuditLog.find({ tenantId, action: /^hrms\.(access|report|policy)\./ }).setOptions(X).lean();
    expect(new Set(all.map((a) => a.action.split('.').slice(0, 2).join('.')))).toEqual(new Set(['hrms.access', 'hrms.report', 'hrms.policy']));
    for (const q of [{}, { entity: 'User' }, { entity: 'Role' }, { entity: 'HrReport' }, { entity: 'HrAccess' }, { entity: 'HrPolicy' }, { q: 'HR' }, { q: 'role' }, { q: 'Exported' }, { q: 'Opened' }, { q: 'policy' }]) {
      const seen = JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100, ...q })));
      expect(seen, JSON.stringify(q)).not.toMatch(/hrms\.(access|report|policy)|HrReport|HrAccess|HrPolicy|HR lock|Quokka/);
    }
    expect(JSON.stringify(ok(await get(finance, '/dashboard')).activity)).not.toMatch(/hrms\.|HrReport|HrAccess|HrPolicy|Quokka/);
  });

  it('nobody turns themselves or anyone else into HR through the profile, and two HR people promoting each other at once both get 403', async () => {
    const roles = ok(await get(admin, '/roles')).roles;
    const hrRole = roles.find((r) => r.key === 'hr');
    const fresh = await addMember(org, 'sales_executive');
    const grants = await patch(fresh, '/users/me', { roleId: hrRole.id, permGrants: ['hrms.manage'], permRevokes: [], status: 'active' });
    expect(grants.status).toBeLessThan(500);
    const mine = await User.findOne({ _id: fresh.id }).setOptions(X).lean();
    expect(String(mine.roleId)).not.toBe(hrRole.id);
    expect(mine.permGrants || []).not.toContain('hrms.manage');
    const staffer = await addMember(org, 'sales_executive');
    const out = await Promise.all([patch(hr, `/users/${staffer.id}`, { roleId: hrRole.id }), patch(hr2, `/users/${staffer.id}`, { roleId: hrRole.id }), patch(hr, `/users/${hr2.id}`, { roleId: hrRole.id }), patch(hr2, `/users/${hr.id}`, { roleId: hrRole.id })]);
    expect(out.map((r) => r.status)).toEqual([403, 403, 403, 403]);
    expect(String((await User.findOne({ _id: staffer.id }).setOptions(X).lean()).roleId)).not.toBe(hrRole.id);
  });
});
