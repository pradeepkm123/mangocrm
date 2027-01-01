import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { TradeTransfer } from '../src/modules/partners/model.js';
import { RewardCoupon, RewardEntry, RewardGift, RewardOrder } from '../src/modules/rewards/model.js';

/**
 * Partner Rewards given with the company's sale (rewards/sale.js): what the sale form shows (the points the sale earns, the coupons the
 * buyer may use, the gifts in stock), bonus points, a gift and a coupon for the next order given with the sale, and what becomes of
 * them when it is dispatched, received or cancelled.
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

describe('Partner Rewards given with the company’s sale', () => {
  let org, tenantId, cam, dist, deal, D, R, seller, clock;

  const options = (who, body) => api.post(`${V}/rewards/sale-options`).set(who.auth).send(body);
  const line = (qty = 2) => ({ productId: cam.id, qty, rate: 3000 });
  const sale = (who, body) => api.post(`${V}/partners/transfers`).set(who.auth).send({ lines: [line()], ...body });
  const points = async (who) => ok(await api.get(`${V}/portal/rewards`).set(who.auth));
  const gifts = async () => ok(await api.get(`${V}/rewards/gifts`).set(org.auth)).items;
  const giftOrders = async (who) => ok(await api.get(`${V}/portal/rewards/orders`).set(who.auth)).items;
  const stockOf = async () => (await gifts()).find((g) => g.name === 'Desk clock');

  beforeAll(async () => {
    org = await newOrg('Sale rewards org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: '4MP Dome Camera', sku: 'SR-CAM', price: 3000, gstRate: 18, trackStock: true, openingStock: 100 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, cl] = [await customer('Sale Distributor', '9840082001'), await customer('Sale Dealer', '9840082002')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    deal = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cl.id, kind: 'dealer' }), 201);
    D = await tradeLogin(org, dist.id, 'Sale distributor person');
    R = await tradeLogin(org, deal.id, 'Sale dealer person');
    // Someone who makes sales but may not give rewards (billing, and nothing of Partner Rewards).
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Sale maker', scope: 'all', permissions: ['billing.view', 'billing.create', 'billing.edit', 'customers.view', 'products.view'] }), 201);
    const email = `sale.maker.${Date.now()}@example.com`;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Sale maker', email, roleId: role.id, password: 'Passw0rd!' }), 201);
    seller = { auth: bearer(ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' })).accessToken) };
  });

  it('offers no points while the programme is off, and then the points, the coupons and the gifts once it is set up', async () => {
    const off = ok(await options(org, { buyerId: dist.id, lines: [line()] }));
    expect(off).toMatchObject({ enabled: false, canBonus: true, canGift: true, points: { total: 0 }, coupons: [], gifts: [] });

    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true, earnWhen: 'dispatched' }));
    ok(await api.post(`${V}/rewards/rules`).set(org.auth).send({ name: 'A point for every ₹100', basis: 'value', points: 1, per: 100 }), 201);
    clock = ok(await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'Desk clock', points: 1000, stock: 3 }), 201);
    ok(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'SALE10', name: '10% off', kind: 'percent', percent: 10, from: '2026-01-01', to: '2099-12-31' }), 201);

    const on = ok(await options(org, { buyerId: dist.id, lines: [line()] }));
    // Two cameras at ₹3,000 before GST: a point for every ₹100 is 60 points.
    expect(on).toMatchObject({ enabled: true, earnWhen: 'dispatched', canBonus: true, canGift: true, buyer: { name: 'Sale Distributor', kind: 'distributor' } });
    expect(on.points).toMatchObject({ total: 60, lines: [{ name: '4MP Dome Camera', points: 60 }], campaigns: [], tierMultiplier: 1 });
    expect(on.coupons).toMatchObject([{ code: 'SALE10', name: '10% off', offer: expect.stringContaining('10') }]);
    expect(on.gifts).toMatchObject([{ id: clock.id, name: 'Desk clock', stock: 3 }]);
    // With the coupon on, the value before GST is 10% lower, and so are the points.
    expect(ok(await options(org, { buyerId: dist.id, lines: [line()], couponCode: 'SALE10' })).points.total).toBe(54);
    // No lines yet: the coupons and gifts still show.
    expect(ok(await options(org, { buyerId: dist.id })).points.total).toBe(0);
    // A dealer reads the same way, and a person who only makes sales sees the points and coupons but may give no bonus or gift.
    expect(ok(await options(org, { buyerId: deal.id, lines: [line(1)] })).points.total).toBe(30);
    const limited = ok(await options(seller, { buyerId: dist.id, lines: [line()] }));
    expect(limited).toMatchObject({ canBonus: false, canGift: false, gifts: [], points: { total: 60 } });
    expect((await options(org, { buyerId: '0'.repeat(24), lines: [line()] })).status).toBe(404);
    expect((await api.post(`${V}/rewards/sale-options`).set(D.auth).send({ buyerId: dist.id, lines: [line()] })).status).toBe(403); // a partner never reads them
  });

  it('keeps the gift back with the sale; the bonus and the gift go at dispatch; the gift is received with the shipment', async () => {
    const t = ok(await sale(org, { buyerId: dist.id, rewards: { bonusPoints: 50, bonusNote: 'Welcome deal', gift: { giftId: clock.id, qty: 1 } } }), 201);
    expect(t.rewards).toMatchObject({ bonus: { points: 50, note: 'Welcome deal', given: false }, gift: { name: 'Desk clock', qty: 1, state: 'approved' }, points: null });
    // The clock is promised to this sale at once: one less free to give, one reserved.
    expect(await stockOf()).toMatchObject({ stock: 2, reserved: 1, given: 0 });
    // The distributor knows of it (an approved gift with a purchase), but has no points yet.
    expect(await giftOrders(D)).toMatchObject([{ name: 'Desk clock', state: 'approved', reason: 'purchase', note: `With invoice ${t.number}` }]);
    expect(await points(D)).toMatchObject({ available: 0, waiting: 0 });

    const sent = ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({ courier: 'City courier', docket: 'CC-7001' }));
    // 60 points by the rule (counted at dispatch) and 50 of bonus.
    expect(sent.rewards).toMatchObject({ bonus: { points: 50, given: true }, gift: { state: 'dispatched' }, points: { counted: 60 } });
    expect(await points(D)).toMatchObject({ available: 110, earned: 110 });
    const ledger = ok(await api.get(`${V}/portal/rewards/ledger`).set(D.auth)).items;
    expect(ledger).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'adjusted', points: 50, text: `Bonus points with ${t.number}`, note: 'Welcome deal', ref: expect.objectContaining({ number: t.number }) })]));
    // Bonus points do not count towards the tier: the sale's own points do.
    expect((await RewardEntry.findOne({ tenantId, partnerId: dist.id, kind: 'adjusted' }).setOptions({ crossTenant: true }).lean()).qualifying).toBe(0);
    // The gift travels with the shipment, under its courier and docket; the stock moves from reserved to given.
    expect(await giftOrders(D)).toMatchObject([{ state: 'dispatched', carrier: 'City courier', tracking: 'CC-7001' }]);
    expect(await stockOf()).toMatchObject({ stock: 2, reserved: 0, given: 1 });

    // Dispatching again gives nothing twice (and is refused anyway).
    expect((await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({})).status).toBe(409);
    expect(await points(D)).toMatchObject({ available: 110 });

    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(D.auth).send({}));
    expect(await giftOrders(D)).toMatchObject([{ state: 'delivered', deliveredBy: 'partner' }]);
    const seen = ok(await api.get(`${V}/portal/trade/transfers/${t.id}`).set(D.auth));
    expect(seen.rewards).toMatchObject({ bonus: { points: 50, given: true }, gift: { state: 'delivered' } });
    // The company sees the same on the sale, and the gift order in its list.
    expect(ok(await api.get(`${V}/partners/transfers/${t.id}`).set(org.auth)).rewards.gift.number).toMatch(/^DG-/);
    const order = await RewardOrder.findOne({ tenantId, transferId: t.id }).setOptions({ crossTenant: true }).lean();
    expect(order).toMatchObject({ kind: 'direct', reason: 'purchase', saleNumber: t.number, state: 'delivered' });
  });

  it('refuses a bonus or a gift to someone who may not give them, and a gift that is not there, and leaves nothing behind', async () => {
    const before = ok(await api.get(`${V}/partners/transfers`).set(org.auth)).total;
    const free = (await stockOf()).stock;
    expect((await sale(seller, { buyerId: dist.id, rewards: { bonusPoints: 10 } })).status).toBe(403);
    expect((await sale(seller, { buyerId: dist.id, rewards: { gift: { giftId: clock.id, qty: 1 } } })).status).toBe(403);
    const tooMany = await sale(org, { buyerId: dist.id, rewards: { gift: { giftId: clock.id, qty: free + 1 } } });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.message).toContain(`Only ${free}`);
    expect((await sale(org, { buyerId: dist.id, rewards: { gift: { giftId: '0'.repeat(24), qty: 1 } } })).status).toBe(400);
    expect((await sale(org, { buyerId: dist.id, rewards: { bonusPoints: -5 } })).status).toBe(422);
    expect((await sale(seller, { buyerId: dist.id, rewards: { coupon: { kind: 'percent', value: 5 } } })).status).toBe(403);
    expect((await sale(org, { buyerId: dist.id, rewards: { coupon: { kind: 'percent', value: 150 } } })).status).toBe(422);
    expect((await sale(org, { buyerId: dist.id, rewards: { coupon: { kind: 'amount', value: 0 } } })).status).toBe(422);
    expect(ok(await api.get(`${V}/partners/transfers`).set(org.auth)).total).toBe(before);
    expect(await stockOf()).toMatchObject({ stock: free });
    // A sale made by someone who only makes sales is fine without rewards.
    expect((await sale(seller, { buyerId: dist.id })).status).toBe(201);
  });

  it('gives the gift back to the stock when the sale is cancelled before it is dispatched, and gives no bonus', async () => {
    const free = (await stockOf()).stock;
    const mine = (await points(R)).available;
    const t = ok(await sale(org, { buyerId: deal.id, payment: 'full', rewards: { bonusPoints: 25, gift: { giftId: clock.id, qty: 2 }, coupon: { kind: 'amount', value: 500 } } }), 201);
    expect(await stockOf()).toMatchObject({ stock: free - 2, reserved: 2 });
    ok(await api.post(`${V}/partners/transfers/${t.id}/cancel`).set(org.auth).send({}));
    expect(await stockOf()).toMatchObject({ stock: free, reserved: 0 });
    const cancelled = (await RewardOrder.find({ tenantId, partnerId: deal.id }).setOptions({ crossTenant: true }).lean())[0];
    expect(cancelled).toMatchObject({ state: 'cancelled', decisionNote: `${t.number} was cancelled` });
    expect(await points(R)).toMatchObject({ available: mine });
    expect(await RewardCoupon.countDocuments({ tenantId, name: `A coupon with ${t.number}` }).setOptions({ crossTenant: true })).toBe(0); // the coupon was never made
    // The stock log says so: reserved, then released.
    const moves = ok(await api.get(`${V}/rewards/gifts/${clock.id}/stock`).set(org.auth)).items;
    expect(moves.slice(0, 2).map((m) => m.kind)).toEqual(['released', 'reserved']);
  });

  it('gives a dealer bonus points and a gift with a direct sale, and a sale without rewards shows only its points', async () => {
    const t = ok(await sale(org, { buyerId: deal.id, payment: 'full', rewards: { bonusPoints: 40, gift: { giftId: clock.id, qty: 1 } } }), 201);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({ courier: 'Own vehicle' }));
    expect(await points(R)).toMatchObject({ available: 100 }); // 60 by the rule at dispatch + 40 of bonus
    expect(await giftOrders(R)).toMatchObject([{ name: 'Desk clock', state: 'dispatched', carrier: 'Own vehicle' }, expect.anything()]);
    const plain = ok(await sale(org, { buyerId: deal.id, payment: 'full' }), 201);
    expect(plain.rewards).toBeNull();
    ok(await api.post(`${V}/partners/transfers/${plain.id}/dispatch`).set(org.auth).send({}));
    expect(ok(await api.get(`${V}/partners/transfers/${plain.id}`).set(org.auth)).rewards).toEqual({ bonus: null, gift: null, coupon: null, points: { waiting: 0, counted: 60 } });
    expect(await RewardGift.countDocuments({ tenantId, name: 'Desk clock' }).setOptions({ crossTenant: true })).toBe(1);
  });

  it('gives a coupon for the next order: made when the sale is dispatched, for that buyer only, and used once', async () => {
    const t = ok(await sale(org, { buyerId: dist.id, rewards: { coupon: { kind: 'percent', value: 5, days: 20, minValue: 1000 } } }), 201);
    // Only packed: the coupon is promised and not made yet, and its code is not shown.
    expect(t.rewards.coupon).toMatchObject({ offer: '5% off', minValue: 100000, days: 20, given: false, code: '' });
    const code = (await TradeTransfer.findOne({ tenantId, _id: t.id }).setOptions({ crossTenant: true }).lean()).rewards.coupon.code;
    expect(code).toMatch(/^THANKS-[A-HJ-NP-Z2-9]{6}$/);
    expect(await RewardCoupon.countDocuments({ tenantId, code }).setOptions({ crossTenant: true })).toBe(0);

    const sent = ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    expect(sent.rewards.coupon).toMatchObject({ offer: '5% off', given: true, code, until: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    const made = await RewardCoupon.findOne({ tenantId, code }).setOptions({ crossTenant: true }).lean();
    expect(made).toMatchObject({ kind: 'percent', percent: 5, minValue: 100000, minQty: 1, who: 'partners', where: 'company', limitTotal: 1, limitPerPartner: 1 });
    expect(made.partnerIds.map(String)).toEqual([dist.id]);
    // Only that buyer has it, in its Rewards.
    expect(ok(await api.get(`${V}/portal/rewards/coupons`).set(D.auth)).coupons.map((c) => c.code)).toContain(code);
    expect(ok(await api.get(`${V}/portal/rewards/coupons`).set(R.auth)).coupons.map((c) => c.code)).not.toContain(code);
    // The company's sale form offers it for that buyer's next sale, and not for the dealer's.
    expect(ok(await options(org, { buyerId: dist.id })).coupons.map((c) => c.code)).toContain(code);
    expect(ok(await options(org, { buyerId: deal.id })).coupons.map((c) => c.code)).not.toContain(code);
    const check = (buyer, lines) => api.post(`${V}/rewards/coupons/check`).set(org.auth).send({ code, buyerId: buyer.id, lines });
    expect((await check(deal, [line(2)])).status).toBe(409);
    expect((await check(dist, [{ productId: cam.id, qty: 1, rate: 100 }])).status).toBe(409); // under its least purchase (₹1,000 before GST)
    expect(ok(await check(dist, [line(2)])).discount).toBe(30000); // 5% of ₹6,000
    // It is used once: the next sale takes it, and after that it is used up.
    ok(await sale(org, { buyerId: dist.id, couponCode: code }), 201);
    expect((await sale(org, { buyerId: dist.id, couponCode: code })).status).toBe(409);
    // The sale it came with shows it, and a plain reading of the sale by the buyer shows the code too.
    expect(ok(await api.get(`${V}/portal/trade/transfers/${t.id}`).set(D.auth)).rewards.coupon).toMatchObject({ given: true, code });
  });
});
