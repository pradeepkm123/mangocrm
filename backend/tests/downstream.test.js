import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

/**
 * Downstream sales monitoring, H2 (docs/CHANNEL_NETWORK_PLAN.md phase H; the brief's 9.5): for a
 * period and a product, brand or category, what the company sold to each distributor and dealer,
 * what each distributor sold to its dealers, what each dealer sold to end customers, and what each
 * holds now; the bills, retail bills and stock behind each figure. Staff with billing.view only.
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

describe('Downstream sales', () => {
  let org, cam, cable, distA, distB, dealer1, dealer2, direct, DA, R1, tech;
  const view = async (query = {}, who = org) => ok(await api.get(`${V}/partners/downstream`).query(query).set(who.auth));

  beforeAll(async () => {
    org = await newOrg('Downstream org');
    await setOrgPlan(org, 'enterprise');
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'DS-CAM', price: 3000, brand: 'Leo', category: 'Cameras' });
    cable = await product({ name: 'Cable roll', sku: 'DS-CBL', price: 400, brand: 'Wirex', category: 'Cables' });
    const partner = async (name, phone, kind) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      return ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    };
    distA = await partner('Parthi Distributor', '9840088001', 'distributor');
    distB = await partner('Bala Distributor', '9840088002', 'distributor');
    dealer1 = await partner('Mani Dealer', '9840088003', 'dealer');
    dealer2 = await partner('Kumar Dealer', '9840088004', 'dealer');
    direct = await partner('Direct Dealer', '9840088005', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distA.id, dealerId: dealer1.id }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distA.id, dealerId: dealer2.id }), 201);
    [DA, R1] = [await tradeLogin(org, distA.id, 'Parthi'), await tradeLogin(org, dealer1.id, 'Mani')];
    tech = await addMember(org, 'technician');

    // The company: 10 cameras and 5 cables to Parthi (received), 3 cameras to the direct dealer (on the way),
    // 2 cameras to Bala (packed only: not sold yet), 1 to Bala cancelled.
    const sell = async (buyer, lines) => ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
    const s1 = await sell(distA, [{ productId: cam.id, qty: 10, rate: 2500 }, { productId: cable.id, qty: 5, rate: 350 }]);
    ok(await api.post(`${V}/partners/transfers/${s1.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s1.id}/receive`).set(DA.auth).send({}));
    const s2 = await sell(direct, [{ productId: cam.id, qty: 3, rate: 2700 }]);
    ok(await api.post(`${V}/partners/transfers/${s2.id}/dispatch`).set(org.auth).send({}));
    await sell(distB, [{ productId: cam.id, qty: 2, rate: 2500 }]);
    const gone = await sell(distB, [{ productId: cam.id, qty: 1, rate: 2500 }]);
    ok(await api.post(`${V}/partners/transfers/${gone.id}/cancel`).set(org.auth).send({}));

    // Parthi: 4 cameras to Mani (received), 1 cable to Mani. Mani: 1 camera to a customer.
    const d1 = ok(await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: dealer1.id, lines: [{ productId: cam.id, qty: 4, rate: 2800 }, { productId: cable.id, qty: 1, rate: 400 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${d1.id}/dispatch`).set(DA.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${d1.id}/receive`).set(R1.auth).send({}));
    ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Ravi Kumar', phone: '9840099001' }, lines: [{ productId: cam.id, qty: 1, rate: 3200 }], paid: 3776, mode: 'UPI' }), 201);
  });

  it('follows the goods from the company to distributors, dealers and end customers', async () => {
    const all = await view();
    expect(all.totals).toMatchObject({
      soldToDistributors: { qty: 15, value: 10 * 250000 + 5 * 35000, bills: 1 },
      soldToDealersDirect: { qty: 3, value: 3 * 270000, bills: 1 },
      distributorsToDealers: { qty: 5, value: 4 * 280000 + 40000, bills: 1 },
      dealersToCustomers: { qty: 1, value: 320000, bills: 1 },
      atDistributors: 10,
      atDealers: 4,
      inTransit: 3,
    });
    const a = all.distributors.find((d) => d.id === distA.id);
    expect(a).toMatchObject({ fromCompany: { qty: 15 }, toDealers: { qty: 5 }, holds: { onHand: 10, reserved: 0 } });
    expect(a.dealers.map((d) => d.name)).toEqual(['Mani Dealer', 'Kumar Dealer']);
    expect(a.dealers[0]).toMatchObject({ fromDistributor: { qty: 5, bills: 1 }, fromCompany: { qty: 0 }, toCustomers: { qty: 1, value: 320000 }, holds: { onHand: 4 } });
    expect(a.dealers[1]).toMatchObject({ fromDistributor: { qty: 0 }, holds: { onHand: 0 } });
    // Bala's sale is only packed, not sent: it is in none of the figures yet.
    const b = all.distributors.find((d) => d.id === distB.id);
    expect(b).toMatchObject({ fromCompany: { qty: 0 }, holds: { onHand: 0, incoming: 0 }, dealers: [] });
    expect(all.direct).toEqual([expect.objectContaining({ id: direct.id, fromCompany: { qty: 3, value: 810000, bills: 1, inTransit: 3 }, holds: expect.objectContaining({ onHand: 0, incoming: 3 }) })]);
    expect(all.note).toMatch(/Only sales recorded in MangoFlo/);

    // One product, a brand, a category; one distributor; only those with movement.
    const cables = await view({ category: 'cables' });
    expect(cables.totals).toMatchObject({ soldToDistributors: { qty: 5 }, distributorsToDealers: { qty: 1 }, dealersToCustomers: { qty: 0 }, atDistributors: 4, atDealers: 1, inTransit: 0 });
    expect((await view({ brand: 'LEO' })).totals.soldToDistributors.qty).toBe(10);
    expect((await view({ productId: cam.id })).totals.dealersToCustomers.qty).toBe(1);
    const one = await view({ distributorId: distA.id, active: '1' });
    expect(one.distributors.map((d) => d.id)).toEqual([distA.id]);
    expect(one.direct).toEqual([]);
    expect((await view({ active: '1' })).distributors.map((d) => d.id)).toEqual([distA.id]);
    // A period before any of it.
    expect((await view({ from: '2020-04-01', to: '2020-04-30' })).totals.soldToDistributors.qty).toBe(0);

    // The products table.
    const items = ok(await api.get(`${V}/partners/downstream/products`).set(org.auth)).items;
    expect(items.find((i) => i.productId === cam.id)).toMatchObject({ toDistributors: 10, toDealersDirect: 3, distributorsToDealers: 4, toCustomers: 1, value: 2500000 });
    expect(items.find((i) => i.productId === cable.id)).toMatchObject({ toDistributors: 5, distributorsToDealers: 1, toCustomers: 0 });
  });

  it('opens the bills, the retail bills and the stock behind each figure', async () => {
    const company = ok(await api.get(`${V}/partners/downstream/bills`).query({ sellerId: 'company', buyerId: distA.id }).set(org.auth)).items;
    expect(company).toHaveLength(1);
    expect(company[0]).toMatchObject({ state: 'received', paid: 0, lines: [{ name: '4MP Dome Camera', qty: 10, rate: 250000 }, { name: 'Cable roll', qty: 5 }] });
    expect(company[0].due).toBe(company[0].totals.grandTotal);
    const onlyCam = ok(await api.get(`${V}/partners/downstream/bills`).query({ sellerId: 'company', buyerId: distA.id, productId: cam.id }).set(org.auth)).items;
    expect(onlyCam[0].lines.map((l) => l.name)).toEqual(['4MP Dome Camera']);
    const dist = ok(await api.get(`${V}/partners/downstream/bills`).query({ sellerId: distA.id, buyerId: dealer1.id }).set(org.auth)).items;
    expect(dist[0]).toMatchObject({ state: 'received', lines: [{ qty: 4, rate: 280000 }, { qty: 1 }] });

    const retail = ok(await api.get(`${V}/partners/downstream/retail`).query({ dealerId: dealer1.id }).set(org.auth));
    expect(retail.dealer.name).toBe('Mani Dealer');
    expect(retail.items).toEqual([expect.objectContaining({ customer: { name: 'Ravi Kumar', phone: '9840099001' }, mode: 'UPI', paid: 377600, due: 0 })]);
    expect((await api.get(`${V}/partners/downstream/retail`).query({ dealerId: distA.id }).set(org.auth)).status).toBe(404);

    const stock = ok(await api.get(`${V}/partners/downstream/stock/${distA.id}`).set(org.auth));
    expect(stock.partner).toMatchObject({ name: 'Parthi Distributor', kind: 'distributor' });
    expect(stock.items.map((i) => [i.name, i.onHand, i.available])).toEqual([['4MP Dome Camera', 6, 6], ['Cable roll', 4, 4]]);
    expect(ok(await api.get(`${V}/partners/downstream/stock/${direct.id}`).set(org.auth)).items).toEqual([expect.objectContaining({ onHand: 0, incoming: 3 })]);
  });

  it('is for staff who see billing: not a technician, not a partner', async () => {
    expect((await api.get(`${V}/partners/downstream`).set(tech.auth)).status).toBe(403);
    expect((await api.get(`${V}/partners/downstream`).set(DA.auth)).status).toBe(403);
    expect((await api.get(`${V}/partners/downstream`).query({ distributorId: dealer1.id }).set(org.auth)).status).toBe(404);
    expect((await api.get(`${V}/partners/downstream`).query({ from: '2026-05-01', to: '2026-04-01' }).set(org.auth)).status).toBe(400);
  });
});
