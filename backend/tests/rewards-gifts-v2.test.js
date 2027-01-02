import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { RewardAccount, RewardGift, RewardOrder } from '../src/modules/rewards/model.js';

/**
 * Partner Rewards, gifts v2 (docs/CHANNEL_NETWORK_PLAN.md phase F2): what a gift cost the company (staff only, never null turned
 * into 0), the optional "packed" step between approved and dispatched, a low-stock notice sent once, and a tracking link only for a
 * courier that can be mapped safely.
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
const HOME = { name: 'Bright Dealer', phone: '9840091002', address: '12 Market Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' };

describe('Partner Rewards: gifts v2 (cost, packed, low stock, tracking link)', () => {
  let org, tenantId, dist, dealer, D, R, sales;
  const gifts = {};
  const orders = {};
  const account = (p) => RewardAccount.findOne({ tenantId, partnerId: p.id }).lean();
  const staff = (path, body = {}, auth = org.auth) => api.post(`${V}/rewards/orders/${path}`).set(auth).send(body);
  const redeem = (who, g, body = {}) => api.post(`${V}/portal/rewards/gifts/${g.id}/redeem`).set(who.auth).send({ qty: 1, address: HOME, ...body });
  const makeGift = async (body) => ok(await api.post(`${V}/rewards/gifts`).set(org.auth).send(body), 201);
  const titled = (title) => Notification.countDocuments({ tenantId, title }).setOptions({ crossTenant: true });
  const give = (p, points) => api.post(`${V}/rewards/members/${p.id}/adjust`).set(org.auth).send({ points, reason: 'Opening points' }).then((r) => ok(r, 201));

  beforeAll(async () => {
    org = await newOrg('Gifts v2 org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const customer = async (body) => ok(await api.post(`${V}/customers`).set(org.auth).send(body), 201);
    const cd = await customer({ name: 'Acme Distributors', phone: '9840091001', company: 'Acme Distributors' });
    const c1 = await customer({ name: 'Bright Dealer', phone: '9840091002', company: 'Bright Dealer' });
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Acme person');
    R = await tradeLogin(org, dealer.id, 'Bright person');
    sales = await addMember(org, 'sales_executive');
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true }));
    await give(dist, 5000);
    await give(dealer, 5000);
  });

  it('keeps what a gift cost the company: optional, in paise, never 0, and never shown to a partner', async () => {
    gifts.priced = await makeGift({ name: 'Steel flask', points: 100, stock: 10, purchaseCost: 120.5 });
    expect(gifts.priced).toMatchObject({ purchaseCost: 12050, stockValue: 120500, stock: 10 });
    gifts.plain = await makeGift({ name: 'Paper pad', points: 20, stock: 7 });
    expect(gifts.plain).toMatchObject({ purchaseCost: null, stockValue: null });
    // The cost is money: at least a paisa, or left empty; never stored as 0.
    expect((await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'Free', points: 5, purchaseCost: 0 })).status).toBe(422);
    expect((await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'Negative', points: 5, purchaseCost: -3 })).status).toBe(422);
    expect((await api.post(`${V}/rewards/gifts`).set(sales.auth).send({ name: 'Not mine', points: 5, purchaseCost: 3 })).status).toBe(403);
    expect((await RewardGift.findOne({ tenantId, _id: gifts.plain.id }).lean()).purchaseCost).toBeNull();

    // A gift saved before the field existed has no cost at all: shown as not known, never 0, and left out of the value.
    const old = await RewardGift.collection.insertOne({ tenantId: new mongoose.Types.ObjectId(tenantId), name: 'Old clock', points: 50, stock: 4, reserved: 0, given: 0, stages: ['distributor', 'dealer'], partnerIds: [], active: true, createdAt: new Date(), updatedAt: new Date() });
    const list = ok(await api.get(`${V}/rewards/gifts?limit=100`).set(org.auth));
    expect(list.items.find((g) => g.name === 'Old clock')).toMatchObject({ purchaseCost: null, stockValue: null, lowStockAt: null });
    // Value of the units on hand (10 × ₹120.50); the two gifts with no cost are counted apart.
    expect(list.stock).toEqual({ value: 120500, withoutCost: 2 });

    // A change of the cost, and clearing it (empty): the change applies to later stock values.
    expect(ok(await api.patch(`${V}/rewards/gifts/${gifts.plain.id}`).set(org.auth).send({ purchaseCost: 30 }))).toMatchObject({ purchaseCost: 3000, stockValue: 21000 });
    expect(ok(await api.patch(`${V}/rewards/gifts/${gifts.plain.id}`).set(org.auth).send({ purchaseCost: null }))).toMatchObject({ purchaseCost: null, stockValue: null });
    expect(ok(await api.patch(`${V}/rewards/gifts/${gifts.priced.id}`).set(org.auth).send({ description: 'Insulated' }))).toMatchObject({ purchaseCost: 12050 });
    await RewardGift.collection.deleteOne({ _id: old.insertedId });

    // The Reports centre's gift stock table values the stock (staff: reports.view and rewards.view).
    const rep = ok(await api.get(`${V}/network-reports/gifts`).query({ from: '2020-01-01' }).set(org.auth));
    expect(rep.more[0].rows.find((r) => r.name === 'Steel flask')).toMatchObject({ cost: 12050, value: 120500 });
    expect(rep.more[0].rows.find((r) => r.name === 'Paper pad')).toMatchObject({ cost: null, value: null });

    // A partner never sees it: not in the catalogue, not in its orders, not in its points page, and the staff lists are closed to it.
    const seen = [];
    const o = ok(await redeem(D, gifts.priced), 201);
    seen.push(o, ok(await api.get(`${V}/portal/rewards/gifts`).set(D.auth)), ok(await api.get(`${V}/portal/rewards/orders`).set(D.auth)), ok(await api.get(`${V}/portal/rewards`).set(D.auth)), ok(await api.get(`${V}/portal/rewards/ledger`).set(D.auth)));
    for (const body of seen) {
      const text = JSON.stringify(body);
      expect(text).not.toMatch(/purchaseCost|stockValue|lowStockAt|12050|120500/);
    }
    expect((await api.get(`${V}/rewards/gifts`).set(D.auth)).status).toBe(403);
    // The approved gift order the staff see carries no cost either (it is the gift's, not the order's).
    expect(JSON.stringify(ok(await api.get(`${V}/rewards/orders/${o.id}`).set(org.auth)))).not.toMatch(/purchaseCost|12050/);
    orders.flask = o;
    await staff(`${o.id}/reject`, { reason: 'Test clean-up' });
  });

  it('packs a gift between approval and dispatch; dispatching straight from approval still works', async () => {
    gifts.watch = await makeGift({ name: 'Smart watch', points: 1000, stock: 5 });
    const ask = async (who) => ok(await redeem(who, gifts.watch), 201);
    const a = await ask(D);
    // Not before it is approved.
    expect((await staff(`${a.id}/pack`)).status).toBe(409);
    ok(await staff(`${a.id}/approve`));
    // Only someone who manages rewards packs it.
    expect((await staff(`${a.id}/pack`, {}, sales.auth)).status).toBe(403);
    const packed = ok(await staff(`${a.id}/pack`, { note: 'Boxed with the brochure' }));
    expect(packed).toMatchObject({ state: 'packed', packedAt: expect.any(String) });
    expect(packed.history.map((h) => h.state)).toEqual(['requested', 'approved', 'packed']);
    expect(packed.history[2].text).toBe('Packed: Boxed with the brochure');
    expect((await staff(`${a.id}/pack`)).status).toBe(409); // once
    expect(await titled('Your gift is being packed')).toBe(1);

    // The partner sees it as being packed, cannot cancel or confirm it yet; its report says so too.
    const mine = ok(await api.get(`${V}/portal/rewards/orders`).set(D.auth)).items.find((x) => x.id === a.id);
    expect(mine).toMatchObject({ state: 'packed', canCancel: false, canConfirm: false });
    expect((await api.post(`${V}/portal/rewards/orders/${a.id}/cancel`).set(D.auth)).status).toBe(409);
    expect((await api.post(`${V}/portal/rewards/orders/${a.id}/delivered`).set(D.auth).send({})).status).toBe(409);

    // Waiting to be dispatched counts packed ones; the filters find them.
    const open = ok(await api.get(`${V}/rewards/orders?state=open`).set(org.auth));
    expect(open.items.map((x) => x.id)).toContain(a.id);
    expect(open.counts).toEqual({ requests: 0, direct: 0, toDispatch: 1, onTheWay: 0 });
    expect(ok(await api.get(`${V}/rewards/orders?state=to_dispatch`).set(org.auth)).items.map((x) => x.id)).toEqual([a.id]);
    expect(ok(await api.get(`${V}/rewards/orders?state=packed`).set(org.auth)).total).toBe(1);
    expect(ok(await api.get(`${V}/rewards/orders?state=approved`).set(org.auth)).total).toBe(0);

    // Dispatched from packed, then received by the partner.
    const sent = ok(await staff(`${a.id}/dispatch`, { carrier: 'Local transporter', tracking: 'LT-4471' }));
    expect(sent).toMatchObject({ state: 'dispatched', carrier: 'Local transporter', tracking: 'LT-4471', track: null });
    const got = ok(await api.post(`${V}/portal/rewards/orders/${a.id}/delivered`).set(D.auth).send({}));
    expect(got).toMatchObject({ state: 'delivered' });
    expect(got.history.map((h) => h.state)).toEqual(['requested', 'approved', 'packed', 'dispatched', 'delivered']);

    // An order that is not packed goes from approved to dispatched as it always did.
    const b = await ask(R);
    ok(await staff(`${b.id}/approve`));
    expect(ok(await staff(`${b.id}/dispatch`, { carrier: 'By hand' }))).toMatchObject({ state: 'dispatched' });
    ok(await staff(`${b.id}/deliver`, {}));

    // A packed order can still be cancelled by the company before dispatch: points and stock go back.
    const before = await account(dist);
    const stock0 = (await RewardGift.findOne({ tenantId, _id: gifts.watch.id }).lean()).stock;
    const c = await ask(D);
    ok(await staff(`${c.id}/approve`));
    ok(await staff(`${c.id}/pack`));
    expect(await account(dist)).toMatchObject({ available: before.available - 1000, redeemed: before.redeemed + 1000 });
    const cancelled = ok(await staff(`${c.id}/cancel`, { reason: 'Damaged while packing' }));
    expect(cancelled.state).toBe('cancelled');
    expect(await account(dist)).toMatchObject({ available: before.available, redeemed: before.redeemed, reserved: 0 });
    expect((await RewardGift.findOne({ tenantId, _id: gifts.watch.id }).lean())).toMatchObject({ stock: stock0, reserved: 0 });
    expect(await titled('Gift order cancelled')).toBeGreaterThan(0);

    // A gift that goes with a sale is packed with the shipment, not on its own.
    const d = await ask(R);
    ok(await staff(`${d.id}/approve`));
    await RewardOrder.updateOne({ tenantId, _id: d.id }, { $set: { transferId: new mongoose.Types.ObjectId(), saleNumber: 'INV-T-1' } });
    const refused = await staff(`${d.id}/pack`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/packed with the shipment/);
    ok(await staff(`${d.id}/cancel`, { reason: 'Test clean-up' }));
  });

  it('tells the people who approve gifts once when the stock falls to the level, and again only after it has been above it', async () => {
    gifts.low = await makeGift({ name: 'Desk lamp', points: 10, stock: 5, lowStockAt: 2 });
    expect(gifts.low).toMatchObject({ lowStockAt: 2 });
    expect(await titled('Gift stock is low')).toBe(0);
    const ask = () => redeem(D, gifts.low).then((r) => ok(r, 201));
    await ask(); // 4 free
    await ask(); // 3 free
    expect(await titled('Gift stock is low')).toBe(0);
    await ask(); // 2 free: at the level
    expect(await titled('Gift stock is low')).toBe(1);
    const note = await Notification.findOne({ tenantId, title: 'Gift stock is low' }).setOptions({ crossTenant: true }).lean();
    expect(note.body).toMatch(/Desk lamp: 2 left to give/);
    expect(note.link).toBe('/rewards?tab=gifts&view=catalogue'); // opens the catalogue, where stock is added
    await ask(); // 1 free: already told
    await ask(); // none
    expect(await titled('Gift stock is low')).toBe(1);
    // Stock added above the level arms it again; falling to it tells again, by hand too.
    ok(await api.post(`${V}/rewards/gifts/${gifts.low.id}/stock`).set(org.auth).send({ change: 10, note: 'New batch' }));
    expect(await titled('Gift stock is low')).toBe(1);
    ok(await api.post(`${V}/rewards/gifts/${gifts.low.id}/stock`).set(org.auth).send({ change: -9, note: 'Damaged in the store' }));
    expect(await titled('Gift stock is low')).toBe(2);
    // A direct gift from the stock counts too (it takes from the free stock): 2 → 1 free, already told.
    ok(await api.post(`${V}/rewards/direct-gifts`).set(org.auth).send({ partnerId: dealer.id, giftId: gifts.low.id, reason: 'festival' }), 201);
    expect(await titled('Gift stock is low')).toBe(2);

    // A gift made at or below its own level is not "running low"; a level set on a gift already below it does not tell either.
    const already = await makeGift({ name: 'Last pens', points: 5, stock: 1, lowStockAt: 3 });
    expect(await titled('Gift stock is low')).toBe(2);
    expect((await api.patch(`${V}/rewards/gifts/${gifts.plain.id}`).set(org.auth).send({ lowStockAt: 9 })).status).toBe(200);
    expect(await titled('Gift stock is low')).toBe(2);
    // No level, no notice; a switched-off gift is not chased.
    const none = await makeGift({ name: 'Plain cups', points: 5, stock: 3 });
    await api.post(`${V}/rewards/gifts/${none.id}/stock`).set(org.auth).send({ change: -3, note: 'All gone' });
    expect(await titled('Gift stock is low')).toBe(2);
    expect((await api.patch(`${V}/rewards/gifts/${already.id}`).set(org.auth).send({ lowStockAt: -1 })).status).toBe(422);
    // Only the people who approve are told: the sales person is not.
    expect(await Notification.countDocuments({ tenantId, title: 'Gift stock is low', userId: sales.id }).setOptions({ crossTenant: true })).toBe(0);
  });

  it('links the courier\'s own tracking page only for a courier it knows; otherwise the number stays plain text', async () => {
    gifts.tag = await makeGift({ name: 'Key tag', points: 10, stock: 10 });
    const dispatch = async (carrier, tracking) => {
      const o = ok(await redeem(R, gifts.tag), 201);
      ok(await staff(`${o.id}/approve`));
      return ok(await staff(`${o.id}/dispatch`, { carrier, tracking }));
    };
    const fedex = await dispatch('FedEx', '7712 3456 9012');
    expect(fedex.track).toMatchObject({ courier: 'FedEx', withNumber: true, url: 'https://www.fedex.com/fedextrack/?trknbr=771234569012' });
    const bluedart = await dispatch('Blue Dart', '55512345');
    expect(bluedart.track).toMatchObject({ courier: 'Blue Dart', withNumber: false, url: 'https://www.bluedart.com/tracking' });
    const local = await dispatch('Ravi Transport', 'RT-77');
    expect(local).toMatchObject({ carrier: 'Ravi Transport', tracking: 'RT-77', track: null });
    const noNumber = await dispatch('DTDC', undefined);
    expect(noNumber.track).toBeNull(); // no number, nothing to track
    // The partner gets the same link.
    const mine = ok(await api.get(`${V}/portal/rewards/orders?limit=100`).set(R.auth)).items;
    expect(mine.find((x) => x.id === fedex.id).track.url).toBe('https://www.fedex.com/fedextrack/?trknbr=771234569012');
    expect(mine.find((x) => x.id === local.id).track).toBeNull();
    // A link is never built from text that is not a number of the courier: it is encoded.
    const odd = await dispatch('FedEx', 'x&y=1 "z"');
    expect(odd.track.url).toBe('https://www.fedex.com/fedextrack/?trknbr=x%26y%3D1%22z%22');
  });
});
