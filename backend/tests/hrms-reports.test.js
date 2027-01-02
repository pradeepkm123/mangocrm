import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, User } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Grievance } from '../src/modules/hrms/grievance-models.js';
import { Resignation, ExitClearanceItem } from '../src/modules/hrms/exit-models.js';
import { Settlement } from '../src/modules/hrms/settlement-models.js';
import { Asset, AssetAssignment } from '../src/modules/hrms/assets-models.js';
import { totalsOf } from '../src/modules/hrms/settlement-lines.js';
import { REPORTS } from '../src/modules/hrms/reports.js';
import { REPORT_LIMITS } from '../src/modules/hrms/reports-catalog.js';

useTestApp();

/**
 * Phase H7 of the HRMS (docs/HRMS_PLAN.md): the HR reports and their CSV exports. HR and the Super Admin only. Each report is
 * compared with figures worked out here from the rows the test planted, independently of the code under test.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const text = (res, cb) => { let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => cb(null, s)); };
const csv = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {}).buffer(true).parse(text);
/** A CSV body as rows of cells (quotes and doubled quotes understood). */
const cellsOf = (body) => {
  const rows = [];
  let row = []; let field = ''; let q = false;
  const s = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') q = false; else field += c; } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\r') { /* skip */ } else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
};
const INJECT = '=HYPERLINK("http://evil.example","x")';

let A, tenantId, hr, hr2, admin, mgr, finance, plain, vendor, otherOrg, otherHr, northId, branchHr;
let e1, e2, e3; // employees: e1 and e2 in the default branch, e3 in North

async function person(name, extra = {}, role = 'sales_executive') {
  const m = await addMember(A, role, extra);
  await User.updateOne({ _id: m.id }, { $set: { name } }).setOptions(X);
  return { ...m, name };
}

beforeAll(async () => {
  A = await newOrg('Reports');
  await setOrgPlan(A, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(A.user.tenantId);
  admin = { ...A, id: A.user.id };
  hr = await addMember(A, 'hr');
  hr2 = await addMember(A, 'hr');
  northId = ok(await post(A, '/branches', { name: 'North' }), 201).id;
  mgr = await addMember(A, 'branch_admin', { branchId: northId });
  finance = await addMember(A, 'finance');
  const plainRole = ok(await post(A, '/roles', { name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'payroll.manage'] }), 201);
  const email = `plain.${Date.now()}@example.com`;
  const created = ok(await post(A, '/users', { name: 'Plain Role', email, roleId: plainRole.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  plain = { id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` } };
  // A company role that works like HR but is held to its own branch (North): it holds hrms.manage and sees North only.
  const northRole = ok(await post(A, '/roles', { name: 'North Desk', worksLike: 'hr', scope: 'branch' }), 201);
  const nemail = `north.${Date.now()}@example.com`;
  const ncreated = ok(await post(A, '/users', { name: 'North Desk', email: nemail, roleId: northRole.id, branchId: northId, password: 'Passw0rd!' }), 201);
  const nlogin = ok(await api.post(`${V}/auth/login`).send({ email: nemail, password: 'Passw0rd!' }));
  branchHr = { id: ncreated.user.id, auth: { Authorization: `Bearer ${nlogin.accessToken}` } };
  e1 = await person('Anita Rao');
  e2 = await person(INJECT);
  e3 = await person('Kiran North', { branchId: northId });
  otherOrg = await newOrg('Neighbour');
  await setOrgPlan(otherOrg, 'enterprise');
  otherHr = await addMember(otherOrg, 'hr');
  const v = ok(await post(A, '/billing/vendors', { name: 'Reports Vendor', phone: '9840077201' }), 201);
  const lg = ok(await post(A, `/partners/vendor/${v.id}/logins`, { name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
  const token = new URL(lg.devInviteLink).searchParams.get('token');
  vendor = { auth: { Authorization: `Bearer ${ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken}` } };
}, 120000);

afterEach(() => vi.restoreAllMocks());

// ---------- Planting rows (straight into the database: tests of rules, not of the flows that make them) ----------
let seqN = 0;
const nextSeq = () => (seqN += 1);
const year = Number(ymd().slice(0, 4));

const plantCase = async (emp, extra = {}) => {
  const seq = nextSeq();
  return Resignation.create({
    tenantId, caseNo: `EXT-${year}-9${String(seq).padStart(3, '0')}`, year, seq: 9000 + seq, userId: emp.id, recordedBy: hr.id, receivedOn: ymd(-20), resignationDate: ymd(-20), proposedLastDay: ymd(10),
    lastDay: ymd(10), reasonCategory: 'better_opportunity', noticePeriodDays: 30, status: 'approved', open: true, confirmedLastDay: ymd(10), ...extra,
  });
};
const plantSettlement = (c, emp, lines, extra = {}) => {
  const seq = nextSeq();
  return Settlement.create({
    tenantId, settlementNo: `SET-${year}-9${String(seq).padStart(3, '0')}`, year, seq: 9000 + seq, resignationId: c._id, caseNo: c.caseNo, userId: emp.id, status: 'draft', lastDay: c.lastDay,
    lines, preparedBy: hr.id, ...extra,
  });
};
const line = (side, topic, amountPaise, key = `${side}-${topic}`) => ({ key, side, topic, label: topic, kind: 'manual', amountPaise, reason: 'Test' });
let tagN = 0;
const plantAsset = (extra = {}) => Asset.create({ tenantId, assetTag: `AST-T-${String((tagN += 1)).padStart(3, '0')}`, category: 'laptop', name: `Laptop ${tagN}`, ...extra });

describe('who may run the reports', () => {
  it('HR and the Super Admin open the catalogue and every report; the twelve reports are listed with their filters and limits', async () => {
    for (const who of [hr, admin]) {
      const cat = ok(await get(who, '/hrms/reports'));
      expect(cat.reports.map((r) => r.key)).toEqual([
        'employee_documents', 'announcements', 'feedback', 'grievances', 'resignations', 'exit_clearance', 'settlements', 'asset_inventory', 'employee_assets', 'asset_damage', 'asset_warranty', 'asset_book_value',
      ]);
      for (const r of cat.reports) {
        expect(r).toMatchObject({ title: expect.any(String), counts: expect.any(String), exportable: true });
        expect(r.filters.length).toBeGreaterThan(0);
        expect(r.columns.length).toBeGreaterThan(2);
        const res = await get(who, `/hrms/reports/${r.key}`);
        expect(res.status, r.key).toBe(200);
        expect(res.body.meta).toMatchObject({ page: 1, limit: 25 });
        expect((await csv(who, `/hrms/reports/${r.key}/export`)).status, r.key).toBe(200);
      }
      expect(cat.limits).toEqual({ pageSize: 100, exportRows: 5000, readRows: 20000 });
      expect(cat.reports.find((r) => r.key === 'asset_book_value')).toMatchObject({ estimate: true });
      expect(cat.reports.filter((r) => r.estimate)).toHaveLength(1);
    }
  });

  it('no report answer is kept by a browser: the catalogue, every run and every export say private, no-store (an ETag alone lets a browser store the names and amounts)', async () => {
    for (const path of ['/hrms/reports', '/hrms/reports/settlements', '/hrms/reports/employee_documents', '/hrms/reports/nope']) {
      const res = await get(hr, path);
      expect(res.headers['cache-control'], path + ' ' + res.status).toBe('private, no-store');
    }
    expect((await csv(hr, '/hrms/reports/asset_inventory/export')).headers['cache-control']).toBe('private, no-store');
    // A refusal is not kept either.
    expect((await get(hr, '/hrms/reports/settlements', { from: '2027-13-45' })).headers['cache-control']).toBe('private, no-store');
  });

  it('a branch admin, Finance (payroll.manage), a plain role that lists hrms.manage, an employee and a vendor get 403 on every report route; no sign-in gets 401', async () => {
    const sales = await addMember(A, 'sales_executive');
    for (const who of [mgr, finance, plain, sales, vendor]) {
      for (const path of ['/hrms/reports', '/hrms/reports/employee_documents', '/hrms/reports/settlements/export', '/hrms/reports/grievances/export']) {
        expect((await get(who, path)).status, path).toBe(403);
      }
    }
    for (const path of ['/hrms/reports', '/hrms/reports/settlements', '/hrms/reports/settlements/export']) expect((await api.get(`${V}${path}`)).status).toBe(401);
    expect((await get(finance, '/hrms/reports')).body.error.message).toMatch(/hrms\.manage/);
  });

  it('an unknown report is a 404, and another company has its own (empty) reports', async () => {
    expect((await get(hr, '/hrms/reports/work_handover')).status).toBe(404);
    expect((await get(hr, '/hrms/reports/work_handover/export')).status).toBe(404);
    expect((await get(hr, '/hrms/reports/__proto__')).status).toBe(404);
    const rows = ok(await get(otherHr, '/hrms/reports/employee_documents'));
    expect(rows.rows).toHaveLength(2); // its own Super Admin and HR only; none of ours
    expect(rows.rows.map((r) => r.userId)).not.toContain(e1.id);
    expect(ok(await get(otherHr, '/hrms/reports/resignations')).rows).toEqual([]);
    expect(ok(await get(otherHr, '/hrms/reports/asset_inventory')).rows).toEqual([]);
  });
});

describe('the reports of the people side', () => {
  it('employee documents: available and missing per employee, from the vault and the required types', async () => {
    const o = await newOrg('Docs');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const w1 = await addMember(o, 'sales_executive');
    const w2 = await addMember(o, 'sales_executive');
    const tid = new mongoose.Types.ObjectId(o.user.tenantId);
    // w1 has an approved offer letter and a draft appointment letter (a draft does not count); w2 has none.
    await EmployeeDocument.create({ tenantId: tid, userId: w1.id, type: 'offer_letter', title: 'Offer', status: 'approved', source: 'uploaded', currentVersion: 1 });
    await EmployeeDocument.create({ tenantId: tid, userId: w1.id, type: 'appointment_letter', title: 'Appointment', status: 'draft', source: 'generated', currentVersion: 1 });
    await EmployeeDocument.create({ tenantId: tid, userId: w1.id, type: 'nda', title: 'NDA', status: 'released', source: 'uploaded', currentVersion: 1, validUntil: '2020-01-01' });
    ok(await api.put(`${V}/hrms/letters/settings`).set(h.auth).send({ requiredTypes: ['offer_letter', 'appointment_letter', 'nda'] }));
    const r = ok(await get(h, '/hrms/reports/employee_documents', { limit: 100 }));
    const by = Object.fromEntries(r.rows.map((x) => [x.userId, x]));
    expect(by[w1.id]).toMatchObject({ required: 3, available: 2, missing: 1, missingTypes: 'Appointment letter', expired: 1, complete: false });
    expect(by[w2.id]).toMatchObject({ required: 3, available: 0, missing: 3, complete: false });
    expect(r.totals).toMatchObject({ employees: r.rows.length, complete: 0, incomplete: r.rows.length });
    expect(r.totals.missingDocuments).toBe(r.rows.reduce((n, x) => n + x.missing, 0));
    expect(r.totals.byMissingType.find((t) => t.key === 'nda').employees).toBe(r.rows.length - 1);
    const only = ok(await get(h, '/hrms/reports/employee_documents', { type: 'nda', state: 'incomplete', limit: 100 }));
    expect(only.rows.map((x) => x.userId)).not.toContain(w1.id);
    expect(only.rows.map((x) => x.userId)).toContain(w2.id);
  });

  it('announcements: opened and acknowledged per post, not-acknowledged as a count and (with the post chosen) by name', async () => {
    const o = await newOrg('Posts');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const w = [await addMember(o, 'sales_executive'), await addMember(o, 'sales_executive'), await addMember(o, 'sales_executive')];
    const p = ok(await api.post(`${V}/hrms/announcements`).set(h.auth).send({ title: 'Ack me', body: 'Please acknowledge.', category: 'circular', publish: 'now', ackRequired: true }), 201);
    const plain2 = ok(await api.post(`${V}/hrms/announcements`).set(h.auth).send({ title: 'Just read', body: 'No ack needed.', category: 'circular', publish: 'now' }), 201);
    for (const who of w.slice(0, 2)) ok(await api.get(`${V}/hrms/my/updates/${p.id}`).set(who.auth));
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(w[0].auth));
    const audience = await User.countDocuments({ tenantId: o.user.tenantId, status: 'active' }).setOptions(X);
    const r = ok(await get(h, '/hrms/reports/announcements', { limit: 100 }));
    const row = r.rows.find((x) => x.title === 'Ack me');
    expect(row).toMatchObject({ audience, viewed: 2, acknowledged: 1, notAcknowledged: audience - 1, ackRequired: true });
    expect(row.viewedPercent).toBe(Math.round((2 / audience) * 100));
    expect(r.rows.find((x) => x.title === 'Just read')).toMatchObject({ ackRequired: false, notAcknowledged: null });
    expect(r.totals).toMatchObject({ announcements: 2, askingAcknowledgement: 1, withOutstanding: 1, outstandingAcknowledgements: audience - 1 });
    void plain2;
    const names = ok(await get(h, '/hrms/reports/announcements', { announcementId: p.id, limit: 100 }));
    expect(names.rows).toHaveLength(audience - 1);
    expect(names.rows.map((x) => x.userId)).not.toContain(w[0].id);
    expect(names.rows.map((x) => x.userId)).toContain(w[2].id);
    expect(names.columns.map((c) => c.key)).toContain('employee');
    const notSeen = ok(await get(h, '/hrms/reports/announcements', { announcementId: p.id, who: 'not_viewed', limit: 100 }));
    expect(notSeen.rows).toHaveLength(audience - 2);
    expect((await get(h, '/hrms/reports/announcements', { announcementId: NOBODY })).status).toBe(404);
    expect(ok(await get(h, '/hrms/reports/announcements', { state: 'draft' })).rows).toEqual([]);
  });

  it('feedback: counts by category and status, the hours to the first reply and to the resolution, and no name or word', async () => {
    const o = await newOrg('Feedback');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const w = await addMember(o, 'sales_executive');
    const tid = new mongoose.Types.ObjectId(o.user.tenantId);
    const mk = (n, extra) => Grievance.create({
      tenantId: tid, ticketId: `GRV-${year}-8${String(n).padStart(3, '0')}`, year, seq: 8000 + n, submittedBy: w.id, kind: 'feedback', category: 'general_feedback', subject: 'SECRET-FB-SUBJECT',
      description: 'SECRET-FB-WORDS', concerns: 'none', sensitive: false, status: 'submitted', ...extra,
    });
    const t0 = new Date(Date.now() - 100 * 3_600_000);
    await mk(1, { createdAt: t0, thread: [{ authorId: h.id, by: 'officer', kind: 'reply', text: 'SECRET-REPLY', at: new Date(t0.getTime() + 2 * 3_600_000) }], status: 'resolved', resolution: { text: 'SECRET-RESOLUTION', at: new Date(t0.getTime() + 10 * 3_600_000) } });
    await mk(2, { createdAt: t0, thread: [{ authorId: h.id, by: 'officer', kind: 'reply', text: 'SECRET-REPLY', at: new Date(t0.getTime() + 4 * 3_600_000) }], status: 'in_review' });
    await mk(3, { category: 'it_infrastructure' });
    const r = ok(await get(h, '/hrms/reports/feedback'));
    const gen = r.rows.find((x) => x.categoryKey === 'general_feedback');
    expect(gen).toMatchObject({ total: 2, resolved: 1, in_review: 1, replied: 2, avgFirstReplyHours: 3, avgResolutionHours: 10 });
    expect(r.rows.find((x) => x.categoryKey === 'it_infrastructure')).toMatchObject({ total: 1, submitted: 1, replied: 0, avgFirstReplyHours: null });
    expect(r.rows.find((x) => x.categoryKey === 'improvement_suggestion').total).toBe(0);
    expect(r.totals).toMatchObject({ total: 3, replied: 2, resolved: 1, avgFirstReplyHours: 3, avgResolutionHours: 10 });
    const body = JSON.stringify(r);
    expect(body).not.toMatch(/SECRET-/);
    expect(body).not.toContain(w.email);
    expect(ok(await get(h, '/hrms/reports/feedback', { status: 'resolved' })).totals.total).toBe(1);
    const file = await csv(h, '/hrms/reports/feedback/export');
    expect(file.body).not.toMatch(/SECRET-/);
  });
});

describe('grievances: only what the caller may read, and never a name or a word', () => {
  let G; // its own company: the Super Admin, two HR people, employees
  const plant = (by, extra = {}) => {
    const seq = nextSeq();
    return Grievance.create({
      tenantId: G.tid, ticketId: `GRV-${year}-7${String(seq).padStart(3, '0')}`, year, seq: 7000 + seq, submittedBy: by.id, kind: 'complaint', category: 'workplace_complaint',
      subject: `SECRET-SUBJECT-${seq}`, description: `SECRET-WORDS-${seq}`, concerns: 'none', sensitive: false, status: 'submitted', ...extra,
    });
  };
  const ids = async (who, query) => ok(await get(who, '/hrms/reports/grievances', { limit: 100, ...query })).rows.map((r) => r.ticketId).sort();
  beforeAll(async () => {
    const o = await newOrg('Tickets');
    await setOrgPlan(o, 'enterprise');
    G = { o, tid: new mongoose.Types.ObjectId(o.user.tenantId), admin: { ...o, id: o.user.id }, hr: await addMember(o, 'hr'), hr2: await addMember(o, 'hr'), w1: await addMember(o, 'sales_executive'), w2: await addMember(o, 'sales_executive') };
    const old = new Date(Date.now() - 45 * 864e5);
    G.t = {
      plain: await plant(G.w1, { priority: 'high', assignedTo: G.hr.id, createdAt: old, lastActivityAt: old }),
      harass: await plant(G.w1, { category: 'harassment', sensitive: true, status: 'in_review' }),
      assigned: await plant(G.w2, { category: 'confidential_grievance', sensitive: true, assignedTo: G.hr2.id, status: 'in_review' }),
      aboutHr: await plant(G.w1, { concerns: 'hr', sensitive: true, category: 'management_concern', reopenRequests: [{ reason: 'Not settled', from: 'closed', status: 'pending' }], status: 'reopen_requested' }),
      aboutAdmin: await plant(G.w2, { concerns: 'super_admin', sensitive: true, category: 'management_concern' }),
      hrOwn: await plant(G.hr, { priority: 'urgent' }),
      closed: await plant(G.w2, { status: 'closed', closedAt: new Date() }),
    };
  });
  const T = (...keys) => keys.map((k) => G.t[k].ticketId).sort();

  it('each officer sees exactly the tickets the inbox lets them read: an HR person named in a complaint does not see it, the submitter does not see their own', async () => {
    expect(await ids(G.hr)).toEqual(T('plain', 'aboutAdmin', 'closed'));
    expect(await ids(G.hr2)).toEqual(T('plain', 'assigned', 'aboutAdmin', 'hrOwn', 'closed')); // an HR person's own complaint is an ordinary ticket to the other HR officers
    expect(await ids(G.admin)).toEqual(T('plain', 'harass', 'assigned', 'aboutHr', 'hrOwn', 'closed'));
    // The same as each one's own inbox list.
    for (const who of [G.hr, G.hr2, G.admin]) {
      const inbox = ok(await get(who, '/hrms/grievances', { limit: 100 })).items.map((t) => t.ticketId).sort();
      expect(await ids(who)).toEqual(inbox);
    }
    const r = ok(await get(G.hr, '/hrms/reports/grievances'));
    expect(r.totals.tickets).toBe(3);
    expect(r.totals.byCategory.reduce((n, c) => n + c.count, 0)).toBe(3);
    expect(r.totals.byCategory.find((c) => c.key === 'management_concern').count).toBe(1); // only the one about the Super Admin
    // The ticket about HR is in no count, no total and no file an HR person gets.
    expect(JSON.stringify(r)).not.toContain(G.t.aboutHr.ticketId);
    const file = await csv(G.hr, '/hrms/reports/grievances/export');
    expect(file.body).not.toContain(G.t.aboutHr.ticketId);
    expect(file.body).not.toContain(G.t.hrOwn.ticketId);
    expect(file.headers['x-row-count']).toBe('3');
  });

  it('the escalation contact reads the tickets about HR; the Super Admin does not read the ones about the Super Admin', async () => {
    ok(await api.put(`${V}/hrms/grievances/settings`).set(G.admin.auth).send({ escalationUserId: G.hr2.id }));
    expect(await ids(G.hr2)).toEqual(T('plain', 'assigned', 'aboutHr', 'aboutAdmin', 'hrOwn', 'closed'));
    expect(await ids(G.hr)).toEqual(T('plain', 'aboutAdmin', 'closed'));
    expect(await ids(G.admin)).not.toContain(G.t.aboutAdmin.ticketId);
    ok(await api.put(`${V}/hrms/grievances/settings`).set(G.admin.auth).send({ escalationUserId: null }));
  });

  it('counts by category, status, priority, age, unassigned and reopen requests; no name, subject or word anywhere', async () => {
    const r = ok(await get(G.admin, '/hrms/reports/grievances', { limit: 100 }));
    expect(r.totals).toMatchObject({ tickets: 6, open: 5, unassigned: 3, reopenRequestsWaiting: 1 });
    expect(r.totals.byStatus.find((s) => s.key === 'closed').count).toBe(1);
    expect(r.totals.byPriority.find((p) => p.key === 'high').count).toBe(1);
    expect(r.totals.byPriority.find((p) => p.key === 'urgent').count).toBe(1);
    expect(r.totals.byAge.find((a) => a.key === 'days_31_90').count).toBe(1);
    expect(r.totals.byAge.find((a) => a.key === 'days_0_7').count).toBe(4);
    const row = r.rows.find((x) => x.ticketId === G.t.plain.ticketId);
    expect(row).toMatchObject({ assigned: true, ageDays: 45, priority: 'high', reopenRequests: 0, pendingReopen: false });
    expect(r.rows.find((x) => x.ticketId === G.t.aboutHr.ticketId)).toMatchObject({ pendingReopen: true, reopenRequests: 1 });
    expect((await ids(G.admin, { unassigned: 'true' }))).toHaveLength(3); // open and not given to an officer: harass, aboutHr, hrOwn (closed is excluded)
    expect(await ids(G.admin, { reopen: 'true' })).toEqual(T('aboutHr'));
    expect(await ids(G.admin, { age: 'days_31_90' })).toEqual(T('plain'));
    expect(await ids(G.admin, { priority: 'urgent' })).toEqual(T('hrOwn'));
    expect(await ids(G.admin, { category: 'harassment' })).toEqual(T('harass'));
    expect(await ids(G.admin, { status: 'closed' })).toEqual(T('closed'));
    const body = JSON.stringify(r);
    for (const who of [G.w1, G.w2, G.hr, G.hr2]) { expect(body).not.toContain(who.email); }
    expect(body).not.toMatch(/SECRET-/);
    const file = await csv(G.admin, '/hrms/reports/grievances/export');
    expect(file.body).not.toMatch(/SECRET-/);
    for (const who of [G.w1, G.w2, G.hr, G.hr2]) expect(file.body).not.toContain(who.email);
    expect(cellsOf(file.body)[0]).toEqual(expect.arrayContaining(['Ticket', 'Category', 'Status', 'Priority']));
  });

  it('the export of tickets is recorded without a count (a count would tell readers who may not read the same tickets that some exist)', async () => {
    await csv(G.hr, '/hrms/reports/grievances/export', { category: 'workplace_complaint' });
    const row = await AuditLog.findOne({ tenantId: G.tid, action: 'hrms.report.export', userId: G.hr.id }).sort({ createdAt: -1 }).setOptions(X).lean();
    expect(row.changes).toMatchObject({ report: 'grievances', filters: { category: 'workplace_complaint' }, truncated: false });
    expect(row.changes.rows).toBeUndefined();
    expect(JSON.stringify(row)).not.toMatch(/SECRET-/);
  });
});

describe('the exit reports: resignations, clearance and settlements', () => {
  let c1, c2, c3, ownCase, s1, s2, s3;
  beforeAll(async () => {
    // e1 is serving notice and is overdue; e3 (North) is only recorded; the HR caller's own case is open too.
    c1 = await plantCase(e1, { lastDay: ymd(-3), confirmedLastDay: ymd(-3), proposedLastDay: ymd(-3), resignationDate: ymd(-40) });
    c2 = await plantCase(e3, { status: 'recorded', confirmedLastDay: null, lastDay: ymd(10), proposedLastDay: ymd(10), reasonCategory: 'family', noticePeriodDays: 15 });
    c3 = await plantCase(e2, { status: 'completed', open: false, lastDay: ymd(-90), confirmedLastDay: ymd(-90), proposedLastDay: ymd(-90), resignationDate: ymd(-120) });
    ownCase = await plantCase(hr, { lastDay: ymd(5), confirmedLastDay: ymd(5), proposedLastDay: ymd(5) });
    // Clearance rows: two pending items of e1's case are in the hands of hr2, and the expense claims are cleared.
    await ExitClearanceItem.create([
      { tenantId, resignationId: c1._id, key: 'access_revoked', approverUserId: hr2.id, status: 'pending' },
      { tenantId, resignationId: c1._id, key: 'financial_clearance', approverUserId: hr2.id, status: 'pending' },
      { tenantId, resignationId: c1._id, key: 'pending_expense_claims', approverUserId: hr.id, status: 'cleared', completedAt: new Date() },
      { tenantId, resignationId: ownCase._id, key: 'access_revoked', approverUserId: hr2.id, status: 'pending' },
    ]);
    // Settlements: the amounts are typed into the lines; the stored totals are deliberately wrong (the report adds up the lines).
    s1 = await plantSettlement(c1, e1, [line('earning', 'salary', 5_000_000), line('earning', 'incentive', 50_000), line('deduction', 'statutory', 400_000), line('deduction', 'advance', 100_000)], { status: 'approved', totals: { earningsPaise: 1, deductionsPaise: 2, netPaise: 3 } });
    s2 = await plantSettlement(c2, e3, [line('earning', 'salary', 3_000_000), line('deduction', 'other', 3_500_000)], {
      status: 'paid', payment: { reference: 'UTR-RPT-1', referenceKey: 'utrrpt1', date: ymd(-1), mode: 'bank', netPaise: -500_000, direction: 'from_employee', financeState: 'not_needed', recordedBy: hr.id, recordedAt: new Date() },
    });
    s3 = await plantSettlement(ownCase, hr, [line('earning', 'salary', 7_000_000)], { status: 'draft' });
  });

  it('resignations: state, dates, notice days and overdue, without the reason text; the caller never sees their own case', async () => {
    const r = ok(await get(hr, '/hrms/reports/resignations', { limit: 100 }));
    const by = Object.fromEntries(r.rows.map((x) => [x.caseNo, x]));
    expect(Object.keys(by).sort()).toEqual([c1.caseNo, c2.caseNo, c3.caseNo].sort());
    expect(by[c1.caseNo]).toMatchObject({ employee: 'Anita Rao', status: 'Approved, serving notice', lastWorkingDay: ymd(-3), noticeDays: 30, overdue: true, noticeState: 'overdue', daysLeft: -3, reason: 'Better opportunity' });
    expect(by[c2.caseNo]).toMatchObject({ overdue: false, daysLeft: 10, noticeDays: 15, reason: 'Family reasons', noticeState: 'serving' });
    expect(by[c3.caseNo]).toMatchObject({ overdue: false, noticeState: 'completed', daysLeft: null });
    expect(r.totals).toMatchObject({ cases: 3, open: 2, overdue: 1 });
    expect(r.totals.averageNoticeDays).toBe(Math.round(((30 + 15 + 30) / 3) * 10) / 10);
    expect(r.totals.byStatus.find((s) => s.key === 'completed').count).toBe(1);
    expect(JSON.stringify(r)).not.toContain(ownCase.caseNo);
    // The Super Admin has nobody above them and reads their own; everyone else's case is the same.
    expect(ok(await get(admin, '/hrms/reports/resignations', { limit: 100 })).rows).toHaveLength(4);
    const narrow = ok(await get(hr, '/hrms/reports/resignations', { overdue: 'true' }));
    expect(narrow.rows.map((x) => x.caseNo)).toEqual([c1.caseNo]);
    expect(ok(await get(hr, '/hrms/reports/resignations', { status: 'recorded' })).rows.map((x) => x.caseNo)).toEqual([c2.caseNo]);
    expect(ok(await get(hr, '/hrms/reports/resignations', { from: ymd(-50), to: ymd(-30) })).rows.map((x) => x.caseNo)).toEqual([c1.caseNo]);
    const file = await csv(hr, '/hrms/reports/resignations/export');
    expect(file.body).not.toContain(ownCase.caseNo);
    expect(file.headers['x-row-count']).toBe('3');
  });

  it('a person held to one branch sees that branch only, whatever branch they ask for', async () => {
    expect((await get(branchHr, '/hrms/reports')).status).toBe(200);
    const r = ok(await get(branchHr, '/hrms/reports/resignations', { branchId: NOBODY }));
    expect(r.rows.map((x) => x.caseNo)).toEqual([c2.caseNo]);
    expect(r.filters.branchId).toBe(northId);
    expect(r.totals.cases).toBe(1);
    expect(ok(await get(hr, '/hrms/reports/resignations', { branchId: northId })).rows.map((x) => x.caseNo)).toEqual([c2.caseNo]);
    const docs = ok(await get(branchHr, '/hrms/reports/employee_documents', { limit: 100 }));
    expect(docs.rows.length).toBeGreaterThan(0);
    for (const row of docs.rows) expect(row.branch).toBe('North');
    const s = ok(await get(branchHr, '/hrms/reports/settlements', { limit: 100 }));
    expect(s.rows.map((x) => x.settlementNo)).toEqual([s2.settlementNo]);
    expect((await csv(branchHr, '/hrms/reports/resignations/export')).headers['x-row-count']).toBe('1');
  });

  it('exit clearance: the pending items per case and per responsible approver, counted like the clearance list', async () => {
    const list = ok(await get(hr, '/hrms/exits/clearance', { limit: 100 }));
    const r = ok(await get(hr, '/hrms/reports/exit_clearance', { limit: 100 }));
    expect(r.totals.pendingItems).toBe(list.counts.pending);
    expect(r.totals.openCases).toBe(list.counts.cases);
    const mine = r.rows.find((x) => x.caseNo === c1.caseNo);
    expect(mine.pendingItems).toContain('Software and account access revoked');
    expect(mine.pendingItems).not.toContain('Pending expense claims'); // cleared
    expect(mine.pending + mine.done).toBe(mine.of);
    expect(r.rows.map((x) => x.caseNo)).not.toContain(ownCase.caseNo);
    const by = ok(await get(hr, '/hrms/reports/exit_clearance', { by: 'approver', limit: 100 }));
    const hr2Row = by.rows.find((x) => x.approverId === hr2.id);
    expect(hr2Row).toMatchObject({ pendingItems: 2, cases: 1, earliestLastDay: c1.lastDay });
    expect(by.columns.map((c) => c.key)).toContain('approver');
    expect(by.rows.find((x) => x.approverId === null).approver).toBe('No approver set');
    expect(by.totals.byApprover.reduce((n, a) => n + a.pendingItems, 0)).toBe(r.totals.pendingItems);
    const one = ok(await get(hr, '/hrms/reports/exit_clearance', { item: 'access_revoked' }));
    expect(one.totals.pendingItems).toBe(one.totals.byItem.find((i) => i.key === 'access_revoked').pending);
    expect(ok(await get(hr, '/hrms/reports/exit_clearance', { approverId: hr2.id })).totals.pendingItems).toBe(2);
    // The Super Admin reads the HR person's own case too.
    expect(ok(await get(admin, '/hrms/reports/exit_clearance', { limit: 100 })).rows.map((x) => x.caseNo)).toContain(ownCase.caseNo);
  });

  it('settlements: the sums come from the lines, paid and unpaid are counted apart, and the caller\'s own settlement is not there', async () => {
    const r = ok(await get(hr, '/hrms/reports/settlements', { limit: 100 }));
    const by = Object.fromEntries(r.rows.map((x) => [x.settlementNo, x]));
    expect(Object.keys(by).sort()).toEqual([s1.settlementNo, s2.settlementNo].sort());
    const t1 = totalsOf(s1.lines);
    expect(t1).toEqual({ earningsPaise: 5_050_000, deductionsPaise: 500_000, netPaise: 4_550_000 });
    expect(by[s1.settlementNo]).toMatchObject({ finalSalary: 50_000, earnings: 50_500, deductions: 5_000, net: 45_500, direction: 'to employee', paid: false, status: 'Approved, waiting for payment', employee: 'Anita Rao' });
    expect(by[s2.settlementNo]).toMatchObject({ finalSalary: 30_000, net: -5_000, direction: 'from employee', paid: true, paymentDate: ymd(-1), paymentMode: 'Bank transfer', finance: 'not needed' });
    expect(r.totals).toMatchObject({
      settlements: 2, paid: 1, unpaid: 1, cancelled: 0, earningsPaise: 8_050_000, deductionsPaise: 4_000_000, netPaise: 4_050_000, finalSalaryPaise: 8_000_000, paidNetPaise: -500_000, unpaidNetPaise: 4_550_000,
    });
    expect(r.totals.finance.find((f) => f.key === 'not_needed').count).toBe(1);
    expect(r.notes.join(' ')).toMatch(/does not collect or recover/);
    expect(JSON.stringify(r)).not.toContain(s3.settlementNo);
    expect(ok(await get(hr, '/hrms/reports/settlements', { paid: 'paid' })).rows.map((x) => x.settlementNo)).toEqual([s2.settlementNo]);
    expect(ok(await get(hr, '/hrms/reports/settlements', { paid: 'unpaid' })).rows.map((x) => x.settlementNo)).toEqual([s1.settlementNo]);
    expect(ok(await get(hr, '/hrms/reports/settlements', { paid: 'paid', status: 'approved' })).rows).toEqual([]);
    expect(ok(await get(hr, '/hrms/reports/settlements', { finance: 'not_needed' })).rows.map((x) => x.settlementNo)).toEqual([s2.settlementNo]);
    expect(ok(await get(admin, '/hrms/reports/settlements', { limit: 100 })).rows.map((x) => x.settlementNo)).toContain(s3.settlementNo);
    const file = await csv(hr, '/hrms/reports/settlements/export');
    expect(file.body).not.toContain(s3.settlementNo);
    const cells = cellsOf(file.body);
    const head = cells[0];
    const netIndex = head.indexOf('Net (Rs)');
    expect(cells.find((row) => row[0] === s2.settlementNo)[netIndex]).toBe('-5000'); // a number, never taken for a formula
  });

  it('looking at the settlement report is recorded first, with ids and the page, never an amount', async () => {
    await get(hr, '/hrms/reports/settlements', { status: 'approved' });
    const row = await AuditLog.findOne({ tenantId, action: 'hrms.report.view', userId: hr.id }).sort({ createdAt: -1 }).setOptions(X).lean();
    expect(row.changes).toMatchObject({ report: 'settlements', filters: { status: 'approved' }, page: 1 });
    expect(JSON.stringify(row)).not.toMatch(/5000000|50000|4550000|Anita/);
    vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('audit down'));
    const refused = await get(hr, '/hrms/reports/settlements');
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(refused.body)).not.toMatch(/Anita|S[E]T-/);
  });

  it('a leaver\'s own audit rows are hidden from them, so the report rows about their own exit leave no trace for them either', async () => {
    await get(admin, '/hrms/reports/settlements');
    const hist = ok(await get(hr, '/hrms/audit', { limit: 100 })).items;
    expect(JSON.stringify(hist)).not.toContain(s3.settlementNo);
  });
});

describe('the asset reports', () => {
  let a1, a2, a3, a4, a5, a6, a7, unreturned;
  let wE1; // the assignment of a1
  beforeAll(async () => {
    a1 = await plantAsset({ name: 'Anita laptop', status: 'assigned', assignedTo: e1.id, condition: 'good', warrantyExpiry: ymd(20), purchaseDate: ymd(-365), purchaseValuePaise: 10_000_000 });
    a2 = await plantAsset({ name: 'North phone', category: 'mobile', status: 'assigned', assignedTo: e3.id, condition: 'fair', branchId: northId, warrantyExpiry: ymd(400) });
    a3 = await plantAsset({ name: 'Lost tablet', status: 'missing', lastAssignedTo: e1.id, missingAt: new Date(), purchaseValuePaise: 2_500_000 });
    a4 = await plantAsset({ name: 'Broken screen', status: 'available', condition: 'damaged', lastAssignedTo: e3.id, warrantyExpiry: ymd(-5) });
    a5 = await plantAsset({ name: 'Old PC', category: 'desktop', status: 'retired', retiredAt: new Date() });
    a6 = await plantAsset({ name: 'Spare laptop', status: 'available', warrantyExpiry: ymd(-30) });
    a7 = await plantAsset({ name: 'Leaving laptop', status: 'assigned', assignedTo: e2.id });
    wE1 = await AssetAssignment.create({ tenantId, assetId: a1._id, assetTag: a1.assetTag, userId: e1.id, assignedOn: ymd(-60), conditionOut: 'good', expectedReturn: ymd(-2), status: 'active', open: true });
    await AssetAssignment.create({ tenantId, assetId: a2._id, assetTag: a2.assetTag, userId: e3.id, assignedOn: ymd(-10), conditionOut: 'fair', status: 'return_pending', open: true, acknowledgedAt: new Date() });
    unreturned = await AssetAssignment.create({ tenantId, assetId: a7._id, assetTag: a7.assetTag, userId: e2.id, assignedOn: ymd(-30), conditionOut: 'good', status: 'active', open: true });
    // A returned assignment with an accessory that was not given back.
    const a8 = await plantAsset({ name: 'Returned laptop', status: 'available' });
    await AssetAssignment.create({
      tenantId, assetId: a8._id, assetTag: a8.assetTag, userId: e1.id, assignedOn: ymd(-200), conditionOut: 'good', status: 'closed', open: false, closedReason: 'returned',
      return: { conditionIn: 'good', missing: ['charger'], outcome: 'available', recordedAt: new Date() },
    });
    // Each of the three holders has an open resignation (one is enough; the exit reports above may have made them already).
    for (const emp of [e1, e2, e3]) {
      if (!(await Resignation.exists({ tenantId, userId: emp.id, open: true }).setOptions(X))) await plantCase(emp, { lastDay: ymd(7), confirmedLastDay: ymd(7), proposedLastDay: ymd(7) });
    }
  });

  it('asset inventory: status, condition, holder and warranty from the register; retired assets only when asked for', async () => {
    const r = ok(await get(hr, '/hrms/reports/asset_inventory', { limit: 100 }));
    const by = Object.fromEntries(r.rows.map((x) => [x.tag, x]));
    expect(Object.keys(by)).not.toContain(a5.assetTag);
    expect(by[a1.assetTag]).toMatchObject({ holder: 'Anita Rao', status: 'Assigned', condition: 'Good', warranty: 'expiring', warrantyDaysLeft: 20, category: 'Laptop' });
    expect(by[a4.assetTag]).toMatchObject({ condition: 'Damaged', warranty: 'expired', holder: '' });
    expect(by[a2.assetTag].branch).toBe('North');
    expect(r.totals.assets).toBe(r.rows.length);
    expect(r.totals.byStatus.find((s) => s.key === 'assigned').count).toBe(3);
    expect(r.totals.held).toBe(3);
    expect(r.totals.warranty.expired).toBe(2);
    expect(ok(await get(hr, '/hrms/reports/asset_inventory', { status: 'retired' })).rows.map((x) => x.tag)).toEqual([a5.assetTag]);
    expect(ok(await get(hr, '/hrms/reports/asset_inventory', { condition: 'damaged' })).rows.map((x) => x.tag)).toEqual([a4.assetTag]);
    expect(ok(await get(hr, '/hrms/reports/asset_inventory', { category: 'mobile' })).rows.map((x) => x.tag)).toEqual([a2.assetTag]);
    expect(ok(await get(branchHr, '/hrms/reports/asset_inventory', { limit: 100 })).rows.map((x) => x.tag)).toEqual([a2.assetTag]);
    expect(ok(await get(hr, '/hrms/reports/asset_inventory', { held: 'false', limit: 100 })).rows.every((x) => x.holder === '')).toBe(true);
  });

  it('employee assets: who holds what, since when, and what is overdue or not yet acknowledged', async () => {
    const r = ok(await get(hr, '/hrms/reports/employee_assets', { limit: 100 }));
    const by = Object.fromEntries(r.rows.map((x) => [x.tag, x]));
    expect(by[a1.assetTag]).toMatchObject({ employee: 'Anita Rao', since: ymd(-60), expectedReturn: ymd(-2), overdue: true, acknowledged: false, state: 'With the employee' });
    expect(by[a2.assetTag]).toMatchObject({ employee: 'Kiran North', state: 'Return waiting for approval', acknowledged: true });
    expect(r.totals).toMatchObject({ assets: 3, overdue: 1, returnWaitingApproval: 1 });
    expect(r.totals.notAcknowledged).toBe(2);
    expect(ok(await get(hr, '/hrms/reports/employee_assets', { overdue: 'true' })).rows.map((x) => x.tag)).toEqual([a1.assetTag]);
    expect(ok(await get(hr, '/hrms/reports/employee_assets', { category: 'mobile' })).rows.map((x) => x.tag)).toEqual([a2.assetTag]);
    expect(ok(await get(branchHr, '/hrms/reports/employee_assets')).rows.map((x) => x.tag)).toEqual([a2.assetTag]);
    expect(wE1).toBeTruthy();
  });

  it('damage report: damaged, missing, accessories not returned and unreturned by someone leaving, for information only', async () => {
    const r = ok(await get(hr, '/hrms/reports/asset_damage', { limit: 100 }));
    const kinds = Object.fromEntries(r.totals.byKind.map((k) => [k.key, k.count]));
    // Everyone who holds an asset and has an open resignation (Anita, Kiran and the leaving e2) still has it on their name.
    expect(kinds).toEqual({ damaged: 1, missing: 1, accessories_missing: 1, unreturned: 3 });
    const lost = r.rows.find((x) => x.kindKey === 'missing');
    expect(lost).toMatchObject({ tag: a3.assetTag, holder: 'Anita Rao', purchaseValue: 25_000 });
    expect(r.rows.find((x) => x.kindKey === 'accessories_missing').detail).toContain('charger');
    expect(r.rows.filter((x) => x.kindKey === 'unreturned').map((x) => x.tag).sort()).toEqual([a1.assetTag, a2.assetTag, a7.assetTag].sort());
    expect(r.rows.find((x) => x.tag === a7.assetTag && x.kindKey === 'unreturned').detail).toMatch(/leaving/);
    expect(r.notes.join(' ')).toMatch(/never an amount to recover/);
    expect(r.report.notice).toMatch(/never an amount to recover/);
    const file = await csv(hr, '/hrms/reports/asset_damage/export');
    expect(cellsOf(file.body)[0].join('|')).toMatch(/information only: not an amount to recover/);
    expect(ok(await get(hr, '/hrms/reports/asset_damage', { kind: 'missing' })).rows.map((x) => x.tag)).toEqual([a3.assetTag]);
    expect(unreturned).toBeTruthy();
  });

  it('warranty: ending within the window and already ended, soonest first', async () => {
    const r = ok(await get(hr, '/hrms/reports/asset_warranty', { limit: 100 }));
    expect(r.rows.map((x) => x.tag)).toEqual([a6.assetTag, a4.assetTag, a1.assetTag]);
    expect(r.rows.map((x) => x.state)).toEqual(['ended', 'ended', 'ending']);
    expect(r.totals).toMatchObject({ assets: 3, expiring: 1, expired: 2 });
    expect(ok(await get(hr, '/hrms/reports/asset_warranty', { state: 'expired' })).rows.map((x) => x.tag)).toEqual([a6.assetTag, a4.assetTag]);
    expect(ok(await get(hr, '/hrms/reports/asset_warranty', { state: 'expiring', within: 10 })).rows).toEqual([]);
    expect(ok(await get(hr, '/hrms/reports/asset_warranty', { state: 'expiring', within: 30 })).rows.map((x) => x.tag)).toEqual([a1.assetTag]);
  });

  it('book value is an estimate and says so in its title, its headings and the name of its file; it matches a hand calculation', async () => {
    const r = ok(await get(hr, '/hrms/reports/asset_book_value', { limit: 100 }));
    expect(r.report).toMatchObject({ estimate: true });
    expect(r.report.title).toMatch(/Estimate/);
    // 10,000,000 paise bought a year ago, 5% salvage, a 4 year life: 9,500,000 x 365/1460 = 2,375,000 used; 7,625,000 left.
    const row = r.rows.find((x) => x.tag === a1.assetTag);
    expect(row).toMatchObject({ purchaseValue: 100_000, depreciation: 23_750, bookValue: 76_250, usefulLifeYears: 4, salvagePercent: 5, basis: '' });
    expect(r.rows.find((x) => x.tag === a6.assetTag)).toMatchObject({ bookValue: null, basis: 'No purchase value is recorded' });
    expect(r.totals).toMatchObject({ estimate: true, estimated: 1, bookValuePaise: 7_625_000, purchasePaise: 10_000_000, depreciationPaise: 2_375_000 });
    expect(r.columns.map((c) => c.label).filter((l) => /Estimate/.test(l))).toHaveLength(2);
    const file = await csv(hr, '/hrms/reports/asset_book_value/export');
    expect(file.headers['content-disposition']).toMatch(/hr-report-asset-book-value-ESTIMATE-\d{4}-\d{2}-\d{2}\.csv/);
    const head = cellsOf(file.body)[0];
    expect(head).toEqual(expect.arrayContaining(['Book value (Estimate, Rs)', 'Depreciation so far (Estimate, Rs)']));
    expect(cellsOf(file.body).find((x) => x[0] === a1.assetTag)[head.indexOf('Book value (Estimate, Rs)')]).toBe('76250');
  });
});

describe('the CSV export: formulas, headers, the row cap and the audit entry that comes first', () => {
  it('a cell that starts with = + - @ tab or CR is neutralised, and the file has the byte-order mark and the headers', async () => {
    const names = { '=HYPERLINK("http://evil.example","x")': 'E-eq', '+1+1': 'E-plus', '-2+3': 'E-minus', '@SUM(A1)': 'E-at', '\tTabbed': 'E-tab', '\rReturn': 'E-cr' };
    const people = [];
    for (const [name, tag] of Object.entries(names)) {
      const p = await person(tag);
      await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(p.id) }, { $set: { name } }); // the driver directly: the model would trim the tab away
      people.push({ p, name });
      await plantCase(p, { status: 'recorded', confirmedLastDay: null });
    }
    const file = await csv(hr, '/hrms/reports/resignations/export', { status: 'recorded' });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename="hr-report-resignations-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(file.headers['cache-control']).toMatch(/no-store/);
    expect(file.headers['x-truncated']).toBe('false');
    expect(Number(file.headers['x-row-count'])).toBeGreaterThanOrEqual(6);
    expect(file.body.charCodeAt(0)).toBe(0xfeff);
    const cells = cellsOf(file.body);
    const col = cells[0].indexOf('Employee');
    const written = cells.slice(1).map((r) => r[col]);
    for (const { name } of people) expect(written, name).toContain(`'${name}`);
    for (const c of written) expect(/^[=+\-@\t\r]/.test(c), c).toBe(false);
    // No cell of the whole file starts with a formula character.
    for (const row of cells.slice(1)) for (const c of row) if (c !== '') expect(/^[=+@\t\r]/.test(c), c).toBe(false);
  });

  it('the export is recorded BEFORE the file is given: if it cannot be recorded, nothing is sent (503)', async () => {
    const before = await AuditLog.countDocuments({ tenantId, action: 'hrms.report.export' }).setOptions(X);
    const res = await csv(hr, '/hrms/reports/asset_inventory/export', { category: 'laptop' });
    expect(res.status).toBe(200);
    const row = await AuditLog.findOne({ tenantId, action: 'hrms.report.export', userId: hr.id }).sort({ createdAt: -1 }).setOptions(X).lean();
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.report.export' }).setOptions(X)).toBe(before + 1);
    expect(row).toMatchObject({ entity: 'HrReport', changes: { report: 'asset_inventory', filters: { category: 'laptop' }, truncated: false, rows: Number(res.headers['x-row-count']) } });
    expect(JSON.stringify(row)).not.toMatch(/Anita|Laptop 1/);
    vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('audit down'));
    for (const key of ['asset_inventory', 'resignations', 'settlements', 'grievances', 'employee_documents']) {
      const refused = await csv(hr, `/hrms/reports/${key}/export`);
      expect(refused.status, key).toBe(503);
      expect(refused.headers['content-type']).not.toMatch(/text\/csv/);
      expect(JSON.stringify(refused.body)).not.toMatch(/Anita|AST-T/);
    }
  });

  it('the row cap cuts a long report and says so in X-Truncated and X-Row-Count; the audit entry records it', async () => {
    const was = REPORT_LIMITS.exportRows;
    REPORT_LIMITS.exportRows = 2;
    try {
      const res = await csv(hr, '/hrms/reports/resignations/export');
      expect(res.status).toBe(200);
      expect(res.headers['x-truncated']).toBe('true');
      expect(res.headers['x-row-count']).toBe('2');
      expect(cellsOf(res.body)).toHaveLength(3); // the headings and two rows
      const row = await AuditLog.findOne({ tenantId, action: 'hrms.report.export', userId: hr.id }).sort({ createdAt: -1 }).setOptions(X).lean();
      // The exit reports carry no count in their entry (the leaver's own case is in another person's count and not in theirs: hrms-reports-review.test.js).
      expect(row.changes).toMatchObject({ report: 'resignations', truncated: true });
      expect(row.changes).not.toHaveProperty('rows');
      const assets = await csv(hr, '/hrms/reports/asset_inventory/export');
      expect(assets.headers['x-row-count']).toBe('2');
      const assetRow = await AuditLog.findOne({ tenantId, action: 'hrms.report.export', userId: hr.id }).sort({ createdAt: -1 }).setOptions(X).lean();
      expect(assetRow.changes).toMatchObject({ report: 'asset_inventory', rows: 2, truncated: true });
    } finally { REPORT_LIMITS.exportRows = was; }
    expect(was).toBe(5000);
  });

  it('a page of the report never holds more than 100 rows, whatever was asked', async () => {
    expect((await get(hr, '/hrms/reports/resignations', { limit: 1000 })).status).toBe(422);
    expect(ok(await get(hr, '/hrms/reports/resignations', { limit: 100 })).rows.length).toBeLessThanOrEqual(100);
    expect(ok(await get(hr, '/hrms/reports/resignations', { limit: 1 })).rows).toHaveLength(1);
    expect(ok(await get(hr, '/hrms/reports/resignations', { page: 2, limit: 1 })).rows).toHaveLength(1);
  });
});

describe('odd filters never cause a 5xx', () => {
  const NUL = String.fromCharCode(0);
  const odd = [
    { from: '2027-13-45' }, { from: 'yesterday' }, { to: '2027-02-30' }, { from: '2027-05-01', to: '2027-04-01' }, { from: `2027-01-01${NUL}` }, { branchId: 'zzz' }, { branchId: NOBODY },
    { status: NUL }, { status: 'x'.repeat(500) }, { category: '../../etc/passwd' }, { announcementId: 'not-an-id' }, { announcementId: `${NOBODY}${NUL}` }, { approverId: '{"$ne":null}' },
    { within: '-1' }, { within: '99999999999' }, { within: 'abc' }, { page: '0' }, { page: '-3' }, { page: '1e9' }, { page: '100000', limit: '100' }, { limit: '999999999' }, { limit: 'NaN' },
    { overdue: 'maybe' }, { age: 'ancient' }, { by: 'everyone' }, { item: 'nope' }, { who: '__proto__' }, { state: '$where' }, { kind: 'a'.repeat(41) }, { 'x[y]': 'z' }, { status: ['a', 'b'] },
  ];
  it('every report answers a fuzzed query with a 2xx or a 4xx', async () => {
    for (const { key } of REPORTS) {
      for (const q of odd) {
        const a = await get(hr, `/hrms/reports/${key}`, q);
        expect(a.status, `${key} ${JSON.stringify(q)}`).toBeLessThan(500);
        const b = await csv(hr, `/hrms/reports/${key}/export`, q);
        expect(b.status, `export ${key} ${JSON.stringify(q)}`).toBeLessThan(500);
      }
    }
    expect((await get(hr, '/hrms/reports/resignations', { from: '2027-13-45' })).status).toBe(422);
    expect((await get(hr, '/hrms/reports/resignations', { status: NUL })).status).toBe(422);
    expect((await get(hr, '/hrms/reports/resignations', { page: '0' })).status).toBe(422);
  }, 240000);

  it('a key that is not a report, with odd characters, is a 404', async () => {
    for (const key of ['%00', 'a'.repeat(300), '..%2f..', 'constructor', 'toString']) expect((await get(hr, `/hrms/reports/${key}`)).status, key).toBe(404);
  });
});
