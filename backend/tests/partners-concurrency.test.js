import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { TradePartner, TradeTransfer, StockBalance, SerialUnit, RetailSale, ReturnNote, WarrantyClaim } from '../src/modules/partners/model.js';
import { WarrantyCase } from '../src/modules/serviceops/model.js';
import { tenantStore } from '../src/utils/tenantContext.js';

/**
 * The partner network under requests sent at the same moment (a double click, a retry, a script):
 * a shipment is received, dispatched or cancelled once, stock and credit are taken once, a serial
 * number is sold once, a return or a claim is decided once. Found by the phase 8 security review.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
/** n copies of one request, all sent before any is answered. */
const fire = (n, fn) => Promise.all(Array.from({ length: n }, () => fn()));
const statuses = (rs) => rs.map((r) => r.status).sort();

async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, email, auth: bearer(acc.accessToken) };
}

describe('partner network: requests at the same moment', () => {
  let org, tenantId, cam, cable, cable2, cable3, dist, d1, d2, D, R1;
  const stock = (pid, productId) => StockBalance.findOne({ tenantId, partnerId: pid, productId }).select('onHand reserved incoming').lean();
  /** The company sends goods to a partner, and the partner receives them. */
  const supply = async (to, login, lines) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: to.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  /** The distributor sells to a dealer, dispatches and the dealer receives. */
  const resell = async (dealer, login, lines) => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };

  beforeAll(async () => {
    org = await newOrg('Concurrency');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, ...body }), 201);
    cam = await product({ name: 'Camera', sku: 'CC-CAM', price: 2000, openingStock: 40, brand: 'Brand X', category: 'Cameras' });
    cable = await product({ name: 'Cable roll', sku: 'CC-CBL', price: 300, openingStock: 200 });
    cable2 = await product({ name: 'Cable roll 2', sku: 'CC-CBL2', price: 300, openingStock: 200 });
    cable3 = await product({ name: 'Cable roll 3', sku: 'CC-CBL3', price: 300, openingStock: 200 });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Distributor A', '9840091001'), await customer('Dealer 1', '9840091002'), await customer('Dealer 2', '9840091003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    // Dealer 2 may owe the distributor ₹10,000 at most.
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d2.id, creditDays: 15, creditLimit: 10000, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Distributor person');
    R1 = await tradeLogin(org, d1.id, 'Dealer one person');
  });

  it('a shipment is dispatched once and received once', async () => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cable.id, qty: 10 }] }), 201);
    expect(statuses(await fire(3, () => api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({})))).toEqual([200, 409, 409]);
    expect(await stock(dist.id, cable.id)).toMatchObject({ incoming: 10, onHand: 0 });
    expect(statuses(await fire(3, () => api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({})))).toEqual([200, 409, 409]);
    expect(await stock(dist.id, cable.id)).toMatchObject({ incoming: 0, onHand: 10 });
  });

  it('a sale is cancelled once: its reserved stock comes back once', async () => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cable.id, qty: 3, rate: 400 }] }), 201);
    expect(await stock(dist.id, cable.id)).toMatchObject({ onHand: 10, reserved: 3 });
    expect(statuses(await fire(3, () => api.post(`${V}/portal/trade/sales/${s.id}/cancel`).set(D.auth).send({})))).toEqual([200, 409, 409]);
    expect(await stock(dist.id, cable.id)).toMatchObject({ onHand: 10, reserved: 0 });
  });

  it('stock is sold once: three sales of 8 against 10 in stock, one goes through', async () => {
    await supply(dist, D, [{ productId: cable2.id, qty: 10 }]);
    const rs = await fire(3, () => api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cable2.id, qty: 8, rate: 400 }] }));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    // The others are refused: by the early stock check (400), or by the one inside the transaction (409).
    expect(rs.filter((r) => r.status !== 201).every((r) => [400, 409].includes(r.status))).toBe(true);
    expect(await stock(dist.id, cable2.id)).toMatchObject({ onHand: 10, reserved: 8 });
  });

  it('credit is given once: sales at the same moment cannot pass the dealer’s limit together', async () => {
    await supply(dist, D, [{ productId: cable3.id, qty: 30 }]);
    // ₹4,000 + 18% GST = ₹4,720 each: two fit in ₹10,000, the third does not.
    const rs = await fire(3, () => api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d2.id, lines: [{ productId: cable3.id, qty: 10, rate: 400 }] }));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(2);
    const refused = rs.find((r) => r.status !== 201);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('CREDIT_LIMIT');
    expect(await stock(dist.id, cable3.id)).toMatchObject({ reserved: 20 });
  });

  it('a serial number goes on one sale only, and is sold at retail once', async () => {
    await supply(dist, D, [{ productId: cam.id, qty: 1, serials: ['CC-0001'] }]);
    const rs = await fire(2, () => api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['CC-0001'] }] }));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    const s = rs.find((r) => r.status === 201).body.data;
    expect(await SerialUnit.findOne({ tenantId, serial: 'CC-0001' }).lean()).toMatchObject({ heldBy: new mongoose.Types.ObjectId(s.id) });
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(R1.auth).send({}));
    expect(await SerialUnit.findOne({ tenantId, serial: 'CC-0001' }).lean()).toMatchObject({ heldBy: null, status: 'in_stock' });
    const bills = await fire(2, () => api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: `Customer ${Math.random()}` }, lines: [{ productId: cam.id, qty: 1, rate: 3000, serials: ['CC-0001'] }] }));
    expect(bills.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await RetailSale.countDocuments({ tenantId, 'lines.serials': 'CC-0001' })).toBe(1);
    expect(await stock(d1.id, cam.id)).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('a cancelled sale lets its serial numbers go', async () => {
    await supply(dist, D, [{ productId: cam.id, qty: 1, serials: ['CC-0002'] }]);
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['CC-0002'] }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/cancel`).set(D.auth).send({}));
    expect(await SerialUnit.findOne({ tenantId, serial: 'CC-0002' }).lean()).toMatchObject({ heldBy: null, status: 'in_stock' });
    ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['CC-0002'] }] }), 201);
  });

  it('a return is asked for once over what was received, and credited once', async () => {
    const s = await resell(d1, R1, [{ productId: cable.id, qty: 4, rate: 400 }]);
    const asks = await fire(3, () => api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: s.id, lines: [{ productId: cable.id, qty: 4 }], reason: 'Damaged' }));
    expect(asks.filter((r) => r.status === 201)).toHaveLength(1);
    const ret = asks.find((r) => r.status === 201).body.data;
    expect(statuses(await fire(3, () => api.post(`${V}/portal/trade/returns/${ret.id}/decide`).set(D.auth).send({ accept: true })))).toEqual([200, 409, 409]);
    expect(await stock(d1.id, cable.id)).toMatchObject({ onHand: 0 });
    const t = await TradeTransfer.findOne({ tenantId, _id: s.id }).lean();
    expect(t.credited).toBe(t.totals.grandTotal);
    expect(await ReturnNote.countDocuments({ tenantId, transferId: s.id })).toBe(1);
  });

  it('a return to the company is credited once: one credit note', async () => {
    const s = await supply(d1, R1, [{ productId: cable.id, qty: 10 }]);
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: s.id, lines: [{ productId: cable.id, qty: 2 }], reason: 'Damaged' }), 201);
    expect(statuses(await fire(3, () => api.post(`${V}/partners/returns/${ret.id}/decide`).set(org.auth).send({ accept: true })))).toEqual([200, 409, 409]);
    expect(await BillingDoc.countDocuments({ tenantId, type: 'credit_note', againstDocId: s.invoice.id })).toBe(1);
    expect(await stock(d1.id, cable.id)).toMatchObject({ onHand: 8 });
  });

  it('a retail bill is not dated ahead, and a warranty never starts before the dealer had the unit', async () => {
    ok(await api.put(`${V}/partners/policies`).set(org.auth).send({ scope: 'product', value: cam.id, months: 12, graceMonths: 0, startRule: 'sale_only', replacement: 'remaining' }));
    await supply(d1, R1, [{ productId: cam.id, qty: 1, serials: ['CC-0101'] }]);
    const ahead = await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ date: '2036-01-01', customer: { name: 'Customer A' }, lines: [{ productId: cam.id, qty: 1, rate: 3000, serials: ['CC-0101'] }] });
    expect(ahead.status).toBe(400);
    // Backdated to before it arrived: the bill keeps its date, the warranty starts on receipt.
    const back = ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ date: new Date(Date.now() - 400 * DAY).toISOString(), customer: { name: 'Customer A' }, lines: [{ productId: cam.id, qty: 1, rate: 3000, serials: ['CC-0101'] }] }), 201);
    expect(back.warranties[0]).toMatchObject({ state: 'active' });
    const u = await SerialUnit.findOne({ tenantId, serial: 'CC-0101' }).lean();
    expect(new Date(u.warranty.startedAt).getTime()).toBe(new Date(u.receivedAt).getTime());
  });

  it('claims: raised once per unit, accepted once, and the end customer stays the dealer’s', async () => {
    // Through the distributor: the distributor decides it, without seeing the dealer's customer.
    await supply(dist, D, [{ productId: cam.id, qty: 1, serials: ['CC-0201'] }]);
    await resell(d1, R1, [{ productId: cam.id, qty: 1, rate: 2500, serials: ['CC-0201'] }]);
    ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Customer B', phone: '9800000201' }, lines: [{ productId: cam.id, qty: 1, rate: 3000, serials: ['CC-0201'] }] }), 201);
    const raised = await fire(3, () => api.post(`${V}/portal/trade/claims`).set(R1.auth).send({ serial: 'CC-0201', problem: 'No picture at night' }));
    expect(raised.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await WarrantyClaim.countDocuments({ tenantId, serial: 'CC-0201' })).toBe(1);
    const mine = ok(await api.get(`${V}/portal/trade/claims`).set(R1.auth));
    expect(mine.items.find((c) => c.serial === 'CC-0201').customer).toMatchObject({ name: 'Customer B' });
    const toMe = ok(await api.get(`${V}/portal/trade/claims?side=to_me`).set(D.auth));
    expect(toMe.items.find((c) => c.serial === 'CC-0201').customer).toBeNull();

    // Straight to the company: accepted once, into one warranty case.
    await supply(d1, R1, [{ productId: cam.id, qty: 1, serials: ['CC-0202'] }]);
    const claim = ok(await api.post(`${V}/portal/trade/claims`).set(R1.auth).send({ serial: 'CC-0202', problem: 'Lens cracked' }), 201);
    expect(statuses(await fire(3, () => api.post(`${V}/partners/claims/${claim.id}/accept`).set(org.auth).send({})))).toEqual([200, 409, 409]);
    expect(await WarrantyCase.countDocuments({ tenantId, serial: 'CC-0202' })).toBe(1);
    expect(statuses(await fire(2, () => api.post(`${V}/partners/claims/${claim.id}/resolve`).set(org.auth).send({ outcome: 'repaired' })))).toEqual([200, 409]);
  });

  it('the guard: a partner’s update never moves a record to someone else', async () => {
    const tp = await TradePartner.findOne({ tenantId, _id: d1.id }).lean();
    const dealer = { id: tp._id, kind: 'dealer', vendorId: null, customerId: tp.customerId, userId: R1.id };
    await tenantStore.run({ tenantId, partner: dealer }, async () => {
      await expect(StockBalance.updateOne({ partnerId: d1.id, productId: cam.id }, { $set: { partnerId: d2.id } })).rejects.toMatchObject({ status: 403 });
      await expect(SerialUnit.updateOne({ serial: 'CC-0202' }, { ownerId: d2.id })).rejects.toMatchObject({ status: 403 });
      await expect(TradeTransfer.replaceOne({ buyerId: d1.id }, { number: 'X' })).rejects.toMatchObject({ status: 403 });
    });
  });
});
