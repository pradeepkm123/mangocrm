import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { RewardAccount, RewardEntry, RewardTarget } from '../src/modules/rewards/model.js';
import { closeTargets } from '../src/modules/rewards/targets.js';
import { dayOf } from '../src/modules/rewards/engine.js';

/**
 * Partner Rewards, F4 (docs/CHANNEL_NETWORK_PLAN.md phase F): sales targets per partner over a period,
 * on purchases, a distributor's sales to its dealers, or sales to end customers, by value before GST
 * or by units, optionally of some products. Progress as it happens (dispatched sales count, packed
 * ones wait, accepted returns come off); when the period ends a target reached gives its bonus points
 * once (two closing runs at once give it once) and one not reached is missed; the portal's view.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status, text) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (text) expect(r.body.error.message).toMatch(text);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
const TODAY = dayOf();
const plus = (days) => dayOf(new Date(Date.now() + days * 86400_000));

describe('Partner Rewards: sales targets', () => {
  let org, tenantId, cam, cable, dist, d1, d2, D, R1, R2, sales;
  const T = {};
  const add = async (body, status = 201) => ok(await api.post(`${V}/rewards/targets`).set(org.auth).send({ from: TODAY, to: TODAY, points: 100, ...body }), status);
  const one = async (t) => (await list({ state: 'all', limit: 100 })).find((x) => x.id === t.id);
  const list = async (query = {}) => ok(await api.get(`${V}/rewards/targets`).query(query).set(org.auth)).items;
  const told = (title) => Notification.exists({ tenantId, title }).setOptions({ crossTenant: true });
  /** The company sells and dispatches (the buyer receives when asked). */
  const sell = async (buyer, lines, login) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    if (login) ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };

  beforeAll(async () => {
    org = await newOrg('Targets org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'TG-CAM', price: 3000, brand: 'Lumen', category: 'Camera 4MP' });
    cable = await product({ name: 'Cable roll', sku: 'TG-CBL', price: 150, brand: 'Wirex', category: 'Cable' });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Parthi Distributor', '9840084001'), await customer('Mani Dealer', '9840084002'), await customer('Solo Dealer', '9840084003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Parthi person');
    R1 = await tradeLogin(org, d1.id, 'Mani person');
    R2 = await tradeLogin(org, d2.id, 'Solo person');
    sales = await addMember(org, 'sales_executive');
  });

  it('sets targets with their checks, one for each partner chosen, and tells each', async () => {
    const buying = await add({ partnerIds: [dist.id, d1.id, d2.id], name: 'December buying', basis: 'purchases', measure: 'value', goal: 10000, points: 500 });
    expect(buying.items).toHaveLength(3);
    expect(buying.items[0]).toMatchObject({ basis: 'purchases', measure: 'value', goal: 1000000, points: 500, state: 'active', achieved: 0, pct: 0, left: 1000000, daysLeft: 1 });
    [T.buyDist, T.buyD1, T.buyD2] = [dist, d1, d2].map((p) => buying.items.find((x) => x.partner.id === p.id));
    T.camD2 = (await add({ partnerIds: [d2.id], name: 'Lumen cameras', basis: 'purchases', measure: 'qty', scope: 'brand', values: ['Lumen'], goal: 3, points: 300 })).items[0];
    T.down = (await add({ partnerIds: [dist.id], name: 'Sell to your dealers', basis: 'downstream', measure: 'value', goal: 5000, points: 400 })).items[0];
    T.endD1 = (await add({ partnerIds: [d1.id], name: 'Cameras to customers', basis: 'end_customer', measure: 'qty', scope: 'product', productIds: [cam.id], goal: 2 })).items[0];
    expect(T.endD1.products).toEqual([{ id: cam.id, name: '4MP Dome Camera' }]);
    T.endDist = (await add({ partnerIds: [dist.id], name: 'Your dealers to customers', basis: 'end_customer', measure: 'value', goal: 3000, points: 200 })).items[0];
    T.soon = (await add({ partnerIds: [d2.id], name: 'January', basis: 'purchases', measure: 'qty', goal: 10, from: plus(1), to: plus(30) })).items[0];
    expect(T.soon).toMatchObject({ state: 'upcoming', achieved: 0, daysLeft: null });
    T.drop = (await add({ partnerIds: [d2.id], name: 'To be cancelled', basis: 'purchases', measure: 'qty', goal: 1 })).items[0];
    expect(await told('New target: December buying')).toBeTruthy();

    // The checks.
    refused(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: [d1.id], name: 'Dealer downstream', basis: 'downstream', measure: 'value', goal: 10, points: 10, from: TODAY, to: TODAY }), 400, /distributors only/);
    refused(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: [d1.id], name: 'Last year', basis: 'purchases', measure: 'value', goal: 10, points: 10, from: '2026-01-01', to: '2026-01-31' }), 400, /period has ended/);
    refused(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: [d1.id], name: 'Backwards', basis: 'purchases', measure: 'value', goal: 10, points: 10, from: plus(5), to: plus(1) }), 422);
    refused(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: [d1.id], name: 'Half a unit', basis: 'purchases', measure: 'qty', goal: 2.5, points: 10, from: TODAY, to: TODAY }), 400, /whole number/);
    refused(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: [d1.id], name: 'No products', basis: 'purchases', measure: 'qty', scope: 'product', goal: 2, points: 10, from: TODAY, to: TODAY }), 422);
    refused(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: ['64b000000000000000000001'], name: 'Nobody', basis: 'purchases', measure: 'qty', goal: 2, points: 10, from: TODAY, to: TODAY }), 400);
    refused(await api.post(`${V}/rewards/targets`).set(sales.auth).send({ partnerIds: [d1.id], name: 'Not mine', basis: 'purchases', measure: 'qty', goal: 2, points: 10, from: TODAY, to: TODAY }), 403);
    // Before it starts its terms change; once running, its name and description only.
    expect(ok(await api.patch(`${V}/rewards/targets/${T.soon.id}`).set(org.auth).send({ goal: 20, measure: 'qty' }))).toMatchObject({ goal: 20, state: 'upcoming' });
    expect(ok(await api.patch(`${V}/rewards/targets/${T.soon.id}`).set(org.auth).send({ measure: 'value', goal: 25000 }))).toMatchObject({ measure: 'value', goal: 2500000 });
    refused(await api.patch(`${V}/rewards/targets/${T.camD2.id}`).set(org.auth).send({ goal: 1 }), 409, /has started/);
    expect(ok(await api.patch(`${V}/rewards/targets/${T.camD2.id}`).set(org.auth).send({ name: 'Lumen cameras, December' }))).toMatchObject({ name: 'Lumen cameras, December', goal: 3 });
  });

  it('works out progress as it happens: dispatched sales count, packed ones wait, accepted returns come off', async () => {
    // Billed but packed: pending, not counted.
    const s1 = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: d2.id, lines: [{ productId: cam.id, qty: 2 }, { productId: cable.id, qty: 10 }] }), 201);
    expect(await one(T.camD2)).toMatchObject({ achieved: 0, pending: 2 });
    ok(await api.post(`${V}/partners/transfers/${s1.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s1.id}/receive`).set(R2.auth).send({}));
    expect(await one(T.camD2)).toMatchObject({ achieved: 2, pending: 0, left: 1, pct: 66 });
    expect(await one(T.buyD2)).toMatchObject({ achieved: 750000, pct: 75 }); // ₹6,000 + ₹1,500 before GST
    // A camera back: off both.
    const back = ok(await api.post(`${V}/portal/trade/returns`).set(R2.auth).send({ transferId: s1.id, lines: [{ productId: cam.id, qty: 1 }], reason: 'Damaged' }), 201);
    ok(await api.post(`${V}/partners/returns/${back.id}/decide`).set(org.auth).send({ accept: true }));
    expect(await one(T.camD2)).toMatchObject({ achieved: 1 });
    expect(await one(T.buyD2)).toMatchObject({ achieved: 450000 });
    await sell(d2, [{ productId: cam.id, qty: 2 }], R2);
    expect(await one(T.camD2)).toMatchObject({ achieved: 3, left: 0, pct: 100 });
    expect(await one(T.buyD2)).toMatchObject({ achieved: 1050000 });

    // The distributor buys, sells to its dealer; the dealers sell to end customers.
    await sell(dist, [{ productId: cam.id, qty: 10 }, { productId: cable.id, qty: 20 }], D);
    expect(await one(T.buyDist)).toMatchObject({ achieved: 3300000 });
    const bill = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 2, rate: 3500 }, { productId: cable.id, qty: 5, rate: 200 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${bill.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${bill.id}/receive`).set(R1.auth).send({}));
    expect(await one(T.down)).toMatchObject({ achieved: 800000, pct: 100 });
    expect(await one(T.buyD1)).toMatchObject({ achieved: 800000 });
    ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Ravi Kumar' }, lines: [{ productId: cam.id, qty: 1, rate: 4000 }, { productId: cable.id, qty: 2, rate: 250 }] }), 201);
    ok(await api.post(`${V}/portal/trade/retail`).set(R2.auth).send({ customer: { name: 'Not their dealer' }, lines: [{ productId: cam.id, qty: 1, rate: 4000 }] }), 201);
    expect(await one(T.endD1)).toMatchObject({ achieved: 1, left: 1 }); // the camera only
    expect(await one(T.endDist)).toMatchObject({ achieved: 450000 }); // its dealer's bill, not another dealer's

    // Cancelled: closed with what it had, no bonus.
    const gone = ok(await api.post(`${V}/rewards/targets/${T.drop.id}/cancel`).set(org.auth).send({ reason: 'Set by mistake' }));
    expect(gone).toMatchObject({ state: 'cancelled', achieved: 13, cancelReason: 'Set by mistake' }); // every unit it bought: 12 − 1 back + 2
    refused(await api.post(`${V}/rewards/targets/${T.drop.id}/cancel`).set(org.auth).send({ reason: 'Again please' }), 409);
    refused(await api.patch(`${V}/rewards/targets/${T.drop.id}`).set(org.auth).send({ name: 'Back' }), 409);
    expect(await told('Target cancelled: To be cancelled')).toBeTruthy();
  });

  it('closes when the period ends: a target reached gives its bonus once, one not reached is missed', async () => {
    const tomorrow = new Date(Date.now() + 86400_000);
    // Two closing runs at once: each target closes once.
    const runs = await Promise.all([0, 1].map(() => closeTargets({ tenantId, userName: 'MangoFlo' }, { now: tomorrow })));
    expect(runs.flat().map((x) => x.id).sort()).toEqual([T.buyDist, T.buyD1, T.buyD2, T.camD2, T.down, T.endD1, T.endDist].map((x) => x.id).sort());
    const states = Object.fromEntries((await RewardTarget.find({ tenantId }).lean()).map((x) => [x.name + (x.partnerId ? `:${x.partnerId}` : ''), x.state]));
    expect(states).toMatchObject({
      [`December buying:${dist.id}`]: 'reached', [`December buying:${d1.id}`]: 'missed', [`December buying:${d2.id}`]: 'reached',
      [`Lumen cameras, December:${d2.id}`]: 'reached', [`Sell to your dealers:${dist.id}`]: 'reached',
      [`Cameras to customers:${d1.id}`]: 'missed', [`Your dealers to customers:${dist.id}`]: 'reached',
      [`January:${d2.id}`]: 'open', [`To be cancelled:${d2.id}`]: 'cancelled',
    });
    // The bonus once each, in the ledger, even with the points programme off.
    const bonus = async (p) => (await RewardEntry.find({ tenantId, partnerId: p.id, kind: 'target' }).lean()).map((e) => e.points).sort((a, b) => a - b);
    expect(await bonus(d2)).toEqual([300, 500]);
    expect(await bonus(dist)).toEqual([200, 400, 500]);
    expect(await bonus(d1)).toEqual([]);
    expect(await RewardAccount.findOne({ tenantId, partnerId: d2.id }).lean()).toMatchObject({ available: 800, earned: 800, qualifying: 0 });
    expect((await RewardAccount.findOne({ tenantId, partnerId: dist.id }).lean()).available).toBe(1100);
    const ledger = ok(await api.get(`${V}/portal/rewards/ledger`).set(R2.auth)).items;
    expect(ledger.find((e) => e.points === 500)).toMatchObject({ kind: 'target', text: 'Target reached: December buying' });
    expect(await told('Target reached: December buying')).toBeTruthy();
    expect(await told('Target missed: December buying')).toBeTruthy();
    // Closed with the figure of that day: a later sale does not change it; another run gives nothing more.
    await sell(d1, [{ productId: cable.id, qty: 50 }]);
    expect(await one(T.buyD1)).toMatchObject({ state: 'missed', achieved: 800000, left: 200000 });
    expect(await closeTargets({ tenantId, userName: 'MangoFlo' }, { now: tomorrow })).toEqual([]);
    expect(await bonus(dist)).toEqual([200, 400, 500]);
  });

  it("shows each partner its own targets, the overview counts them, and another company sees none", async () => {
    const solo = ok(await api.get(`${V}/portal/rewards/targets`).set(R2.auth));
    expect(solo.items.map((x) => [x.name, x.state])).toEqual([['January', 'upcoming'], ['December buying', 'reached'], ['Lumen cameras, December', 'reached'], ['To be cancelled', 'cancelled']]);
    expect(solo.items[0]).not.toHaveProperty('createdByName');
    expect(solo.items[0]).not.toHaveProperty('partner');
    const parthi = ok(await api.get(`${V}/portal/rewards/targets`).set(D.auth));
    expect(parthi.items.find((x) => x.basis === 'downstream')).toMatchObject({ state: 'reached', achieved: 800000, goal: 500000, points: 400 });
    expect(ok(await api.get(`${V}/portal/rewards/targets`).set(R1.auth)).items.map((x) => x.state).sort()).toEqual(['missed', 'missed']);
    expect(ok(await api.get(`${V}/rewards/targets?state=missed`).set(org.auth)).items.map((x) => x.partner.name).sort()).toEqual(['Mani Dealer', 'Mani Dealer']);
    expect(ok(await api.get(`${V}/rewards/targets?partnerId=${d2.id}&state=open`).set(org.auth)).items.map((x) => x.name)).toEqual(['January']);
    expect(ok(await api.get(`${V}/rewards/overview`).set(org.auth)).targets).toEqual({ open: 1, reached: 5, missed: 2 });

    const other = await newOrg('Other targets org');
    await setOrgPlan(other, 'enterprise');
    expect(ok(await api.get(`${V}/rewards/targets`).set(other.auth)).items).toEqual([]);
    refused(await api.post(`${V}/rewards/targets/${T.soon.id}/cancel`).set(other.auth).send({ reason: 'Not ours' }), 404);
    refused(await api.patch(`${V}/rewards/targets/${T.soon.id}`).set(other.auth).send({ name: 'Not ours' }), 404);
  });
});
