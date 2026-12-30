import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { ReturnNote, TradeTransfer } from '../src/modules/partners/model.js';
import { RewardCoupon, RewardCouponUse } from '../src/modules/rewards/model.js';

/**
 * Partner Rewards, F3 (docs/CHANNEL_NETWORK_PLAN.md phase F): coupons of a percentage, an amount or
 * free units; their conditions (value, units, products, first purchase), who may use them (kinds,
 * chosen partners, one distributor's dealers, a lowest tier) and where (the company, distributors
 * that agreed). The discount is taken off before GST, on the company's invoice and on a distributor's
 * bill; limits hold when two sales race for the last use; a cancelled sale gives its use back; a
 * return is credited at the discounted price; an order carries the coupon its buyer picked.
 */
useTestApp();

const V = '/api/v1';
const FROM = '2026-01-01';
const TO = '2099-12-31';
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

describe('Partner Rewards: coupons', () => {
  let org, tenantId, cam, cable, dist, d1, d2, D, R1, R2, sales, sold;
  const C = {};
  const couponOf = (code) => RewardCoupon.findOne({ tenantId, code }).lean();
  const sell = (buyer, lines, extra = {}) => api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines, ...extra });
  const resell = (dealer, lines, extra = {}) => api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines, ...extra });
  const check = (code, buyer, lines) => api.post(`${V}/rewards/coupons/check`).set(org.auth).send({ code, buyerId: buyer.id, lines });
  const portalCheck = (who, code, buyer, lines) => api.post(`${V}/portal/rewards/coupons/check`).set(who.auth).send({ code, buyerId: buyer.id, lines });
  const mine = async (who) => ok(await api.get(`${V}/portal/rewards/coupons`).set(who.auth));
  const codes = (list) => list.map((c) => c.code).sort();

  beforeAll(async () => {
    org = await newOrg('Coupons org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'CP-CAM', price: 3000, brand: 'Lumen', category: 'Camera 4MP' });
    cable = await product({ name: 'Cable roll', sku: 'CP-CBL', price: 150, brand: 'Wirex', category: 'Cable' });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Parthi Distributor', '9840083001'), await customer('Mani Dealer', '9840083002'), await customer('Solo Dealer', '9840083003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Parthi person');
    R1 = await tradeLogin(org, d1.id, 'Mani person');
    R2 = await tradeLogin(org, d2.id, 'Solo person');
    sales = await addMember(org, 'sales_executive');
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true }));
  });

  it('makes coupons with their checks, and shows each partner the coupons for it', async () => {
    const add = async (body, status = 201) => ok(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ from: FROM, to: TO, ...body }), status);
    C.cam = await add({ code: 'cam10', name: 'Lumen cameras', kind: 'percent', percent: 10, maxDiscount: 500, scope: 'brand', values: ['Lumen'], where: 'both' });
    expect(C.cam).toMatchObject({ code: 'CAM10', kind: 'percent', percent: 10, maxDiscount: 50000, scope: 'brand', values: ['Lumen'], who: 'all', where: 'both', state: 'active', used: 0, offer: '10% off (at most ₹500)' });
    C.flat = await add({ code: 'FLAT300', name: 'For dealers', kind: 'amount', amount: 300, minValue: 2000, who: 'dealers' });
    expect(C.flat).toMatchObject({ amount: 30000, minValue: 200000, where: 'company' });
    C.free = await add({ code: 'CABLEFREE', name: 'Two rolls free', kind: 'free', freeProductId: cable.id, freeQty: 2, scope: 'product', productIds: [cam.id], minQty: 4, who: 'partners', partnerIds: [d2.id] });
    expect(C.free).toMatchObject({ freeProduct: { name: 'Cable roll' }, freeQty: 2, products: [{ name: '4MP Dome Camera' }], partners: [{ name: 'Solo Dealer' }], offer: '2 × Cable roll free' });
    C.first = await add({ code: 'FIRST5', name: 'First purchase', kind: 'percent', percent: 5, firstOnly: true });
    C.gold = await add({ code: 'GOLD20', name: 'Gold members', kind: 'percent', percent: 20, minTier: 'gold' });
    C.last = await add({ code: 'LAST1', name: 'Only one', kind: 'amount', amount: 100, limitTotal: 1 });
    C.once = await add({ code: 'ONCE', name: 'Once each', kind: 'amount', amount: 50, limitPerPartner: 1 });
    C.soon = await add({ code: 'SOON', name: 'Next year', kind: 'percent', percent: 10, from: '2099-01-01', to: '2099-12-31' });
    expect(C.soon.state).toBe('upcoming');
    C.dist = await add({ code: 'DIST15', name: "Parthi's dealers", kind: 'percent', percent: 15, who: 'dealers_of', partnerId: dist.id, where: 'distributors' });

    // The checks.
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'Cam10', name: 'Again', kind: 'amount', amount: 10, from: FROM, to: TO }), 409, /already a coupon CAM10/);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'a b', name: 'Spaces', kind: 'amount', amount: 10, from: FROM, to: TO }), 422);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'NOPCT', name: 'No percent', kind: 'percent', from: FROM, to: TO }), 422);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'NODIST', name: 'No distributor', kind: 'amount', amount: 10, who: 'dealers_of', from: FROM, to: TO }), 422);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'DD', name: 'Two letters', kind: 'amount', amount: 10, from: FROM, to: TO }), 422);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'DISTDIST', name: 'Nobody sells', kind: 'amount', amount: 10, who: 'distributors', where: 'distributors', from: FROM, to: TO }), 422);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'NOPROD', name: 'Missing', kind: 'free', freeProductId: '64b000000000000000000001', freeQty: 1, from: FROM, to: TO }), 400);
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'NOTDIST', name: 'A dealer', kind: 'amount', amount: 10, who: 'dealers_of', partnerId: d1.id, from: FROM, to: TO }), 400);
    refused(await api.post(`${V}/rewards/coupons`).set(sales.auth).send({ code: 'MINE', name: 'Not mine', kind: 'amount', amount: 10, from: FROM, to: TO }), 403);
    // Once running, only its name, description, end date and limits change; before, anything.
    refused(await api.patch(`${V}/rewards/coupons/${C.cam.id}`).set(org.auth).send({ percent: 20 }), 409, /has started/);
    expect(ok(await api.patch(`${V}/rewards/coupons/${C.cam.id}`).set(org.auth).send({ name: 'Lumen cameras 10% off' }))).toMatchObject({ name: 'Lumen cameras 10% off', percent: 10, maxDiscount: 50000, values: ['Lumen'] });
    expect(ok(await api.patch(`${V}/rewards/coupons/${C.soon.id}`).set(org.auth).send({ percent: 25 }))).toMatchObject({ percent: 25, state: 'upcoming' });

    // Who sees which: kinds, chosen partners, one distributor's dealers; a higher tier's shows, locked.
    const solo = await mine(R2);
    expect(codes(solo.coupons)).toEqual(['CABLEFREE', 'CAM10', 'FIRST5', 'FLAT300', 'GOLD20', 'LAST1', 'ONCE', 'SOON']);
    expect(solo.coupons.find((c) => c.code === 'GOLD20')).toMatchObject({ lockedTo: 'Gold', withCompany: true, withDistributor: null, distributorPending: false });
    const mani = await mine(R1);
    expect(codes(mani.coupons)).toEqual(['CAM10', 'DIST15', 'FIRST5', 'FLAT300', 'GOLD20', 'LAST1', 'ONCE', 'SOON']);
    expect(mani.coupons.find((c) => c.code === 'DIST15')).toMatchObject({ withCompany: false, withDistributor: null, distributorPending: true });
    expect(mani.toAgree).toBeUndefined();
    const parthi = await mine(D);
    expect(codes(parthi.coupons)).toEqual(['CAM10', 'FIRST5', 'GOLD20', 'LAST1', 'ONCE', 'SOON']);
    expect(parthi.toAgree.map((c) => [c.code, c.agreed]).sort()).toEqual([['CAM10', false], ['DIST15', false]]);
  });

  it('takes the discount off before GST on the company invoice, and says why a coupon does not apply', async () => {
    const lines = [{ productId: cam.id, qty: 2 }, { productId: cable.id, qty: 4 }];
    // 10% of the Lumen line (₹6,000) is ₹600, held to ₹500; the cable is not on it. GST on what is left.
    expect(ok(await check('cam10', d2, lines))).toMatchObject({
      code: 'CAM10', discount: 50000,
      lines: [{ name: '4MP Dome Camera', discount: 50000, taxable: 550000, total: 649000 }, { name: 'Cable roll', discount: 0, taxable: 60000, total: 70800 }],
      totals: { taxable: 610000, grandTotal: 719800, before: 778800 },
    });
    sold = ok(await sell(d2, lines, { couponCode: 'cam10' }), 201);
    expect(sold).toMatchObject({ coupon: { code: 'CAM10', discount: 50000 }, taxable: 610000, total: 719800 });
    expect(sold.lines.map((l) => [l.discount, l.taxable, l.total])).toEqual([[50000, 550000, 649000], [0, 60000, 70800]]);
    const inv = await BillingDoc.findOne({ tenantId, _id: sold.invoice.id }).lean();
    expect(inv.items[0]).toMatchObject({ discountPct: 8.3333, discount: 50000, taxable: 550000 });
    expect(inv.items[1].discount || 0).toBe(0);
    expect(inv.totals).toMatchObject({ discount: 50000, taxable: 610000, grandTotal: 719800 });
    expect(inv.notes).toMatch(/Coupon CAM10 \(Lumen cameras 10% off\): 10% off \(at most ₹500\), before GST/);
    const uses = ok(await api.get(`${V}/rewards/coupons/${C.cam.id}/uses`).set(org.auth));
    expect(uses.items).toMatchObject([{ number: sold.number, discount: 50000, state: 'used', buyer: { name: 'Solo Dealer' }, seller: { id: null } }]);
    expect((await api.get(`${V}/rewards/coupons`).set(org.auth)).body.data.items.find((c) => c.code === 'CAM10')).toMatchObject({ used: 1, given: { discount: 50000, partners: 1 } });

    // Why not.
    refused(await check('FLAT300', d2, [{ productId: cable.id, qty: 4 }]), 409, /needs a purchase of ₹2,000/);
    refused(await check('CAM10', d2, [{ productId: cable.id, qty: 4 }]), 409, /None of these products is on CAM10 \(it is for brand Lumen\)/);
    refused(await check('GOLD20', d2, lines), 409, /for Gold members and above/);
    refused(await check('DIST15', d1, lines), 409, /for purchases from distributors/);
    refused(await check('SOON', d2, lines), 409, /starts on 2099-01-01/);
    refused(await check('NOSUCH', d2, lines), 400, /no coupon NOSUCH/);
    refused(await check('CABLEFREE', d1, [{ productId: cam.id, qty: 4 }, { productId: cable.id, qty: 2 }]), 409, /not for Mani Dealer/);
    refused(await sell(d2, [{ productId: cable.id, qty: 1 }], { couponCode: 'FLAT300' }), 409, /needs a purchase/);
    // Free units: enough of the products it is for, and the free product's line in the sale.
    refused(await check('CABLEFREE', d2, [{ productId: cam.id, qty: 3 }, { productId: cable.id, qty: 2 }]), 409, /needs 4 or more units of 4MP Dome Camera/);
    refused(await check('CABLEFREE', d2, [{ productId: cam.id, qty: 4 }]), 409, /Add 2 × Cable roll to the sale/);
    expect(ok(await check('CABLEFREE', d2, [{ productId: cam.id, qty: 4 }, { productId: cable.id, qty: 5 }]))).toMatchObject({ discount: 30000, lines: [{ discount: 0 }, { discount: 30000, taxable: 45000 }] });
  });

  it('keeps its limits: first purchase only, the last use raced for, once per partner; a cancelled sale gives its use back', async () => {
    // The distributor's first purchase from the company: 5% off.
    const first = ok(await sell(dist, [{ productId: cam.id, qty: 10 }, { productId: cable.id, qty: 20 }], { couponCode: 'FIRST5' }), 201);
    expect(first.coupon).toMatchObject({ code: 'FIRST5', discount: 165000 });
    ok(await api.post(`${V}/partners/transfers/${first.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${first.id}/receive`).set(D.auth).send({}));
    refused(await sell(dist, [{ productId: cable.id, qty: 1 }], { couponCode: 'FIRST5' }), 409, /first purchase only/);
    refused(await sell(d2, [{ productId: cable.id, qty: 1 }], { couponCode: 'FIRST5' }), 409, /first purchase only/);

    // Two sales at once for the last use: one gets it, the other is refused, and leaves no sale behind.
    const race = await Promise.all([0, 1].map(() => sell(d2, [{ productId: cable.id, qty: 10 }], { couponCode: 'LAST1' })));
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await TradeTransfer.countDocuments({ tenantId, 'coupon.code': 'LAST1' })).toBe(1);
    expect((await couponOf('LAST1')).used).toBe(1);
    refused(await check('LAST1', dist, [{ productId: cable.id, qty: 10 }]), 409, /has been used up/);
    // Cancelled before dispatch: the use comes back, and the coupon can be used again.
    const won = race.find((r) => r.status === 201).body.data;
    expect(won.coupon).toMatchObject({ code: 'LAST1', discount: 10000 });
    ok(await api.post(`${V}/partners/transfers/${won.id}/cancel`).set(org.auth).send({}));
    expect((await couponOf('LAST1')).used).toBe(0);
    expect(await RewardCouponUse.findOne({ tenantId, transferId: won.id }).lean()).toMatchObject({ state: 'given_back' });
    expect(ok(await sell(dist, [{ productId: cable.id, qty: 10 }], { couponCode: 'LAST1' }), 201).coupon.discount).toBe(10000);

    // Once each partner.
    expect(ok(await sell(d2, [{ productId: cable.id, qty: 2 }], { couponCode: 'ONCE' }), 201).coupon.discount).toBe(5000);
    refused(await sell(d2, [{ productId: cable.id, qty: 2 }], { couponCode: 'ONCE' }), 409, /Solo Dealer has used ONCE once already/);
    expect(ok(await sell(dist, [{ productId: cable.id, qty: 2 }], { couponCode: 'ONCE' }), 201).coupon.discount).toBe(5000);
  });

  it("takes a coupon on a distributor's bill once it agrees; returns are credited at the discounted price", async () => {
    const lines = [{ productId: cam.id, qty: 2, rate: 3500 }, { productId: cable.id, qty: 4, rate: 200 }];
    refused(await portalCheck(D, 'DIST15', d1, lines), 409, /You have not agreed to DIST15 yet/);
    refused(await resell(d1, lines, { couponCode: 'DIST15' }), 409, /You have not agreed to DIST15/);
    refused(await portalCheck(D, 'DIST15', d2, lines), 400, /not one of yours/);
    refused(await portalCheck(R1, 'DIST15', d1, lines), 403);
    refused(await api.post(`${V}/portal/rewards/coupons/${C.dist.id}/agree`).set(R1.auth), 403);
    refused(await api.post(`${V}/portal/rewards/coupons/${C.free.id}/agree`).set(D.auth), 404); // the company's only
    expect(ok(await api.post(`${V}/portal/rewards/coupons/${C.dist.id}/agree`).set(D.auth))).toMatchObject({ code: 'DIST15', agreed: true });
    ok(await api.post(`${V}/portal/rewards/coupons/${C.dist.id}/agree`).set(D.auth));
    expect((await couponOf('DIST15')).agreed).toHaveLength(1);
    expect((await mine(R1)).coupons.find((c) => c.code === 'DIST15')).toMatchObject({ withDistributor: 'Parthi Distributor', distributorPending: false });

    // 15% of ₹7,800, spread over the lines by value; GST on what is left.
    expect(ok(await portalCheck(D, 'dist15', d1, lines))).toMatchObject({ discount: 117000, totals: { taxable: 663000, grandTotal: 782340, before: 920400 } });
    const bill = ok(await resell(d1, lines, { couponCode: 'dist15' }), 201);
    expect(bill).toMatchObject({ coupon: { code: 'DIST15', discount: 117000 }, taxable: 663000, total: 782340 });
    expect(bill.lines.map((l) => [l.discount, l.taxable, l.total])).toEqual([[105000, 595000, 702100], [12000, 68000, 80240]]);
    expect(ok(await api.get(`${V}/rewards/coupons/${C.dist.id}/uses`).set(org.auth)).items).toMatchObject([{ discount: 117000, buyer: { name: 'Mani Dealer' }, seller: { name: 'Parthi Distributor' } }]);

    // A camera back: credited at ₹3,500 less 15%, plus GST.
    ok(await api.post(`${V}/portal/trade/sales/${bill.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${bill.id}/receive`).set(R1.auth).send({}));
    const back = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: bill.id, lines: [{ productId: cam.id, qty: 1 }], reason: 'Damaged' }), 201);
    expect(back.amount).toBe(351050);
    ok(await api.post(`${V}/portal/trade/returns/${back.id}/decide`).set(D.auth).send({ accept: true }));
    expect(ok(await api.get(`${V}/portal/trade/transfers/${bill.id}`).set(D.auth))).toMatchObject({ credited: 351050, balance: 782340 - 351050 });

    // The company's sale: its credit note carries the invoice line's discount.
    ok(await api.post(`${V}/partners/transfers/${sold.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${sold.id}/receive`).set(R2.auth).send({}));
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R2.auth).send({ transferId: sold.id, lines: [{ productId: cam.id, qty: 1 }], reason: 'Wrong model' }), 201);
    expect(ret.amount).toBe(324500);
    ok(await api.post(`${V}/partners/returns/${ret.id}/decide`).set(org.auth).send({ accept: true }));
    expect((await ReturnNote.findOne({ tenantId, _id: ret.id }).lean()).lines[0]).toMatchObject({ discountPct: 8.3333, total: 324500 });
    const cn = await BillingDoc.findOne({ tenantId, type: 'credit_note', againstDocId: sold.invoice.id }).lean();
    expect(cn.items[0]).toMatchObject({ discountPct: 8.3333, discount: 25000 });
    expect(cn.totals.grandTotal).toBe(324500);

    // The dealer's order carries the coupon to its distributor's bill.
    const order = ok(await api.post(`${V}/portal/trade/orders`).set(R1.auth).send({ sellerId: dist.id, lines: [{ productId: cam.id, qty: 1 }], couponCode: 'dist15' }), 201);
    expect(order.couponCode).toBe('DIST15');
    const forOrder = ok(await resell(d1, [{ productId: cam.id, qty: 1, rate: 3500 }], { orderId: order.id }), 201);
    expect(forOrder.coupon).toMatchObject({ code: 'DIST15', discount: 52500 });

    // Withdrawn: its sales take it no more.
    expect(ok(await api.post(`${V}/portal/rewards/coupons/${C.dist.id}/withdraw`).set(D.auth))).toMatchObject({ agreed: false });
    refused(await resell(d1, lines, { couponCode: 'DIST15' }), 409, /You have not agreed to DIST15/);
    refused(await api.post(`${V}/portal/trade/orders`).set(R1.auth).send({ sellerId: dist.id, lines: [{ productId: cam.id, qty: 1 }], couponCode: 'DIST15' }), 409, /distributor has not agreed/);
  });

  it("carries the coupon an order picked to the company's sale, unless the sale says none; a tier opens its coupon", async () => {
    const order = (couponCode) => api.post(`${V}/portal/trade/orders`).set(R2.auth).send({ lines: [{ productId: cam.id, qty: 1 }], couponCode });
    const o1 = ok(await order('cam10'), 201);
    expect(o1.couponCode).toBe('CAM10');
    refused(await order('GOLD20'), 409, /Gold members/);
    refused(await order('DIST15'), 409, /purchases from distributors/);
    const s1 = ok(await sell(d2, [{ productId: cam.id, qty: 1 }], { orderId: o1.id }), 201);
    expect(s1.coupon).toMatchObject({ code: 'CAM10', discount: 30000 });
    const o2 = ok(await order('CAM10'), 201);
    expect(ok(await sell(d2, [{ productId: cam.id, qty: 1 }], { orderId: o2.id, couponCode: '' }), 201).coupon).toBeNull();

    // Gold by qualifying points: GOLD20 opens to the dealer.
    ok(await api.post(`${V}/rewards/members/${d2.id}/adjust`).set(org.auth).send({ points: 6000, reason: 'Year-end bonus', qualifying: true }), 201);
    expect(ok(await check('GOLD20', d2, [{ productId: cam.id, qty: 1 }])).discount).toBe(60000);
    expect((await mine(R2)).coupons.find((c) => c.code === 'GOLD20').lockedTo).toBeNull();
  });

  it('shows the partner its uses; a stopped coupon takes no more sales; another company sees none of it', async () => {
    const solo = await mine(R2);
    expect(solo.coupons.find((c) => c.code === 'ONCE')).toMatchObject({ state: 'used', usedByMe: 1, limitPerPartner: 1 });
    expect(solo.uses.filter((u) => u.code === 'CAM10').map((u) => [u.state, u.discount, u.seller.startsWith('Coupons org')]).sort()).toEqual([['used', 30000, true], ['used', 50000, true]]);
    expect(solo.uses.find((u) => u.code === 'LAST1')).toMatchObject({ state: 'given_back' });
    expect((await mine(D)).toAgree.map((c) => [c.code, c.agreed]).sort()).toEqual([['CAM10', false], ['DIST15', false]]);

    const stopped = ok(await api.post(`${V}/rewards/coupons/${C.cam.id}/stop`).set(org.auth));
    expect(stopped).toMatchObject({ state: 'stopped', used: 2 });
    refused(await api.post(`${V}/rewards/coupons/${C.cam.id}/stop`).set(org.auth), 409);
    refused(await api.patch(`${V}/rewards/coupons/${C.cam.id}`).set(org.auth).send({ name: 'Back again' }), 409, /stopped/);
    refused(await sell(d2, [{ productId: cam.id, qty: 1 }], { couponCode: 'CAM10' }), 409, /CAM10 has been stopped/);
    expect(codes(ok(await api.get(`${V}/rewards/coupons?state=ended`).set(org.auth)).items)).toEqual(['CAM10']);
    expect(ok(await api.get(`${V}/rewards/coupons?q=cam`).set(org.auth)).items.map((c) => c.code)).toEqual(['CAM10']);
    expect((await mine(R2)).coupons.find((c) => c.code === 'CAM10').state).toBe('stopped');

    const other = await newOrg('Other coupons org');
    await setOrgPlan(other, 'enterprise');
    expect(ok(await api.get(`${V}/rewards/coupons`).set(other.auth)).items).toEqual([]);
    refused(await api.get(`${V}/rewards/coupons/${C.cam.id}/uses`).set(other.auth), 404);
    refused(await api.post(`${V}/rewards/coupons/${C.cam.id}/stop`).set(other.auth), 404);
    expect(await RewardCoupon.countDocuments({ tenantId: String(other.user.tenantId) })).toBe(0);
  });
});
