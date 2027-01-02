import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { unzipSync, strFromU8 } from 'fflate';
import env from '../src/config/env.js';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification, User, Session, Lead, Customer, Task, Counter } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { letterDate } from '../src/modules/hrms/documents-pdf.js';
import { Resignation, ExitClearanceItem, ExitInterview, ExitEvent } from '../src/modules/hrms/exit-models.js';
import { runExitAlerts } from '../src/modules/hrms/exit-jobs.js';
import { registerExitProvider, unregisterExitProvider } from '../src/modules/hrms/exit-registry.js';
import { seedExits } from '../src/modules/hrms/exit-seed.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * Phase H4 of the HRMS (docs/HRMS_PLAN.md): resignation, notice, exit clearance, handover, exit interview, relieving and
 * experience letters, and closing the person's account. HR and the Super Admin run all of it; nobody else, and no partner
 * login, reaches any of it. The employee whose exit it is sees nothing and is told nothing.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);

const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const upload = (who, { purpose = 'hr.exit', type = 'application/pdf', name = 'letter.pdf', data = PDF_BYTES } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });

let A; // the main company
let other, otherHr, vendor, finance, mgr, granted, plain, partnerUserId, auditor, keeper, northId;
let tenantId;
let leadNo = 7000;
const inTenant = (fn) => tenantStore.run({ tenantId }, fn);
const steps = (c) => Object.fromEntries(c.tracker.steps.map((s) => [s.key, s.state]));
const item = (c, key) => c.clearance.items.find((i) => i.key === key);
const caseOf = async (who, id) => ok(await get(who, `/hrms/exits/${id}`));
const auditRows = (id) => AuditLog.find({ tenantId, entity: 'Resignation', entityId: id }).sort({ createdAt: 1, _id: 1 }).setOptions(X).lean();
const told = (userId, type) => Notification.find({ tenantId, userId, ...(type ? { type } : {}) }).setOptions(X).lean();

/** A new employee of the main company (with a sign-in), optionally with the profile the letters need. */
async function newEmp({ role = 'sales_executive', letters = false, extra = {} } = {}) {
  const e = await addMember(A.org, role, { title: 'Sales Executive', ...extra });
  if (letters) ok(await patch(A.hr, `/hrms/employees/${e.id}/profile`, { employeeCode: `EMP-${e.id.slice(-6)}`, department: 'Sales', joinDate: ymd(-400) }));
  return e;
}
/** A resignation recorded by `who` (HR by default): given 2 days ago, last day in 28 days, so the notice is the company's 30 days. */
const mkCase = async (emp, body = {}, who = A.hr) => ok(await post(who, '/hrms/exits', {
  userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', ...body,
}), 201);
const review = (c, who = A.hr2, body) => post(who, `/hrms/exits/${c.id}/review`, body);
const approve = (c, body, who = A.admin) => post(who, `/hrms/exits/${c.id}/approve`, body);
/** Reviewed by the second HR person and approved by the Super Admin. */
async function approved(emp, body = {}, approveBody = {}) {
  const c = await mkCase(emp, body);
  ok(await review(c));
  return ok(await approve(c, approveBody));
}
const mark = (c, key, body, who = A.hr) => put(who, `/hrms/exits/${c.id}/clearance/${key}`, body);

/** CRM records held by a person, made directly (the handover counts what the database holds). */
const lead = (userId, extra = {}) => inTenant(() => Lead.create({ tenantId, leadNo: (leadNo += 1), firstName: 'Lead', lastName: `No${leadNo}`, assigneeId: userId, ownerId: userId, stage: 'New Enquiry', ...extra }));
const customer = (userId, extra = {}) => inTenant(() => Customer.create({ tenantId, name: `Customer ${(leadNo += 1)}`, ownerId: userId, ...extra }));
const todo = (userId, extra = {}) => inTenant(() => Task.create({ tenantId, title: `Call ${(leadNo += 1)}`, date: ymd(1), assigneeId: userId, ...extra }));

/** A laptop held by someone, through the asset routes. */
async function holdsLaptop(who, emp) {
  const serial = `LT-${crypto.randomBytes(4).toString('hex')}`;
  const asset = ok(await post(who, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial }), 201);
  const loan = ok(await post(who, `/hrms/assets/${asset.id}/assign`, { userId: emp.id }), 201);
  return { asset, loan, serial };
}
const giveBack = async (x) => {
  ok(await post(A.hr, `/hrms/assets/assignments/${x.loan.id}/return`, { conditionIn: 'good', outcome: 'available', serialSeen: x.serial, note: 'As inspected' }), 201);
  ok(await post(A.hr2, `/hrms/assets/assignments/${x.loan.id}/approve-return`, {}));
};

/** An approved case whose last working day is today with everything done and both letters released: ready to close. */
async function closable(emp = null) {
  const e = emp || await newEmp({ letters: true });
  const c = await mkCase(e, { resignationDate: ymd(-40), receivedOn: ymd(-40), proposedLastDay: ymd(0) });
  ok(await review(c));
  ok(await approve(c, {}));
  for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c, key, { status: 'cleared' }));
  ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
  for (const type of ['relieving_letter', 'experience_certificate']) {
    const made = ok(await post(A.hr, `/hrms/exits/${c.id}/letters`, { type }), 201);
    ok(await post(A.hr2, `/hrms/documents/${made.document.id}/approve`));
    ok(await post(A.hr, `/hrms/documents/${made.document.id}/release`, {}));
  }
  return { c, e };
}

beforeAll(async () => {
  const o = await newOrg('Exits');
  await setOrgPlan(o, 'enterprise');
  A = { org: o, admin: { ...o, id: o.user.id }, tenantId: o.user.tenantId };
  tenantId = new mongoose.Types.ObjectId(A.tenantId);
  A.hr = await addMember(o, 'hr');
  A.hr2 = await addMember(o, 'hr');
  northId = ok(await post(o, '/branches', { name: 'North' }), 201).id;
  mgr = await addMember(o, 'branch_admin', { branchId: northId });
  finance = await addMember(o, 'finance');
  granted = await addMember(o, 'sales_executive');
  const base = ok(await get(o, `/users/${granted.id}/features`));
  ok(await put(o, `/users/${granted.id}/features`, { permissions: [...base.effective, 'hrms.manage'] }));
  const plainRole = ok(await post(o, '/roles', { name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'payroll.manage'] }), 201);
  const email = `plain.${Date.now()}@example.com`;
  const created = ok(await post(o, '/users', { name: 'Plain Role', email, roleId: plainRole.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  plain = { id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` }, token: login.accessToken };
  auditor = await addMember(o, 'sales_executive');
  keeper = await addMember(o, 'sales_executive');
  for (const [who, perm] of [[auditor, 'audit.view'], [keeper, 'settings.manage']]) {
    const b = ok(await get(o, `/users/${who.id}/features`));
    ok(await put(o, `/users/${who.id}/features`, { permissions: [...b.effective, perm] }));
  }
  other = await newOrg('Neighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
  const v = ok(await post(o, '/billing/vendors', { name: 'Exit Vendor', phone: '9840077001' }), 201);
  const lg = ok(await post(o, `/partners/vendor/${v.id}/logins`, { name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
  const token = new URL(lg.devInviteLink).searchParams.get('token');
  vendor = { auth: { Authorization: `Bearer ${ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken}` } };
  partnerUserId = String((await User.findOne({ tenantId: A.tenantId, tradePartnerId: { $ne: null } }).setOptions(X).lean())._id);
  // The letters the closing needs: who signs, and the two default templates approved by a second person.
  ok(await put(A.hr, '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }));
  await post(A.hr, '/hrms/templates/defaults', {});
  const templates = ok(await get(A.hr, '/hrms/templates')).items;
  for (const t of templates.filter((x) => ['relieving_letter', 'experience_certificate'].includes(x.type) && x.status === 'draft')) ok(await post(A.hr2, `/hrms/templates/${t.id}/approve`));
}, 120000);

afterEach(() => { vi.restoreAllMocks(); unregisterExitProvider('settlement'); });

// =====================================================================================================
describe('who may use the exits area', () => {
  it('HR and the Super Admin work every route; everybody else gets 403, and nothing changes', async () => {
    const subject = await newEmp({ extra: { managerId: mgr.id } });
    const c = await mkCase(subject);
    const probes = [
      ['get', '/hrms/exits'], ['post', '/hrms/exits'], ['get', `/hrms/exits/${c.id}`], ['patch', `/hrms/exits/${c.id}`, { remarks: 'x y z' }],
      ['post', `/hrms/exits/${c.id}/review`], ['post', `/hrms/exits/${c.id}/approve`], ['post', `/hrms/exits/${c.id}/notes`, { text: 'A note' }],
      ['post', `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(3), reason: 'Agreed with them' }], ['post', `/hrms/exits/${c.id}/withdraw`, { reason: 'They stay' }],
      ['put', `/hrms/exits/${c.id}/clearance/access_revoked`, { status: 'cleared' }], ['get', `/hrms/exits/${c.id}/handover`],
      ['post', `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: mgr.id }], ['get', `/hrms/exits/${c.id}/interview`],
      ['put', `/hrms/exits/${c.id}/interview`, { reasonForLeaving: 'A reason' }], ['post', `/hrms/exits/${c.id}/interview/schedule`, { scheduledFor: ymd(3) }],
      ['post', `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' }], ['post', `/hrms/exits/${c.id}/complete`], ['post', `/hrms/exits/${c.id}/files`, { fileIds: [NOBODY] }],
      ['get', `/hrms/exits/${c.id}/files/${NOBODY}`], ['get', '/hrms/exits/notice'], ['get', '/hrms/exits/clearance'], ['get', '/hrms/exits/interviews'],
      ['get', '/hrms/exits/settings'], ['put', '/hrms/exits/settings', { noticeDays: 99 }],
    ];
    const before = { cases: await Resignation.countDocuments({ tenantId }).setOptions(X), events: await ExitEvent.countDocuments({ tenantId }).setOptions(X), case: await Resignation.findById(c.id).setOptions(X).lean() };
    const people = { 'the person themselves': subject, 'a branch admin': mgr, 'finance with payroll.manage': finance, 'a personal grant of hrms.manage': granted, 'a custom role listing hrms.manage': plain };
    for (const [label, who] of Object.entries(people)) {
      for (const [method, path, body] of probes) {
        const r = await (method === 'get' ? get(who, path) : api[method](`${V}${path}`).set(who.auth).send(body || {}));
        expect(r.status, `${label} ${method} ${path}`).toBe(403);
        expect(r.body.error.message).toMatch(/hrms\.manage/);
      }
    }
    expect(await Resignation.countDocuments({ tenantId }).setOptions(X)).toBe(before.cases);
    expect(await ExitEvent.countDocuments({ tenantId }).setOptions(X)).toBe(before.events);
    expect(await Resignation.findById(c.id).setOptions(X).lean()).toEqual(before.case);
    for (const who of [A.hr, A.admin]) {
      expect((await get(who, '/hrms/exits')).status).toBe(200);
      expect((await get(who, `/hrms/exits/${c.id}`)).status).toBe(200);
    }
  });

  it('a vendor login, a request with no sign-in and an end-customer token are refused', async () => {
    for (const [method, path] of [['get', '/hrms/exits'], ['post', '/hrms/exits'], ['get', `/hrms/exits/${NOBODY}`], ['get', '/hrms/exits/notice'], ['put', '/hrms/exits/settings']]) {
      const r = await api[method](`${V}${path}`).set(vendor.auth).send({});
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body.error.message).toMatch(/partner portal/i);
      expect((await api[method](`${V}${path}`).send({})).status).toBe(401);
    }
    const key = crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update('mangoflo:end-customer-pages').digest();
    const token = jwt.sign({ sub: partnerUserId, tid: String(A.tenantId), v: 0 }, key, { algorithm: 'HS256', audience: 'end-customer', expiresIn: '1h' });
    for (const path of ['/hrms/exits', `/hrms/exits/${NOBODY}`, '/hrms/exits/notice']) expect((await api.get(`${V}${path}`).set({ Authorization: `Bearer ${token}` })).status, path).toBe(401);
  });

  it('another company finds nothing of ours, in any route that takes a case, a list or a count', async () => {
    const c = await mkCase(await newEmp());
    for (const who of [otherHr, other]) {
      for (const [method, path, body] of [
        ['get', `/hrms/exits/${c.id}`], ['patch', `/hrms/exits/${c.id}`, { remarks: 'x y z' }], ['post', `/hrms/exits/${c.id}/review`], ['post', `/hrms/exits/${c.id}/approve`],
        ['post', `/hrms/exits/${c.id}/notes`, { text: 'A note' }], ['post', `/hrms/exits/${c.id}/withdraw`, { reason: 'Nope' }], ['put', `/hrms/exits/${c.id}/clearance/access_revoked`, { status: 'cleared' }],
        ['get', `/hrms/exits/${c.id}/handover`], ['post', `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: otherHr.id }], ['get', `/hrms/exits/${c.id}/interview`],
        ['put', `/hrms/exits/${c.id}/interview`, { reasonForLeaving: 'x y z' }], ['post', `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' }], ['post', `/hrms/exits/${c.id}/complete`],
        ['get', `/hrms/exits/${c.id}/files/${NOBODY}`],
      ]) {
        const r = await (method === 'get' ? get(who, path) : api[method](`${V}${path}`).set(who.auth).send(body || {}));
        expect(r.status, `${method} ${path}`).toBe(404);
      }
    }
    const list = ok(await get(otherHr, '/hrms/exits'));
    expect(list.items).toEqual([]);
    expect(list.counts.all).toBe(0);
    expect(ok(await get(otherHr, '/hrms/exits/notice')).items).toEqual([]);
    expect(ok(await get(otherHr, '/hrms/exits/clearance')).items).toEqual([]);
    expect(ok(await get(otherHr, '/hrms/exits/interviews')).items).toEqual([]);
    // Our employee is a stranger to their HR, and theirs to ours.
    const r = await post(otherHr, '/hrms/exits', { userId: (await newEmp()).id, resignationDate: ymd(-1), proposedLastDay: ymd(29), reasonCategory: 'health' });
    expect(r.status).toBe(404);
    expect((await post(A.hr, '/hrms/exits', { userId: otherHr.id, resignationDate: ymd(-1), proposedLastDay: ymd(29), reasonCategory: 'health' })).status).toBe(404);
    expect(ok(await get(otherHr, '/hrms/exits/settings')).noticeDays).toBe(30);
  });

  it('the person whose exit it is, their manager and every other employee see nothing and are told nothing', async () => {
    const t0 = new Date();
    const subject = await newEmp({ extra: { managerId: mgr.id } });
    const bystander = await newEmp();
    const c = await mkCase(subject);
    ok(await review(c));
    ok(await approve(c, {}));
    ok(await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: 'Kestrelnote about the conversation' }), 201);
    ok(await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(10), reason: 'Plovers flew early' }));
    // HR is told (not the one who did it); nobody else is.
    expect((await told(A.hr2.id, 'hrms.exit.new')).length).toBeGreaterThanOrEqual(1);
    expect((await told(A.admin.id, 'hrms.exit.review')).length).toBeGreaterThanOrEqual(1);
    for (const who of [subject, mgr, bystander, finance, granted, plain, keeper]) {
      const rows = await Notification.find({ tenantId, userId: who.id, createdAt: { $gte: t0 } }).setOptions(X).lean();
      expect(rows.filter((n) => /exit|resign|Kestrel|Plover/i.test(`${n.type} ${n.title} ${n.body} ${n.link}`)), who.id).toEqual([]);
    }
    // They have no page for it, and the audit readers they may hold do not show it.
    expect((await get(subject, `/hrms/exits/${c.id}`)).status).toBe(403);
    expect((await get(subject, '/hrms/my/updates')).status).toBe(200);
    expect(JSON.stringify((await get(subject, '/notifications')).body)).not.toMatch(/hrms\.exit|resign/i);
    const viewer = JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100 })));
    expect(viewer).not.toMatch(/hrms\.exit|Resignation|EXT-\d{4}/);
    const dash = JSON.stringify(ok(await get(finance, '/dashboard')).activity);
    expect(dash).not.toMatch(/hrms\.exit|Resignation|EXT-\d{4}/);
    expect(JSON.stringify(ok(await get(A.hr, '/hrms/audit', { limit: 100 })))).toMatch(/hrms\.exit/);
  });

  it('an HR person who is leaving does not find their own case, is not counted in it and is told nothing; the Super Admin sees it', async () => {
    const leaver = await addMember(A.org, 'hr');
    const t0 = new Date();
    const c = await mkCase(leaver);
    const own = await post(leaver, '/hrms/exits', { userId: leaver.id, resignationDate: ymd(-1), proposedLastDay: ymd(29), reasonCategory: 'health' });
    expect(own.status).toBe(403);
    expect((await get(leaver, `/hrms/exits/${c.id}`)).status).toBe(404);
    expect((await post(leaver, `/hrms/exits/${c.id}/review`)).status).toBe(404);
    expect((await get(leaver, `/hrms/exits/${c.id}/interview`)).status).toBe(404);
    expect(ok(await get(leaver, '/hrms/exits', { limit: 100 })).items.map((x) => x.id)).not.toContain(c.id);
    expect(ok(await get(leaver, '/hrms/exits/notice', { limit: 100 })).items.map((x) => x.id)).not.toContain(c.id);
    expect(ok(await get(A.hr, '/hrms/exits', { limit: 100 })).items.map((x) => x.id)).toContain(c.id);
    expect(ok(await get(A.admin, `/hrms/exits/${c.id}`)).caseNo).toBe(c.caseNo);
    ok(await review(c, A.hr2));
    expect((await Notification.find({ tenantId, userId: leaver.id, createdAt: { $gte: t0 }, type: /^hrms\.exit/ }).setOptions(X).lean())).toEqual([]);
    // Nobody reviews or approves their own step either: the recorder cannot review.
    const mine = await mkCase(await newEmp());
    const r = await review(mine, A.hr);
    expect(r.status).toBe(403);
    expect(r.body.error.message).toMatch(/other than the person who recorded/);
  });
});

// =====================================================================================================
describe('recording a resignation', () => {
  it('records a case with a number and the company notice (30 days until the company sets its own)', async () => {
    const settings = ok(await get(A.hr, '/hrms/exits/settings'));
    expect(settings).toMatchObject({ noticeDays: 30, own: { noticeDays: false }, defaults: { noticeDays: 30 } });
    expect(settings.items).toHaveLength(10);
    const e = await newEmp();
    const c = await mkCase(e, { reasonText: 'Moving to another city', remarks: 'Spoke to the team leader' });
    expect(c).toMatchObject({
      status: 'recorded', open: true, caseNo: expect.stringMatching(/^EXT-\d{4}-\d{4}$/), lastWorkingDay: ymd(28),
      reason: { category: 'better_opportunity', label: 'Better opportunity', text: 'Moving to another city' }, remarks: 'Spoke to the team leader',
      notice: { noticeDays: 30, defaultDays: 30, overridden: false, kind: 'proposed', confirmed: false, endsOn: ymd(28), shorterThanNotice: false, state: 'serving' },
      employee: { id: e.id }, recordedBy: { id: A.hr.id },
    });
    expect(c.notice.daysLeft).toBe(28);
    expect(steps(c)).toMatchObject({ recorded: 'done', review: 'current', approval: 'pending', settlement: 'pending' });
    expect(c.clearance.items).toHaveLength(10);
    const second = await mkCase(await newEmp());
    const seq = (x) => Number(x.caseNo.split('-')[2]);
    expect(seq(second)).toBe(seq(c) + 1);
    const row = await Resignation.findById(c.id).setOptions(X).lean();
    expect(row).toMatchObject({ userId: expect.anything(), open: true, noticePeriodDays: 30, sample: false });
    expect(await ExitClearanceItem.countDocuments({ tenantId, resignationId: c.id }).setOptions(X)).toBe(10);
    expect((await ExitEvent.find({ tenantId, resignationId: c.id }).setOptions(X).lean()).map((x) => x.type)).toEqual(['recorded']);
  });

  it('takes the notice days from the settings, lets HR override them for one case with a reason, and puts the default back on null', async () => {
    const before = await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.settings' }).setOptions(X);
    ok(await put(A.hr, '/hrms/exits/settings', {}));
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.settings' }).setOptions(X)).toBe(before);
    expect((await put(A.hr, '/hrms/exits/settings', { noticeDays: -1 })).status).toBe(422);
    expect((await put(A.hr, '/hrms/exits/settings', { noticeDays: 4000 })).status).toBe(422);
    const set = ok(await put(A.hr, '/hrms/exits/settings', { noticeDays: 60 }));
    expect(set).toMatchObject({ noticeDays: 60, own: { noticeDays: true } });
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.settings' }).setOptions(X)).toBe(before + 1);
    ok(await put(A.hr, '/hrms/exits/settings', { noticeDays: 60 }));
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.settings' }).setOptions(X)).toBe(before + 1);
    const sixty = await mkCase(await newEmp(), { proposedLastDay: ymd(58) });
    expect(sixty.notice).toMatchObject({ noticeDays: 60, defaultDays: 60, overridden: false });
    const e = await newEmp();
    const noReason = await post(A.hr, '/hrms/exits', { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(13), reasonCategory: 'health', noticeDays: 15 });
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.message).toMatch(/Say why this case has 15/);
    const short = await mkCase(e, { proposedLastDay: ymd(13), noticeDays: 15, noticeReason: 'Medical leave, agreed with the director' });
    expect(short.notice).toMatchObject({ noticeDays: 15, overridden: true, overrideReason: 'Medical leave, agreed with the director', shorterThanNotice: false });
    const cut = await mkCase(await newEmp(), { proposedLastDay: ymd(5) });
    expect(cut.notice).toMatchObject({ shorterThanNotice: true, endsOn: ymd(58), shortBy: 53 });
    const back = ok(await put(A.hr, '/hrms/exits/settings', { noticeDays: null }));
    expect(back).toMatchObject({ noticeDays: 30, own: { noticeDays: false } });
    expect((await mkCase(await newEmp())).notice.noticeDays).toBe(30);
    // An empty box is the default, never zero.
    expect(ok(await put(A.hr, '/hrms/exits/settings', { noticeDays: '' }))).toMatchObject({ noticeDays: 30 });
  });

  it('refuses dates in the wrong order, a missing reason, a bad category and people who cannot resign', async () => {
    const e = await newEmp();
    const base = { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'family' };
    const bad = async (body, status, re) => {
      const r = await post(A.hr, '/hrms/exits', { ...base, ...body });
      expect(r.status, JSON.stringify(body)).toBe(status);
      if (re) expect(JSON.stringify(r.body)).toMatch(re);
    };
    await bad({ receivedOn: ymd(1) }, 422, /in the future/);
    await bad({ resignationDate: ymd(0), receivedOn: ymd(-1) }, 422, /after the day the letter was received/);
    await bad({ proposedLastDay: ymd(-3) }, 422, /before the resignation date/);
    await bad({ proposedLastDay: ymd(900) }, 422, /too far/);
    await bad({ proposedLastDay: '2027-02-30' }, 422, /real date/);
    await bad({ reasonCategory: 'other' }, 422, /few words/);
    await bad({ reasonCategory: 'boredom' }, 422);
    await bad({ userId: 'nope' }, 422);
    await bad({ userId: NOBODY }, 404);
    await bad({ userId: partnerUserId }, 404);
    await bad({ reasonText: 'x'.repeat(1001) }, 422);
    await bad({ fileIds: [NOBODY] }, 400);
    await bad({ reasonCategory: 'other', reasonText: '   ' }, 422);
    const off = await newEmp();
    ok(await patch(A.org, `/users/${off.id}`, { status: 'disabled' }));
    await bad({ userId: off.id }, 400, /not an active employee/);
    expect(await Resignation.countDocuments({ tenantId, userId: { $in: [e.id, off.id] } }).setOptions(X)).toBe(0);
    ok(await post(A.hr, '/hrms/exits', { ...base, reasonCategory: 'other', reasonText: 'Starting a family business' }), 201);
  });

  it('keeps one open resignation per person: parallel records give one winner, and a withdrawn case frees the person', async () => {
    const e = await newEmp();
    const body = { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'health' };
    const results = await Promise.all([A.hr, A.hr2, A.admin, A.hr, A.hr2].map((who) => post(who, '/hrms/exits', body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(results.find((r) => r.status === 409).body.error.message).toMatch(/already has an open resignation/);
    expect(await Resignation.countDocuments({ tenantId, userId: e.id, open: true }).setOptions(X)).toBe(1);
    expect(await Resignation.countDocuments({ tenantId, userId: e.id }).setOptions(X)).toBe(1);
    // The database itself refuses a second open case.
    await expect(Resignation.collection.insertOne({ ...(await Resignation.findOne({ tenantId, userId: e.id }).setOptions(X).lean()), _id: new mongoose.Types.ObjectId(), caseNo: 'EXT-DUP-0001' })).rejects.toThrow(/duplicate key/);
    const first = results.find((r) => r.status === 201).body.data;
    expect((await post(A.hr, `/hrms/exits/${first.id}/withdraw`, {})).status).toBe(422);
    const w = ok(await post(A.hr, `/hrms/exits/${first.id}/withdraw`, { reason: 'They decided to stay' }));
    expect(w).toMatchObject({ status: 'withdrawn', open: false, withdrawal: { reason: 'They decided to stay', by: { id: A.hr.id } } });
    const again = ok(await post(A.hr, '/hrms/exits', body), 201);
    expect(again.id).not.toBe(first.id);
  });

  it('attaches the resignation letter as a confidential paper, opened only through the audited, short-lived link', async () => {
    const e = await newEmp();
    const up = ok(await upload(A.hr), 201);
    const c = await mkCase(e, { fileIds: [up.id] });
    expect(c.supportingFiles).toEqual([expect.objectContaining({ id: up.id, name: 'letter.pdf', mime: 'application/pdf' })]);
    expect(JSON.stringify(c)).not.toMatch(/"url"|token=|signature/);
    const file = await FileObject.findById(up.id).setOptions(X).lean();
    expect(file.ref).toMatchObject({ kind: 'Resignation' });
    expect(String(file.ref.id)).toBe(c.id);
    // It cannot be put on a second case, and someone else's upload, a wrong purpose and a fake PDF are refused.
    expect((await post(A.hr, '/hrms/exits', { userId: (await newEmp()).id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'health', fileIds: [up.id] })).status).toBe(400);
    const theirs = ok(await upload(A.hr2), 201);
    expect((await post(A.hr, `/hrms/exits/${c.id}/files`, { fileIds: [theirs.id] })).status).toBe(400);
    const wrong = ok(await upload(A.hr, { purpose: 'hr.doc' }), 201);
    expect((await post(A.hr, `/hrms/exits/${c.id}/files`, { fileIds: [wrong.id] })).status).toBe(400);
    const fake = ok(await upload(A.hr, { data: Buffer.from('not a pdf at all') }), 201);
    const fakeRes = await post(A.hr, `/hrms/exits/${c.id}/files`, { fileIds: [fake.id] });
    expect(fakeRes.status).toBe(400);
    expect(fakeRes.body.error.message).toMatch(/not what its type says/);
    const more = ok(await upload(A.hr), 201);
    expect(ok(await post(A.hr, `/hrms/exits/${c.id}/files`, { fileIds: [more.id] }), 201).files).toHaveLength(2);
    expect((await post(A.hr, `/hrms/exits/${c.id}/files`, { fileIds: [more.id] })).status).toBe(400);
    const opened = await get(A.hr, `/hrms/exits/${c.id}/files/${up.id}`);
    expect(opened.status).toBe(200);
    expect(opened.headers['cache-control']).toMatch(/no-store/);
    expect(opened.body.data).toMatchObject({ expiresInSeconds: 300, url: expect.any(String) });
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.file', entityId: c.id }).setOptions(X)).toBe(1);
    // A file of another case is not found through this one; another company finds nothing.
    const c2 = await mkCase(await newEmp());
    expect((await get(A.hr, `/hrms/exits/${c2.id}/files/${up.id}`)).status).toBe(404);
    expect((await get(otherHr, `/hrms/exits/${c.id}/files/${up.id}`)).status).toBe(404);
    expect((await get(finance, `/hrms/exits/${c.id}/files/${up.id}`)).status).toBe(403);
    // Too many at once.
    const many = await Promise.all(Array.from({ length: 3 }, () => upload(A.hr)));
    const over = await post(A.hr, `/hrms/exits/${c.id}/files`, { fileIds: [...many.map((m) => m.body.data.id), ...Array(8).fill(0).map(() => NOBODY)] });
    expect(over.status).toBe(422);
  });
});

// =====================================================================================================
describe('review, approval, edits, notes, notice waiver and withdrawal', () => {
  it('HR reviews (not the person who recorded it), only the Super Admin approves, each step once', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    expect((await approve(c, {}, A.hr2)).status).toBe(403); // HR cannot approve
    const early = await approve(c, {});
    expect(early.status).toBe(409);
    expect(early.body.error.message).toMatch(/must review/);
    expect((await review(c, A.hr)).status).toBe(403);
    const reviewed = ok(await review(c, A.hr2, { notes: 'Accepted' }));
    expect(reviewed).toMatchObject({ status: 'under_review', review: { by: { id: A.hr2.id }, notes: 'Accepted' } });
    expect((await review(c, A.hr2)).status).toBe(409);
    expect((await approve(c, {}, A.hr2)).status).toBe(403);
    expect((await approve(c, {}, A.hr)).status).toBe(403);
    expect((await approve(c, { confirmedLastDay: ymd(-1) })).status).toBe(422);
    expect((await approve(c, { confirmedLastDay: ymd(-3) })).status).toBe(422);
    expect((await approve(c, { confirmedLastDay: '2027-13-01' })).status).toBe(422);
    const done = ok(await approve(c, { confirmedLastDay: ymd(20), notes: 'Approved' }));
    expect(done).toMatchObject({
      status: 'approved', lastWorkingDay: ymd(20), confirmedLastDay: ymd(20), approval: { by: { id: A.admin.id }, notes: 'Approved' },
      notice: { kind: 'confirmed', confirmed: true, shorterThanNotice: true, endsOn: ymd(28) },
    });
    expect(steps(done)).toMatchObject({ recorded: 'done', review: 'done', approval: 'done', notice: 'done' });
    expect((await approve(c, {})).status).toBe(409);
    expect((await review(c, A.hr2)).status).toBe(409);
    // The Super Admin may review a case they recorded themselves (there is nobody above them).
    const mine = await mkCase(await newEmp(), {}, A.admin);
    expect(ok(await review(mine, A.admin)).status).toBe('under_review');
    expect(ok(await approve(mine, {})).status).toBe('approved');
    // The same step twice at once: one wins.
    const race = await mkCase(await newEmp());
    ok(await review(race));
    const both = await Promise.all([approve(race, {}), approve(race, {}), approve(race, {})]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: race.id, type: 'approved' }).setOptions(X)).toBe(1);
  });

  it('edits only before approval; an edit of a reviewed case clears the review; a no-op edit writes nothing', async () => {
    const c = await mkCase(await newEmp());
    const edited = ok(await patch(A.hr, `/hrms/exits/${c.id}`, { reasonCategory: 'family', proposedLastDay: ymd(25), remarks: 'Changed' }));
    expect(edited).toMatchObject({ reason: { category: 'family' }, lastWorkingDay: ymd(25), remarks: 'Changed', status: 'recorded' });
    const events = await ExitEvent.countDocuments({ tenantId, resignationId: c.id }).setOptions(X);
    const same = ok(await patch(A.hr, `/hrms/exits/${c.id}`, { reasonCategory: 'family', proposedLastDay: ymd(25) }));
    expect(same.lastWorkingDay).toBe(ymd(25));
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id }).setOptions(X)).toBe(events);
    ok(await review(c));
    const reedited = ok(await patch(A.hr, `/hrms/exits/${c.id}`, { proposedLastDay: ymd(26) }));
    expect(reedited).toMatchObject({ status: 'recorded', review: null });
    ok(await review(c));
    ok(await approve(c, {}));
    const locked = await patch(A.hr, `/hrms/exits/${c.id}`, { proposedLastDay: ymd(27) });
    expect(locked.status).toBe(409);
    expect(locked.body.error.message).toMatch(/can no longer be edited/);
    // A request sets only what the route offers.
    const w = await mkCase(await newEmp());
    const ignored = ok(await patch(A.hr, `/hrms/exits/${w.id}`, { status: 'completed', open: false, caseNo: 'EXT-HACK-0001', userId: NOBODY, sample: true, tenantId: NOBODY, remarks: 'Only this' }));
    expect(ignored).toMatchObject({ status: 'recorded', open: true, caseNo: w.caseNo, remarks: 'Only this', sample: false });
    expect(await Resignation.findById(w.id).setOptions(X).lean()).toMatchObject({ userId: expect.anything(), tenantId });
    expect(String((await Resignation.findById(w.id).setOptions(X).lean()).userId)).toBe(w.employee.id);
    expect((await patch(A.hr, `/hrms/exits/${w.id}`, { resignationDate: ymd(1) })).status).toBe(422);
    expect((await patch(A.hr, `/hrms/exits/${w.id}`, { noticeDays: 10 })).status).toBe(422);
  });

  it('only the Super Admin waives the notice, with a reason and an earlier day, on an approved case', async () => {
    const c = await mkCase(await newEmp());
    const early = await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(10), reason: 'Agreed with the director' });
    expect(early.status).toBe(409);
    ok(await review(c));
    ok(await approve(c, {}));
    expect((await post(A.hr2, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(10), reason: 'Agreed with the director' })).status).toBe(403);
    expect((await post(A.hr, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(10) })).status).toBe(422); // the body is checked first
    expect((await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(10), reason: 'no' })).status).toBe(422);
    expect((await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(28), reason: 'Same day as now' })).status).toBe(422);
    expect((await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(30), reason: 'A later day' })).status).toBe(422);
    expect((await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(-1), reason: 'A day in the past' })).status).toBe(422);
    const w = ok(await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(10), reason: 'Agreed with the director' }));
    expect(w).toMatchObject({ lastWorkingDay: ymd(10), confirmedLastDay: ymd(10), notice: { kind: 'waived', waived: true, shorterThanNotice: true, waiver: { reason: 'Agreed with the director', newLastDay: ymd(10), previousLastDay: ymd(28), by: { id: A.admin.id } } } });
    expect(w.notice.daysLeft).toBe(10);
    expect(await Resignation.findById(c.id).setOptions(X).lean()).toMatchObject({ lastDay: ymd(10), confirmedLastDay: ymd(10) });
    // An earlier day again is allowed; the audit trail keeps the reason out of its text.
    ok(await post(A.admin, `/hrms/exits/${c.id}/waive-notice`, { newLastDay: ymd(5), reason: 'Second agreement' }));
    const rows = await auditRows(c.id);
    expect(rows.filter((r) => r.action === 'hrms.exit.waive')).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/Agreed with the director|Second agreement/);
  });

  it('keeps management notes for HR, adds them in order and keeps their words out of the audit trail and the notices', async () => {
    const c = await mkCase(await newEmp());
    const one = ok(await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: 'Ospreynote: offered a raise, declined' }), 201);
    const two = ok(await post(A.admin, `/hrms/exits/${c.id}/notes`, { text: 'Second conversation' }), 201);
    expect(one.notes).toHaveLength(1);
    expect(two.notes.map((n) => n.text)).toEqual(['Ospreynote: offered a raise, declined', 'Second conversation']);
    expect(two.notes[1].by.id).toBe(A.admin.id);
    expect((await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: '' })).status).toBe(422);
    expect((await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: 'x'.repeat(2001) })).status).toBe(422);
    expect((await caseOf(A.hr, c.id)).managementNotes).toHaveLength(2);
    expect(JSON.stringify(await auditRows(c.id))).not.toMatch(/Ospreynote|Second conversation/);
    expect(JSON.stringify(await Notification.find({ tenantId }).setOptions(X).lean())).not.toMatch(/Ospreynote/);
    ok(await post(A.hr, `/hrms/exits/${c.id}/withdraw`, { reason: 'Stays' }));
    expect((await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: 'Too late now' })).status).toBe(409);
  });

  it('withdraws a case with a reason and reopens nothing else: the account, the assets and the leads stay as they are', async () => {
    const e = await newEmp();
    const x = await holdsLaptop(A.hr, e);
    await lead(e.id);
    const c = await approved(e);
    expect((await post(A.hr, `/hrms/exits/${c.id}/withdraw`, { reason: 'ab' })).status).toBe(422);
    const w = ok(await post(A.hr2, `/hrms/exits/${c.id}/withdraw`, { reason: 'Kestrelreason: they decided to stay' }));
    expect(w).toMatchObject({ status: 'withdrawn', open: false, can: { edit: false, complete: false } });
    expect(steps(w).review).toBe('done');
    expect(steps(w).letters).toBe('skipped');
    expect((await User.findById(e.id).setOptions(X).lean()).status).toBe('active');
    expect(await Lead.countDocuments({ tenantId, assigneeId: e.id }).setOptions(X)).toBe(1);
    expect((await get(A.hr, `/hrms/assets/${x.asset.id}`)).body.data.status).toBe('assigned');
    for (const [method, path, body] of [['post', 'review', {}], ['post', 'approve', {}], ['patch', '', { remarks: 'a b c' }], ['post', 'withdraw', { reason: 'Again' }], ['post', 'complete', {}]]) {
      const r = await api[method](`${V}/hrms/exits/${c.id}${path ? `/${path}` : ''}`).set(A.admin.auth).send(body);
      expect(r.status, `${method} ${path}`).toBe(409);
    }
    expect((await mark(c, 'access_revoked', { status: 'cleared' })).status).toBe(409);
    expect((await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: A.hr.id })).status).toBe(409);
    expect((await put(A.hr, `/hrms/exits/${c.id}/interview`, { reasonForLeaving: 'x y z' })).status).toBe(409);
    expect(JSON.stringify(await auditRows(c.id))).not.toMatch(/Kestrelreason/);
    // They can resign again later, and the new case has its own number.
    expect((await mkCase(e)).caseNo).not.toBe(c.caseNo);
  });

  it('reads are written to the audit trail BEFORE the record is given, and refused when the entry cannot be written', async () => {
    const c = await mkCase(await newEmp());
    const viewsBefore = await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.view', entityId: c.id }).setOptions(X);
    await caseOf(A.hr, c.id);
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.view', entityId: c.id }).setOptions(X)).toBe(viewsBefore + 1);
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('the audit store is down'));
    for (const [method, path, body] of [
      ['get', `/hrms/exits/${c.id}`], ['get', `/hrms/exits/${c.id}/interview`], ['get', `/hrms/exits/${c.id}/handover`],
      ['patch', `/hrms/exits/${c.id}`, { reasonCategory: 'better_opportunity' }], // a no-op edit gives the record back, so it is a look
      ['put', `/hrms/exits/${c.id}/interview`, {}], ['put', `/hrms/exits/${c.id}/clearance/access_revoked`, {}],
    ]) {
      const r = await api[method](`${V}${path}`).set(A.hr.auth).send(body || {});
      expect(r.status, `${method} ${path}`).toBe(503);
      expect(r.body.error.code).toBe('AUDIT_UNAVAILABLE');
      expect(JSON.stringify(r.body)).not.toMatch(/EXT-|better_opportunity|reason/);
    }
    spy.mockRestore();
    expect((await get(A.hr, `/hrms/exits/${c.id}`)).status).toBe(200);
  });

  it('a request with bad words or ids is refused, never a server error', async () => {
    for (const path of ['/hrms/exits', '/hrms/exits/notice', '/hrms/exits/clearance', '/hrms/exits/interviews']) {
      expect((await get(A.hr, path, { q: 'a\u0000b' })).status, path).toBe(422);
      expect((await get(A.hr, path, { page: 'x' })).status, path).toBe(422);
      expect((await get(A.hr, path, { limit: 9999 })).status, path).toBe(422);
      expect((await get(A.hr, path, { q: '.*(' })).status, path).toBe(200);
    }
    expect((await get(A.hr, '/hrms/exits', { status: 'bogus' })).status).toBe(422);
    expect((await get(A.hr, '/hrms/exits', { branchId: 'x' })).status).toBe(422);
    expect((await get(A.hr, '/hrms/exits/notice', { state: 'late' })).status).toBe(422);
    expect((await get(A.hr, '/hrms/exits/clearance', { key: 'nope' })).status).toBe(422);
    expect((await get(A.hr, '/hrms/exits/not-an-id')).status).toBe(404);
    expect((await get(A.hr, `/hrms/exits/${NOBODY}`)).status).toBe(404);
    expect((await put(A.hr, `/hrms/exits/${NOBODY}/clearance/nope`, { status: 'cleared' })).status).toBe(404);
    expect((await put(A.hr, '/hrms/exits/settings', { approvers: { nope: NOBODY } })).status).toBe(422);
    expect((await put(A.hr, '/hrms/exits/settings', { approvers: { access_revoked: NOBODY } })).status).toBe(400);
    expect((await put(A.hr, '/hrms/exits/settings', { approvers: { access_revoked: partnerUserId } })).status).toBe(400);
    expect((await put(A.hr, '/hrms/exits/settings', { approvers: { access_revoked: otherHr.id } })).status).toBe(400);
  });
});

// =====================================================================================================
describe('the tracker, the clearance and the counted progress', () => {
  it('computes the twelve steps from the data: each flips when its data does', async () => {
    const e = await newEmp({ letters: true });
    const l = await lead(e.id);
    const x = await holdsLaptop(A.hr, e);
    let c = await mkCase(e, { resignationDate: ymd(-40), receivedOn: ymd(-40), proposedLastDay: ymd(0) });
    expect(c.tracker).toMatchObject({ total: 12, current: 2 });
    expect(c.tracker.steps.map((s) => s.key)).toEqual(['recorded', 'review', 'approval', 'notice', 'handover', 'clearance', 'assets', 'interview', 'settlement', 'letters', 'account', 'completed']);
    expect(steps(c)).toMatchObject({ recorded: 'done', review: 'current', handover: 'pending', assets: 'pending' });
    ok(await review(c));
    ok(await approve(c, {}));
    c = await caseOf(A.hr, c.id);
    expect(steps(c)).toMatchObject({ review: 'done', approval: 'done', notice: 'done', handover: 'current' });
    expect(c.tracker.steps.find((s) => s.key === 'handover').detail).toMatch(/1 open lead/);
    // handover: the lead goes to a colleague who can hold leads (an HR person cannot see them: the reassignment is refused, see hrms-hardening-rules.test.js)
    const taker = await newEmp();
    ok(await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: taker.id }));
    c = await caseOf(A.hr, c.id);
    expect(steps(c).handover).toBe('done');
    expect(steps(c).clearance).toBe('current');
    // department clearance: the three hand-marked items, then the interview item is its own step
    for (const key of ['pending_expense_claims', 'access_revoked']) ok(await mark(c, key, { status: 'cleared' }));
    expect(steps(await caseOf(A.hr, c.id)).clearance).toBe('current');
    ok(await mark(c, 'financial_clearance', { status: 'waived', reason: 'No dues, confirmed by Accounts' }));
    c = await caseOf(A.hr, c.id);
    expect(steps(c).clearance).toBe('current'); // the interview item is a non-asset item too: still pending
    expect(c.clearance.items.filter((i) => i.group !== 'assets' && i.status === 'pending').map((i) => i.key)).toEqual(['exit_interview_done']);
    // assets
    expect(steps(c).assets).toBe('pending');
    expect(c.tracker.steps.find((s) => s.key === 'assets').detail).toMatch(/1 asset still with the employee/);
    await giveBack(x);
    c = await caseOf(A.hr, c.id);
    expect(steps(c).assets).toBe('done');
    // the interview
    expect(steps(c).interview).toBe('pending'); // the department clearance (its interview item too) is the step in hand
    ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
    c = await caseOf(A.hr, c.id);
    expect(steps(c)).toMatchObject({ interview: 'done', clearance: 'done' });
    // settlement: nothing registered, so it says so and stays open
    const settlementStep = c.tracker.steps.find((s) => s.key === 'settlement');
    expect(settlementStep).toMatchObject({ state: 'current', detail: 'Not set up yet', settlementState: 'not_set_up' });
    expect(c.settlement).toEqual({ registered: false, state: 'not_set_up', label: 'Not set up yet', paid: false });
    // letters
    for (const type of ['relieving_letter', 'experience_certificate']) {
      const made = ok(await post(A.hr, `/hrms/exits/${c.id}/letters`, { type }), 201);
      expect(steps(await caseOf(A.hr, c.id)).letters).not.toBe('done');
      ok(await post(A.hr2, `/hrms/documents/${made.document.id}/approve`));
      if (type === 'relieving_letter') {
        ok(await post(A.hr, `/hrms/documents/${made.document.id}/release`, {}));
        expect(steps(await caseOf(A.hr, c.id)).letters).not.toBe('done'); // one of two
      } else ok(await post(A.hr, `/hrms/documents/${made.document.id}/release`, {}));
    }
    c = await caseOf(A.hr, c.id);
    expect(steps(c).letters).toBe('done');
    expect(c.letters).toMatchObject({ released: true, relieving_letter: { state: 'released' }, experience_certificate: { state: 'released' } });
    expect(steps(c)).toMatchObject({ account: 'pending', completed: 'pending' });
    // A settlement provider (phase H5) decides step 9.
    registerExitProvider('settlement', async () => ({ state: 'paid', label: 'Paid on the last day' }));
    c = await caseOf(A.hr, c.id);
    expect(steps(c).settlement).toBe('done');
    expect(c.tracker.steps.find((s) => s.key === 'settlement').detail).toBe('Paid on the last day');
    unregisterExitProvider('settlement');
    // The asset goes back to the person: the step goes back too (computed, not remembered).
    const again = await holdsLaptop(A.hr, e);
    c = await caseOf(A.hr, c.id);
    expect(steps(c).assets).not.toBe('done');
    expect(item(c, 'laptop_returned')).toMatchObject({ status: 'pending' });
    await giveBack(again);
    expect(await Lead.countDocuments({ tenantId, _id: l._id }).setOptions(X)).toBe(1);
    // Close: every step is done.
    const closed = ok(await post(A.hr, `/hrms/exits/${c.id}/complete`, {}));
    expect(closed).toMatchObject({ forced: false, accountClosed: true });
    c = await caseOf(A.admin, c.id);
    expect(c.tracker.steps.filter((s) => s.state !== 'done').map((s) => s.key)).toEqual(['settlement']);
    expect(c.tracker.completed).toBe(11);
    expect(c.status).toBe('completed');
  });

  it('counts the clearance ("5 of 10, 50%") and needs a reason to waive or to say not applicable', async () => {
    const e = await newEmp();
    await lead(e.id);
    const c = await mkCase(e);
    expect(c.clearance.progress).toMatchObject({ completed: 5, total: 10, percent: 50, cleared: 5, pending: 5 }); // the customer item and the four asset items clear themselves
    expect(c.clearance.items.map((i) => i.key)).toEqual(['work_handover', 'customer_handover', 'pending_expense_claims', 'laptop_returned', 'mobile_returned', 'id_card_returned', 'keys_accessories_returned', 'access_revoked', 'financial_clearance', 'exit_interview_done']);
    expect(item(c, 'work_handover')).toMatchObject({ status: 'pending', counts: { leads: 1, customers: 0, tasks: 0 } });
    expect(item(c, 'customer_handover')).toMatchObject({ status: 'cleared', counts: { customers: 0 } });
    const one = ok(await mark(c, 'pending_expense_claims', { status: 'cleared', notes: 'Checked with Accounts' }));
    expect(one).toMatchObject({ item: { status: 'cleared', notes: 'Checked with Accounts', completedBy: { id: A.hr.id } }, progress: { completed: 6, total: 10, percent: 60 } });
    expect(one.item.completedAt).toBeTruthy();
    const noReason = await mark(c, 'access_revoked', { status: 'waived' });
    expect(noReason.status).toBe(422);
    expect(JSON.stringify(noReason.body)).toMatch(/Say why it is waived/);
    const noReason2 = await mark(c, 'access_revoked', { status: 'not_applicable', reason: '  ' });
    expect(noReason2.status).toBe(422);
    expect(JSON.stringify(noReason2.body)).toMatch(/not applicable/);
    const w = ok(await mark(c, 'access_revoked', { status: 'waived', reason: 'Never had a company account' }));
    expect(w).toMatchObject({ item: { status: 'waived', reason: 'Never had a company account' }, progress: { completed: 7, percent: 70, waived: 1 } });
    const na = ok(await mark(c, 'financial_clearance', { status: 'not_applicable', reason: 'No advance taken' }));
    expect(na.progress).toMatchObject({ completed: 8, percent: 80, notApplicable: 1 });
    // Back to pending takes the date and the reason away; the count falls.
    const back = ok(await mark(c, 'financial_clearance', { status: 'pending' }));
    expect(back).toMatchObject({ item: { status: 'pending', reason: null, completedAt: null }, progress: { completed: 7 } });
    // The same mark twice changes nothing (and writes nothing).
    const events = await ExitEvent.countDocuments({ tenantId, resignationId: c.id }).setOptions(X);
    const same = ok(await mark(c, 'access_revoked', { status: 'waived', reason: 'Never had a company account' }));
    expect(same.changed).toBeUndefined();
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id }).setOptions(X)).toBe(events);
    // Items that are computed cannot be cleared by hand.
    for (const key of ['work_handover', 'customer_handover', 'laptop_returned', 'exit_interview_done']) {
      const r = await mark(c, key, { status: 'cleared' });
      expect(r.status, key).toBe(409);
      expect(r.body.error.message).toMatch(/clears itself/);
    }
    // The handover items may be waived with a reason; the interview too.
    expect(ok(await mark(c, 'work_handover', { status: 'waived', reason: 'The leads are being closed, not handed over' })).item.status).toBe('waived');
    expect((await mark(c, 'pending_expense_claims', { status: 'bogus' })).status).toBe(422);
    expect((await mark(c, 'pending_expense_claims', { status: 'waived', reason: 'x'.repeat(301) })).status).toBe(422);
    expect((await mark(c, 'work_handover', { status: 'not_applicable', reason: 'Not a thing' })).status).toBe(409);
    expect((await caseOf(A.hr, c.id)).clearance.progress.completed).toBe(8);
  });

  it('clears the asset items by itself when the asset register says so, and never by hand while something is out', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    const x = await holdsLaptop(A.hr, e);
    let now = await caseOf(A.hr, c.id);
    expect(item(now, 'laptop_returned')).toMatchObject({ status: 'pending', outstanding: [expect.objectContaining({ tag: x.asset.tag, category: 'laptop' })], neverHeld: false });
    expect(now.clearance.recoveryNotice).toMatch(/never an automatic recovery|recovery/i);
    for (const body of [{ status: 'cleared' }, { status: 'not_applicable', reason: 'They never had one' }]) {
      const r = await mark(c, 'laptop_returned', body);
      expect(r.status).toBe(409);
    }
    expect((await mark(c, 'laptop_returned', { status: 'not_applicable', reason: 'They never had one' })).body.error.message).toMatch(/held these: laptop/i);
    // A phone they never held may be not applicable.
    expect(ok(await mark(c, 'mobile_returned', { status: 'not_applicable', reason: 'Never issued a phone' })).item.status).toBe('not_applicable');
    await giveBack(x);
    now = await caseOf(A.hr, c.id);
    expect(item(now, 'laptop_returned')).toMatchObject({ status: 'cleared', outstanding: [], auto: true });
    expect(item(now, 'laptop_returned').completedAt).toBeTruthy();
    // They held a laptop before, so it is not "not applicable".
    expect((await mark(c, 'laptop_returned', { status: 'not_applicable', reason: 'They never had one' })).status).toBe(409);
    // A phone issued later makes the item pending again, whatever was said before.
    const phone = ok(await post(A.hr, '/hrms/assets', { category: 'mobile', brand: 'Samsung', model: 'A34', serial: `PH-${crypto.randomBytes(3).toString('hex')}` }), 201);
    ok(await post(A.hr, `/hrms/assets/${phone.id}/assign`, { userId: e.id }), 201);
    now = await caseOf(A.hr, c.id);
    expect(item(now, 'mobile_returned')).toMatchObject({ status: 'pending', stale: true });
    expect(now.clearance.progress.pending).toBeGreaterThanOrEqual(1);
  });

  it('names a responsible approver per item (an active employee), keeps evidence confidential and lists what is pending across cases', async () => {
    const approver = await newEmp({ role: 'hr' });
    const e = await newEmp();
    const c = await mkCase(e);
    const set = ok(await mark(c, 'access_revoked', { approverUserId: approver.id }));
    expect(set.item.approver).toMatchObject({ id: approver.id });
    expect(set.item.status).toBe('pending');
    for (const bad of [NOBODY, partnerUserId, otherHr.id]) expect((await mark(c, 'access_revoked', { approverUserId: bad })).status, bad).toBe(400);
    ok(await patch(A.org, `/users/${approver.id}`, { status: 'disabled' }));
    expect((await mark(c, 'financial_clearance', { approverUserId: approver.id })).status).toBe(400);
    expect(ok(await mark(c, 'access_revoked', { approverUserId: null })).item.approver).toBeNull();
    // Evidence: a confidential file on the item, opened through the audited link.
    const up = ok(await upload(A.hr, { name: 'access.pdf' }), 201);
    const withEvidence = ok(await mark(c, 'access_revoked', { status: 'cleared', evidenceFileIds: [up.id] }));
    expect(withEvidence.item).toMatchObject({ status: 'cleared', evidenceCount: 1, evidence: [expect.objectContaining({ id: up.id, name: 'access.pdf' })] });
    expect(JSON.stringify(withEvidence)).not.toMatch(/"url"|token=/);
    const opened = await get(A.hr, `/hrms/exits/${c.id}/files/${up.id}`);
    expect(opened.status).toBe(200);
    expect(opened.body.data.expiresInSeconds).toBe(300);
    expect((await mark(c, 'financial_clearance', { evidenceFileIds: [up.id] })).status).toBe(400); // already on a record
    // The cross-case list: pending rows, filtered by item and by approver, with counts per item.
    ok(await mark(c, 'financial_clearance', { approverUserId: A.hr2.id }));
    const all = ok(await get(A.hr, '/hrms/exits/clearance', { limit: 100 }));
    expect(all.counts.byItem.access_revoked).toBeGreaterThanOrEqual(0);
    expect(all.keys).toHaveLength(10);
    const mine = ok(await get(A.hr, '/hrms/exits/clearance', { key: 'financial_clearance', approverId: A.hr2.id, limit: 100 }));
    expect(mine.items).toEqual(expect.arrayContaining([expect.objectContaining({ caseId: c.id, key: 'financial_clearance', approver: expect.objectContaining({ id: A.hr2.id }) })]));
    expect(mine.items.every((i) => i.key === 'financial_clearance' && i.approver?.id === A.hr2.id)).toBe(true);
    const done = ok(await get(A.hr, '/hrms/exits/clearance', { key: 'access_revoked', limit: 100 }));
    expect(done.items.map((i) => i.caseId)).not.toContain(c.id); // it is cleared
    // A default approver from the settings is given to new cases.
    ok(await put(A.hr, '/hrms/exits/settings', { approvers: { access_revoked: A.hr2.id } }));
    const next = await mkCase(await newEmp());
    expect(item(next, 'access_revoked').approver).toMatchObject({ id: A.hr2.id });
    ok(await put(A.hr, '/hrms/exits/settings', { approvers: { access_revoked: null } }));
    expect(item(await mkCase(await newEmp()), 'access_revoked').approver).toBeNull();
  });

  it('lists the cases with their counted clearance, filtered by status, word and overdue', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    const list = ok(await get(A.hr, '/hrms/exits', { q: e.email.split('@')[0].slice(0, 12), limit: 100 }));
    expect(list.counts).toMatchObject({ all: expect.any(Number), recorded: expect.any(Number), open: expect.any(Number), overdue: expect.any(Number) });
    const row = list.items.find((x) => x.id === c.id);
    expect(row).toMatchObject({ caseNo: c.caseNo, status: 'recorded', lastWorkingDay: ymd(28), daysLeft: 28, employee: { id: e.id }, clearance: { total: 10 } });
    expect(JSON.stringify(list)).not.toMatch(/reasonText|remarks|managementNotes/);
    expect(ok(await get(A.hr, '/hrms/exits', { status: 'completed', limit: 100 })).items.every((x) => x.status === 'completed')).toBe(true);
    expect(ok(await get(A.hr, '/hrms/exits', { q: c.caseNo })).items.map((x) => x.id)).toEqual([c.id]);
    expect(ok(await get(A.hr, '/hrms/exits', { q: 'zzzz-nothing-like-this' })).items).toEqual([]);
    expect((await get(A.hr, '/hrms/exits', { overdue: 'true' })).status).toBe(200);
  });
});

// =====================================================================================================
describe('the work handover', () => {
  async function leaverWithWork() {
    const e = await newEmp();
    const leads = [await lead(e.id), await lead(e.id), await lead(e.id)];
    const customers = [await customer(e.id), await customer(e.id)];
    const tasks = [await todo(e.id), await todo(e.id)];
    const c = await approved(e);
    return { e, leads, customers, tasks, c };
  }
  const moved = (r) => ok(r).moved;

  it('shows what the person holds (counts and a capped page of rows) and is audited', async () => {
    const { e, c, leads } = await leaverWithWork();
    await lead(e.id, { stage: 'Closed Won' }); // not an open lead
    await todo(e.id, { done: true }); // not an open to-do
    const r = await get(A.hr, `/hrms/exits/${c.id}/handover`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ kind: 'leads', counts: { leads: 3, customers: 2, tasks: 2, total: 7 }, visible: 3, canReassign: true });
    expect(r.body.data.rows.map((x) => x.id).sort()).toEqual(leads.map((l) => String(l._id)).sort());
    expect(r.body.data.rows[0]).toEqual(expect.objectContaining({ id: expect.any(String), name: expect.stringMatching(/^#\d+ Lead/), status: 'New Enquiry' }));
    expect(r.body.meta).toMatchObject({ total: 3, page: 1 });
    const cust = ok(await get(A.hr, `/hrms/exits/${c.id}/handover`, { kind: 'customers' }));
    expect(cust.rows).toHaveLength(2);
    const tk = ok(await get(A.hr, `/hrms/exits/${c.id}/handover`, { kind: 'tasks', limit: 1 }));
    expect(tk.rows).toHaveLength(1);
    expect(tk.rows[0]).toMatchObject({ dueDate: ymd(1), status: 'Normal' });
    expect((await get(A.hr, `/hrms/exits/${c.id}/handover`, { kind: 'invoices' })).status).toBe(422);
    expect((await get(A.hr, `/hrms/exits/${c.id}/handover`, { limit: 51 })).status).toBe(422);
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.view', entityId: c.id }).setOptions(X)).toBeGreaterThanOrEqual(3);
  });

  it('gives records to a colleague in one atomic update, ignores stale ids, tells the colleague once and does not say why', async () => {
    const { e, c, leads, customers, tasks } = await leaverWithWork();
    const colleague = await newEmp();
    const bystander = await newEmp();
    const theirs = await lead(bystander.id); // not the leaver's: an id that is not theirs moves nothing
    const t0 = new Date();
    const n = await moved(await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', ids: [String(leads[0]._id), String(leads[1]._id), String(theirs._id), NOBODY], toUserId: colleague.id }));
    expect(n).toBe(2);
    expect(await Lead.find({ tenantId, _id: { $in: [leads[0]._id, leads[1]._id] } }).setOptions(X).lean().then((rows) => rows.map((x) => String(x.assigneeId)))).toEqual([colleague.id, colleague.id]);
    expect(String((await Lead.findById(theirs._id).setOptions(X).lean()).assigneeId)).toBe(bystander.id);
    expect(String((await Lead.findById(leads[2]._id).setOptions(X).lean()).assigneeId)).toBe(e.id);
    const notes = await Notification.find({ tenantId, userId: colleague.id, createdAt: { $gte: t0 } }).setOptions(X).lean();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ type: 'lead.assigned', title: '2 leads were assigned to you', link: '/leads' });
    expect(JSON.stringify(notes)).not.toMatch(/resign|exit|leav|Kestrel|EXT-/i);
    expect(await told(bystander.id)).toEqual(expect.not.arrayContaining([expect.objectContaining({ type: /hrms/ })]));
    // A stale id (given away already) moves nothing and tells nobody.
    const again = ok(await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', ids: [String(leads[0]._id)], toUserId: bystander.id }));
    expect(again).toMatchObject({ moved: 0, asked: 1 });
    expect(String((await Lead.findById(leads[0]._id).setOptions(X).lean()).assigneeId)).toBe(colleague.id);
    expect((await told(bystander.id, 'lead.assigned')).filter((x) => x.createdAt >= t0)).toEqual([]);
    // All of the other kinds; the to-do gets a history line that does not say why.
    expect(await moved(await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'customers', all: true, toUserId: colleague.id }))).toBe(2);
    expect(await moved(await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'tasks', all: true, toUserId: colleague.id }))).toBe(2);
    const t = await Task.findById(tasks[0]._id).setOptions(X).lean();
    expect(String(t.assigneeId)).toBe(colleague.id);
    expect(t.history.at(-1)).toMatchObject({ what: 'Given to someone else', byName: expect.any(String) });
    expect(String((await Customer.findById(customers[0]._id).setOptions(X).lean()).ownerId)).toBe(colleague.id);
    expect((await told(colleague.id)).map((x) => x.type).sort()).toEqual(expect.arrayContaining(['customer.assigned', 'lead.assigned', 'task.assigned']));
    // The rest of the leads: all, and then nothing is held; the clearance clears itself.
    expect(await moved(await post(A.hr2, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: colleague.id }))).toBe(1);
    const after = await caseOf(A.hr, c.id);
    expect(item(after, 'work_handover')).toMatchObject({ status: 'cleared', counts: { leads: 0, customers: 0, tasks: 0 }, auto: true });
    expect(steps(after).handover).toBe('done');
    // The audit trail has the counts and the ids only.
    const rows = (await auditRows(c.id)).filter((r) => r.action === 'hrms.exit.handover.reassign');
    expect(rows).toHaveLength(4); // the stale call moved nothing and wrote nothing
    expect(rows[0].changes).toMatchObject({ kind: 'leads', moved: 2, asked: 4, toUserId: colleague.id });
    expect(rows[0].changes.ids).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/Lead No|Customer \d|Call \d/);
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id, type: 'handover_reassigned' }).setOptions(X)).toBe(rows.length);
  });

  it('refuses a partner login, the leaver, another company, a disabled or unknown person and a bad request', async () => {
    const { e, c } = await leaverWithWork();
    const gone = await newEmp();
    ok(await patch(A.org, `/users/${gone.id}`, { status: 'disabled' }));
    const invited = ok(await post(A.org, '/users', { name: 'Invited Person', email: `inv.${Date.now()}@example.com`, roleId: (await User.findById(e.id).setOptions(X).lean()).roleId }), 201);
    for (const [label, to] of [['a partner login', partnerUserId], ['the leaver', e.id], ['another company', otherHr.id], ['a disabled account', gone.id], ['nobody', NOBODY]]) {
      const r = await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: to });
      expect(r.status, label).toBe(400);
    }
    expect(invited.user.status).not.toBe('active');
    expect((await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: invited.user.id })).status).toBe(400);
    expect(await Lead.countDocuments({ tenantId, assigneeId: e.id }).setOptions(X)).toBe(3);
    const bad = async (body, status) => expect((await post(A.hr, `/hrms/exits/${c.id}/handover/reassign`, { toUserId: A.hr2.id, ...body })).status, JSON.stringify(body)).toBe(status);
    await bad({ kind: 'leads' }, 422); // neither ids nor all
    await bad({ kind: 'leads', all: true, ids: [NOBODY] }, 422); // both
    await bad({ kind: 'leads', ids: [] }, 422);
    await bad({ kind: 'leads', ids: Array(201).fill(NOBODY) }, 422);
    await bad({ kind: 'invoices', all: true }, 422);
    await bad({ kind: 'leads', all: true, toUserId: 'nope' }, 422);
    await bad({ kind: 'leads', all: false }, 422);
    // Another company's records are never moved, even when the id is right.
    const outsider = await inTenant(() => Lead.create({ tenantId, leadNo: (leadNo += 1), firstName: 'Mine', assigneeId: e.id, stage: 'New Enquiry' }));
    expect(outsider).toBeTruthy();
    expect((await post(otherHr, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: otherHr.id })).status).toBe(404);
    expect(await Lead.countDocuments({ tenantId, assigneeId: e.id }).setOptions(X)).toBe(4);
  });

  it('counts, lists and moves what the person holds even while the Super Admin views another branch', async () => {
    const south = ok(await post(A.org, '/branches', { name: `South ${Date.now()}` }), 201).id;
    const e = await newEmp();
    await lead(e.id, { branchId: south });
    await lead(e.id, { branchId: south });
    const c = await approved(e);
    const viewing = { ...A.admin.auth, 'x-branch': northId };
    const seen = await api.get(`${V}/hrms/exits/${c.id}/handover`).set(viewing);
    expect(seen.status).toBe(200);
    expect(seen.body.data).toMatchObject({ counts: { leads: 2 }, visible: 2 });
    const taker = await newEmp();
    const movedAll = await api.post(`${V}/hrms/exits/${c.id}/handover/reassign`).set(viewing).send({ kind: 'leads', all: true, toUserId: taker.id });
    expect(movedAll.status).toBe(200);
    expect(movedAll.body.data.moved).toBe(2);
    expect(await Lead.countDocuments({ tenantId, assigneeId: e.id }).setOptions(X)).toBe(0);
  });
});

// =====================================================================================================
describe('the exit interview', () => {
  it('is scheduled by day within the notice (India time) with an interviewer from HR, and the interviewer is told', async () => {
    const e = await newEmp();
    const c = await approved(e);
    const sched = (body, who = A.hr) => post(who, `/hrms/exits/${c.id}/interview/schedule`, body);
    expect((await sched({ scheduledFor: `${ymd(-1)}T10:00` })).status).toBe(422);
    expect(JSON.stringify((await sched({ scheduledFor: `${ymd(-1)}T10:00` })).body)).toMatch(/in the past/);
    const late = await sched({ scheduledFor: `${ymd(29)}T10:00` });
    expect(late.status).toBe(422);
    expect(JSON.stringify(late.body)).toMatch(/on or before the last working day/);
    expect((await sched({ scheduledFor: 'tomorrow' })).status).toBe(422);
    expect((await sched({ scheduledFor: `${ymd(3)}T10:00`, conductedBy: finance.id })).status).toBe(422);
    expect((await sched({ scheduledFor: `${ymd(3)}T10:00`, conductedBy: e.id })).status).toBe(422);
    const t0 = new Date();
    const made = ok(await sched({ scheduledFor: `${ymd(3)}T10:00`, conductedBy: A.hr2.id }));
    expect(made.interview).toMatchObject({ status: 'scheduled', conductedBy: { id: A.hr2.id }, conductedOn: null });
    expect(made.interview.scheduledFor).toBe(`${ymd(3)}T04:30:00.000Z`); // 10:00 India time
    const notes = await Notification.find({ tenantId, userId: A.hr2.id, type: 'hrms.exit.interview', createdAt: { $gte: t0 } }).setOptions(X).lean();
    expect(notes).toHaveLength(1);
    expect(notes[0].link).toBe(`/hrms/exits?exit=${c.id}`);
    expect(await told(A.hr.id, 'hrms.exit.interview')).toEqual([]);
    expect(await told(e.id, 'hrms.exit.interview')).toEqual([]);
    // The same again writes nothing; another time reschedules.
    const events = await ExitEvent.countDocuments({ tenantId, resignationId: c.id, type: 'interview_scheduled' }).setOptions(X);
    ok(await sched({ scheduledFor: `${ymd(3)}T10:00`, conductedBy: A.hr2.id }));
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id, type: 'interview_scheduled' }).setOptions(X)).toBe(events);
    ok(await sched({ scheduledFor: `${ymd(4)}T15:30`, conductedBy: A.hr2.id }));
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id, type: 'interview_scheduled' }).setOptions(X)).toBe(events + 1);
    const list = ok(await get(A.hr, '/hrms/exits/interviews', { limit: 100 }));
    const row = list.items.find((x) => x.caseId === c.id);
    expect(row).toMatchObject({ caseNo: c.caseNo, status: 'scheduled', employee: { id: e.id }, conductedBy: { id: A.hr2.id }, dueToday: false });
    expect(list.counts.scheduled).toBeGreaterThanOrEqual(1);
    expect(ok(await get(A.hr, '/hrms/exits/interviews', { status: 'completed', limit: 100 })).items.every((x) => x.status === 'completed')).toBe(true);
    expect(ok(await get(A.hr, `/hrms/exits/${c.id}/interview`)).interview.status).toBe('scheduled');
  });

  it('keeps the words out of every answer but the audited read, and the private notes out unless asked for', async () => {
    const c = await mkCase(await newEmp());
    const words = { reasonForLeaving: 'Ospreyreason', experience: 'Heronexperience', managementFeedback: 'Egretfeedback', workplaceConcerns: 'Bitternconcern', suggestions: 'Curlewidea', confidentialNotes: 'Plovernotes' };
    const saved = await put(A.hr, `/hrms/exits/${c.id}/interview`, { ...words, rehireEligible: 'conditional' });
    expect(saved.status).toBe(200);
    for (const w of Object.values(words)) expect(JSON.stringify(saved.body), w).not.toContain(w);
    expect(saved.body.data.interview.changed.sort()).toEqual(['confidentialNotes', 'experience', 'managementFeedback', 'reasonForLeaving', 'rehireEligible', 'suggestions', 'workplaceConcerns'].sort());
    expect(saved.body.data.interview.status).toBe('scheduled');
    expect(JSON.stringify(await caseOf(A.hr, c.id))).not.toMatch(/Ospreyreason|Plovernotes|Heronexperience/);
    const events = await ExitEvent.find({ tenantId, resignationId: c.id }).setOptions(X).lean();
    expect(JSON.stringify(events)).not.toMatch(/Ospreyreason|Plovernotes|Heronexperience/);
    expect(JSON.stringify(await auditRows(c.id))).not.toMatch(/Ospreyreason|Plovernotes|Heronexperience|Egretfeedback/);
    expect(JSON.stringify(ok(await get(A.hr, '/hrms/exits/interviews', { limit: 100 })))).not.toMatch(/Ospreyreason|Plovernotes/);
    // The read: audited first, notes only on request, never cached.
    const views = () => AuditLog.countDocuments({ tenantId, action: 'hrms.exit.interview.view', entityId: c.id }).setOptions(X);
    const noteViews = () => AuditLog.countDocuments({ tenantId, action: 'hrms.exit.interview.notes', entityId: c.id }).setOptions(X);
    const plainRead = await get(A.hr, `/hrms/exits/${c.id}/interview`);
    expect(plainRead.status).toBe(200);
    expect(plainRead.headers['cache-control']).toMatch(/no-store/);
    expect(plainRead.body.data.interview).toMatchObject({ reasonForLeaving: 'Ospreyreason', experience: 'Heronexperience', rehireEligible: 'conditional' });
    expect('confidentialNotes' in plainRead.body.data.interview).toBe(false);
    expect(await views()).toBe(1);
    expect(await noteViews()).toBe(0);
    const withNotes = await get(A.admin, `/hrms/exits/${c.id}/interview`, { include: 'notes' });
    expect(withNotes.body.data.interview.confidentialNotes).toBe('Plovernotes');
    expect(await views()).toBe(2);
    expect(await noteViews()).toBe(1);
    expect((await get(A.hr, `/hrms/exits/${c.id}/interview`, { include: 'everything' })).status).toBe(422);
    // In the database the private notes are not selected unless asked for.
    expect((await ExitInterview.findOne({ tenantId, resignationId: c.id }).setOptions(X).lean()).confidentialNotes).toBeUndefined();
    // Nothing of it for anybody else, and no row at all when nothing was said yet.
    expect((await get(finance, `/hrms/exits/${c.id}/interview`, { include: 'notes' })).status).toBe(403);
    expect(ok(await get(A.hr, `/hrms/exits/${(await mkCase(await newEmp())).id}/interview`)).interview).toBeNull();
  });

  it('is finished with the day, the reason and the rehire answer; clears the clearance item by itself and is safe to repeat', async () => {
    const c = await mkCase(await newEmp());
    expect(item(c, 'exit_interview_done').status).toBe('pending');
    const finish = (body) => put(A.hr, `/hrms/exits/${c.id}/interview`, { complete: true, ...body });
    const a = await finish({});
    expect(a.status).toBe(422);
    expect(JSON.stringify(a.body)).toMatch(/day the interview was held/);
    expect(JSON.stringify((await finish({ conductedOn: ymd(-1) })).body)).toMatch(/reason for leaving/);
    expect(JSON.stringify((await finish({ conductedOn: ymd(-1), reasonForLeaving: 'A better offer' })).body)).toMatch(/hired again/);
    expect((await finish({ conductedOn: ymd(1), reasonForLeaving: 'A better offer', rehireEligible: 'yes' })).status).toBe(422); // not in the future
    expect((await finish({ conductedOn: ymd(-5), reasonForLeaving: 'A better offer', rehireEligible: 'yes' })).status).toBe(422); // not before the resignation
    expect((await finish({ conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'maybe' })).status).toBe(422);
    expect((await finish({ conductedOn: ymd(-1), reasonForLeaving: 'x'.repeat(3001), rehireEligible: 'no' })).status).toBe(422);
    expect((await finish({ conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', conductedBy: finance.id })).status).toBe(422);
    expect(await ExitInterview.countDocuments({ tenantId, resignationId: c.id }).setOptions(X)).toBe(0);
    const done = ok(await finish({ conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes' }));
    expect(done.interview).toMatchObject({ status: 'completed', conductedOn: ymd(-1), conductedBy: { id: A.hr.id }, completedAt: expect.any(String) });
    const now = await caseOf(A.hr, c.id);
    expect(item(now, 'exit_interview_done')).toMatchObject({ status: 'cleared', interview: { status: 'completed' } });
    expect(now.clearance.progress.completed).toBeGreaterThanOrEqual(7);
    expect(now.interview).toMatchObject({ status: 'completed' });
    const again = ok(await finish({}));
    expect(again.interview.changed).toEqual([]);
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id, type: 'interview_completed' }).setOptions(X)).toBe(1);
    expect((await post(A.hr, `/hrms/exits/${c.id}/interview/schedule`, { scheduledFor: `${ymd(3)}T10:00` })).status).toBe(409);
    // Two people writing at once: one row, no server error.
    const c2 = await mkCase(await newEmp());
    const both = await Promise.all([A.hr, A.hr2, A.admin].map((who, i) => put(who, `/hrms/exits/${c2.id}/interview`, { experience: `Said ${i}` })));
    expect(both.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect(both.some((r) => r.status === 200)).toBe(true);
    expect(await ExitInterview.countDocuments({ tenantId, resignationId: c2.id }).setOptions(X)).toBe(1);
    // HR may waive the item (the employee declined), with a reason.
    const c3 = await mkCase(await newEmp());
    expect((await mark(c3, 'exit_interview_done', { status: 'waived' })).status).toBe(422);
    expect(ok(await mark(c3, 'exit_interview_done', { status: 'waived', reason: 'The employee declined' })).item).toMatchObject({ status: 'waived', reason: 'The employee declined' });
    expect(steps(await caseOf(A.hr, c3.id)).interview).toBe('done');
  });
});

// =====================================================================================================
describe('the relieving letter and the experience certificate', () => {
  it('are refused until the case is approved and the clearance is complete, and the answer lists what is missing', async () => {
    const e = await newEmp({ letters: true });
    const c = await mkCase(e);
    const r = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('EXIT_NOT_READY');
    expect(r.body.error.details.missing.map((m) => m.key)).toEqual(['approval', 'pending_expense_claims', 'access_revoked', 'financial_clearance', 'exit_interview_done']);
    expect(r.body.error.message).toMatch(/relieving letter cannot be made yet/i);
    ok(await review(c));
    ok(await approve(c, {}));
    for (const key of ['pending_expense_claims', 'access_revoked']) ok(await mark(c, key, { status: 'cleared' }));
    const partly = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'experience_certificate' });
    expect(partly.status).toBe(409);
    expect(partly.body.error.details.missing.map((m) => m.key)).toEqual(['financial_clearance', 'exit_interview_done']);
    expect(await EmployeeDocument.countDocuments({ tenantId, userId: e.id, type: { $in: ['relieving_letter', 'experience_certificate'] } }).setOptions(X)).toBe(0);
    expect((await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'offer_letter' })).status).toBe(422);
    expect((await post(A.hr, `/hrms/exits/${c.id}/letters`, {})).status).toBe(422);
  });

  it('wait for a paid settlement once a provider is registered, and a provider that fails counts as not paid', async () => {
    const e = await newEmp({ letters: true });
    const c = await mkCase(e);
    ok(await review(c));
    ok(await approve(c, {}));
    for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c, key, { status: 'cleared' }));
    ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
    registerExitProvider('settlement', async () => ({ state: 'approved', label: 'Approved, waiting for payment' }));
    const held = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' });
    expect(held.status).toBe(409);
    expect(held.body.error.details.missing).toEqual([{ key: 'settlement', label: 'Full and final settlement: Approved, waiting for payment' }]);
    registerExitProvider('settlement', async () => { throw new Error('the settlement service is down'); });
    const broken = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' });
    expect(broken.status).toBe(409);
    expect(broken.body.error.details.missing[0].label).toMatch(/could not be read/);
    expect(ok(await get(A.hr, `/hrms/exits/${c.id}`)).settlement).toMatchObject({ registered: true, state: 'unknown', paid: false });
    registerExitProvider('settlement', async (ctx, view) => ({ state: view.caseNo === c.caseNo ? 'paid' : 'draft', label: 'Paid' }));
    expect((await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' })).status).toBe(201);
    expect(() => registerExitProvider('payroll', async () => ({}))).toThrow(/Unknown exit provider/);
    expect(() => registerExitProvider('settlement', 'nope')).toThrow(/is a function/);
  });

  it('are made as ordinary drafts with the last working day from the case, once each, and the H3 routes approve and release them', async () => {
    const { c, e } = await closable();
    const one = await caseOf(A.hr, c.id);
    expect(one.letters).toMatchObject({ released: true, relieving_letter: { state: 'released' }, experience_certificate: { state: 'released' } });
    const docs = await EmployeeDocument.find({ tenantId, userId: e.id, type: { $in: ['relieving_letter', 'experience_certificate'] } }).select('+versions.text').setOptions(X).lean();
    expect(docs).toHaveLength(2);
    for (const d of docs) {
      expect(d.status).toBe('released');
      expect(d.versions.at(-1).text).toContain(letterDate(one.lastWorkingDay));
    }
    // A second letter of a kind is refused while one is on the case; a typed last day is ignored.
    const again = await post(A.hr, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter' });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/already made for this resignation/);
    const e2 = await newEmp({ letters: true });
    const c2 = await mkCase(e2, { resignationDate: ymd(-40), receivedOn: ymd(-40), proposedLastDay: ymd(0) });
    ok(await review(c2));
    ok(await approve(c2, {}));
    for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await mark(c2, key, { status: 'cleared' }));
    ok(await put(A.hr, `/hrms/exits/${c2.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A reason', rehireEligible: 'no', complete: true }));
    const made = ok(await post(A.hr, `/hrms/exits/${c2.id}/letters`, { type: 'relieving_letter', extra: { last_working_day: '1 Jan 1999' } }), 201);
    expect(made.document).toMatchObject({ type: 'relieving_letter', status: 'draft', employee: { id: e2.id } });
    const text = (await EmployeeDocument.findById(made.document.id).select('+versions.text').setOptions(X).lean()).versions[0].text;
    expect(text).toContain(letterDate(ymd(0)));
    expect(text).not.toContain('1 Jan 1999');
    expect(made.letters).toMatchObject({ relieving_letter: { state: 'draft' }, experience_certificate: { state: 'missing' }, released: false });
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c2.id, type: 'letter_made' }).setOptions(X)).toBe(1);
    // A revoked draft makes room for a new one.
    ok(await post(A.hr, `/hrms/documents/${made.document.id}/revoke`, { reason: 'Issued in error' }));
    expect((await post(A.hr, `/hrms/exits/${c2.id}/letters`, { type: 'relieving_letter' })).status).toBe(201);
  });
});

// =====================================================================================================
describe('closing the exit and the account', () => {
  it('is refused until the case is approved, the last day has come, everything is cleared and the letters are released', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    const early = await post(A.hr, `/hrms/exits/${c.id}/complete`);
    expect(early.status).toBe(409);
    expect(early.body.error.message).toMatch(/must approve/);
    ok(await review(c));
    ok(await approve(c, {}));
    const r = await post(A.hr, `/hrms/exits/${c.id}/complete`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('EXIT_NOT_READY');
    expect(r.body.error.details.missing.map((m) => m.key)).toEqual(['last_day', 'pending_expense_claims', 'access_revoked', 'financial_clearance', 'exit_interview_done', 'letters']);
    expect(await User.findById(e.id).setOptions(X).lean()).toMatchObject({ status: 'active' });
    expect((await Resignation.findById(c.id).setOptions(X).lean()).closing.claimedAt).toBeNull();
    registerExitProvider('settlement', async () => ({ state: 'draft', label: 'Draft' }));
    expect((await post(A.hr, `/hrms/exits/${c.id}/complete`)).body.error.details.missing.map((m) => m.key)).toContain('settlement');
  });

  it('closes the sign-in the way the Team page does: sessions revoked, nothing deleted, the records stay, sign-in refused', async () => {
    const { c, e } = await closable();
    await lead(A.hr2.id, { ownerId: e.id }); // a record they created, held by a colleague: it stays
    expect(await Session.countDocuments({ tenantId, userId: e.id, revokedAt: null }).setOptions(X)).toBeGreaterThanOrEqual(1);
    expect((await get(e, '/auth/me')).status).toBe(200);
    const t0 = new Date();
    const done = ok(await post(A.hr2, `/hrms/exits/${c.id}/complete`));
    expect(done).toMatchObject({ case: { id: c.id, status: 'completed' }, forced: false, bypassed: [], accountClosed: true });
    const row = await Resignation.findById(c.id).setOptions(X).lean();
    expect(row).toMatchObject({ status: 'completed', open: false });
    expect(String(row.closing.completedBy)).toBe(A.hr2.id);
    expect(row.closing.forcedBy).toBeNull();
    const user = await User.findById(e.id).setOptions(X).lean();
    expect(user.status).toBe('disabled');
    expect(user.deletedAt).toBeNull();
    expect(await Session.countDocuments({ tenantId, userId: e.id, revokedAt: null }).setOptions(X)).toBe(0);
    expect([401, 403]).toContain((await api.post(`${V}/auth/login`).send({ email: e.email, password: 'Passw0rd!' })).status);
    expect([401, 403]).toContain((await get(e, '/auth/me')).status);
    expect(await Lead.countDocuments({ tenantId, ownerId: e.id }).setOptions(X)).toBe(1); // nothing of theirs was deleted
    expect(await EmployeeDocument.countDocuments({ tenantId, userId: e.id, status: 'released' }).setOptions(X)).toBe(2);
    const detail = await caseOf(A.admin, c.id);
    expect(detail).toMatchObject({ status: 'completed', open: false, closing: { forced: false, completedBy: { id: A.hr2.id } }, account: { status: 'disabled', closed: true } });
    expect(steps(detail)).toMatchObject({ account: 'done', completed: 'done' });
    expect(detail.can).toMatchObject({ edit: false, complete: false, withdraw: false });
    // The same path as the Team page, and the traces of it.
    const trail = await AuditLog.find({ tenantId, createdAt: { $gte: t0 }, $or: [{ action: 'user.update', entityId: e.id }, { action: 'hrms.exit.complete', entityId: c.id }] }).setOptions(X).lean();
    expect(trail.map((x) => x.action).sort()).toEqual(['hrms.exit.complete', 'user.update']);
    expect(trail.find((x) => x.action === 'user.update').changes).toMatchObject({ status: 'disabled' });
    expect((await told(A.hr.id, 'hrms.exit.completed')).some((n) => n.link === `/hrms/exits?exit=${c.id}`)).toBe(true);
    expect((await told(A.hr2.id, 'hrms.exit.completed')).filter((n) => n.link.endsWith(c.id))).toEqual([]); // not the one who did it
    expect(await told(e.id)).toEqual(expect.not.arrayContaining([expect.objectContaining({ type: 'hrms.exit.completed' })]));
    // Safe to repeat: a second call is a 409 and changes nothing; a closed case takes no more work.
    const second = await post(A.hr, `/hrms/exits/${c.id}/complete`);
    expect(second.status).toBe(409);
    expect(second.body.error.message).toMatch(/completed already/);
    expect((await Resignation.findById(c.id).setOptions(X).lean()).closing.completedAt).toEqual(row.closing.completedAt);
    expect(await AuditLog.countDocuments({ tenantId, action: 'user.update', entityId: e.id }).setOptions(X)).toBe(1);
    expect((await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: 'After the end' })).status).toBe(409);
    // A closed account has nothing to resign from.
    expect((await post(A.hr, '/hrms/exits', { userId: e.id, resignationDate: ymd(-1), proposedLastDay: ymd(29), reasonCategory: 'health' })).status).toBe(400);
  });

  it('is safe to race: three closings at once close it once; an account already closed on the Team page is not closed again', async () => {
    const { c, e } = await closable();
    const res = await Promise.all([A.hr, A.hr2, A.admin].map((who) => post(who, `/hrms/exits/${c.id}/complete`)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await AuditLog.countDocuments({ tenantId, action: 'user.update', entityId: e.id }).setOptions(X)).toBe(1);
    expect(await ExitEvent.countDocuments({ tenantId, resignationId: c.id, type: 'completed' }).setOptions(X)).toBe(1);
    const next = await closable();
    ok(await patch(A.org, `/users/${next.e.id}`, { status: 'disabled' }));
    const before = await AuditLog.countDocuments({ tenantId, action: 'user.update', entityId: next.e.id }).setOptions(X);
    ok(await post(A.hr, `/hrms/exits/${next.c.id}/complete`));
    expect(await AuditLog.countDocuments({ tenantId, action: 'user.update', entityId: next.e.id }).setOptions(X)).toBe(before);
    expect((await Resignation.findById(next.c.id).setOptions(X).lean()).status).toBe('completed');
  });

  it('lets only the Super Admin close before everything is done, with a written reason, recorded as forced', async () => {
    const e = await newEmp();
    const c = await approved(e);
    const reason = 'Kestrelforce: the director agreed in writing';
    expect((await post(A.hr, `/hrms/exits/${c.id}/complete`, { force: true, forceReason: reason })).status).toBe(403);
    const none = await post(A.admin, `/hrms/exits/${c.id}/complete`, { force: true });
    expect(none.status).toBe(422);
    expect(JSON.stringify(none.body)).toMatch(/in writing/);
    expect((await post(A.admin, `/hrms/exits/${c.id}/complete`, { force: true, forceReason: 'no' })).status).toBe(422);
    expect(await User.findById(e.id).setOptions(X).lean()).toMatchObject({ status: 'active' });
    const forced = ok(await post(A.admin, `/hrms/exits/${c.id}/complete`, { force: true, forceReason: reason }));
    expect(forced).toMatchObject({ forced: true, accountClosed: true });
    expect(forced.bypassed).toEqual(expect.arrayContaining(['last_day', 'letters', 'access_revoked', 'financial_clearance']));
    const detail = await caseOf(A.admin, c.id);
    expect(detail.closing).toMatchObject({ forced: true, forcedBy: { id: A.admin.id }, forcedReason: reason, bypassed: expect.arrayContaining(['last_day']) });
    expect((await User.findById(e.id).setOptions(X).lean()).status).toBe('disabled');
    const rows = await auditRows(c.id);
    expect(rows.map((r) => r.action)).toContain('hrms.exit.complete.forced');
    expect(rows.map((r) => r.action)).not.toContain('hrms.exit.complete');
    expect(JSON.stringify(rows)).not.toContain('Kestrelforce');
    // It cannot jump a case that is not approved, and "force" when nothing is missing is an ordinary closing.
    const recorded = await mkCase(await newEmp());
    expect((await post(A.admin, `/hrms/exits/${recorded.id}/complete`, { force: true, forceReason: reason })).status).toBe(409);
    const ready = await closable();
    expect(ok(await post(A.admin, `/hrms/exits/${ready.c.id}/complete`, { force: true, forceReason: 'Nothing was pending but I made sure' }))).toMatchObject({ forced: false, bypassed: [] });
  });

  it('refuses to close your own account and the last Super Admin, and leaves the closing of an admin to the Super Admin', async () => {
    // The Super Admin resigns (HR records it): HR cannot close the only Super Admin, and the Super Admin cannot close themselves.
    const mine = await mkCase({ id: A.admin.id });
    ok(await review(mine));
    ok(await approve(mine, {}));
    const byHr = await post(A.hr, `/hrms/exits/${mine.id}/complete`);
    expect(byHr.status).toBe(400);
    expect(byHr.body.error.message).toMatch(/at least one active Super Admin/);
    const self = await post(A.admin, `/hrms/exits/${mine.id}/complete`, { force: true, forceReason: 'Closing my own account' });
    expect(self.status).toBe(400);
    expect(self.body.error.message).toMatch(/cannot close your own account/);
    expect((await User.findById(A.admin.id).setOptions(X).lean()).status).toBe('active');
    expect((await Resignation.findById(mine.id).setOptions(X).lean()).closing.claimedAt).toBeNull();
    ok(await post(A.hr, `/hrms/exits/${mine.id}/withdraw`, { reason: 'Only a check of the rules' }));
    // An admin's account is closed by the Super Admin only; the refusal keeps nothing claimed.
    const ba = await addMember(A.org, 'branch_admin', { branchId: northId, title: 'Branch Admin' });
    ok(await patch(A.hr, `/hrms/employees/${ba.id}/profile`, { employeeCode: `BA-${ba.id.slice(-5)}`, department: 'Branch', joinDate: ymd(-300) }));
    const { c } = await closable(ba);
    const byHr2 = await post(A.hr, `/hrms/exits/${c.id}/complete`);
    expect(byHr2.status).toBe(403);
    expect(byHr2.body.error.message).toMatch(/Only the Super Admin can change an admin/);
    expect((await User.findById(ba.id).setOptions(X).lean()).status).toBe('active');
    expect((await Resignation.findById(c.id).setOptions(X).lean()).closing.claimedAt).toBeNull();
    expect(ok(await post(A.admin, `/hrms/exits/${c.id}/complete`)).accountClosed).toBe(true);
  });
});

// =====================================================================================================
describe('notice tracking and its alerts', () => {
  let N;
  const nrun = (now = new Date()) => tenantStore.run({ tenantId: new mongoose.Types.ObjectId(N.tenantId) }, () => runExitAlerts({ tenantId: new mongoose.Types.ObjectId(N.tenantId), now }));
  const nEmp = () => addMember(N.org, 'sales_executive', { title: 'Sales Executive' });
  const nCase = async (emp, body = {}) => {
    const c = ok(await post(N.hr, '/hrms/exits', { userId: emp.id, resignationDate: ymd(-40), receivedOn: ymd(-40), proposedLastDay: ymd(0), reasonCategory: 'family', ...body }), 201);
    ok(await post(N.hr2, `/hrms/exits/${c.id}/review`, {}));
    ok(await post(N.admin, `/hrms/exits/${c.id}/approve`, {}));
    return c;
  };
  const reminders = (c, userId) => Notification.find({ tenantId: N.tenantId, userId, type: 'hrms.exit.reminder', link: `/hrms/exits?exit=${c.id}` }).setOptions(X).lean();

  beforeAll(async () => {
    const o = await newOrg('Notice');
    await setOrgPlan(o, 'enterprise');
    N = { org: o, admin: { ...o, id: o.user.id }, tenantId: o.user.tenantId };
    N.hr = await addMember(o, 'hr');
    N.hr2 = await addMember(o, 'hr');
    N.mgr = await addMember(o, 'sales_executive');
  });

  it('lists who is serving notice, whose last day is today and whose has passed, computed from the dates', async () => {
    const serving = await nCase(await nEmp(), { resignationDate: ymd(-2), receivedOn: ymd(-2), proposedLastDay: ymd(10) });
    const today = await nCase(await nEmp());
    const late = await nCase(await nEmp());
    await Resignation.updateOne({ _id: late.id }, { $set: { lastDay: ymd(-2), confirmedLastDay: ymd(-2) } }).setOptions(X);
    const withdrawn = await nCase(await nEmp(), { resignationDate: ymd(-2), receivedOn: ymd(-2), proposedLastDay: ymd(20) });
    ok(await post(N.hr, `/hrms/exits/${withdrawn.id}/withdraw`, { reason: 'They stay' }));
    const all = ok(await get(N.hr, '/hrms/exits/notice', { limit: 100 }));
    expect(all.counts).toEqual({ serving: 1, lastDay: 1, overdue: 1, open: 3 });
    expect(all.items.map((x) => [x.id, x.noticeState, x.daysLeft])).toEqual([[late.id, 'overdue', -2], [today.id, 'last_day', 0], [serving.id, 'serving', 10]]);
    expect(all.items[0]).toMatchObject({ caseNo: late.caseNo, lastWorkingDay: ymd(-2), noticeDays: 30, lastDayKind: 'confirmed', clearance: { total: 10 } });
    expect(ok(await get(N.hr, '/hrms/exits/notice', { state: 'overdue' })).items.map((x) => x.id)).toEqual([late.id]);
    expect(ok(await get(N.hr, '/hrms/exits/notice', { state: 'last_day' })).items.map((x) => x.id)).toEqual([today.id]);
    expect(ok(await get(N.hr, '/hrms/exits/notice', { endingWithin: 12 })).items.map((x) => x.id)).toEqual([today.id, serving.id]);
    expect(ok(await get(N.hr, '/hrms/exits/notice', { endingWithin: 5 })).items.map((x) => x.id)).toEqual([today.id]);
    const gone = ok(await get(N.hr, '/hrms/exits/notice', { state: 'withdrawn' }));
    expect(gone.items).toEqual([expect.objectContaining({ id: withdrawn.id, noticeState: 'withdrawn', daysLeft: null })]);
    expect(ok(await get(N.hr, '/hrms/exits', { overdue: 'true' })).items.map((x) => x.id)).toEqual([late.id]);
    expect(ok(await get(N.hr, '/hrms/exits')).counts).toMatchObject({ overdue: 1, open: 3, withdrawn: 1 });
  });

  it('tells HR once per case per state change, never the person or their manager, and keeps going when one case fails', async () => {
    const mgrEmp = await nEmp();
    const e = await addMember(N.org, 'sales_executive', { title: 'Sales Executive', managerId: mgrEmp.id });
    const c = await nCase(e);
    const t0 = new Date();
    const first = await nrun();
    expect(first.notified).toBeGreaterThanOrEqual(1);
    for (const who of [N.hr, N.hr2, N.admin]) {
      const rows = await reminders(c, who.id);
      expect(rows, who.id).toHaveLength(1);
      expect(rows[0]).toMatchObject({ title: 'Last working day is today', body: expect.stringContaining(c.caseNo), link: `/hrms/exits?exit=${c.id}` });
    }
    for (const who of [e, mgrEmp, N.mgr]) expect((await Notification.find({ tenantId: N.tenantId, userId: who.id, type: 'hrms.exit.reminder', createdAt: { $gte: t0 } }).setOptions(X).lean())).toEqual([]);
    // Again, and twice at the same moment: nothing more.
    await nrun();
    await Promise.all([nrun(), nrun()]);
    expect(await reminders(c, N.hr.id)).toHaveLength(1);
    expect(await ExitEvent.countDocuments({ tenantId: N.tenantId, resignationId: c.id, type: 'reminded' }).setOptions(X)).toBe(1);
    // The last day passes: one more notice, marked important, then nothing; a moved last day is told again.
    await Resignation.updateOne({ _id: c.id }, { $set: { lastDay: ymd(-3) } }).setOptions(X);
    await Promise.all([nrun(), nrun()]);
    const all = await reminders(c, N.hr2.id);
    expect(all.map((n) => n.title).sort()).toEqual(['Last working day has passed', 'Last working day is today']);
    expect(all.find((n) => n.title === 'Last working day has passed')).toMatchObject({ priority: 'important' });
    await nrun();
    expect(await reminders(c, N.hr2.id)).toHaveLength(2);
    await Resignation.updateOne({ _id: c.id }, { $set: { lastDay: ymd(-2) } }).setOptions(X);
    await nrun();
    expect(await reminders(c, N.hr2.id)).toHaveLength(3);
    // A closed case is never told about.
    await Resignation.updateOne({ _id: c.id }, { $set: { open: false, status: 'withdrawn', lastDay: ymd(-1) } }).setOptions(X);
    await nrun();
    expect(await reminders(c, N.hr2.id)).toHaveLength(3);
    // One case that fails does not hold back the others, and it is told on the next run.
    const bad = await nCase(await nEmp());
    const good = await nCase(await nEmp());
    const original = Resignation.findOneAndUpdate.bind(Resignation);
    const spy = vi.spyOn(Resignation, 'findOneAndUpdate').mockImplementation((filter, ...rest) => {
      if (String(filter?._id) === bad.id) throw new Error('boom');
      return original(filter, ...rest);
    });
    const broken = await nrun();
    spy.mockRestore();
    expect(broken.failed).toBe(1);
    expect(await reminders(good, N.hr.id)).toHaveLength(1);
    expect(await reminders(bad, N.hr.id)).toHaveLength(0);
    await nrun();
    expect(await reminders(bad, N.hr.id)).toHaveLength(1);
    expect(await reminders(good, N.hr.id)).toHaveLength(1);
  });

  it('does not tell an HR person about their own exit, and puts the claim back when nobody could be told', async () => {
    const leaver = await addMember(N.org, 'hr');
    const c = await nCase(leaver);
    await nrun();
    expect(await reminders(c, leaver.id)).toEqual([]);
    expect(await reminders(c, N.hr.id)).toHaveLength(1);
    // A company whose only person with hrms.manage is the leaver (its Super Admin): nobody to tell, so the claim is kept open for the next run.
    const solo = await newOrg('Solo');
    await setOrgPlan(solo, 'enterprise');
    const soloTenant = new mongoose.Types.ObjectId(solo.user.tenantId);
    const sc = ok(await post(solo, '/hrms/exits', { userId: solo.user.id, resignationDate: ymd(-40), receivedOn: ymd(-40), proposedLastDay: ymd(0), reasonCategory: 'retirement' }), 201);
    ok(await post(solo, `/hrms/exits/${sc.id}/review`, {}));
    ok(await post(solo, `/hrms/exits/${sc.id}/approve`, {}));
    const res = await tenantStore.run({ tenantId: soloTenant }, () => runExitAlerts({ tenantId: soloTenant, now: new Date() }));
    expect(res).toMatchObject({ today: 1, notified: 0 });
    expect(await Notification.countDocuments({ tenantId: soloTenant, type: 'hrms.exit.reminder' }).setOptions(X)).toBe(0);
    expect((await Resignation.findById(sc.id).setOptions(X).lean()).alerts.today).toBeNull();
  });
});

// =====================================================================================================
describe('a backup and the older audit readers', () => {
  const binaryRes = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
  const download = async (who) => {
    const r = await api.get(`${V}/backup/download`).set(who.auth).buffer(true).parse(binaryRes);
    expect(r.status).toBe(200);
    const z = unzipSync(new Uint8Array(r.body));
    const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
    return [
      ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
      ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
    ].join('\n');
  };

  it('leaves the exit tables, the notices and the numbering out of a backup for someone who is not HR; the Super Admin gets them', async () => {
    const c = await mkCase(await newEmp(), { reasonText: 'Kestrelmove to another town', remarks: 'Plovermark on the file' });
    ok(await review(c));
    ok(await approve(c, {}));
    ok(await post(A.hr, `/hrms/exits/${c.id}/notes`, { text: 'Ospreyconversation with the director' }), 201);
    ok(await mark(c, 'access_revoked', { status: 'cleared', notes: 'Egretnote from IT' }));
    ok(await put(A.hr, `/hrms/exits/${c.id}/interview`, { reasonForLeaving: 'Herontalk about pay', confidentialNotes: 'Curlewprivate' }));
    const markers = /Kestrelmove|Plovermark|Ospreyconversation|Egretnote|Herontalk|Curlewprivate|hrms\.exit\.[a-z]|exit:\d{4}/;
    const others = await download(keeper);
    const hit = markers.exec(others);
    expect(hit ? others.slice(Math.max(0, hit.index - 200), hit.index + 200) : null).toBeNull();
    expect(others).not.toContain(c.caseNo);
    const own = await download(A.admin);
    for (const word of ['Kestrelmove', 'Plovermark', 'Ospreyconversation', 'Egretnote', 'Herontalk', c.caseNo]) expect(own, word).toContain(word);
    expect(own).toMatch(/exit:\d{4}/);
    // The interviewer's private notes are never selected by a backup (the field is select:false): they are in nobody's copy.
    expect(own).not.toContain('Curlewprivate');
  });

  it('leaves the traces out of the dashboard activity and the audit log viewer, and keeps them for HR and the Super Admin', async () => {
    const c = await mkCase(await newEmp(), { remarks: 'Bitternmark' });
    await caseOf(A.hr, c.id);
    const viewer = JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100 })));
    expect(viewer).not.toMatch(/hrms\.exit|Resignation|EXT-\d{4}/);
    expect(JSON.stringify(ok(await get(finance, '/dashboard')).activity)).not.toMatch(/hrms\.exit|Resignation|EXT-\d{4}/);
    expect(JSON.stringify(ok(await get(A.hr, '/hrms/audit', { limit: 100 })))).toMatch(/hrms\.exit/);
    expect(JSON.stringify(ok(await get(A.admin, '/audit-logs', { limit: 100 })))).toMatch(/hrms\.exit/);
  });

  it('keeps an HR person\'s own case out of what they could download', async () => {
    const { exitBackupFilters } = await import('../src/modules/hrms/exit-backup.js');
    const leaver = await addMember(A.org, 'hr');
    const c = await mkCase(leaver);
    const ctx = (over) => ({ tenantId, userId: new mongoose.Types.ObjectId(leaver.id), roleKey: 'hr', permissions: new Set(['hrms.manage']), ...over });
    expect(await exitBackupFilters.Resignation(ctx())).toEqual({ userId: { $ne: new mongoose.Types.ObjectId(leaver.id) } });
    expect(await exitBackupFilters.Resignation(ctx({ roleKey: 'tenant_admin' }))).toEqual({});
    expect(await exitBackupFilters.Resignation(ctx({ permissions: new Set() }))).toEqual({ _id: { $in: [] } });
    const own = await exitBackupFilters.ExitEvent(ctx());
    expect(own.resignationId.$nin.map(String)).toEqual([c.id]);
    const audit = await exitBackupFilters.AuditLog(ctx());
    expect(audit.$nor[0]).toMatchObject({ entity: 'Resignation' });
    expect((await exitBackupFilters.Notification(ctx({ permissions: new Set() }))).type.$not.test('hrms.exit.new')).toBe(true);
    expect((await exitBackupFilters.Counter(ctx({ permissions: new Set() }))).key.$not.test('exit:2027')).toBe(true);
    expect(await Counter.countDocuments({ tenantId, key: /^exit:/ }).setOptions(X)).toBeGreaterThanOrEqual(1);
  });
});

// =====================================================================================================
describe('the demo seed', () => {
  it('makes three sample resignations once, through the same services, and closes no demo login', async () => {
    const o = await newOrg('ExitSeed');
    await setOrgPlan(o, 'enterprise');
    const tid = new mongoose.Types.ObjectId(o.user.tenantId);
    const hr = await addMember(o, 'hr');
    const team = [];
    const tokens = new Map();
    for (const key of ['hr', 'karthik', 'divya', 'prakash', 'finance', 'staff']) {
      const m = key === 'hr' ? hr : await addMember(o, key === 'finance' ? 'finance' : key === 'staff' ? 'staff' : 'sales_executive');
      await User.updateOne({ _id: m.id }, { $set: { email: `${key}@demo.local` } }).setOptions(X);
      team.push({ _id: m.id, email: `${key}@demo.local` });
      tokens.set(String(m.id), m.token);
    }
    tokens.set(String(o.user.id), o.token);
    const users = { admin: { _id: o.user.id, email: 'admin@demo.local' }, team };
    const ctxFor = (u) => buildContext(tokens.get(String(u._id)));
    const karthik = team.find((u) => u.email === 'karthik@demo.local');
    await tenantStore.run({ tenantId: tid }, () => Lead.create({ tenantId: tid, leadNo: (leadNo += 1), firstName: 'Seed', lastName: 'Lead', assigneeId: karthik._id, stage: 'New Enquiry' }));
    await seedExits({ users, ctxFor });
    const rows = await Resignation.find({ tenantId: tid }).setOptions(X).lean();
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.sample === true)).toBe(true);
    const by = Object.fromEntries(rows.map((r) => [team.find((u) => String(u._id) === String(r.userId)).email.split('@')[0], r]));
    expect(Object.keys(by).sort()).toEqual(['divya', 'karthik', 'prakash']);
    expect(by.divya.status).toBe('recorded');
    expect(by.karthik.status).toBe('approved');
    expect(by.prakash.status).toBe('under_review');
    expect(rows.some((r) => r.status === 'completed')).toBe(false);
    for (const M of [ExitClearanceItem, ExitEvent, ExitInterview]) {
      const all = await M.find({ tenantId: tid }).setOptions(X).lean();
      expect(all.length, M.modelName).toBeGreaterThan(0);
      expect(all.every((x) => x.sample === true), M.modelName).toBe(true);
    }
    expect(await ExitClearanceItem.countDocuments({ tenantId: tid }).setOptions(X)).toBe(30);
    const k = ok(await get({ auth: { Authorization: `Bearer ${o.token}` } }, `/hrms/exits/${by.karthik._id}`));
    expect(item(k, 'work_handover')).toMatchObject({ status: 'pending', counts: { leads: 1 } });
    expect(item(k, 'pending_expense_claims').status).toBe('cleared');
    expect(item(k, 'access_revoked').status).toBe('pending');
    expect(steps(k)).toMatchObject({ review: 'done', approval: 'done', handover: 'current' });
    expect(k.managementNotes).toHaveLength(1);
    const p = ok(await get({ auth: { Authorization: `Bearer ${o.token}` } }, `/hrms/exits/${by.prakash._id}/interview`));
    expect(p.interview).toMatchObject({ status: 'completed', rehireEligible: 'yes' });
    // Nobody is closed: every demo login can still sign in, and the notice is not yet over.
    const states = await User.find({ tenantId: tid }).setOptions(X).lean();
    expect(states.every((u) => u.status === 'active')).toBe(true);
    expect(by.karthik.lastDay > ymd(0)).toBe(true);
    // Run again: nothing is added.
    await seedExits({ users, ctxFor });
    expect(await Resignation.countDocuments({ tenantId: tid }).setOptions(X)).toBe(3);
    expect(await ExitClearanceItem.countDocuments({ tenantId: tid }).setOptions(X)).toBe(30);
    expect(await ExitInterview.countDocuments({ tenantId: tid }).setOptions(X)).toBe(1);
  });
});
