import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Role, Tenant, AuditLog, FileObject } from '../src/models/index.js';
import { Announcement, AnnouncementReceipt, AnnouncementComment, CompanyEvent, EventResponse } from '../src/modules/hrms/models.js';
import { openConfidentialFile, sendConfidential } from '../src/modules/hrms/confidential.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { signedUrl } from '../src/utils/fileUrl.js';
import router from '../src/routes/index.js';

useTestApp();

/**
 * Who may do what in the HRMS (docs/HRMS_PLAN.md, the access rule): HR and the Super Admin run it; every
 * other employee has the employee pages only; vendors, distributors, dealers and other companies have nothing.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const me = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data;
const upload = (who, { purpose, type = 'image/png', name = 'pic.png', data = PNG }) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const NOBODY = '507f1f77bcf86cd799439011';

/** Every HRMS route: who it is for. 'manage' is hrms.manage (HR and the Super Admin); 'self' is hrms.self (every employee). */
const ROUTES = [
  ['GET', '/hrms/overview', 'manage'],
  ['GET', '/hrms/audit', 'manage'],
  ['GET', '/hrms/announcements', 'manage'],
  ['POST', '/hrms/announcements', 'manage'],
  ['GET', '/hrms/announcements/:id', 'manage'],
  ['PATCH', '/hrms/announcements/:id', 'manage'],
  ['DELETE', '/hrms/announcements/:id', 'manage'],
  ['POST', '/hrms/announcements/:id/publish', 'manage'],
  ['POST', '/hrms/announcements/:id/unschedule', 'manage'],
  ['POST', '/hrms/announcements/:id/archive', 'manage'],
  ['POST', '/hrms/announcements/:id/restore', 'manage'],
  ['GET', '/hrms/announcements/:id/tracking', 'manage'],
  ['POST', '/hrms/announcements/:id/remind', 'manage'],
  ['GET', '/hrms/announcements/:id/comments', 'manage'],
  ['DELETE', '/hrms/announcements/:id/comments/:commentId', 'manage'],
  ['GET', '/hrms/events', 'manage'],
  ['POST', '/hrms/events', 'manage'],
  ['GET', '/hrms/events/:id', 'manage'],
  ['PATCH', '/hrms/events/:id', 'manage'],
  ['DELETE', '/hrms/events/:id', 'manage'],
  ['POST', '/hrms/events/:id/publish', 'manage'],
  ['POST', '/hrms/events/:id/unschedule', 'manage'],
  ['POST', '/hrms/events/:id/cancel', 'manage'],
  ['POST', '/hrms/events/:id/archive', 'manage'],
  ['POST', '/hrms/events/:id/restore', 'manage'],
  ['GET', '/hrms/events/:id/invitees', 'manage'],
  ['PUT', '/hrms/events/:id/attendance', 'manage'],
  ['POST', '/hrms/events/:id/photos', 'manage'],
  ['DELETE', '/hrms/events/:id/photos/:fileId', 'manage'],
  ['GET', '/hrms/my/updates', 'self'],
  ['GET', '/hrms/my/updates/:id', 'self'],
  ['POST', '/hrms/my/updates/:id/acknowledge', 'self'],
  ['GET', '/hrms/my/updates/:id/comments', 'self'],
  ['POST', '/hrms/my/updates/:id/comments', 'self'],
  ['DELETE', '/hrms/my/updates/:id/comments/:commentId', 'self'],
  ['GET', '/hrms/my/events', 'self'],
  ['GET', '/hrms/my/events/:id', 'self'],
  ['PUT', '/hrms/my/events/:id/rsvp', 'self'],
  ['GET', '/hrms/my/feedback', 'self'],
  ['POST', '/hrms/my/feedback', 'self'],
  ['GET', '/hrms/my/feedback/:id', 'self'],
  ['POST', '/hrms/my/feedback/:id/reply', 'self'],
  ['POST', '/hrms/my/feedback/:id/acknowledge', 'self'],
  ['POST', '/hrms/my/feedback/:id/reopen-request', 'self'],
  ['GET', '/hrms/my/feedback/:id/files/:fileId', 'self'],
  ['GET', '/hrms/grievances', 'manage'],
  ['GET', '/hrms/grievances/export', 'manage'],
  ['GET', '/hrms/grievances/settings', 'manage'],
  ['PUT', '/hrms/grievances/settings', 'manage'],
  ['GET', '/hrms/grievances/:id', 'manage'],
  ['PATCH', '/hrms/grievances/:id', 'manage'],
  ['POST', '/hrms/grievances/:id/assign', 'manage'],
  ['POST', '/hrms/grievances/:id/status', 'manage'],
  ['POST', '/hrms/grievances/:id/reply', 'manage'],
  ['POST', '/hrms/grievances/:id/note', 'manage'],
  ['POST', '/hrms/grievances/:id/resolve', 'manage'],
  ['POST', '/hrms/grievances/:id/close', 'manage'],
  ['POST', '/hrms/grievances/:id/reopen/decide', 'manage'],
  ['GET', '/hrms/grievances/:id/files/:fileId', 'manage'],
  // Employee documents, letter templates, payslip files and the employee directory (phase H3): HR and the Super Admin only.
  ['GET', '/hrms/documents', 'manage'],
  ['GET', '/hrms/documents/missing', 'manage'],
  ['POST', '/hrms/documents/generate', 'manage'],
  ['POST', '/hrms/documents', 'manage'],
  ['GET', '/hrms/documents/:id', 'manage'],
  ['PATCH', '/hrms/documents/:id', 'manage'],
  ['POST', '/hrms/documents/:id/regenerate', 'manage'],
  ['POST', '/hrms/documents/:id/versions', 'manage'],
  ['POST', '/hrms/documents/:id/approve', 'manage'],
  ['POST', '/hrms/documents/:id/release', 'manage'],
  ['POST', '/hrms/documents/:id/revoke', 'manage'],
  ['GET', '/hrms/documents/:id/open', 'manage'],
  ['GET', '/hrms/documents/:id/access-log', 'manage'],
  ['GET', '/hrms/templates', 'manage'],
  ['POST', '/hrms/templates', 'manage'],
  ['POST', '/hrms/templates/defaults', 'manage'],
  ['GET', '/hrms/templates/:id', 'manage'],
  ['PATCH', '/hrms/templates/:id', 'manage'],
  ['POST', '/hrms/templates/:id/approve', 'manage'],
  ['GET', '/hrms/letters/settings', 'manage'],
  ['PUT', '/hrms/letters/settings', 'manage'],
  ['POST', '/hrms/payslips/generate', 'manage'],
  ['GET', '/hrms/payslips', 'manage'],
  ['GET', '/hrms/employees', 'manage'],
  ['GET', '/hrms/employees/:id', 'manage'],
  ['PATCH', '/hrms/employees/:id/profile', 'manage'],
  ['GET', '/hrms/employees/:id/documents', 'manage'],
  // Company assets (phase H6): HR and the Super Admin only. An employee has no asset page.
  ['GET', '/hrms/assets', 'manage'],
  ['POST', '/hrms/assets', 'manage'],
  ['GET', '/hrms/assets/dashboard', 'manage'],
  ['GET', '/hrms/assets/condition-report', 'manage'],
  ['GET', '/hrms/assets/warranty', 'manage'],
  ['GET', '/hrms/assets/replacement-plan', 'manage'],
  ['GET', '/hrms/assets/book-value', 'manage'],
  ['GET', '/hrms/assets/settings', 'manage'],
  ['PUT', '/hrms/assets/settings', 'manage'],
  ['GET', '/hrms/assets/reconcile', 'manage'],
  ['GET', '/hrms/assets/audits', 'manage'],
  ['POST', '/hrms/assets/audits', 'manage'],
  ['GET', '/hrms/assets/audits/:id', 'manage'],
  ['PUT', '/hrms/assets/audits/:id/lines', 'manage'],
  ['POST', '/hrms/assets/audits/:id/close', 'manage'],
  ['GET', '/hrms/assets/assignments', 'manage'],
  ['GET', '/hrms/assets/assignments/:id', 'manage'],
  ['POST', '/hrms/assets/assignments/:id/acknowledge', 'manage'],
  ['POST', '/hrms/assets/assignments/:id/handover', 'manage'],
  ['GET', '/hrms/assets/assignments/:id/handover', 'manage'],
  ['POST', '/hrms/assets/assignments/:id/return', 'manage'],
  ['POST', '/hrms/assets/assignments/:id/approve-return', 'manage'],
  ['POST', '/hrms/assets/assignments/:id/reject-return', 'manage'],
  ['GET', '/hrms/assets/repairs', 'manage'],
  ['GET', '/hrms/assets/repairs/:id', 'manage'],
  ['POST', '/hrms/assets/repairs/:id/start', 'manage'],
  ['POST', '/hrms/assets/repairs/:id/replacement', 'manage'],
  ['POST', '/hrms/assets/repairs/:id/complete', 'manage'],
  ['POST', '/hrms/assets/repairs/:id/cancel', 'manage'],
  ['GET', '/hrms/assets/:id', 'manage'],
  ['PATCH', '/hrms/assets/:id', 'manage'],
  ['GET', '/hrms/assets/:id/history', 'manage'],
  ['POST', '/hrms/assets/:id/assign', 'manage'],
  ['POST', '/hrms/assets/:id/repairs', 'manage'],
  ['POST', '/hrms/assets/:id/status', 'manage'],
  ['POST', '/hrms/assets/:id/photos', 'manage'],
  ['DELETE', '/hrms/assets/:id/photos/:fileId', 'manage'],
  ['GET', '/hrms/assets/:id/files/:fileId', 'manage'],
  ['GET', '/hrms/employees/:id/assets', 'manage'],
  // Resignation, notice, exit clearance, handover, exit interview, letters and closing (phase H4): HR and the Super Admin only. The employee whose exit it is has no page.
  ['GET', '/hrms/exits/notice', 'manage'],
  ['GET', '/hrms/exits/clearance', 'manage'],
  ['GET', '/hrms/exits/interviews', 'manage'],
  ['GET', '/hrms/exits/settings', 'manage'],
  ['PUT', '/hrms/exits/settings', 'manage'],
  ['GET', '/hrms/exits', 'manage'],
  ['POST', '/hrms/exits', 'manage'],
  ['GET', '/hrms/exits/:id', 'manage'],
  ['PATCH', '/hrms/exits/:id', 'manage'],
  ['POST', '/hrms/exits/:id/review', 'manage'],
  ['POST', '/hrms/exits/:id/approve', 'manage'],
  ['POST', '/hrms/exits/:id/notes', 'manage'],
  ['POST', '/hrms/exits/:id/waive-notice', 'manage'],
  ['POST', '/hrms/exits/:id/withdraw', 'manage'],
  ['PUT', '/hrms/exits/:id/clearance/:key', 'manage'],
  ['GET', '/hrms/exits/:id/handover', 'manage'],
  ['POST', '/hrms/exits/:id/handover/reassign', 'manage'],
  ['GET', '/hrms/exits/:id/interview', 'manage'],
  ['PUT', '/hrms/exits/:id/interview', 'manage'],
  ['POST', '/hrms/exits/:id/interview/schedule', 'manage'],
  ['POST', '/hrms/exits/:id/letters', 'manage'],
  ['POST', '/hrms/exits/:id/complete', 'manage'],
  ['POST', '/hrms/exits/:id/files', 'manage'],
  ['GET', '/hrms/exits/:id/files/:fileId', 'manage'],
  ['GET', '/hrms/settlements/settings', 'manage'],
  ['PUT', '/hrms/settlements/settings', 'manage'],
  ['GET', '/hrms/settlements', 'manage'],
  ['POST', '/hrms/exits/:id/settlement', 'manage'],
  ['GET', '/hrms/settlements/:id', 'manage'],
  ['PUT', '/hrms/settlements/:id/lines', 'manage'],
  ['POST', '/hrms/settlements/:id/recalculate', 'manage'],
  ['POST', '/hrms/settlements/:id/verify', 'manage'],
  ['POST', '/hrms/settlements/:id/hr-approve', 'manage'],
  ['POST', '/hrms/settlements/:id/approve', 'manage'],
  ['POST', '/hrms/settlements/:id/payment', 'manage'],
  ['POST', '/hrms/settlements/:id/finance', 'manage'],
  ['POST', '/hrms/settlements/:id/statement', 'manage'],
  ['GET', '/hrms/settlements/:id/statement/open', 'manage'],
  ['POST', '/hrms/settlements/:id/cancel', 'manage'],
  // Phase H7: the HR reports and their CSV, and the policy library with its settings overview.
  ['GET', '/hrms/reports', 'manage'],
  ['GET', '/hrms/reports/:key', 'manage'],
  ['GET', '/hrms/reports/:key/export', 'manage'],
  ['GET', '/hrms/policies/settings', 'manage'],
  ['GET', '/hrms/policies', 'manage'],
  ['POST', '/hrms/policies', 'manage'],
  ['GET', '/hrms/policies/:id', 'manage'],
  ['PATCH', '/hrms/policies/:id', 'manage'],
  ['POST', '/hrms/policies/:id/versions', 'manage'],
  ['POST', '/hrms/policies/:id/status', 'manage'],
  ['GET', '/hrms/policies/:id/versions/:n/file', 'manage'],
  ['GET', '/hrms/policies/:id/history', 'manage'],
  ['GET', '/hrms/access', 'manage'],
];
/** A valid body for the routes that read one before they look the record up (so a 404 means "not found", not "invalid"). */
const bodyFor = (method, path, ids) => {
  // Company assets (phase H6): a body each validator accepts, so another company's request ends in 404 and not 422. Registering, starting an audit and the settings stay empty: they must not create anything.
  if (path.startsWith('/hrms/assets/') && method !== 'GET') {
    const bodies = {
      '/hrms/assets/:id/assign': { userId: ids.person },
      '/hrms/assets/:id/status': { to: 'retired', note: 'Not needed any more' },
      '/hrms/assets/:id/repairs': { issue: 'The screen is cracked' },
      '/hrms/assets/assignments/:id/acknowledge': { stage: 'handover', note: 'Signed on paper' },
      '/hrms/assets/assignments/:id/return': { conditionIn: 'good', outcome: 'available' },
      '/hrms/assets/assignments/:id/reject-return': { reason: 'The inspection is wrong' },
      '/hrms/assets/repairs/:id/start': { provider: 'Service centre' },
      '/hrms/assets/repairs/:id/replacement': { assetId: NOBODY },
      '/hrms/assets/repairs/:id/complete': { conditionAfter: 'good' },
      '/hrms/assets/repairs/:id/cancel': { reason: 'It was not needed' },
      '/hrms/assets/audits/:id/lines': { marks: [{ assetId: NOBODY, result: 'found' }] },
    };
    if (bodies[path]) return bodies[path];
  }
  // Exits (phase H4): a body each validator accepts, so another company's request ends in 404 and not 422. Recording and the settings stay empty: they must not create or change anything.
  if (path.startsWith('/hrms/exits/') && method !== 'GET') {
    const bodies = {
      '/hrms/exits/:id/notes': { text: 'A note about the case' },
      '/hrms/exits/:id/waive-notice': { newLastDay: '2099-01-01', reason: 'Agreed with the management' },
      '/hrms/exits/:id/withdraw': { reason: 'They decided to stay' },
      '/hrms/exits/:id/clearance/:key': { status: 'waived', reason: 'Not needed for this person' },
      '/hrms/exits/:id/handover/reassign': { kind: 'leads', all: true, toUserId: ids.person },
      '/hrms/exits/:id/interview/schedule': { scheduledFor: '2099-01-01T10:00' },
      '/hrms/exits/:id/letters': { type: 'relieving_letter' },
      '/hrms/exits/:id/files': { fileIds: [NOBODY] },
    };
    if (bodies[path]) return bodies[path];
  }
  // Settlements (phase H5): a body each validator accepts, so another company's request ends in 404 and not 422. Starting one and the settings stay empty: they must not create or change anything.
  if (path.startsWith('/hrms/settlements/') && method !== 'GET') {
    const bodies = {
      '/hrms/settlements/:id/lines': { version: 1, ops: [{ op: 'remove', key: 'manual-none' }] },
      '/hrms/settlements/:id/verify': { step: 'attendanceSalary', version: 1 },
      '/hrms/settlements/:id/hr-approve': { version: 1 },
      '/hrms/settlements/:id/approve': { version: 1 },
      '/hrms/settlements/:id/payment': { reference: 'UTR0001', date: '2027-01-01', mode: 'bank', version: 1 },
      '/hrms/settlements/:id/cancel': { reason: 'Cancelled for the check' },
    };
    if (bodies[path]) return bodies[path];
  }
  // Policies (phase H7): a body each validator accepts, so another company's request ends in 404 and not 422. Creating one stays empty: it must not create anything.
  if (path.startsWith('/hrms/policies/') && method !== 'GET') {
    const bodies = {
      '/hrms/policies/:id': { rev: 0, summary: 'A summary for the check' },
      '/hrms/policies/:id/versions': { fileId: NOBODY },
      '/hrms/policies/:id/status': { to: 'retired', reason: 'Not needed any more' },
    };
    if (bodies[path]) return bodies[path];
  }
  if (path.endsWith('/comments') && method === 'POST') return { text: 'Hello' };
  if (path.endsWith('/attendance')) return { marks: [{ userId: ids.person, attended: true }] };
  if (path.endsWith('/photos') && method === 'POST') return { fileIds: [NOBODY] };
  if (path.endsWith('/rsvp')) return { response: 'attending' };
  // Feedback and complaints (phase H2): a valid body, so a 404 means the ticket is not there. Submitting and settings stay empty: they must not create anything or reach the Super Admin-only check.
  if (/\/my\/feedback\/:id\/reply$/.test(path) || /\/grievances\/:id\/(reply|note)$/.test(path)) return { text: 'A message about the ticket' };
  if (path.endsWith('/reopen-request')) return { reason: 'It is not settled yet' };
  if (path === '/hrms/grievances/:id' && method === 'PATCH') return { priority: 'high' };
  if (path.endsWith('/assign')) return { userId: null };
  if (path.endsWith('/status')) return { to: 'in_review' };
  if (path.endsWith('/resolve')) return { resolution: 'The matter is settled' };
  if (path.endsWith('/close')) return { reason: 'Closed for the check' };
  if (path.endsWith('/reopen/decide')) return { decision: 'approve' };
  // Employee documents (phase H3): a body the validator accepts, so another company's request ends in 404, not 422.
  if (path.endsWith('/versions')) return { fileId: NOBODY };
  if (path.endsWith('/revoke')) return { reason: 'Issued in error' };
  return {};
};
const call = (who, method, path, ids = { id: NOBODY, commentId: NOBODY, fileId: NOBODY, person: NOBODY }, body) => {
  const url = `${V}${path.replace(':id', ids.id).replace(':commentId', ids.commentId).replace(':fileId', ids.fileId).replace(':key', ids.key || 'work_handover')}`;
  const req = api[method.toLowerCase()](url);
  if (who) req.set(who.auth);
  return ['GET', 'DELETE'].includes(method) ? req : req.send(body ?? bodyFor(method, path, ids));
};

let org, admin, hr, mgr, sales, tech, staff, finance, granted, plain, likeHr, vendor, distributor, dealer, post, event, other, otherHr;

/** A vendor, distributor and dealer, each with a portal login that has accepted its invitation. */
async function partnerLogins(o) {
  const accept = async (link) => {
    const token = new URL(link).searchParams.get('token');
    return { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  };
  const v = ok(await api.post(`${V}/billing/vendors`).set(o.auth).send({ name: 'Access Vendor', phone: '9840077001' }), 201);
  const addV = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(o.auth).send({ name: 'Vendor Login', email: mail('vendor') }), 201);
  const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(o.auth).send({ name, phone, company: name }), 201);
  const make = async (kind, name, phone) => {
    const c = await customer(name, phone);
    const p = ok(await api.post(`${V}/partners/network`).set(o.auth).send({ customerId: c.id, kind }), 201);
    const add = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(o.auth).send({ name: `${name} Login`, email: mail(kind) }), 201);
    return accept(add.devInviteLink);
  };
  return { vendor: await accept(addV.devInviteLink), distributor: await make('distributor', 'Access Distributor', '9840077002'), dealer: await make('dealer', 'Access Dealer', '9840077003') };
}

/** A person with a role of their own (a custom role), signed in. */
async function memberOf(o, roleId, name) {
  const email = mail(name);
  const created = ok(await api.post(`${V}/users`).set(o.auth).send({ name, email, roleId, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: created.user.id, email, auth: bearer(login.accessToken), token: login.accessToken };
}

beforeAll(async () => {
  org = await newOrg('Access');
  await setOrgPlan(org, 'enterprise');
  admin = { ...org, id: org.user.id };
  const north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  hr = await addMember(org, 'hr');
  mgr = await addMember(org, 'branch_admin', { branchId: north });
  sales = await addMember(org, 'sales_executive');
  tech = await addMember(org, 'technician');
  staff = await addMember(org, 'staff');
  finance = await addMember(org, 'finance');
  granted = await addMember(org, 'sales_executive');
  // A personal grant of hrms.manage, given by the Super Admin.
  const base = ok(await api.get(`${V}/users/${granted.id}/features`).set(org.auth));
  ok(await api.put(`${V}/users/${granted.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'hrms.manage'] }));
  // Company roles: one that says it works like HR and one that does not.
  const likeHrRole = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Recruitment Desk', worksLike: 'hr' }), 201);
  const plainRole = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'attendance.mark'] }), 201);
  likeHr = await memberOf(org, likeHrRole.id, 'likehr');
  plain = await memberOf(org, plainRole.id, 'plainrole');
  ({ vendor, distributor, dealer } = await partnerLogins(org));
  post = ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Access check', body: 'A post to check access with.', category: 'circular', publish: 'now', ackRequired: true }), 201);
  event = ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Access event', startsAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), publish: 'now' }), 201);
  other = await newOrg('Neighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
});

describe('the routes and who they are for', () => {
  it('every registered HRMS route is on the list, and the list has no stale entry', () => {
    const registered = router.stack
      .filter((l) => l.route && typeof l.route.path === 'string' && l.route.path.startsWith('/hrms'))
      .flatMap((l) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
    expect(registered.length).toBeGreaterThanOrEqual(ROUTES.length);
    expect([...registered].sort()).toEqual(ROUTES.map(([m, p]) => `${m} ${p}`).sort());
    // Each is behind the permission it is listed under (the middleware declares it).
    for (const l of router.stack.filter((x) => x.route && typeof x.route.path === 'string' && x.route.path.startsWith('/hrms'))) {
      const [method] = Object.keys(l.route.methods);
      const want = ROUTES.find(([m, p]) => m === method.toUpperCase() && p === l.route.path)[2];
      const perms = l.route.stack.flatMap((s) => s.handle.permissions || []);
      expect(perms, `${method} ${l.route.path}`).toEqual([`hrms.${want}`]);
    }
  });

  it('HR and the Super Admin reach every route', async () => {
    for (const who of [hr, admin]) {
      for (const [method, path] of ROUTES) {
        const r = await call(who, method, path);
        expect([401, 402, 403], `${who.email} ${method} ${path} → ${r.status}`).not.toContain(r.status);
      }
    }
  });

  it('every other employee reaches the employee routes and gets 403 on each manage route', async () => {
    for (const who of [mgr, sales, tech, staff, finance]) {
      for (const [method, path, kind] of ROUTES) {
        const r = await call(who, method, path);
        if (kind === 'self') expect([401, 402, 403], `${who.email} ${method} ${path} → ${r.status}`).not.toContain(r.status);
        else {
          expect(r.status, `${who.email} ${method} ${path}`).toBe(403);
          expect(r.body.error.message).toMatch(/hrms\.manage/);
        }
      }
    }
    // Five people walk the whole route list one request after another (over 200 now that phase H7 is in): 30 s was too tight on a busy machine.
  }, 120_000);

  it('a Finance user (who holds payroll.manage) and a branch admin are not HR', async () => {
    expect((await me(finance)).permissions).toEqual(expect.arrayContaining(['payroll.manage', 'hrms.self']));
    expect((await me(finance)).permissions).not.toContain('hrms.manage');
    expect((await me(mgr)).permissions).not.toContain('hrms.manage');
    expect((await api.get(`${V}/hrms/overview`).set(finance.auth)).status).toBe(403);
    expect((await api.get(`${V}/hrms/audit`).set(mgr.auth)).status).toBe(403);
    expect((await api.get(`${V}/hrms/announcements`).set(finance.auth)).status).toBe(403);
    expect((await api.post(`${V}/hrms/announcements`).set(mgr.auth).send({ title: 'Mine', body: 'Not allowed.', category: 'circular', publish: 'now' })).status).toBe(403);
    expect((await api.post(`${V}/hrms/events`).set(mgr.auth).send({ name: 'Mine', startsAt: new Date(Date.now() + 864e5).toISOString() })).status).toBe(403);
  });

  it('a personal grant of hrms.manage does nothing; a company role carries it only when it works like HR', async () => {
    expect((await me(granted)).permissions).not.toContain('hrms.manage');
    expect((await me(granted)).permissions).toContain('hrms.self');
    for (const [method, path] of ROUTES.filter((r) => r[2] === 'manage')) expect((await call(granted, method, path)).status, `${method} ${path}`).toBe(403);
    // A role that does not work like HR drops it even when its checklist says so, and so does saving a built-in role with it.
    expect((await me(plain)).permissions).not.toContain('hrms.manage');
    expect((await api.get(`${V}/hrms/overview`).set(plain.auth)).status).toBe(403);
    const roles = ok(await api.get(`${V}/roles`).set(org.auth));
    const ba = roles.roles.find((r) => r.key === 'branch_admin');
    const saved = ok(await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: ba.id, permissions: [...ba.permissions, 'hrms.manage'] }] }));
    expect(saved.roles.find((r) => r.key === 'branch_admin').permissions).not.toContain('hrms.manage');
    expect((await api.get(`${V}/hrms/overview`).set(mgr.auth)).status).toBe(403);
    // One that works like HR is HR.
    expect((await me(likeHr)).permissions).toEqual(expect.arrayContaining(['hrms.manage', 'hrms.self']));
    for (const [method, path] of ROUTES.filter((r) => r[2] === 'manage')) {
      const r = await call(likeHr, method, path);
      expect([401, 402, 403], `${method} ${path}`).not.toContain(r.status);
    }
    // The checklist shows it locked to HR, and the employee permission with the features.
    const item = (key) => roles.catalog.items.find((i) => i.key === key);
    expect(item('hrms.manage')).toMatchObject({ group: 'Administration', only: ['hr'], onlyLabel: 'HR and Super Admin only', feature: 'attendance' });
    expect(item('hrms.self')).toMatchObject({ group: 'Features', feature: 'attendance' });
    expect(item('hrms.self').only).toBeUndefined();
  });

  it('the employee pages can be taken away from one person in Roles & features', async () => {
    const o = await newOrg('TakenAway');
    await setOrgPlan(o, 'enterprise');
    const w = await addMember(o, 'sales_executive');
    expect((await api.get(`${V}/hrms/my/updates`).set(w.auth)).status).toBe(200);
    const base = ok(await api.get(`${V}/users/${w.id}/features`).set(o.auth));
    ok(await api.put(`${V}/users/${w.id}/features`).set(o.auth).send({ permissions: base.effective.filter((p) => p !== 'hrms.self') }));
    for (const [method, path] of ROUTES) expect((await call(w, method, path)).status, `${method} ${path}`).toBe(403);
  });

  it('a vendor, a distributor and a dealer login are refused on every route, and so is a request with no sign-in', async () => {
    for (const [name, who] of Object.entries({ vendor, distributor, dealer })) {
      for (const [method, path] of ROUTES) {
        const r = await call(who, method, path);
        expect(r.status, `${name} ${method} ${path}`).toBe(403);
        expect(r.body.error.message, `${name} ${method} ${path}`).toMatch(/partner portal/i);
      }
    }
    for (const [method, path] of ROUTES) expect((await call(null, method, path)).status, `${method} ${path}`).toBe(401);
    // Four walks of the whole route list (three partner logins and nobody), over 800 requests one after another: 30 s was too tight on a busy machine.
  }, 120_000);

  it('an organization on a plan without attendance gets 402 on every route', async () => {
    const o = await newOrg('Starter');
    await setOrgPlan(o, 'starter');
    for (const [method, path] of ROUTES) expect((await call(o, method, path)).status, `${method} ${path}`).toBe(402);
  });

  it('another company finds nothing by id: 404 on every route that takes one', async () => {
    const ids = { id: post.id, commentId: NOBODY, fileId: NOBODY, person: sales.id };
    const eventIds = { ...ids, id: event.id };
    for (const who of [other, otherHr]) {
      for (const [method, path] of ROUTES.filter((r) => r[1].includes(':id'))) {
        const r = await call(who, method, path, path.includes('/events/') ? eventIds : ids);
        expect(r.status, `${method} ${path}`).toBe(404);
      }
    }
    // Its own HR, with the same permissions, does not see ours in a list or in the numbers either.
    expect(ok(await api.get(`${V}/hrms/announcements`).set(other.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/hrms/events`).set(other.auth)).items).toEqual([]);
    // Its HR audit trail holds its own record of having added its HR person (hrms.access.assign, phase H7: a person joined the HR lock), and nothing of ours.
    const theirs = ok(await api.get(`${V}/hrms/audit`).set(other.auth)).items;
    expect(theirs.map((x) => x.action)).toEqual(['hrms.access.assign']);
    expect(JSON.stringify(theirs)).not.toContain(post.id);
    expect(JSON.stringify(theirs)).not.toContain(event.id);
    expect(ok(await api.get(`${V}/hrms/overview`).set(other.auth)).announcements.published).toBe(0);
    expect(ok(await api.get(`${V}/hrms/my/updates`).set(other.auth)).items).toEqual([]);
    // Nothing of ours changed.
    expect((await Announcement.findById(post.id).setOptions(X).lean()).status).toBe('published');
    expect((await CompanyEvent.findById(event.id).setOptions(X).lean()).status).toBe('published');
  });

  it('an employee sees no draft, scheduled, archived, expired or other-audience post, and cannot reach the manage detail of one that is live', async () => {
    const make = async (extra) => ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Visibility', body: 'Who sees what.', category: 'circular', ...extra }), 201);
    const draft = await make({});
    const scheduled = await make({ publish: 'later', publishAt: new Date(Date.now() + 3_600_000).toISOString() });
    const archived = await make({ publish: 'now' });
    ok(await api.post(`${V}/hrms/announcements/${archived.id}/archive`).set(hr.auth).send());
    const expired = await make({ publish: 'now', expiresOn: new Date(Date.now() + 5.5 * 36e5 + 864e5).toISOString().slice(0, 10) });
    await Announcement.updateOne({ _id: expired.id }, { $set: { expiresOn: '2020-01-01' } }).setOptions(X);
    const elsewhere = await make({ publish: 'now', audience: { mode: 'people', userIds: [staff.id] } });
    const live = await make({ publish: 'now' });
    for (const who of [sales, tech, mgr, finance]) {
      const seen = ok(await api.get(`${V}/hrms/my/updates`).query({ limit: 100 }).set(who.auth)).items.map((p) => p.id);
      expect(seen, who.email).toContain(live.id);
      for (const hidden of [draft, scheduled, archived, expired, elsewhere]) {
        expect(seen, `${who.email} ${hidden.id}`).not.toContain(hidden.id);
        expect((await api.get(`${V}/hrms/my/updates/${hidden.id}`).set(who.auth)).status).toBe(404);
        expect((await api.post(`${V}/hrms/my/updates/${hidden.id}/acknowledge`).set(who.auth)).status).toBe(404);
        expect((await api.post(`${V}/hrms/my/updates/${hidden.id}/comments`).set(who.auth).send({ text: 'Hi' })).status).toBe(404);
      }
      expect((await api.get(`${V}/hrms/announcements/${live.id}`).set(who.auth)).status).toBe(403);
    }
    // The one addressed to Staff alone is theirs.
    expect(ok(await api.get(`${V}/hrms/my/updates/${elsewhere.id}`).set(staff.auth)).title).toBe('Visibility');
    // Events the same way: a draft, a scheduled and an archived event are not seen; neither is one for someone else.
    const ev = async (extra) => ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Event visibility', startsAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), ...extra }), 201);
    const eDraft = await ev({});
    const eLater = await ev({ publish: 'later', publishAt: new Date(Date.now() + 3_600_000).toISOString() });
    const eArchived = await ev({ publish: 'now' });
    ok(await api.post(`${V}/hrms/events/${eArchived.id}/archive`).set(hr.auth).send());
    const eOther = await ev({ publish: 'now', audience: { mode: 'people', userIds: [staff.id] } });
    for (const who of [sales, tech, mgr, finance]) {
      const seen = ok(await api.get(`${V}/hrms/my/events`).query({ limit: 100 }).set(who.auth)).items.map((e) => e.id);
      for (const hidden of [eDraft, eLater, eArchived, eOther]) {
        expect(seen, `${who.email} ${hidden.id}`).not.toContain(hidden.id);
        expect((await api.get(`${V}/hrms/my/events/${hidden.id}`).set(who.auth)).status).toBe(404);
        expect((await api.put(`${V}/hrms/my/events/${hidden.id}/rsvp`).set(who.auth).send({ response: 'attending' })).status).toBe(404);
      }
    }
    expect((await api.get(`${V}/hrms/my/events/${eOther.id}`).set(staff.auth)).status).toBe(200);
    expect(await AnnouncementReceipt.countDocuments({ announcementId: { $in: [draft.id, scheduled.id, archived.id, expired.id, elsewhere.id] }, userId: { $ne: staff.id } }).setOptions(X)).toBe(0);
    expect(await AnnouncementComment.countDocuments({ announcementId: { $in: [draft.id, scheduled.id, archived.id, expired.id, elsewhere.id] } }).setOptions(X)).toBe(0);
    expect(await EventResponse.countDocuments({ eventId: { $in: [eDraft.id, eLater.id, eArchived.id, eOther.id] }, userId: { $ne: staff.id } }).setOptions(X)).toBe(0);
  });
});

describe('the permissions and the upgrade', () => {
  it('a new organization has them: HR and the Super Admin manage, every role has the employee pages, the partner role nothing', async () => {
    const o = await newOrg('Fresh');
    await setOrgPlan(o, 'enterprise');
    await partnerLogins(o);
    const roles = await Role.find({ tenantId: o.user.tenantId }).setOptions(X).lean();
    for (const r of roles.filter((x) => x.key !== 'trade_partner')) expect(r.permissions, r.key).toContain('hrms.self');
    expect(roles.filter((r) => r.permissions.includes('hrms.manage')).map((r) => r.key).sort()).toEqual(['hr', 'tenant_admin']);
    const partner = roles.find((r) => r.key === 'trade_partner');
    expect(partner.permissions).toEqual([]);
    expect((await Tenant.findById(o.user.tenantId).setOptions(X).lean()).settings.permVersion).toBeGreaterThanOrEqual(18);
  });

  it('the upgrade gives HR and the Super Admin hrms.manage and every role hrms.self, once, and no partner role either', async () => {
    const o = await newOrg('Upgrade');
    await setOrgPlan(o, 'enterprise');
    const t = o.user.tenantId;
    await partnerLogins(o);
    const own = ok(await api.post(`${V}/roles`).set(o.auth).send({ name: 'Drivers', scope: 'own', permissions: ['attendance.mark'] }), 201);
    const likeHrRole = ok(await api.post(`${V}/roles`).set(o.auth).send({ name: 'People Desk', worksLike: 'hr' }), 201);
    // As it was before version 18: nobody had either.
    await Role.updateMany({ tenantId: t }, { $pull: { permissions: { $in: ['hrms.self', 'hrms.manage'] } } }).setOptions(X);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 17 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const all = await Role.find({ tenantId: t }).setOptions(X).lean();
    for (const r of all.filter((x) => x.key !== 'trade_partner')) expect(r.permissions, r.name).toContain('hrms.self');
    expect(all.filter((r) => r.permissions.includes('hrms.manage')).map((r) => r.key).sort()).toEqual(['hr', 'tenant_admin']);
    const partner = all.find((r) => r.key === 'trade_partner');
    expect(partner.permissions).toEqual([]);
    expect(all.find((r) => r._id.toString() === own.id).permissions).toContain('hrms.self');
    // A company role that works like HR is not given it by the upgrade (the Super Admin ticks it in Roles & features).
    expect(all.find((r) => r._id.toString() === likeHrRole.id).permissions).not.toContain('hrms.manage');
    expect((await Tenant.findById(t).setOptions(X).lean()).settings.permVersion).toBeGreaterThanOrEqual(18); // the current version (Old Data made it 19), not the one this upgrade was written for
    // Once only: a role the administrator takes it from later keeps it off.
    await Role.updateOne({ _id: own.id }, { $pull: { permissions: 'hrms.self' } }).setOptions(X);
    await upgradeTenantRoles();
    expect((await Role.findById(own.id).setOptions(X).lean()).permissions).not.toContain('hrms.self');
    // And what the upgrade gave works at once.
    const h = await addMember(o, 'hr');
    expect((await api.get(`${V}/hrms/overview`).set(h.auth)).status).toBe(200);
  });
});

describe('the confidential-file guard (purpose hr.*)', () => {
  it('a confidential file never carries a link, and opens only through its record', async () => {
    const up = ok(await upload(sales, { purpose: 'hr.grievance' }), 201);
    expect(up).toMatchObject({ purpose: 'hr.grievance', mime: 'image/png', url: null });
    // The one who uploaded it sees it (without a link) until it is put on a record; nobody else sees it at all.
    expect(ok(await api.get(`${V}/files/${up.id}`).set(sales.auth))).toMatchObject({ id: up.id, purpose: 'hr.grievance', url: null });
    // Until it is on a record nobody else is told it exists (404: ids are not confirmed), HR and the Super Admin included
    // (it used to be a 403 for them; an unattached file is its uploader's alone, tests/file-guards.test.js).
    for (const who of [tech, hr, admin]) {
      expect((await api.get(`${V}/files/${up.id}`).set(who.auth)).status, who.email).toBe(404);
      expect((await api.delete(`${V}/files/${up.id}`).set(who.auth)).status, who.email).toBe(404);
    }
    // Put on a record, it is closed to the uploader as well: HR and the Super Admin are sent to the record (403), an ordinary employee is told nothing exists.
    await FileObject.updateOne({ _id: up.id }, { $set: { ref: { kind: 'Grievance', id: new mongoose.Types.ObjectId() } } }).setOptions(X);
    expect((await api.get(`${V}/files/${up.id}`).set(tech.auth)).status).toBe(404);
    expect((await api.delete(`${V}/files/${up.id}`).set(tech.auth)).status).toBe(404);
    for (const who of [hr, admin]) {
      const r = await api.get(`${V}/files/${up.id}`).set(who.auth);
      expect(r.status, who.email).toBe(403);
      expect(r.body.error.message).toMatch(/HR record/);
      expect(JSON.stringify(r.body)).not.toMatch(/exp=|sig=/);
    }
    expect((await api.delete(`${V}/files/${up.id}`).set(admin.auth)).status).toBe(403);
    expect((await api.get(`${V}/files/${up.id}`).set(sales.auth)).status).toBe(403);
    expect((await api.delete(`${V}/files/${up.id}`).set(sales.auth)).status).toBe(403);
    // Another company's file is not found at all.
    expect((await api.get(`${V}/files/${up.id}`).set(other.auth)).status).toBe(404);
    // An ordinary file gets a link, for the one who uploaded it. It used to be for anyone in the company; that was the weakness
    // the file guards close (tests/file-guards.test.js): a colleague is told it is not found, and so is anyone for a purpose
    // that is not in the registry. (Company news files: only while the post or event they are on is the asker's to read.)
    const plain1 = ok(await upload(hr, { purpose: 'task.photo' }), 201);
    expect(plain1.url).toMatch(/\/files\/.+\/raw\?exp=\d+&sig=/);
    expect(ok(await api.get(`${V}/files/${plain1.id}`).set(hr.auth)).url).toMatch(/\/files\/.+\/raw\?exp=\d+&sig=/);
    expect((await api.get(`${V}/files/${plain1.id}`).set(tech.auth)).status).toBe(404);
  });

  it('who may upload one: HR and employees (for a complaint), never a partner login or a stranger', async () => {
    expect((await upload(hr, { purpose: 'hr.document' })).status).toBe(201);
    expect((await upload(admin, { purpose: 'hr.document' })).status).toBe(201);
    // An employee puts up a complaint's attachment (hr.grievance) and nothing else of HR's: only HR runs the other HR processes.
    expect((await upload(finance, { purpose: 'hr.grievance' })).status).toBe(201);
    for (const purpose of ['hr.complaint', 'hr.document', 'hr.doc', 'hr.asset', 'hr.exit']) expect((await upload(finance, { purpose })).status, purpose).toBe(403);
    for (const who of [vendor, distributor, dealer]) expect((await upload(who, { purpose: 'hr.grievance' })).status).toBe(403);
    expect((await api.post(`${V}/files`).field('purpose', 'hr.complaint').attach('file', PNG, { filename: 'a.png', contentType: 'image/png' })).status).toBe(401);
    // A person who has had the employee pages taken away cannot put HR files up.
    const o = await newOrg('NoSelf');
    await setOrgPlan(o, 'enterprise');
    const w = await addMember(o, 'sales_executive');
    const base = ok(await api.get(`${V}/users/${w.id}/features`).set(o.auth));
    ok(await api.put(`${V}/users/${w.id}/features`).set(o.auth).send({ permissions: base.effective.filter((p) => p !== 'hrms.self') }));
    expect((await upload(w, { purpose: 'hr.grievance' })).status).toBe(403);
    expect((await upload(w, { purpose: 'task.photo' })).status).toBe(201);
  });

  it('a long-lived link to a confidential file is refused wherever it came from; a short one works and is not cached', async () => {
    const up = ok(await upload(hr, { purpose: 'hr.document', name: 'offer.png' }), 201);
    const f = await FileObject.findById(up.id).setOptions(X);
    const raw = (url) => api.get(url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    // The 12-hour link every other file gets.
    const long = await raw(signedUrl(f));
    expect(long.status).toBe(403);
    expect(long.text ?? '').not.toMatch(/PNG/);
    // A few minutes: opens, never cached.
    const short = await raw(signedUrl(f, 4 * 60_000));
    expect(short.status).toBe(200);
    expect(short.headers['cache-control']).toBe('private, no-store');
    expect(short.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(short.body, PNG)).toBe(0);
    // Past its time, and tampered, it does not.
    expect((await raw(signedUrl(f, -1000))).status).toBe(403);
    // The first character of the signature is replaced by one that differs from it for certain. Replacing it with a fixed '0' left the link
    // unchanged now and then, whenever the signature already began with a 0 (it is base64url, so any of 64 characters, '-' and '_' too).
    const good = signedUrl(f, 4 * 60_000);
    const tampered = good.replace(/sig=(.)/, (_m, c) => `sig=${c === '0' ? '1' : '0'}`);
    expect(tampered).not.toBe(good);
    expect((await raw(tampered)).status).toBe(403);
    // An ordinary file keeps its long link and its cache.
    const plain2 = ok(await upload(hr, { purpose: 'news.attachment' }), 201);
    const normal = await raw(plain2.url);
    expect(normal.status).toBe(200);
    expect(normal.headers['cache-control']).toBe('private, max-age=3600');
  });

  it('the opener checks the permission, audits first, and gives a link that lasts five minutes', async () => {
    const up = ok(await upload(hr, { purpose: 'hr.document', name: 'agreement.png' }), 201);
    const hrCtx = await buildContext(hr.token);
    const salesCtx = await buildContext(sales.token);
    const asRequest = (ctx, fn) => tenantStore.run({ tenantId: ctx.tenantId }, fn);
    const open = (ctx, id, extra = {}) => asRequest(ctx, () => openConfidentialFile(ctx, id, { entity: 'EmployeeDocument', entityId: NOBODY, summary: 'Opened an agreement', action: 'hrms.document.open', ...extra }));

    // Someone who is not HR is refused, and nothing is written.
    await expect(open(salesCtx, up.id)).rejects.toMatchObject({ status: 403 });
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'hrms.document.open' }).setOptions(X)).toBe(0);

    const before = Date.now();
    const opened = await open(hrCtx, up.id);
    expect(opened).toMatchObject({ id: up.id, purpose: 'hr.document', name: 'agreement.png', expiresInSeconds: 300 });
    const exp = Number(new URL(opened.url, 'http://x').searchParams.get('exp')) * 1000;
    expect(exp).toBeGreaterThan(before);
    expect(exp - before).toBeLessThanOrEqual(5 * 60_000 + 1000);
    expect(new Date(opened.expiresAt).getTime() - before).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const bytes = await api.get(opened.url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(bytes.status).toBe(200);
    expect(Buffer.compare(bytes.body, PNG)).toBe(0);
    expect(bytes.headers['cache-control']).toBe('private, no-store');
    // Each look is audited: who, what, which file.
    const logs = await AuditLog.find({ tenantId: org.user.tenantId, action: 'hrms.document.open' }).setOptions(X).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ entity: 'EmployeeDocument', summary: 'Opened an agreement (agreement.png)' });
    expect(String(logs[0].userId)).toBe(hr.id);
    await open(hrCtx, up.id);
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'hrms.document.open' }).setOptions(X)).toBe(2);
    // The history shows it to HR.
    expect(ok(await api.get(`${V}/hrms/audit`).query({ action: 'hrms.document' }).set(hr.auth)).items).toHaveLength(2);

    // If the look cannot be recorded the file is not opened.
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    await expect(open(hrCtx, up.id)).rejects.toMatchObject({ status: 503, code: 'AUDIT_UNAVAILABLE' });
    spy.mockRestore();
    // Only confidential files, only this company's, only ones that still exist; the action must be an HR one.
    const news = ok(await upload(hr, { purpose: 'news.attachment' }), 201);
    await expect(open(hrCtx, news.id)).rejects.toMatchObject({ status: 400 });
    await expect(open(hrCtx, NOBODY)).rejects.toMatchObject({ status: 404 });
    const theirs = ok(await upload(other, { purpose: 'hr.document' }), 201);
    await expect(open(hrCtx, theirs.id)).rejects.toMatchObject({ status: 404 });
    await expect(open(hrCtx, up.id, { action: 'vendor.document.view' })).rejects.toThrow(/hrms/);
    await expect(open(hrCtx, up.id, { summary: '' })).rejects.toThrow(/summary/);
    await FileObject.updateOne({ _id: up.id }, { $set: { deletedAt: new Date() } }).setOptions(X);
    await expect(open(hrCtx, up.id)).rejects.toMatchObject({ status: 404 });
    // A route that sends it keeps it out of every cache.
    const headers = {};
    const res = { setHeader: (k, v) => { headers[k] = v; }, status() { return this; }, json(body) { headers.body = body; } };
    sendConfidential(res, { id: 'x' });
    expect(headers).toMatchObject({ 'Cache-Control': 'private, no-store', body: { data: { id: 'x' } } });
  });
});

describe('the HRMS models are closed to partner logins', () => {
  it('every model refuses a read or a write made for a trade partner', async () => {
    const tenantId = org.user.tenantId;
    const partner = { id: new mongoose.Types.ObjectId(), kind: 'vendor', vendorId: new mongoose.Types.ObjectId(), customerId: null, userId: new mongoose.Types.ObjectId() };
    // await inside the context: a Mongoose query only runs when awaited, and that must happen as the partner.
    const inPortal = (fn) => tenantStore.run({ tenantId, partner }, async () => await fn());
    for (const M of [Announcement, AnnouncementReceipt, AnnouncementComment, CompanyEvent, EventResponse]) {
      await expect(inPortal(() => M.find({ tenantId }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.countDocuments({ tenantId }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.updateMany({ tenantId }, { $set: { updatedAt: new Date() } }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.aggregate([{ $match: { tenantId } }]))).rejects.toThrow(/partner portal/);
    }
    await expect(inPortal(() => Announcement.create({ tenantId, title: 'x', body: 'y', category: 'circular' }))).rejects.toThrow(/partner portal/);
    // The same reads, as staff, work.
    expect(await tenantStore.run({ tenantId }, () => Announcement.countDocuments({ tenantId }))).toBeGreaterThan(0);
  });
});
