import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification, FileObject, Counter, User, nextSeq } from '../src/models/index.js';
import { Grievance } from '../src/modules/hrms/grievance-models.js';
import { seedGrievances } from '../src/modules/hrms/grievance-seed.js';
import { buildContext } from '../src/middleware/auth.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * Phase H2 of the HRMS (docs/HRMS_PLAN.md): feedback, complaints and grievances. The employee sends and follows
 * their own tickets; HR and the Super Admin work the ones the visibility rule lets them see; nobody else sees
 * any. Every word that must not leak (the subject, the description, a reply, an internal note, the resolution)
 * carries a marker, and the tests look for the markers where they must not be.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const year = Number(new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 4));
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const MARKERS = { subject: 'pelican', description: 'zebra', reply: 'otter', note: 'wombat', resolution: 'lynx', employee: 'heron' };
const secrets = Object.values(MARKERS);

const body = (extra = {}) => ({
  category: 'workplace_complaint', subject: `The ${MARKERS.subject} tap leaks`,
  description: `The tap in the pantry leaks and a ${MARKERS.description} was seen near it, so the floor is wet.`, ...extra,
});
const send = (who, extra) => api.post(`${V}/hrms/my/feedback`).set(who.auth).send(body(extra));
const submit = async (who, extra) => ok(await send(who, extra), 201);
const myTicket = async (who, id) => ok(await api.get(`${V}/hrms/my/feedback/${id}`).set(who.auth));
const myList = async (who, query = {}) => ok(await api.get(`${V}/hrms/my/feedback`).query(query).set(who.auth));
const ticket = async (who, id) => ok(await api.get(`${V}/hrms/grievances/${id}`).set(who.auth));
const inbox = async (who, query = {}) => ok(await api.get(`${V}/hrms/grievances`).query({ limit: 100, ...query }).set(who.auth));
const inboxIds = async (who, query) => (await inbox(who, query)).items.map((i) => i.id).sort();
const post = (who, path, data = {}) => api.post(`${V}${path}`).set(who.auth).send(data);
const mine = (path) => `/hrms/my/feedback/${path}`;
const off = (path) => `/hrms/grievances/${path}`;
const told = async (who, id, type) => Notification.find({ userId: who.id, link: new RegExp(String(id)), ...(type ? { type } : {}) }).setOptions(X).sort({ createdAt: 1 }).lean();
const setContact = (admin, who) => api.put(`${V}/hrms/grievances/settings`).set(admin.auth).send({ escalationUserId: who ? who.id : null });

/** A company with the people the rules are about. */
async function team(name) {
  const org = await newOrg(name);
  await setOrgPlan(org, 'enterprise');
  const t = { org, tenantId: org.user.tenantId, admin: { ...org, id: org.user.id } };
  t.admin2 = await addMember(org, 'tenant_admin');
  for (const k of ['hr1', 'hr2', 'hr3']) t[k] = await addMember(org, 'hr');
  const north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  t.mgr = await addMember(org, 'branch_admin', { branchId: north });
  t.sales = await addMember(org, 'sales_executive');
  t.tech = await addMember(org, 'technician');
  t.staff = await addMember(org, 'staff');
  t.finance = await addMember(org, 'finance');
  return t;
}

/** A ticket written straight to the database (no notification, no rate limit): for tests of rules, not of sending. */
async function plant(t, by, extra = {}) {
  const seq = await nextSeq(t.tenantId, `grievance:${year}`);
  const category = extra.category || 'workplace_complaint';
  return Grievance.create({
    tenantId: t.tenantId, ticketId: `GRV-${year}-${String(seq).padStart(4, '0')}`, year, seq, submittedBy: by.id, kind: 'complaint', category,
    subject: `${MARKERS.subject} ${seq}`, description: `${MARKERS.description} ${seq}`, concerns: 'none', sensitive: false, status: 'submitted',
    timeline: [{ at: new Date(), from: null, to: 'submitted', by: 'employee', userId: by.id }], ...extra,
  });
}

/** A vendor, distributor and dealer, each with a portal login that has accepted its invitation. */
async function partnerLogins(o) {
  const accept = async (link) => bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(link).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
  const v = ok(await api.post(`${V}/billing/vendors`).set(o.auth).send({ name: 'Grievance Vendor', phone: '9840077101' }), 201);
  const addV = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(o.auth).send({ name: 'Vendor Login', email: mail('vendor') }), 201);
  const make = async (kind, name, phone) => {
    const c = ok(await api.post(`${V}/customers`).set(o.auth).send({ name, phone, company: name }), 201);
    const p = ok(await api.post(`${V}/partners/network`).set(o.auth).send({ customerId: c.id, kind }), 201);
    const add = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(o.auth).send({ name: `${name} Login`, email: mail(kind) }), 201);
    return { auth: await accept(add.devInviteLink) };
  };
  return { vendor: { auth: await accept(addV.devInviteLink) }, distributor: await make('distributor', 'Grievance Distributor', '9840077102'), dealer: await make('dealer', 'Grievance Dealer', '9840077103') };
}

const upload = (who, { purpose = 'hr.grievance', type = 'image/png', name = 'proof.png', data = PNG } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const rawBytes = (url) => api.get(url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

// ======================================================================================================
// Sending
// ======================================================================================================

describe('sending a ticket', () => {
  let T, other, otherStaff;
  beforeAll(async () => {
    T = await team('Sending');
    other = await newOrg('Neighbour');
    await setOrgPlan(other, 'enterprise');
    otherStaff = await addMember(other, 'staff');
  });

  it('a ticket gets the next id of its company and year, and the sender reads only what is theirs, without anything internal', async () => {
    const a = await submit(T.sales);
    const b = await submit(T.tech, { category: 'improvement_suggestion' });
    expect(a.ticketId).toMatch(new RegExp(`^GRV-${year}-\\d{4}$`));
    expect(Number(b.ticketId.slice(-4))).toBe(Number(a.ticketId.slice(-4)) + 1);
    // Another company has its own numbering, from one.
    expect((await submit(otherStaff)).ticketId).toBe(`GRV-${year}-0001`);
    expect(a).toMatchObject({
      status: 'submitted', statusLabel: 'Submitted', kind: 'complaint', category: 'workplace_complaint', concerns: 'none', officer: null,
      canReply: true, canAcknowledge: false, canRequestReopen: false, thread: [], attachments: [],
    });
    expect(b).toMatchObject({ kind: 'feedback', categoryLabel: 'Improvement suggestion' });
    expect(a.steps.map((s) => s.key)).toEqual(['submitted', 'in_review', 'waiting_employee', 'resolved', 'acknowledged', 'closed', 'reopened']);
    expect(a.steps[0]).toMatchObject({ current: true, at: expect.any(String) });
    expect(a.timeline).toEqual([expect.objectContaining({ status: 'submitted', by: 'you' })]);
    // What the sender is never given: the priority, who handles it, who sent it (it is theirs), whether it is confidential, any id of an officer.
    for (const key of ['priority', 'priorityRank', 'assignedTo', 'assignedBy', 'submittedBy', 'sensitive', 'sample', 'fileIds']) expect(a, key).not.toHaveProperty(key);
    // Their list shows it; another person's list does not.
    expect((await myList(T.sales)).items.map((i) => i.id)).toEqual([a.id]);
    expect((await myList(T.tech)).items.map((i) => i.id)).toEqual([b.id]);
    expect((await myList(T.staff)).items).toEqual([]);
    expect((await myList(T.sales)).items[0]).not.toHaveProperty('description');
    // The form's options come with the list: the nine categories, the three answers to "who is it about", the limits.
    const options = await myList(T.sales);
    expect(options.categories.map((c) => c.key)).toEqual(['general_feedback', 'improvement_suggestion', 'workplace_complaint', 'salary_concern', 'management_concern', 'harassment', 'it_infrastructure', 'leave_attendance', 'confidential_grievance']);
    expect(options.concerns.map((c) => c.key)).toEqual(['none', 'hr', 'super_admin']);
    expect(options.limits).toMatchObject({ perHour: 10, files: 5 });
  });

  it('the kind and the confidentiality are worked out, not chosen', async () => {
    const t = T;
    const rows = {};
    const cases = [
      ['general_feedback'], ['improvement_suggestion'], ['workplace_complaint'], ['salary_concern'], ['management_concern'], ['harassment'],
      ['it_infrastructure'], ['leave_attendance'], ['confidential_grievance'], ['workplace_complaint', 'hr'], ['general_feedback', 'super_admin'],
    ];
    for (const [index, [category, concerns]] of cases.entries()) {
      // Eleven tickets are more than one person may send in an hour: the last one comes from somebody else.
      const made = await submit(index < 10 ? t.staff : t.finance, { category, ...(concerns ? { concerns } : {}) });
      rows[`${category}${concerns ? `/${concerns}` : ''}`] = await Grievance.findOne({ ticketId: made.ticketId, tenantId: t.tenantId }).lean();
    }
    const brief = Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, [r.kind, r.sensitive]]));
    expect(brief).toEqual({
      general_feedback: ['feedback', false], improvement_suggestion: ['feedback', false], workplace_complaint: ['complaint', false], salary_concern: ['complaint', false],
      management_concern: ['complaint', true], harassment: ['complaint', true], it_infrastructure: ['feedback', false], leave_attendance: ['complaint', false],
      confidential_grievance: ['complaint', true], 'workplace_complaint/hr': ['complaint', true], 'general_feedback/super_admin': ['feedback', true],
    });
    expect(rows['workplace_complaint/hr'].concerns).toBe('hr');
    expect(rows.general_feedback.priority).toBe('medium');
  });

  it('ids are unique and in step when many are sent at once, and a bad form is refused', async () => {
    const o = await team('Parallel');
    const made = await Promise.all([o.staff, o.sales, o.tech, o.finance, o.mgr].map((who) => submit(who)));
    const numbers = made.map((m) => Number(m.ticketId.slice(-4))).sort((x, y) => x - y);
    expect(numbers).toEqual([1, 2, 3, 4, 5]);
    expect(await Grievance.countDocuments({ tenantId: o.tenantId }).setOptions(X)).toBe(5);
    const bad = async (extra, pattern) => {
      const r = await send(o.staff, extra);
      expect(r.status, JSON.stringify(extra)).toBe(422);
      expect(JSON.stringify(r.body)).toMatch(pattern);
    };
    await bad({ category: 'gossip' }, /what this is about/i);
    await bad({ subject: 'Hi' }, /subject/i);
    await bad({ description: 'Short' }, /few words/i);
    await bad({ concerns: 'the_board' }, /who this is about/i);
    await bad({ fileIds: Array.from({ length: 6 }, () => '507f1f77bcf86cd799439011') }, /up to 5 files/i);
    expect(await Grievance.countDocuments({ tenantId: o.tenantId }).setOptions(X)).toBe(5);
  });
});

// ======================================================================================================
// The limit on sending
// ======================================================================================================

describe('the limit on sending', () => {
  let T;
  beforeAll(async () => { T = await team('Limit'); });

  it('one person sends ten tickets an hour; the eleventh is refused with a clear answer, and it holds when they are sent at once', async () => {
    const spam = await addMember(T.org, 'staff');
    for (let i = 0; i < 10; i += 1) expect((await send(spam)).status, `ticket ${i + 1}`).toBe(201);
    const refused = await send(spam);
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('TOO_MANY');
    expect(refused.body.error.message).toMatch(/already sent 10 tickets this hour/i);
    expect(new Date(refused.body.error.details.nextAt).getTime()).toBeGreaterThan(Date.now());
    expect(await Grievance.countDocuments({ tenantId: T.tenantId, submittedBy: spam.id }).setOptions(X)).toBe(10);
    // Somebody else is not held back by it.
    expect((await send(T.sales)).status).toBe(201);
    // At once: twelve requests, exactly ten go through.
    const rush = await addMember(T.org, 'staff');
    const results = await Promise.all(Array.from({ length: 12 }, () => send(rush)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.status === 429)).toHaveLength(2);
    expect(await Grievance.countDocuments({ tenantId: T.tenantId, submittedBy: rush.id }).setOptions(X)).toBe(10);
    // The next hour begins afresh.
    await Counter.deleteMany({ tenantId: T.tenantId, key: { $regex: '^grievance-rate:' } }).setOptions(X);
    expect((await send(spam)).status).toBe(201);
  });

  it('a form that is refused does not use up one of the ten', async () => {
    const one = await addMember(T.org, 'staff');
    for (let i = 0; i < 12; i += 1) expect((await send(one, { subject: 'No' })).status).toBe(422);
    for (let i = 0; i < 10; i += 1) expect((await send(one)).status, `ticket ${i + 1}`).toBe(201);
  });
});

// ======================================================================================================
// Who sees which ticket
// ======================================================================================================

describe('who sees which ticket', () => {
  let T, A, B, C, D, E, F, all, partners, other, otherHr, names;
  const officers = () => ({ admin: T.admin, admin2: T.admin2, hr1: T.hr1, hr2: T.hr2, hr3: T.hr3 });
  /** Each officer's inbox is exactly `expected`, and opening any ticket agrees with the list. */
  async function expectInboxes(expected, label) {
    for (const [name, who] of Object.entries(officers())) {
      const want = expected[name].map((t) => String(t._id)).sort();
      expect(await inboxIds(who), `${label}: ${name} list`).toEqual(want);
      for (const t of all) {
        const r = await api.get(`${V}/hrms/grievances/${t._id}`).set(who.auth);
        expect(r.status, `${label}: ${name} opens ${t.subject}`).toBe(want.includes(String(t._id)) ? 200 : 404);
      }
    }
  }

  beforeAll(async () => {
    T = await team('Matrix');
    partners = await partnerLogins(T.org);
    other = await newOrg('Elsewhere');
    await setOrgPlan(other, 'enterprise');
    otherHr = await addMember(other, 'hr');
    const s = T.sales;
    A = await plant(T, s, { subject: `${MARKERS.subject} an ordinary complaint` });
    B = await plant(T, s, { subject: `${MARKERS.subject} a harassment complaint`, category: 'harassment', sensitive: true });
    C = await plant(T, s, { subject: `${MARKERS.subject} about HR`, concerns: 'hr', sensitive: true });
    D = await plant(T, s, { subject: `${MARKERS.subject} about the Super Admin`, concerns: 'super_admin', sensitive: true });
    E = await plant(T, T.tech, { subject: `${MARKERS.subject} somebody else's complaint` });
    F = await plant(T, s, { subject: `${MARKERS.subject} a management concern`, category: 'management_concern', sensitive: true, assignedTo: T.hr1.id });
    all = [A, B, C, D, E, F];
    names = Object.fromEntries(await Promise.all(['sales', 'tech'].map(async (k) => [k, (await User.findById(T[k].id).setOptions(X).lean()).name])));
  });

  it('with no escalation contact: HR sees the ordinary ones, the Super Admin the confidential ones, and each is hidden from the people it is about', async () => {
    await expectInboxes({
      admin: [A, B, C, E, F], admin2: [A, B, C, E, F], // not D: it is about the Super Admin
      hr1: [A, D, E, F], // assigned F by the Super Admin
      hr2: [A, D, E], hr3: [A, D, E], // not B, C, F
    }, 'no contact');
  });

  it('naming the escalation contact adds exactly the complaints about HR and about the Super Admin to what that person reads', async () => {
    expect(ok(await setContact(T.admin, T.hr3))).toMatchObject({ escalationUserId: T.hr3.id, escalationUser: { id: T.hr3.id }, canEdit: true });
    await expectInboxes({ admin: [A, B, C, E, F], admin2: [A, B, C, E, F], hr1: [A, D, E, F], hr2: [A, D, E], hr3: [A, C, D, E] }, 'hr3 is the contact');
    // A Super Admin who is the contact reads the complaints about the Super Admin too; the other Super Admin still does not, and HR 3 is back to ordinary HR.
    ok(await setContact(T.admin, T.admin2));
    await expectInboxes({ admin: [A, B, C, E, F], admin2: [A, B, C, D, E, F], hr1: [A, D, E, F], hr2: [A, D, E], hr3: [A, D, E] }, 'admin2 is the contact');
    ok(await setContact(T.admin, null));
    await expectInboxes({ admin: [A, B, C, E, F], admin2: [A, B, C, E, F], hr1: [A, D, E, F], hr2: [A, D, E], hr3: [A, D, E] }, 'the contact cleared');
  });

  it('the sender reads their own tickets, and only them; an officer is not the sender', async () => {
    expect((await myList(T.sales)).items.map((i) => i.id).sort()).toEqual([A, B, C, D, F].map((t) => String(t._id)).sort());
    expect((await myList(T.tech)).items.map((i) => i.id)).toEqual([String(E._id)]);
    for (const who of [T.tech, T.hr1, T.hr2, T.admin, T.finance, T.mgr]) {
      for (const [method, tail, data] of [['get', ''], ['post', '/reply', { text: 'hello there' }], ['post', '/acknowledge'], ['post', '/reopen-request', { reason: 'Not settled yet' }]]) {
        const r = await api[method](`${V}/hrms/my/feedback/${A._id}${tail}`).set(who.auth).send(data);
        expect(r.status, `${who.email} ${method} ${tail}`).toBe(404);
      }
    }
    // The sender is not an officer: the inbox and its tickets answer 403 (no hrms.manage).
    expect((await api.get(`${V}/hrms/grievances/${A._id}`).set(T.sales.auth)).status).toBe(403);
    // An officer's own ticket is not in their inbox (nobody works their own complaint), and is theirs under /my.
    const own = await plant(T, T.hr2, { subject: `${MARKERS.subject} HR 2's own complaint` });
    expect(await inboxIds(T.hr2)).not.toContain(String(own._id));
    expect((await api.get(`${V}/hrms/grievances/${own._id}`).set(T.hr2.auth)).status).toBe(404);
    expect((await myList(T.hr2)).items.map((i) => i.id)).toEqual([String(own._id)]);
    expect(await inboxIds(T.hr1)).toContain(String(own._id));
    await Grievance.deleteOne({ _id: own._id }).setOptions(X);
  });

  it('nobody else gets anything: managers, branch admins, Finance, other employees, partner logins and other companies', async () => {
    for (const [name, who] of Object.entries({ mgr: T.mgr, finance: T.finance, sales: T.sales, tech: T.tech })) {
      for (const [method, path, data] of [
        ['get', off(''), undefined], ['get', off(A._id), undefined], ['get', off('export'), undefined], ['get', off('settings'), undefined],
        ['patch', off(A._id), { priority: 'high' }], ['post', off(`${A._id}/reply`), { text: 'Hello there' }], ['post', off(`${A._id}/status`), { to: 'in_review' }],
      ]) {
        const r = await api[method](`${V}${path}`.replace(/\/$/, '')).set(who.auth).send(data);
        expect(r.status, `${name} ${method} ${path}`).toBe(403);
        expect(r.body.error.message, `${name} ${method} ${path}`).toMatch(/hrms\.manage/);
      }
    }
    for (const [name, who] of Object.entries(partners)) {
      for (const path of ['/hrms/grievances', `/hrms/grievances/${A._id}`, '/hrms/my/feedback', `/hrms/my/feedback/${A._id}`]) {
        const r = await api.get(`${V}${path}`).set(who.auth);
        expect(r.status, `${name} ${path}`).toBe(403);
        expect(r.body.error.message, `${name} ${path}`).toMatch(/partner portal/i);
      }
      expect((await send(who)).status).toBe(403);
    }
    // Another company's HR and Super Admin have the permission, and find nothing of ours.
    for (const who of [other, otherHr]) {
      expect((await inbox(who)).items).toEqual([]);
      expect((await inbox(who)).counts.total).toBe(0);
      for (const t of all) {
        expect((await api.get(`${V}/hrms/grievances/${t._id}`).set(who.auth)).status, `other company ${t.subject}`).toBe(404);
        expect((await api.get(`${V}/hrms/my/feedback/${t._id}`).set(who.auth)).status).toBe(404);
        expect((await post(who, off(`${t._id}/reply`), { text: 'Hello there' })).status).toBe(404);
      }
    }
  });

  it('a ticket the caller may not see cannot be changed in any way: every write answers 404 and nothing moves', async () => {
    const snapshot = async (t) => { const d = await Grievance.findById(t._id).setOptions(X).lean(); return JSON.stringify([d.status, d.priority, d.assignedTo, d.thread, d.timeline, d.resolution, d.closeReason, d.reopenRequests, d.fileIds]); };
    const cases = [[T.hr2, B], [T.hr2, C], [T.hr2, F], [T.admin, D], [T.admin2, D], [T.hr1, B], [T.hr1, C]];
    for (const [who, t] of cases) {
      const before = await snapshot(t);
      for (const [method, tail, data] of [
        ['get', ''], ['patch', '', { priority: 'urgent' }], ['post', '/assign', { userId: who.id }], ['post', '/status', { to: 'in_review' }], ['post', '/reply', { text: 'Hello there' }],
        ['post', '/note', { text: 'A note about it' }], ['post', '/resolve', { resolution: 'It is all settled' }], ['post', '/close', { reason: 'Closing it now' }],
        ['post', '/reopen/decide', { decision: 'approve' }], ['get', `/files/${'507f1f77bcf86cd799439011'}`],
      ]) {
        const r = await api[method](`${V}/hrms/grievances/${t._id}${tail}`).set(who.auth).send(data);
        expect(r.status, `${who.email} ${method} ${tail} on ${t.subject}`).toBe(404);
        expect(JSON.stringify(r.body)).not.toMatch(/pelican|zebra/i);
      }
      expect(await snapshot(t), `${who.email} on ${t.subject}`).toBe(before);
    }
  });

  it('the numbers follow the same rule: the counts, the overview and the search never give a hidden ticket away', async () => {
    const counts = async (who) => (await inbox(who)).counts;
    expect(await counts(T.admin)).toMatchObject({ total: 5, open: 5, unassigned: 4, byStatus: { submitted: 5 } });
    expect(await counts(T.hr1)).toMatchObject({ total: 4, unassigned: 3, assignedToMe: 1 });
    expect(await counts(T.hr2)).toMatchObject({ total: 3, unassigned: 3, assignedToMe: 0 });
    for (const [who, total] of [[T.admin, 5], [T.hr1, 4], [T.hr2, 3]]) expect(ok(await api.get(`${V}/hrms/overview`).set(who.auth)).grievances.total).toBe(total);
    // Filtering never widens it either.
    expect((await inbox(T.hr2, { status: 'submitted' })).items).toHaveLength(3);
    expect((await inbox(T.hr2, { priority: 'medium' })).items).toHaveLength(3);
    expect((await inbox(T.hr2, { assignedTo: T.hr1.id })).items).toEqual([]); // F is assigned to hr1, and hidden from hr2
    expect((await inbox(T.hr2, { assignedTo: 'none' })).items).toHaveLength(3);
    // Words find the ticket id of anything the caller sees, and the subject of an ordinary ticket only: a confidential one is not searchable by its subject.
    const bySubject = (await inbox(T.admin, { q: MARKERS.subject })).items.map((i) => i.id).sort();
    expect(bySubject).toEqual([A, E].map((t) => String(t._id)).sort());
    expect((await inbox(T.admin, { q: B.ticketId })).items.map((i) => i.id)).toEqual([String(B._id)]);
    expect((await inbox(T.hr2, { q: B.ticketId })).items).toEqual([]);
    expect((await inbox(T.hr2, { q: 'GRV' })).items).toHaveLength(3);
    const paged = await api.get(`${V}/hrms/grievances`).query({ q: 'GRV', limit: 2 }).set(T.hr2.auth);
    expect(paged.body.meta).toMatchObject({ total: 3, pages: 2 });
  });

  it('a list shows the subject and the sender of an ordinary ticket only; a confidential one shows neither until it is opened', async () => {
    const items = Object.fromEntries((await inbox(T.admin)).items.map((i) => [i.id, i]));
    expect(items[String(A._id)]).toMatchObject({ subject: A.subject, submittedBy: { id: T.sales.id, name: names.sales }, sensitive: false, attachments: 0 });
    for (const t of [B, C, F]) expect(items[String(t._id)], t.subject).toMatchObject({ subject: null, submittedBy: null, sensitive: true });
    expect(items[String(F._id)].assignedTo).toMatchObject({ id: T.hr1.id });
    for (const item of Object.values(items)) for (const key of ['description', 'thread', 'fileIds', 'timeline']) expect(item).not.toHaveProperty(key);
    // Opened (an audited read), a confidential ticket gives everything to the officer who may see it.
    const opened = await ticket(T.admin, B._id);
    expect(opened).toMatchObject({ subject: B.subject, description: B.description, submittedBy: { id: T.sales.id, name: names.sales }, sensitive: true, viewerRole: 'super_admin', priority: 'medium' });
    expect(opened.can).toMatchObject({ assign: true, reply: true, note: true, resolve: false, close: true, decideReopen: false });
    expect(opened.assignees.map((a) => a.id).sort()).toEqual([T.admin.id, T.admin2.id, T.hr1.id, T.hr2.id, T.hr3.id].sort());
    // HR1, given F, is not the Super Admin: reads it, may not hand it on.
    const given = await ticket(T.hr1, F._id);
    expect(given).toMatchObject({ viewerRole: 'hr', can: { assign: false } });
    expect(given.assignees).toEqual([]);
  });

  it('the audit history, the overview and the other audit pages leave out what the caller may not see', async () => {
    // Everyone who could, has now opened tickets. A final look at C (about HR) by the Super Admin is the newest row of all.
    await ticket(T.admin, C._id);
    const rows = async (who, query = {}) => {
      const items = [];
      let last;
      for (let page = 1; page < 20; page += 1) {
        last = ok(await api.get(`${V}/hrms/audit`).query({ limit: 100, page, ...query }).set(who.auth));
        items.push(...last.items);
        if (last.items.length < 100) break;
      }
      return { ...last, items };
    };
    const touched = (r) => new Set(r.items.filter((a) => a.entity === 'Grievance' && a.entityId).map((a) => a.entityId));
    const forAdmin = await rows(T.admin, { action: 'hrms.grievance' });
    const forHr2 = await rows(T.hr2, { action: 'hrms.grievance' });
    const forHr1 = await rows(T.hr1, { action: 'hrms.grievance' });
    expect(touched(forAdmin)).toEqual(new Set([A, B, C, E, F].map((t) => String(t._id))));
    expect(touched(forHr2)).toEqual(new Set([A, D, E].map((t) => String(t._id))));
    expect(touched(forHr1)).toEqual(new Set([A, D, E, F].map((t) => String(t._id))));
    for (const [who, r] of [[T.admin, forAdmin], [T.hr2, forHr2]]) {
      const hidden = who === T.admin ? [D] : [B, C, F];
      for (const t of hidden) expect(JSON.stringify(r), `${who.email} sees ${t.ticketId}`).not.toContain(t.ticketId);
    }
    // The overview's latest actions: the Super Admin sees the look at C, HR 2 does not and its numbers do not count C.
    const recentAdmin = ok(await api.get(`${V}/hrms/overview`).set(T.admin.auth)).recent;
    const recentHr2 = ok(await api.get(`${V}/hrms/overview`).set(T.hr2.auth)).recent;
    expect(JSON.stringify(recentAdmin)).toContain(C.ticketId);
    expect(JSON.stringify(recentHr2)).not.toContain(C.ticketId);
    // The company-wide audit log, the dashboard's activity and a person's activity report leave tickets to the HR history.
    expect(await AuditLog.countDocuments({ tenantId: T.tenantId, entity: 'Grievance' }).setOptions(X)).toBeGreaterThan(10);
    const log = ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(T.admin.auth));
    expect(log.length).toBeGreaterThan(0);
    expect(log.filter((a) => a.entity === 'Grievance')).toEqual([]);
    expect(ok(await api.get(`${V}/audit-logs`).query({ entity: 'Grievance' }).set(T.admin.auth))).toEqual([]);
    const activity = ok(await api.get(`${V}/dashboard`).set(T.admin.auth)).activity;
    expect(activity.length).toBeGreaterThan(0);
    expect(activity.filter((a) => a.entity === 'Grievance')).toEqual([]);
    const history = JSON.stringify(ok(await api.get(`${V}/staff-report/people/${T.hr1.id}/history`).set(T.admin.auth)));
    expect(history).not.toContain('hrms.grievance');
  });

  it('the export holds only what the caller may see, and neither names nor words; it is audited; nobody else may export', async () => {
    const csv = async (who, query = {}) => { const r = await api.get(`${V}/hrms/grievances/export`).query(query).set(who.auth); expect(r.status).toBe(200); return r; };
    const r = await csv(T.admin);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="grievances-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(r.headers['cache-control']).toBe('private, no-store');
    const lines = r.text.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe('Ticket id,Kind,Category,Confidential,Priority,Status,Submitted on,Last activity on,Resolved on,Closed on,Assigned officer');
    expect(lines).toHaveLength(6);
    for (const t of [A, B, C, E, F]) expect(r.text).toContain(t.ticketId);
    expect(r.text).not.toContain(D.ticketId);
    expect(r.text).toContain('Harassment,Yes,medium,Submitted');
    for (const secret of [...secrets, names.sales, names.tech, T.sales.email]) expect(r.text.toLowerCase(), secret).not.toContain(secret.toLowerCase());
    // HR 2's export is HR 2's view; filters narrow it; an export of nothing is just the header.
    const mine2 = (await csv(T.hr2)).text;
    for (const t of [A, D, E]) expect(mine2).toContain(t.ticketId);
    for (const t of [B, C, F]) expect(mine2).not.toContain(t.ticketId);
    expect((await csv(T.hr2, { status: 'closed' })).text.replace(/^\uFEFF/, '').split('\r\n')).toHaveLength(1);
    expect((await csv(T.admin, { q: B.ticketId })).text).toContain(B.ticketId);
    // Recorded, with who and which filters, but no text and no number of tickets (see hrms-grievance-review.test.js).
    const exported = await AuditLog.find({ tenantId: T.tenantId, action: 'hrms.grievance.export' }).setOptions(X).sort({ createdAt: 1 }).lean();
    expect(exported[0]).toMatchObject({ entity: 'Grievance', summary: 'Tickets were exported to CSV' });
    expect(exported[0].changes ?? {}).not.toHaveProperty('rows');
    expect(String(exported[0].userId)).toBe(T.admin.id);
    expect(exported[2].changes.filters).toEqual({ status: 'closed' });
    // If the export cannot be recorded, nothing is given.
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused = await api.get(`${V}/hrms/grievances/export`).set(T.admin.auth);
    spy.mockRestore();
    expect(refused.status).toBe(503);
    expect(refused.text).not.toContain(A.ticketId);
    for (const who of [T.mgr, T.finance, T.sales, partners.vendor]) expect((await api.get(`${V}/hrms/grievances/export`).set(who.auth)).status).toBe(403);
    expect((await api.get(`${V}/hrms/grievances/export`).query({ status: 'nonsense' }).set(T.admin.auth)).status).toBe(422);
  });
});

// ======================================================================================================
// Giving a ticket to an officer
// ======================================================================================================

describe('giving a ticket to an officer', () => {
  let T, other;
  beforeAll(async () => {
    T = await team('Assign');
    other = await newOrg('Elsewhere');
    await setOrgPlan(other, 'enterprise');
  });
  const assign = (who, t, userId) => post(who, off(`${t._id}/assign`), { userId });

  it('any officer who sees an ordinary ticket gives it; only the Super Admin gives a confidential one', async () => {
    const ordinary = await plant(T, T.sales);
    const given = ok(await assign(T.hr2, ordinary, T.hr1.id));
    expect(given.assignedTo).toMatchObject({ id: T.hr1.id });
    expect(given.assignedBy).toMatchObject({ id: T.hr2.id });
    expect(ok(await assign(T.hr1, ordinary, T.admin.id)).assignedTo).toMatchObject({ id: T.admin.id });
    expect(ok(await assign(T.hr1, ordinary, null)).assignedTo).toBeNull();

    const secret = await plant(T, T.sales, { category: 'harassment', sensitive: true });
    // HR 2 cannot even see it; HR 1 cannot give it away before it is theirs; the Super Admin gives it.
    expect((await assign(T.hr2, secret, T.hr2.id)).status).toBe(404);
    ok(await assign(T.admin, secret, T.hr2.id));
    expect(await inboxIds(T.hr2)).toContain(String(secret._id));
    expect(await inboxIds(T.hr1)).not.toContain(String(secret._id));
    const refused = await assign(T.hr2, secret, T.hr3.id);
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toMatch(/only the Super Admin/i);
    expect((await Grievance.findById(secret._id).setOptions(X).lean()).assignedTo.toString()).toBe(T.hr2.id);
    // Given to another, it moves: the first loses sight of it at once. Taken back, it is the Super Admin's alone.
    ok(await assign(T.admin2, secret, T.hr3.id));
    expect(await inboxIds(T.hr2)).not.toContain(String(secret._id));
    expect(await inboxIds(T.hr3)).toContain(String(secret._id));
    ok(await assign(T.admin, secret, null));
    expect(await inboxIds(T.hr3)).not.toContain(String(secret._id));
    expect(await inboxIds(T.admin)).toContain(String(secret._id));
  });

  it('a ticket goes only to someone who may see that very ticket: never to HR when it is about HR, never to the Super Admin when it is about them', async () => {
    const aboutHr = await plant(T, T.sales, { concerns: 'hr', sensitive: true });
    const aboutBoss = await plant(T, T.sales, { concerns: 'super_admin', sensitive: true });
    const wrong = async (who, t, target, why) => {
      const r = await assign(who, t, target.id);
      expect(r.status, why).toBe(400);
      expect(r.body.error.message, why).toMatch(/who may handle this ticket/i);
      expect((await Grievance.findById(t._id).setOptions(X).lean()).assignedTo, why).toBeNull();
    };
    await wrong(T.admin, aboutHr, T.hr1, 'about HR to an HR officer');
    await wrong(T.admin, aboutHr, T.finance, 'to Finance');
    await wrong(T.admin, aboutHr, T.sales, 'to an employee');
    await wrong(T.hr1, aboutBoss, T.admin, 'about the Super Admin to the Super Admin');
    await wrong(T.hr1, aboutBoss, T.finance, 'to Finance');
    expect(ok(await assign(T.admin, aboutHr, T.admin2.id)).assignedTo).toMatchObject({ id: T.admin2.id });
    expect(ok(await assign(T.hr1, aboutBoss, T.hr2.id)).assignedTo).toMatchObject({ id: T.hr2.id });
    // The escalation contact may be given either.
    ok(await setContact(T.admin, T.hr3));
    expect(ok(await assign(T.admin, aboutHr, T.hr3.id)).assignedTo).toMatchObject({ id: T.hr3.id });
    ok(await setContact(T.admin, null));
    // Not to the person who sent it, not to someone from another company, not to someone who is not there, and not on a closed ticket.
    const hrOwn = await plant(T, T.hr2);
    expect((await assign(T.hr1, hrOwn, T.hr2.id)).status).toBe(400);
    const stranger = await addMember(other, 'hr');
    expect((await assign(T.admin, await plant(T, T.sales), stranger.id)).status).toBe(400);
    expect((await assign(T.admin, await plant(T, T.sales), '507f1f77bcf86cd799439011')).status).toBe(400);
    const closed = await plant(T, T.sales, { status: 'closed', closedAt: new Date() });
    expect((await assign(T.admin, closed, T.hr1.id)).status).toBe(409);
    await User.updateOne({ _id: T.hr3.id }, { $set: { status: 'disabled' } }).setOptions(X);
    expect((await assign(T.admin, await plant(T, T.sales), T.hr3.id)).status).toBe(400);
    await User.updateOne({ _id: T.hr3.id }, { $set: { status: 'active' } }).setOptions(X);
  });

  it('the priority is set at triage by an officer who sees the ticket; the sender never reads it', async () => {
    const t = await plant(T, T.sales, { status: 'in_review' });
    const out = ok(await api.patch(`${V}/hrms/grievances/${t._id}`).set(T.hr1.auth).send({ priority: 'urgent' }));
    expect(out.priority).toBe('urgent');
    expect((await Grievance.findById(t._id).setOptions(X).lean()).priorityRank).toBe(4);
    expect((await inbox(T.hr2, { priority: 'urgent' })).items.map((i) => i.id)).toEqual([String(t._id)]);
    expect((await inbox(T.hr2, { sort: 'priority' })).items[0].id).toBe(String(t._id));
    expect(JSON.stringify(await myTicket(T.sales, t._id))).not.toMatch(/urgent|priority/i);
    expect((await api.patch(`${V}/hrms/grievances/${t._id}`).set(T.hr1.auth).send({ priority: 'asap' })).status).toBe(422);
    const closed = await plant(T, T.sales, { status: 'closed' });
    expect((await api.patch(`${V}/hrms/grievances/${closed._id}`).set(T.hr1.auth).send({ priority: 'low' })).status).toBe(409);
    const logged = await AuditLog.findOne({ tenantId: T.tenantId, action: 'hrms.grievance.triage', entityId: t._id }).setOptions(X).lean();
    expect(logged.changes).toEqual({ priority: { from: 'medium', to: 'urgent' } });
  });
});

// ======================================================================================================
// The state machine
// ======================================================================================================

describe('the state machine', () => {
  let T;
  const STATUSES = ['submitted', 'in_review', 'waiting_employee', 'resolved', 'acknowledged', 'closed', 'reopened', 'reopen_requested'];
  beforeAll(async () => { T = await team('Machine'); });
  const pending = { reason: 'It is not settled', from: 'closed', status: 'pending', at: new Date() };
  const planted = (status, by = T.staff) => plant(T, by, { status, ...(status === 'reopen_requested' ? { reopenRequests: [pending] } : {}) });

  it('Set status makes only the moves in the table: elsewhere it is 409, or 400 where another route makes that move', async () => {
    const settable = { submitted: ['in_review'], in_review: ['waiting_employee'], waiting_employee: ['in_review'], resolved: ['in_review'], reopened: ['in_review', 'waiting_employee'] };
    const elsewhere = {
      submitted: ['closed'], in_review: ['resolved', 'closed'], waiting_employee: ['resolved', 'closed'], resolved: ['acknowledged', 'closed', 'reopen_requested'],
      acknowledged: ['closed'], reopen_requested: ['reopened', 'resolved', 'closed'], reopened: ['resolved', 'closed'], closed: ['reopen_requested'],
    };
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const t = await planted(from);
        const r = await post(T.hr1, off(`${t._id}/status`), { to });
        const want = (settable[from] || []).includes(to) ? 200 : (elsewhere[from] || []).includes(to) ? 400 : 409;
        expect(r.status, `${from} → ${to}: ${JSON.stringify(r.body)}`).toBe(want);
        const after = await Grievance.findById(t._id).setOptions(X).lean();
        expect(after.status, `${from} → ${to}`).toBe(want === 200 ? to : from);
        expect(after.timeline.length, `${from} → ${to}`).toBe(want === 200 ? 2 : 1);
      }
    }
    expect((await post(T.hr1, off(`${(await planted('submitted'))._id}/status`), { to: 'nowhere' })).status).toBe(422);
  });

  it('Resolve and Close make their own moves, from where they are allowed and nowhere else', async () => {
    for (const from of STATUSES) {
      const r = await post(T.hr1, off(`${(await planted(from))._id}/resolve`), { resolution: 'It has been put right' });
      expect(r.status, `resolve from ${from}`).toBe(['in_review', 'waiting_employee', 'reopened'].includes(from) ? 200 : 409);
      const c = await post(T.hr1, off(`${(await planted(from))._id}/close`), { reason: 'Closed by HR' });
      expect(c.status, `close from ${from}`).toBe(['submitted', 'in_review', 'waiting_employee', 'resolved', 'reopened'].includes(from) ? 200 : 409);
    }
    const t = await planted('in_review');
    expect((await post(T.hr1, off(`${t._id}/resolve`), { resolution: 'ok' })).status).toBe(422); // too short to be an answer
    expect((await post(T.hr1, off(`${t._id}/close`), {})).status).toBe(422); // closing needs a reason
    expect((await post(T.hr1, off(`${t._id}/close`), { reason: 'x' })).status).toBe(422);
    expect((await Grievance.findById(t._id).setOptions(X).lean()).status).toBe('in_review');
  });

  it('the employee answers, acknowledges or asks to reopen only where that is allowed', async () => {
    const replyOk = ['submitted', 'in_review', 'waiting_employee', 'reopened'];
    for (const from of STATUSES) {
      const r = await post(T.staff, mine(`${(await planted(from))._id}/reply`), { text: 'Here is more detail' });
      expect(r.status, `reply in ${from}`).toBe(replyOk.includes(from) ? 200 : 409);
      const a = await post(T.staff, mine(`${(await planted(from))._id}/acknowledge`));
      expect(a.status, `acknowledge in ${from}`).toBe(from === 'resolved' ? 200 : 409);
      const o = await post(T.staff, mine(`${(await planted(from))._id}/reopen-request`), { reason: 'It is not settled' });
      expect(o.status, `reopen in ${from}`).toBe(['resolved', 'closed'].includes(from) ? 200 : 409);
      const hr = await post(T.hr1, off(`${(await planted(from))._id}/reply`), { text: 'A reply from HR' });
      expect(hr.status, `officer reply in ${from}`).toBe(['acknowledged', 'closed'].includes(from) ? 409 : 200);
      const note = await post(T.hr1, off(`${(await planted(from))._id}/note`), { text: 'A note for the team' });
      expect(note.status, `note in ${from}`).toBe(200);
    }
    // An answer to a clarification puts the ticket back in review.
    const waiting = await planted('waiting_employee');
    expect(ok(await post(T.staff, mine(`${waiting._id}/reply`), { text: 'Here is more detail' })).status).toBe('in_review');
    // The decision on a request: only when there is one, and only the two answers.
    const noRequest = await planted('closed');
    expect((await post(T.hr1, off(`${noRequest._id}/reopen/decide`), { decision: 'approve' })).status).toBe(409);
    expect((await post(T.hr1, off(`${(await planted('reopen_requested'))._id}/reopen/decide`), { decision: 'maybe' })).status).toBe(422);
    expect((await post(T.hr1, off(`${(await planted('reopen_requested'))._id}/reopen/decide`), { decision: 'refuse' })).status).toBe(422); // a refusal says why
  });

  it('two people pressing at once move a ticket once', async () => {
    const t = await planted('submitted');
    const both = await Promise.all([post(T.hr1, off(`${t._id}/status`), { to: 'in_review' }), post(T.hr2, off(`${t._id}/status`), { to: 'in_review' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Grievance.findById(t._id).setOptions(X).lean()).timeline).toHaveLength(2);
    const resolved = await planted('resolved');
    const acks = await Promise.all([post(T.staff, mine(`${resolved._id}/acknowledge`)), post(T.staff, mine(`${resolved._id}/acknowledge`))]);
    expect(acks.map((r) => r.status).sort()).toEqual([200, 409]);
    const request = await planted('reopen_requested');
    const decides = await Promise.all([post(T.hr1, off(`${request._id}/reopen/decide`), { decision: 'approve' }), post(T.hr2, off(`${request._id}/reopen/decide`), { decision: 'refuse', reason: 'No' })]);
    expect(decides.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Grievance.findById(request._id).setOptions(X).lean()).reopenRequests.filter((r) => r.status !== 'pending')).toHaveLength(1);
  });

  it('a ticket holds a limited number of messages, and a ticket can be asked to reopen only a limited number of times', async () => {
    const at = new Date();
    const full = await plant(T, T.staff, { status: 'in_review', thread: Array.from({ length: 300 }, () => ({ authorId: T.staff.id, by: 'employee', kind: 'reply', text: 'More', at })) });
    for (const r of [await post(T.staff, mine(`${full._id}/reply`), { text: 'One more' }), await post(T.hr1, off(`${full._id}/reply`), { text: 'One more' }), await post(T.hr1, off(`${full._id}/note`), { text: 'One more' })]) {
      expect(r.status).toBe(409);
      expect(r.body.error.message).toMatch(/limit of messages/);
    }
    const asked = await plant(T, T.staff, { status: 'closed', reopenRequests: Array.from({ length: 5 }, () => ({ reason: 'Again', from: 'closed', status: 'refused', at })) });
    const r = await post(T.staff, mine(`${asked._id}/reopen-request`), { reason: 'Once more please' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/5 times/);
    expect((await myTicket(T.staff, asked._id)).canRequestReopen).toBe(false);
  });
});

// ======================================================================================================
// A ticket's life, what each side reads, and who is told
// ======================================================================================================

describe('the life of a ticket', () => {
  let T;
  beforeAll(async () => { T = await team('Life'); });

  it('from the sending to the closing and back again: each step, what the employee reads, what stays internal', async () => {
    const mineT = await submit(T.tech, { subject: `The ${MARKERS.subject} chair is broken` });
    const id = mineT.id;
    // HR opens it (a recorded read), replies (it goes into review), leaves an internal note, asks a question.
    expect(await ticket(T.hr1, id)).toMatchObject({ status: 'submitted', can: { reply: true, resolve: false, close: true, setStatus: ['in_review'] } });
    const first = ok(await post(T.hr1, off(`${id}/reply`), { text: `We are looking into the chair, said the ${MARKERS.reply}.` }));
    expect(first).toMatchObject({ status: 'in_review', told: { notified: 1, channels: { app: 1 } } });
    expect(first.told.note).toMatch(/nothing is emailed/i);
    expect(first.thread[0]).toMatchObject({ by: 'officer', label: 'HR', kind: 'reply', author: { id: T.hr1.id } });
    ok(await post(T.hr1, off(`${id}/note`), { text: `The ${MARKERS.note} is the vendor's fault.` }));
    ok(await api.patch(`${V}/hrms/grievances/${id}`).set(T.hr1.auth).send({ priority: 'high' }));
    ok(await post(T.hr1, off(`${id}/assign`), { userId: T.hr2.id }));
    const asked = ok(await post(T.hr2, off(`${id}/reply`), { text: 'Which floor is the chair on?', waitForEmployee: true }));
    expect(asked.status).toBe('waiting_employee');
    // The employee reads the replies, never the note, the priority or who the ticket was given to.
    const seen = await myTicket(T.tech, id);
    expect(seen).toMatchObject({ status: 'waiting_employee', statusLabel: 'Waiting for your reply', canReply: true, officer: { name: expect.any(String) } });
    expect(seen.thread.map((m) => [m.from, m.label, m.text.slice(0, 11)])).toEqual([['officer', 'HR', 'We are look'], ['officer', 'HR', 'Which floor']]);
    const json = JSON.stringify(seen);
    for (const hidden of [MARKERS.note, 'priority', 'high', T.hr1.id, T.hr2.id, T.admin.id, 'assignedTo', '"kind":"note"']) expect(json, hidden).not.toContain(hidden);
    expect(seen.thread[0]).not.toHaveProperty('authorId');
    // The employee answers: back in review; the assigned officer is told (and no other).
    const answered = ok(await post(T.tech, mine(`${id}/reply`), { text: `The ${MARKERS.employee} sits on the second floor.` }));
    expect(answered).toMatchObject({ status: 'in_review', canReply: true });
    expect(answered.timeline.map((s) => [s.status, s.by])).toEqual([['submitted', 'you'], ['in_review', 'officer'], ['waiting_employee', 'officer'], ['in_review', 'you']]);
    expect((await told(T.hr2, id, 'hrms.grievance.activity'))).toHaveLength(1);
    for (const who of [T.hr1, T.hr3, T.admin, T.admin2, T.sales, T.finance]) expect(await told(who, id, 'hrms.grievance.activity'), who.email).toHaveLength(0);
    // Resolved: the answer is kept in the thread and shown as the resolution; the employee is asked to read it.
    const resolved = ok(await post(T.hr2, off(`${id}/resolve`), { resolution: `The chair was replaced by the ${MARKERS.resolution}.` }));
    expect(resolved).toMatchObject({ status: 'resolved', resolution: { text: expect.stringContaining(MARKERS.resolution), by: { id: T.hr2.id } } });
    const afterResolve = await myTicket(T.tech, id);
    expect(afterResolve).toMatchObject({ status: 'resolved', canAcknowledge: true, canReply: false, canRequestReopen: true, resolution: { text: expect.stringContaining(MARKERS.resolution) } });
    expect(afterResolve.thread.at(-1)).toMatchObject({ isResolution: true, from: 'officer' });
    expect((await post(T.tech, mine(`${id}/reply`), { text: 'Thank you so much' })).body.error.message).toMatch(/acknowledge the answer, or ask to reopen it/);
    // Acknowledged: the ticket closes in the same move, and both steps are kept.
    const closed = ok(await post(T.tech, mine(`${id}/acknowledge`)));
    expect(closed).toMatchObject({ status: 'closed', statusLabel: 'Closed', canAcknowledge: false, canReply: false, canRequestReopen: true, acknowledgedAt: expect.any(String), closedAt: expect.any(String) });
    expect(closed.timeline.slice(-3).map((s) => s.status)).toEqual(['resolved', 'acknowledged', 'closed']);
    expect(closed.steps.filter((s) => s.at).map((s) => s.key)).toEqual(['submitted', 'in_review', 'waiting_employee', 'resolved', 'acknowledged', 'closed']);
    expect((await post(T.tech, mine(`${id}/acknowledge`))).status).toBe(409);
    expect(await inbox(T.hr1, { status: 'closed' })).toMatchObject({ items: [expect.objectContaining({ id })] });

    // The employee asks to reopen it: only one request at a time, no reply meanwhile, no closing before it is decided.
    const reopening = ok(await post(T.tech, mine(`${id}/reopen-request`), { reason: 'The new chair is broken too' }));
    expect(reopening).toMatchObject({ status: 'reopen_requested', canRequestReopen: false, canReply: false, reopenRequests: [{ status: 'pending', reason: 'The new chair is broken too' }] });
    expect((await post(T.tech, mine(`${id}/reopen-request`), { reason: 'Please look again' })).status).toBe(409);
    expect((await post(T.hr1, off(`${id}/close`), { reason: 'Closing it again' })).status).toBe(409);
    expect((await ticket(T.hr1, id)).can).toMatchObject({ decideReopen: true, reply: true, close: false });
    expect((await told(T.hr2, id, 'hrms.grievance.activity'))).toHaveLength(3);
    // Refused (with a reason): back to closed, and the employee reads why.
    const refused = ok(await post(T.hr1, off(`${id}/reopen/decide`), { decision: 'refuse', reason: 'The chair was checked on Monday' }));
    expect(refused).toMatchObject({ status: 'closed', told: { notified: 1 } });
    expect(await myTicket(T.tech, id)).toMatchObject({ status: 'closed', reopenRequests: [{ status: 'refused', decisionReason: 'The chair was checked on Monday', decidedAt: expect.any(String) }] });
    // Asked again and approved: reopened, with the old resolution and acknowledgement cleared; resolved and acknowledged once more.
    ok(await post(T.tech, mine(`${id}/reopen-request`), { reason: 'It broke again this week' }));
    const approved = ok(await post(T.hr1, off(`${id}/reopen/decide`), { decision: 'approve' }));
    expect(approved).toMatchObject({ status: 'reopened', resolution: null, acknowledgedAt: null, closedAt: null });
    expect(approved.reopenRequests.map((r) => r.status)).toEqual(['refused', 'approved']);
    expect(await myTicket(T.tech, id)).toMatchObject({ status: 'reopened', statusLabel: 'Reopened', canReply: true, resolution: null });
    ok(await post(T.hr1, off(`${id}/resolve`), { resolution: 'A sturdier chair has been ordered' }));
    expect(ok(await post(T.tech, mine(`${id}/acknowledge`))).status).toBe('closed');
    const final = await Grievance.findById(id).setOptions(X).lean();
    expect(final.reopenRequests).toHaveLength(2);
    expect(final.thread.filter((m) => m.kind === 'note')).toHaveLength(1);
  });

  it('HR may close a ticket with a reason the employee reads; a closed ticket is not closed again', async () => {
    const made = await submit(T.staff, { category: 'general_feedback' });
    expect((await post(T.hr1, off(`${made.id}/close`), {})).status).toBe(422);
    const closed = ok(await post(T.hr1, off(`${made.id}/close`), { reason: 'This is a duplicate of an earlier ticket' }));
    expect(closed).toMatchObject({ status: 'closed', closeReason: 'This is a duplicate of an earlier ticket', can: { close: false, reply: false, resolve: false } });
    expect(await myTicket(T.staff, made.id)).toMatchObject({ status: 'closed', closeReason: 'This is a duplicate of an earlier ticket', acknowledgedAt: null });
    expect((await post(T.hr1, off(`${made.id}/close`), { reason: 'Closing it twice' })).status).toBe(409);
    expect((await post(T.hr1, off(`${made.id}/reply`), { text: 'Anything else?' })).status).toBe(409);
    expect((await told(T.staff, made.id, 'hrms.grievance.closed'))).toHaveLength(1);
    // The employee can still ask to reopen it.
    expect(ok(await post(T.staff, mine(`${made.id}/reopen-request`), { reason: 'It is not a duplicate' })).status).toBe('reopen_requested');
  });
});

// ======================================================================================================
// Who is told
// ======================================================================================================

describe('who is told', () => {
  let T;
  beforeAll(async () => { T = await team('Told'); });
  const everyone = () => [T.admin, T.admin2, T.hr1, T.hr2, T.hr3, T.mgr, T.sales, T.tech, T.staff, T.finance];
  /** Who got a notification about the ticket, by name of the role. */
  async function recipients(ticketRow, type) {
    const out = [];
    for (const who of everyone()) if ((await told(who, ticketRow._id ?? ticketRow.id, type)).length) out.push(who);
    return out.map((w) => Object.entries(T).find(([, v]) => v === w || (v && v.id === w.id && v.email === w.email))?.[0]).sort();
  }
  const made = async (who, extra) => { const t = await submit(who, extra); return Grievance.findById(t.id).setOptions(X); };

  it('a new ticket tells exactly the people who may see it, and a confidential one only says that it needs attention', async () => {
    ok(await setContact(T.admin, T.hr3));
    // An ordinary one: every officer; not the sender, not a manager, not Finance, not another employee.
    const ordinary = await made(T.tech);
    expect(await recipients(ordinary, 'hrms.grievance.new')).toEqual(['admin', 'admin2', 'hr1', 'hr2', 'hr3']);
    const note = (await told(T.hr1, ordinary._id))[0];
    expect(note).toMatchObject({ type: 'hrms.grievance.new', title: 'New complaint', body: `${ordinary.ticketId}: Workplace complaint`, link: `/hrms/grievances?ticket=${ordinary._id}` });
    // Feedback is called feedback.
    expect((await told(T.hr2, (await made(T.tech, { category: 'general_feedback' }))._id))[0].title).toBe('New feedback');
    // A confidential category: the Super Admins only.
    const secret = await made(T.sales, { category: 'harassment' });
    expect(await recipients(secret, 'hrms.grievance.new')).toEqual(['admin', 'admin2']);
    const generic = (await told(T.admin, secret._id))[0];
    expect(generic).toMatchObject({ title: 'A confidential ticket needs attention', body: secret.ticketId, link: `/hrms/grievances?ticket=${secret._id}` });
    expect(JSON.stringify(generic)).not.toMatch(/harassment|complaint|pelican|zebra/i);
    // About HR: the Super Admins and the escalation contact, never the other HR users.
    const aboutHr = await made(T.sales, { concerns: 'hr' });
    expect(await recipients(aboutHr, 'hrms.grievance.new')).toEqual(['admin', 'admin2', 'hr3']);
    // About the Super Admin: HR and the contact, never a Super Admin.
    const aboutBoss = await made(T.finance, { concerns: 'super_admin' });
    expect(await recipients(aboutBoss, 'hrms.grievance.new')).toEqual(['hr1', 'hr2', 'hr3']);
    for (const t of [aboutHr, aboutBoss]) expect(JSON.stringify(await told(T.hr3, t._id))).toContain('A confidential ticket needs attention');
    // With the contact being a Super Admin: that one is told of the complaint about the Super Admin, the other is not.
    ok(await setContact(T.admin, T.admin2));
    const aboutBoss2 = await made(T.finance, { concerns: 'super_admin' });
    expect(await recipients(aboutBoss2, 'hrms.grievance.new')).toEqual(['admin2', 'hr1', 'hr2', 'hr3']);
    ok(await setContact(T.admin, null));
  });

  it('what happens afterwards goes to the right person: an assignment to the officer, a follow-up to the assignee, a reply and a decision to the employee', async () => {
    const secret = await made(T.sales, { category: 'confidential_grievance' });
    ok(await post(T.admin, off(`${secret._id}/assign`), { userId: T.hr1.id }));
    const assigned = (await told(T.hr1, secret._id, 'hrms.grievance.assigned'))[0];
    expect(assigned).toMatchObject({ title: 'A confidential ticket needs attention', body: secret.ticketId });
    // Giving it to oneself tells no one; an ordinary ticket's assignment names the thing plainly.
    ok(await post(T.admin, off(`${secret._id}/assign`), { userId: T.admin.id }));
    expect(await told(T.admin, secret._id, 'hrms.grievance.assigned')).toHaveLength(0);
    ok(await post(T.admin, off(`${secret._id}/assign`), { userId: T.hr1.id }));
    const plain = await made(T.tech);
    ok(await post(T.hr2, off(`${plain._id}/assign`), { userId: T.hr3.id }));
    expect((await told(T.hr3, plain._id, 'hrms.grievance.assigned'))[0]).toMatchObject({ title: 'A ticket was given to you', body: plain.ticketId });
    // The sender's follow-up on the confidential one tells its officer alone (the Super Admins see it, but it is HR 1's).
    ok(await post(T.hr1, off(`${secret._id}/reply`), { text: `A reply, said the ${MARKERS.reply}` }));
    ok(await post(T.sales, mine(`${secret._id}/reply`), { text: `More about it, ${MARKERS.employee}` }));
    expect(await recipients(secret, 'hrms.grievance.activity')).toEqual(['hr1']);
    expect((await told(T.hr1, secret._id, 'hrms.grievance.activity'))[0]).toMatchObject({ title: 'A confidential ticket needs attention', body: secret.ticketId });
    // Unassigned, the sender's follow-up tells everyone who may see it.
    ok(await post(T.admin, off(`${secret._id}/assign`), { userId: null }));
    ok(await post(T.sales, mine(`${secret._id}/reply`), { text: 'Is anyone looking at this?' }));
    expect(await recipients(secret, 'hrms.grievance.activity')).toEqual(['admin', 'admin2', 'hr1']);
    // The employee: a reply, a status, the resolution, a closing and a decision, each once, with the ticket id and no text.
    ok(await post(T.admin, off(`${secret._id}/reply`), { text: 'We have it' }));
    ok(await post(T.admin, off(`${secret._id}/status`), { to: 'waiting_employee' }));
    ok(await post(T.admin, off(`${secret._id}/resolve`), { resolution: `Done, ${MARKERS.resolution}` }));
    const kinds = (await told(T.sales, secret._id)).map((x) => x.type);
    expect(kinds).toEqual(['hrms.grievance.reply', 'hrms.grievance.reply', 'hrms.grievance.status', 'hrms.grievance.resolved']);
    expect((await told(T.sales, secret._id)).map((x) => x.title)).toEqual([
      'There is a reply on your ticket', 'There is a reply on your ticket', 'We need a reply from you on your ticket', 'Your ticket has been resolved: please read the answer',
    ]);
    for (const x of await told(T.sales, secret._id)) expect(x).toMatchObject({ body: secret.ticketId, link: `/hrms/feedback?ticket=${secret._id}` });
    ok(await post(T.sales, mine(`${secret._id}/reopen-request`), { reason: 'The answer does not help' }));
    ok(await post(T.admin, off(`${secret._id}/reopen/decide`), { decision: 'approve' }));
    ok(await post(T.admin, off(`${secret._id}/close`), { reason: 'Closed after the meeting' }));
    expect((await told(T.sales, secret._id)).slice(4).map((x) => [x.type, x.title])).toEqual([
      ['hrms.grievance.reopen', 'Your ticket has been reopened'], ['hrms.grievance.closed', 'Your ticket has been closed'],
    ]);
    // Nobody who must not see it was told of any of it.
    for (const who of [T.hr2, T.hr3, T.mgr, T.finance, T.tech, T.staff]) expect(await told(who, secret._id), who.email).toHaveLength(0);
  });

  it('no notification and no audit entry anywhere holds a word of any ticket', async () => {
    const reason = await made(T.sales);
    ok(await post(T.hr1, off(`${reason._id}/reply`), { text: `A reply, ${MARKERS.reply}` }));
    ok(await post(T.hr1, off(`${reason._id}/note`), { text: `A note, ${MARKERS.note}` }));
    const notes = await Notification.find({ tenantId: T.tenantId, type: /^hrms\.grievance/ }).setOptions(X).lean();
    expect(notes.length).toBeGreaterThan(10);
    const audits = await AuditLog.find({ tenantId: T.tenantId, action: /^hrms\.grievance/ }).setOptions(X).lean();
    expect(audits.length).toBeGreaterThan(10);
    for (const row of [...notes, ...audits]) {
      const text = JSON.stringify(row).toLowerCase();
      for (const secret of secrets) expect(text, `${row.type || row.action} holds ${secret}`).not.toContain(secret);
    }
    // And the people are not named in what an employee's own actions leave behind: the ticket says who sent it, the log does not.
    const theirs = audits.filter((a) => ['hrms.grievance.submit', 'hrms.grievance.reply', 'hrms.grievance.acknowledge', 'hrms.grievance.reopen.request'].includes(a.action) && a.userName === 'An employee');
    expect(theirs.length).toBeGreaterThan(5);
    for (const a of theirs) { expect(a.userId, a.action).toBeUndefined(); expect(a.ip, a.action).toBeUndefined(); }
  });
});

// ======================================================================================================
// What is recorded
// ======================================================================================================

describe('what is recorded', () => {
  let T;
  beforeAll(async () => { T = await team('Audit'); });
  const rows = (action, extra = {}) => AuditLog.find({ tenantId: T.tenantId, action, ...extra }).setOptions(X).sort({ createdAt: 1 }).lean();

  it('opening a ticket is recorded before it is given: who, which ticket, never any text; if it cannot be recorded it is not opened', async () => {
    const t = await submit(T.sales);
    expect(await rows('hrms.grievance.view')).toHaveLength(0);
    // The sender reading their own ticket is not an officer's read.
    await myTicket(T.sales, t.id);
    expect(await rows('hrms.grievance.view')).toHaveLength(0);
    await ticket(T.hr1, t.id);
    await ticket(T.admin, t.id);
    const looks = await rows('hrms.grievance.view');
    expect(looks).toHaveLength(2);
    expect(looks[0]).toMatchObject({ entity: 'Grievance', summary: `Ticket ${t.ticketId} was opened` });
    expect(String(looks[0].entityId)).toBe(t.id);
    expect(looks.map((l) => String(l.userId))).toEqual([T.hr1.id, T.admin.id]);
    // The list is not a read of a ticket; opening one that is not there is not recorded either.
    await inbox(T.hr1);
    expect((await api.get(`${V}/hrms/grievances/507f1f77bcf86cd799439011`).set(T.hr1.auth)).status).toBe(404);
    expect(await rows('hrms.grievance.view')).toHaveLength(2);
    // No record, no ticket.
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused = await api.get(`${V}/hrms/grievances/${t.id}`).set(T.hr1.auth);
    spy.mockRestore();
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(refused.body)).not.toMatch(/pelican|zebra/i);
    expect(await rows('hrms.grievance.view')).toHaveLength(2);
  });

  it('every change leaves an entry with the ticket id and what happened', async () => {
    const t = await submit(T.tech);
    ok(await api.patch(`${V}/hrms/grievances/${t.id}`).set(T.hr1.auth).send({ priority: 'high' }));
    ok(await post(T.hr1, off(`${t.id}/assign`), { userId: T.hr2.id }));
    ok(await post(T.hr2, off(`${t.id}/status`), { to: 'in_review' }));
    ok(await post(T.hr2, off(`${t.id}/reply`), { text: 'A reply' }));
    ok(await post(T.hr2, off(`${t.id}/note`), { text: 'A note' }));
    ok(await post(T.tech, mine(`${t.id}/reply`), { text: 'My answer' }));
    ok(await post(T.hr2, off(`${t.id}/resolve`), { resolution: 'The matter is settled' }));
    ok(await post(T.tech, mine(`${t.id}/reopen-request`), { reason: 'It is not settled' }));
    ok(await post(T.hr1, off(`${t.id}/reopen/decide`), { decision: 'approve' }));
    ok(await post(T.hr1, off(`${t.id}/close`), { reason: 'Closing it' }));
    const log = await AuditLog.find({ tenantId: T.tenantId, entityId: t.id }).setOptions(X).sort({ createdAt: 1 }).lean();
    expect(log.map((a) => a.action)).toEqual([
      'hrms.grievance.submit', 'hrms.grievance.triage', 'hrms.grievance.assign', 'hrms.grievance.status', 'hrms.grievance.reply', 'hrms.grievance.note',
      'hrms.grievance.reply', 'hrms.grievance.resolve', 'hrms.grievance.reopen.request', 'hrms.grievance.reopen.decide', 'hrms.grievance.close',
    ]);
    for (const a of log) { expect(a.entity).toBe('Grievance'); expect(a.summary, a.action).toContain(t.ticketId); }
    // Who did it: HR by name; the employee not at all.
    expect(log.map((a) => (a.userId ? String(a.userId) : null))).toEqual([null, T.hr1.id, T.hr1.id, T.hr2.id, T.hr2.id, T.hr2.id, null, T.hr2.id, null, T.hr1.id, T.hr1.id]);
    expect(log[1].changes).toEqual({ priority: { from: 'medium', to: 'high' } });
    expect(log[3].changes).toEqual({ status: { from: 'submitted', to: 'in_review' } });
    // The HR audit history lists them, for the officers who may see this ticket.
    const history = ok(await api.get(`${V}/hrms/audit`).query({ action: 'hrms.grievance', limit: 100 }).set(T.hr1.auth));
    expect(history.items.filter((a) => a.entityId === t.id)).toHaveLength(11);
    expect(history.actions).toEqual(expect.arrayContaining(['hrms.grievance.submit', 'hrms.grievance.view', 'hrms.grievance.close']));
  });

  it('the escalation contact: only the Super Admin names them, only an officer who can open the inbox', async () => {
    const get = async (who) => ok(await api.get(`${V}/hrms/grievances/settings`).set(who.auth));
    expect(await get(T.hr1)).toMatchObject({ escalationUserId: null, escalationUser: null, canEdit: false, needsAttention: false });
    expect(await get(T.hr1)).not.toHaveProperty('candidates');
    const asAdmin = await get(T.admin);
    expect(asAdmin).toMatchObject({ canEdit: true });
    expect(asAdmin.candidates.map((c) => c.id).sort()).toEqual([T.admin.id, T.admin2.id, T.hr1.id, T.hr2.id, T.hr3.id].sort());
    // Not HR, not a Super Admin of another company's, not Finance or an employee, not somebody who is disabled.
    for (const who of [T.hr1, T.hr2]) expect((await api.put(`${V}/hrms/grievances/settings`).set(who.auth).send({ escalationUserId: T.hr1.id })).status).toBe(403);
    expect((await api.put(`${V}/hrms/grievances/settings`).set(T.finance.auth).send({ escalationUserId: T.hr1.id })).status).toBe(403);
    const other = await newOrg('Elsewhere');
    await setOrgPlan(other, 'enterprise');
    const stranger = await addMember(other, 'hr');
    for (const bad of [T.finance, T.sales, T.mgr, stranger]) {
      const r = await setContact(T.admin, bad);
      expect(r.status, bad.email).toBe(400);
      expect(r.body.error.message).toMatch(/active HR officer or Super Admin/);
    }
    expect((await setContact(T.admin, { id: '507f1f77bcf86cd799439011' })).status).toBe(400);
    expect((await api.put(`${V}/hrms/grievances/settings`).set(T.admin.auth).send({})).status).toBe(422);
    expect((await api.put(`${V}/hrms/grievances/settings`).set(T.admin.auth).send({ escalationUserId: 'abc' })).status).toBe(422);
    const named = ok(await setContact(T.admin, T.hr2));
    expect(named).toMatchObject({ escalationUserId: T.hr2.id, escalationUser: { id: T.hr2.id }, needsAttention: false });
    expect(await get(T.hr1)).toMatchObject({ escalationUserId: T.hr2.id, canEdit: false });
    // The setting lives under its own key, and the change is recorded with the names, not the ids.
    const { Setting } = await import('../src/models/index.js');
    expect((await Setting.findOne({ tenantId: T.tenantId, key: 'hrms.grievance' }).setOptions(X).lean()).value).toEqual({ escalationUserId: T.hr2.id });
    const logged = (await rows('hrms.grievance.settings')).at(-1);
    expect(logged.summary).toMatch(/was named as the escalation contact/);
    expect(JSON.stringify(logged.changes)).toContain('"from":"nobody"');
    // The person named stops being an officer: the setting says it needs attention, and does not let them in.
    await User.updateOne({ _id: T.hr2.id }, { $set: { status: 'disabled' } }).setOptions(X);
    expect(await get(T.admin)).toMatchObject({ needsAttention: true });
    await User.updateOne({ _id: T.hr2.id }, { $set: { status: 'active' } }).setOptions(X);
    expect(ok(await setContact(T.admin, null))).toMatchObject({ escalationUserId: null, escalationUser: null });
    expect((await rows('hrms.grievance.settings')).at(-1).summary).toMatch(/cleared/);
  });
});

// ======================================================================================================
// Attachments
// ======================================================================================================

describe('attachments', () => {
  let T, withFile, secretFile, fileId, secretFileId;
  beforeAll(async () => {
    T = await team('Files');
    fileId = ok(await upload(T.sales), 201).id;
    secretFileId = ok(await upload(T.tech, { name: 'private.png' }), 201).id;
    withFile = await submit(T.sales, { fileIds: [fileId] });
    secretFile = await submit(T.tech, { category: 'harassment', fileIds: [secretFileId] });
  });

  it('an attachment is confidential: no link anywhere, listed only on the ticket, and the sender may not attach what is not theirs', async () => {
    expect(ok(await upload(T.sales), 201)).toMatchObject({ purpose: 'hr.grievance', url: null });
    expect(withFile.attachments).toEqual([expect.objectContaining({ id: fileId, name: 'proof.png', mime: 'image/png', purpose: 'hr.grievance', url: null })]);
    expect((await myList(T.sales)).items[0]).toMatchObject({ attachments: 1 });
    expect(JSON.stringify(await myList(T.sales))).not.toContain(fileId);
    expect(JSON.stringify(await inbox(T.hr1))).not.toContain(fileId);
    expect((await ticket(T.hr1, withFile.id)).attachments).toEqual([expect.objectContaining({ id: fileId, url: null })]);
    // The file's own page refuses everyone once it is on the ticket, the uploader and the Super Admin included.
    for (const who of [T.sales, T.hr1, T.admin]) {
      const r = await api.get(`${V}/files/${fileId}`).set(who.auth);
      expect(r.status, who.email).toBe(403);
      expect(JSON.stringify(r.body)).not.toMatch(/exp=|sig=/);
    }
    expect((await FileObject.findById(fileId).setOptions(X).lean()).ref).toMatchObject({ kind: 'Grievance' });
    // What cannot be attached: somebody else's file, a file already on a ticket, a file of another purpose, a kind of file that is not allowed.
    const bad = async (ids, who, pattern) => {
      const r = await send(who, { fileIds: ids });
      expect(r.status, pattern.toString()).toBe(400);
      expect(r.body.error.message).toMatch(pattern);
    };
    await bad([ok(await upload(T.sales), 201).id], T.tech, /only attach files you uploaded/i);
    await bad([fileId], T.sales, /already attached/i);
    await bad([ok(await upload(T.sales, { purpose: 'task.photo' }), 201).id], T.sales, /not uploaded for this purpose/i);
    await bad([ok(await upload(T.sales, { type: 'text/csv', name: 'a.csv', data: Buffer.from('a,b') }), 201).id], T.sales, /not a picture, a PDF, a text file or a Word file/i);
    await bad(['507f1f77bcf86cd799439011'], T.sales, /not found/i);
    expect(await Grievance.countDocuments({ tenantId: T.tenantId }).setOptions(X)).toBe(2);
  });

  it('the sender opens their own attachment through the audited opener, a link that works for five minutes', async () => {
    const r = await api.get(`${V}/hrms/my/feedback/${withFile.id}/files/${fileId}`).set(T.sales.auth);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.body.data).toMatchObject({ id: fileId, purpose: 'hr.grievance', expiresInSeconds: 300 });
    const exp = Number(new URL(r.body.data.url, 'http://x').searchParams.get('exp')) * 1000;
    expect(exp - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const bytes = await rawBytes(r.body.data.url);
    expect(bytes.status).toBe(200);
    expect(Buffer.compare(bytes.body, PNG)).toBe(0);
    expect(bytes.headers['cache-control']).toBe('private, no-store');
    const logged = (await AuditLog.find({ tenantId: T.tenantId, action: 'hrms.grievance.file', entityId: withFile.id }).setOptions(X).lean());
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ entity: 'Grievance', summary: `An attachment of ticket ${withFile.ticketId} was opened by its sender (proof.png)`, userName: 'An employee' });
    expect(logged[0].userId).toBeUndefined();
    // Someone else's ticket, a file that is not on this ticket, a made-up file: not found.
    expect((await api.get(`${V}/hrms/my/feedback/${withFile.id}/files/${fileId}`).set(T.tech.auth)).status).toBe(404);
    expect((await api.get(`${V}/hrms/my/feedback/${withFile.id}/files/${secretFileId}`).set(T.sales.auth)).status).toBe(404);
    expect((await api.get(`${V}/hrms/my/feedback/${withFile.id}/files/507f1f77bcf86cd799439011`).set(T.sales.auth)).status).toBe(404);
    // No record, no file.
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused = await api.get(`${V}/hrms/my/feedback/${withFile.id}/files/${fileId}`).set(T.sales.auth);
    spy.mockRestore();
    expect(refused.status).toBe(503);
    expect(JSON.stringify(refused.body)).not.toMatch(/exp=|sig=/);
  });

  it('an officer opens it only from a ticket they may see, by name in the log; the others find nothing', async () => {
    const open = (who, t, f) => api.get(`${V}/hrms/grievances/${t.id}/files/${f}`).set(who.auth);
    const r = await open(T.hr1, withFile, fileId);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ expiresInSeconds: 300, purpose: 'hr.grievance' });
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare((await rawBytes(r.body.data.url)).body, PNG)).toBe(0);
    const logged = await AuditLog.findOne({ tenantId: T.tenantId, action: 'hrms.grievance.file', 'summary': new RegExp('^An attachment of ticket .* was opened \\(proof\\.png\\)$') }).setOptions(X).lean();
    expect(String(logged.userId)).toBe(T.hr1.id);
    // The confidential ticket's file: HR 1 does not see the ticket, so not the file; the Super Admin does.
    expect((await open(T.hr1, secretFile, secretFileId)).status).toBe(404);
    expect((await open(T.admin, secretFile, secretFileId)).status).toBe(200);
    expect((await open(T.admin, secretFile, fileId)).status).toBe(404); // a file of another ticket
    for (const who of [T.mgr, T.finance, T.sales, T.tech]) expect((await open(who, withFile, fileId)).status, who.email).toBe(403);
    // After the ticket is given to HR 1 they may.
    ok(await post(T.admin, off(`${secretFile.id}/assign`), { userId: T.hr1.id }));
    expect((await open(T.hr1, secretFile, secretFileId)).status).toBe(200);
  });
});

// ======================================================================================================
// The demo company
// ======================================================================================================

describe('the demo company', () => {
  it('has sample tickets in every state, flagged as samples, written once, each visible to the right people', async () => {
    const o = await newOrg('Demo');
    await setOrgPlan(o, 'enterprise');
    const tenantId = o.user.tenantId;
    const hr = await addMember(o, 'hr');
    const crew = { admin: { id: o.user.id, token: o.token } };
    const people = [];
    for (const [mail, role] of [['sales', 'sales_executive'], ['tech', 'technician'], ['support', 'staff'], ['staff', 'staff'], ['manager', 'staff']]) {
      const m = await addMember(o, role);
      crew[mail] = m;
      people.push({ email: `${mail}@demo.local`, _id: m.id });
    }
    people.push({ email: 'hr@demo.local', _id: hr.id });
    const tokens = new Map([[o.user.id, o.token], [hr.id, hr.token], ...Object.values(crew).filter((m) => m.token).map((m) => [m.id, m.token])]);
    const users = { admin: { _id: o.user.id }, team: people };
    const ctxFor = (u) => buildContext(tokens.get(String(u._id)));
    await runWithTenant(tenantId, () => seedGrievances({ users, ctxFor }));
    const rows = await Grievance.find({ tenantId }).setOptions(X).sort({ seq: 1 }).lean();
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.sample === true)).toBe(true);
    expect(rows.map((r) => r.status)).toEqual(['closed', 'waiting_employee', 'submitted', 'in_review', 'submitted', 'submitted']);
    expect(rows.map((r) => r.priority)).toEqual(['medium', 'high', 'medium', 'medium', 'high', 'medium']);
    expect(rows.map((r) => [r.sensitive, r.concerns])).toEqual([[false, 'none'], [false, 'none'], [false, 'none'], [false, 'none'], [true, 'none'], [true, 'hr']]);
    expect(rows[3].thread.map((m) => m.kind)).toEqual(['reply', 'note']);
    expect(rows[4].assignedTo.toString()).toBe(hr.id);
    // Written once.
    await runWithTenant(tenantId, () => seedGrievances({ users, ctxFor }));
    expect(await Grievance.countDocuments({ tenantId }).setOptions(X)).toBe(6);
    // HR sees five (not the one about HR), the Super Admin all six; the employee only their own.
    expect(await inboxIds(hr)).toHaveLength(5);
    expect(await inboxIds(o)).toHaveLength(6);
    expect((await myList(crew.sales)).items).toHaveLength(2);
    expect((await myList(crew.tech)).items).toHaveLength(1);
  });
});
