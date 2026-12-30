import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, AuditLog } from '../src/models/index.js';
import { SerialUnit, SerialEvent, TradeTransfer, WarrantyClaim } from '../src/modules/partners/model.js';
import { Contact } from '../src/modules/outreach/model.js';
import { activateDue } from '../src/modules/partners/warranty.js';
import { addMonths, warrantyState } from '../src/modules/partners/common.js';

useTestApp();

/**
 * Phase I1: the brief's warranty rule (12.2): the warranty starts a fixed number of months after the
 * dealer's purchase, whatever the retail sale date, with its dates known in advance (12.3).
 */
const V = '/api/v1';
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY);
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const sameDay = (a, b) => expect(new Date(a).toISOString().slice(0, 10)).toBe(new Date(b).toISOString().slice(0, 10));

async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, email, auth: bearer(acc.accessToken) };
}

describe('the 4-month rule: warranty from the dealer’s purchase', () => {
  let org, tenantId, finance, cam, dist, d1, d2, D, R1, R2;
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const policy = { scope: 'default', months: 24, graceMonths: 4, startRule: 'dealer_purchase', replacement: 'remaining' };

  beforeAll(async () => {
    org = await newOrg('Warranty rule');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    finance = await addMember(org, 'finance');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'WR-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 30, brand: 'Brand X', category: 'Cameras' }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('WR Distributor', '9840091001'), await customer('WR Dealer 1', '9840091002'), await customer('WR Dealer 2', '9840091003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 30, creditLimit: 500000, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Person at WR Distributor');
    R1 = await tradeLogin(org, d1.id, 'Person at WR Dealer 1');
    R2 = await tradeLogin(org, d2.id, 'Person at WR Dealer 2');
  });

  /** The company sells serials to a partner, dispatches and the partner receives them. */
  const companySale = async (buyer, who, serials) => {
    const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines: [{ productId: cam.id, qty: serials.length, serials }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(who.auth).send({}));
    return t;
  };
  /** The distributor sells to its dealer on a date, dispatches and the dealer receives. */
  const distSale = async (serials, date) => {
    const t = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, date: date.toISOString(), lines: [{ productId: cam.id, qty: serials.length, rate: 2500, serials }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${t.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(R1.auth).send({}));
    return t;
  };

  it('only the Super Admin chooses the rule; Option A stays the default until then', async () => {
    const before = ok(await api.get(`${V}/partners/policies`).set(org.auth));
    expect(before.default).toMatchObject({ startRule: 'sale_or_grace', builtIn: true });
    expect((await api.put(`${V}/partners/policies`).set(finance.auth).send(policy)).status).toBe(403);
    expect((await api.put(`${V}/partners/policies`).set(org.auth).send({ ...policy, startRule: 'whenever' })).status).toBe(422);
    expect(ok(await api.put(`${V}/partners/policies`).set(org.auth).send(policy))).toMatchObject({ startRule: 'dealer_purchase', graceMonths: 4, months: 24 });
    const log = await AuditLog.findOne({ tenantId, action: 'warranty.policy' }).sort({ createdAt: -1 }).lean();
    expect(log.summary).toBe('Warranty for Company default: 24 months, 4 months after the dealer\'s purchase, whatever the sale date');
  });

  it('a dealer buying from the company: the start and the end are known on the day it receives the unit', async () => {
    const t = await companySale(d2, R2, ['WR-0001', 'WR-0002']);
    const u = await unit('WR-0001');
    const date = (await TradeTransfer.findOne({ tenantId, _id: t.id }).lean()).date;
    expect(u.warranty).toMatchObject({ startRule: 'dealer_purchase', graceMonths: 4, startedAt: null });
    expect(new Date(u.warranty.graceEndsAt).getTime()).toBe(addMonths(date, 4).getTime());

    const seen = ok(await api.get(`${V}/portal/trade/serials/WR-0001`).set(R2.auth));
    expect(seen.warranty).toMatchObject({ state: 'scheduled', rule: 'dealer_purchase', months: 24, eligible: true });
    sameDay(seen.warranty.graceEndsAt, addMonths(date, 4));
    sameDay(seen.warranty.endsAt, addMonths(addMonths(date, 4), 24));
    expect(seen.warranty.graceDaysLeft).toBeGreaterThan(115);
    expect(seen.warranty.graceDaysLeft).toBeLessThan(125);
    // Staff see the same facts.
    expect(ok(await api.get(`${V}/partners/serials/WR-0001`).set(org.auth)).warranty).toMatchObject({ state: 'scheduled', endsAt: seen.warranty.endsAt });
    // A distributor has no countdown: it is a dealer's purchase that counts.
    await companySale(dist, D, ['WR-0101', 'WR-0102', 'WR-0103', 'WR-0104']);
    expect((await unit('WR-0101')).warranty).toMatchObject({ startRule: 'dealer_purchase', graceEndsAt: null });
    expect(ok(await api.get(`${V}/portal/trade/serials/WR-0101`).set(D.auth)).warranty).toMatchObject({ state: 'not_started', eligible: true });
  });

  it('a sale to an end customer before then does not move the start', async () => {
    const sale = ok(await api.post(`${V}/portal/trade/retail`).set(R2.auth).send({
      customer: { name: 'Early Buyer', phone: '9800091001' }, mode: 'Cash', lines: [{ productId: cam.id, qty: 1, rate: 3200, serials: ['WR-0001'] }],
    }), 201);
    expect(sale.warranties[0]).toMatchObject({ serial: 'WR-0001', state: 'scheduled' });
    const u = await unit('WR-0001');
    expect(u).toMatchObject({ status: 'sold', warranty: { startedAt: null, startedBy: null } });
    expect(await SerialEvent.exists({ tenantId, serial: 'WR-0001', kind: 'warranty_started' })).toBeFalsy();
    // The customer list knows its end already.
    ok(await api.post(`${V}/outreach/contacts/refresh`).set(org.auth));
    const c = await Contact.findOne({ tenantId, 'products.serial': 'WR-0001' }).lean();
    sameDay(c.products.find((p) => p.serial === 'WR-0001').warrantyEndsAt, addMonths(u.warranty.graceEndsAt, 24));
  });

  it('the daily job starts it on its day, sold or still in stock, once, and tells the dealer', async () => {
    const day = ago(1);
    await SerialUnit.updateMany({ tenantId, serial: { $in: ['WR-0001', 'WR-0002'] } }, { $set: { 'warranty.graceEndsAt': day } });
    expect(await activateDue({ tenantId })).toEqual({ started: 2 });
    for (const serial of ['WR-0001', 'WR-0002']) {
      const u = await unit(serial);
      expect(u.warranty).toMatchObject({ startedBy: 'grace' });
      expect(new Date(u.warranty.startedAt).getTime()).toBe(day.getTime());
      expect(new Date(u.warranty.endsAt).getTime()).toBe(addMonths(day, 24).getTime());
    }
    expect((await unit('WR-0001')).status).toBe('sold');
    expect(await SerialEvent.findOne({ tenantId, serial: 'WR-0001', kind: 'warranty_auto' }).lean()).toMatchObject({ note: '4 months after the dealer\'s purchase ended' });
    const n = await Notification.findOne({ tenantId, userId: R2.id, type: 'portal.warranty' }).lean();
    expect(n).toMatchObject({ title: 'Warranty started on 2 units' });
    expect(n.body).toContain('1 of them already sold');
    expect(await activateDue({ tenantId })).toEqual({ started: 0 });
    const seen = ok(await api.get(`${V}/portal/trade/serials/WR-0001`).set(R2.auth)).warranty;
    expect(seen).toMatchObject({ state: 'active', startedBy: 'grace', eligible: true });
    expect(seen.daysLeft).toBeGreaterThan(720);
  });

  it('a purchase dated more than the months back starts at once on its day; a sale after that leaves it as it is', async () => {
    const date = ago(150);
    const t = await distSale(['WR-0101'], date);
    const stored = (await TradeTransfer.findOne({ tenantId, _id: t.id }).lean()).date;
    const u = await unit('WR-0101');
    expect(u.warranty).toMatchObject({ startedBy: 'grace' });
    expect(new Date(u.warranty.startedAt).getTime()).toBe(addMonths(stored, 4).getTime());
    expect(await SerialEvent.findOne({ tenantId, serial: 'WR-0101', kind: 'warranty_auto' }).lean()).toMatchObject({ note: '4 months after the dealer\'s purchase' });
    const sale = ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({
      customer: { name: 'Late Buyer', phone: '9800091002' }, mode: 'Cash', lines: [{ productId: cam.id, qty: 1, rate: 3200, serials: ['WR-0101'] }],
    }), 201);
    expect(sale.warranties[0]).toMatchObject({ state: 'active', startedBy: 'grace' });
    expect(new Date((await unit('WR-0101')).warranty.startedAt).getTime()).toBe(addMonths(stored, 4).getTime());
  });

  it('a claim during the countdown is allowed and goes to the dealer’s seller', async () => {
    await distSale(['WR-0102'], ago(30));
    expect(ok(await api.get(`${V}/portal/trade/serials/WR-0102`).set(R1.auth))).toMatchObject({ warranty: { state: 'scheduled', eligible: true }, canClaim: true });
    const c = ok(await api.post(`${V}/portal/trade/claims`).set(R1.auth).send({ serial: 'WR-0102', problem: 'No picture at night' }), 201);
    expect(c).toMatchObject({ state: 'raised', supplier: { id: dist.id } });
    expect(await WarrantyClaim.exists({ tenantId, serial: 'WR-0102', supplierId: dist.id })).toBeTruthy();
    expect(await Notification.exists({ tenantId, userId: D.id, type: 'partner.claim' })).toBeTruthy();
  });

  it('Option A and "at the sale only" keep working as before for products that use them', async () => {
    const now = new Date('2027-03-01T00:00:00Z');
    const grace = warrantyState({ months: 24, startRule: 'sale_or_grace', graceEndsAt: new Date('2027-05-01T00:00:00Z') }, now);
    expect(grace).toMatchObject({ state: 'grace', graceDaysLeft: 61, eligible: true });
    expect(grace.endsBy.toISOString().slice(0, 10)).toBe('2029-05-01');
    expect(warrantyState({ months: 24, startRule: 'sale_only' }, now)).toMatchObject({ state: 'not_started', eligible: true });
    expect(warrantyState({ months: 24, startedAt: new Date('2024-01-01'), endsAt: new Date('2026-01-01') }, now)).toMatchObject({ state: 'expired', eligible: false, daysLeft: 0 });
    expect(warrantyState(null)).toEqual({ state: 'none', eligible: false });
    expect(warrantyState({ policyId: null, startedBy: null })).toEqual({ state: 'none', eligible: false });
    // A product of its own on Option A, under the company's 4-month rule.
    ok(await api.put(`${V}/partners/policies`).set(org.auth).send({ scope: 'product', value: cam.id, months: 12, graceMonths: 4, startRule: 'sale_or_grace', replacement: 'remaining' }));
    await distSale(['WR-0103'], ago(150));
    const u = await unit('WR-0103');
    expect(u.warranty).toMatchObject({ startRule: 'sale_or_grace', startedAt: null, months: 12 });
    // Option A counts from the day the dealer received it, not from the sale's date.
    expect(new Date(u.warranty.graceEndsAt).getTime()).toBeGreaterThan(Date.now() + 100 * DAY);
  });
});
