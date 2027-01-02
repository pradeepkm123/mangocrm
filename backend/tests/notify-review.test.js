import http from 'node:http';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useTestApp, api, app, newOrg, addMember, setOrgPlan } from './helpers.js';
import env from '../src/config/env.js';
import { Notification, Tenant, User } from '../src/models/index.js';
import { PartnerRole, TradePartner } from '../src/modules/partners/model.js';
import { notify, notifyMany, notifyPerm, onNotify } from '../src/services/notification.service.js';
import { judge, hiddenTypesFor } from '../src/services/notification-guard.js';
import { initSocket } from '../src/realtime/socket.js';

/**
 * THE GUARD UNDER ATTACK (independent review of services/notification.service.js, notification-guard.js, notification-rules.js and
 * realtime/socket.js): hostile recipients, hostile companies, hostile types, a recipient list that went stale, a very large audience,
 * and a live connection that outlives what it was allowed to hear.
 */
useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withDeleted: true, withPartners: true };
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const bell = async (who) => (await api.get(`${V}/notifications`).set(who.auth)).body.data;
const rowCount = () => Notification.countDocuments({}).setOptions(X);

async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, email, auth: bearer(acc.body.data.accessToken), token: acc.body.data.accessToken };
}

describe('the guard against hostile recipients, companies and types', () => {
  let org, other, tenantId, hr, sales, staff, vendor, partnerLogin, roles;

  beforeAll(async () => {
    org = await newOrg('Review');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    other = await newOrg('Review Other');
    hr = await addMember(org, 'hr');
    sales = await addMember(org, 'sales_executive');
    staff = await addMember(org, 'staff');
    vendor = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Review Vendor', phone: '9840077101' })).body.data;
    partnerLogin = await portalLogin(org, vendor.id, 'Review Vendor Person');
    roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
  });

  it('never throws and never stores for anything that is not a login', async () => {
    const before = await rowCount();
    const junk = [undefined, null, '', 'abc', 0, 5, true, {}, [], ['x'], { _id: 'nope' }, { _id: { $ne: null } }, { $ne: null }, '0'.repeat(24), 'abcdefghijkl', String(new mongoose.Types.ObjectId()), new mongoose.Types.ObjectId()];
    for (const who of junk) expect(await notify(tenantId, who, { type: 'lead.assigned', title: 'x' }), JSON.stringify(who)).toBeNull();
    expect(await notifyMany(tenantId, junk, { type: 'lead.assigned', title: 'x' })).toEqual([]);
    expect(await notifyMany(tenantId, null, { type: 'lead.assigned', title: 'x' })).toEqual([]);
    expect(await notifyMany(tenantId, 'not a list', { type: 'lead.assigned', title: 'x' })).toEqual([]);
    expect(await rowCount()).toBe(before);
    // Among nonsense, a real login is still told once, and only once.
    const told = await notifyMany(tenantId, [null, sales.id, undefined, '', sales.id, { _id: sales.id }, 'abc'], { type: 'lead.assigned', title: 'Once' });
    expect(told.map((n) => String(n.userId))).toEqual([String(sales.id)]);
  });

  it('never reaches another company, whatever company id it is handed', async () => {
    const before = await rowCount();
    const foreign = [undefined, null, '', 'nope', {}, [], 0, String(new mongoose.Types.ObjectId()), new mongoose.Types.ObjectId(), other.user.tenantId, String(other.user.tenantId)];
    for (const t of foreign) {
      expect(await notify(t, sales.id, { type: 'lead.assigned', title: 'Not yours' }), `company ${JSON.stringify(t)} with a login of another company`).toBeNull();
      expect(await notifyMany(t, [sales.id, hr.id, org.user.id], { type: 'team', title: 'Not yours' }), `company ${JSON.stringify(t)} (many)`).toEqual([]);
    }
    // The other company's own admin is reachable through its own company only.
    expect(await notify(org.user.tenantId, other.user.id, { type: 'team', title: 'Nope' })).toBeNull();
    expect(await notify(other.user.tenantId, other.user.id, { type: 'team', title: 'Its own' })).toBeTruthy();
    expect(await rowCount()).toBe(before + 1);
    // The same through a guard read of the whole company: the answer names no login of the other company.
    const d = await judge(tenantId, [other.user.id, sales.id], { type: 'lead.assigned' });
    expect(d.get(String(other.user.id))).toEqual({ ok: false, reason: 'no_user' });
    expect(d.get(String(sales.id)).ok).toBe(true);
  });

  it('treats a type it is given as data: no name on Object.prototype, no odd spelling, opens a door', async () => {
    const warn = vi.spyOn((await import('../src/utils/logger.js')).logger, 'warn');
    for (const type of ['constructor', '__proto__', 'hasOwnProperty', 'toString', 'valueOf']) {
      // A name that is not in the registry is the named staff login's alone, never a partner's, and the registry is not widened.
      expect(await notify(tenantId, partnerLogin.id, { type, title: 'x' }), type).toBeNull();
    }
    // Without a type there is nothing to decide on: nothing is sent.
    expect(await notify(tenantId, sales.id, { title: 'No type' })).toBeNull();
    expect(await notify(tenantId, sales.id, { type: '', title: 'Empty type' })).toBeNull();
    expect(await notify(tenantId, sales.id, null)).toBeNull();
    expect(await notify(tenantId, sales.id, undefined)).toBeNull();
    // A spelling of an HR type that is not the registered one is treated as an unknown type: for a login that holds no HR power it is the
    // named login's alone (the registry says nothing about it), never a partner's. Upper case and stray spaces do not match, so the only
    // thing the names open is the fail-safe: named staff, nobody else.
    for (const type of ['HRMS.exit.new', ' hrms.exit.new', 'hrms.exit.new ', 'hrms.exit.new\n']) {
      expect(await notify(tenantId, partnerLogin.id, { type, title: 'x' }), JSON.stringify(type)).toBeNull();
    }
    expect(await notify(tenantId, staff.id, { type: 'hrms.exit.new\u0000', title: 'x' })).toBeNull(); // still an HR name: HR only
    warn.mockRestore();
  });

  it('a link that climbs out of the page it names is not a link', async () => {
    const a = await notify(tenantId, partnerLogin.id, { type: 'portal.rule', title: 'Look', link: '/portal/../leads/1' });
    expect(a.link).toBeUndefined();
    const b = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look', link: '/todo/%2e%2e/billing' });
    expect(b.link).toBeUndefined();
    const c = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look', link: '/todo/..%2fbilling' });
    expect(c.link).toBeUndefined();
    // A browser drops a tab or a line break wherever it stands in an address: "/todo/.<tab>./billing" is "/todo/../billing" to it.
    for (const link of ['/todo/.\t./billing', '/todo/..\n/billing', '/todo\r/x', '/todo/\u0000x']) {
      const stored = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look', link });
      expect(stored, JSON.stringify(link)).toBeTruthy();
      expect(stored.link, JSON.stringify(link)).toBeUndefined();
    }
    const d = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look', link: '/todo?date=2027-01-01' });
    expect(d.link).toBe('/todo?date=2027-01-01');
  });

  it('the module rule of the HR module is a floor: a caller cannot widen it with its own "needs"', async () => {
    for (const [type, needs] of [['hrms.exit.new', 'leads.view'], ['hrms.settlement.paid', ['chat.use']], ['hrms.grievance.new', 'hrms.self'], ['hrms.asset.return', []], ['hrms.exit.completed', ''], ['hrms.exit.review', null]]) {
      for (const who of [sales, staff]) expect(await notify(tenantId, who.id, { type, needs, title: 'HR only' }), `${type} with needs ${JSON.stringify(needs)} to ${who.email}`).toBeNull();
      expect(await notify(tenantId, hr.id, { type, title: 'HR' }), `${type} to HR`).toBeTruthy();
    }
    // The employee notices are for hrms.self holders; a partner never, whatever it says.
    expect(await notify(tenantId, partnerLogin.id, { type: 'hrms.announcement', needs: 'chat.use', title: 'News' })).toBeNull();
    expect(await notify(tenantId, staff.id, { type: 'hrms.announcement', needs: 'chat.use', title: 'News' })).toBeTruthy();
  });

  it('an empty list of needs does not remove what the type needs', async () => {
    // Nobody may send "needs: []" or "needs: ''" to make a type reach everyone: the type's own need holds.
    for (const needs of [[], '', null, undefined, [null], ['']]) {
      expect(await notify(tenantId, staff.id, { type: 'leave.request', needs, title: 'Leave to decide' }), JSON.stringify(needs)).toBeNull(); // needs leave.approve
      expect(await notify(tenantId, hr.id, { type: 'leave.request', needs, title: 'Leave to decide' }), JSON.stringify(needs)).toBeTruthy();
    }
  });

  it('checks the branch at delivery: a login moved to another branch is no longer told of the old branch', async () => {
    const north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North Review' })).body.data.id;
    const south = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South Review' })).body.data.id;
    const tech = await addMember(org, 'technician', { branchId: north });
    const notice = { type: 'service.status', title: 'A job moved', link: '/services/1', branchId: north };
    expect(await notify(tenantId, tech.id, notice)).toBeTruthy();
    // Moved to the south branch after the list of people was made.
    expect((await api.patch(`${V}/users/${tech.id}`).set(org.auth).send({ branchId: south })).status).toBe(200);
    expect(await notify(tenantId, tech.id, notice)).toBeNull();
    expect((await judge(tenantId, [tech.id], notice)).get(String(tech.id)).reason).toBe('branch');
    expect(await notify(tenantId, tech.id, { ...notice, branchId: south })).toBeTruthy();
    // A notice of two branches (a stock transfer) reaches the people of either end.
    expect(await notify(tenantId, tech.id, { ...notice, branchId: [north, south] })).toBeTruthy();
    expect(await notify(tenantId, tech.id, { ...notice, branchId: [north, String(new mongoose.Types.ObjectId())] })).toBeNull();
  });

  it('a partner login whose id is passed by mistake gets nothing of the company\'s', async () => {
    const before = await Notification.countDocuments({ tenantId, userId: partnerLogin.id }).setOptions(X);
    const types = ['lead.assigned', 'service.assigned', 'leave.request', 'payroll.slip', 'hrms.announcement', 'hrms.exit.new', 'team', 'olddata.received', 'backup.reminder', 'mango.briefing', 'note.new', 'birthday.today', 'holiday.wish', 'chat.message', 'task.assigned'];
    for (const type of types) expect(await notify(tenantId, partnerLogin.id, { type, title: 'Staff only', link: '/leads' }), type).toBeNull();
    expect(await Notification.countDocuments({ tenantId, userId: partnerLogin.id }).setOptions(X)).toBe(before);
    // And a portal-kind row that was stored some other way never shows on a staff bell, nor a staff row on a partner's.
    await Notification.create({ tenantId, userId: partnerLogin.id, type: 'lead.assigned', title: 'Stored by hand' });
    await Notification.create({ tenantId, userId: sales.id, type: 'portal.payment', title: 'Stored by hand', link: '/portal/money' });
    expect((await bell(partnerLogin)).items.map((n) => n.type)).not.toContain('lead.assigned');
    expect((await bell(sales)).items.map((n) => n.type)).not.toContain('portal.payment');
    expect((await bell(partnerLogin)).unread).toBe((await bell(partnerLogin)).items.filter((n) => !n.readAt).length);
  });

  it('a partner login whose role cannot read money is neither told nor shown the amounts of money notices', async () => {
    const v2 = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Review Vendor Two', phone: '9840077102' })).body.data;
    const clerk = await portalLogin(org, v2.id, 'Review Clerk');
    const partner = await TradePartner.findOne({ tenantId, vendorId: v2.id }).lean();
    const role = await PartnerRole.create({ tenantId, partnerId: partner._id, key: 'orders_only', name: 'Orders only', permissions: ['orders.view'] });
    await User.updateOne({ tenantId, _id: clerk.id }, { $set: { partnerRoleId: role._id } }).setOptions({ withPartners: true });
    // Stored before the role was narrowed (a payment of 5,000): the bell and its count leave it out now.
    await Notification.create({ tenantId, userId: clerk.id, type: 'portal.payment', title: 'Payment of ₹5,000 made', link: '/portal/money' });
    await Notification.create({ tenantId, userId: clerk.id, type: 'portal.order', title: 'A new order', link: '/portal/orders/1' });
    const shown = await bell(clerk);
    expect(shown.items.map((n) => n.type)).toEqual(['portal.order']);
    expect(shown.unread).toBe(1);
    expect(await notify(tenantId, clerk.id, { type: 'portal.payment', title: 'Payment of ₹5,000 made', link: '/portal/money' })).toBeNull();
  });

  it('counts, lists and marks as read for the login alone, even for a row id that belongs to another', async () => {
    const one = await addMember(org, 'technician');
    const two = await addMember(org, 'technician');
    const a = await notify(tenantId, one.id, { type: 'service.assigned', title: 'Job A', link: '/services/1' });
    await notify(tenantId, two.id, { type: 'service.assigned', title: 'Job B', link: '/services/2' });
    // Another login cannot read it (the id of a row that is not theirs), nor mark it read with the mark-all call.
    expect((await api.post(`${V}/notifications/${a._id}/read`).set(two.auth)).status).toBe(204);
    expect((await bell(one)).unread).toBe(1);
    expect((await api.post(`${V}/notifications/read`).set(two.auth)).status).toBe(204);
    expect((await bell(one)).unread).toBe(1);
    expect((await bell(two)).unread).toBe(0);
    // A malformed id is refused, not treated as "all".
    const bad = await api.post(`${V}/notifications/not-an-id/read`).set(one.auth);
    expect([400, 404]).toContain(bad.status);
    expect((await bell(one)).unread).toBe(1);
    // Another company's login sees none of it, whatever the id.
    expect((await api.post(`${V}/notifications/${a._id}/read`).set(other.auth)).status).toBe(204);
    expect((await bell(one)).unread).toBe(1);
    expect((await bell(other)).items.map((n) => String(n.id))).not.toContain(String(a._id));
  });

  it('the bell of a login hides what its role can no longer read, even for a type the role never had', async () => {
    const who = await addMember(org, 'staff');
    for (const [type, link] of [['hrms.exit.new', '/hrms/exits?exit=1'], ['hrms.settlement.paid', '/hrms/settlements'], ['payroll.slip', '/payroll'], ['olddata.received', '/old-data'], ['leave.request', '/attendance?tab=requests'], ['lead.assigned', '/leads/1'], ['service.assigned', '/services/1']]) {
      await Notification.create({ tenantId, userId: who.id, type, title: `Stored ${type}`, link });
    }
    const shown = (await bell(who)).items.map((n) => n.type).sort();
    // Support staff: no HR power, no leads, no jobs, no leave decisions, no old data management. Salary slips are their own (payroll.self).
    expect(shown).toEqual(['payroll.slip']);
    expect(hiddenTypesFor({ tradePartnerId: null, permissions: new Set() })).toContain('hrms.exit.new');
  });

  it('a recipient list built from an old role key is not trusted: a person moved out of HR is not told', async () => {
    const was = await addMember(org, 'hr');
    expect(await notify(tenantId, was.id, { type: 'hrms.exit.new', title: 'Resignation' })).toBeTruthy();
    const staffRole = roles.find((r) => r.key === 'staff');
    expect((await api.patch(`${V}/users/${was.id}`).set(org.auth).send({ roleId: staffRole.id })).status).toBe(200);
    expect(await notify(tenantId, was.id, { type: 'hrms.exit.new', title: 'Resignation' })).toBeNull();
    expect(await notify(tenantId, was.id, { type: 'hrms.announcement', title: 'News' })).toBeTruthy(); // still an employee
    // And the reverse: promoted into HR, they are told at once.
    const hrRole = roles.find((r) => r.key === 'hr');
    expect((await api.patch(`${V}/users/${was.id}`).set(org.auth).send({ roleId: hrRole.id })).status).toBe(200);
    expect(await notify(tenantId, was.id, { type: 'hrms.exit.new', title: 'Resignation' })).toBeTruthy();
  });

  it('is not fooled by the company being switched off: nothing is stored for a suspended company', async () => {
    const third = await newOrg('Review Suspended');
    const inside = await addMember(third, 'sales_executive');
    expect(await notify(third.user.tenantId, inside.id, { type: 'lead.assigned', title: 'Before' })).toBeTruthy();
    await Tenant.updateOne({ _id: third.user.tenantId }, { $set: { status: 'suspended' } }).setOptions({ crossTenant: true });
    const before = await Notification.countDocuments({ tenantId: third.user.tenantId }).setOptions(X);
    expect(await notify(third.user.tenantId, inside.id, { type: 'lead.assigned', title: 'While suspended' })).toBeNull();
    expect((await judge(third.user.tenantId, [inside.id], { type: 'lead.assigned' })).get(String(inside.id)).reason).toBe('company_inactive');
    expect(await Notification.countDocuments({ tenantId: third.user.tenantId }).setOptions(X)).toBe(before);
    await Tenant.updateOne({ _id: third.user.tenantId }, { $set: { status: 'active' } }).setOptions({ crossTenant: true });
    expect(await notify(third.user.tenantId, inside.id, { type: 'lead.assigned', title: 'After' })).toBeTruthy();
  });
});

describe('a big audience costs a handful of queries, not one per person', () => {
  let org, tenantId, salesRole, staffRole, branchRole, ids;

  /** Counts what the database is asked while `fn` runs. */
  async function counting(fn) {
    const calls = [];
    mongoose.set('debug', (coll, method) => calls.push(`${coll}.${method}`));
    const t0 = Date.now();
    try {
      const out = await fn();
      return { out, calls, ms: Date.now() - t0 };
    } finally {
      mongoose.set('debug', false);
    }
  }

  beforeAll(async () => {
    org = await newOrg('Crowd');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    salesRole = roles.find((r) => r.key === 'sales_executive');
    staffRole = roles.find((r) => r.key === 'staff');
    branchRole = roles.find((r) => r.key === 'branch_admin');
    const b1 = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Crowd Branch One' })).body.data.id;
    const b2 = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Crowd Branch Two' })).body.data.id;
    const docs = [];
    for (let i = 0; i < 6000; i += 1) {
      docs.push({
        tenantId, name: `Crowd ${i}`, email: `crowd${i}@crowd.example`, roleId: i % 3 === 0 ? salesRole.id : i % 3 === 1 ? staffRole.id : branchRole.id,
        branchId: i % 3 === 2 ? (Math.floor(i / 3) % 2 ? b2 : b1) : null, status: 'active', emailVerified: true,
      });
    }
    ids = (await User.insertMany(docs, { ordered: false })).map((u) => String(u._id));
  }, 120_000);

  it('decides for 6,000 logins with a few queries', async () => {
    const { out, calls, ms } = await counting(() => judge(tenantId, ids, { type: 'lead.assigned', link: '/leads' }));
    expect(out.size).toBe(6000);
    const ok = [...out.values()].filter((d) => d.ok).length;
    // Sales staff and branch admins hold leads.view; Support staff do not.
    expect(ok).toBe(ids.filter((_, i) => i % 3 !== 1).length);
    expect(calls.length, calls.join(',')).toBeLessThanOrEqual(6);
    expect(ms).toBeLessThan(10_000);
  }, 60_000);

  it('decides "whose record is it" for 6,000 logins with a few queries as well', async () => {
    const owner = ids[2]; // a branch admin of the first branch (the one in 5 runs the second)
    const { out, calls, ms } = await counting(() => judge(tenantId, ids, { type: 'service.status', link: '/services/1', ownerId: [owner] }));
    expect(out.size).toBe(6000);
    expect(calls.length, calls.join(',')).toBeLessThanOrEqual(8);
    expect(ms).toBeLessThan(10_000);
    // The owner, and every branch admin of their branch, are told; a branch admin of the other branch, and Sales staff (no jobs), are not.
    const told = new Set([...out].filter(([, d]) => d.ok).map(([id]) => id));
    expect(told.has(owner)).toBe(true);
    expect(told.has(ids[8])).toBe(true); // another branch admin of the same branch
    expect(told.has(ids[5])).toBe(false); // the other branch
    expect(told.has(ids[0])).toBe(false); // Sales staff hold no jobs
    expect([...out.values()].find((d) => !d.ok && d.reason === 'owner')).toBeTruthy();
  }, 60_000);

  it('stores for a thousand logins in one pass and tells each one once', async () => {
    const audience = ids.filter((_, i) => i % 3 === 0).slice(0, 1000);
    const seen = [];
    onNotify((n) => { seen.push(String(n.userId)); });
    const { out, calls, ms } = await counting(() => notifyMany(tenantId, audience, { type: 'lead.assigned', title: 'A thousand', link: '/leads' }));
    expect(out.length).toBe(1000);
    // A decision for the lot is a few reads; a row each is the write (the stored rows are what the bell shows).
    const reads = calls.filter((c) => !/notifications\./.test(c));
    expect(reads.length, reads.join(',')).toBeLessThanOrEqual(6);
    expect(ms).toBeLessThan(30_000);
    await vi.waitFor(() => expect(new Set(seen).size).toBeGreaterThanOrEqual(1000));
    expect(new Set(out.map((n) => String(n.userId))).size).toBe(1000);
  }, 120_000);

  it('tells a company of three hundred one by one in reasonable time', async () => {
    const audience = ids.filter((_, i) => i % 3 === 0).slice(0, 300);
    const t0 = Date.now();
    let told = 0;
    for (const id of audience) if (await notify(tenantId, id, { type: 'lead.followup', title: 'Follow up', link: '/leads?due=today' })) told += 1;
    const ms = Date.now() - t0;
    expect(told).toBe(300);
    expect(ms).toBeLessThan(30_000);
  }, 120_000);

  it('a notice to everyone who holds a permission reaches every holder, not only the first fifty', async () => {
    // The 2,000 branch administrators and the Super Admin hold billing.approve: a request for approval must reach each of them.
    const holders = ids.filter((_, i) => i % 3 === 2).length + 1;
    const out = await notifyPerm({ tenantId }, 'billing.approve', { type: 'billing.credit_request', title: 'Every approver' });
    expect(out.length).toBe(holders);
    expect(new Set(out.map((n) => String(n.userId))).size).toBe(holders);
    // A caller that names a limit keeps it.
    const some = await notifyPerm({ tenantId }, 'billing.approve', { type: 'billing.credit_request', title: 'Three approvers' }, { limit: 3 });
    expect(some.length).toBe(3);
  }, 180_000);
});

/** A socket.io client over a plain WebSocket (engine.io 4, socket.io 5): the backend has no client of its own. */
function connectRaw(port, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    const client = { ws, events: [], closed: false, close: () => ws.close() };
    const timer = setTimeout(() => reject(new Error('socket did not connect')), 8000);
    ws.onmessage = (m) => {
      const d = String(m.data);
      if (d[0] === '0') ws.send(`40${JSON.stringify({ token })}`);
      else if (d === '2') ws.send('3');
      else if (d.startsWith('40')) { clearTimeout(timer); resolve(client); }
      else if (d.startsWith('44')) { clearTimeout(timer); reject(new Error(`refused ${d}`)); }
      else if (d.startsWith('42')) client.events.push(JSON.parse(d.slice(2)));
    };
    ws.onclose = () => { client.closed = true; };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('socket error')); };
  });
}

describe('the live connection', () => {
  let server, io, port, org, other, tenantId, sales, staff, disabled;
  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    server = http.createServer(app);
    io = initSocket(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    org = await newOrg('Socket Review');
    await setOrgPlan(org, 'enterprise');
    other = await newOrg('Socket Review Other');
    tenantId = org.user.tenantId;
    sales = await addMember(org, 'sales_executive');
    staff = await addMember(org, 'staff');
    disabled = await addMember(org, 'sales_executive');
  });

  afterAll(async () => { await io?.close(); });

  it('refuses a handshake with an expired token, another secret, a login of another company and a deleted login', async () => {
    const sign = (claims, secret = env.JWT_ACCESS_SECRET, opts = {}) => jwt.sign(claims, secret, { algorithm: 'HS256', expiresIn: '10m', ...opts });
    const claims = { sub: String(sales.id), tid: String(tenantId) };
    await expect(connectRaw(port, sign(claims, env.JWT_ACCESS_SECRET, { expiresIn: -60 }))).rejects.toThrow(/refused/); // expired a minute ago
    await expect(connectRaw(port, sign(claims, 'another-secret-another-secret'))).rejects.toThrow(/refused/);
    await expect(connectRaw(port, sign({ sub: String(sales.id), tid: String(other.user.tenantId) }))).rejects.toThrow(/refused/); // this person is not in that company
    await expect(connectRaw(port, sign({ sub: String(new mongoose.Types.ObjectId()), tid: String(tenantId) }))).rejects.toThrow(/refused/);
    await expect(connectRaw(port, jwt.sign(claims, env.JWT_ACCESS_SECRET, { algorithm: 'none' }))).rejects.toThrow(/refused/);
    await expect(connectRaw(port, undefined)).rejects.toThrow(/refused/);
    await expect(connectRaw(port, '')).rejects.toThrow(/refused/);
    // A login switched off cannot connect with the token it was handed before.
    expect((await api.patch(`${V}/users/${disabled.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    await expect(connectRaw(port, disabled.token)).rejects.toThrow(/refused/);
  });

  it('a notification goes to its login alone, and not to another login of the same company or to another company', async () => {
    const mine = await connectRaw(port, sales.token);
    const theirs = await connectRaw(port, staff.token);
    const foreign = await connectRaw(port, other.token);
    try {
      const n = await notify(tenantId, sales.id, { type: 'lead.assigned', title: 'Live', link: '/leads/1' });
      await settle();
      const got = (c) => c.events.filter(([name, p]) => name === 'notification' && p?.id === String(n._id)).length;
      expect(got(mine)).toBe(1);
      expect(got(theirs)).toBe(0);
      expect(got(foreign)).toBe(0);
      // The live event carries the login's own row and nothing of any other login.
      const payload = mine.events.find(([name]) => name === 'notification')[1];
      expect(Object.keys(payload).sort()).toEqual(expect.arrayContaining(['id', 'type', 'title']));
      expect(String(payload.userId)).toBe(String(sales.id)); // the live event is the login's own row
    } finally {
      mine.close(); theirs.close(); foreign.close();
    }
  });

  it('a permission granted after the socket connected is heard without a reconnect, and one taken away stops being heard', async () => {
    const c = await connectRaw(port, staff.token);
    try {
      const { emitToTenant } = await import('../src/realtime/socket.js');
      emitToTenant(tenantId, 'changed', { entity: 'billing' });
      await settle();
      expect(c.events.filter(([name, p]) => name === 'changed' && p?.entity === 'billing')).toHaveLength(0);
      const base = (await api.get(`${V}/users/${staff.id}/features`).set(org.auth)).body.data.effective;
      expect((await api.put(`${V}/users/${staff.id}/features`).set(org.auth).send({ permissions: [...base, 'billing.view'] })).status).toBe(200);
      await settle();
      emitToTenant(tenantId, 'changed', { entity: 'billing' });
      await settle();
      expect(c.events.filter(([name, p]) => name === 'changed' && p?.entity === 'billing')).toHaveLength(1);
      expect((await api.put(`${V}/users/${staff.id}/features`).set(org.auth).send({ permissions: base })).status).toBe(200);
      await settle();
      emitToTenant(tenantId, 'changed', { entity: 'billing' });
      await settle();
      expect(c.events.filter(([name, p]) => name === 'changed' && p?.entity === 'billing')).toHaveLength(1);
    } finally {
      c.close();
    }
  });

  it('an account erased by its owner, and a company that is switched off, lose their open sockets', async () => {
    const third = await newOrg('Socket Review Third');
    const member = await addMember(third, 'sales_executive');
    const cAdmin = await connectRaw(port, third.token);
    const cMember = await connectRaw(port, member.token);
    expect(cAdmin.closed).toBe(false);
    await Tenant.updateOne({ _id: third.user.tenantId }, { $set: { status: 'suspended' } }).setOptions({ crossTenant: true });
    const { disconnectTenantSockets } = await import('../src/realtime/socket.js');
    await disconnectTenantSockets(third.user.tenantId);
    await vi.waitFor(() => { expect(cAdmin.closed).toBe(true); expect(cMember.closed).toBe(true); });
    // And a suspended company cannot reconnect.
    await expect(connectRaw(port, third.token)).rejects.toThrow(/refused/);
  });
});
