import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification, User } from '../src/models/index.js';
import { HrPolicy } from '../src/modules/hrms/policies-models.js';
import { Resignation } from '../src/modules/hrms/exit-models.js';
import { Settlement } from '../src/modules/hrms/settlement-models.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { LIMITS } from '../src/modules/hrms/policies-catalog.js';

useTestApp();

/**
 * Phase H7 of the HRMS (docs/HRMS_PLAN.md): the HR policy library, the settings overview, and the counts the HR landing page
 * gained. HR and the Super Admin only; nothing reaches an employee.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const binary = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const fetchUrl = (url) => api.get(url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse(binary);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const PDF = (tag = 'policy') => Buffer.from(`%PDF-1.4 ${tag} ${Math.random()}`);
const ZIPPED = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('word/document.xml')]);
const upload = (who, { purpose = 'hr.policy', type = 'application/pdf', name = 'policy.pdf', data = PDF() } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const paper = async (who, extra) => ok(await upload(who, extra), 201).id;
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);

let org, tenantId, admin, hr, hr2, mgr, finance, sales, plain, auditor, keeper, vendor, other, otherHr;

const memberOf = async (o, roleId, name) => {
  const email = `${name}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}@example.com`;
  const created = ok(await api.post(`${V}/users`).set(o.auth).send({ name, email, roleId, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: created.user.id, email, auth: bearer(login.accessToken) };
};
const grant = async (o, who, perm) => {
  const base = ok(await get(o, `/users/${who.id}/features`));
  ok(await put(o, `/users/${who.id}/features`, { permissions: [...base.effective, perm] }));
};

beforeAll(async () => {
  org = await newOrg('Policies');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  hr = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  const north = ok(await post(org, '/branches', { name: 'North' }), 201).id;
  mgr = await addMember(org, 'branch_admin', { branchId: north });
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  const plainRole = ok(await post(org, '/roles', { name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'payroll.manage'] }), 201);
  plain = await memberOf(org, plainRole.id, 'plainrole');
  auditor = await addMember(org, 'sales_executive');
  await grant(org, auditor, 'audit.view');
  keeper = await addMember(org, 'sales_executive');
  await grant(org, keeper, 'settings.manage');
  const v = ok(await post(org, '/billing/vendors', { name: 'Policy Vendor', phone: '9840077301' }), 201);
  const lg = ok(await post(org, `/partners/vendor/${v.id}/logins`, { name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
  const token = new URL(lg.devInviteLink).searchParams.get('token');
  vendor = { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  other = await newOrg('Neighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
}, 120000);

afterEach(() => vi.restoreAllMocks());

/** A draft policy with no paper, made through the route. */
let nameN = 0;
const mk = async (who = hr, extra = {}) => {
  nameN += 1;
  return ok(await post(who, '/hrms/policies', { title: `Policy number ${nameN}`, category: 'conduct', summary: `Summary ${nameN}`, ...extra }), 201);
};
/** A policy with `n` versions, each a real paper. */
const mkWith = async (n = 1, extra = {}) => {
  const p = await mk(hr, extra);
  let last = p;
  for (let i = 0; i < n; i += 1) last = ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr) }), 201);
  return last;
};

// =====================================================================================================
// Who may use it
// =====================================================================================================

describe('who may use the policy library', () => {
  it('HR and the Super Admin do; a manager, Finance, an employee, a role with the box ticked and every partner login do not', async () => {
    const p = await mkWith(1);
    const routes = [
      ['get', '/hrms/policies/settings'], ['get', '/hrms/policies'], ['post', '/hrms/policies', { title: 'Not mine', category: 'conduct' }], ['get', `/hrms/policies/${p.id}`],
      ['patch', `/hrms/policies/${p.id}`, { rev: 0, title: 'Renamed by someone' }], ['post', `/hrms/policies/${p.id}/versions`, { fileId: NOBODY }],
      ['post', `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'No' }], ['get', `/hrms/policies/${p.id}/versions/1/file`], ['get', `/hrms/policies/${p.id}/history`],
    ];
    for (const [method, path, body] of routes) {
      for (const [name, who] of Object.entries({ mgr, finance, sales, plain, vendor })) {
        const r = await api[method](`${V}${path}`).set(who.auth).send(method === 'get' ? undefined : body);
        expect(r.status, `${name} ${method} ${path}`).toBe(403);
      }
      expect((await api[method](`${V}${path}`).send(method === 'get' ? undefined : body)).status, `no sign-in ${method} ${path}`).toBe(401);
    }
    // Nothing changed by the refusals.
    const now = await HrPolicy.findById(p.id).setOptions(X).lean();
    expect(now).toMatchObject({ title: p.title, status: 'draft', versionCount: 1, rev: p.rev });
    expect(await HrPolicy.countDocuments({ tenantId, title: 'Not mine' }).setOptions(X)).toBe(0);
    // HR and the Super Admin get past the guard on every route (what they ask then is judged on its own).
    for (const [method, path, body] of routes) {
      for (const who of [hr, admin, hr2]) expect([401, 402, 403], `${who.email} ${method} ${path}`).not.toContain((await api[method](`${V}${path}`).set(who.auth).send(method === 'get' ? undefined : body)).status);
    }
  });

  it('no policy answer is kept by a browser: the list, a policy, its history, the settings overview and the paper opener say private, no-store', async () => {
    const p = await mkWith(1);
    for (const path of ['/hrms/policies', '/hrms/policies/settings', `/hrms/policies/${p.id}`, `/hrms/policies/${p.id}/history`, `/hrms/policies/${p.id}/versions/1/file`, `/hrms/policies/${NOBODY}`]) {
      const res = await get(hr, path);
      expect(res.headers['cache-control'], path + ' ' + res.status).toBe('private, no-store');
    }
    // A write answer too (the changed policy is given back whole).
    const res = await patch(hr, `/hrms/policies/${p.id}`, { rev: p.rev, summary: 'Changed for the header check' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('only HR and the Super Admin may upload a policy paper', async () => {
    expect((await upload(hr)).status).toBe(201);
    expect((await upload(admin)).status).toBe(201);
    for (const [name, who] of Object.entries({ sales, finance, mgr, vendor })) expect((await upload(who)).status, name).toBe(403);
    expect((await api.post(`${V}/files`).field('purpose', 'hr.policy').attach('file', PDF(), { filename: 'a.pdf', contentType: 'application/pdf' })).status).toBe(401);
  });

  it('is on an enterprise plan with the attendance feature only (a starter plan gets 402)', async () => {
    const o = await newOrg('PolicyStarter');
    await setOrgPlan(o, 'starter');
    expect((await get(o, '/hrms/policies')).status).toBe(402);
    expect((await get(o, '/hrms/policies/settings')).status).toBe(402);
  });
});

// =====================================================================================================
// The library
// =====================================================================================================

describe('creating, listing and changing a policy', () => {
  it('creates a draft with no paper, shows how employees are told, and keeps only the words of the form', async () => {
    const p = ok(await post(hr, '/hrms/policies', {
      title: '  Leave policy 2027 ', category: 'attendance_leave', summary: 'How leave is taken', status: 'current', versions: [{ n: 9 }], rev: 7, tenantId: NOBODY, createdBy: NOBODY, retiredReason: 'x',
    }), 201);
    expect(p).toMatchObject({ title: 'Leave policy 2027', category: 'attendance_leave', categoryLabel: 'Attendance and leave', status: 'draft', versionCount: 0, rev: 0, versions: [], latestVersion: null });
    expect(p.publishAsAnnouncement).toMatchObject({ notified: false, announcementCategory: 'policy', path: '/hrms/announcements' });
    expect(p.publishAsAnnouncement.how).toMatch(/announcement/i);
    expect(p.can).toMatchObject({ edit: true, addVersion: true, moveTo: ['retired'] });
    expect(p.createdBy).toMatchObject({ id: hr.id });
    const row = await HrPolicy.findById(p.id).setOptions(X).lean();
    expect(String(row.tenantId)).toBe(String(tenantId));
    expect(String(row.createdBy)).toBe(hr.id);
    expect(row.status).toBe('draft');
  });

  it('refuses a bad title, category, summary, text with a NUL, a bad day and a bad id, with a reason and never a server error', async () => {
    const bad = [
      [{ title: 'ab', category: 'conduct' }, 'title'], [{ title: 'x'.repeat(LIMITS.title + 1), category: 'conduct' }, 'title'], [{ title: 'Fine title', category: 'nonsense' }, 'category'],
      [{ title: 'Fine title' }, 'category'], [{ title: 'Nul\u0000 title', category: 'conduct' }, 'title'], [{ title: 'Fine title', category: 'conduct', summary: 'y'.repeat(LIMITS.summary + 1) }, 'summary'],
      [{ title: 'Fine title', category: 'conduct', version: { fileId: 'not-an-id' } }, 'version'], [{ title: 'Fine title', category: 'conduct', version: { fileId: NOBODY, effectiveFrom: '2027-02-30' } }, 'version'],
      [{ title: ['a', 'b', 'c'], category: 'conduct' }, 'title'], [{ title: { $gt: '' }, category: 'conduct' }, 'title'],
    ];
    for (const [body, field] of bad) {
      const r = await post(hr, '/hrms/policies', body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(JSON.stringify(r.body.error.details || r.body.error), field).toMatch(new RegExp(field));
    }
    expect(await HrPolicy.countDocuments({ tenantId, title: { $in: ['ab', 'Fine title'] } }).setOptions(X)).toBe(0);
  });

  it('lists with counts, filters by status, category and a title word, and pages', async () => {
    const o = await newOrg('PolicyList');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const a = ok(await post(h, '/hrms/policies', { title: 'Alpha travel rules', category: 'travel_expenses' }), 201);
    const b = ok(await post(h, '/hrms/policies', { title: 'Beta security rules', category: 'it_security' }), 201);
    ok(await post(h, '/hrms/policies', { title: 'Gamma security (draft) notes', category: 'it_security' }), 201);
    ok(await post(h, `/hrms/policies/${b.id}/versions`, { fileId: await paper(h) }), 201);
    ok(await post(h, `/hrms/policies/${b.id}/status`, { to: 'current' }));
    ok(await post(h, `/hrms/policies/${a.id}/status`, { to: 'retired', reason: 'Replaced by a new rule' }));
    const all = await get(h, '/hrms/policies');
    expect(all.body.data.counts).toEqual({ draft: 1, current: 1, retired: 1, all: 3 });
    expect(all.body.meta.total).toBe(3);
    expect(all.body.data.items.map((i) => i.title).sort()).toEqual(['Alpha travel rules', 'Beta security rules', 'Gamma security (draft) notes']);
    expect(all.body.data.reach).toMatch(/announcement/i);
    expect((await get(h, '/hrms/policies', { status: 'current' })).body.data.items.map((i) => i.id)).toEqual([b.id]);
    expect((await get(h, '/hrms/policies', { category: 'it_security' })).body.meta.total).toBe(2);
    expect((await get(h, '/hrms/policies', { q: 'TRAVEL' })).body.data.items.map((i) => i.id)).toEqual([a.id]);
    expect((await get(h, '/hrms/policies', { q: '.*' })).body.meta.total).toBe(0);
    expect((await get(h, '/hrms/policies', { q: '(' })).status).toBe(200);
    const p1 = await get(h, '/hrms/policies', { limit: 2, page: 1 });
    const p2 = await get(h, '/hrms/policies', { limit: 2, page: 2 });
    expect(p1.body.data.items).toHaveLength(2);
    expect(p2.body.data.items).toHaveLength(1);
    expect([...p1.body.data.items, ...p2.body.data.items].map((i) => i.id).sort()).toEqual([a.id, b.id, (await get(h, '/hrms/policies', { q: 'Gamma' })).body.data.items[0].id].sort());
    expect((await get(h, '/hrms/policies', { limit: 101 })).status).toBe(422);
    expect((await get(h, '/hrms/policies', { status: 'archived' })).status).toBe(422);
    // A row of the list carries no paper: no file id, no link, no text of the file.
    expect(JSON.stringify(all.body)).not.toMatch(/fileId|sig=|\/files\//);
  });

  it('changes the title, category and summary on the revision read; a stale or missing revision is refused', async () => {
    const p = await mk();
    const done = ok(await patch(hr, `/hrms/policies/${p.id}`, { rev: 0, title: 'Renamed policy', summary: '' }));
    expect(done).toMatchObject({ title: 'Renamed policy', summary: null, rev: 1 });
    const stale = await patch(hr2, `/hrms/policies/${p.id}`, { rev: 0, category: 'other' });
    expect(stale.status).toBe(409);
    expect(await patch(hr, `/hrms/policies/${p.id}`, { title: 'No revision' })).toMatchObject({ status: 422 });
    expect(ok(await patch(hr2, `/hrms/policies/${p.id}`, { rev: 1, category: 'other' }))).toMatchObject({ category: 'other', rev: 2 });
    // Saying nothing new changes nothing (the revision stays), and a status or version cannot be slipped in.
    expect(ok(await patch(hr, `/hrms/policies/${p.id}`, { rev: 2, title: 'Renamed policy' })).rev).toBe(2);
    const slip = ok(await patch(hr, `/hrms/policies/${p.id}`, { rev: 2, title: 'Renamed again', status: 'current', versionCount: 40, tenantId: NOBODY }));
    expect(slip).toMatchObject({ status: 'draft', versionCount: 0, title: 'Renamed again' });
    // Two at the same moment on the same revision: one wins, one is told.
    const q = await mk();
    const both = await Promise.all([patch(hr, `/hrms/policies/${q.id}`, { rev: 0, title: 'First writer' }), patch(hr2, `/hrms/policies/${q.id}`, { rev: 0, title: 'Second writer' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await HrPolicy.findById(q.id).setOptions(X).lean()).rev).toBe(1);
  });

  it('an id of nothing, of another kind or of nonsense is 404, never a server error', async () => {
    for (const id of [NOBODY, 'abc', '0', '%00', 'settings-x']) {
      expect((await get(hr, `/hrms/policies/${id}`)).status, id).toBe(404);
      expect((await get(hr, `/hrms/policies/${id}/history`)).status, id).toBe(404);
      expect((await get(hr, `/hrms/policies/${id}/versions/1/file`)).status, id).toBe(404);
      expect((await post(hr, `/hrms/policies/${id}/status`, { to: 'draft' })).status, id).toBe(404);
    }
  });
});

// =====================================================================================================
// The paper
// =====================================================================================================

describe('the paper of a version', () => {
  it('takes your own fresh PDF or Word file, claims it, and shows only its name, type and size', async () => {
    const id = await paper(hr);
    const p = ok(await post(hr, '/hrms/policies', { title: 'With a paper', category: 'conduct', version: { fileId: id, effectiveFrom: ymd(3), note: 'First issue' } }), 201);
    expect(p.versions).toHaveLength(1);
    expect(p.versions[0]).toMatchObject({ n: 1, fileName: 'policy.pdf', mime: 'application/pdf', effectiveFrom: ymd(3), note: 'First issue', addedBy: { id: hr.id } });
    expect(JSON.stringify(p)).not.toMatch(new RegExp(`${id}|sig=|/files/`));
    const f = await FileObject.findById(id).setOptions(X).lean();
    expect(f.ref).toMatchObject({ kind: 'HrPolicy' });
    expect(String(f.ref.id)).toBe(p.id);
    // A Word file (a zip) is a paper too.
    const docx = await paper(hr, { type: DOCX, name: 'policy.docx', data: ZIPPED });
    const v2 = ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: docx }), 201);
    expect(v2.versions.map((v) => [v.n, v.mime])).toEqual([[2, DOCX], [1, 'application/pdf']]);
    expect(v2.versions[0].effectiveFrom).toBe(ymd());
    // Nobody, not even the HR person who put it up, opens it by its id: the record opens it.
    for (const who of [hr, admin]) expect((await api.get(`${V}/files/${id}`).set(who.auth)).status, who.email).toBe(403);
    expect((await api.delete(`${V}/files/${id}`).set(hr.auth)).status).toBe(403);
  });

  it('refuses another person’s upload, another company’s, another purpose, a type that is not a paper, bytes that are not what the type says, and a file already used', async () => {
    const p = await mk();
    const add = (fileId) => post(hr, `/hrms/policies/${p.id}/versions`, { fileId });
    const theirs = await paper(hr2);
    const foreign = await paper(otherHr);
    const wrongPurpose = await paper(hr, { purpose: 'hr.doc' });
    const fake = await paper(hr, { data: Buffer.from('MZ this is not a pdf at all') });
    const fakeDocx = await paper(hr, { type: DOCX, name: 'x.docx', data: Buffer.from('not a zip') });
    const png = await paper(hr, { type: 'image/png', name: 'a.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]) });
    for (const [name, fileId] of Object.entries({ theirs, foreign, wrongPurpose, fake, fakeDocx, png })) {
      const r = await add(fileId);
      expect(r.status, `${name} → ${r.status}`).toBe(400);
      expect(r.status, name).toBeLessThan(500);
    }
    // A file that is not there and one of another company get the same answer (the route does not say which ids exist); a colleague’s is told it is not yours to attach.
    const none = await add(NOBODY);
    expect(none.status).toBe(400);
    expect((await add(foreign)).body.error.message).toBe(none.body.error.message);
    expect((await add(theirs)).body.error.message).toMatch(/only attach files you uploaded/);
    expect((await add('not-an-id')).status).toBe(422);
    // None of the refused files was attached to anything; the policy has no version.
    for (const id of [theirs, foreign, wrongPurpose, fake, fakeDocx, png]) expect((await FileObject.findById(id).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    expect(await HrPolicy.findById(p.id).setOptions(X).lean()).toMatchObject({ versionCount: 0 });
    // A file used once is used: not again on this policy, not on another, not on a new one.
    const used = await paper(hr);
    ok(await add(used), 201);
    expect((await add(used)).status).toBe(400);
    const q = await mk();
    expect((await post(hr, `/hrms/policies/${q.id}/versions`, { fileId: used })).status).toBe(400);
    expect((await post(hr, '/hrms/policies', { title: 'Reused paper', category: 'conduct', version: { fileId: used } })).status).toBe(400);
    expect(await HrPolicy.countDocuments({ tenantId, title: 'Reused paper' }).setOptions(X)).toBe(0);
  });

  it('a new policy whose paper is refused is not created, and one whose paper is taken keeps it', async () => {
    const before = await HrPolicy.countDocuments({ tenantId }).setOptions(X);
    const fake = await paper(hr, { data: Buffer.from('plain words, no pdf') });
    expect((await post(hr, '/hrms/policies', { title: 'Broken paper', category: 'conduct', version: { fileId: fake } })).status).toBe(400);
    expect(await HrPolicy.countDocuments({ tenantId }).setOptions(X)).toBe(before);
    expect((await FileObject.findById(fake).setOptions(X).lean()).ref?.id ?? null).toBeNull();
  });

  it('gives versions their numbers one after another, even when several are added at the same moment', async () => {
    const p = await mk();
    const who = (i) => (i % 2 ? hr2 : hr);
    const ids = await Promise.all([0, 1, 2, 3, 4].map((i) => paper(who(i))));
    const rs = await Promise.all(ids.map((fileId, i) => post(who(i), `/hrms/policies/${p.id}/versions`, { fileId })));
    const done = rs.filter((r) => r.status === 201);
    expect(done.length + rs.filter((r) => r.status === 409).length).toBe(5);
    const row = await HrPolicy.findById(p.id).setOptions(X).lean();
    const numbers = row.versions.map((v) => v.n).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: done.length }, (_, i) => i + 1));
    expect(row.versionCount).toBe(done.length);
    expect(row.rev).toBe(done.length);
    expect(done.length).toBeGreaterThanOrEqual(1);
    // Every file that was refused is free again (and was never attached); every taken one is on this policy only.
    const lost = rs.map((r, i) => [r, ids[i]]).filter(([r]) => r.status !== 201);
    for (const [, id] of lost) expect((await FileObject.findById(id).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    for (const v of row.versions) expect(String((await FileObject.findById(v.fileId).setOptions(X).lean()).ref.id)).toBe(p.id);
  });

  it('sequential versions are 1, 2, 3 and a revision that was read is checked', async () => {
    const p = await mkWith(2);
    expect(p.versions.map((v) => v.n)).toEqual([2, 1]);
    const stale = await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr), rev: 0 });
    expect(stale.status).toBe(409);
    const lostFile = await paper(hr);
    expect((await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: lostFile, rev: 0 })).status).toBe(409);
    expect((await FileObject.findById(lostFile).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    const fresh = ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: lostFile, rev: p.rev }), 201);
    expect(fresh.versions[0].n).toBe(3);
    expect(fresh.latestVersion).toMatchObject({ n: 3 });
  });

  it('a retired policy takes no version until it is a draft again, and a policy holds a limited number', async () => {
    const p = await mkWith(1);
    ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'Replaced' }));
    const f = await paper(hr);
    expect((await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: f })).status).toBe(409);
    expect((await FileObject.findById(f).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'draft' }));
    ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: f }), 201);
    const was = LIMITS.versions;
    try {
      LIMITS.versions = 2;
      expect((await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr) })).status).toBe(400);
    } finally { LIMITS.versions = was; }
  });
});

// =====================================================================================================
// Its life
// =====================================================================================================

describe('the life of a policy: draft, current, retired', () => {
  it('needs a paper to be current, a reason to be retired, and only takes the moves of the table', async () => {
    const p = await mk();
    const toCurrent = await post(hr, `/hrms/policies/${p.id}/status`, { to: 'current' });
    expect(toCurrent.status).toBe(409);
    expect(toCurrent.body.error.message).toMatch(/version/i);
    expect((await post(hr, `/hrms/policies/${p.id}/status`, { to: 'retired' })).status).toBe(422);
    expect((await post(hr, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: '   ' })).status).toBe(422);
    expect((await post(hr, `/hrms/policies/${p.id}/status`, { to: 'draft' })).status).toBe(409);
    expect((await post(hr, `/hrms/policies/${p.id}/status`, { to: 'deleted' })).status).toBe(422);
    const w = ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr) }), 201);
    const cur = ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'current', rev: w.rev }));
    expect(cur).toMatchObject({ status: 'current', statusBy: { id: hr.id }, retiredReason: null });
    expect(cur.can.moveTo).toEqual(['draft', 'retired']);
    const gone = ok(await post(hr2, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'No longer the rule' }));
    expect(gone).toMatchObject({ status: 'retired', retiredReason: 'No longer the rule', statusBy: { id: hr2.id } });
    expect(gone.can).toMatchObject({ addVersion: false, moveTo: ['draft'] });
    expect((await post(hr, `/hrms/policies/${p.id}/status`, { to: 'current' })).status).toBe(409);
    const back = ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'draft' }));
    expect(back).toMatchObject({ status: 'draft', retiredReason: null });
    expect((await HrPolicy.findById(p.id).setOptions(X).lean()).retiredReason).toBeUndefined();
    // A stale revision is refused.
    expect((await post(hr, `/hrms/policies/${p.id}/status`, { to: 'current', rev: 0 })).status).toBe(409);
  });

  it('two people moving it at the same moment: one wins and one is told', async () => {
    const p = await mkWith(1);
    // Both people read the policy at the same revision, as the page does (it sends the revision it read). Without it, "make current" followed by "retire"
    // is a legal order of two moves and both would be 200, so which one is told depended on which request the server happened to take first.
    const rs = await Promise.all([post(hr, `/hrms/policies/${p.id}/status`, { to: 'current', rev: p.rev }), post(hr2, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'At the same time', rev: p.rev })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const row = await HrPolicy.findById(p.id).setOptions(X).lean();
    expect(['current', 'retired']).toContain(row.status);
  });
});

// =====================================================================================================
// Opening a paper
// =====================================================================================================

describe('opening a paper', () => {
  it('goes through the audited opener: a five-minute link, never cached, with the entry written first', async () => {
    const p = await mkWith(2);
    const t0 = Date.now();
    const res = await get(hr, `/hrms/policies/${p.id}/versions/1/file`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const opened = res.body.data;
    expect(opened).toMatchObject({ purpose: 'hr.policy', mime: 'application/pdf', expiresInSeconds: 300, policy: { id: p.id, version: 1 } });
    const exp = Number(new URL(opened.url, 'http://x').searchParams.get('exp')) * 1000;
    expect(exp - t0).toBeLessThanOrEqual(5 * 60_000 + 2000);
    const got = await fetchUrl(opened.url);
    expect(got.status).toBe(200);
    expect(got.headers['cache-control']).toBe('private, no-store');
    expect(got.body.subarray(0, 5).toString()).toBe('%PDF-');
    const rows = await AuditLog.find({ tenantId, action: 'hrms.policy.open', entityId: p.id }).setOptions(X).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity: 'HrPolicy', userId: expect.anything() });
    expect(String(rows[0].userId)).toBe(hr.id);
    // The other version is a different paper; a version that is not there is 404, and a number that is not written in plain digits is 400 in words (closing round A3: tests/hrms-numbers.test.js holds the whole list).
    expect(ok(await get(admin, `/hrms/policies/${p.id}/versions/2/file`)).policy.version).toBe(2);
    expect((await get(hr, `/hrms/policies/${p.id}/versions/9/file`)).status).toBe(404);
    for (const n of ['0', '-1', '1.5', 'abc', '1e3', '99999999999999999999', '0x1', '1e0', '1.0', '%201', '01x']) expect((await get(hr, `/hrms/policies/${p.id}/versions/${n}/file`)).status, n).toBe(400);
    // A long link to the same file is refused (the paper is confidential).
    const f = await FileObject.findById((await HrPolicy.findById(p.id).setOptions(X).lean()).versions[0].fileId).setOptions(X);
    expect((await api.get(`${V}/files/${f.id}`).set(hr.auth)).status).toBe(403);
    expect(JSON.stringify(ok(await get(hr, `/hrms/policies/${p.id}`)))).not.toMatch(/sig=|exp=/);
  });

  it('is not handed out when the look cannot be written down (503) and does not open for another company', async () => {
    const p = await mkWith(1);
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused = await get(hr, `/hrms/policies/${p.id}/versions/1/file`);
    spy.mockRestore();
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(refused.body)).not.toMatch(/sig=/);
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.policy.open', entityId: p.id }).setOptions(X)).toBe(0);
    expect((await get(otherHr, `/hrms/policies/${p.id}/versions/1/file`)).status).toBe(404);
    expect((await get(other, `/hrms/policies/${p.id}/versions/1/file`)).status).toBe(404);
  });

  it('looking at a policy, its settings overview or a list of its history: the look of a policy and of the settings is written first', async () => {
    const p = await mk();
    for (const path of [`/hrms/policies/${p.id}`, '/hrms/policies/settings']) {
      const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
      const r = await get(hr, path);
      spy.mockRestore();
      expect(r.status, path).toBe(503);
      expect(r.body.error.code).toBe('AUDIT_UNAVAILABLE');
      expect(JSON.stringify(r.body)).not.toMatch(/Policy number|signatory/i);
    }
    const before = await AuditLog.countDocuments({ tenantId, action: 'hrms.policy.view', entityId: p.id }).setOptions(X);
    ok(await get(hr, `/hrms/policies/${p.id}`));
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.policy.view', entityId: p.id }).setOptions(X)).toBe(before + 1);
  });
});

// =====================================================================================================
// The record of what happened
// =====================================================================================================

describe('the history and the audit trail', () => {
  it('lists what was done to a policy, newest first, from the audit log, with ids and actions and no words of the policy', async () => {
    const p = await mk(hr, { title: 'Quokka travel policy', summary: 'Quokka summary words' });
    ok(await patch(hr, `/hrms/policies/${p.id}`, { rev: 0, title: 'Quokka travel policy renamed' }));
    const w = ok(await post(hr2, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr2), note: 'Quokka note' }), 201);
    ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'current', rev: w.rev }));
    ok(await get(hr, `/hrms/policies/${p.id}/versions/1/file`));
    ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'Quokka reason text' }));
    const h = await get(hr, `/hrms/policies/${p.id}/history`);
    expect(h.status).toBe(200);
    const actions = h.body.data.items.map((a) => a.action);
    expect(actions.slice().reverse()).toEqual(['hrms.policy.create', 'hrms.policy.edit', 'hrms.policy.version', 'hrms.policy.status', 'hrms.policy.open', 'hrms.policy.status']);
    expect(h.body.meta.total).toBe(6);
    expect(h.body.data.items.find((a) => a.action === 'hrms.policy.version')).toMatchObject({ userId: hr2.id, changes: { version: 1 } });
    expect(JSON.stringify(h.body)).not.toMatch(/Quokka travel|Quokka summary|Quokka note|Quokka reason/);
    expect(JSON.stringify(await AuditLog.find({ tenantId, entityId: p.id }).setOptions(X).lean())).not.toMatch(/Quokka travel|Quokka summary|Quokka note|Quokka reason/);
    const two = await get(hr, `/hrms/policies/${p.id}/history`, { limit: 2, page: 2 });
    expect(two.body.data.items).toHaveLength(2);
    expect((await get(hr, `/hrms/policies/${p.id}/history`, { limit: 0 })).status).toBe(422);
    expect((await get(otherHr, `/hrms/policies/${p.id}/history`)).status).toBe(404);
  });

  it('keeps every hrms.policy.* entry out of the dashboard activity, the audit log viewer and the staff report, and leaves it to HR and the Super Admin', async () => {
    const p = await mk(hr, { title: 'Numbat privacy policy' });
    ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr) }), 201);
    ok(await get(hr, `/hrms/policies/${p.id}`));
    ok(await get(hr, '/hrms/policies/settings'));
    const dash = JSON.stringify(ok(await get(finance, '/dashboard')).activity);
    expect(dash).not.toMatch(/hrms\.policy|HrPolicy|Numbat/);
    const viewer = JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100 })));
    expect(viewer).not.toMatch(/hrms\.policy|HrPolicy|Numbat/);
    expect(JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100, entity: 'HrPolicy' })))).not.toMatch(/hrms\.policy|HrPolicy/);
    expect(JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100, action: 'hrms.policy' })))).not.toMatch(/hrms\.policy/);
    expect(JSON.stringify(ok(await get(admin, '/audit-logs', { limit: 100 })))).toMatch(/hrms\.policy\.create/);
    expect(JSON.stringify(ok(await get(hr, '/hrms/audit', { limit: 100 })))).toMatch(/hrms\.policy/);
    const staff = await get(admin, '/staff-report');
    if (staff.status === 200) expect(JSON.stringify(staff.body)).not.toMatch(/Numbat/);
    // The rows carry the policy id and the action, and the title nowhere.
    const rows = await AuditLog.find({ tenantId, action: /^hrms\.policy\./ }).setOptions(X).lean();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/Numbat/);
  });

  it('leaves the policy table out of a backup for a downloader who is not HR; the Super Admin gets it', async () => {
    const p = await mk(hr, { title: 'Wombat backup policy', summary: 'Wombat summary words' });
    ok(await post(hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(hr), note: 'Wombat note' }), 201);
    const download = async (who) => {
      const r = await api.get(`${V}/backup/download`).set(who.auth).buffer(true).parse(binary);
      expect(r.status).toBe(200);
      const z = unzipSync(new Uint8Array(r.body));
      const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
      return [
        Object.keys(z).join('\n'),
        ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
        ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
      ].join('\n');
    };
    expect(await download(keeper)).not.toMatch(/Wombat|HrPolicy|hrms\.policy/);
    const own = await download(admin);
    for (const word of ['Wombat backup policy', 'Wombat summary words', 'Wombat note']) expect(own, word).toContain(word);
  });

  it('notifies nobody and puts nothing on an employee’s page', async () => {
    const before = await Notification.countDocuments({ tenantId }).setOptions(X);
    const p = await mkWith(1, { title: 'Quiet policy for nobody' });
    ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'current' }));
    ok(await post(hr, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'Quietly retired' }));
    expect(await Notification.countDocuments({ tenantId }).setOptions(X)).toBe(before);
    const updates = await get(sales, '/hrms/my/updates', { limit: 100 });
    expect(JSON.stringify(updates.body)).not.toMatch(/Quiet policy/);
    // The one way to reach employees is named in the reply.
    expect(ok(await get(hr, `/hrms/policies/${p.id}`)).publishAsAnnouncement.notified).toBe(false);
  });
});

// =====================================================================================================
// The settings overview
// =====================================================================================================

describe('the settings overview', () => {
  it('reads what the other pages hold, says where each is changed and who changed it last, and stores nothing', async () => {
    const o = await newOrg('PolicySettings');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const fresh = ok(await get(h, '/hrms/policies/settings'));
    expect(fresh.readOnly).toBe(true);
    expect(fresh.sections.map((s) => s.key)).toEqual(['exit_notice', 'settlement', 'letters', 'reference_series', 'required_documents', 'assets', 'grievance_escalation']);
    for (const s of fresh.sections) {
      expect(s.where, s.key).toMatch(/^\/hrms\//);
      expect(s.lastChanged, s.key).toBeNull();
      expect(typeof s.title).toBe('string');
    }
    expect(fresh.sections.find((s) => s.key === 'exit_notice').values).toMatchObject({ noticeDaysIsDefault: true });
    expect(fresh.sections.find((s) => s.key === 'grievance_escalation').values).toMatchObject({ named: false, escalationContact: null });
    // Change three settings where they are changed; the overview follows, with the person and the time.
    const s1 = await put(h, '/hrms/letters/settings', { signatoryName: 'Meera Nair', signatoryTitle: 'Head of People', requiredTypes: ['nda', 'offer_letter'] });
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    const s2 = await put(h, '/hrms/settlements/settings', { dailyRateDays: 26, encashCapDays: 15, recoverShortNotice: true });
    expect(s2.status, JSON.stringify(s2.body)).toBe(200);
    const s3 = await put(h, '/hrms/exits/settings', { noticeDays: 45 });
    expect(s3.status, JSON.stringify(s3.body)).toBe(200);
    const view = ok(await get(h, '/hrms/policies/settings'));
    const by = (k) => view.sections.find((s) => s.key === k);
    expect(by('letters').values).toMatchObject({ signatoryName: 'Meera Nair', signatoryTitle: 'Head of People' });
    expect(by('required_documents').values.requiredTypes.map((t) => t.type).sort()).toEqual(['nda', 'offer_letter']);
    expect(by('settlement').values).toMatchObject({ dailyRateDays: 26, encashCapDays: 15, recoverShortNotice: true });
    expect(by('exit_notice').values).toMatchObject({ noticeDays: 45, noticeDaysIsDefault: false });
    for (const k of ['letters', 'required_documents', 'reference_series', 'settlement', 'exit_notice']) {
      expect(by(k).lastChanged, k).toMatchObject({ by: expect.any(String) });
      expect(Date.now() - new Date(by(k).lastChanged.at).getTime()).toBeLessThan(120_000);
    }
    expect(by('assets').lastChanged).toBeNull();
    // It is the same as the page that owns the setting says.
    const own = ok(await get(h, '/hrms/letters/settings'));
    expect(own.signatoryName).toBe(by('letters').values.signatoryName);
    expect(ok(await get(h, '/hrms/exits/settings')).noticeDays).toBe(by('exit_notice').values.noticeDays);
  });

  it('cannot be changed: it has no write route, and a write to its path changes nothing', async () => {
    const before = JSON.stringify(ok(await get(hr, '/hrms/policies/settings')).sections.map((s) => s.values));
    for (const [method, body] of [['put', { noticeDays: 99 }], ['post', { noticeDays: 99 }], ['patch', { rev: 0, title: 'Settings' }], ['delete', undefined]]) {
      const r = await api[method](`${V}/hrms/policies/settings`).set(hr.auth).send(body);
      expect(r.status, method).toBeGreaterThanOrEqual(400);
      expect(r.status, method).toBeLessThan(500);
    }
    expect(JSON.stringify(ok(await get(hr, '/hrms/policies/settings')).sections.map((s) => s.values))).toBe(before);
  });

  it('is the company’s own: another company’s HR sees its own settings, not ours', async () => {
    const o = ok(await get(otherHr, '/hrms/policies/settings'));
    const mine = ok(await get(hr, '/hrms/policies/settings'));
    expect(o.sections.find((s) => s.key === 'letters').values.signatoryName).toBeNull();
    expect(mine.sections).toHaveLength(o.sections.length);
    expect((await get(other, '/hrms/policies')).body.data.items).toEqual([]);
  });
});

// =====================================================================================================
// Another company, and odd input
// =====================================================================================================

describe('another company finds nothing', () => {
  it('cannot read, change, open or take a paper of ours', async () => {
    const p = await mkWith(1);
    const stray = await paper(hr);
    for (const who of [other, otherHr]) {
      expect((await get(who, `/hrms/policies/${p.id}`)).status).toBe(404);
      expect((await patch(who, `/hrms/policies/${p.id}`, { rev: 0, title: 'Hijacked policy' })).status).toBe(404);
      expect((await post(who, `/hrms/policies/${p.id}/versions`, { fileId: stray })).status).toBe(404);
      expect((await post(who, `/hrms/policies/${p.id}/status`, { to: 'retired', reason: 'Not yours' })).status).toBe(404);
      expect((await get(who, `/hrms/policies/${p.id}/versions/1/file`)).status).toBe(404);
      expect((await get(who, `/hrms/policies/${p.id}/history`)).status).toBe(404);
    }
    // They cannot put our file on their policy either.
    const theirs = ok(await post(otherHr, '/hrms/policies', { title: 'Their own policy', category: 'other' }), 201);
    expect((await post(otherHr, `/hrms/policies/${theirs.id}/versions`, { fileId: stray })).status).toBe(400);
    expect((await post(otherHr, '/hrms/policies', { title: 'Their other policy', category: 'other', version: { fileId: stray } })).status).toBe(400);
    expect(await HrPolicy.countDocuments({ tenantId: new mongoose.Types.ObjectId(other.user.tenantId), title: 'Their other policy' }).setOptions(X)).toBe(0);
    expect((await FileObject.findById(stray).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    expect(await HrPolicy.findById(p.id).setOptions(X).lean()).toMatchObject({ status: 'draft', versionCount: 1, title: p.title });
    // Their list and their counts hold theirs only.
    const list = await get(otherHr, '/hrms/policies');
    expect(list.body.data.items.map((i) => i.title)).toEqual(['Their own policy']);
    expect(list.body.data.counts.all).toBe(1);
  });
});

describe('odd input never becomes a server error', () => {
  it('survives odd filters, paging and ids on every read', async () => {
    const p = await mkWith(1);
    const odd = [
      {}, { q: 'a'.repeat(5000) }, { q: '%' }, { q: '\\' }, { q: '[' }, { q: '$where' }, { 'q[$ne]': 'x' }, { 'status[$ne]': 'draft' }, { status: ['draft', 'current'] }, { page: '-1' }, { page: '1e9' },
      { limit: '0' }, { limit: '1e9' }, { limit: 'abc' }, { category: '__proto__' }, { '__proto__[x]': '1' }, { 'constructor[prototype][x]': '1' }, { q: '\u0000' }, { q: 'é'.repeat(200) },
    ];
    for (const query of odd) {
      for (const path of ['/hrms/policies', `/hrms/policies/${p.id}/history`]) {
        const r = await get(hr, path, query);
        expect(r.status, `${path} ${JSON.stringify(query)}`).toBeLessThan(500);
      }
    }
  });

  it('survives odd bodies on every write', async () => {
    const p = await mkWith(1);
    const odd = [
      null, [], 'text', 42, { rev: 'x' }, { rev: -1 }, { rev: 1e21 }, { rev: 1.5 }, { rev: { $gt: 0 } }, { fileId: { $ne: null } }, { fileId: [NOBODY] }, { fileId: NOBODY, rev: 'a' }, { to: { $ne: 'x' } },
      { to: ['draft'] }, { to: 'retired', reason: { a: 1 } }, { title: '\u0000', category: 'conduct' }, { title: 'Valid title', category: ['conduct'] }, { __proto__: { admin: true }, title: 'Valid title', category: 'conduct' },
      { version: 'x', title: 'Valid title', category: 'conduct' }, { version: { fileId: NOBODY, note: 'n'.repeat(900) }, title: 'Valid title', category: 'conduct' },
    ];
    for (const body of odd) {
      for (const [method, path] of [['post', '/hrms/policies'], ['patch', `/hrms/policies/${p.id}`], ['post', `/hrms/policies/${p.id}/versions`], ['post', `/hrms/policies/${p.id}/status`]]) {
        const r = await api[method](`${V}${path}`).set(hr.auth).set('Content-Type', 'application/json').send(JSON.stringify(body));
        expect(r.status, `${method} ${path} ${JSON.stringify(body)}`).toBeLessThan(500);
      }
    }
    expect(await HrPolicy.findById(p.id).setOptions(X).lean()).toMatchObject({ title: p.title, status: 'draft', versionCount: 1 });
  });
});

// =====================================================================================================
// The counts on the HR landing page
// =====================================================================================================

describe('the counts of phase H7 on the HR overview', () => {
  let C; // a company of its own, so the counts are known exactly
  const empOf = async (name) => { const m = await addMember(C.org, 'sales_executive'); await User.updateOne({ _id: m.id }, { $set: { name } }).setOptions(X); return { ...m, name }; };
  const counts = async (who = C.hr) => { const o = ok(await get(who, '/hrms/overview')); return { documents: o.documents, exits: o.exits, settlements: o.settlements, policies: o.policies }; };
  let seq = 0;
  const plantCase = (emp, extra = {}) => {
    seq += 1;
    return Resignation.create({
      tenantId: C.tenantId, caseNo: `EXT-2027-9${seq}`, year: 2027, seq: 9000 + seq, userId: emp.id, recordedBy: C.hr.id, receivedOn: ymd(-20), resignationDate: ymd(-20), proposedLastDay: ymd(10), lastDay: ymd(10),
      reasonCategory: 'better_opportunity', noticePeriodDays: 30, status: 'approved', open: true, confirmedLastDay: ymd(10), ...extra,
    });
  };
  const plantSettlement = (c, emp, status) => {
    seq += 1;
    return Settlement.create({ tenantId: C.tenantId, settlementNo: `SET-2027-9${seq}`, year: 2027, seq: 9000 + seq, resignationId: c._id, caseNo: c.caseNo, userId: emp.id, status, lastDay: c.lastDay, lines: [], preparedBy: C.hr.id });
  };

  beforeAll(async () => {
    const o = await newOrg('PolicyCounts');
    await setOrgPlan(o, 'enterprise');
    C = { org: o, tenantId: new mongoose.Types.ObjectId(o.user.tenantId), admin: { ...o, id: o.user.id } };
    C.hr = await addMember(o, 'hr');
    C.hr2 = await addMember(o, 'hr');
  }, 60000);

  it('counts employee papers missing from the people and the required types, and changes when a paper is approved or a type is no longer required', async () => {
    ok(await put(C.hr, '/hrms/letters/settings', { requiredTypes: ['nda', 'offer_letter'] }));
    const people = await User.find({ tenantId: C.tenantId, status: 'active', tradePartnerId: null }).select('_id').setOptions(X).lean();
    const a = await empOf('Counted One');
    const b = await empOf('Counted Two');
    const n = people.length + 2;
    expect(n).toBeGreaterThanOrEqual(5);
    const first = await counts();
    expect(first.documents).toMatchObject({ employeesMissing: n, missing: n * 2, required: 2, truncated: false }); // closing round A4: the count says when it was cut (tests/hrms-caps.test.js)
    const plant = (emp, type, status) => EmployeeDocument.collection.insertOne({
      tenantId: C.tenantId, userId: new mongoose.Types.ObjectId(emp.id), type, title: `Planted ${type}`, source: 'uploaded', status, currentVersion: 1, versions: [], createdAt: new Date(), updatedAt: new Date(),
    });
    await plant(a, 'nda', 'approved');
    await plant(a, 'offer_letter', 'released');
    await plant(b, 'nda', 'draft'); // a draft does not count
    await plant(b, 'offer_letter', 'revoked'); // a revoked one does not count
    const second = await counts();
    expect(second.documents).toMatchObject({ employeesMissing: n - 1, missing: n * 2 - 2, required: 2 });
    ok(await put(C.hr, '/hrms/letters/settings', { requiredTypes: ['nda'] }));
    expect((await counts()).documents).toMatchObject({ employeesMissing: n - 1, missing: n - 1, required: 1 });
    // Only HR and the Super Admin read the counts.
    expect((await get(a, '/hrms/overview')).status).toBe(403);
  });

  it('counts open exits and overdue ones, and the leaver is not told of their own (the Super Admin is)', async () => {
    const e1 = await empOf('Leaver One');
    const e2 = await empOf('Leaver Two');
    const e3 = await empOf('Leaver Three');
    const before = (await counts()).exits;
    await plantCase(e1);
    await plantCase(e2, { lastDay: ymd(-2), confirmedLastDay: ymd(-2), proposedLastDay: ymd(-2) });
    await plantCase(e3, { open: false, status: 'completed' });
    expect((await counts()).exits).toEqual({ open: before.open + 2, overdue: before.overdue + 1 });
    // HR who is leaving: their own case is not in their count (as it is not in their list); the other HR person and the Super Admin see it.
    await plantCase(C.hr2);
    expect((await counts(C.hr2)).exits.open).toBe(before.open + 2);
    expect((await counts(C.hr)).exits.open).toBe(before.open + 3);
    expect((await counts(C.admin)).exits.open).toBe(before.open + 3);
  });

  it('counts settlements waiting for an approval (HR’s, then the Super Admin’s), not drafts, approved or paid ones, and not the leaver’s own', async () => {
    const emps = [await empOf('Pay One'), await empOf('Pay Two'), await empOf('Pay Three'), await empOf('Pay Four'), await empOf('Pay Five')];
    const before = (await counts()).settlements;
    const cases = [];
    for (const e of emps) cases.push(await plantCase(e, { open: false, status: 'completed' }));
    await plantSettlement(cases[0], emps[0], 'draft');
    await plantSettlement(cases[1], emps[1], 'verified');
    await plantSettlement(cases[2], emps[2], 'hr_approved');
    await plantSettlement(cases[3], emps[3], 'approved');
    await plantSettlement(cases[4], emps[4], 'paid');
    expect((await counts()).settlements).toEqual({
      awaitingApproval: before.awaitingApproval + 2, awaitingHrApproval: before.awaitingHrApproval + 1, awaitingSuperAdminApproval: before.awaitingSuperAdminApproval + 1, awaitingPayment: before.awaitingPayment + 1,
    });
    // HR whose own settlement waits for an approval does not count it.
    const own = await plantCase(C.hr2, { open: false, status: 'completed' });
    await plantSettlement(own, C.hr2, 'verified');
    expect((await counts(C.hr2)).settlements.awaitingApproval).toBe(before.awaitingApproval + 2);
    expect((await counts(C.hr)).settlements.awaitingApproval).toBe(before.awaitingApproval + 3);
  });

  it('counts the policies in force and the drafts, for this company only', async () => {
    const before = (await counts()).policies;
    const a = ok(await post(C.hr, '/hrms/policies', { title: 'Counted current', category: 'conduct' }), 201);
    ok(await post(C.hr, '/hrms/policies', { title: 'Counted draft', category: 'conduct' }), 201);
    const c = ok(await post(C.hr, '/hrms/policies', { title: 'Counted retired', category: 'conduct' }), 201);
    for (const p of [a, c]) ok(await post(C.hr, `/hrms/policies/${p.id}/versions`, { fileId: await paper(C.hr) }), 201);
    ok(await post(C.hr, `/hrms/policies/${a.id}/status`, { to: 'current' }));
    ok(await post(C.hr, `/hrms/policies/${c.id}/status`, { to: 'retired', reason: 'Old rule' }));
    expect((await counts()).policies).toEqual({ current: before.current + 1, draft: before.draft + 1 });
    // The policies of the other company are not counted here, and ours are not counted there.
    expect((await counts(otherHr)).policies.current).toBe(0);
  });
});
