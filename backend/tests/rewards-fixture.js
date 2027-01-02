import { api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { RewardAccount } from '../src/modules/rewards/model.js';
import { closeTargets } from '../src/modules/rewards/targets.js';
import { dayOf, settle } from '../src/modules/rewards/engine.js';

/**
 * One company with a small partner network and a week of Partner Rewards life in it, for the tests of
 * the Overview, the transaction history and the rewards reports (rewards-overview.test.js,
 * rewards-reports.test.js). All names are made up. What happens, in this order:
 *  1. the company sells 2 cameras to the distributor (paid: 50 points counted: 20 base + 30 camera bonus);
 *  2. the distributor sells 1 camera to its dealer (not paid: 35 points waiting: 20 base doubled for dealers + 15 bonus);
 *  3. the company sells 3 cable rolls to a second dealer with a coupon (unpaid: 60 points waiting), then 1 more with a one-use coupon (20 waiting);
 *  4. points by hand: +500 for the first dealer, −20 from the distributor;
 *  5. the distributor's purchase target is reached (+200);
 *  6. the first dealer asks for a gift three times: the first is approved, the second rejected (points given back), the third waits.
 * So, in points: issued 750 (50 on sales, 200 on a target, 500 by hand), redeemed 200, outstanding 745
 * (available 530, waiting 115, reserved 100); in coupons: one running (the other four are stopped, over,
 * not started or used up), discounts of ₹60.
 */

export const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
export const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
export async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
let refN = 0;
const upi = () => `7654${String(Date.now()).slice(-6)}${String(++refN).padStart(2, '0')}`;
const day = (n) => dayOf(new Date(Date.now() + n * 86400_000));
const HOME = { name: 'Bluebird Electronics', phone: '9840091002', address: '12 Market Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' };

export async function rewardsWorld(label = 'Rewards overview org') {
  const org = await newOrg(label);
  await setOrgPlan(org, 'enterprise');
  const tenantId = String(org.user.tenantId);
  const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
  const cam = await product({ name: '4MP Dome Camera', sku: 'RO-CAM', price: 3000, brand: 'Lumen', category: 'Camera 4MP' });
  const cable = await product({ name: 'Cable roll', sku: 'RO-CBL', price: 150, brand: 'Wirex', category: 'Cable' });
  const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
  const [cd, c1, c2] = [await customer('Northwind Distributors', '9840091001'), await customer('Bluebird Electronics', '9840091002'), await customer('Corner Shop Dealer', '9840091003')];
  const dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
  const d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
  const d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
  ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
  const D = await tradeLogin(org, dist.id, 'Northwind person');
  const R1 = await tradeLogin(org, d1.id, 'Bluebird person');
  const R2 = await tradeLogin(org, d2.id, 'Corner person');
  const sales = await addMember(org, 'sales_executive');

  const put = async (body) => ok(await api.put(`${V}/rewards/settings`).set(org.auth).send(body));
  await put({ enabled: true, earnWhen: 'paid' });
  const post = async (path, body, status = 201) => ok(await api.post(`${V}${path}`).set(org.auth).send(body), status);
  await post('/rewards/rules', { name: 'Any product', points: 10 });
  const festival = await post('/rewards/campaigns', { name: 'Festival double', kind: 'multiplier', multiplier: 2, who: 'dealers', from: day(-30), to: day(30) });
  const bonus = await post('/rewards/campaigns', { name: 'Camera bonus', kind: 'bonus', points: 15, who: 'all', scope: 'product', productIds: [cam.id], from: day(-30), to: day(30) });

  const coupon = (body) => post('/rewards/coupons', { kind: 'amount', from: day(-30), to: day(30), ...body });
  const coupons = {
    flat: await coupon({ code: 'FLAT50', name: 'Flat ₹50', amount: 50 }),
    one: await coupon({ code: 'ONEUSE', name: 'One use only', amount: 10, limitTotal: 1 }),
    old: await coupon({ code: 'OLD10', name: 'Over', amount: 10, from: day(-60), to: day(-30) }),
    soon: await coupon({ code: 'SOON10', name: 'Not yet', amount: 10, from: day(5), to: day(40) }),
    stopped: await coupon({ code: 'STOP10', name: 'Stopped', amount: 10 }),
  };
  ok(await api.post(`${V}/rewards/coupons/${coupons.stopped.id}/stop`).set(org.auth));

  const sell = async (buyer, lines, login, extra = {}) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines, ...extra }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    if (login) ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  const resell = async (dealer, login, lines) => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  const pay = async (s) => ok(await api.post(`${V}/payments`).set(org.auth).send({ docId: s.invoice.id, amount: s.total / 100, mode: 'UPI', reference: upi() }), 201);
  const count = () => settle({ tenantId, userName: 'MangoFlo' }, { now: new Date() });

  const s1 = await sell(dist, [{ productId: cam.id, qty: 2, rate: 3000 }], D);
  await pay(s1);
  const s2 = await resell(d1, R1, [{ productId: cam.id, qty: 1, rate: 3000 }]);
  const s3 = await sell(d2, [{ productId: cable.id, qty: 3, rate: 150 }], R2, { couponCode: 'flat50' });
  const s4 = await sell(d2, [{ productId: cable.id, qty: 1, rate: 150 }], R2, { couponCode: 'oneuse' });
  await count();

  const adjust = (p, points, reason) => post(`/rewards/members/${p.id}/adjust`, { points, reason });
  await adjust(d1, 500, 'Anniversary bonus');
  await adjust(dist, -20, 'Correction of a double entry');

  const target = (await post('/rewards/targets', { partnerIds: [dist.id], name: 'First cameras', basis: 'purchases', measure: 'qty', goal: 1, points: 200, from: day(0), to: day(0) })).items[0];
  await closeTargets({ tenantId, userName: 'MangoFlo' }, { now: new Date(Date.now() + 86400_000) });

  const gift = await post('/rewards/gifts', { name: 'Earbuds', points: 100, stock: 5 });
  const redeem = async () => ok(await api.post(`${V}/portal/rewards/gifts/${gift.id}/redeem`).set(R1.auth).send({ qty: 1, address: HOME }), 201);
  const orders = { approved: await redeem(), rejected: await redeem(), waiting: await redeem() };
  await post(`/rewards/orders/${orders.approved.id}/approve`, {}, 200);
  await post(`/rewards/orders/${orders.rejected.id}/reject`, { reason: 'Over this month\'s gift budget' }, 200);

  const account = (p) => RewardAccount.findOne({ tenantId, partnerId: p.id }).lean();
  return { org, tenantId, cam, cable, dist, d1, d2, D, R1, R2, sales, festival, bonus, coupons, gift, orders, sales_: { s1, s2, s3, s4 }, target, account, put, post };
}
