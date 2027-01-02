import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, Tenant, User } from '../src/models/index.js';
import { TradePartner } from '../src/modules/partners/model.js';
import { onNotify } from '../src/services/notification.service.js';
import * as socket from '../src/realtime/socket.js';
import * as mailer from '../src/utils/mailer.js';
import { remindExpiring } from '../src/modules/billing-plus/vendor-docs.js';
import { remindExpiry } from '../src/modules/subscription/service.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

/**
 * Notifications of the money area (billing, credit, finance actions, purchasing, payment proof, plan): WHO GETS WHAT, on the demo company.
 *
 * Each action is done through the API by the login that would really do it, and for every notice type it sends the test reads which logins
 * of the whole company hold a row afterwards (about a hundred staff, the three portal logins, and the logins this file adds), which got the
 * live event and which got the push (the same stored row feeds all three), and that nobody of another company was told. The rule: amounts,
 * invoices, payments, credit, purchases, claims and quotes reach only a login that holds the permission now, inside the branch the record
 * belongs to; the partner on the other side gets only the notice the feature sends to its own portal; plan notices and the invoice mail go to
 * those who manage the company's settings, and only while their account is live.
 * End customers are not logins (their notices are CustomerNotice rows): nothing here writes one, which the last test checks.
 */
useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withPartners: true, withDeleted: true };
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const day = (n) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let seq = 0;
const uniq = () => `${Date.now()}${(seq += 1)}`;
/** A twelve-digit bank reference, new each time (a reference is used once in a company). */
const utr = () => `${4 + Math.floor(Math.random() * 5)}${String(Date.now() + (seq += 1)).slice(-11)}`;

describe('notify-money: who gets what on the demo company', () => {
  let tenantId, password, other, otherTenant, otherFinance, strays0, notices0;
  const names = new Map(); // login id -> short name
  const who = {}; // short name -> { id, auth }
  const branch = {};
  let live;
  const pushed = [];

  const short = (email) => email.replace(/@demo\.local$/, '');
  const remember = (id, name) => names.set(String(id), name);
  const nameOf = (id) => names.get(String(id)) || `?${id}`;

  /** A demo login signed in with the demo password (partner logins included). */
  async function as(name) {
    if (!who[name]) {
      const r = await api.post(`${V}/auth/login`).send({ email: `${name}@demo.local`, password });
      const d = ok(r);
      who[name] = { id: String(d.user.id), auth: bearer(d.accessToken), email: `${name}@demo.local` };
      remember(who[name].id, name);
    }
    return who[name];
  }

  /** A role of exactly these permissions and a login holding it (in a branch when `branchId` is given: held to it). Logged in with its own password. */
  async function member(name, permissions, { branchId, roleId } = {}) {
    const admin = await as('admin');
    const rid = roleId || ok(await api.post(`${V}/roles`).set(admin.auth).send({ name: `${name} ${uniq()}`, scope: branchId ? 'branch' : 'all', permissions }), 201).id;
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@money.test`;
    const made = ok(await api.post(`${V}/users`).set(admin.auth).send({ name, email, roleId: rid, password: 'Passw0rd!', ...(branchId ? { branchId } : {}) }), 201);
    const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
    const m = { id: String(made.user.id), auth: bearer(login.accessToken), email, roleId: rid };
    remember(m.id, name);
    return m;
  }
  /** A login of a built-in role (Finance, Admin staff ...) added to the demo company. */
  async function builtIn(name, roleKey, extra = {}) {
    const admin = await as('admin');
    const roles = ok(await api.get(`${V}/roles`).set(admin.auth)).roles;
    return member(name, null, { roleId: roles.find((r) => r.key === roleKey).id, ...extra });
  }
  const switchOff = async (m) => ok(await api.patch(`${V}/users/${m.id}`).set((await as('admin')).auth).send({ status: 'disabled' }));
  const features = async (m, permissions) => api.put(`${V}/users/${m.id}/features`).set((await as('admin')).auth).send({ permissions });
  const effective = async (m) => ok(await api.get(`${V}/users/${m.id}/features`).set((await as('admin')).auth)).effective;

  /**
   * Runs `action`, then reads who of the company was told `types` meanwhile: the stored rows, the live events and the pushes, each as a sorted list
   * of short names. Also checks that one login got each notice once, and that nothing was stored for the other company.
   */
  async function watch(types, action) {
    const list = [].concat(types);
    const since = new mongoose.Types.ObjectId();
    live.mockClear();
    pushed.length = 0;
    const result = await action();
    await new Promise((r) => setTimeout(r, 60)); // hooks run a tick after the row is stored
    const rows = await Notification.find({ tenantId, type: { $in: list }, _id: { $gt: since } }).setOptions(X).lean();
    const toNames = (ids) => [...new Set(ids.map(nameOf))].sort();
    const w = {
      result, rows,
      stored: toNames(rows.map((r) => r.userId)),
      liveTo: toNames(live.mock.calls.filter(([, ev, p]) => ev === 'notification' && list.includes(p?.type)).map(([id]) => id)),
      pushTo: toNames(pushed.filter((n) => list.includes(n.type) && String(n.tenantId) === String(tenantId)).map((n) => n.userId)),
      rowOf: (name) => rows.find((r) => nameOf(r.userId) === name),
    };
    expect(await Notification.countDocuments({ tenantId: otherTenant }).setOptions(X), 'nothing was stored for another company').toBe(strays0);
    expect(rows.length, 'one notice per login').toBe(w.stored.length);
    return w;
  }
  /** The exact set: stored, shown live and pushed all reach the same logins. */
  const told = (w, expected) => {
    expect(w.stored).toEqual([...expected].sort());
    expect(w.liveTo, 'the live event went to the same logins').toEqual(w.stored);
    expect(w.pushTo, 'the push went to the same logins').toEqual(w.stored);
  };

  const vendorId = async () => String((await TradePartner.findOne({ tenantId, kind: 'vendor' }).setOptions(X).lean()).vendorId);
  const partnerId = async (kind) => String((await TradePartner.findOne({ tenantId, kind }).setOptions(X).lean())._id);
  const newCustomer = async (name, by) => ok(await api.post(`${V}/customers`).set((await as(by)).auth).send({ name: `${name} ${uniq()}`, phone: `98${String(Date.now() + (seq += 1)).slice(-8)}`, company: `${name} Traders` }), 201);

  beforeAll(async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const r = await seedDemo();
    expect(r.failures, 'the demo company seeds cleanly').toEqual([]);
    password = r.password;
    const admin = await User.findOne({ email: 'admin@demo.local' }).setOptions(X).lean();
    tenantId = admin.tenantId;
    for (const u of await User.find({ tenantId }).setOptions(X).select('_id email').lean()) remember(u._id, short(u.email));
    for (const b of await mongoose.models.Branch.find({ tenantId }).setOptions(X).lean()) branch[b.code] = String(b._id);

    // Another company with its own Finance: a login that holds every permission here must still hear nothing.
    other = await newOrg('Bystander');
    await setOrgPlan(other, 'enterprise');
    otherTenant = other.user.tenantId;
    otherFinance = await addMember(other, 'finance');
    remember(otherFinance.id, 'other-finance');
    remember(other.user.id, 'other-admin');
    strays0 = await Notification.countDocuments({ tenantId: otherTenant }).setOptions(X);
    notices0 = (await mongoose.models.CustomerNotice?.countDocuments({ tenantId }).setOptions(X)) ?? 0;

    live = vi.spyOn(socket, 'emitToUser');
    onNotify((n) => { pushed.push(n); });
  }, 400_000);

  afterAll(() => vi.restoreAllMocks());

  // ------------------------------------------------------------------------------------------------
  describe('branch buyers and the logins this file adds', () => {
    it('adds a custom branch role for buying, one login in Chennai and one in Kolkata, and a login that is switched off', async () => {
      const perms = ['purchases.view', 'purchases.edit', 'vendors.view', 'billing.view'];
      who['buyer.chn'] = await member('buyer.chn', perms, { branchId: branch.CHN });
      who['buyer.kol'] = await member('buyer.kol', perms, { branchId: branch.KOL });
      // A Finance login switched off before any of the notices below: it must never be told anything.
      who['fin.off'] = await builtIn('fin.off', 'finance');
      await switchOff(who['fin.off']);
      expect((await api.get(`${V}/notifications`).set(who['buyer.kol'].auth)).status).toBe(200);
    }, 180_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('credit approval (an invoice beyond a customer\'s credit limit)', () => {
    let chn, kol, fin;
    it('is asked of the approvers of the customer\'s branch and the company-wide roles, never the person asking, another branch, nor a login without the permission', async () => {
      const admin = await as('admin');
      chn = await newCustomer('Chennai credit', 'sales');
      kol = await newCustomer('Kolkata credit', 'kolkata.sales1');
      for (const c of [chn, kol]) ok(await api.put(`${V}/billing/customers/${c.id}/profile`).set(admin.auth).send({ creditLimit: 1 }));
      fin = await builtIn('fin.nocredit', 'finance'); // Finance with billing.approve taken away just before
      try {
        const cur = await effective(fin);
        expect((await features(fin, cur.filter((p) => p !== 'billing.approve'))).status).toBe(200);

        const sales = await as('sales');
        const a = await watch('billing.credit_request', async () => ok(await api.post(`${V}/billing/credit-approvals`).set(sales.auth).send({ customerId: chn.id, amount: 1000, note: 'Urgent site order' }), 201));
        told(a, ['admin', 'finance', 'nandhini', 'support']);
        expect(a.rowOf('support')).toMatchObject({ title: expect.stringContaining('Credit approval needed'), link: '/billing?tab=invoice&approvals=1' });
        expect(a.rowOf('support').body).toContain('Rahul Verma');
        chn.approval = a.result.approval.id;

        // A customer of Kolkata: its branch head, not Chennai's; the asker in Kolkata is not told either.
        const kolSales = await as('kolkata.sales1');
        const b = await watch('billing.credit_request', async () => ok(await api.post(`${V}/billing/credit-approvals`).set(kolSales.auth).send({ customerId: kol.id, amount: 1000 }), 201));
        told(b, ['admin', 'admin.kolkata', 'finance']);
        kol.approval = b.result.approval.id;
      } finally {
        await switchOff(fin); // this login only proved the permission check: the later notices are counted without it
      }
    }, 120_000);

    it('tells the decision to the person who asked, and to nobody else', async () => {
      const w = await watch('billing.credit_decision', async () => ok(await api.post(`${V}/billing/credit-approvals/${chn.approval}/decide`).set((await as('finance')).auth).send({ approve: true })));
      told(w, ['sales']);
      expect(w.rowOf('sales').title).toContain('approved');
      const r = await watch('billing.credit_decision', async () => ok(await api.post(`${V}/billing/credit-approvals/${kol.approval}/decide`).set((await as('admin.kolkata')).auth).send({ approve: false, note: 'Clear the old bill first' })));
      told(r, ['kolkata.sales1']);
      expect(r.rowOf('kolkata.sales1').body).toBe('Clear the old bill first');
      // Chennai's head cannot decide Kolkata's request, so nobody outside it was told either.
      expect((await api.post(`${V}/billing/credit-approvals/${kol.approval}/decide`).set((await as('support')).auth).send({ approve: true })).status).toBeGreaterThanOrEqual(400);
    }, 60_000);

    it('an approver who asks and then decides their own request is not told of their own decision', async () => {
      const admin = await as('admin');
      const finance = await as('finance');
      const own = await newCustomer('Own decision', 'admin');
      ok(await api.put(`${V}/billing/customers/${own.id}/profile`).set(admin.auth).send({ creditLimit: 1 }));
      const q = await watch('billing.credit_request', async () => ok(await api.post(`${V}/billing/credit-approvals`).set(finance.auth).send({ customerId: own.id, amount: 1000 }), 201));
      told(q, ['admin', 'nandhini', 'support']); // not Finance, who asked
      const self = await watch('billing.credit_decision', async () => ok(await api.post(`${V}/billing/credit-approvals/${q.result.approval.id}/decide`).set(finance.auth).send({ approve: true })));
      told(self, []);
    }, 60_000);

    it('a request whose asker has been switched off since is decided without telling anyone', async () => {
      const admin = await as('admin');
      const asker = await builtIn('asker.gone', 'sales_executive', { branchId: branch.CHN });
      const customer = ok(await api.post(`${V}/customers`).set(asker.auth).send({ name: `Gone asker ${uniq()}`, phone: `98${String(Date.now() + (seq += 1)).slice(-8)}`, company: 'Gone Traders' }), 201);
      ok(await api.put(`${V}/billing/customers/${customer.id}/profile`).set(admin.auth).send({ creditLimit: 1 }));
      const made = await watch('billing.credit_request', async () => ok(await api.post(`${V}/billing/credit-approvals`).set(asker.auth).send({ customerId: customer.id, amount: 1000 }), 201));
      told(made, ['admin', 'finance', 'nandhini', 'support']);
      await switchOff(asker);
      const decided = await watch('billing.credit_decision', async () => ok(await api.post(`${V}/billing/credit-approvals/${made.result.approval.id}/decide`).set((await as('finance')).auth).send({ approve: true })));
      told(decided, []);
      expect(await Notification.countDocuments({ tenantId, userId: asker.id, type: 'billing.credit_decision' }).setOptions(X)).toBe(0);
    }, 90_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('vendors: bank details and documents', () => {
    let v;
    it('a change of a vendor\'s bank account goes to those who pay vendors, never the one who made it, a login without the permission, nor a switched-off one', async () => {
      const finance = await as('finance');
      v = ok(await api.post(`${V}/billing/vendors`).set(finance.auth).send({ name: `Bank Co ${uniq()}`, bank: { holder: 'Bank Co', accountNo: '111122223333', ifsc: 'ICIC0000123' } }), 201);
      const viewOnly = await member('viewer.only', ['vendors.view', 'billing.view']);
      const cur = await effective(who['buyer.kol']);
      try {
        const a = await watch('vendor.bank', async () => ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(finance.auth).send({ bank: { holder: 'Bank Co', accountNo: '555566667777', ifsc: 'ICIC0000123' } })));
        told(a, ['admin', 'buyer.chn', 'buyer.kol']); // purchases.edit holders (the two branch buyers hold it too), not Finance itself
        expect(a.rowOf('admin').body).toContain('account number'); // which field changed, not what it changed to
        expect(a.rowOf('admin').body).not.toMatch(/555566667777|ICIC0000123|111122223333/); // never the account number or the IFSC, old or new
        expect(a.rows.every((r) => r.link === `/billing?tab=vendors&vendor=${v.id}`)).toBe(true);
        const b = await watch('vendor.bank', async () => ok(await api.patch(`${V}/billing/vendors/${v.id}`).set((await as('admin')).auth).send({ bank: { holder: 'Bank Co', accountNo: '999988887777', ifsc: 'ICIC0000123' } })));
        told(b, ['buyer.chn', 'buyer.kol', 'finance']);
        expect(b.stored).not.toContain(nameOf(viewOnly.id));
        // Permission taken away just before: the buyer in Kolkata may no longer pay vendors.
        expect((await features(who['buyer.kol'], cur.filter((p) => p !== 'purchases.edit'))).status).toBe(200);
        const c = await watch('vendor.bank', async () => ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(finance.auth).send({ bank: { holder: 'Bank Co', accountNo: '444455556666', ifsc: 'ICIC0000123' } })));
        told(c, ['admin', 'buyer.chn']);
      } finally {
        await features(who['buyer.kol'], cur); // the permission comes back for the scenarios below
        await switchOff(viewOnly);
      }
    }, 60_000);

    it('a document about to expire is told to those who edit vendors, once', async () => {
      const finance = await as('finance');
      const file = ok(await api.post(`${V}/files`).set(finance.auth).field('purpose', 'vendor.document').attach('file', PNG, { filename: 'gst.png', contentType: 'image/png' }), 201);
      ok(await api.post(`${V}/billing/vendors/${v.id}/documents`).set(finance.auth).send({ kind: 'gst', number: '29ABCDE1234F1Z5', expiresOn: day(10), fileId: file.id }), 201);
      const w = await watch('vendor.document', async () => runWithTenant(tenantId, () => remindExpiring({ tenantId, now: new Date(Date.now() + 864e5) })));
      const mine = w.rows.filter((r) => r.title.startsWith(v.name));
      expect([...new Set(mine.map((r) => nameOf(r.userId)))].sort()).toEqual(['admin', 'finance']);
      // Nobody else of the company (the demo's own documents are told to the same two).
      expect(w.stored.every((n) => ['admin', 'finance'].includes(n))).toBe(true);
      expect(w.liveTo).toEqual(w.stored);
      expect(w.pushTo).toEqual(w.stored);
    }, 60_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('purchase requests and the action centre', () => {
    let pr, prTech;
    it('a request goes to those who approve purchases in its branch; the decision goes back to the person who asked, whatever their own permissions', async () => {
      const support = await as('support');
      const off = await builtIn('fin.nopurchases', 'finance');
      try {
        const cur = await effective(off);
        expect((await features(off, cur.filter((p) => p !== 'purchases.edit'))).status).toBe(200);
        const a = await watch('purchase.request', async () => ok(await api.post(`${V}/procure/requests`).set(support.auth).send({ items: [{ name: 'Hard disk 2TB', qty: 4 }], reason: 'Stock for January' }), 201));
        told(a, ['admin', 'buyer.chn', 'finance']); // Kolkata's buyer is of another branch; Finance without purchases.edit is left out
        expect(a.rowOf('admin').body).toContain('Deepa S');
        pr = a.result;

        // Each login lists, counts and marks read only its own: the Kolkata buyer's list has none of it, and one reading theirs leaves the others unread.
        const mine = async (name, query = '') => ok(await api.get(`${V}/notifications${query}`).set((who[name] || (await as(name))).auth));
        const hasIt = (list) => list.items.some((n) => String(n.link || '').includes(`pr=${pr.id}`));
        expect(hasIt(await mine('buyer.chn'))).toBe(true);
        expect(hasIt(await mine('buyer.kol'))).toBe(false);
        expect((await api.post(`${V}/notifications/read`).set(who['buyer.chn'].auth)).status).toBe(204);
        expect((await mine('buyer.chn')).unread).toBe(0);
        expect(hasIt(await mine('finance', '?unread=1'))).toBe(true);

        const d = await watch('purchase.decided', async () => ok(await api.post(`${V}/procure/requests/${pr.id}/decide`).set((await as('finance')).auth).send({ approve: true, note: 'Go ahead' })));
        told(d, ['support']);
        expect(d.rowOf('support').link).toBe(`/billing?tab=buying&pr=${pr.id}`);

        // A technician asks for material (materials.use only): told the decision although purchases.view is not theirs; no link to a page they cannot open.
        const tech = await as('tech');
        const t = await watch('purchase.request', async () => ok(await api.post(`${V}/procure/requests`).set(tech.auth).send({ items: [{ name: 'Crimping tool', qty: 1 }] }), 201));
        told(t, ['admin', 'buyer.chn', 'finance']);
        prTech = t.result;
        const r = await watch('purchase.decided', async () => ok(await api.post(`${V}/procure/requests/${prTech.id}/decide`).set((await as('admin')).auth).send({ approve: false, note: 'Use the store stock' })));
        told(r, ['tech']);
        expect(r.rowOf('tech').body).toBe('Use the store stock');
        expect(r.rowOf('tech').link).toBeUndefined();
        // ... and their bell lists it and counts it (the list leaves out only the types a login may not read).
        const bell = ok(await api.get(`${V}/notifications`).set(tech.auth));
        expect(bell.items.some((n) => n.type === 'purchase.decided' && n.body === 'Use the store stock')).toBe(true);
        expect(bell.unread).toBeGreaterThanOrEqual(1);
      } finally {
        await switchOff(off);
      }
    }, 90_000);

    it('giving an item to a person tells that person alone, and only if they may see it and work in its branch', async () => {
      const admin = await as('admin');
      const support = await as('support');
      const open = ok(await api.post(`${V}/procure/requests`).set(support.auth).send({ items: [{ name: 'Patch cord', qty: 10 }] }), 201);
      const patch = (assigneeId) => api.patch(`${V}/actions/purchase_request/${open.id}`).set(admin.auth).send({ assigneeId });
      const a = await watch('actions.assigned', async () => ok(await patch((await as('finance')).id)));
      told(a, ['finance']);
      expect(a.rowOf('finance').link).toBe('/actions?mine=true&source=purchase_request');
      // Not to HR (cannot see purchases), nor to another branch's head: refused, so nobody is told.
      const b = await watch('actions.assigned', async () => {
        expect((await patch((await as('hr')).id)).status).toBe(400);
        expect((await patch((await as('admin.kolkata')).id)).status).toBe(400);
        expect((await patch(who['fin.off'].id)).status).toBe(400);
      });
      told(b, []);
      const c = await watch('actions.assigned', async () => ok(await patch(support.id)));
      told(c, ['support']);
    }, 60_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('requests for quotation and the vendor\'s answers', () => {
    it('a quote for a Chennai request is told to the buyers of Chennai, not of other branches; a quote without a request, to every buyer; the vendor alone gets the asking', async () => {
      const admin = await as('admin');
      const vid = await vendorId();
      const pr = ok(await api.post(`${V}/procure/requests`).set(admin.auth).send({ items: [{ name: 'Bullet camera 5MP', qty: 6 }] }), 201);
      ok(await api.post(`${V}/procure/requests/${pr.id}/decide`).set(admin.auth).send({ approve: true }));
      const asked = await watch('portal.quote', async () => ok(await api.post(`${V}/procure/quotes`).set(admin.auth).send({ vendorIds: [vid], requestId: pr.id }), 201));
      told(asked, ['vendor']); // not the distributor or the dealer: the vendor's own login
      const vendor = await as('vendor');
      const quote = asked.result[0];
      const line = ok(await api.get(`${V}/portal/vendor/quotes/${quote.id}`).set(vendor.auth)).items[0];
      const a = await watch('purchase.quote', async () => ok(await api.post(`${V}/portal/vendor/quotes/${quote.id}/answer`).set(vendor.auth).send({ terms: 'credit', creditDays: 30, items: [{ lineId: line.id, available: 6, unitPrice: 900 }] })));
      told(a, ['admin', 'buyer.chn', 'finance', 'nandhini', 'support']);
      expect(a.rowOf('support').link).toContain('tab=buying&view=quotes');

      // An RFQ raised without a request belongs to no branch: every login that may see purchasing, in every branch, is told.
      const direct = await watch('portal.quote', async () => ok(await api.post(`${V}/procure/quotes`).set(admin.auth).send({ vendorIds: [vid], items: [{ name: 'Cable roll 90m', qty: 5 }] }), 201));
      told(direct, ['vendor']);
      const q2 = direct.result[0];
      const b = await watch('purchase.quote', async () => ok(await api.post(`${V}/portal/vendor/quotes/${q2.id}/decline`).set(vendor.auth).send({ reason: 'Out of stock this month' })));
      told(b, ['admin', 'admin.avadi', 'admin.bhubaneswar', 'admin.guindy', 'admin.kolkata', 'admin.saidapet', 'buyer.chn', 'buyer.kol', 'finance', 'meenakshi', 'nandhini', 'suresh', 'support']);
    }, 90_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('purchase orders, the courier and claims', () => {
    const orderBy = async (name, extra = {}) => {
      const buyer = await as(name);
      return ok(await api.post(`${V}/procure/orders`).set(buyer.auth).send({ vendorId: await vendorId(), terms: 'advance', items: [{ name: 'Cable roll 90m', qty: 5, unitPrice: 100, gstRate: 18 }], ...extra }), 201);
    };
    const accept = async (po) => ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set((await as('vendor')).auth));
    const dispatch = async (po, body = {}) => ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set((await as('vendor')).auth).send({ carrier: 'Blue Dart', trackingNo: `BD ${uniq()}`, ...body }));

    it('an order made in Chennai tells its vendor alone; the vendor\'s answer, dispatch and courier steps reach the buyers of Chennai and nobody of another branch', async () => {
      let po;
      const a = await watch('portal.order', async () => { po = await orderBy('support'); return po; });
      told(a, ['vendor']);
      const b = await watch('purchase.order', async () => accept(po));
      told(b, ['admin', 'buyer.chn', 'finance', 'support']); // the Super Admin, whoever decides purchases here, and whoever made the order
      let shipment;
      const c = await watch(['purchase.order', 'purchase.courier'], async () => { shipment = (await dispatch(po)).shipments.at(-1); return shipment; });
      told(c, ['admin', 'buyer.chn', 'finance', 'nandhini', 'support']);
      const d = await watch('purchase.courier', async () => ok(await api.post(`${V}/portal/vendor/orders/${po.id}/shipments/${shipment.id}/status`).set((await as('vendor')).auth).send({ status: 'picked_up', note: 'Picked up' })));
      told(d, ['admin', 'buyer.chn', 'finance', 'nandhini', 'support']);
      expect(d.rowOf('support').body).toMatch(/not read from the courier/);
    }, 90_000);

    it('an order made in Kolkata is told to the buyers of Kolkata, and a shortage claim on it to those who decide there, not to Chennai\'s', async () => {
      const po = await orderBy('admin.kolkata', { items: [{ name: 'Coax roll', qty: 5, unitPrice: 200, gstRate: 18 }] });
      const b = await watch('purchase.order', async () => accept(po));
      told(b, ['admin', 'admin.kolkata', 'buyer.kol', 'finance']);
      const lineId = po.items[0].id;
      let shipment;
      const c = await watch(['purchase.order', 'purchase.courier'], async () => { shipment = (await dispatch(po, { lines: [{ lineId, qty: 5 }] })).shipments.at(-1); return shipment; });
      told(c, ['admin', 'admin.kolkata', 'buyer.kol', 'finance']);

      // Goods come short: the company claims, the vendor answers.
      const admin = await as('admin');
      const got = ok(await api.post(`${V}/procure/orders/${po.id}/receive`).set(admin.auth).send({ shipmentId: shipment.id, items: [{ lineId, qty: 3 }] }));
      const claim = ok(await api.post(`${V}/procure/claims`).set(admin.auth).send({ receiptId: got.receipts[0].id, kind: 'shortage', lines: [{ lineId, qty: 2 }], note: 'Two rolls short' }), 201);
      const vendorNotice = await Notification.find({ tenantId, type: 'portal.claim', title: new RegExp(claim.number) }).setOptions(X).lean();
      expect(vendorNotice.map((n) => nameOf(n.userId))).toEqual(['vendor']);
      const d = await watch('vendor.claim', async () => ok(await api.post(`${V}/portal/vendor/claims/${claim.id}/answer`).set((await as('vendor')).auth).send({ answer: 'acknowledged', note: 'Found them in our store' })));
      told(d, ['admin', 'buyer.kol', 'finance']);
      expect(d.rowOf('admin').link).toBe(`/billing?tab=buying&claim=${claim.id}`);
    }, 120_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('the credit a vendor gives', () => {
    it('asking for more credit reaches the vendor\'s own login; its answer reaches those who may see vendors', async () => {
      const finance = await as('finance');
      const vid = await vendorId();
      const asked = await watch('portal.credit', async () => ok(await api.post(`${V}/procure/vendors/${vid}/credit-requests`).set(finance.auth).send({ additional: 25000, reason: 'Festive season stock' }), 201));
      told(asked, ['vendor']);
      const d = await watch('vendor.credit', async () => ok(await api.post(`${V}/portal/vendor/credit-requests/${asked.result.id}/decide`).set((await as('vendor')).auth).send({ decision: 'approve', note: 'Approved for the season' })));
      told(d, ['admin', 'admin.avadi', 'admin.bhubaneswar', 'admin.guindy', 'admin.kolkata', 'admin.saidapet', 'buyer.chn', 'buyer.kol', 'finance', 'meenakshi', 'nandhini', 'suresh', 'support']);
    }, 60_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('payments and the proof that backs them', () => {
    const proofOf = async (name) => ok(await api.post(`${V}/portal/trade/files`).set((await as(name)).auth).attach('file', Buffer.from(`proof ${uniq()} ${Math.random()}`), { filename: 'upi.jpg', contentType: 'image/jpeg' }), 201);
    const report = async (name, body) => ok(await api.post(`${V}/portal/trade/payment-reports`).set((await as(name)).auth).send({ ...body, proofFileIds: [(await proofOf(name)).id] }), 201);
    /** The check that follows a payment recorded by staff, and the checks desk rejecting it. */
    const checkOf = async (p) => String((await mongoose.models.PaymentCheck.findOne({ tenantId, paymentIds: p._id || p.id }).setOptions(X).lean())._id);
    const reject = async (id, by, reason) => ok(await api.post(`${V}/payment-checks/${id}/reject`).set(by.auth).send({ reason }));

    it('a dealer\'s report to the company goes to those who verify payments; rejecting it tells that dealer alone', async () => {
      const a = await watch(['payment.report', 'portal.payment'], async () => report('dealer', { to: 'company', amount: 1200, mode: 'UPI', reference: utr() }));
      told(a, ['admin', 'finance']);
      expect(a.rowOf('finance').link).toContain('/billing?tab=checks&check=');
      const r = await watch(['payment.report', 'portal.payment', 'payment.check'], async () => ok(await api.post(`${V}/payment-checks/${a.result.id}/reject`).set((await as('finance')).auth).send({ reason: 'Not in the bank statement' })));
      told(r, ['dealer']);
      expect(r.rowOf('dealer').type).toBe('portal.payment');
      expect(r.rowOf('dealer').link).toBe('/portal/money?tab=checks');
    }, 60_000);

    it('a dealer\'s report to its distributor reaches that distributor\'s login alone, never the company\'s staff; its rejection tells the dealer alone', async () => {
      const dist = await partnerId('distributor');
      const a = await watch(['payment.report', 'portal.payment'], async () => report('dealer', { to: dist, amount: 800, mode: 'UPI', reference: utr() }));
      told(a, ['distributor']);
      expect(a.rowOf('distributor').type).toBe('portal.payment');
      const r = await watch(['portal.payment', 'payment.check'], async () => ok(await api.post(`${V}/portal/trade/payment-checks/${a.result.id}/reject`).set((await as('distributor')).auth).send({ reason: 'The UPI did not arrive' })));
      told(r, ['dealer']);
    }, 60_000);

    it('a partner\'s payment report and its request for more credit go to the verifiers and approvers of its own branch and of every branch, not of a login held to another branch', async () => {
      const admin = await as('admin');
      // The dealer's customer record with the company decides its branch: it is a Chennai customer here.
      const dealer = await TradePartner.findOne({ tenantId, kind: 'dealer' }).setOptions(X).lean();
      await mongoose.models.Customer.updateOne({ _id: dealer.customerId }, { $set: { branchId: branch.CHN } }).setOptions(X);
      ok(await api.put(`${V}/billing/customers/${dealer.customerId}/profile`).set(admin.auth).send({ creditLimit: 50000 }));
      const perms = ['payments.view', 'payments.verify', 'billing.view', 'billing.approve'];
      const here = await member('verifier.chn', perms, { branchId: branch.CHN });
      const away = await member('verifier.kol', perms, { branchId: branch.KOL });
      try {
        const a = await watch('payment.report', async () => report('dealer', { to: 'company', amount: 700, mode: 'UPI', reference: utr() }));
        told(a, ['admin', 'finance', 'verifier.chn']); // Kolkata's verifier is held to another branch than the dealer's
        const credit = await watch('finance.credit', async () => ok(await api.post(`${V}/portal/finance/credit-requests`).set((await as('dealer')).auth).send({ provider: 'company', additional: 20000, reason: 'Festival season stock' }), 201));
        told(credit, ['admin', 'finance', 'nandhini', 'support', 'verifier.chn']);
        const back = await watch('finance.credit', async () => ok(await api.post(`${V}/portal/finance/credit-requests/${credit.result.id}/withdraw`).set((await as('dealer')).auth).send({})));
        told(back, ['admin', 'finance', 'nandhini', 'support', 'verifier.chn']);
        // The same dealer as a customer of Kolkata: now Kolkata's verifier is told, Chennai's is not.
        await mongoose.models.Customer.updateOne({ _id: dealer.customerId }, { $set: { branchId: branch.KOL } }).setOptions(X);
        const b = await watch('payment.report', async () => report('dealer', { to: 'company', amount: 650, mode: 'UPI', reference: utr() }));
        told(b, ['admin', 'finance', 'verifier.kol']);
      } finally {
        await mongoose.models.Customer.updateOne({ _id: dealer.customerId }, { $set: { branchId: branch.CHN } }).setOptions(X);
        await switchOff(here);
        await switchOff(away);
      }
    }, 120_000);

    it('a rejected receipt tells the person who recorded it, with a link only if they can open the checks, and not the one who rejected it', async () => {
      const admin = await as('admin');
      const finance = await as('finance');
      const customer = await newCustomer('Receipts', 'manager');
      const inv = ok(await api.post(`${V}/billing/docs`).set(admin.auth).send({ type: 'invoice', customerId: customer.id, items: [{ name: 'Camera kit', qty: 1, unitPrice: 4000, gstRate: 0 }] }), 201);
      // Recorded by Chennai's Sales admin (may record payments, not verify them), and by Finance.
      const byManager = ok(await api.post(`${V}/payments`).set((await as('manager')).auth).send({ docId: inv.id, amount: 500, mode: 'UPI', reference: utr() }), 201);
      const byFinance = ok(await api.post(`${V}/payments`).set(finance.auth).send({ docId: inv.id, amount: 400, mode: 'UPI', reference: utr() }), 201);

      const a = await watch('payment.check', async () => reject(await checkOf(byManager), finance, 'Not in the bank statement'));
      told(a, ['manager']);
      expect(a.rowOf('manager').link).toBeUndefined(); // the checks tab is for those who verify payments: no link to a tab they cannot open
      expect(a.rowOf('manager').body).toContain('Not in the bank statement');
      const b = await watch('payment.check', async () => reject(await checkOf(byFinance), admin, 'Proof does not match'));
      told(b, ['finance']);
      expect(b.rowOf('finance').link).toMatch(/^\/billing\?tab=checks&check=/);
      // The one who rejects is not told of their own decision.
      const self = ok(await api.post(`${V}/payments`).set(finance.auth).send({ docId: inv.id, amount: 100, mode: 'UPI', reference: utr() }), 201);
      told(await watch('payment.check', async () => reject(await checkOf(self), finance, 'Typed twice')), []);
    }, 120_000);

    it('a rejected vendor payment tells the login that paid it whatever their role: one that holds purchases.edit and no payment permission', async () => {
      const admin = await as('admin');
      const finance = await as('finance');
      const payer = await member('vendor.payer', ['purchases.view', 'purchases.edit', 'billing.view']);
      const vendor = ok(await api.post(`${V}/billing/vendors`).set(admin.auth).send({ name: `Payee ${uniq()}` }), 201);
      const bill = ok(await api.post(`${V}/billing/purchases`).set(admin.auth).send({ vendorId: vendor.id, items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
      const paid = ok(await api.post(`${V}/billing/purchases/${bill.id}/payments`).set(payer.auth).send({ amount: 1000, mode: 'Bank transfer', reference: `HDFCR5${String(Date.now()).slice(-13)}` }), 201);
      const c = await watch('payment.check', async () => reject(await checkOf(paid), finance, 'The transfer bounced'));
      told(c, ['vendor.payer']);
      expect(c.rowOf('vendor.payer').link).toBeUndefined();
      // Their bell lists it (a payer holds purchases.edit, none of the payments permissions).
      const bell = ok(await api.get(`${V}/notifications`).set(payer.auth));
      expect(bell.items.some((n) => n.type === 'payment.check' && n.body.includes('The transfer bounced'))).toBe(true);
      expect(bell.unread).toBeGreaterThanOrEqual(1);
      await switchOff(payer);
    }, 120_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('plan and subscription', () => {
    let owner;
    it('a renewal request reaches the platform owner alone; the payment then tells the company\'s Super Admin, and the receipt mail goes only to a live payer who still manages settings', async () => {
      owner = await newOrg('Platform');
      await User.updateOne({ _id: owner.user.id }, { $set: { platformRole: 'superadmin' } }).setOptions(X);
      remember(owner.user.id, 'platform-owner');
      ok(await api.put(`${V}/platform/plan-config`).set(owner.auth).send({ pricing: { perModule: 299, attendance: 100, wholeCrm: 499, gstRate: 18 }, freeUsers: 3, seller: { name: 'Seller Pvt Ltd', gstin: '33ABCDE1234F1Z5', state: 'Tamil Nadu' } }));
      const mail = vi.spyOn(mailer, 'sendMail').mockResolvedValue(true);
      const admin = await as('admin');
      const request = (by) => api.post(`${V}/subscription/request`).set(by.auth).send({ modules: ['all'], seats: 120, months: 3, bill: { name: 'Demo Services', gstin: '33ABCDE1234F1Z7' } });
      const pay = (id) => api.post(`${V}/platform/renewals/${id}/approve`).set(owner.auth).send({ reference: `NEFT ${uniq()}` });
      const afterPaid = async (fn) => {
        const since = new mongoose.Types.ObjectId();
        mail.mockClear();
        const out = await fn();
        // The notices follow the payment a moment later (not awaited by the request).
        await vi.waitFor(async () => expect(await Notification.countDocuments({ tenantId, type: 'plan', _id: { $gt: since } }).setOptions(X)).toBeGreaterThan(0), { timeout: 5000, interval: 100 });
        await new Promise((r) => setTimeout(r, 150));
        const rows = await Notification.find({ tenantId, type: 'plan', _id: { $gt: since } }).setOptions(X).lean();
        return { out, rows: rows.map((r) => nameOf(r.userId)).sort(), mails: mail.mock.calls.map(([m]) => m.to).sort() };
      };

      // The company's own Super Admin asks: only the platform owner is told (its own company's row), nobody of the demo company.
      const asked = await watch('plan', async () => ok(await request(admin), 201));
      expect(asked.stored).toEqual([]);
      expect(await Notification.countDocuments({ tenantId: owner.user.tenantId, type: 'plan', userId: owner.user.id }).setOptions(X)).toBeGreaterThanOrEqual(1);
      const paid = await afterPaid(async () => ok(await pay(asked.result.id)));
      expect(paid.rows).toEqual(['admin']);
      expect(paid.mails).toEqual(['admin@demo.local']);

      // A second manager of settings asks, is then switched off before the payment comes: the company's Super Admin is told, the mail is not sent to them.
      const manager = await member('plan.manager', ['settings.manage']);
      const req2 = ok(await request(manager), 201);
      await switchOff(manager);
      const p2 = await afterPaid(async () => ok(await pay(req2.id)));
      expect(p2.rows).toEqual(['admin']);
      expect(p2.mails).toEqual([]);

      // Another asks and then loses the power over settings: told nothing, and no mail.
      const third = await member('plan.third', ['settings.manage']);
      const req3 = ok(await request(third), 201);
      expect((await features(third, [])).status).toBe(200);
      const p3 = await afterPaid(async () => ok(await pay(req3.id)));
      expect(p3.rows).toEqual(['admin']);
      expect(p3.mails).toEqual([]);

      // The days-left reminder: the company's Super Admin alone.
      await Tenant.updateOne({ _id: tenantId }, { $set: { 'subscription.until': day(3), 'subscription.remindedFor': null } }).setOptions(X);
      const r = await watch('plan', async () => remindExpiry(tenantId));
      told(r, ['admin']);
      mail.mockRestore();
    }, 180_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('what nobody of the company may be told', () => {
    it('no money notice reached the staff login switched off, the other company, or an end customer\'s notice list', async () => {
      const types = ['billing.credit_request', 'billing.credit_decision', 'vendor.bank', 'vendor.document', 'actions.assigned', 'purchase.request', 'purchase.decided', 'purchase.quote', 'purchase.order', 'purchase.courier', 'vendor.claim', 'vendor.credit', 'payment.report', 'payment.check', 'plan'];
      expect(await Notification.countDocuments({ tenantId, userId: who['fin.off'].id, type: { $in: types } }).setOptions(X)).toBe(0);
      expect(await Notification.countDocuments({ tenantId: otherTenant }).setOptions(X)).toBe(strays0);
      expect((await mongoose.models.CustomerNotice?.countDocuments({ tenantId }).setOptions(X)) ?? 0).toBe(notices0);
      // Staff types never reached the three portal logins; theirs are the portal.* types.
      const partnerIds = [(await as('vendor')).id, (await as('distributor')).id, (await as('dealer')).id];
      const rows = await Notification.find({ tenantId, userId: { $in: partnerIds }, type: { $in: types } }).setOptions(X).lean();
      expect(rows.map((r) => `${nameOf(r.userId)}:${r.type}`)).toEqual([]);
    });
  });
});
