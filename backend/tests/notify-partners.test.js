import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Customer, Notification, Product, Tenant, User } from '../src/models/index.js';
import { TradePartner } from '../src/modules/partners/model.js';
import { PurchaseOrder, VendorClaim } from '../src/modules/procure/models.js';
import { CustomerCode, EndCustomer } from '../src/modules/mypages/model.js';
import { tellPartner } from '../src/modules/partners/notices.js';
import { remindDues } from '../src/modules/partners/dues.js';
import { tellMonthEnd } from '../src/modules/partners/monthly-ledger.js';
import { tellStaff, tellSuperAdmins } from '../src/modules/partners/common.js';
import { onNotify } from '../src/services/notification.service.js';
import { audiencesOf, ruleFor } from '../src/services/notification-rules.js';
import { http } from '../src/modules/outreach/channels.js';
import * as socket from '../src/realtime/socket.js';

/**
 * Notifications of the partner and customer portals: WHO GETS WHAT, on the demo company.
 *
 * Each action is done through the API by the login that would really do it (a dealer's, a distributor's, a vendor's, an end customer's, or a
 * member of the company's staff), and for every type of notice it sends, the test reads which logins of the whole company hold a row
 * afterwards (about a hundred staff, the three demo portal logins, and the logins this file adds), which got the live event and which got
 * the push (the same stored row feeds all three), and that nobody of another company was told. The rule:
 *  - a vendor, distributor or dealer login is told only of its own business, and only while its role inside the partner may open the page
 *    the notice's link opens (a login with a role of "Money" only is told of payments, never of orders); never a partner that is switched
 *    off, a login that is switched off, nor another partner's;
 *  - the company's staff are told of a partner's orders, returns, shortages, courier steps and warranty claims if they hold the permission
 *    now, in the branch of the partner's customer record (the roles that cover every branch are told whatever the branch), and its account
 *    manager; never a login without the permission, one switched off, nor another branch's;
 *  - a vendor's answers on a purchase order go to the buyers of that order's branch;
 *  - an end customer is not a login: what they are told is a CustomerNotice of their own, never another customer's.
 */
useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withPartners: true, withDeleted: true };
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let seq = 0;
const uniq = () => `${Date.now()}${(seq += 1)}`;
/** A password made for this run, for the logins this file adds (never written down anywhere). */
const PW = `${crypto.randomBytes(9).toString('hex')}Aa1!`;

// The demo company's roster (src/scripts/seed-lib.js): who sits in Chennai (CHN), the branch of both demo partners' customer records
// (their account manager is the Super Admin), and Kolkata (KOL), and what each role holds there.
// marketing@ is a sales login whose Super Admin took billing.create away from it by name (no invoices): it may read billing, not create.
const CHN_BILLING_CREATE = ['admin', 'finance', 'karthik', 'leader', 'manager', 'nandhini', 'sales', 'sales2', 'support'];
const CHN_BILLING_VIEW = [...CHN_BILLING_CREATE, 'marketing'];
const CHN_BILLING_EDIT = ['admin', 'finance', 'leader', 'manager', 'nandhini', 'support'];
const CHN_WARRANTY_EDIT = ['admin', 'nandhini', 'support'];
const CHN_SERVICES_VIEW = ['admin', 'anand', 'dinesh', 'nandhini', 'support', 'tech', 'tech2', 'vignesh'];
// Coimbatore (CBE): the buyers of an order made there by its branch administrator (suresh@), with a buyer of that branch made here.
const BUYERS_OF_CBE = ['admin', 'cbe.buyer', 'finance', 'kol.wide', 'suresh'];
const KOL_BILLING_CREATE = ['admin', 'finance', 'admin.kolkata', 'salesadmin.kolkata', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `kolkata.sales${n}`)];

describe('notify-partners: who gets what on the demo company', () => {
  let tenantId, slug, password, other, otherTenant, strays0;
  const names = new Map(); // login id -> short name
  const who = {}; // short name -> { id, auth }
  const branch = {}; // branch code -> id
  const prod = {}; // sku -> product id
  const partner = {}; // kind -> TradePartner row
  const pushed = [];
  let live;

  const short = (email) => email.replace(/@demo\.local$/, '');
  const remember = (id, name) => names.set(String(id), name);
  const nameOf = (id) => names.get(String(id)) || `?${id}`;

  /** A demo login signed in with the demo password (the partner logins included). */
  async function as(name) {
    if (!who[name]) {
      const d = ok(await api.post(`${V}/auth/login`).send({ email: `${name}@demo.local`, password }));
      who[name] = { id: String(d.user.id), auth: bearer(d.accessToken), email: `${name}@demo.local` };
      remember(who[name].id, name);
    }
    return who[name];
  }

  /** A role of exactly these permissions, and a login holding it (in a branch when `branchId` is given, held to it unless `scope` says otherwise). */
  async function member(name, permissions, { branchId, scope } = {}) {
    const admin = await as('admin');
    const role = ok(await api.post(`${V}/roles`).set(admin.auth).send({ name: `${name} ${uniq()}`, scope: scope || (branchId ? 'branch' : 'all'), permissions }), 201);
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@partners.test`;
    const made = ok(await api.post(`${V}/users`).set(admin.auth).send({ name, email, roleId: role.id, password: PW, ...(branchId ? { branchId } : {}) }), 201);
    const login = ok(await api.post(`${V}/auth/login`).send({ email, password: PW }));
    const m = { id: String(made.user.id), auth: bearer(login.accessToken), email };
    remember(m.id, name);
    who[name] = m;
    return m;
  }
  const switchOff = async (m) => ok(await api.patch(`${V}/users/${m.id}`).set((await as('admin')).auth).send({ status: 'disabled' }));
  const features = async (m, permissions) => api.put(`${V}/users/${m.id}/features`).set((await as('admin')).auth).send({ permissions });
  const effective = async (m) => ok(await api.get(`${V}/users/${m.id}/features`).set((await as('admin')).auth)).effective;

  /** A login made for a partner by the company (`network/<id>` or `vendor/<id>`), signed in through its invitation. */
  async function portalLogin(path, name) {
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@partners.test`;
    const add = ok(await api.post(`${V}/partners/${path}/logins`).set((await as('admin')).auth).send({ name, email }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: PW }));
    const p = { id: String(add.login.id), auth: bearer(acc.accessToken), email };
    remember(p.id, name);
    who[name] = p;
    return p;
  }
  /** A person a partner's own administrator adds to its team, with a role made of exactly these portal permissions. */
  async function teamMember(owner, name, permissions) {
    const boss = await as(owner);
    const role = ok(await api.post(`${V}/portal/team/roles`).set(boss.auth).send({ name: `${name} ${uniq()}`, permissions }), 201);
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@partners.test`;
    const added = ok(await api.post(`${V}/portal/team`).set(boss.auth).send({ name, email, roleId: role.id }), 201);
    const token = new URL(added.devInviteLink).searchParams.get('token');
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: PW }));
    const p = { id: String(added.login.id), auth: bearer(acc.accessToken), email, roleId: String(role.id), owner };
    remember(p.id, name);
    who[name] = p;
    return p;
  }

  /**
   * Runs `action`, then reads everything the company's logins were told meanwhile: the stored rows, the live events and the pushes, each as a
   * sorted list of short names, per type of notice. Also checks that nothing was stored for the other company.
   */
  async function watch(action) {
    const since = new mongoose.Types.ObjectId();
    live.mockClear();
    pushed.length = 0;
    const result = await action();
    await new Promise((r) => setTimeout(r, 80)); // hooks run a tick after the row is stored
    const rows = await Notification.find({ tenantId, _id: { $gt: since } }).setOptions(X).lean();
    const toNames = (ids) => [...new Set(ids.map(nameOf))].sort();
    const liveCalls = live.mock.calls.filter(([, ev]) => ev === 'notification');
    expect(await Notification.countDocuments({ tenantId: otherTenant }).setOptions(X), 'nothing was stored for another company').toBe(strays0);
    return {
      result, rows,
      types: [...new Set(rows.map((r) => r.type))].sort(),
      of: (type) => ({
        rows: rows.filter((r) => r.type === type),
        stored: toNames(rows.filter((r) => r.type === type).map((r) => r.userId)),
        liveTo: toNames(liveCalls.filter(([, , p]) => p?.type === type).map(([id]) => id)),
        pushTo: toNames(pushed.filter((n) => n.type === type && String(n.tenantId) === String(tenantId)).map((n) => n.userId)),
      }),
    };
  }
  /** The exact set of logins told of one type: stored, shown live and pushed all reach the same logins, once each. */
  const told = (w, type, expected) => {
    const one = w.of(type);
    expect(one.stored, `${type}: who was told`).toEqual([...expected].sort());
    expect(one.rows.length, `${type}: one notice per login`).toBe(one.stored.length);
    expect(one.liveTo, `${type}: the live event went to the same logins`).toEqual(one.stored);
    expect(one.pushTo, `${type}: the push went to the same logins`).toEqual(one.stored);
  };
  const linkOf = (w, type) => [...new Set(w.of(type).rows.map((r) => r.link))];

  const bell = async (m) => ok(await api.get(`${V}/notifications`).set(m.auth));
  const staffOnly = (type) => !audiencesOf(ruleFor(type).rule).includes('partner');

  beforeAll(async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const r = await seedDemo();
    expect(r.failures, 'the demo company seeds cleanly').toEqual([]);
    password = r.password;
    const admin = await User.findOne({ email: 'admin@demo.local' }).setOptions(X).lean();
    tenantId = admin.tenantId;
    slug = (await Tenant.findById(tenantId).select('slug').setOptions(X).lean()).slug;
    for (const u of await User.find({ tenantId }).setOptions(X).select('_id email').lean()) remember(u._id, short(u.email));
    for (const b of await mongoose.models.Branch.find({ tenantId }).setOptions(X).lean()) branch[b.code] = String(b._id);
    for (const p of await Product.find({ tenantId, sku: { $in: ['CAM-B2', 'DVR-4', 'SMPS-10'] } }).setOptions(X).lean()) prod[p.sku] = String(p._id);
    for (const p of await TradePartner.find({ tenantId }).setOptions(X).lean()) partner[p.kind] = p;

    // Another company with its own Finance: a login that holds every permission here must still hear nothing.
    other = await newOrg('Bystander');
    await setOrgPlan(other, 'enterprise');
    otherTenant = other.user.tenantId;
    remember(other.user.id, 'other-admin');
    strays0 = await Notification.countDocuments({ tenantId: otherTenant }).setOptions(X);

    live = vi.spyOn(socket, 'emitToUser');
    onNotify((n) => { pushed.push(n); });
  }, 400_000);

  afterAll(() => vi.restoreAllMocks());

  // ------------------------------------------------------------------------------------------------
  describe('the demo company\'s own history', () => {
    it('everything the demo partners did while it was seeded reached only the logins it is for', async () => {
      const rows = await Notification.find({ tenantId }).setOptions(X).lean();
      const users = new Map((await User.find({ tenantId }).setOptions(X).select('tradePartnerId').lean()).map((u) => [String(u._id), u]));
      // A partner's login holds only what is for a partner; a member of staff holds nothing meant for a partner's portal alone.
      for (const n of rows) {
        const u = users.get(String(n.userId));
        const kind = u?.tradePartnerId ? 'partner' : 'staff';
        expect(audiencesOf(ruleFor(n.type).rule), `${n.type} (${n.title}) was stored for a ${kind} login`).toContain(kind);
      }
      const orders = rows.filter((n) => n.type === 'partner.order');
      // The distributor's order to the company reached the holders of billing.create of Chennai, the company-wide roles and nobody of another branch;
      // the dealer's to its distributor reached the distributor's login (it was 68 staff logins in all eight branches).
      expect([...new Set(orders.filter((n) => !users.get(String(n.userId))?.tradePartnerId).map((n) => nameOf(n.userId)))].sort()).toEqual([...CHN_BILLING_CREATE].sort());
      expect(orders.filter((n) => users.get(String(n.userId))?.tradePartnerId).map((n) => nameOf(n.userId))).toEqual(['distributor']);
      // The claim the distributor passed on reached the warranty desk of Chennai, not every branch's (it was all eleven administrators).
      const claims = rows.filter((n) => n.type === 'partner.claim' && !users.get(String(n.userId))?.tradePartnerId);
      expect([...new Set(claims.map((n) => nameOf(n.userId)))].sort()).toEqual([...CHN_WARRANTY_EDIT].sort());
      // The dealer's sales invoice went to the Super Admin alone.
      expect(rows.filter((n) => n.type === 'partner.retail').map((n) => nameOf(n.userId))).toEqual(['admin']);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('the logins this file adds', () => {
    it('adds staff of other shapes, people of each partner with a role of their own, and a dealer of the Kolkata branch', async () => {
      const BILL = ['billing.view', 'billing.create', 'billing.edit'];
      const WAR = ['warranty.view', 'warranty.edit'];
      // Chennai: one whose permissions are taken away before the actions below, one switched off, one who may only look at billing.
      const lost = await member('chn.lost', [...BILL, ...WAR], { branchId: branch.CHN });
      const off = await member('chn.off', [...BILL, ...WAR], { branchId: branch.CHN });
      await member('chn.viewer', ['billing.view'], { branchId: branch.CHN });
      // Kolkata: a role that covers every branch, whatever its home branch.
      await member('kol.wide', [...BILL, ...WAR, 'purchases.view', 'purchases.edit', 'customers.view'], { branchId: branch.KOL, scope: 'all' });
      // A buyer of Coimbatore and a buyer of Chennai: each held to its own branch's purchase orders.
      const BUY = ['purchases.view', 'purchases.create', 'purchases.edit', 'billing.view'];
      await member('cbe.buyer', BUY, { branchId: branch.CBE });
      await member('chn.buyer', BUY, { branchId: branch.CHN });
      const cur = await effective(lost);
      expect((await features(lost, cur.filter((p) => !['billing.create', 'billing.edit', 'warranty.edit'].includes(p)))).status).toBe(200);
      await switchOff(off);

      // The distributor's, the dealer's and the vendor's own people: a role made of the portal permissions of one area.
      await teamMember('distributor', 'dist.selling', ['selling.view', 'selling.manage']);
      await teamMember('distributor', 'dist.money', ['money.view']);
      await teamMember('distributor', 'dist.stock', ['stock.view']);
      await teamMember('distributor', 'dist.tech', ['warranty.view']);
      const distOff = await teamMember('distributor', 'dist.off', ['selling.view', 'buying.view', 'stock.view', 'money.view', 'warranty.view']);
      ok(await api.patch(`${V}/portal/team/${distOff.id}`).set((await as('distributor')).auth).send({ status: 'disabled' }));
      await teamMember('dealer', 'dealer.money', ['money.view']);
      await teamMember('dealer', 'dealer.stock', ['stock.view']);
      await teamMember('vendor', 'vend.orders', ['orders.view']);
      await teamMember('vendor', 'vend.money', ['money.view']);
      await teamMember('vendor', 'vend.claims', ['warranty.view']);

      // A dealer whose customer record is in Kolkata and is looked after by a Kolkata sales login: another branch, another account manager.
      const kolSales = await as('kolkata.sales1');
      const customer = ok(await api.post(`${V}/customers`).set(kolSales.auth).send({ name: 'Kolkata Dealer Co', phone: '9811100301', company: 'Kolkata Dealer Co' }), 201);
      const record = await Customer.findOne({ _id: customer.id }).setOptions(X).lean();
      expect(String(record.branchId), 'the customer record is in Kolkata').toBe(branch.KOL);
      expect(String(record.ownerId), 'and its account manager is the Kolkata login').toBe(kolSales.id);
      const kd = ok(await api.post(`${V}/partners/network`).set((await as('admin')).auth).send({ customerId: customer.id, kind: 'dealer' }), 201);
      partner.kolDealer = { _id: kd.id };
      await portalLogin(`network/${kd.id}`, 'kol.dealer');
    }, 240_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('orders and returns', () => {
    let dealerOrder;

    it('a dealer\'s order to the company reaches the holders of billing.create in the branch of the dealer\'s customer record and the roles that cover every branch, never the others', async () => {
      const dealer = await as('dealer');
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/orders`).set(dealer.auth).send({ lines: [{ productId: prod['SMPS-10'], qty: 3 }], note: 'Need a few more' }), 201));
      dealerOrder = w.result;
      // Chennai's billing desk, the Super Admin (also its account manager), Finance and the role that covers every branch. Not: another branch's
      // administrators and sales people, Chennai's login that lost billing.create, the one who may only look, the one switched off, HR, technicians, staff.
      expect(w.types).toEqual(['partner.order']);
      told(w, 'partner.order', [...CHN_BILLING_CREATE, 'kol.wide']);
      expect(linkOf(w, 'partner.order')).toEqual(['/billing?tab=partners&view=orders']);
    });

    it('a dealer of another branch is looked after by that branch: its own people, the company-wide roles and its account manager', async () => {
      const kd = await as('kol.dealer');
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/orders`).set(kd.auth).send({ lines: [{ productId: prod['SMPS-10'], qty: 2 }] }), 201));
      expect(w.types).toEqual(['partner.order']);
      told(w, 'partner.order', [...KOL_BILLING_CREATE, 'kol.wide']);
    });

    it('a dealer\'s order to its distributor reaches the distributor\'s own people who may open Selling, and no one on the company\'s side', async () => {
      const dealer = await as('dealer');
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/orders`).set(dealer.auth).send({ sellerId: String(partner.distributor._id), lines: [{ productId: prod['DVR-4'], qty: 1 }] }), 201));
      expect(w.types).toEqual(['partner.order']);
      // The distributor's administrator and the one whose role holds selling.view: not the one with money only, stock only, warranty only, nor the one switched off.
      told(w, 'partner.order', ['distributor', 'dist.selling']);
      expect(linkOf(w, 'partner.order')).toEqual(['/portal/selling?tab=orders']);
    });

    it('the company declining an order tells the dealer that sent it, and only its people who may read orders', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/partners/orders/${dealerOrder.id}/decline`).set((await as('manager')).auth).send({ note: 'Out of stock this week' })));
      expect(w.types).toEqual(['portal.order']);
      told(w, 'portal.order', ['dealer']);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('a sale, its shipment, receipt, shortage and return', () => {
    let sale, shortageId, returnNote;

    it('a sale to the distributor reaches its people who may open Buying, Selling or Stock; the dispatch and the courier steps the same', async () => {
      const manager = await as('manager');
      const w = await watch(async () => ok(await api.post(`${V}/partners/transfers`).set(manager.auth).send({ buyerId: String(partner.distributor._id), lines: [{ productId: prod['SMPS-10'], qty: 6, batch: 'B-2701' }] }), 201));
      sale = w.result;
      expect(w.types).toEqual(['portal.sale']);
      told(w, 'portal.sale', ['distributor', 'dist.selling', 'dist.stock']);

      const d = await watch(async () => ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(manager.auth).send({ courier: 'Blue Dart', docket: 'BD-2701' })));
      // The demo company runs Partner Rewards (rewards/seed.js): the dispatch also tells the distributor the points it earned.
      expect(d.types).toEqual(['portal.dispatch', 'portal.rewards']);
      told(d, 'portal.dispatch', ['distributor', 'dist.selling', 'dist.stock']);
      told(d, 'portal.rewards', ['distributor']);

      // A step the company enters: the buyer's people who may follow shipments, and no one of the company.
      const s = await watch(async () => ok(await api.post(`${V}/partners/transfers/${sale.id}/track`).set((await as('support')).auth).send({ status: 'in_transit' }), 200));
      expect(s.types).toEqual(['portal.courier']);
      told(s, 'portal.courier', ['distributor', 'dist.selling', 'dist.stock']);
    });

    it('a courier step the distributor enters reaches the company\'s billing readers of its branch, the company-wide roles and its account manager', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/track`).set((await as('distributor')).auth).send({ status: 'out_for_delivery', note: 'Rang the courier' })));
      expect(w.types).toEqual(['partner.courier']);
      // Everyone of Chennai who may read billing (the login that only looks, the one that lost create and edit but kept looking, the buyer who
      // reads billing along with purchasing, and the one that may not create invoices but may read them), not another branch's.
      told(w, 'partner.courier', [...CHN_BILLING_VIEW, 'chn.viewer', 'chn.lost', 'chn.buyer', 'kol.wide']);
      expect(linkOf(w, 'partner.courier')).toEqual(['/partners']);
    });

    it('a shortage at the receipt reaches the holders of billing.edit of Chennai, and the person who sent the stock hears it arrived', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set((await as('distributor')).auth).send({ short: [{ productId: prod['SMPS-10'], qty: 2 }], shortReason: 'One carton did not come' })));
      expect(w.types).toEqual(['partner.received', 'partner.shortage']);
      // Those who edit billing (not the sales staff who only create it, not the login that lost the permission).
      told(w, 'partner.shortage', [...CHN_BILLING_EDIT, 'kol.wide']);
      // The arrival is for the one who made the sale: not everyone who reads billing.
      told(w, 'partner.received', ['manager']);
      const list = ok(await api.get(`${V}/partners/returns`).query({ kind: 'shortage' }).set((await as('admin')).auth));
      shortageId = list.items.find((n) => n.transfer?.id === sale.id).id;
    });

    it('a return the distributor asks for reaches the same desk; the company\'s answer reaches the distributor\'s people who may open Buying', async () => {
      const ask = await watch(async () => ok(await api.post(`${V}/portal/trade/returns`).set((await as('distributor')).auth).send({ transferId: sale.id, lines: [{ productId: prod['SMPS-10'], qty: 1 }], reason: 'Wrong voltage' }), 201));
      returnNote = ask.result;
      expect(ask.types).toEqual(['partner.return']);
      told(ask, 'partner.return', [...CHN_BILLING_EDIT, 'kol.wide']);

      const done = await watch(async () => ok(await api.post(`${V}/partners/returns/${returnNote.id}/decide`).set((await as('support')).auth).send({ accept: true })));
      // The points of the goods credited come back off the distributor's points, and it is told.
      expect(done.types).toEqual(['portal.return', 'portal.rewards']);
      // Buying, not Selling or Stock: the page of a return's answer is the distributor's Buying.
      told(done, 'portal.return', ['distributor']);
      told(done, 'portal.rewards', ['distributor']);

      const shortage = await watch(async () => ok(await api.post(`${V}/partners/returns/${shortageId}/decide`).set((await as('leader')).auth).send({ accept: true })));
      expect(shortage.types).toEqual(['portal.rewards', 'portal.shortage']); // the points of the units credited as short come back off the points too
      told(shortage, 'portal.shortage', ['distributor']);
      told(shortage, 'portal.rewards', ['distributor']);
    });

    it('a login whose permission was taken away just before is not told, and one told before keeps nothing it may no longer read', async () => {
      // Chennai's billing desk again, with one more login whose permission goes between the action and the notice.
      const late = await member('chn.late', ['billing.view', 'billing.create', 'billing.edit'], { branchId: branch.CHN });
      const cur = await effective(late);
      expect((await features(late, cur.filter((p) => p !== 'billing.create'))).status).toBe(200);
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/orders`).set((await as('distributor')).auth).send({ lines: [{ productId: prod['CAM-B2'], qty: 2 }] }), 201));
      told(w, 'partner.order', CHN_BILLING_CREATE.concat('kol.wide'));
      expect(w.of('partner.order').stored).not.toContain('chn.late');
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('payments', () => {
    it('a distributor recording what its dealer paid tells the dealer\'s people who may open Money, not the distributor, nor the company', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/payments`).set((await as('distributor')).auth).send({ buyerId: String(partner.dealer._id), amount: 500, mode: 'UPI', reference: `UPI-PN-${uniq()}` }), 201));
      expect(w.of('portal.payment').stored).toEqual(['dealer', 'dealer.money']);
      told(w, 'portal.payment', ['dealer', 'dealer.money']);
    });

    it('the bell of a login whose role loses Money no longer shows the money notices it was told before', async () => {
      const before = await bell(who['dealer.money']);
      expect(before.items.map((n) => n.type)).toContain('portal.payment');
      expect(before.unread).toBeGreaterThan(0);
      // The dealer's administrator changes the role to Stock only.
      ok(await api.patch(`${V}/portal/team/roles/${who['dealer.money'].roleId}`).set((await as('dealer')).auth).send({ permissions: ['stock.view'] }));
      const after = await bell(who['dealer.money']);
      expect(after.items.map((n) => n.type)).not.toContain('portal.payment');
      expect(after.unread).toBe(0);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('warranty claims', () => {
    let claim;

    it('a dealer\'s claim goes to its distributor\'s people who may open Warranty, and to no one on the company\'s side', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/claims`).set((await as('dealer')).auth).send({ serial: 'DMCB2-0002', problem: 'The picture flickers at night' }), 201));
      claim = w.result;
      expect(w.types).toEqual(['partner.claim']);
      told(w, 'partner.claim', ['distributor', 'dist.tech']);
      expect(linkOf(w, 'partner.claim')).toEqual(['/portal/warranty?tab=claims']);
    });

    it('passed on by the distributor, it reaches the warranty desk of Chennai and the company-wide roles; the dealer hears it was passed on', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/claims/${claim.id}/forward`).set((await as('distributor')).auth).send({ note: 'Checked: the IR board is faulty' })));
      expect(w.types).toEqual(['partner.claim', 'portal.claim']);
      // Those who edit warranty (not the sales roles, the billing roles nor Finance). The Super Admin is also its account manager.
      told(w, 'partner.claim', [...CHN_WARRANTY_EDIT, 'kol.wide']);
      // A link to a page every one of them may open: the warranty desk's own tab of Partners, not the billing tab that needs billing.view.
      expect(linkOf(w, 'partner.claim')).toEqual(['/partners?view=claims']);
      told(w, 'portal.claim', ['dealer']);
    });

    it('the company accepting it tells the dealer and the distributor who may open Warranty, not the roles of Money or Stock', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/partners/claims/${claim.id}/accept`).set((await as('nandhini')).auth).send({})));
      told(w, 'portal.claim', ['dealer', 'dist.tech', 'distributor']);
      const r = await watch(async () => ok(await api.post(`${V}/partners/claims/${claim.id}/resolve`).set((await as('nandhini')).auth).send({ outcome: 'repaired', note: 'New IR board' })));
      told(r, 'portal.claim', ['dealer', 'dist.tech', 'distributor']);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('end customers', () => {
    let asha, balu, sms, billA, billB;

    const signIn = async (phone) => {
      await CustomerCode.updateMany({ tenantId }, { $set: { createdAt: new Date(Date.now() - 120_000) } });
      ok(await api.post(`${V}/my/${slug}/code`).send({ to: phone }));
      const code = /(\d{6}) is your/.exec(sms.at(-1).searchParams.get('message'))[1];
      const s = ok(await api.post(`${V}/my/${slug}/sign-in`).send({ to: phone, code }));
      return bearer(s.token);
    };
    const mine = async (auth) => ok(await api.get(`${V}/my/${slug}/notices`).set(auth));

    it('two customers sign in to the company\'s customer pages; a dealer\'s retail bill warns the Super Admin, and tells only the customer it was made out to', async () => {
      const admin = await as('admin');
      sms = [];
      vi.spyOn(http, 'fetch').mockImplementation(async (url) => { sms.push(new URL(url)); return new Response('{"type":"success"}', { status: 200 }); });
      ok(await api.put(`${V}/settings/customer-pages`).set(admin.auth).send({ enabled: true }));
      ok(await api.put(`${V}/outreach/settings`).set(admin.auth).send({ sms: {
        enabled: true, url: 'https://api.sms-gateway.test/send', method: 'GET', senderId: 'MNGFLO', successText: 'success',
        params: [{ name: 'mobiles', value: '{to}' }, { name: 'message', value: '{message}' }],
      } }));
      asha = await signIn('9811100001');
      balu = await signIn('9811100002');
      expect(await EndCustomer.countDocuments({ tenantId, phone: { $in: ['919811100001', '919811100002'] } })).toBe(2);
      // A customer's token is no staff or partner token: the company's bell is closed to it.
      expect([401, 403]).toContain((await api.get(`${V}/notifications`).set(asha)).status);

      const dealer = await as('dealer');
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/retail`).set(dealer.auth).send({ customer: { name: 'Asha', phone: '+91 98111 00001' }, lines: [{ productId: prod['CAM-B2'], qty: 1, rate: 3400, serials: ['DMCB2-0003'] }], mode: 'UPI' }), 201));
      billA = w.result;
      expect(w.types).toEqual(['partner.retail']);
      told(w, 'partner.retail', ['admin']); // the Super Admin's, not everyone's
      expect((await mine(asha)).map((n) => n.title)).toEqual(['Warranty started on DMCB2-0003']);
      expect(await mine(balu), 'Balu has no bill, so he is told nothing').toEqual([]);

      const w2 = await watch(async () => ok(await api.post(`${V}/portal/trade/retail`).set(dealer.auth).send({ customer: { name: 'Balu', phone: '9811100002' }, lines: [{ productId: prod['CAM-B2'], qty: 1, rate: 3400, serials: ['DMCB2-0004'] }], mode: 'Cash' }), 201));
      billB = w2.result;
      told(w2, 'partner.retail', ['admin']);
      expect((await mine(balu)).map((n) => n.title)).toEqual(['Warranty started on DMCB2-0004']);
      expect((await mine(asha)).map((n) => n.title), 'and Asha is told nothing of Balu\'s bill').toEqual(['Warranty started on DMCB2-0003']);
    }, 120_000);

    it('a service request to the shop tells the shop\'s people who may open Warranty; one to the service team tells the team of the shop\'s branch', async () => {
      // Each registers their unit with its serial and the bill, then asks for service.
      ok(await api.post(`${V}/my/${slug}/products/register`).set(asha).send({ serial: 'DMCB2-0003', billNumber: billA.number }));
      ok(await api.post(`${V}/my/${slug}/products/register`).set(balu).send({ serial: 'DMCB2-0004', billNumber: billB.number }));
      const unitOf = async (auth, serial) => ok(await api.get(`${V}/my/${slug}/products`).set(auth)).find((p) => p.serial === serial).id;
      const contact = (name, phone) => ({ name, phone });

      const toShop = await watch(async () => ok(await api.post(`${V}/my/${slug}/requests`).set(asha).send({ unitId: await unitOf(asha, 'DMCB2-0003'), kind: 'repair', problem: 'The lens does not focus any more', method: 'carry_in', contact: contact('Asha', '9811100001') }), 201));
      expect(toShop.types).toEqual(['portal.customer_request']);
      told(toShop, 'portal.customer_request', ['dealer']);

      const toTeam = await watch(async () => ok(await api.post(`${V}/my/${slug}/requests`).set(balu).send({ unitId: await unitOf(balu, 'DMCB2-0004'), kind: 'replacement', problem: 'Dead on arrival, will not switch on', method: 'pickup', to: 'company', contact: { ...contact('Balu', '9811100002'), address: '12 Lake Road' } }), 201));
      expect(toTeam.types).toEqual(['customer.request']);
      // The people who read service requests in Chennai, where the shop that sold it is held, and the company-wide roles: not Kolkata's, nor HR, nor staff.
      told(toTeam, 'customer.request', CHN_SERVICES_VIEW);

      // Each customer reads only their own notices; what was written about Balu's request is not in Asha's list.
      const titles = async (auth) => (await mine(auth)).map((n) => n.title);
      expect((await titles(asha)).filter((t) => /^Request SR-/.test(t))).toHaveLength(1);
      expect((await titles(balu)).filter((t) => /^Request SR-/.test(t))).toHaveLength(1);
      expect(await titles(asha)).not.toEqual(await titles(balu));
    }, 120_000);
  });

  // ------------------------------------------------------------------------------------------------
  describe('messages between the company and a partner', () => {
    let talk;

    it('a dealer\'s first message reaches the readers of its branch; the reply reaches the dealer\'s people who may open Messages; then only the staff who wrote are told', async () => {
      const dealer = await as('dealer');
      const first = await watch(async () => ok(await api.post(`${V}/portal/messages`).set(dealer.auth).send({ to: { kind: 'company' }, subject: 'Delivery date', text: 'When will my order ship?' }), 201));
      talk = first.result;
      expect(first.types).toEqual(['conversation.message']);
      // Those who read billing in Chennai and the roles that cover every branch; not another branch's readers, nor a login that cannot read billing.
      // Included: the ones who only look, the one who lost create and edit, the one who lost create only, the buyer who reads billing too.
      told(first, 'conversation.message', [...CHN_BILLING_VIEW, 'chn.viewer', 'chn.lost', 'chn.late', 'chn.buyer', 'kol.wide']);

      const reply = await watch(async () => ok(await api.post(`${V}/conversations/${talk.id}/messages`).set((await as('manager')).auth).send({ text: 'It ships on Monday.' })));
      expect(reply.types).toEqual(['portal.message']);
      // The dealer's administrator: the roles of Money only and Stock only may not open Messages.
      told(reply, 'portal.message', ['dealer']);

      const again = await watch(async () => ok(await api.post(`${V}/portal/messages/${talk.id}`).set(dealer.auth).send({ text: 'Thank you.' })));
      told(again, 'conversation.message', ['manager']); // the one who answered, not everyone who reads such conversations
    });

    it('a dealer of another branch is heard by that branch', async () => {
      const kd = await as('kol.dealer');
      const w = await watch(async () => ok(await api.post(`${V}/portal/messages`).set(kd.auth).send({ to: { kind: 'company' }, text: 'Please send the price list.' }), 201));
      told(w, 'conversation.message', [...KOL_BILLING_CREATE, 'kol.wide']);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('dealers a distributor registers and the Super Admin moves', () => {
    let dealerId;

    it('a dealer registered by a distributor is told to the Super Admin alone', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/portal/trade/dealers`).set((await as('distributor')).auth).send({ name: 'Registered Dealer One', phone: '9811100777', login: { name: 'Owner of Registered Dealer One', email: `owner.${uniq()}@partners.test` } }), 201));
      dealerId = w.result.dealer.id;
      expect(w.types).toEqual(['partner']);
      told(w, 'partner', ['admin']);
      expect(linkOf(w, 'partner')).toEqual([`/partners?view=network&partner=${dealerId}`]);
      const token = new URL(w.result.devInviteLink).searchParams.get('token');
      const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: PW }));
      who['reg.dealer'] = { id: String(w.result.login.id), auth: bearer(acc.accessToken) };
      remember(who['reg.dealer'].id, 'reg.dealer');
    });

    it('moving it to the company only tells its old distributor\'s people who may open Selling or Buying, and the dealer itself', async () => {
      const w = await watch(async () => ok(await api.post(`${V}/partners/network/${dealerId}/reassign`).set((await as('admin')).auth).send({ distributorId: null, reason: 'Moved to the company' })));
      expect(w.types).toEqual(['partner']);
      // The distributor's administrator and the person whose role holds selling.view; not money, stock or warranty only, nor the one switched off.
      told(w, 'partner', ['distributor', 'dist.selling', 'reg.dealer']);
    });

    it('a distributor asking to add a customer of the company as its dealer is refused, and the Super Admin alone is told of it', async () => {
      // One of the company's own customers that is not in the network.
      const inNetwork = (await TradePartner.find({ tenantId }).setOptions(X).select('customerId').lean()).map((p) => p.customerId).filter(Boolean);
      const customer = await Customer.findOne({ tenantId, deletedAt: null, phone: /^[6-9]\d{9}$/, _id: { $nin: inNetwork } }).setOptions(X).lean();
      const w = await watch(async () => {
        const r = await api.post(`${V}/portal/trade/dealers`).set((await as('distributor')).auth).send({ name: 'Somebody Else', phone: customer.phone });
        expect(r.status).toBe(409);
        return r;
      });
      expect(w.types).toEqual(['partner']);
      told(w, 'partner', ['admin']);
      expect(linkOf(w, 'partner')).toEqual([`/customers/${customer._id}`]);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('vendors: a purchase order, its answers, its payment', () => {
    let po1, po2, suresh;

    it('a new purchase order reaches the vendor\'s people who may open Orders, and no one else', async () => {
      suresh = await as('suresh');
      const w = await watch(async () => ok(await api.post(`${V}/procure/orders`).set(suresh.auth).send({ vendorId: String(partner.vendor.vendorId), terms: 'advance', items: [{ productId: prod['SMPS-10'], qty: 5, unitPrice: 500, gstRate: 18 }] }), 201));
      po1 = w.result;
      expect((await PurchaseOrder.findOne({ _id: po1.id }).setOptions(X).lean()).branchId?.toString(), 'the order is in the buyer\'s branch (Coimbatore)').toBe(branch.CBE);
      expect(w.types).toEqual(['portal.order']);
      told(w, 'portal.order', ['vendor', 'vend.orders']);
    });

    it('the vendor\'s answer and its dispatch reach the company\'s buyers of that order\'s branch and the company-wide roles; never another branch\'s', async () => {
      const vendor = await as('vendor');
      const a = await watch(async () => ok(await api.post(`${V}/portal/vendor/orders/${po1.id}/accept`).set(vendor.auth)));
      expect(a.types).toEqual(['purchase.order']);
      // The Super Admin, those who hold purchases.edit (Finance, the company-wide role, the buyer of Coimbatore) and whoever made the order:
      // each only if it may read purchase orders and is in the order's branch. Chennai's administrators hold purchases.view and Chennai's buyer
      // holds purchases.edit, but this order is Coimbatore's.
      told(a, 'purchase.order', BUYERS_OF_CBE);

      const d = await watch(async () => ok(await api.post(`${V}/portal/vendor/orders/${po1.id}/dispatch`).set(vendor.auth).send({ carrier: 'VRL Logistics', trackingNo: 'VRL-2701' })));
      expect(d.types).toEqual(['purchase.order']);
      // Everyone of Coimbatore who reads purchasing, and the company-wide roles; not Chennai's administrators.
      told(d, 'purchase.order', BUYERS_OF_CBE);
    });

    it('a courier step reaches the same people when the vendor enters it, and the vendor\'s people who may open Orders when the company does', async () => {
      const shipment = (await PurchaseOrder.findOne({ _id: po1.id }).setOptions(X).lean()).shipments[0]._id;
      const v = await watch(async () => ok(await api.post(`${V}/portal/vendor/orders/${po1.id}/shipments/${shipment}/status`).set((await as('vendor')).auth).send({ status: 'in_transit', note: 'Left the hub' })));
      expect(v.types).toEqual(['purchase.courier']);
      told(v, 'purchase.courier', BUYERS_OF_CBE);
      const c = await watch(async () => ok(await api.post(`${V}/procure/orders/${po1.id}/shipments/${shipment}/status`).set(suresh.auth).send({ status: 'out_for_delivery' })));
      expect(c.types).toEqual(['portal.courier']);
      told(c, 'portal.courier', ['vendor', 'vend.orders']);
    });

    it('a claim the company raises tells the vendor\'s people who may open Claims; the vendor\'s answer reaches the holders of purchases.edit of the claim\'s branch', async () => {
      const vendor = await as('vendor');
      const buyer = who['cbe.buyer'];
      const order = ok(await api.post(`${V}/procure/orders`).set(buyer.auth).send({ vendorId: String(partner.vendor.vendorId), terms: 'advance', items: [{ productId: prod['SMPS-10'], qty: 5, unitPrice: 500, gstRate: 18 }] }), 201);
      ok(await api.post(`${V}/portal/vendor/orders/${order.id}/accept`).set(vendor.auth));
      const lineId = order.items[0].id;
      const sent = ok(await api.post(`${V}/portal/vendor/orders/${order.id}/dispatch`).set(vendor.auth).send({ carrier: 'Road transport', lines: [{ lineId, qty: 5 }] })).shipments[0];
      const got = ok(await api.post(`${V}/procure/orders/${order.id}/receive`).set(buyer.auth).send({ shipmentId: sent.id, items: [{ lineId, qty: 3 }] }));
      const raised = await watch(async () => ok(await api.post(`${V}/procure/claims`).set(buyer.auth).send({ receiptId: got.receipts[0].id, kind: 'shortage', lines: [{ lineId, qty: 2 }], note: 'Two short' }), 201));
      expect(raised.of('portal.claim').stored).toEqual(['vend.claims', 'vendor']);
      expect(raised.of('portal.claim').liveTo).toEqual(['vend.claims', 'vendor']);
      expect(String((await VendorClaim.findOne({ _id: raised.result.id }).setOptions(X).lean()).branchId), 'the claim is in its buyer\'s branch').toBe(branch.CBE);

      const answered = await watch(async () => ok(await api.post(`${V}/portal/vendor/claims/${raised.result.id}/answer`).set(vendor.auth).send({ answer: 'acknowledged', note: 'We will replace them' })));
      expect(answered.types).toEqual(['vendor.claim']);
      // The claim is Coimbatore's (its buyer raised it): its holders of purchases.edit and the company-wide roles; Chennai's buyer is not told.
      told(answered, 'vendor.claim', ['admin', 'cbe.buyer', 'finance', 'kol.wide']);
    }, 120_000);

    it('the vendor declining a second order reaches the same people; paying a vendor tells its people who may open Money', async () => {
      po2 = ok(await api.post(`${V}/procure/orders`).set(suresh.auth).send({ vendorId: String(partner.vendor.vendorId), terms: 'advance', items: [{ productId: prod['DVR-4'], qty: 1, unitPrice: 3000, gstRate: 18 }] }), 201);
      const w = await watch(async () => ok(await api.post(`${V}/portal/vendor/orders/${po2.id}/decline`).set((await as('vendor')).auth).send({ reason: 'Out of stock' })));
      expect(w.types).toEqual(['purchase.order']);
      told(w, 'purchase.order', BUYERS_OF_CBE);

      const p = await watch(async () => ok(await api.post(`${V}/procure/orders/${po1.id}/pay`).set((await as('finance')).auth).send({ amount: 100, mode: 'UPI', reference: `UTR-PN-${uniq()}` }), 201));
      told(p, 'portal.payment', ['vendor', 'vend.money']);

      // Cancelling an order tells the vendor again: Orders, not Money.
      const po3 = ok(await api.post(`${V}/procure/orders`).set(suresh.auth).send({ vendorId: String(partner.vendor.vendorId), terms: 'advance', items: [{ productId: prod['CAM-B2'], qty: 1, unitPrice: 2000, gstRate: 18 }] }), 201);
      const c = await watch(async () => ok(await api.post(`${V}/procure/orders/${po3.id}/cancel`).set((await as('admin')).auth), 200));
      told(c, 'portal.order', ['vendor', 'vend.orders']);
    });
  });

  // ------------------------------------------------------------------------------------------------
  describe('what a count says, a partner that is switched off, and the bell of each login', () => {
    it('"told" counts the logins that were told, not the logins looked at', async () => {
      // The distributor has six logins: its administrator, four with a role of one area each and one switched off.
      const pay = { type: 'portal.payment', title: 'Count me', link: '/portal/money' };
      let n;
      const w = await watch(async () => { n = await tellPartner(tenantId, { _id: partner.distributor._id }, pay); });
      expect(n).toBe(2);
      told(w, 'portal.payment', ['dist.money', 'distributor']);
      // Staff: the count is the rows stored. Kolkata's billing desk for the Kolkata dealer, the roles that cover every branch, and the dealer's
      // account manager, who may only create invoices but may read what the dealer asks for (the type lets a reader of billing hear of it).
      let m;
      const s = await watch(async () => { m = await tellStaff(tenantId, 'billing.edit', { type: 'partner.return', title: 'Count me too', link: '/billing?tab=partners&view=returns' }, { about: partner.kolDealer._id }); });
      expect(m).toBe(s.of('partner.return').rows.length);
      told(s, 'partner.return', ['admin', 'finance', 'admin.kolkata', 'salesadmin.kolkata', 'kol.wide', 'kolkata.sales1']);
    });

    it('a payment reminder and the month-end ledger go to the buyer\'s people who may open Money, and the Super Admin hears of the ledgers once', async () => {
      const dues = await watch(async () => remindDues({ tenantId, now: new Date(Date.now() + 40 * 864e5) }));
      const due = dues.of('portal.payment_due').stored;
      expect(due, 'the dealer\'s bill from its distributor is overdue').toContain('dealer');
      // Money only: not the roles of another area (a dealer's money role was changed to Stock above), nor the login switched off, nor the seller's people.
      for (const name of ['dealer.money', 'dealer.stock', 'dist.selling', 'dist.stock', 'dist.tech', 'dist.off']) expect(due, name).not.toContain(name);
      expect(due.includes('dist.money'), 'the distributor\'s people who may open Money are told together').toBe(due.includes('distributor'));
      expect(dues.of('portal.payment_due').liveTo).toEqual(due);
      expect(dues.of('portal.payment_due').pushTo).toEqual(due);
      expect(linkOf(dues, 'portal.payment_due')).toEqual(['/portal/money']);

      // A day of the month after this one: the ledger that is told is the one of this month, whatever the day the test runs on.
      const today = new Date();
      const ledger = await watch(async () => tellMonthEnd({ tenantId, now: new Date(today.getFullYear(), today.getMonth() + 1, 2, 12) }));
      expect(ledger.types).toEqual(['partner.ledger', 'portal.ledger']);
      told(ledger, 'partner.ledger', ['admin']);
      const ledgers = ledger.of('portal.ledger').stored;
      expect(ledgers, 'the distributor has billed and paid entries this month').toContain('distributor');
      for (const name of ledgers) expect(['distributor', 'dist.money', 'vendor', 'vend.money'], name).toContain(name);
      expect(ledgers.includes('dist.money')).toBe(ledgers.includes('distributor'));
      expect(ledgers.includes('vend.money')).toBe(ledgers.includes('vendor'));
      expect(ledger.of('portal.ledger').liveTo).toEqual(ledgers);
      expect(ledger.of('portal.ledger').pushTo).toEqual(ledgers);
    });

    it('a partner that is switched off is told nothing, and the Super Admin\'s own notices do not depend on a name', async () => {
      ok(await api.patch(`${V}/partners/network/${partner.kolDealer._id}`).set((await as('admin')).auth).send({ status: 'disabled' }));
      let n;
      const w = await watch(async () => { n = await tellPartner(tenantId, { _id: partner.kolDealer._id }, { type: 'portal.sale', title: 'Should reach nobody', link: '/portal/buying' }); });
      expect(n).toBe(0);
      expect(w.rows).toEqual([]);
      const t = await watch(async () => { await tellSuperAdmins(tenantId, { type: 'partner', title: 'Only the Super Admin', link: '/partners?view=network' }); });
      told(t, 'partner', ['admin']);
    });

    it('every login\'s bell holds only what is for its kind: a partner\'s, portal notices; staff, nothing meant for a partner\'s portal', async () => {
      for (const name of ['vendor', 'distributor', 'dealer', 'dist.selling', 'dist.stock', 'dist.tech', 'vend.orders', 'reg.dealer']) {
        const b = await bell(await (who[name] || as(name)));
        for (const n of b.items) expect(staffOnly(n.type), `${n.type} is in the bell of ${name}`).toBe(false);
      }
      for (const name of ['admin', 'manager', 'sales', 'tech', 'hr', 'finance', 'staff', 'support']) {
        const b = await bell(await as(name));
        for (const n of b.items) expect(n.type.startsWith('portal.'), `${n.type} is in the bell of ${name}`).toBe(false);
      }
      // A login with a role of one area sees only the types of its areas.
      const stock = await bell(who['dist.stock']);
      for (const n of stock.items) expect(['portal.sale', 'portal.dispatch', 'portal.courier', 'portal.received']).toContain(n.type);
      const tech = await bell(who['dist.tech']);
      for (const n of tech.items) expect(['partner.claim', 'portal.claim', 'portal.warranty']).toContain(n.type);
    });
  });
});
