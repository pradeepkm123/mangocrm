import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { TradeTransfer, TradePayment, TradeOrder, RetailSale, StockBalance, SerialUnit, WarrantyClaim } from '../src/modules/partners/model.js';

/**
 * The Super Admin dashboard's partner network figures (docs/CHANNEL_NETWORK_PLAN.md, phase D): each
 * is worked out from the records, only while every branch is viewed, and only with the permission of
 * the page it opens.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY);
const ymd = (d) => d.toISOString().slice(0, 10);
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

describe('dashboard: the partner network', () => {
  let org, tenantId, finance, branchAdmin, technician, dist, d1, d2, cd, c2, vendor, D;
  // The last 30 days, so nothing depends on where today falls in the month.
  const RANGE = `range=custom&from=${ymd(ago(30))}&to=${ymd(new Date(Date.now() + DAY))}`;
  const dash = async (auth, extra = {}) => api.get(`${V}/partners/dashboard?${RANGE}`).set({ ...auth, ...extra });

  beforeAll(async () => {
    org = await newOrg('Network dash');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    finance = await addMember(org, 'finance');
    technician = await addMember(org, 'technician');
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201);
    branchAdmin = await addMember(org, 'branch_admin', { branchId: branch.id });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    cd = await customer('Dash Distributor', '9840090001');
    const c1 = await customer('Dash Dealer One', '9840090002');
    c2 = await customer('Dash Dealer Two', '9840090003');
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 30 }), 201);
    const add = ok(await api.post(`${V}/partners/network/${dist.id}/logins`).set(org.auth).send({ name: 'Dash Dist', email: `dash.dist.${Date.now()}@example.com` }), 201);
    D = bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Dash Vendor' }), 201);
  });

  it('counts the network, its sales, what is owed both ways, stock, claims and payments to check', async () => {
    const productId = new mongoose.Types.ObjectId();
    const line = (qty) => ({ productId, name: 'Dome camera', qty, rate: 100000, gstRate: 0 });
    // The company's sales into the network: one packed for the distributor, one received by a dealer,
    // one before the range and one cancelled (neither counted).
    await TradeTransfer.create([
      { tenantId, key: 'dash-1', number: 'S-1', sellerId: null, buyerId: dist.id, lines: [line(5)], totals: { grandTotal: 500000 }, date: new Date(), state: 'packed' },
      { tenantId, key: 'dash-2', number: 'S-2', sellerId: null, buyerId: d2.id, lines: [line(2)], totals: { grandTotal: 200000 }, date: new Date(), state: 'received' },
      { tenantId, key: 'dash-3', number: 'S-3', sellerId: null, buyerId: dist.id, lines: [line(9)], totals: { grandTotal: 900000 }, date: ago(60), state: 'received' },
      { tenantId, key: 'dash-4', number: 'S-4', sellerId: null, buyerId: dist.id, lines: [line(1)], totals: { grandTotal: 100000 }, date: new Date(), state: 'cancelled' },
    ]);
    // The distributor's sales to its dealer: an overdue one from before the range, part paid, and a new one; an advance of ₹300.
    await TradeTransfer.create([
      { tenantId, key: 'dash-5', number: 'D-1', sellerId: dist.id, buyerId: d1.id, lines: [line(3)], totals: { grandTotal: 300000 }, paid: 50000, date: ago(40), dueDate: ago(10), state: 'received' },
      { tenantId, key: 'dash-6', number: 'D-2', sellerId: dist.id, buyerId: d1.id, lines: [line(1)], totals: { grandTotal: 60000 }, date: new Date(), dueDate: new Date(Date.now() + 30 * DAY), state: 'received' },
      // No due date: owed, never overdue.
      { tenantId, key: 'dash-7', number: 'D-3', sellerId: dist.id, buyerId: d1.id, lines: [line(1)], totals: { grandTotal: 40000 }, date: new Date(), state: 'received' },
    ]);
    await TradePayment.create({ tenantId, sellerId: dist.id, buyerId: d1.id, amount: 30000, unallocated: 30000, mode: 'UPI' });
    await RetailSale.create({ tenantId, number: 'RS-1', dealerId: d1.id, date: new Date(), customer: { name: 'Walk-in' }, lines: [{ productId, name: 'Dome camera', qty: 3, rate: 30000, gstRate: 0 }], totals: { grandTotal: 90000 } });
    await TradeOrder.create({ tenantId, number: 'TO-1', buyerId: d2.id, sellerId: null, lines: [{ productId, name: 'Dome camera', qty: 1 }], state: 'sent' });

    // What partners owe the company: an overdue invoice to the distributor, one not yet due to a dealer.
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cd.id, date: ago(10).toISOString(), dueDate: ago(3).toISOString(), items: [{ name: 'Camera', qty: 1, unitPrice: 4000, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c2.id, date: ago(2).toISOString(), dueDate: new Date(Date.now() + 20 * DAY).toISOString(), items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    // A customer outside the network pays by UPI without proof: its payment check waits for Finance.
    const walk = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dash Walk-in', phone: '9840090009' }), 201);
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: walk.id, items: [{ name: 'Cable', qty: 1, unitPrice: 500, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/billing/customers/${walk.id}/receive`).set(org.auth).send({ amount: 500, mode: 'UPI', reference: '412356789012' }), 201);

    // What the company owes its vendor: an overdue bill and one not due; an open order the vendor has not answered.
    ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, date: ago(5).toISOString(), dueDate: ago(2).toISOString(), items: [{ name: 'Lot', qty: 1, unitPrice: 2000, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, items: [{ name: 'Lot', qty: 1, unitPrice: 500, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ name: 'Dome Camera', qty: 2, unitPrice: 750, gstRate: 0 }] }), 201);

    // Stock: the company's own, the partners', a unit on its way and one held after inspection.
    ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dash DVR', sku: 'DASH-DVR', price: 100, gstRate: 0, trackStock: true, openingStock: 7 }), 201);
    await StockBalance.create([{ tenantId, partnerId: dist.id, productId, onHand: 10 }, { tenantId, partnerId: d1.id, productId, onHand: 4 }]);
    await SerialUnit.create([{ tenantId, serial: 'DASH-1', status: 'in_transit', toId: dist.id }, { tenantId, serial: 'DASH-2', status: 'quarantined' }]);
    // Claims: one with the distributor, one with the company raised six days ago, one closed in the range.
    const unitId = new mongoose.Types.ObjectId();
    const [, withUs] = await WarrantyClaim.create([
      { tenantId, number: 'WC-1', unitId, serial: 'X-1', partnerId: d1.id, supplierId: dist.id, withId: dist.id, problem: 'No video', state: 'raised' },
      { tenantId, number: 'WC-2', unitId, serial: 'X-2', partnerId: d2.id, withId: null, problem: 'No power', state: 'accepted' },
      { tenantId, number: 'WC-3', unitId, serial: 'X-3', partnerId: d2.id, withId: null, problem: 'Lens', state: 'resolved', outcome: 'repaired', closedAt: new Date() },
    ]);
    // createdAt is immutable to Mongoose, so the claim is aged on the collection itself.
    await WarrantyClaim.collection.updateOne({ tenantId, _id: withUs._id }, { $set: { createdAt: ago(6) } });

    const d = ok(await dash(org.auth));
    expect(d.allBranches).toBe(true);
    expect(d.partners).toMatchObject({
      vendors: { active: 0 },
      distributors: { active: 1, disabled: 0, added: 1 },
      dealers: { active: 2, withoutDistributor: 1, added: 2, addedByDistributors: 0 },
    });
    expect(d.sales).toEqual({
      toNetwork: { amount: 700000, n: 2, distributors: { v: 500000, n: 1 }, dealers: { v: 200000, n: 1 } },
      distributorsToDealers: { amount: 100000, n: 2 },
      retail: { amount: 90000, n: 1, units: 3 },
      waiting: { orders: 1, returns: 0, shortages: 0, toDispatch: 1, onTheWay: 0 },
    });
    // Owed by dealers to the distributor: ₹2,500 (overdue) + ₹600 + ₹400 (no due date: not overdue), less the ₹300 advance.
    expect(d.receivables).toEqual({ total: 500000, distributors: 400000, dealers: 100000, overdue: 400000, overdueInvoices: 1, dealersOweDistributors: 320000, dealersOverdueToDistributors: 250000 });
    expect(d.purchases).toEqual({ billed: 250000, bills: 2, payable: 250000, overdue: 200000, overdueBills: 1, openOrders: { n: 1, amount: 150000, waitingVendor: 1, dispatched: 0 } });
    expect(d.stock).toEqual({ company: 7, products: 1, distributors: 10, dealers: 4, inTransit: 1, onHold: 1 });
    expect(d.claims).toEqual({ open: 2, withUs: 1, withDistributors: 1, oldestDays: 6, raised: 3, closed: 1 });
    expect(d.checks.waiting + d.checks.flagged).toBe(1);
    expect(d.trend).toHaveLength(12);
    expect(d.trend.reduce((a, m) => a + m.sales, 0)).toBe(550000);
    expect(d.trend.reduce((a, m) => a + m.purchases, 0)).toBe(250000);
  });

  it('only with every branch in view, only with each page’s permission, never to a portal login', async () => {
    // One branch open (the switcher), or a person held to a branch: no network figures.
    const branch = ok(await api.get(`${V}/branches`).set(org.auth)).find((b) => b.name === 'North');
    expect(ok(await dash(org.auth, { 'X-Branch': branch.id }))).toEqual({ range: expect.any(Object), allBranches: false });
    expect(ok(await dash(branchAdmin.auth)).allBranches).toBe(false);
    // Finance (every branch) sees the money figures its pages show.
    const f = ok(await dash(finance.auth));
    expect(f.allBranches).toBe(true);
    expect(f).toHaveProperty('receivables');
    expect(f).toHaveProperty('purchases');
    expect(f).toHaveProperty('checks');
    // No permission behind any figure, or a partner's login: refused.
    expect((await dash(technician.auth)).status).toBe(403);
    expect((await dash(D)).status).toBe(403);
  });
});
