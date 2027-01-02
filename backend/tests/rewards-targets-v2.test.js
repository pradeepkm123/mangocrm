import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { V, ok, tradeLogin } from './rewards-fixture.js';
import { Notification, Payment } from '../src/models/index.js';
import { TradeTransfer } from '../src/modules/partners/model.js';
import { RewardAccount, RewardCoupon, RewardEntry, RewardGift, RewardOrder, RewardTarget } from '../src/modules/rewards/model.js';
import { closeTargets, COLLECTION_WAIT_DAYS } from '../src/modules/rewards/targets.js';
import { dayOf } from '../src/modules/rewards/engine.js';

/**
 * Sales targets beyond bonus points: a personal coupon, a gift (a direct gift order) or a benefit settled by
 * hand as the reward, each given exactly once; a group target (a distributor with its dealers); payment
 * collection (verified money only, waiting a while for a pending check). All names are made up.
 */
useTestApp();

const TODAY = dayOf();
const plus = (days) => dayOf(new Date(Date.now() + days * 86400_000));
const at = (days) => new Date(Date.now() + days * 86400_000);
const refused = (r, status, text) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (text) expect(JSON.stringify(r.body.error)).toMatch(text);
};

describe('Partner Rewards: target rewards, group and payment targets', () => {
  let org, tenantId, cam, cable, dist, d1, d2, D, R1, R2, sales, speaker, kettle, hidden;
  const T = {};
  const terms = (body) => ({ from: TODAY, to: TODAY, basis: 'purchases', measure: 'value', goal: 100, ...body });
  const add = (body) => api.post(`${V}/rewards/targets`).set(org.auth).send(terms(body));
  const one = async (t) => ok(await api.get(`${V}/rewards/targets?limit=100`).set(org.auth)).items.find((x) => x.id === t.id);
  const run = (days, partnerId) => closeTargets({ tenantId, userName: 'MangoFlo' }, { now: at(days), ...(partnerId ? { partnerId } : {}) });
  const told = (title) => Notification.exists({ tenantId, title }).setOptions({ crossTenant: true });
  const sell = async (buyer, lines, login) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  let refN = 0;
  const pay = async (sale, rupees) => ok(await api.post(`${V}/payments`).set(org.auth).send({ docId: sale.invoice.id, amount: rupees, mode: 'UPI', reference: `5521${String(Date.now()).slice(-6)}${String(++refN).padStart(2, '0')}` }), 201);
  const verify = async (paise) => {
    // Without proof a UPI receipt is flagged rather than waiting: either way it is still to be checked.
    const tab = async (name) => ok(await api.get(`${V}/payment-checks?kind=receipt&tab=${name}`).set(org.auth)).data;
    const c = [...await tab('waiting'), ...await tab('flagged')].find((x) => x.amount === paise);
    expect(c, `a check of ${paise}`).toBeTruthy();
    ok(await api.post(`${V}/payment-checks/${c.id}/verify`).set(org.auth).send({}));
  };

  beforeAll(async () => {
    org = await newOrg('Target rewards org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'TR-CAM', price: 3000, brand: 'Lumen', category: 'Camera 4MP' });
    cable = await product({ name: 'Cable roll', sku: 'TR-CBL', price: 150, brand: 'Wirex', category: 'Cable' });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Orchid Distributors', '9840093001'), await customer('Maple Electronics', '9840093002'), await customer('Hill View Dealer', '9840093003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Orchid person');
    R1 = await tradeLogin(org, d1.id, 'Maple person');
    R2 = await tradeLogin(org, d2.id, 'Hill person');
    sales = await addMember(org, 'sales_executive');
    const gift = async (body) => ok(await api.post(`${V}/rewards/gifts`).set(org.auth).send({ points: 100, ...body }), 201);
    speaker = await gift({ name: 'Speaker', stock: 3 });
    kettle = await gift({ name: 'Kettle', stock: 0 });
    hidden = await gift({ name: 'Old mug', stock: 1 });
    ok(await api.patch(`${V}/rewards/gifts/${hidden.id}`).set(org.auth).send({ active: false }));
  });

  it('checks the reward and the basis when a target is set', async () => {
    const bad = (body, status, text) => add({ partnerIds: [d1.id], name: 'Refused', points: 10, ...body }).then((r) => refused(r, status, text));
    await bad({ rewardType: 'coupon' }, 422, /what the coupon gives/);
    await bad({ rewardType: 'coupon', coupon: { kind: 'percent' } }, 422, /takes off/);
    await bad({ rewardType: 'gift' }, 422, /Choose the gift/);
    await bad({ rewardType: 'benefit' }, 422, /Describe the benefit/);
    await bad({ rewardType: 'points', points: undefined }, 422, /how many bonus points/);
    await bad({ rewardType: 'gift', gift: { giftId: '64b000000000000000000001' } }, 400, /switched on/);
    await bad({ rewardType: 'gift', gift: { giftId: hidden.id } }, 400, /switched on/);
    await bad({ basis: 'group' }, 400, /choose distributors only/);
    await bad({ basis: 'collection', measure: 'qty', goal: 5 }, 400, /counted in rupees/);
    await bad({ basis: 'collection', scope: 'brand', values: ['Lumen'] }, 400, /counted in rupees/);
    expect(await RewardTarget.countDocuments({ tenantId })).toBe(0);
  });

  it('counts a distributor with its dealers as a group, and gives each reward once when closing runs twice', async () => {
    const make = async (key, body) => { T[key] = ok(await add(body), 201).items[0]; };
    await make('coupon', { partnerIds: [d1.id], name: 'Coupon goal', rewardType: 'coupon', coupon: { kind: 'percent', percent: 10, maxDiscount: 500, minValue: 1000, days: 15 } });
    await make('gift', { partnerIds: [d2.id], name: 'Speaker goal', rewardType: 'gift', gift: { giftId: speaker.id, qty: 2 } });
    await make('noStock', { partnerIds: [dist.id], name: 'Kettle goal', measure: 'qty', goal: 1, rewardType: 'gift', gift: { giftId: kettle.id } });
    await make('benefit', { partnerIds: [dist.id], name: 'Trip goal', measure: 'qty', goal: 1, rewardType: 'benefit', benefit: 'Two nights at a hill station' });
    await make('points', { partnerIds: [d2.id], name: 'Points goal', points: 50 });
    await make('group', { partnerIds: [dist.id], name: 'Group goal', basis: 'group', measure: 'qty', goal: 5, points: 70 });
    expect(T.coupon).toMatchObject({ rewardType: 'coupon', points: 0, rewardText: 'Coupon: 10% off (at most ₹500) on ₹1,000 or more before GST, valid 15 days', rewardState: null });
    expect(T.gift.rewardText).toBe('Gift: Speaker ×2');
    expect(await told('New target: Coupon goal')).toBeTruthy();

    // The dealer's purchases count with its distributor's.
    await sell(d1, [{ productId: cam.id, qty: 2 }], R1);
    expect(await one(T.group)).toMatchObject({ achieved: 2, left: 3 });
    await sell(dist, [{ productId: cam.id, qty: 3 }], D);
    expect(await one(T.group)).toMatchObject({ achieved: 5, left: 0, basis: 'group' });
    await sell(d2, [{ productId: cable.id, qty: 1 }], R2);

    const runs = await Promise.all([run(1), run(1)]);
    expect(runs.flat().map((x) => x.id).sort()).toEqual(Object.values(T).map((x) => x.id).sort());
    expect(await run(1)).toEqual([]);

    // The coupon: one, only this dealer's, once, for 15 days from when it was made.
    const made = await RewardCoupon.find({ tenantId }).lean();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ kind: 'percent', percent: 10, maxDiscount: 50000, minValue: 100000, who: 'partners', limitTotal: 1, limitPerPartner: 1, where: 'company', fundedBy: 'company', from: plus(1), to: plus(16) });
    expect(made[0].partnerIds.map(String)).toEqual([d1.id]);
    expect(made[0].code).toMatch(/^GOAL-[A-Z2-9]{6}$/);
    expect(await one(T.coupon)).toMatchObject({ state: 'reached', rewardState: 'given', rewardRef: { code: made[0].code, couponTo: plus(16) } });
    const codes = async (who) => ok(await api.get(`${V}/portal/rewards/coupons`).set(who.auth)).coupons.map((c) => c.code);
    expect(await codes(R1)).toContain(made[0].code);
    expect(await codes(R2)).not.toContain(made[0].code);
    await RewardCoupon.updateOne({ tenantId, _id: made[0]._id }, { $set: { from: TODAY } });
    const check = (buyer) => api.post(`${V}/rewards/coupons/check`).set(org.auth).send({ code: made[0].code, buyerId: buyer.id, lines: [{ productId: cam.id, qty: 1 }] });
    expect(ok(await check(d1)).discount).toBe(30000);
    refused(await check(d2), 409, /is not for/);

    // The gift: one direct order waiting for approval, its units set aside once.
    const orders = await RewardOrder.find({ tenantId, kind: 'direct' }).lean();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ state: 'requested', reason: 'achievement', qty: 2, name: 'Speaker' });
    expect(String(orders[0].partnerId)).toBe(d2.id);
    expect(await RewardGift.findById(speaker.id).setOptions({ crossTenant: true }).lean()).toMatchObject({ stock: 1, reserved: 2 });
    expect(await one(T.gift)).toMatchObject({ rewardState: 'given', rewardRef: { orderNumber: orders[0].number, orderState: 'requested' } });

    // Out of stock and a benefit: owed, nothing made.
    expect(await one(T.noStock)).toMatchObject({ state: 'reached', rewardState: 'owed', rewardRef: null });
    expect(await one(T.benefit)).toMatchObject({ state: 'reached', rewardState: 'owed', rewardText: 'Benefit: Two nights at a hill station' });

    // Points: one ledger line each, and the account moved by that.
    const entries = await RewardEntry.find({ tenantId, kind: 'target' }).lean();
    expect(entries.map((e) => e.points).sort()).toEqual([50, 70]);
    expect((await RewardAccount.findOne({ tenantId, partnerId: dist.id }).lean()).available).toBe(70);
    expect(await told('Target reached: Coupon goal')).toBeTruthy();
    expect(await told('Direct gift waiting for approval')).toBeTruthy();
    expect(await told('Target reward: gift out of stock')).toBeTruthy();
    expect(await told('Target reward to settle by hand')).toBeTruthy();
  });

  it('lets staff give what is still owed: a gift once there is stock, a benefit marked once', async () => {
    const owed = ok(await api.get(`${V}/rewards/targets?state=to_settle`).set(org.auth)).items.map((x) => x.name).sort();
    expect(owed).toEqual(['Kettle goal', 'Trip goal']);
    const giveGift = (t, who = org) => api.post(`${V}/rewards/targets/${t.id}/gift`).set(who.auth);
    const fulfil = (t, body, who = org) => api.post(`${V}/rewards/targets/${t.id}/fulfil`).set(who.auth).send(body);
    refused(await giveGift(T.noStock, sales), 403);
    refused(await fulfil(T.benefit, { note: 'Booked' }, sales), 403);
    refused(await giveGift(T.noStock), 409, /out of stock/);
    ok(await api.post(`${V}/rewards/gifts/${kettle.id}/stock`).set(org.auth).send({ change: 2, note: 'Bought two' }));
    const tries = await Promise.all([giveGift(T.noStock), giveGift(T.noStock)]);
    expect(tries.map((r) => r.status).sort()).toEqual([201, 409]);
    const orders = () => RewardOrder.find({ tenantId, partnerId: dist.id, kind: 'direct' }).sort({ createdAt: 1 }).lean();
    expect(await orders()).toHaveLength(1);
    expect(await RewardGift.findById(kettle.id).setOptions({ crossTenant: true }).lean()).toMatchObject({ stock: 1, reserved: 1 });
    // A rejected order can be made again.
    ok(await api.post(`${V}/rewards/orders/${(await orders())[0]._id}/reject`).set(org.auth).send({ reason: 'Wrong colour' }));
    expect((await one(T.noStock)).rewardRef.orderState).toBe('rejected');
    ok(await giveGift(T.noStock), 201);
    refused(await giveGift(T.noStock), 409, /made already/);
    expect(await orders()).toHaveLength(2);

    // The benefit: marked once, with how; nothing is posted to any account.
    const before = [await RewardEntry.countDocuments({ tenantId }), await Payment.countDocuments({ tenantId })];
    refused(await giveGift(T.benefit), 409);
    refused(await fulfil(T.points, { note: 'Sent' }), 409);
    refused(await fulfil(T.benefit, {}), 422);
    expect(ok(await fulfil(T.benefit, { note: 'Booking sent to the owner' }))).toMatchObject({ rewardState: 'given', fulfilNote: 'Booking sent to the owner' });
    refused(await fulfil(T.benefit, { note: 'Again' }), 409);
    expect([await RewardEntry.countDocuments({ tenantId }), await Payment.countDocuments({ tenantId })]).toEqual(before);

    const mine = ok(await api.get(`${V}/portal/rewards/targets`).set(D.auth)).items;
    const trip = mine.find((x) => x.name === 'Trip goal');
    expect(trip).toMatchObject({ rewardState: 'given' });
    expect(trip).not.toHaveProperty('fulfilNote');
    expect(trip).not.toHaveProperty('fulfilledByName');
    expect(mine.find((x) => x.name === 'Kettle goal').rewardRef.orderNumber).toBe(''); // still waiting for approval

    const other = await newOrg('Another target rewards org');
    await setOrgPlan(other, 'enterprise');
    refused(await giveGift(T.noStock, other), 404);
    refused(await fulfil(T.benefit, { note: 'Not ours' }, other), 404);
  });

  it('counts payment collection from verified money only, and waits a while for money still to be checked', async () => {
    const collect = (p, name, goal, body = {}) => add({ partnerIds: [p.id], name, basis: 'collection', goal, points: 25, ...body }).then((r) => ok(r, 201).items[0]);
    const H = await collect(d1, 'Maple payments', 1500, { points: 90 });
    const s1 = await sell(d1, [{ productId: cam.id, qty: 1 }], R1);
    await pay(s1, 1000);
    expect(await one(H)).toMatchObject({ achieved: 0, pending: 100000 });
    await verify(100000);
    expect(await one(H)).toMatchObject({ achieved: 100000, pending: 0 });

    // What the dealer pays its distributor counts too, once the distributor verifies it.
    const bill = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 3000 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${bill.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/payments`).set(D.auth).send({ buyerId: d1.id, amount: 500, mode: 'UPI', reference: '612345678901' }), 201);
    expect(await one(H)).toMatchObject({ achieved: 100000, pending: 50000 });
    const trade = ok(await api.get(`${V}/portal/trade/payment-checks?side=to_me`).set(D.auth)).data.find((x) => x.amount === 50000);
    ok(await api.post(`${V}/portal/trade/payment-checks/${trade.id}/verify`).set(D.auth).send({}));
    expect(await one(H)).toMatchObject({ achieved: 150000, pct: 100 });

    // Enough recorded but not yet verified: it waits; enough is never going to be there: missed at once.
    const I = await collect(d2, 'Hill payments', 100);
    const J = await collect(d2, 'Hill big payments', 100000);
    const K = await collect(dist, 'Orchid payments', 100);
    const s2 = await sell(d2, [{ productId: cable.id, qty: 1 }], R2);
    await pay(s2, 150);
    const s3 = await sell(dist, [{ productId: cable.id, qty: 1 }], D);
    await pay(s3, 120);
    expect((await run(1)).map((x) => [x.id, x.state]).sort()).toEqual([[H.id, 'reached'], [J.id, 'missed']].sort());
    expect((await RewardTarget.findOne({ tenantId, _id: I.id }).lean()).state).toBe('open');
    await verify(15000);
    expect(await run(1, d2.id)).toEqual([{ id: I.id, state: 'reached', achieved: 15000 }]);
    // Never verified: missed once the wait is over.
    expect(await run(COLLECTION_WAIT_DAYS, dist.id)).toEqual([]);
    expect(await run(COLLECTION_WAIT_DAYS + 1, dist.id)).toEqual([{ id: K.id, state: 'missed', achieved: 0 }]);
    expect((await RewardEntry.find({ tenantId, partnerId: d1.id, kind: 'target' }).lean()).map((e) => e.points)).toEqual([90]);
  });

  it('waits for a payment the partner reported from its portal, which has no money record until it is checked', async () => {
    const L = ok(await add({ partnerIds: [d2.id], name: 'Hill reported payment', basis: 'collection', goal: 500, points: 15 }), 201).items[0];
    ok(await api.post(`${V}/portal/trade/payment-reports`).set(R2.auth).send({ to: 'company', amount: 500, mode: 'Cash' }), 201);
    // ₹150 of the dealer's earlier payment today is verified already; the ₹500 it reported waits.
    expect(await one(L)).toMatchObject({ achieved: 15000, pending: 50000 });
    expect(await run(1, d2.id)).toEqual([]);
    await verify(50000);
    expect(await run(1, d2.id)).toEqual([{ id: L.id, state: 'reached', achieved: 65000 }]);
  });

  it('shows a dealer\'s personal coupon to the distributor it buys from, not to another', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Fern Distributors', phone: '9840093004', company: 'Fern Distributors' }), 201);
    const fern = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    const E = await tradeLogin(org, fern.id, 'Fern person');
    ok(await add({ partnerIds: [d1.id], name: 'Maple coupon on bills', measure: 'qty', goal: 1, rewardType: 'coupon', coupon: { kind: 'amount', amount: 100, where: 'both' } }), 201);
    await run(1, d1.id);
    const coupon = await RewardCoupon.findOne({ tenantId, name: 'Reward: Maple coupon on bills' }).lean();
    const toAgree = async (who) => ok(await api.get(`${V}/portal/rewards/coupons`).set(who.auth)).toAgree.map((x) => x.code);
    expect(await toAgree(D)).toContain(coupon.code);
    expect(await toAgree(E)).not.toContain(coupon.code);
    const agree = (who) => api.post(`${V}/portal/rewards/coupons/${coupon._id}/agree`).set(who.auth);
    refused(await agree(E), 404);
    ok(await agree(D));
  });

  it('gives the reward when the partner reading its targets is what closes one, and lets the reward change before it starts', async () => {
    const make = (name, body) => add({ partnerIds: [d2.id], name, measure: 'qty', goal: 1, ...body }).then((r) => ok(r, 201).items[0]);
    const C = await make('Portal coupon goal', { rewardType: 'coupon', coupon: { kind: 'amount', amount: 50 } });
    const G = await make('Portal gift goal', { rewardType: 'gift', gift: { giftId: kettle.id } });
    const sale = await sell(d2, [{ productId: cable.id, qty: 1 }], R2);
    // The period is over: the sale and both targets are moved to yesterday.
    await TradeTransfer.updateOne({ tenantId, _id: sale.id }, { $set: { date: at(-1) } });
    await RewardTarget.updateMany({ tenantId, _id: { $in: [C.id, G.id] } }, { $set: { from: plus(-1), to: plus(-1) } });
    const mine = ok(await api.get(`${V}/portal/rewards/targets`).set(R2.auth)).items;
    expect(mine.find((x) => x.id === C.id)).toMatchObject({ state: 'reached', rewardState: 'given', rewardRef: { code: expect.stringMatching(/^GOAL-/) } });
    expect(mine.find((x) => x.id === G.id)).toMatchObject({ state: 'reached', rewardState: 'given', rewardRef: { orderState: 'requested' } });
    expect(await RewardOrder.countDocuments({ tenantId, partnerId: d2.id, name: 'Kettle', state: 'requested' })).toBe(1);

    const U = await make('Later goal', { from: plus(5), to: plus(10), rewardType: 'gift', gift: { giftId: speaker.id } });
    const change = async (body) => ok(await api.patch(`${V}/rewards/targets/${U.id}`).set(org.auth).send(body));
    expect(await change({ rewardType: 'coupon', coupon: { kind: 'percent', percent: 5 } })).toMatchObject({ rewardType: 'coupon', rewardText: 'Coupon: 5% off, valid 30 days', points: 0 });
    expect(await change({ rewardType: 'points', points: 30 })).toMatchObject({ rewardType: 'points', rewardText: '30 bonus points', reward: null, points: 30 });
  });
});
