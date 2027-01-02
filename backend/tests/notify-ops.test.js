import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg } from './helpers.js';
import { Notification, User, Role, Product, Service } from '../src/models/index.js';
import { WarrantyCase, FieldCollection } from '../src/modules/serviceops/model.js';
import { CustomerNotice } from '../src/modules/mypages/model.js';
import { signAccess } from '../src/services/auth.service.js';
import { effectivePermissions } from '../src/services/access.service.js';
import { onNotify } from '../src/services/notification.service.js';
import { judge } from '../src/services/notification-guard.js';
import { staffPageNeeds } from '../src/services/notification-rules.js';
import { localDate } from '../src/services/helpers.js';
import { overdueDigest } from '../src/modules/serviceops/warranty.service.js';
import * as socket from '../src/realtime/socket.js';

/**
 * WHO GETS WHAT for the operations area (service jobs, warranty, materials, field visits, projects, stores, to-do proof), on the demo
 * company: the real action is done through the API by the real actor, and for every login of the company the test says whether a
 * notification row exists. The set is exact, so no other login of the company (about a hundred of them: the other branches, HR, Finance,
 * the partners' portal logins) received one. The live event and the delivery hooks (web push, phone push) must have gone to exactly the
 * same logins as the stored rows, nothing reached another company, and the link of every row opens a page its login may open.
 * Negative cases: a permission taken away just before the action, a switched-off account, a login of another branch, a job that moved to
 * somebody else, a role that covers only its own records.
 *
 * Who should be told is the rule of the notification guard (services/notification-guard.js): same company, active, the right kind of
 * login, the permission the subject needs right now, the branch and the records the role covers, and a link it may open.
 */
useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withDeleted: true, withPartners: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const post = (who, path, body = {}) => api.post(`${V}${path}`).set(who.auth).send(body);
const get = (who, path) => api.get(`${V}${path}`).set(who.auth);
const patch = (who, path, body = {}) => api.patch(`${V}${path}`).set(who.auth).send(body);
const put = (who, path, body = {}) => api.put(`${V}${path}`).set(who.auth).send(body);
const upload = (who, purpose, { type = 'image/png', name = 'p.png', bytes = PNG } = {}) => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', bytes, { filename: name, contentType: type });

describe('who gets what: operations notifications on the demo company', { timeout: 240_000 }, () => {
  let tenant, tid, outsideTid, cust, cbeCust, prod, live, admin;
  let roles, branch;
  const people = new Map(); // short name (the part of the demo address before @) -> { id, name, doc, auth }
  const nameOf = new Map(); // user id -> short name
  const hooked = [];
  const originals = new Map();
  const P = (n) => people.get(n);
  const nm = (id) => nameOf.get(String(id)) || `unknown:${id}`;

  /** What the login holds right now, read the way a request does (its role, its own grants and removals). */
  const held = async (name) => {
    const u = await User.findOne({ _id: P(name).id }).setOptions(X).lean();
    return effectivePermissions(roles.get(String(u.roleId)), u);
  };
  const mayOpen = async (name, link) => {
    if (!link) return true;
    const page = staffPageNeeds(link);
    const h = await held(name);
    return !page || page.some((p) => h.has(p));
  };

  /** Puts the state of a login back as the demo made it. */
  async function change(name, $set) {
    if (!originals.has(name)) {
      const u = await User.findOne({ _id: P(name).id }).setOptions(X).select('status branchId permGrants permRevokes').lean();
      originals.set(name, { status: u.status, branchId: u.branchId, permGrants: u.permGrants || [], permRevokes: u.permRevokes || [] });
    }
    await User.updateOne({ _id: P(name).id }, { $set }).setOptions(X);
  }
  const revoke = async (name, ...perms) => {
    const now = await User.findOne({ _id: P(name).id }).setOptions(X).select('permRevokes').lean();
    await change(name, { permRevokes: [...new Set([...(now.permRevokes || []), ...perms])] });
  };
  const grant = async (name, ...perms) => {
    const now = await User.findOne({ _id: P(name).id }).setOptions(X).select('permGrants').lean();
    await change(name, { permGrants: [...new Set([...(now.permGrants || []), ...perms])] });
  };
  async function restore(...names) {
    for (const n of names) {
      const o = originals.get(n);
      if (!o) continue;
      await User.updateOne({ _id: P(n).id }, { $set: o }).setOptions(X);
      originals.delete(n);
    }
  }
  /** Switching a login off or moving it to another branch is what the Super Admin does through the team screen. */
  const setStatus = async (name, status) => ok(await patch(admin, `/users/${P(name).id}`, { status }));
  const setBranch = async (name, code) => ok(await patch(admin, `/users/${P(name).id}`, { branchId: branch[code] }));

  /**
   * Runs `fn` and gathers what it sent: the stored rows of `types`, the live events and the delivery hooks (web and phone push run from
   * them). `result` is whatever `fn` returned.
   */
  async function around(types, fn) {
    const last = await Notification.findOne({}).setOptions(X).sort({ _id: -1 }).select('_id').lean();
    const e0 = live.mock.calls.length;
    const h0 = hooked.length;
    const result = await fn();
    await new Promise((r) => setTimeout(r, 40)); // the hooks run on the next ticks
    const since = last ? { _id: { $gt: last._id } } : {};
    const rows = await Notification.find({ ...since, type: { $in: types } }).setOptions(X).lean();
    const every = await Notification.find(since).setOptions(X).select('userId type').lean(); // of any type, whoever it went to
    const emitted = live.mock.calls.slice(e0).filter(([, ev]) => ev === 'notification').map(([id, , payload]) => ({ id: String(id), type: payload?.type }));
    return { result, rows, every, emitted, hooks: hooked.slice(h0).map((n) => ({ id: String(n.userId), type: n.type })) };
  }
  const told = (w, type) => [...new Set(w.rows.filter((r) => r.type === type).map((r) => nm(r.userId)))].sort();

  /** Exactly these logins were told of `type`: a row each, a live event each, a push hook each, each link openable, none of another company. */
  async function expectTold(w, type, names) {
    expect(told(w, type), `who was told: ${type}`).toEqual([...names].sort());
    const rows = w.rows.filter((r) => r.type === type);
    const ids = new Set(rows.map((r) => String(r.userId)));
    expect(rows.length, `one ${type} row per login`).toBe(ids.size);
    expect(new Set(w.emitted.filter((e) => e.type === type).map((e) => e.id)), `live event of ${type}`).toEqual(ids);
    expect(new Set(w.hooks.filter((e) => e.type === type).map((e) => e.id)), `push hook of ${type}`).toEqual(ids);
    for (const r of rows) {
      expect(String(r.tenantId)).toBe(tid);
      expect(await mayOpen(nm(r.userId), r.link), `${nm(r.userId)} opens ${r.link}`).toBe(true);
    }
    expect(await Notification.countDocuments({ tenantId: outsideTid }).setOptions(X), 'nothing reaches another company').toBe(0);
    // Whatever else the action stored, of any type: no row for a partner's portal login or for anyone outside the company.
    const staffIds = new Set([...people.values()].filter((p) => !p.doc.tradePartnerId).map((p) => p.id));
    expect(w.every.filter((r) => !staffIds.has(String(r.userId))).map((r) => `${r.type} -> ${nm(r.userId)}`), 'nothing reaches a partner login or another company').toEqual([]);
  }
  const listed = async (name) => (await get(P(name), '/notifications')).body.data;

  const ticket = async (by = P('support'), body = {}, customer = cust) => ok(await post(by, '/services', { customerId: customer.id, issueType: 'Camera offline', charges: 1000, ...body }), 201);
  const branchOfTicket = async (t) => (await Service.findOne({ _id: t.id }).setOptions(X).select('branchId').lean()).branchId;

  beforeAll(async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const seeded = await seedDemo();
    expect(seeded.failures).toEqual([]);
    const a = await User.findOne({ email: 'admin@demo.local' }).setOptions(X).lean();
    tenant = a.tenantId;
    tid = String(tenant);
    roles = new Map((await Role.find({ tenantId: tenant }).setOptions(X).lean()).map((r) => [String(r._id), r]));
    for (const u of await User.find({ tenantId: tenant }).setOptions(X).lean()) {
      const name = u.email.replace('@demo.local', '');
      people.set(name, { id: String(u._id), name, doc: u, auth: { Authorization: `Bearer ${signAccess(u)}` } });
      nameOf.set(String(u._id), name);
    }
    admin = P('admin');
    branch = Object.fromEntries((await mongoose.models.Branch.find({ tenantId: tenant }).setOptions(X).lean()).map((b) => [b.code, String(b._id)]));
    const stocked = await Product.findOne({ tenantId: tenant, trackStock: true, stock: { $gte: 100 } }).lean();
    prod = stocked ? { id: String(stocked._id) } : ok(await post(admin, '/products', { name: 'Matrix cable roll', sku: 'MX-CBL', price: 400, purchasePrice: 250, gstRate: 18, trackStock: true, openingStock: 200 }), 201);
    cust = ok(await post(admin, '/customers', { name: 'Matrix Customer', phone: '9840099001' }), 201);
    cbeCust = ok(await post(P('suresh'), '/customers', { name: 'Matrix CBE Customer', phone: '9840099002' }), 201);
    live = vi.spyOn(socket, 'emitToUser');
    onNotify((n) => { hooked.push(n); });
    // Another company: its admin must never be told anything about this one.
    const outside = await newOrg('Outside');
    outsideTid = outside.user.tenantId;
  }, 600_000);

  afterAll(() => { live?.mockRestore(); });

  // ------------------------------------------------------------------------------------------------ the roster this matrix assumes

  it('the demo roster is what the expectations below assume (so a change of roles shows up here first)', async () => {
    const has = async (n, ...perms) => { const h = await held(n); return perms.filter((p) => !h.has(p)); };
    for (const n of ['admin', 'support', 'nandhini', 'suresh', 'meenakshi']) {
      expect(await has(n, 'services.view', 'services.assign', 'materials.approve', 'warranty.edit', 'billing.create', 'payments.create', 'payments.view', 'inventory.view'), n).toEqual([]);
    }
    expect([P('support'), P('nandhini')].map((p) => [roles.get(String(p.doc.roleId)).scope, String(p.doc.branchId)])).toEqual([['branch', branch.CHN], ['branch', branch.CHN]]);
    expect([String(P('suresh').doc.branchId), String(P('meenakshi').doc.branchId)]).toEqual([branch.CBE, branch.MDU]);
    for (const n of ['tech', 'tech2', 'anand', 'vignesh', 'senthil']) {
      expect(await has(n, 'services.view', 'services.edit', 'materials.use', 'warranty.view', 'tasks.view'), n).toEqual([]);
      expect((await held(n)).has('services.assign') || (await held(n)).has('materials.approve') || (await held(n)).has('payments.create'), n).toBe(false);
    }
    // Sales admins and accountants record money but cannot open a ticket; staff and HR have no service rights at all.
    for (const n of ['manager', 'leader', 'finance', 'sales', 'sales2', 'staff', 'hr']) expect((await held(n)).has('services.view'), `${n} services.view`).toBe(false);
    for (const n of ['manager', 'leader', 'finance']) expect(await has(n, 'payments.create', 'payments.view', 'billing.create'), n).toEqual([]);
    expect((await held('hr')).has('attendance.manage')).toBe(true);
    // Stock powers: the Super Admin alone.
    for (const n of [...people.keys()]) {
      if (P(n).doc.tradePartnerId) continue;
      const h = await held(n);
      expect(h.has('inventory.adjust') || h.has('inventory.approve'), n).toBe(n === 'admin');
    }
    // The three partners are portal logins, not staff.
    for (const n of ['vendor', 'distributor', 'dealer']) expect(Boolean(P(n).doc.tradePartnerId), n).toBe(true);
  });

  // ------------------------------------------------------------------------------------------------ service.service.js: a job is created or assigned

  it('a new job, or one given to someone, is told to that technician only (the person who assigned it is not told)', async () => {
    const w1 = await around(['service.assigned'], () => post(P('support'), '/services', { customerId: cust.id, issueType: 'Camera offline', charges: 1000, technicianId: P('tech').id }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'service.assigned', ['tech']);
    const t1 = w1.result.body.data;
    // Keeping it for yourself tells nobody.
    const w2 = await around(['service.assigned'], () => post(P('support'), '/services', { customerId: cust.id, issueType: 'Camera offline', technicianId: P('support').id }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'service.assigned', []);
    // The Super Admin gives a job of Chennai to a Coimbatore technician: a supported hand-over across branches, so that technician is told.
    const w3 = await around(['service.assigned'], () => post(admin, `/services/${w2.result.body.data.id}/assign`, { technicianId: P('senthil').id }));
    ok(w3.result);
    await expectTold(w3, 'service.assigned', ['senthil']);
    // Somebody who lost the right to open tickets a minute ago is not told of one.
    await revoke('tech2', 'services.view');
    try {
      const w4 = await around(['service.assigned'], () => post(P('support'), `/services/${t1.id}/assign`, { technicianId: P('tech2').id }));
      ok(w4.result);
      await expectTold(w4, 'service.assigned', []);
      const v = await judge(tid, [P('tech2').id], { type: 'service.assigned', link: `/services/${t1.id}` });
      expect(v.get(P('tech2').id).reason).toBe('permission');
    } finally { await restore('tech2'); }
    // A switched-off account cannot even be chosen.
    await setStatus('anand', 'disabled');
    try { expect((await post(P('support'), `/services/${t1.id}/assign`, { technicianId: P('anand').id })).status).toBe(400); } finally { await setStatus('anand', 'active'); }
  });

  it('a change of status is told to the person who created the ticket (not to them when they made it), and only while they may still open it', async () => {
    const before = await CustomerNotice.countDocuments({ tenantId: tenant }).setOptions(X);
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    const w1 = await around(['service.status'], () => post(P('tech'), `/services/${t.id}/start`, {}));
    ok(w1.result);
    await expectTold(w1, 'service.status', ['support']);
    // The creator moving it themselves is told nothing.
    const w2 = await around(['service.status'], () => post(P('support'), `/services/${t.id}/status`, { status: 'Work Pending', note: 'Waiting for the part' }));
    ok(w2.result);
    await expectTold(w2, 'service.status', []);
    // A creator whose role lost the ticket pages, or whose account is off, is not told.
    const t2 = await ticket(P('nandhini'), { technicianId: P('tech').id });
    await revoke('nandhini', 'services.view');
    try {
      const w3 = await around(['service.status'], () => post(P('tech'), `/services/${t2.id}/start`, {}));
      ok(w3.result);
      await expectTold(w3, 'service.status', []);
    } finally { await restore('nandhini'); }
    const t3 = await ticket(P('nandhini'), { technicianId: P('tech').id });
    await setStatus('nandhini', 'disabled');
    try {
      const w4 = await around(['service.status'], () => post(P('tech'), `/services/${t3.id}/start`, {}));
      ok(w4.result);
      await expectTold(w4, 'service.status', []);
    } finally { await setStatus('nandhini', 'active'); }
    // The customer is not a login and a staff-made ticket is not theirs: nothing was sent to any customer.
    expect(await CustomerNotice.countDocuments({ tenantId: tenant }).setOptions(X)).toBe(before);
  });

  // ------------------------------------------------------------------------------------------------ jobs.service.js

  it('extra work is told to the crew of the job that did not add it', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    ok(await post(P('support'), `/services/${t.id}/assign`, { technicianId: P('tech').id, helperId: P('tech2').id }));
    const w1 = await around(['service.extra'], () => post(P('tech'), `/services/${t.id}/extras`, { label: 'Extra cabling', amount: 200 }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'service.extra', ['tech2']);
    const w2 = await around(['service.extra'], () => post(P('support'), `/services/${t.id}/extras`, { label: 'Extra clamp' }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'service.extra', ['tech', 'tech2']);
    await revoke('tech2', 'services.view');
    try {
      const w3 = await around(['service.extra'], () => post(P('tech'), `/services/${t.id}/extras`, { label: 'More cabling', amount: 50 }));
      expect(w3.result.status).toBe(201);
      await expectTold(w3, 'service.extra', []);
    } finally { await restore('tech2'); }
  });

  it('a discount request goes to those who decide discounts in the ticket\'s branch, and the answer to the one who asked', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    const w1 = await around(['service.discount'], () => post(P('tech'), `/services/${t.id}/discount-request`, { amount: 100, reason: 'Loyal customer' }));
    expect(w1.result.status).toBe(201);
    // The Super Admin and the Chennai branch admins only: not Coimbatore or Madurai (or any other branch), not sales admins, Finance or HR.
    await expectTold(w1, 'service.discount', ['admin', 'nandhini', 'support']);
    // The bell of each is its own: the decider sees it and counts it, a sales admin does not; reading one's own changes nobody else's.
    expect((await listed('support')).items.some((n) => n.type === 'service.discount')).toBe(true);
    for (const n of ['manager', 'leader', 'finance', 'sales', 'hr', 'staff', 'tech', 'vendor', 'distributor', 'dealer']) {
      expect((await listed(n)).items.some((x) => x.type === 'service.discount'), `${n}'s bell`).toBe(false);
    }
    const unreadAdmin = (await listed('admin')).unread;
    expect((await post(P('support'), '/notifications/read', {})).status).toBeLessThan(300);
    expect((await listed('support')).unread).toBe(0);
    expect((await listed('admin')).unread).toBe(unreadAdmin);
    // The decision goes to the person who asked, not to the one who decided.
    const w2 = await around(['service.discount_decided', 'service.discount'], () => post(P('support'), `/services/${t.id}/discount-decision`, { approve: true, amount: 50, note: 'Approved 50' }));
    ok(w2.result);
    await expectTold(w2, 'service.discount_decided', ['tech']);
    // A permission taken away a minute ago, a switched-off account and a login moved to another branch are each left out.
    const t2 = await ticket(P('support'), { technicianId: P('tech').id });
    await revoke('nandhini', 'services.assign');
    try {
      const w3 = await around(['service.discount'], () => post(P('tech'), `/services/${t2.id}/discount-request`, { amount: 100, reason: 'Loyal customer' }));
      expect(w3.result.status).toBe(201);
      await expectTold(w3, 'service.discount', ['admin', 'support']);
    } finally { await restore('nandhini'); }
    const t3 = await ticket(P('support'), { technicianId: P('tech').id });
    await setStatus('support', 'disabled');
    try {
      const w4 = await around(['service.discount'], () => post(P('tech'), `/services/${t3.id}/discount-request`, { amount: 100, reason: 'Loyal customer' }));
      expect(w4.result.status).toBe(201);
      await expectTold(w4, 'service.discount', ['admin', 'nandhini']);
    } finally { await setStatus('support', 'active'); }
    const t4 = await ticket(P('support'), { technicianId: P('tech').id });
    await setBranch('nandhini', 'CBE');
    try {
      const w5 = await around(['service.discount'], () => post(P('tech'), `/services/${t4.id}/discount-request`, { amount: 100, reason: 'Loyal customer' }));
      expect(w5.result.status).toBe(201);
      await expectTold(w5, 'service.discount', ['admin', 'support']);
    } finally { await setBranch('nandhini', 'CHN'); await restore('nandhini'); }
    // The job went to somebody else before the answer: the one who asked no longer reads its amounts, so is not told of them.
    const t5 = await ticket(P('support'), { technicianId: P('tech').id });
    expect((await post(P('tech'), `/services/${t5.id}/discount-request`, { amount: 100, reason: 'Loyal customer' })).status).toBe(201);
    ok(await post(P('support'), `/services/${t5.id}/reallocate`, { technicianId: P('anand').id, confirmBusy: true }));
    const w6 = await around(['service.discount_decided'], () => post(admin, `/services/${t5.id}/discount-decision`, { approve: false, note: 'No' }));
    ok(w6.result);
    await expectTold(w6, 'service.discount_decided', []);
    // A role that covers only its own jobs and may decide discounts is told of the jobs it is on, not of every job of the branch.
    await grant('anand', 'services.assign');
    try {
      const t7 = await ticket(P('support'), { technicianId: P('tech').id });
      const w8 = await around(['service.discount'], () => post(P('tech'), `/services/${t7.id}/discount-request`, { amount: 100, reason: 'Loyal customer' }));
      expect(w8.result.status).toBe(201);
      await expectTold(w8, 'service.discount', ['admin', 'nandhini', 'support']);
      const t8 = await ticket(P('support'), { technicianId: P('tech').id });
      ok(await post(P('support'), `/services/${t8.id}/assign`, { technicianId: P('tech').id, helperId: P('anand').id }));
      const w9 = await around(['service.discount'], () => post(P('tech'), `/services/${t8.id}/discount-request`, { amount: 100, reason: 'Loyal customer' }));
      expect(w9.result.status).toBe(201);
      await expectTold(w9, 'service.discount', ['admin', 'anand', 'nandhini', 'support']);
    } finally { await restore('anand'); }
    // Deciding your own request tells yourself nothing.
    const t6 = await ticket(P('support'), { technicianId: P('support').id });
    expect((await post(P('support'), `/services/${t6.id}/discount-request`, { amount: 100, reason: 'Own customer' })).status).toBe(201);
    const w7 = await around(['service.discount_decided'], () => post(P('support'), `/services/${t6.id}/discount-decision`, { approve: true, amount: 100 }));
    ok(w7.result);
    await expectTold(w7, 'service.discount_decided', []);
  });

  it('work sent to the office for billing is told to billers who may open the ticket; the bill is told to its crew; a collection to the accounts', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    ok(await post(P('tech'), `/services/${t.id}/start`, {}));
    const branchId = await branchOfTicket(t);
    const w1 = await around(['service.billing'], () => post(P('tech'), `/services/${t.id}/done`, { resolution: 'Replaced the camera', billing: 'office' }));
    ok(w1.result);
    // Only logins that hold billing.create AND may open the ticket page, in its branch: not the sales admins, the accountant, the salespeople.
    await expectTold(w1, 'service.billing', ['admin', 'nandhini', 'support']);
    const owners = [P('tech').id, P('support').id];
    const verdict = await judge(tid, [P('manager').id, P('finance').id, P('sales').id], { type: 'service.billing', needs: 'billing.create', link: '/services?tab=billing', branchId, ownerId: owners });
    expect(verdict.get(P('manager').id).reason).toBe('link');
    expect(verdict.get(P('finance').id).reason).toBe('link');
    expect(verdict.get(P('sales').id).reason).toBe('owner');
    // The office makes the bill: the crew who did not make it hears the amount to collect.
    const w2 = await around(['service.billed'], () => post(P('support'), `/services/${t.id}/bill`, { lines: [{ label: 'Labour and camera', qty: 1, rate: 1000 }] }));
    ok(w2.result, 201);
    await expectTold(w2, 'service.billed', ['tech']);
    // The technician collects on site: everyone who records payments in that branch, not the technician, not other branches.
    const w3 = await around(['service.collection'], () => post(P('tech'), `/services/${t.id}/settle`, { amount: 100, mode: 'Cash' }));
    expect(w3.result.status).toBe(201);
    await expectTold(w3, 'service.collection', ['admin', 'finance', 'leader', 'manager', 'nandhini', 'support']);
    // Without payments.create, with a switched-off account or without the payments page: left out, or told without the link.
    const t2 = await ticket(P('support'), { technicianId: P('tech').id });
    await revoke('nandhini', 'payments.create');
    await revoke('leader', 'payments.view');
    await setStatus('finance', 'disabled');
    try {
      const w4 = await around(['service.collection'], () => post(P('tech'), `/services/${t2.id}/settle`, { amount: 100, mode: 'UPI' }));
      expect(w4.result.status).toBe(201);
      await expectTold(w4, 'service.collection', ['admin', 'leader', 'manager', 'support']);
      expect(w4.rows.find((r) => nm(r.userId) === 'leader').link).toBeUndefined();
      expect(w4.rows.find((r) => nm(r.userId) === 'manager').link).toBe('/payments?tab=collections');
    } finally { await restore('nandhini', 'leader'); await setStatus('finance', 'active'); }
    // Accounts confirm the hand-over: the collector hears it, and never the one who confirmed.
    const mine = (await FieldCollection.find({ tenantId: tenant, serviceId: { $in: [t.id, t2.id] }, userId: P('tech').id }).setOptions(X).lean()).map((c) => String(c._id));
    expect(mine).toHaveLength(2);
    const queue = ok(await get(P('finance'), '/collections'));
    expect(queue.items.filter((i) => mine.includes(i.id)).map((i) => i.userId)).toEqual([P('tech').id, P('tech').id]);
    const w5 = await around(['service.collection'], () => post(P('finance'), '/collections/confirm', { ids: mine }));
    ok(w5.result);
    await expectTold(w5, 'service.collection', ['tech']);
    // A collector who then confirms their own hand-over (given the accounts power since) is not told.
    const t3 = await ticket(P('support'), { technicianId: P('anand').id });
    expect((await post(P('anand'), `/services/${t3.id}/settle`, { amount: 100, mode: 'Cash' })).status).toBe(201);
    const own = (await FieldCollection.find({ tenantId: tenant, serviceId: t3.id }).setOptions(X).lean()).map((c) => String(c._id));
    expect(own).toHaveLength(1);
    await grant('anand', 'payments.create', 'payments.view');
    try {
      const w6 = await around(['service.collection'], () => post(P('anand'), '/collections/confirm', { ids: own }));
      ok(w6.result);
      await expectTold(w6, 'service.collection', []);
    } finally { await restore('anand'); }
  });

  // ------------------------------------------------------------------------------------------------ materials.service.js

  it('material requests go to the keepers of the ticket\'s branch who cover it; the answers to the person who asked, unless the job moved', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    const w1 = await around(['materials.request'], () => post(P('tech'), `/services/${t.id}/materials/request`, { items: [{ productId: prod.id, qty: 2 }] }));
    ok(w1.result);
    await expectTold(w1, 'materials.request', ['admin', 'nandhini', 'support']);
    const line1 = ok(await get(P('support'), `/services/${t.id}`)).materials.at(-1).id;
    const w2 = await around(['materials.approved', 'materials.issued'], () => post(P('support'), `/services/${t.id}/materials/${line1}/approve`, {}));
    ok(w2.result);
    await expectTold(w2, 'materials.approved', ['tech']);
    await expectTold(w2, 'materials.issued', []); // approving a request is not issuing from the shelf
    // A second request is declined: the asker hears it.
    ok(await post(P('tech'), `/services/${t.id}/materials/request`, { items: [{ productId: prod.id, qty: 1 }] }));
    const line2 = ok(await get(P('support'), `/services/${t.id}`)).materials.at(-1).id;
    const w3 = await around(['materials.rejected'], () => post(P('support'), `/services/${t.id}/materials/${line2}/reject`, { note: 'Not needed' }));
    ok(w3.result);
    await expectTold(w3, 'materials.rejected', ['tech']);
    // The keeper issues stock straight to the technician: told, unless the technician issued it to themselves.
    const w4 = await around(['materials.issued'], () => post(P('support'), `/services/${t.id}/materials`, { items: [{ productId: prod.id, qty: 1 }] }));
    ok(w4.result);
    await expectTold(w4, 'materials.issued', ['tech']);
    // Done with material still with the technician: the crew is asked to return or explain it, and the keepers are told it is outstanding.
    ok(await post(P('tech'), `/services/${t.id}/start`, {}));
    const w5 = await around(['materials.issue'], () => post(P('tech'), `/services/${t.id}/done`, { resolution: 'Replaced the camera' }));
    ok(w5.result);
    await expectTold(w5, 'materials.issue', ['admin', 'nandhini', 'support', 'tech']);
    // The technician explains one: the keepers are asked to decide; the decision closes it and goes to the crew.
    const issues = ok(await get(P('tech'), '/mat-issues')).data.filter((i) => i.ticketNo === t.ticketNo);
    expect(issues.length).toBeGreaterThanOrEqual(1);
    const w6 = await around(['materials.issue'], () => post(P('tech'), `/mat-issues/${issues[0].id}/reason`, { kind: 'lost', note: 'Left at the site' }));
    ok(w6.result);
    await expectTold(w6, 'materials.issue', ['admin', 'nandhini', 'support']);
    const w7 = await around(['materials.decided'], () => post(admin, `/mat-issues/${issues[0].id}/decide`, { action: 'write_off', note: 'Approved' }));
    ok(w7.result);
    await expectTold(w7, 'materials.decided', ['tech']);
  });

  it('a keeper who is on the job is not told of what they did themselves: the stock they issued, the decision they took', async () => {
    const t = await ticket(P('support'), { technicianId: P('support').id });
    const w1 = await around(['materials.issued'], () => post(P('support'), `/services/${t.id}/materials`, { items: [{ productId: prod.id, qty: 1 }] }));
    ok(w1.result);
    await expectTold(w1, 'materials.issued', []);
    ok(await post(P('support'), `/services/${t.id}/start`, {}));
    const w2 = await around(['materials.issue'], () => post(P('support'), `/services/${t.id}/done`, { resolution: 'Fitted by the keeper' }));
    ok(w2.result);
    await expectTold(w2, 'materials.issue', ['admin', 'nandhini', 'support']); // support as the one who must return or explain it, not as a keeper
    const issue = ok(await get(P('support'), '/mat-issues')).data.find((i) => i.ticketNo === t.ticketNo);
    expect(issue, 'the open material issue of the ticket').toBeTruthy();
    const w3 = await around(['materials.decided'], () => post(P('support'), `/mat-issues/${issue.id}/decide`, { action: 'write_off', note: 'Own job' }));
    ok(w3.result);
    await expectTold(w3, 'materials.decided', []);
  });

  it('material request notices leave out a keeper who lost the right, who is switched off, who is in another branch, or who does not cover the ticket', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    await setStatus('support', 'disabled');
    await revoke('admin', 'materials.approve'); // the Super Admin's own role keeps it: removals never narrow a Super Admin
    try {
      const w1 = await around(['materials.request'], () => post(P('tech'), `/services/${t.id}/materials/request`, { items: [{ productId: prod.id, qty: 1 }] }));
      ok(w1.result);
      await expectTold(w1, 'materials.request', ['admin', 'nandhini']);
      await setBranch('nandhini', 'CBE');
      const w2 = await around(['materials.request'], () => post(P('tech'), `/services/${t.id}/materials/request`, { items: [{ productId: prod.id, qty: 1 }] }));
      ok(w2.result);
      await expectTold(w2, 'materials.request', ['admin']);
    } finally { await setStatus('support', 'active'); await setBranch('nandhini', 'CHN'); await restore('admin', 'nandhini'); }
    // A keeper whose role covers only its own records is told only of tickets it is on: as the helper, yes; not on somebody else's job.
    await grant('anand', 'materials.approve');
    try {
      const t2 = await ticket(P('support'), { technicianId: P('tech').id });
      const w3 = await around(['materials.request'], () => post(P('tech'), `/services/${t2.id}/materials/request`, { items: [{ productId: prod.id, qty: 1 }] }));
      ok(w3.result);
      await expectTold(w3, 'materials.request', ['admin', 'nandhini', 'support']);
      ok(await post(P('support'), `/services/${t2.id}/assign`, { technicianId: P('tech').id, helperId: P('anand').id }));
      const w4 = await around(['materials.request'], () => post(P('tech'), `/services/${t2.id}/materials/request`, { items: [{ productId: prod.id, qty: 1 }] }));
      ok(w4.result);
      await expectTold(w4, 'materials.request', ['admin', 'anand', 'nandhini', 'support']);
    } finally { await restore('anand'); }
    // The job moved before the answer: the technician who asked no longer reads it.
    const t3 = await ticket(P('support'), { technicianId: P('tech').id });
    ok(await post(P('tech'), `/services/${t3.id}/materials/request`, { items: [{ productId: prod.id, qty: 1 }] }));
    const line = ok(await get(P('support'), `/services/${t3.id}`)).materials.at(-1).id;
    ok(await post(P('support'), `/services/${t3.id}/reallocate`, { technicianId: P('vignesh').id, confirmBusy: true }));
    const w5 = await around(['materials.approved'], () => post(admin, `/services/${t3.id}/materials/${line}/approve`, {}));
    ok(w5.result);
    await expectTold(w5, 'materials.approved', []);
  });

  // ------------------------------------------------------------------------------------------------ visits.service.js

  it('a re-allocation tells the new crew of the job and the old crew that it moved (to a page they can open)', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    const w1 = await around(['service.assigned', 'service.status'], () => post(P('support'), `/services/${t.id}/reallocate`, { technicianId: P('anand').id, helperId: P('vignesh').id, confirmBusy: true, note: 'Tech is on leave' }));
    ok(w1.result);
    await expectTold(w1, 'service.assigned', ['anand', 'vignesh']);
    await expectTold(w1, 'service.status', ['tech']);
    expect(w1.rows.find((r) => r.type === 'service.status').link).toBe('/jobs'); // the ticket itself is no longer theirs to open
    // A work form for the new engineer waits for a keeper when the one who allocates is no keeper.
    await revoke('nandhini', 'materials.approve');
    try {
      const w2 = await around(['materials.request', 'service.assigned'], () => post(P('nandhini'), `/services/${t.id}/reallocate`, { technicianId: P('tech').id, confirmBusy: true, items: [{ productId: prod.id, qty: 1 }] }));
      ok(w2.result);
      await expectTold(w2, 'materials.request', ['admin', 'support']);
      await expectTold(w2, 'service.assigned', ['tech']);
    } finally { await restore('nandhini'); }
  });

  it('a voice message on a ticket goes to its crew and its creator, not to the one who recorded it', async () => {
    const t = await ticket(P('support'), { technicianId: P('tech').id });
    ok(await post(P('support'), `/services/${t.id}/assign`, { technicianId: P('tech').id, helperId: P('tech2').id }));
    const f = ok(await upload(P('tech'), 'service.voice', { type: 'audio/ogg', name: 'v.ogg', bytes: Buffer.from('OggS fake voice bytes') }), 201);
    const w1 = await around(['service.voice'], () => post(P('tech'), `/services/${t.id}/voice`, { fileId: f.id, seconds: 20 }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'service.voice', ['support', 'tech2']);
    const f2 = ok(await upload(P('support'), 'service.voice', { type: 'audio/ogg', name: 'v2.ogg', bytes: Buffer.from('OggS other voice bytes') }), 201);
    const w2 = await around(['service.voice'], () => post(P('support'), `/services/${t.id}/voice`, { fileId: f2.id, seconds: 5 }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'service.voice', ['tech', 'tech2']);
  });

  // ------------------------------------------------------------------------------------------------ warranty.service.js

  it('a warranty case is told to its engineer and, when its status changes, to who opened it (never to the one who did it)', async () => {
    const w1 = await around(['warranty.assigned'], () => post(P('tech'), '/warranty/cases', { customerId: cust.id, item: 'Dome camera', engineerId: P('tech2').id }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'warranty.assigned', ['tech2']);
    const c = w1.result.body.data;
    const w2 = await around(['warranty.assigned'], () => patch(P('support'), `/warranty/cases/${c.id}`, { engineerId: P('anand').id }));
    ok(w2.result);
    await expectTold(w2, 'warranty.assigned', ['anand']);
    const w3 = await around(['warranty.assigned'], () => patch(P('support'), `/warranty/cases/${c.id}`, { engineerId: P('anand').id, problem: 'No picture' }));
    ok(w3.result);
    await expectTold(w3, 'warranty.assigned', []); // the same engineer is not told again
    const w4 = await around(['warranty.status'], () => post(P('support'), `/warranty/cases/${c.id}/status`, { status: 'In repair' }));
    ok(w4.result);
    await expectTold(w4, 'warranty.status', ['tech']);
    // Converting the case to a visit: the one who opened it hears, and the engineer is given the new ticket.
    const w6 = await around(['warranty.status', 'service.assigned'], () => post(P('support'), `/warranty/cases/${c.id}/convert`, {}));
    ok(w6.result, 201);
    await expectTold(w6, 'warranty.status', ['tech']);
    await expectTold(w6, 'service.assigned', ['anand']);
    // An engineer whose account is off, or who lost the warranty pages, is not told.
    await revoke('tech2', 'warranty.view');
    try {
      const w7 = await around(['warranty.assigned'], () => post(P('support'), '/warranty/cases', { customerId: cust.id, item: 'NVR', engineerId: P('tech2').id }));
      expect(w7.result.status).toBe(201);
      await expectTold(w7, 'warranty.assigned', []);
    } finally { await restore('tech2'); }
  });

  it('the overdue digest tells each warranty desk login only the cases of its own branch, and only those it covers', async () => {
    const partnerCHN = ok(await post(P('support'), '/warranty/partners', { name: 'Matrix W&S Chennai' }), 201);
    const partnerCBE = ok(await post(P('suresh'), '/warranty/partners', { name: 'Matrix W&S Coimbatore' }), 201);
    const late = { giveNow: true, sentOn: '2020-01-01', expectedBackOn: '2020-02-01' };
    ok(await post(P('support'), '/warranty/cases', { customerId: cust.id, item: 'Matrix CHN late camera', engineerId: P('tech').id, partnerId: partnerCHN.id, ...late }), 201);
    ok(await post(P('suresh'), '/warranty/cases', { customerId: cbeCust.id, item: 'Matrix CBE late camera', engineerId: P('senthil').id, partnerId: partnerCBE.id, ...late }), 201);
    // A Chennai case whose engineer, who also opened it, has since moved to Madurai: no Chennai branch admin covers it any more (nobody of
    // Chennai is on it) and the Madurai one is not told of a Chennai case; only the Super Admin is.
    ok(await post(P('dinesh'), '/warranty/cases', { customerId: cust.id, item: 'Matrix moved late camera', engineerId: P('dinesh').id, partnerId: partnerCHN.id, ...late }), 201);
    await setBranch('dinesh', 'MDU');
    try {
      await digestCheck();
    } finally { await setBranch('dinesh', 'CHN'); }
  });

  async function digestCheck() {
    const day = localDate();
    const lateCases = await WarrantyCase.find({ tenantId: tenant, status: 'With partner', expectedBackOn: { $lt: day } }).setOptions(X).lean();
    const homeOf = new Map((await User.find({ tenantId: tenant }).setOptions(X).select('branchId').lean()).map((u) => [String(u._id), String(u.branchId || '')]));
    expect(new Set(lateCases.map((x) => String(x.branchId))).has(branch.CHN) && new Set(lateCases.map((x) => String(x.branchId))).has(branch.CBE)).toBe(true);
    // The warranty desk is whoever holds warranty.edit right now. The Super Admin covers every branch; a branch admin covers the cases of
    // its own branch whose engineer or whoever opened it works in that branch too.
    const desk = [];
    for (const n of people.keys()) {
      const u = P(n).doc;
      if (u.tradePartnerId || u.status !== 'active') continue;
      if ((await held(n)).has('warranty.edit')) desk.push(n);
    }
    expect(desk.sort()).toEqual(['admin', 'admin.avadi', 'admin.bhubaneswar', 'admin.guindy', 'admin.kolkata', 'admin.saidapet', 'meenakshi', 'nandhini', 'suresh', 'support'].sort());
    const covers = (n, c) => n === 'admin' || (String(c.branchId) === String(P(n).doc.branchId) && [c.engineerId, c.createdBy].filter(Boolean).some((o) => homeOf.get(String(o)) === String(P(n).doc.branchId)));
    const cases = (n) => lateCases.filter((c) => covers(n, c));
    const expected = desk.filter((n) => cases(n).length);
    expect(expected).toEqual(expect.arrayContaining(['admin', 'support', 'nandhini', 'suresh']));
    const w = await around(['warranty.overdue'], () => overdueDigest({ tenantId: tenant }));
    expect(w.result).toBe(expected.length);
    await expectTold(w, 'warranty.overdue', expected);
    const row = (n) => w.rows.find((r) => nm(r.userId) === n);
    for (const n of expected) {
      expect(row(n).title, `${n}: the count is of the cases it covers`).toBe(`${cases(n).length} warranty case(s) overdue with W&S vendors`);
      // The text carries the first five cases only, and only ones the login covers.
      for (const c of lateCases) if (!covers(n, c)) expect(row(n).body, `${n} is not told of case #${c.caseNo}`).not.toContain(`#${c.caseNo} `);
    }
    expect(row('support').body).toContain('Matrix CHN late camera');
    expect(row('support').body).not.toContain('Matrix CBE late camera');
    expect(row('suresh').body).toContain('Matrix CBE late camera');
    expect(row('suresh').body).not.toContain('Matrix CHN late camera');
    if (cases('admin').length <= 5) {
      expect(row('admin').body).toContain('Matrix CHN late camera');
      expect(row('admin').body).toContain('Matrix CBE late camera');
    }
    // Nobody else: not the engineers, sales, Finance, HR, staff or the partner logins; not a branch without a late case of its own.
    for (const n of [...people.keys()]) if (!expected.includes(n)) expect(told(w, 'warranty.overdue'), n).not.toContain(n);
    // Told once a day: a second run the same day sends nothing.
    const again = await around(['warranty.overdue'], () => overdueDigest({ tenantId: tenant }));
    expect(again.result).toBe(0);
    expect(again.rows).toEqual([]);
  }

  // ------------------------------------------------------------------------------------------------ field, projects, stores, work

  it('a planned field visit, and its cancelling, is told to the planned person only if they use field visits and are active', async () => {
    const today = localDate();
    const plan = (who, userId) => post(who, '/field/plans', { userId, date: today, target: { kind: 'customer', id: cust.id }, note: 'Site visit' });
    const w1 = await around(['field.plan'], () => plan(P('manager'), P('sales').id));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'field.plan', ['sales']);
    const p1 = w1.result.body.data;
    const w2 = await around(['field.plan'], () => plan(P('manager'), P('manager').id));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'field.plan', []); // planned for yourself
    // Somebody who does not use field visits cannot be given one.
    expect([400, 403]).toContain((await plan(P('manager'), P('tech2').id)).status);
    // Cancelling: told to the person; not once they lost the field pages or were switched off.
    const w3 = await around(['field.plan'], () => patch(P('manager'), `/field/plans/${p1.id}`, { status: 'cancelled', cancelReason: 'Customer away' }));
    ok(w3.result);
    await expectTold(w3, 'field.plan', ['sales']);
    const p2 = ok(await plan(P('manager'), P('sales2').id), 201);
    await revoke('sales2', 'field.use');
    try {
      const w4 = await around(['field.plan'], () => patch(P('manager'), `/field/plans/${p2.id}`, { status: 'cancelled', cancelReason: 'Customer away' }));
      ok(w4.result);
      await expectTold(w4, 'field.plan', []);
    } finally { await restore('sales2'); }
    const p3 = ok(await plan(P('manager'), P('karthik').id), 201);
    await setStatus('karthik', 'disabled');
    try {
      const w5 = await around(['field.plan'], () => patch(P('manager'), `/field/plans/${p3.id}`, { status: 'cancelled', cancelReason: 'Customer away' }));
      ok(w5.result);
      await expectTold(w5, 'field.plan', []);
    } finally { await setStatus('karthik', 'active'); }
  });

  it('project notices go to the members who may still open projects, not to the one who did it', async () => {
    const w1 = await around(['project.member'], () => post(P('manager'), '/projects', { name: 'Matrix rollout', memberIds: [P('sales').id, P('karthik').id, P('tech').id] }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'project.member', ['karthik', 'sales', 'tech']);
    const p = w1.result.body.data;
    const w2 = await around(['project.task'], () => post(P('manager'), `/projects/${p.id}/tasks`, { title: 'Survey the site', assigneeId: P('sales').id }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'project.task', ['sales']);
    const w3 = await around(['project.task'], () => post(P('manager'), `/projects/${p.id}/tasks`, { title: 'Own task', assigneeId: P('manager').id }));
    expect(w3.result.status).toBe(201);
    await expectTold(w3, 'project.task', []);
    const w4 = await around(['project.member'], () => post(P('manager'), `/projects/${p.id}/members`, { add: [P('anand').id] }));
    ok(w4.result);
    await expectTold(w4, 'project.member', ['anand']);
    // Completing it: the members but the one who completed it; not one who lost the project pages, not a switched-off account.
    await revoke('karthik', 'projects.view');
    await setStatus('tech', 'disabled');
    try {
      const w5 = await around(['project.completed'], () => patch(P('manager'), `/projects/${p.id}`, { status: 'Completed' }));
      ok(w5.result);
      await expectTold(w5, 'project.completed', ['anand', 'sales']);
    } finally { await restore('karthik'); await setStatus('tech', 'active'); }
  });

  it('a transfer on its way is told to the destination manager if they may open it; a short receipt to who asked for it', async () => {
    const list = ok(await get(admin, '/warehouses')).items;
    const main = list.find((x) => x.main);
    const make = async (code, br, manager) => ok(await post(admin, '/warehouses', { name: `Matrix ${code}`, code, ...(br ? { branchId: branch[br] } : {}), ...(manager ? { managerId: P(manager).id } : {}) }), 201);
    const w1s = await make('MXCHNA', 'CHN', 'support');
    const w2s = await make('MXCBEA', 'CBE', 'nandhini'); // a Chennai branch admin named for a Coimbatore warehouse
    const w3s = await make('MXCBEB', 'CBE', 'tech'); // someone with no stock pages
    const w4s = await make('MXCBEC', 'CBE', 'suresh');
    const w5s = await make('MXCHNB', 'CHN', 'admin');
    const move = async (from, to, qty = 2) => ok(await post(admin, '/warehouses/transfers', { fromId: from.id, toId: to.id, lines: [{ productId: prod.id, qty }] }), 201);
    const dispatch = (t) => around(['stores.transfer'], () => post(admin, `/warehouses/transfers/${t.id}/dispatch`, {}));
    const w1 = await dispatch(await move(main, w1s));
    ok(w1.result);
    await expectTold(w1, 'stores.transfer', ['support']);
    const w2 = await dispatch(await move(main, w2s));
    ok(w2.result);
    await expectTold(w2, 'stores.transfer', []); // the manager is held to Chennai; the warehouse and the source are not
    const w3 = await dispatch(await move(main, w3s));
    ok(w3.result);
    await expectTold(w3, 'stores.transfer', []); // no inventory.view
    const w4 = await dispatch(await move(main, w4s));
    ok(w4.result);
    await expectTold(w4, 'stores.transfer', ['suresh']);
    const w5 = await dispatch(await move(main, w5s));
    ok(w5.result);
    await expectTold(w5, 'stores.transfer', []); // the manager dispatched it
    // A short receipt goes to who asked for it (and who dispatched it), not to the one who received it.
    const first = await move(main, w1s, 6);
    ok(await post(admin, `/warehouses/transfers/${first.id}/dispatch`, {}));
    ok(await post(admin, `/warehouses/transfers/${first.id}/receive`, {}));
    await grant('support', 'inventory.adjust');
    try {
      const ask = async () => ok(await post(P('support'), '/warehouses/transfers', { fromId: w1s.id, toId: w5s.id, lines: [{ productId: prod.id, qty: 2 }] }), 201);
      const t1 = await ask();
      ok(await post(admin, `/warehouses/transfers/${t1.id}/dispatch`, {}));
      const w6 = await around(['stores.transfer'], () => post(admin, `/warehouses/transfers/${t1.id}/receive`, { lines: [{ productId: prod.id, received: 0 }] }));
      ok(w6.result);
      await expectTold(w6, 'stores.transfer', ['support']);
      const t2 = await ask();
      ok(await post(admin, `/warehouses/transfers/${t2.id}/dispatch`, {}));
      await setStatus('support', 'disabled');
      try {
        const w7 = await around(['stores.transfer'], () => post(admin, `/warehouses/transfers/${t2.id}/receive`, { lines: [{ productId: prod.id, received: 0 }] }));
        ok(w7.result);
        await expectTold(w7, 'stores.transfer', []);
      } finally { await setStatus('support', 'active'); }
    } finally { await restore('support'); }
  });

  it('to-do notices: blocked work goes to the other side, proof sent back to the doer, a profile correction to HR', async () => {
    const today = localDate();
    const todo = (who, body) => post(who, '/tasks', { date: today, ...body });
    const t = ok(await todo(P('support'), { title: 'Fit the camera at the gate', assigneeId: P('tech').id }), 201);
    const w1 = await around(['task.blocked'], () => put(P('tech'), `/tasks/${t.id}/blocker`, { reason: 'Gate is locked' }));
    ok(w1.result);
    await expectTold(w1, 'task.blocked', ['support']);
    const w2 = await around(['task.blocked'], () => put(P('support'), `/tasks/${t.id}/blocker`, { reason: 'Key is with the guard' }));
    ok(w2.result);
    await expectTold(w2, 'task.blocked', ['tech']);
    await revoke('tech', 'tasks.view');
    try {
      const w3 = await around(['task.blocked'], () => put(P('support'), `/tasks/${t.id}/blocker`, { reason: 'Still locked' }));
      ok(w3.result);
      await expectTold(w3, 'task.blocked', []);
    } finally { await restore('tech'); }
    // Proof: the giver is asked to check it; sending it back tells the doer; the doer who lost the to-do pages is not told.
    const p = ok(await todo(P('support'), { title: 'Photo of the fitted camera', assigneeId: P('tech').id, proofNeed: 'photo' }), 201);
    const photo = ok(await upload(P('tech'), 'task.proof'), 201);
    const w4 = await around(['task.proof'], () => patch(P('tech'), `/tasks/${p.id}`, { done: true, proof: { fileIds: [photo.id] } }));
    ok(w4.result);
    await expectTold(w4, 'task.proof', ['support']);
    const w5 = await around(['task.proof'], () => post(P('support'), `/tasks/${p.id}/verify`, { ok: false, note: 'The photo is blurred' }));
    ok(w5.result);
    await expectTold(w5, 'task.proof', ['tech']);
    // A correction of the asker's own profile: whoever manages attendance now (HR and the Super Admin), never the asker; the answer to the asker only.
    const w6 = await around(['work.correction'], () => post(P('sales'), '/work/me/corrections', { note: 'My department is Sales' }));
    expect(w6.result.status).toBe(201);
    await expectTold(w6, 'work.correction', ['admin', 'hr']);
    const w7 = await around(['work.correction'], () => post(P('hr'), `/work/corrections/${w6.result.body.data.id}/decide`, { apply: true, note: 'Done' }));
    ok(w7.result);
    await expectTold(w7, 'work.correction', ['sales']);
    await setStatus('hr', 'disabled');
    try {
      const w8 = await around(['work.correction'], () => post(P('sales2'), '/work/me/corrections', { note: 'My skills changed' }));
      expect(w8.result.status).toBe(201);
      await expectTold(w8, 'work.correction', ['admin']);
    } finally { await setStatus('hr', 'active'); }
  });

  // ------------------------------------------------------------------------------------------------ the rule itself: lists of owners and of branches

  it('the guard accepts a list of owners (a ticket\'s crew and creator) and a list of branches (both ends of a transfer)', async () => {
    const ids = (...n) => n.map((x) => P(x).id);
    const ticketNotice = { type: 'materials.request', needs: 'materials.approve', branchId: branch.CHN };
    await grant('anand', 'materials.approve');
    try {
      // A branch admin covers the ticket when its technician, helper or creator works in its branch; a role for its own records only, when it is one of them.
      const v1 = await judge(tid, ids('support', 'anand', 'suresh'), { ...ticketNotice, ownerId: ids('tech', 'support') });
      expect(v1.get(P('support').id).ok).toBe(true);
      expect(v1.get(P('anand').id).reason).toBe('owner');
      expect(v1.get(P('suresh').id).reason).toBe('branch');
      const v2 = await judge(tid, ids('anand'), { ...ticketNotice, ownerId: ids('tech', 'support', 'anand') });
      expect(v2.get(P('anand').id).ok).toBe(true);
      // Somebody else's ticket from another branch: the branch admin of Chennai covers it only when one of its people is on it.
      const v3 = await judge(tid, ids('nandhini'), { type: 'materials.request', needs: 'materials.approve', ownerId: ids('senthil', 'bala') });
      expect(v3.get(P('nandhini').id).reason).toBe('owner');
      const v4 = await judge(tid, ids('nandhini'), { type: 'materials.request', needs: 'materials.approve', ownerId: ids('senthil', 'tech') });
      expect(v4.get(P('nandhini').id).ok).toBe(true);
    } finally { await restore('anand'); }
    const transfer = { type: 'stores.transfer' };
    const both = await judge(tid, ids('suresh', 'nandhini', 'meenakshi', 'admin'), { ...transfer, branchId: [branch.CBE, branch.CHN] });
    expect([...both].map(([id, d]) => [nm(id), d.ok ? 'ok' : d.reason]).sort()).toEqual([['admin', 'ok'], ['meenakshi', 'branch'], ['nandhini', 'ok'], ['suresh', 'ok']]);
    const one = await judge(tid, ids('suresh', 'nandhini'), { ...transfer, branchId: [branch.CBE] });
    expect(one.get(P('suresh').id).ok).toBe(true);
    expect(one.get(P('nandhini').id).reason).toBe('branch');
    // An end customer and a partner's portal login are never the staff of a service notice.
    const kinds = await judge(tid, ids('vendor', 'distributor', 'dealer'), { type: 'service.assigned', link: '/services/1' });
    for (const n of ['vendor', 'distributor', 'dealer']) expect(kinds.get(P(n).id).reason, n).toBe('wrong_kind');
    expect((await judge(tid, [new mongoose.Types.ObjectId()], { type: 'service.assigned' })).size).toBe(1);
  });
});
