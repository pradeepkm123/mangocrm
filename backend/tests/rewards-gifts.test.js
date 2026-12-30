import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { RewardAccount, RewardGift, RewardGiftMove } from '../src/modules/rewards/model.js';

/**
 * Partner Rewards, F2 (docs/CHANNEL_NETWORK_PLAN.md phase F): the gift catalogue and its stock log,
 * who may ask for which gift, redemptions that reserve points and stock in one transaction (two at
 * once cannot overspend either), approval, rejection, cancellation, dispatch and delivery, direct gifts
 * without points, and the gift orders waiting on the company (the overview and the dashboard).
 */
useTestApp();

const V = '/api/v1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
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
const HOME = { name: 'Mani Dealer', phone: '9840082002', address: '12 Market Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' };

describe('Partner Rewards: gifts, redemptions and direct gifts', () => {
  let org, tenantId, dist, d1, d2, D, R1, R2, sales;
  const gifts = {};
  const account = async (p) => RewardAccount.findOne({ tenantId, partnerId: p.id }).lean();
  const stockOf = (g) => RewardGift.findOne({ tenantId, _id: g.id }).lean();
  const catalogue = async (who) => ok(await api.get(`${V}/portal/rewards/gifts`).set(who.auth));
  const redeem = (who, g, body = {}) => api.post(`${V}/portal/rewards/gifts/${g.id}/redeem`).set(who.auth).send({ qty: 1, address: HOME, ...body });
  const myOrders = async (who) => ok(await api.get(`${V}/portal/rewards/orders`).set(who.auth)).items;
  const staff = (path, body = {}, auth = org.auth) => api.post(`${V}/rewards/orders/${path}`).set(auth).send(body);
  const told = (title) => Notification.exists({ tenantId, title }).setOptions({ crossTenant: true });

  beforeAll(async () => {
    org = await newOrg('Gifts org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const customer = async (body) => ok(await api.post(`${V}/customers`).set(org.auth).send(body), 201);
    const cd = await customer({ name: 'Parthi Distributor', phone: '9840082001', company: 'Parthi Distributor', address: '1 Anna Salai', shippingAddress: '7 Godown Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002' });
    const c1 = await customer({ name: 'Mani Dealer', phone: '9840082002', company: 'Mani Dealer' });
    const c2 = await customer({ name: 'Solo Dealer', phone: '9840082003', company: 'Solo Dealer' });
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Parthi person');
    R1 = await tradeLogin(org, d1.id, 'Mani person');
    R2 = await tradeLogin(org, d2.id, 'Solo person');
    sales = await addMember(org, 'sales_executive');
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true }));
    // Points by hand: the distributor's count for its tier (Silver from 2,500).
    const give = (p, points, qualifying = false) => api.post(`${V}/rewards/members/${p.id}/adjust`).set(org.auth).send({ points, reason: 'Opening points', qualifying }).then((r) => ok(r, 201));
    await give(dist, 3000, true);
    await give(d1, 1000);
    await give(d2, 500);
  });

  it('keeps a gift catalogue with its stock log, and shows each partner only the gifts for it', async () => {
    const photo = ok(await api.post(`${V}/files`).set(org.auth).field('purpose', 'rewards.gift').attach('file', PNG, { filename: 'watch.png', contentType: 'image/png' }), 201);
    const gift = async (body, status = 201) => ok(await api.post(`${V}/rewards/gifts`).set(org.auth).send(body), status);
    gifts.watch = await gift({ name: 'Smart watch', description: 'Fitness band with calls', points: 1000, stock: 3, photoId: photo.id });
    expect(gifts.watch).toMatchObject({ points: 1000, stock: 3, reserved: 0, given: 0, stages: ['distributor', 'dealer'], active: true });
    expect(gifts.watch.photo?.url).toBeTruthy();
    gifts.mug = await gift({ name: 'Gold mug', points: 200, stock: 10, minTier: 'gold' });
    gifts.kit = await gift({ name: 'Dealer kit', points: 300, stock: 5, stages: ['dealer'] });
    gifts.mani = await gift({ name: 'For Mani only', points: 100, stock: 2, partnerIds: [d1.id] });
    gifts.old = await gift({ name: 'Old offer', points: 50, stock: 5, from: '2026-01-01', to: '2026-01-31' });
    gifts.off = await gift({ name: 'Switched off', points: 50, stock: 5, active: false });
    gifts.last = await gift({ name: 'Last one', points: 10, stock: 1 });
    // The checks.
    expect((await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'No such tier', points: 10, minTier: 'nope' })).status).toBe(400);
    expect((await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'Free', points: 0 })).status).toBe(422);
    expect((await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'Nobody', points: 10, partnerIds: ['64b000000000000000000001'] })).status).toBe(400);
    expect((await api.post(`${V}/rewards/gifts`).set(sales.auth).send({ name: 'Not mine', points: 10 })).status).toBe(403);
    // A change of a few fields keeps the rest.
    expect(ok(await api.patch(`${V}/rewards/gifts/${gifts.kit.id}`).set(org.auth).send({ description: 'Banner, stickers and a T-shirt' }))).toMatchObject({ points: 300, stock: 5, stages: ['dealer'], description: 'Banner, stickers and a T-shirt' });

    // Stock by hand, with why; never below what is free.
    expect(ok(await api.post(`${V}/rewards/gifts/${gifts.watch.id}/stock`).set(org.auth).send({ change: 2, note: 'Second batch' }))).toMatchObject({ stock: 5 });
    expect((await api.post(`${V}/rewards/gifts/${gifts.watch.id}/stock`).set(org.auth).send({ change: -6, note: 'Too many' })).status).toBe(409);
    expect((await api.post(`${V}/rewards/gifts/${gifts.watch.id}/stock`).set(org.auth).send({ change: -1 })).status).toBe(422);
    expect(ok(await api.get(`${V}/rewards/gifts/${gifts.watch.id}/stock`).set(org.auth)).items.map((m) => [m.kind, m.qty, m.stock])).toEqual([['added', 2, 5], ['added', 3, 3]]);

    // Who sees what: kind, chosen partners, dates and on/off; a higher tier's gift shows, locked.
    const names = (c) => Object.fromEntries(c.items.map((g) => [g.name, g.lockedTo]));
    const forD = await catalogue(D);
    expect(names(forD)).toEqual({ 'Last one': null, 'Gold mug': 'Gold', 'Smart watch': null });
    expect(forD).toMatchObject({ enabled: true, available: 3000, tier: { name: 'Silver' }, address: { name: 'Parthi Distributor', phone: '9840082001', address: '7 Godown Street', city: 'Chennai', pincode: '600002' } });
    expect(names(await catalogue(R1))).toEqual({ 'Last one': null, 'For Mani only': null, 'Gold mug': 'Gold', 'Dealer kit': null, 'Smart watch': null });
    const forR2 = await catalogue(R2);
    expect(names(forR2)).toEqual({ 'Last one': null, 'Gold mug': 'Gold', 'Dealer kit': null, 'Smart watch': null });
    expect(forR2.items.find((g) => g.name === 'Smart watch')).toMatchObject({ points: 1000, needed: 500, stock: 5 });
  });

  it('reserves points and stock in one go: two requests at once cannot overspend either', async () => {
    // Refusals: a higher tier, not enough points, a gift not for it.
    expect((await redeem(D, gifts.mug)).status).toBe(409);
    const short = await redeem(R2, gifts.watch);
    expect(short.status).toBe(409);
    expect(short.body.error.message).toMatch(/You have 500 points available; this needs 1,000/);
    expect((await redeem(D, gifts.kit)).status).toBe(404);
    expect((await redeem(D, gifts.off)).status).toBe(404);
    expect((await redeem(R1, gifts.watch, { address: { ...HOME, pincode: '12' } })).status).toBe(422);

    // The dealer has points for one watch and asks twice at once.
    const both = await Promise.all([redeem(R1, gifts.watch), redeem(R1, gifts.watch)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    gifts.r1Order = both.find((r) => r.status === 201).body.data;
    expect(gifts.r1Order).toMatchObject({ kind: 'redemption', state: 'requested', points: 1000, qty: 1, canCancel: true, address: { city: 'Chennai', pincode: '600001' } });
    expect(gifts.r1Order.number).toMatch(/^GR-\d{5}$/);
    expect(await account(d1)).toMatchObject({ available: 0, reserved: 1000, redeemed: 0 });
    expect(await stockOf(gifts.watch)).toMatchObject({ stock: 4, reserved: 1 });

    // Two partners ask for the last unit at once.
    const last = await Promise.all([redeem(D, gifts.last), redeem(R2, gifts.last)]);
    expect(last.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await stockOf(gifts.last)).toMatchObject({ stock: 0, reserved: 1 });
    const winner = last[0].status === 201 ? dist : d2;
    gifts.lastByD = winner === dist;
    gifts.lastOrder = last.find((r) => r.status === 201).body.data;
    expect((await account(winner)).reserved).toBe(10);

    // The ledger shows the points out, waiting for approval; staff are told.
    const [line] = ok(await api.get(`${V}/portal/rewards/ledger`).set(R1.auth)).items;
    expect(line).toMatchObject({ kind: 'redeemed', points: -1000, balance: 0, text: `Gift request ${gifts.r1Order.number}: Smart watch`, approval: { how: 'Waiting for approval' } });
    expect(await told('Gift request waiting')).toBeTruthy();
  });

  it('approves, dispatches and delivers a redemption; each step once, by the right people', async () => {
    const id = gifts.r1Order.id;
    expect((await staff(`${id}/approve`, {}, sales.auth)).status).toBe(403);
    expect((await staff(`${id}/dispatch`)).status).toBe(409); // still waiting for approval
    const approved = await Promise.all([staff(`${id}/approve`), staff(`${id}/approve`)]);
    expect(approved.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await account(d1)).toMatchObject({ available: 0, reserved: 0, redeemed: 1000 });
    const [line] = ok(await api.get(`${V}/portal/rewards/ledger`).set(R1.auth)).items;
    expect(line.approval).toMatchObject({ how: 'Approved', byName: '' }); // partners never see the person
    const staffLine = ok(await api.get(`${V}/rewards/ledger?partnerId=${d1.id}`).set(org.auth)).items[0];
    expect(staffLine.approval.how).toBe('Approved');
    expect(staffLine.approval.byName).toBeTruthy();
    expect(await told('Gift request approved')).toBeTruthy();
    expect((await api.post(`${V}/portal/rewards/orders/${id}/cancel`).set(R1.auth)).status).toBe(409); // approved: too late

    const sent = ok(await staff(`${id}/dispatch`, { carrier: 'DTDC', tracking: 'D123456' }));
    expect(sent).toMatchObject({ state: 'dispatched', carrier: 'DTDC', tracking: 'D123456' });
    expect(await stockOf(gifts.watch)).toMatchObject({ stock: 4, reserved: 0, given: 1 });
    expect(await told('A gift is on its way to you')).toBeTruthy();
    expect((await api.post(`${V}/portal/rewards/orders/${id}/delivered`).set(R2.auth).send({})).status).toBe(404); // not its order
    const got = ok(await api.post(`${V}/portal/rewards/orders/${id}/delivered`).set(R1.auth).send({ note: 'Received in good shape' }));
    expect(got).toMatchObject({ state: 'delivered', deliveredBy: 'partner', canConfirm: false });
    expect(got.history.map((h) => h.state)).toEqual(['requested', 'approved', 'dispatched', 'delivered']);
    expect(got.history.find((h) => h.state === 'approved').byName).toBe('');
    expect((await api.post(`${V}/portal/rewards/orders/${id}/delivered`).set(R1.auth).send({})).status).toBe(409);
    expect(ok(await api.get(`${V}/rewards/gifts/${gifts.watch.id}/stock`).set(org.auth)).items.map((m) => m.kind)).toEqual(['dispatched', 'reserved', 'added', 'added']);
  });

  it('gives points and stock back when a request is rejected or cancelled', async () => {
    const before = (await account(dist)).available;
    const o = ok(await redeem(D, gifts.watch, { qty: 2 }), 201);
    expect((await account(dist)).available).toBe(before - 2000);
    expect((await staff(`${o.id}/reject`, { reason: '' })).status).toBe(422);
    const no = ok(await staff(`${o.id}/reject`, { reason: 'Only one a partner this quarter' }));
    expect(no).toMatchObject({ state: 'rejected', decisionNote: 'Only one a partner this quarter' });
    expect((await account(dist)).available).toBe(before);
    expect(await stockOf(gifts.watch)).toMatchObject({ stock: 4, reserved: 0 });
    const [back] = ok(await api.get(`${V}/portal/rewards/ledger`).set(D.auth)).items;
    expect(back).toMatchObject({ kind: 'released', points: 2000, balance: before, note: 'Only one a partner this quarter', approval: { how: 'Rejected' } });
    expect(await told('Gift request not approved')).toBeTruthy();

    // The partner cancels its own request while it waits; another partner cannot.
    const mine = ok(await redeem(D, gifts.watch), 201);
    expect((await api.post(`${V}/portal/rewards/orders/${mine.id}/cancel`).set(R1.auth)).status).toBe(404);
    expect(ok(await api.post(`${V}/portal/rewards/orders/${mine.id}/cancel`).set(D.auth))).toMatchObject({ state: 'cancelled', canCancel: false });
    expect((await account(dist)).available).toBe(before);

    // The company cancels an approved order it cannot send: the points spent come back.
    const third = ok(await redeem(D, gifts.watch), 201);
    ok(await staff(`${third.id}/approve`));
    expect((await account(dist)).redeemed).toBe(1000);
    expect((await staff(`${third.id}/reject`, { reason: 'Too late' })).status).toBe(409);
    ok(await staff(`${third.id}/cancel`, { reason: 'Out of production' }));
    expect(await account(dist)).toMatchObject({ available: before, redeemed: 0 });
    expect(await stockOf(gifts.watch)).toMatchObject({ stock: 4, reserved: 0, given: 1 });
    expect(await told('Gift order cancelled')).toBeTruthy();

    // Each partner lists its own orders only.
    expect((await myOrders(D)).map((x) => x.state).sort()).toEqual(['cancelled', 'cancelled', 'rejected', ...(gifts.lastByD ? ['requested'] : [])].sort());
    expect((await myOrders(R1)).map((x) => x.id)).toEqual([gifts.r1Order.id]);
  });

  it('sends direct gifts without points after approval, from the stock or as a named item', async () => {
    const direct = (body, auth = org.auth) => api.post(`${V}/rewards/direct-gifts`).set(auth).send(body);
    expect((await direct({ partnerId: d2.id, giftId: gifts.watch.id, itemName: 'Both', reason: 'festival' })).status).toBe(422);
    expect((await direct({ partnerId: d2.id, reason: 'festival' })).status).toBe(422);
    expect((await direct({ partnerId: d2.id, itemName: 'Sweets', reason: 'birthday' })).status).toBe(422);
    expect((await direct({ partnerId: d2.id, itemName: 'Sweets', reason: 'festival' }, sales.auth)).status).toBe(403);
    expect((await direct({ partnerId: d2.id, giftId: gifts.watch.id, qty: 9, reason: 'festival' })).status).toBe(409);

    const watch = ok(await direct({ partnerId: d2.id, giftId: gifts.watch.id, reason: 'festival', note: 'Diwali' }), 201);
    expect(watch).toMatchObject({ kind: 'direct', state: 'requested', points: 0, reason: 'festival', name: 'Smart watch', address: { name: 'Solo Dealer', phone: '9840082003' } });
    expect(watch.number).toMatch(/^DG-\d{5}$/);
    expect(await stockOf(gifts.watch)).toMatchObject({ stock: 3, reserved: 1 });
    const sweets = ok(await direct({ partnerId: dist.id, itemName: 'Diwali sweets box', qty: 3, reason: 'festival', address: { ...HOME, name: 'Parthi office' } }), 201);
    expect(sweets).toMatchObject({ gift: null, qty: 3, address: { name: 'Parthi office' } });
    // The partner sees a direct gift only once it is approved; no points move.
    expect((await myOrders(R2)).some((x) => x.id === watch.id)).toBe(false);
    const r2 = (await account(d2)).available;
    ok(await staff(`${watch.id}/approve`));
    expect((await myOrders(R2)).find((x) => x.id === watch.id)).toMatchObject({ state: 'approved', canCancel: false });
    expect((await api.post(`${V}/portal/rewards/orders/${watch.id}/cancel`).set(R2.auth)).status).toBe(404);
    ok(await staff(`${sweets.id}/reject`, { reason: 'Sent by courier already' }));
    expect((await myOrders(D)).some((x) => x.id === sweets.id)).toBe(false);
    // Approved, then cancelled: the partner was told, so it keeps seeing it.
    const cake = ok(await direct({ partnerId: d2.id, itemName: 'Anniversary cake', reason: 'anniversary' }), 201);
    ok(await staff(`${cake.id}/approve`));
    ok(await staff(`${cake.id}/cancel`, { reason: 'The bakery closed' }));
    expect((await myOrders(R2)).find((x) => x.id === cake.id)).toMatchObject({ state: 'cancelled', decisionNote: 'The bakery closed', canConfirm: false });
    expect((await api.post(`${V}/portal/rewards/orders/${sweets.id}/delivered`).set(D.auth).send({})).status).toBe(404); // never seen by it

    ok(await staff(`${watch.id}/dispatch`, { carrier: 'Hand delivery' }));
    const n = await Notification.find({ tenantId, title: 'A gift is on its way to you' }).setOptions({ crossTenant: true }).lean();
    expect(n.some((x) => /Festival gift from the company: Smart watch/.test(x.body))).toBe(true);
    expect(ok(await staff(`${watch.id}/deliver`, { note: 'Handed over at the shop' }))).toMatchObject({ state: 'delivered', deliveredBy: 'staff' });
    expect((await account(d2)).available).toBe(r2);
    expect(await stockOf(gifts.watch)).toMatchObject({ stock: 3, reserved: 0, given: 2 });
    expect(await RewardGiftMove.countDocuments({ tenantId, giftId: gifts.watch.id })).toBe(12);
  });

  it('counts gift orders waiting on the company, and keeps each side to its own pages', async () => {
    const waitingDirect = ok(await api.post(`${V}/rewards/direct-gifts`).set(org.auth).send({ partnerId: d1.id, itemName: 'Welcome hamper', reason: 'welcome' }), 201);
    await api.post(`${V}/rewards/members/${d1.id}/adjust`).set(org.auth).send({ points: 300, reason: 'For the kit' });
    const kit = ok(await redeem(R1, gifts.kit), 201);
    const list = ok(await api.get(`${V}/rewards/orders?state=open`).set(org.auth));
    // Waiting: the last unit's request, the kit's request and the hamper.
    expect(list.items.map((x) => x.id).sort()).toEqual([gifts.lastOrder.id, kit.id, waitingDirect.id].sort());
    expect(list.counts).toEqual({ requests: 2, direct: 1, toDispatch: 0, onTheWay: 0 });
    expect(list.items.find((x) => x.id === kit.id)).toMatchObject({ partner: { name: 'Mani Dealer', kind: 'dealer' }, points: 300 });
    ok(await staff(`${kit.id}/approve`));
    const o = ok(await api.get(`${V}/rewards/overview`).set(org.auth));
    expect(o.gifts).toEqual({ requests: 1, direct: 1, toDispatch: 1, onTheWay: 0 });
    // Spent on gifts: the watch and the kit, and the last unit still waiting (its points are out of the partner's hands).
    expect(o.period.redeemed).toBe(1000 + 300 + 10);
    const dash = ok(await api.get(`${V}/partners/dashboard?range=month`).set(org.auth));
    expect(dash.gifts).toEqual({ requests: 1, direct: 1, toDispatch: 1, onTheWay: 0 });
    const salesDash = await api.get(`${V}/partners/dashboard?range=month`).set(sales.auth);
    if (salesDash.status === 200) expect(salesDash.body.data.gifts).toBeUndefined();
    expect(ok(await api.get(`${V}/rewards/orders/${waitingDirect.id}`).set(org.auth))).toMatchObject({ kind: 'direct', reason: 'welcome', state: 'requested' });

    // Staff pages are closed to partner logins and the portal to staff; a paused programme takes no requests.
    expect((await api.get(`${V}/rewards/gifts`).set(D.auth)).status).toBe(403);
    expect((await api.get(`${V}/rewards/orders`).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/rewards/gifts`).set(org.auth)).status).toBe(403);
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: false }));
    expect((await redeem(R2, gifts.kit)).status).toBe(409);
    expect((await catalogue(R2)).enabled).toBe(false);
  });
});
