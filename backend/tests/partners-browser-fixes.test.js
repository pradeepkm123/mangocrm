import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';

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
