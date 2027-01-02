import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, User } from '../src/models/index.js';
import { DashboardLayout } from '../src/modules/dashlayout/model.js';
import { SPANS } from '../src/modules/dashlayout/rules.js';

useTestApp();

/**
 * The Super Admin's own dashboard arrangement (modules/dashlayout, docs/modules/dashboard-layout.md): saved per
 * person on the server, Super Admin only, structural validation only, never anyone else's, never another
 * company's, and gone with the account.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PW = 'Passw0rd!';
const ROUTE = `${V}/dashboard/layout`;
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const get = (who, headers = {}) => api.get(ROUTE).set(who.auth).set(headers);
const put = (who, body) => api.put(ROUTE).set(who.auth).send(body);
const del = (who) => api.delete(ROUTE).set(who.auth);
const mail = (name) => `${name.toLowerCase().replace(/\W+/g, ".")}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}@example.com`;
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };

const W = (id, hidden = false, span = 12) => ({ id, hidden, span });
const A = [W('welcome'), W('today.plan', false, 6), W('next.best', true, 6), W('kpi.revenue.month', false, 3), W('chart.pipeline', false, 8)];
const B = [W('chart.pipeline', true, 4), W('welcome', false, 9)];
const rowsOf = (tenantId, extra = {}) => DashboardLayout.find({ tenantId, ...extra }).setOptions(X).lean();

let org, tenantId, admin, admin2, other, otherId;
const people = {};

/** A person with a role of their own (a custom role), signed in. */
async function memberOf(o, roleId, name, extra = {}) {
  const email = mail(name);
  const created = ok(await api.post(`${V}/users`).set(o.auth).send({ name, email, roleId, password: PW, ...extra }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: PW }));
  return { id: created.user.id, email, auth: bearer(login.accessToken) };
}

beforeAll(async () => {
  await DashboardLayout.syncIndexes();
  org = await newOrg('Tidy');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  admin2 = { ...(await addMember(org, 'tenant_admin')) };
  const home = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Layout Home' }), 201);
  for (const key of ['branch_admin', 'sales_admin', 'sales_executive', 'technician', 'hr', 'finance', 'sales_manager']) people[key] = await addMember(org, key, ['branch_admin', 'sales_admin'].includes(key) ? { branchId: home.id } : {});
  people.staff = await addMember(org, 'staff');
  // A company's own role that works like an admin role, and a person who was granted every feature but is not the Super Admin.
  const roleLikeAdmin = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Desk Lead', worksLike: 'branch_admin' }), 201);
  people.custom = await memberOf(org, roleLikeAdmin.id, 'Desk Lead', { branchId: home.id });
  const staffWithDashboard = await addMember(org, 'staff');
  const base = ok(await api.get(`${V}/users/${staffWithDashboard.id}/features`).set(org.auth));
  ok(await api.put(`${V}/users/${staffWithDashboard.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'dashboard.view'] }));
  people.granted = staffWithDashboard;

  other = await newOrg('Tidy Other');
  otherId = new mongoose.Types.ObjectId(other.user.tenantId);
});

describe('who is asked', () => {
  it('answers 401 without a session on all three routes', async () => {
    expect((await api.get(ROUTE)).status).toBe(401);
    expect((await api.put(ROUTE).send({ widgets: A })).status).toBe(401);
    expect((await api.delete(ROUTE)).status).toBe(401);
    expect((await api.get(ROUTE).set(bearer('not-a-token'))).status).toBe(401);
    expect((await api.put(ROUTE).set(bearer('not-a-token')).send({ widgets: A })).status).toBe(401);
    expect(await rowsOf(tenantId)).toHaveLength(0);
  });
});

describe('the Super Admin saves, reads, replaces and resets', () => {
  it('starts with nothing saved and says the person may customize', async () => {
    expect(ok(await get(admin))).toEqual({ layout: null, canCustomize: true });
  });

  it('saves a layout, returns it with the server time, and a reload reads the same', async () => {
    const before = Date.now();
    const saved = ok(await put(admin, { widgets: A }));
    expect(Object.keys(saved)).toEqual(['layout']);
    expect(Object.keys(saved.layout).sort()).toEqual(['updatedAt', 'version', 'widgets']);
    expect(saved.layout).toMatchObject({ version: 1, widgets: A });
    expect(Object.keys(saved.layout.widgets[0]).sort()).toEqual(['hidden', 'id', 'span']);
    const at = Date.parse(saved.layout.updatedAt);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 1000);
    const read = ok(await get(admin));
    expect(read).toEqual({ layout: saved.layout, canCustomize: true });
    // Another sign-in of the same person (another device) reads the same.
    const again = ok(await api.post(`${V}/auth/login`).send({ email: admin.email, password: PW }));
    expect(ok(await api.get(ROUTE).set(bearer(again.accessToken))).layout).toEqual(saved.layout);
  });

  it('keeps one row per person with nothing but the arrangement and the times', async () => {
    const rows = await rowsOf(tenantId);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].userId)).toBe(admin.id);
    expect(rows[0].widgets).toEqual(A);
    expect(rows[0].version).toBe(1);
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(rows[0].updatedAt).toBeInstanceOf(Date);
    expect(Object.keys(rows[0]).sort()).toEqual(['__v', '_id', 'createdAt', 'tenantId', 'updatedAt', 'userId', 'version', 'widgets']);
  });

  it('a second save replaces the first (order included) and moves updatedAt on', async () => {
    const first = ok(await get(admin)).layout;
    await new Promise((r) => setTimeout(r, 15));
    const saved = ok(await put(admin, { widgets: B }));
    expect(saved.layout.widgets).toEqual(B);
    expect(Date.parse(saved.layout.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
    expect(ok(await get(admin)).layout.widgets).toEqual(B);
    const rows = await rowsOf(tenantId);
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt.getTime()).toBeLessThan(rows[0].updatedAt.getTime());
    // The same arrangement again is still a save.
    await new Promise((r) => setTimeout(r, 15));
    const same = ok(await put(admin, { widgets: B }));
    expect(Date.parse(same.layout.updatedAt)).toBeGreaterThan(Date.parse(saved.layout.updatedAt));
  });

  it('an id the backend has never heard of is stored as it is (the screen ignores what it does not know)', async () => {
    const odd = [W('some.future-widget_2', false, 2), W('0abc', true, 12), W('a'.repeat(48), false, 9)];
    expect(ok(await put(admin, { widgets: odd })).layout.widgets).toEqual(odd);
  });

  it('takes one widget, every allowed width, and the most it allows', async () => {
    expect(ok(await put(admin, { widgets: [W('a', false, 2)] })).layout.widgets).toHaveLength(1);
    const every = SPANS.map((span, i) => W(`w${i}`, i % 2 === 0, span));
    expect(ok(await put(admin, { widgets: every })).layout.widgets).toEqual(every);
    const most = Array.from({ length: 80 }, (_, i) => W(`w${i}`, i % 3 === 0, SPANS[i % SPANS.length]));
    expect(ok(await put(admin, { widgets: most })).layout.widgets).toEqual(most);
    expect(ok(await get(admin)).layout.widgets).toHaveLength(80);
  });

  it('does not depend on the branch being viewed', async () => {
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Layout North' }), 201);
    const all = ok(await get(admin)).layout;
    expect(ok(await get(admin, { 'X-Branch': branch.id })).layout).toEqual(all);
  });

  it('is not in the profile every request reads, nor on the user', async () => {
    const me = await api.get(`${V}/auth/me`).set(admin.auth);
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).not.toMatch(/widgets|layout/i);
    const u = await User.findById(admin.id).setOptions(X).lean();
    expect(JSON.stringify(u)).not.toMatch(/widgets|layout/i);
  });

  it('writes no audit row (a personal preference)', async () => {
    const n = await AuditLog.countDocuments({ tenantId, $or: [{ action: /dash|layout/i }, { entity: /dash|layout/i }] }).setOptions(X);
    expect(n).toBe(0);
  });

  it('a reset removes the row and is the same when repeated', async () => {
    expect(ok(await del(admin))).toEqual({ layout: null });
    expect(ok(await get(admin))).toEqual({ layout: null, canCustomize: true });
    expect(await rowsOf(tenantId)).toHaveLength(0);
    expect(ok(await del(admin))).toEqual({ layout: null });
    // And a new save after a reset starts again.
    expect(ok(await put(admin, { widgets: A })).layout.widgets).toEqual(A);
    expect(await rowsOf(tenantId)).toHaveLength(1);
  });

  it('two first saves at the same moment leave one row and both answer', async () => {
    const fresh = await addMember(org, 'tenant_admin');
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => put(fresh, { widgets: [W(`race${i}`, false, 6)] })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const rows = await rowsOf(tenantId, { userId: fresh.id });
    expect(rows).toHaveLength(1);
    expect(ok(await get(fresh)).layout.widgets).toEqual(rows[0].widgets);
    ok(await del(fresh));
  });
});

describe('only the Super Admin changes anything', () => {
  // Everyone who has the Dashboard menu but is not the Super Admin; the technician and the support staff have no Dashboard menu.
  const ROLES = ['branch_admin', 'sales_admin', 'sales_executive', 'hr', 'finance', 'sales_manager', 'custom', 'granted'];
  const NO_MENU = ['technician', 'staff'];

  it('refuses every other role on PUT and DELETE with a clear message and stores nothing', async () => {
    const mine = ok(await get(admin)).layout;
    for (const key of [...ROLES, ...NO_MENU]) {
      const put403 = await put(people[key], { widgets: B });
      expect(put403.status, `PUT as ${key}`).toBe(403);
      expect(put403.body.error.message).toMatch(/Only the Super Admin can customize the dashboard/);
      const del403 = await del(people[key]);
      expect(del403.status, `DELETE as ${key}`).toBe(403);
      expect(del403.body.error.message).toMatch(/Only the Super Admin/);
    }
    // An invalid body from someone else is refused for who they are, before anything is said about the body.
    expect((await put(people.hr, { widgets: [] })).status).toBe(403);
    const rows = await rowsOf(tenantId);
    expect(rows.map((r) => String(r.userId))).toEqual([admin.id]);
    expect(ok(await get(admin)).layout).toEqual(mine);
  });

  it('GET gives everyone else no layout and no right to customize', async () => {
    for (const key of ROLES) {
      expect(ok(await get(people[key])), `GET as ${key}`).toEqual({ layout: null, canCustomize: false });
    }
  });

  it('a person without the Dashboard menu has nothing to ask (403 on GET)', async () => {
    for (const key of NO_MENU) expect((await get(people[key])).status, `GET as ${key}`).toBe(403);
  });

  it('never returns a row that exists for someone else, even one put in by hand', async () => {
    const strays = ROLES.map((key) => people[key].id);
    try {
      await DashboardLayout.insertMany(strays.map((userId) => ({ tenantId, userId, widgets: [W('stray', false, 12)] })));
      expect(await rowsOf(tenantId, { userId: { $in: strays } })).toHaveLength(ROLES.length);
      for (const key of ROLES) {
        expect(ok(await get(people[key])), `GET as ${key} with a row in the database`).toEqual({ layout: null, canCustomize: false });
      }
      // The Super Admin's own layout is not given to them either.
      expect(JSON.stringify(ok(await get(people.hr)))).not.toMatch(/welcome|stray|chart/);
    } finally {
      await DashboardLayout.deleteMany({ tenantId, userId: { $in: strays } }).setOptions(X);
    }
  });

  it('a Super Admin who is made an ordinary member is told nothing and can change nothing; their row waits', async () => {
    const was = await addMember(org, 'tenant_admin');
    ok(await put(was, { widgets: B }));
    const staffRole = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles.find((r) => r.key === 'sales_executive');
    ok(await api.patch(`${V}/users/${was.id}`).set(org.auth).send({ roleId: staffRole.id }));
    expect(ok(await get(was))).toEqual({ layout: null, canCustomize: false });
    expect((await put(was, { widgets: A })).status).toBe(403);
    expect((await del(was)).status).toBe(403);
    expect(await rowsOf(tenantId, { userId: was.id })).toHaveLength(1);
    const adminRole = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles.find((r) => r.key === 'tenant_admin');
    ok(await api.patch(`${V}/users/${was.id}`).set(org.auth).send({ roleId: adminRole.id }));
    expect(ok(await get(was)).layout.widgets).toEqual(B);
    ok(await del(was));
  });

  it('a vendor portal login has no way in at all', async () => {
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Layout Vendor', phone: '9840070099' }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: 'Vendor Person', email: mail('vendor') }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    const accepted = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: PW }));
    const partner = { auth: bearer(accepted.accessToken) };
    expect((await get(partner)).status).toBe(403);
    expect((await put(partner, { widgets: A })).status).toBe(403);
    expect((await del(partner)).status).toBe(403);
    expect(await rowsOf(tenantId, { userId: add.login.id })).toHaveLength(0);
  });
});

describe('a layout that is not well formed is refused and nothing changes', () => {
  const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const BAD = [
    ['no widgets', { widgets: [] }],
    ['81 widgets', { widgets: many(81, (i) => W(`w${i}`)) }],
    ['a repeated id', { widgets: [W('a'), W('b'), W('a', true, 6)] }],
    ['an upper-case id', { widgets: [W('Welcome')] }],
    ['an id with a space', { widgets: [W('my widget')] }],
    ['an id with a slash', { widgets: [W('a/b')] }],
    ['an id that climbs', { widgets: [W('../x')] }],
    ['an id that starts with a dash', { widgets: [W('-a')] }],
    ['an id that starts with a dot', { widgets: [W('.a')] }],
    ['an id with a letter outside a-z', { widgets: [W('caf\u00e9')] }],
    ['an id with markup', { widgets: [W('<script>')] }],
    ['an empty id', { widgets: [W('')] }],
    ['a 49 character id', { widgets: [W('a'.repeat(49))] }],
    ['a number for an id', { widgets: [{ id: 7, hidden: false, span: 6 }] }],
    ['no id', { widgets: [{ hidden: false, span: 6 }] }],
    ['an operator for an id', { widgets: [{ id: { $gt: '' }, hidden: false, span: 6 }] }],
    ['span 5', { widgets: [W('a', false, 5)] }],
    ['span 0', { widgets: [W('a', false, 0)] }],
    ['span 13', { widgets: [W('a', false, 13)] }],
    ['span 1', { widgets: [W('a', false, 1)] }],
    ['span -6', { widgets: [W('a', false, -6)] }],
    ['span 6.5', { widgets: [W('a', false, 6.5)] }],
    ["span '6' as text", { widgets: [{ id: 'a', hidden: false, span: '6' }] }],
    ['span null', { widgets: [{ id: 'a', hidden: false, span: null }] }],
    ['no span', { widgets: [{ id: 'a', hidden: false }] }],
    ["hidden 'true' as text", { widgets: [{ id: 'a', hidden: 'true', span: 6 }] }],
    ['hidden 1', { widgets: [{ id: 'a', hidden: 1, span: 6 }] }],
    ['hidden null', { widgets: [{ id: 'a', hidden: null, span: 6 }] }],
    ['no hidden', { widgets: [{ id: 'a', span: 6 }] }],
    ['an extra key on a widget', { widgets: [{ id: 'a', hidden: false, span: 6, title: 'x' }] }],
    ['a saved time sent by the caller', { widgets: [{ id: 'a', hidden: false, span: 6, updatedAt: '2020-01-01' }] }],
    ['an extra key beside widgets', { widgets: [W('a')], version: 1 }],
    ['the person named in the body', { widgets: [W('a')], userId: '507f1f77bcf86cd799439011' }],
    ['the company named in the body', { widgets: [W('a')], tenantId: '507f1f77bcf86cd799439011' }],
    ['widgets that are not a list', { widgets: { id: 'a', hidden: false, span: 6 } }],
    ['widgets as text', { widgets: 'a' }],
    ['widgets null', { widgets: null }],
    ['a widget that is not an object', { widgets: ['a'] }],
    ['a nested list', { widgets: [[W('a')]] }],
    ['no widgets key', {}],
    ['a list at the top', [W('a')]],
    ['an empty list at the top', []],
  ];
  let kept;
  beforeAll(async () => {
    ok(await put(admin, { widgets: A }));
    kept = ok(await get(admin)).layout;
  });

  it.each(BAD)('%s: 400, with the reason in words', async (_name, body) => {
    const r = await put(admin, body);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('BAD_REQUEST');
    expect(r.body.error.message.length).toBeGreaterThan(10);
    expect(r.body.error.message.length).toBeLessThan(200);
    expect(r.body.error.message).not.toMatch(/zod|invalid input|unrecognized key|\[object/i);
  });

  it('left the saved layout exactly as it was, and no other row appeared', async () => {
    expect(ok(await get(admin)).layout).toEqual(kept);
    const rows = await rowsOf(tenantId);
    expect(rows.map((r) => String(r.userId))).toEqual([admin.id]);
    expect(rows[0].widgets).toEqual(A);
    expect(rows[0].updatedAt.toISOString()).toBe(kept.updatedAt);
  });

  it('says which widget and what is wrong, without repeating what was sent', async () => {
    const span = await put(admin, { widgets: [W('a'), W('b', false, 5)] });
    expect(span.body.error.message).toMatch(/^Widget 2: the width \(span\) must be one of 2, 3, 4, 6, 8, 9 or 12/);
    const dup = await put(admin, { widgets: [W('a'), W('b'), W('b')] });
    expect(dup.body.error.message).toBe('Widget 3: this id is already used by an earlier widget');
    const markup = await put(admin, { widgets: [W('<script>alert(1)</script>')] });
    expect(markup.body.error.message).toMatch(/^Widget 1: the id must be 1 to 48 characters/);
    expect(markup.body.error.message).not.toContain('script');
    const none = await put(admin, { widgets: [] });
    expect(none.body.error.message).toBe('Send at least one widget');
    const lots = await put(admin, { widgets: many(81, (i) => W(`w${i}`)) });
    expect(lots.body.error.message).toBe('Send at most 80 widgets');
    const key = await put(admin, { widgets: [{ id: 'a', hidden: false, span: 6, secret_field_name: 1 }] });
    expect(key.body.error.message).toBe('Widget 1: send only id, hidden and span');
    expect(key.body.error.message).not.toContain('secret_field_name');
  });

  it('refuses a body that is not JSON, and one that is too large, without storing anything', async () => {
    const broken = await api.put(ROUTE).set(admin.auth).set('Content-Type', 'application/json').send('{"widgets": [');
    expect(broken.status).toBe(400);
    const padded = await put(admin, { widgets: [W('a')], pad: 'x'.repeat(20_000) });
    expect(padded.status).toBe(413);
    const huge = await put(admin, { widgets: [W('a')], pad: 'x'.repeat(1_200_000) });
    expect(huge.status).toBe(413);
    const text = await api.put(ROUTE).set(admin.auth).set('Content-Type', 'text/plain').send('widgets');
    expect(text.status).toBe(400);
    expect(ok(await get(admin)).layout).toEqual(kept);
  });

  it('refuses keys that reach for an object prototype, and ids with control or look-alike characters, and stores nothing', async () => {
    const raws = [
      '{"__proto__":{"isAdmin":true},"widgets":[{"id":"a","hidden":false,"span":6}]}',
      '{"widgets":[{"id":"a","hidden":false,"span":6,"__proto__":{"x":1}}]}',
      '{"widgets":[{"id":"a","hidden":false,"span":6,"constructor":{"prototype":{"x":1}}}]}',
      '{"constructor":{"prototype":{"x":1}},"widgets":[{"id":"a","hidden":false,"span":6}]}',
      '{"widgets":[{"id":"__proto__","hidden":false,"span":6}]}',
      '{"widgets":[{"id":"a","hidden":false,"span":6,"span":5}]}',
    ];
    for (const text of raws) {
      const r = await api.put(ROUTE).set(admin.auth).set('Content-Type', 'application/json').send(text);
      expect(r.status, text).toBe(400);
    }
    expect({}.x).toBeUndefined();
    expect({}.isAdmin).toBeUndefined();
    // A line break after the id, a zero byte, a zero-width space, a full-width letter, a right-to-left override: none is an id.
    for (const id of ['a\n', 'a\r\n', '\na', 'a\u0000', 'a\u200b', '\uff41', 'a\tb', '\u202ea', 'a\u2028', 'a;b', 'a$ne']) {
      expect((await put(admin, { widgets: [W(id)] })).status, JSON.stringify(id)).toBe(400);
    }
    expect(ok(await get(admin)).layout).toEqual(kept);
    expect(await rowsOf(tenantId)).toHaveLength(1);
    // Words that are also names on an object are only words here.
    const words = ['constructor', 'prototype', 'hasownproperty', 'tostring'];
    const saved = ok(await put(admin, { widgets: words.map((id) => W(id)) }));
    expect(saved.layout.widgets.map((w) => w.id)).toEqual(words);
    ok(await put(admin, { widgets: A }));
  });

  it('the biggest allowed layout is far inside the size limit', async () => {
    const biggest = { widgets: many(80, (i) => W(`${'a'.repeat(45)}${String(i).padStart(2, '0')}`, true, 12)) };
    expect(JSON.stringify(biggest).length).toBeLessThan(16 * 1024);
    expect(ok(await put(admin, biggest)).layout.widgets).toHaveLength(80);
    ok(await put(admin, { widgets: A }));
  });
});

describe('each person has their own, and each company', () => {
  it('two Super Admins of one company arrange theirs separately', async () => {
    const first = ok(await put(admin, { widgets: A })).layout;
    const second = ok(await put(admin2, { widgets: B })).layout;
    expect(ok(await get(admin)).layout).toEqual(first);
    expect(ok(await get(admin2)).layout).toEqual(second);
    expect(first.widgets).not.toEqual(second.widgets);
    expect(await rowsOf(tenantId)).toHaveLength(2);
    // One resets theirs; the other keeps theirs.
    ok(await del(admin2));
    expect(ok(await get(admin2)).layout).toBeNull();
    expect(ok(await get(admin)).layout).toEqual(first);
    ok(await put(admin2, { widgets: B }));
  });

  it("a company never sees or changes another company's layout", async () => {
    expect(ok(await get(other))).toEqual({ layout: null, canCustomize: true });
    const theirs = ok(await put(other, { widgets: [W('theirs', true, 2)] })).layout;
    expect(ok(await get(other)).layout.widgets).toEqual([W('theirs', true, 2)]);
    // Ours are untouched, and theirs do not show in ours.
    expect(ok(await get(admin)).layout.widgets).toEqual(A);
    expect(ok(await get(admin2)).layout.widgets).toEqual(B);
    expect(JSON.stringify(ok(await get(admin)))).not.toContain('theirs');
    expect(await rowsOf(otherId)).toHaveLength(1);
    expect(await rowsOf(tenantId)).toHaveLength(2);
    // A reset in one company removes nothing of the other.
    ok(await del(other));
    expect(ok(await get(admin)).layout.widgets).toEqual(A);
    expect(await rowsOf(otherId)).toHaveLength(0);
    expect(theirs.widgets).toHaveLength(1);
  });

  it('a row of another company is refused by the database layer when asked for through this company', async () => {
    await put(other, { widgets: [W('theirs', false, 6)] });
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    await expect(runWithTenant(tenantId, async () => await DashboardLayout.findOne({ tenantId: otherId }))).rejects.toThrow(/foreign tenant/);
    // A query with no company at all is narrowed to the request's own company.
    const mineOnly = await runWithTenant(tenantId, async () => await DashboardLayout.find({}).lean());
    expect(mineOnly.every((r) => String(r.tenantId) === String(tenantId))).toBe(true);
    ok(await del(other));
  });
});

describe('what happens to a layout with the person and the company', () => {
  it("a Super Admin's layout goes with their account; the others' stay", async () => {
    const leaving = await addMember(org, 'tenant_admin');
    ok(await put(leaving, { widgets: A }));
    expect(await rowsOf(tenantId, { userId: leaving.id })).toHaveLength(1);
    ok(await api.post(`${V}/account/delete`).set(leaving.auth).send({ password: PW }));
    expect(await rowsOf(tenantId, { userId: leaving.id })).toHaveLength(0);
    expect(ok(await get(admin)).layout.widgets).toEqual(A);
    expect(ok(await get(admin2)).layout.widgets).toEqual(B);
  });

  it('a stray row of an ordinary member goes when "All staff logins" are deleted, a Super Admin\'s stays', async () => {
    const o = await newOrg('LayoutWipe');
    const member = await addMember(o, 'sales_executive');
    const oid = new mongoose.Types.ObjectId(o.user.tenantId);
    ok(await put(o, { widgets: A }));
    await DashboardLayout.create({ tenantId: oid, userId: member.id, widgets: [W('stray')] });
    expect(await rowsOf(oid)).toHaveLength(2);
    ok(await api.post(`${V}/data/wipe`).set(o.auth).send({ what: ['users'], password: PW, confirm: 'DELETE' }));
    const left = await rowsOf(oid);
    expect(left.map((r) => String(r.userId))).toEqual([o.user.id]);
  });

  it('deleting the organization for good removes its layouts', async () => {
    const o = await newOrg('LayoutGone');
    const oid = new mongoose.Types.ObjectId(o.user.tenantId);
    ok(await put(o, { widgets: A }));
    const { purgeTenant } = await import('../src/modules/data/service.js');
    await purgeTenant(oid);
    expect(await rowsOf(oid)).toHaveLength(0);
    expect(await rowsOf(tenantId)).toHaveLength(2);
  });
});

describe('the company backup', () => {
  const download = (who) => api.get(`${V}/backup/download`).set(who.auth).buffer(true).parse(binary);
  const table = (res) => JSON.parse(strFromU8(unzipSync(new Uint8Array(res.body))['data/dashboardlayouts.json']));

  it("holds the company's layouts for the Super Admin and restores them", async () => {
    await put(other, { widgets: [W('theirs')] });
    const res = await download(admin);
    expect(res.status).toBe(200);
    const { EJSON } = mongoose.mongo.BSON;
    const rows = EJSON.parse(strFromU8(unzipSync(new Uint8Array(res.body))['data/dashboardlayouts.json']));
    expect(rows.map((r) => String(r.userId)).sort()).toEqual([admin.id, admin2.id].sort());
    expect(JSON.stringify(rows)).not.toContain('theirs');
    expect(rows.find((r) => String(r.userId) === admin.id).widgets).toEqual(A);

    // Restore: the table goes back the way mongoimport puts it, and the screens read it again.
    const before = ok(await get(admin)).layout;
    await DashboardLayout.deleteMany({ tenantId }).setOptions(X);
    expect(ok(await get(admin)).layout).toBeNull();
    await DashboardLayout.collection.insertMany(rows);
    expect(ok(await get(admin)).layout).toEqual(before);
    expect(ok(await get(admin2)).layout.widgets).toEqual(B);
    ok(await del(other));
  });

  it("does not hand a layout to someone else who downloads the backup", async () => {
    // A person who manages the settings without being the Super Admin.
    const manager = await addMember(org, 'finance');
    const base = ok(await api.get(`${V}/users/${manager.id}/features`).set(org.auth));
    ok(await api.put(`${V}/users/${manager.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'settings.manage'] }));
    const res = await download(manager);
    expect(res.status).toBe(200);
    expect(table(res)).toEqual([]);
    expect(JSON.stringify(unzipSync(new Uint8Array(res.body))['data/dashboardlayouts.json'] && strFromU8(unzipSync(new Uint8Array(res.body))['data/dashboardlayouts.json']))).not.toMatch(/welcome|chart/);
  });
});

describe('the route is documented', () => {
  it('lists the three operations, with the Super Admin rule and the allowed widths', async () => {
    const { openapi: spec } = await import('../src/config/openapi.js'); // the document the server serves at /api/v1/openapi.json
    const path = spec.paths['/api/v1/dashboard/layout'];
    expect(Object.keys(path).sort()).toEqual(['delete', 'get', 'put']);
    expect(path.get.description).toBe('Requires permission: dashboard.view');
    expect(path.put.description).toMatch(/dashboard\.view.*Super Admin only/);
    expect(path.delete.description).toMatch(/Super Admin only/);
    const widget = path.put.requestBody.content['application/json'].schema.properties.widgets.items;
    expect(widget.properties.span.enum).toEqual(SPANS);
    expect(widget.additionalProperties).toBe(false);
    expect(path.put.requestBody.content['application/json'].schema.properties.widgets).toMatchObject({ minItems: 1, maxItems: 80 });
  });

  it('leaves the dashboard itself as it was', async () => {
    const r = await api.get(`${V}/dashboard`).set(admin.auth);
    expect(r.status).toBe(200);
  });
});
