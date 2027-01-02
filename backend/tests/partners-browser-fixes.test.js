import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { dayIst } from '../src/modules/partners/notices.js';
import { remindDues } from '../src/modules/partners/dues.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

/**
 * Fixes found by a real-browser check of the partner screens: the staff view of a distributor's
 * dealers (and what they owe it) must hold to that distributor and agree with the distributor's own
 * portal, whichever distributors the company has.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}

describe('staff partner detail holds to its own distributor', () => {
  let org, cam, distA, distB, dealerA, dealerB, DA, DB, saleA, saleB;
  const detail = async (id) => ok(await api.get(`${V}/partners/network/${id}`).set(org.auth));
  const summary = async (who) => ok(await api.get(`${V}/portal/trade/summary`).set(who.auth));

  beforeAll(async () => {
    org = await newOrg('Network balances');
    await setOrgPlan(org, 'enterprise');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 100 }), 201);
    const partner = async (name, phone, kind) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      return ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    };
    distA = await partner('Alpha Distributor', '9840077001', 'distributor');
    distB = await partner('Beta Distributor', '9840077002', 'distributor');
    dealerA = await partner('Alpha Dealer', '9840077003', 'dealer');
    dealerB = await partner('Beta Dealer', '9840077004', 'dealer');
    const lonely = await partner('Lonely Distributor', '9840077005', 'distributor');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distA.id, dealerId: dealerA.id }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distB.id, dealerId: dealerB.id }), 201);
    [DA, DB] = [await tradeLogin(org, distA.id, 'Person at Alpha'), await tradeLogin(org, distB.id, 'Person at Beta')];
    org.lonely = lonely;

    // The company stocks both distributors; each sells to its own dealer, at different amounts.
    for (const [dist, D, qty] of [[distA, DA, 10], [distB, DB, 8]]) {
      const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty, rate: 2000 }] }), 201);
      ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
      ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({}));
    }
    saleA = ok(await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: dealerA.id, lines: [{ productId: cam.id, qty: 4, rate: 2500 }] }), 201);
    saleB = ok(await api.post(`${V}/portal/trade/sales`).set(DB.auth).send({ buyerId: dealerB.id, lines: [{ productId: cam.id, qty: 2, rate: 2600 }] }), 201);
    // Beta's dealer pays part of its bill, so the two distributors differ in more than one figure.
    ok(await api.post(`${V}/portal/trade/payments`).set(DB.auth).send({ buyerId: dealerB.id, amount: 1000, mode: 'UPI' }), 201);
  });

  it('lists only the dealers a distributor has sold to, with the figures its own portal shows', async () => {
    const [a, b] = [await detail(distA.id), await detail(distB.id)];
    expect(a.balances.map((x) => x.partnerId)).toEqual([dealerA.id]);
    expect(b.balances.map((x) => x.partnerId)).toEqual([dealerB.id]);
    expect(a.balances[0]).toMatchObject({ name: 'Alpha Dealer', billed: saleA.total, balance: saleA.total });
    expect(b.balances[0]).toMatchObject({ name: 'Beta Dealer', billed: saleB.total, balance: saleB.total - 100000 });
    // The same figures as each distributor's own "Dealers owe you".
    for (const [d, D] of [[a, DA], [b, DB]]) {
      const own = (await summary(D)).receivables;
      expect(own.map((x) => x.partnerId)).toEqual(d.balances.map((x) => x.partnerId));
      expect(own.map((x) => [x.billed, x.balance, x.overdue, x.advance])).toEqual(d.balances.map((x) => [x.billed, x.balance, x.overdue, x.advance]));
    }
  });

  it('a distributor that has sold to no dealer lists none, whatever the others sold', async () => {
    const none = await detail(org.lonely.id);
    expect(none.balances).toEqual([]);
  });

  it('a dealer lists only the distributors it bought from, not the company or another dealer’s', async () => {
    const [a, b] = [await detail(dealerA.id), await detail(dealerB.id)];
    expect(a.balances.map((x) => x.partnerId)).toEqual([distA.id]);
    expect(b.balances.map((x) => x.partnerId)).toEqual([distB.id]);
    expect(b.balances[0]).toMatchObject({ billed: saleB.total, balance: saleB.total - 100000 });
  });
});

/**
 * Second browser check, money and dates: a day written into a note or a notice is the India-time day
 * and in the words every sheet uses ("15 Dec 2026"), not the UTC day (the day before until 05:30) in
 * ISO form; and the staff Partners list tells shortages apart from returns.
 */
describe('a day in a note or notice is the India-time day, as the sheet shows it', () => {
  let org, tenantId, cam, dist, dealer, D, R, sale, dealerCustomer;
  const login = async (partnerId, name) => {
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
    const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
    return { id: add.login.id, auth: bearer(acc.accessToken) };
  };
  // A sale made at 00:31 India time on 1 Dec 2026 (the evening of 30 Nov in UTC), on 15 days' credit: due 16 Dec 00:31 India time.
  const SOLD = '2026-12-01T00:31:00+05:30';

  beforeAll(async () => {
    org = await newOrg('Dates note');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'DT-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 20 }), 201);
    const partner = async (name, phone, kind) => {
      dealerCustomer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      return ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: dealerCustomer.id, kind }), 201);
    };
    dist = await partner('Dates Distributor', '9840088001', 'distributor');
    dealer = await partner('Dates Dealer', '9840088002', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 15 }), 201);
    [D, R] = [await login(dist.id, 'Person at Dates Distributor'), await login(dealer.id, 'Person at Dates Dealer')];
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 10, rate: 2000 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({}));
    sale = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 2, rate: 2500 }], date: SOLD }), 201);
  });

  it('the sale’s pay-by day, the statement note and the notice to the dealer all say 16 Dec 2026', async () => {
    // The sheet shows the due date in India time.
    expect(new Date(sale.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })).toBe('16 Dec 2026');
    const st = ok(await api.get(`${V}/portal/trade/statement?with=${dist.id}`).set(R.auth));
    expect(st.rows.find((r) => r.kind === 'sale')).toMatchObject({ ref: sale.number, note: 'Due 16 Dec 2026' });
    const told = await Notification.findOne({ tenantId, userId: R.id, type: 'portal.sale' }).lean();
    expect(told.body).toMatch(/, due 16 Dec 2026\.$/);
  });

  it('a reminder says the same day, whatever time zone the server runs in', async () => {
    const out = await remindDues({ tenantId, now: new Date('2026-12-14T10:00:00+05:30') });
    expect(out.told).toBeGreaterThan(0);
    const told = await Notification.findOne({ tenantId, userId: R.id, type: 'portal.payment_due' }).lean();
    // Two calendar days in India (14 Dec, 16 Dec), not one 24-hour chunk: the 3-day step of the ladder.
    expect(told.body).toMatch(/falls due in 2 days \(16 Dec 2026\)\. Please pay it on or before that day\.$/);
  });

  it('the company’s invoice says it on the customer’s statement too', async () => {
    const inv = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({
      type: 'invoice', customerId: dealerCustomer.id, date: SOLD, dueDate: '2026-12-16T00:31:00+05:30',
      items: [{ productId: cam.id, name: 'Camera', qty: 1, unitPrice: 2000, gstRate: 18 }],
    }), 201);
    const ledger = ok(await api.get(`${V}/billing/ledger/customer/${dealerCustomer.id}`).set(org.auth));
    expect(ledger.rows.find((r) => r.ref === inv.number).note).toBe('Due 16 Dec 2026');
  });

  it('the days a report asks for come back as asked, in India time', async () => {
    const r = ok(await api.get(`${V}/portal/trade/reports?from=2026-11-01&to=2026-12-31`).set(R.auth));
    expect(r).toMatchObject({ from: '2026-11-01', to: '2026-12-31' });
    // Without a day, it ends today (India time), not yesterday.
    const open = ok(await api.get(`${V}/portal/trade/reports`).set(R.auth));
    expect(open.to).toBe(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
  });

  /** A unit with this serial number goes from the company through the distributor to the dealer. */
  const toDealer = async (serial) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 1, rate: 2000, serials: [serial] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({}));
    const t = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: [serial] }], overrideCredit: true, overrideReason: 'The first sale is overdue now' }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${t.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(R.auth).send({}));
  };
  const setUnit = async (serial, $set) => {
    const { SerialUnit } = await import('../src/modules/partners/model.js');
    await runWithTenant(tenantId, () => SerialUnit.updateOne({ tenantId, serial }, { $set }));
  };

  it('a claim on a unit whose warranty ended says the India-time day it ended', async () => {
    await toDealer('DTW-0001');
    // A year's warranty that started at 00:31 India time on 1 Dec 2024 and ended at 00:31 on 1 Dec 2025 (the evening of 30 Nov in UTC).
    await setUnit('DTW-0001', { 'warranty.months': 12, 'warranty.startedAt': new Date('2024-12-01T00:31:00+05:30'), 'warranty.endsAt': new Date('2025-12-01T00:31:00+05:30') });
    const refused = await api.post(`${V}/portal/trade/claims`).set(R.auth).send({ serial: 'DTW-0001', problem: 'No picture at night' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe('The warranty ended on 1 Dec 2025');
  });

  it('the service case opened for an accepted claim has the India-time day the unit was sold', async () => {
    await toDealer('DTW-0002');
    // Sold to the end customer at 00:31 India time on 1 Dec 2026, under a warranty that is still running.
    await setUnit('DTW-0002', { status: 'sold', soldAt: new Date(SOLD), 'warranty.months': 12, 'warranty.startedAt': new Date(SOLD), 'warranty.endsAt': new Date('2027-12-01T00:31:00+05:30') });
    const claim = ok(await api.post(`${V}/portal/trade/claims`).set(R.auth).send({ serial: 'DTW-0002', problem: 'No picture at night' }), 201);
    ok(await api.post(`${V}/portal/trade/claims/${claim.id}/forward`).set(D.auth).send({}));
    const acc = ok(await api.post(`${V}/partners/claims/${claim.id}/accept`).set(org.auth).send({}));
    const { WarrantyCase } = await import('../src/modules/serviceops/model.js');
    const wc = await runWithTenant(tenantId, () => WarrantyCase.findOne({ tenantId, _id: acc.case.id }).lean());
    expect(wc.purchaseDate).toBe('2026-12-01');
  });

  it('a day in words is its India-time day at 00:31, and the 16th at 23:59 the day before', () => {
    expect(dayIst(new Date('2026-12-16T00:31:00+05:30'))).toBe('16 Dec 2026');
    expect(dayIst(new Date('2026-12-15T23:59:00+05:30'))).toBe('15 Dec 2026');
    expect(dayIst('2026-12-16T00:00:00+05:30')).toBe('16 Dec 2026');
  });
});

describe('the staff Partners list tells a shortage from a return', () => {
  it('a shortage the company has to decide is a shortage, not a return', async () => {
    const org = await newOrg('Shortage count');
    await setOrgPlan(org, 'enterprise');
    const cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'SC-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 20 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Short Distributor', phone: '9840088011', company: 'Short Distributor' }), 201);
    const dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    const email = `short.${Date.now()}@example.com`;
    const add = ok(await api.post(`${V}/partners/network/${dist.id}/logins`).set(org.auth).send({ name: 'Person at Short', email }), 201);
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 4, rate: 2000 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(bearer(acc.accessToken)).send({ short: [{ productId: cam.id, qty: 1 }], shortReason: 'One did not come' }));
    const row = ok(await api.get(`${V}/partners/network`).set(org.auth)).items.find((x) => x.id === dist.id);
    expect(row).toMatchObject({ openReturns: 0, openShortages: 1 });
    expect(ok(await api.get(`${V}/partners/network/${dist.id}`).set(org.auth)).figures).toMatchObject({ openReturns: 0, openShortages: 1 });
  });
});
