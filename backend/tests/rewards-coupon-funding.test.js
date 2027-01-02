import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { RewardAccount, RewardCoupon, RewardCouponUse, RewardEntry } from '../src/modules/rewards/model.js';

/**
 * Partner Rewards coupons, the funding side (spec section 4): who pays a coupon's discount on a distributor's bill and the
 * reimbursement that follows (waiting, due, settled once, cancelled, less returns); coupons only for credit or only for full
 * payment, as the sale's due date says; offers a partner buys with its points (not while frozen, points back only when the
 * company stops an unused one); the Reports centre list. All names are made up.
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
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

describe('Partner Rewards: coupon funding, credit or full payment, and points coupons', () => {
  let org, tenantId, cam, dist, d1, d2, d3, D, R1, R2, manager;
  const C = {};
  const line = (qty = 1) => ({ productId: cam.id, qty, rate: 3000 });
  const add = async (body) => ok(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ kind: 'percent', percent: 10, from: FROM, to: TO, ...body }), 201);
  const resell = (dealer, lines, extra = {}) => api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines, ...extra });
  const dispatchD = async (s) => ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
  const receive = async (who, s) => ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(who.auth).send({}));
  const list = async (query = {}) => ok(await api.get(`${V}/rewards/coupon-reimbursements`).query(query).set(org.auth));
  const settle = (id, body, auth = org.auth) => api.post(`${V}/rewards/coupon-reimbursements/${id}/settle`).set(auth).send(body);
  const rowFor = async (s) => (await list()).items.find((x) => x.number === s.number);
  const mine = async (who) => ok(await api.get(`${V}/portal/rewards/coupons`).set(who.auth));
  const account = (p) => RewardAccount.findOne({ tenantId, partnerId: p.id }).lean();

  beforeAll(async () => {
    org = await newOrg('Coupon funding org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: '4MP Dome Camera', sku: 'CF-CAM', price: 3000, gstRate: 18, trackStock: true, openingStock: 200 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2, c3] = [await customer('Harbour Distributors', '9840077001'), await customer('Lotus Dealer', '9840077002'), await customer('Maple Dealer', '9840077003'), await customer('Neem Dealer', '9840077004')];
    const partner = async (c, kind) => ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    [dist, d1, d2, d3] = [await partner(cd, 'distributor'), await partner(c1, 'dealer'), await partner(c2, 'dealer'), await partner(c3, 'dealer')];
    const link = async (dealer, creditDays) => ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays, creditLimit: 0, blockOverdue: false }), 201);
    await link(d1, 15);
    await link(d3, 0);
    D = await tradeLogin(org, dist.id, 'Harbour person');
    R1 = await tradeLogin(org, d1.id, 'Lotus person');
    R2 = await tradeLogin(org, d2.id, 'Maple person');
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Rewards editor', scope: 'all', permissions: ['rewards.view', 'rewards.manage'] }), 201);
    const email = `coupon.editor.${Date.now()}@example.com`;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Coupon editor', email, roleId: role.id, password: 'Passw0rd!' }), 201);
    manager = { auth: bearer(ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' })).accessToken) };
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true }));
    // The distributor's stock to sell on.
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [line(40)] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    await receive(D, s);
  });

  it('keeps who funds a coupon (the seller unless said), and makes a code when none is typed', async () => {
    C.company = await add({ code: 'COPAYS', name: 'Company pays', fundedBy: 'company', where: 'distributors' });
    expect(C.company).toMatchObject({ fundedBy: 'company', companyShare: null, purchases: 'both' });
    C.shared = await add({ code: 'SHARE40', name: 'Shared', fundedBy: 'shared', companyShare: 40, where: 'both' });
    expect(C.shared).toMatchObject({ fundedBy: 'shared', companyShare: 40 });
    C.seller = await add({ code: 'MINE10', name: 'Distributor bears it', where: 'distributors' });
    expect(C.seller).toMatchObject({ fundedBy: 'seller', companyShare: null });
    // On the company's own sales the discount is the company's anyway: nothing to pay back.
    expect(await add({ code: 'ONCOMPANY', name: 'Company sale', fundedBy: 'company' })).toMatchObject({ where: 'company', fundedBy: 'seller' });
    refused(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'NOSHARE', name: 'No share', kind: 'amount', amount: 10, from: FROM, to: TO, where: 'both', fundedBy: 'shared' }), 422);
    const auto = await add({ name: 'No code typed' });
    expect(auto.code).toMatch(/^CPN-[A-Z2-9]{6}$/);
  });

  it('owes the distributor for a company-funded coupon on its bill: waiting, then due, settled once', async () => {
    for (const c of [C.company, C.shared, C.seller]) ok(await api.post(`${V}/portal/rewards/coupons/${c.id}/agree`).set(D.auth).send({}));
    const bill = ok(await resell(d1, [line(2)], { couponCode: 'COPAYS' }), 201);
    let row = await rowFor(bill);
    expect(row).toMatchObject({ code: 'COPAYS', share: 100, discount: 60000, owed: 60000, amount: 60000, state: 'waiting', distributor: { name: 'Harbour Distributors' }, dealer: { name: 'Lotus Dealer' } });
    refused(await settle(row.id, { method: 'credit_note', reference: 'CN-1' }), 409, /not dispatched yet/);
    await dispatchD(bill);
    await receive(R1, bill);
    row = await rowFor(bill);
    expect(row.state).toBe('due');
    refused(await settle(row.id, { method: 'credit_note' }), 422);
    refused(await settle(row.id, { method: 'cash', reference: 'X1' }), 422);
    // Marking it settled needs the right to approve.
    refused(await settle(row.id, { method: 'payment', reference: 'UTR-77' }, manager.auth), 403);
    const done = ok(await settle(row.id, { method: 'credit_note', reference: 'CN-2026-14', note: 'September' }));
    expect(done).toMatchObject({ state: 'settled', settled: { method: 'credit_note', reference: 'CN-2026-14', note: 'September', amount: 60000 }, over: 0 });
    expect(done.settled.byName).toBeTruthy();
    refused(await settle(row.id, { method: 'payment', reference: 'UTR-78' }), 409, /already settled/);
    const other = await newOrg('Another company');
    await setOrgPlan(other, 'enterprise');
    refused(await settle(row.id, { method: 'payment', reference: 'UTR-79' }, other.auth), 404);

    // The distributor sees it without staff names; a dealer sees nothing of it.
    const portal = await mine(D);
    expect(portal.reimbursements.items.find((x) => x.number === bill.number)).toMatchObject({ state: 'settled', amount: 60000, settled: { reference: 'CN-2026-14' } });
    expect(portal.reimbursements.items[0].settled?.byName).toBeUndefined();
    expect(portal.reimbursements.totals).toMatchObject({ settled: 60000, toPay: 0 });
    expect(portal.toAgree.find((c) => c.code === 'SHARE40')).toMatchObject({ fundedBy: 'shared', companyShare: 40 });
    expect((await mine(R1)).reimbursements).toBeUndefined();

    // Goods that come back after it was settled: the difference shows as to be recovered.
    const back = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: bill.id, lines: [{ productId: cam.id, qty: 1 }], reason: 'Damaged' }), 201);
    ok(await api.post(`${V}/portal/trade/returns/${back.id}/decide`).set(D.auth).send({ accept: true }));
    expect(await rowFor(bill)).toMatchObject({ state: 'settled', returned: 30000, amount: 30000, over: 30000 });
    expect((await list()).totals.recover).toBe(30000);
  });

  it('owes only its share when shared, nothing when the seller bears it; a return takes its part off and a cancel ends it', async () => {
    const shared = ok(await resell(d1, [line(2)], { couponCode: 'SHARE40' }), 201);
    await dispatchD(shared);
    await receive(R1, shared);
    expect(await rowFor(shared)).toMatchObject({ share: 40, discount: 60000, owed: 24000, state: 'due' });
    const back = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: shared.id, lines: [{ productId: cam.id, qty: 1 }], reason: 'Not needed' }), 201);
    // A return only asked for changes nothing yet.
    expect((await rowFor(shared)).amount).toBe(24000);
    ok(await api.post(`${V}/portal/trade/returns/${back.id}/decide`).set(D.auth).send({ accept: true }));
    expect(await rowFor(shared)).toMatchObject({ returned: 12000, amount: 12000, state: 'due' });

    const own = ok(await resell(d1, [line(1)], { couponCode: 'MINE10' }), 201);
    expect(await rowFor(own)).toBeUndefined();
    expect((await RewardCouponUse.findOne({ tenantId, number: own.number }).lean()).owed).toBeUndefined();

    const gone = ok(await resell(d1, [line(1)], { couponCode: 'COPAYS' }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${gone.id}/cancel`).set(D.auth).send({}));
    const row = await rowFor(gone);
    expect(row).toMatchObject({ state: 'cancelled', amount: 0, owed: 30000 });
    refused(await settle(row.id, { method: 'payment', reference: 'UTR-80' }), 409, /Nothing is owed/);
    const due = await list({ state: 'due' });
    expect(due.items.map((x) => x.number)).toEqual([shared.number]);
    expect(due.totals.toPay).toBe(12000);
  });

  it('is for credit or for full-payment purchases as the sale\'s due date says', async () => {
    await add({ code: 'ONCREDIT', name: 'On credit only', purchases: 'credit', where: 'both' });
    await add({ code: 'PAIDNOW', name: 'Paid in full only', purchases: 'full', where: 'both' });
    for (const code of ['ONCREDIT', 'PAIDNOW']) {
      const c = await RewardCoupon.findOne({ tenantId, code }).lean();
      ok(await api.post(`${V}/portal/rewards/coupons/${c._id}/agree`).set(D.auth).send({}));
    }
    const check = (code, extra) => api.post(`${V}/rewards/coupons/check`).set(org.auth).send({ code, buyerId: dist.id, lines: [line()], ...extra });
    refused(await check('ONCREDIT', { payment: 'full' }), 409, /only for purchases on credit/);
    ok(await check('ONCREDIT', { payment: 'credit', dueDate: day(10) }));
    refused(await check('PAIDNOW', { payment: 'credit', dueDate: day(10) }), 409, /paid in full/);
    ok(await check('PAIDNOW', { payment: 'full' }));
    refused(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [line()], couponCode: 'ONCREDIT', payment: 'full' }), 409, /only for purchases on credit/);
    ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [line()], couponCode: 'ONCREDIT', dueDate: day(10) }), 201);
    // A direct dealer without approved credit pays in full.
    refused(await api.post(`${V}/rewards/coupons/check`).set(org.auth).send({ code: 'ONCREDIT', buyerId: d2.id, lines: [line()] }), 409, /only for purchases on credit/);
    // A distributor's bill: the dealer's credit days decide (d1 has 15, d3 none).
    refused(await resell(d1, [line()], { couponCode: 'PAIDNOW' }), 409, /paid in full/);
    ok(await resell(d1, [line()], { couponCode: 'ONCREDIT' }), 201);
    refused(await resell(d3, [line()], { couponCode: 'ONCREDIT' }), 409, /only for purchases on credit/);
    ok(await resell(d3, [line()], { couponCode: 'PAIDNOW' }), 201);
    const portalCheck = (code, dealer) => api.post(`${V}/portal/rewards/coupons/check`).set(D.auth).send({ code, buyerId: dealer.id, lines: [line()] });
    refused(await portalCheck('ONCREDIT', d3), 409, /only for purchases on credit/);
    ok(await portalCheck('ONCREDIT', d1));
  });

  it('lets a partner buy a personal coupon with points: once paid, its own, not while frozen, refunded only if stopped unused', async () => {
    const offer = await add({ code: 'BUY300', name: 'Points offer', kind: 'amount', amount: 100, pointsCost: 300, claimDays: 10, limitPerPartner: 2 });
    expect(offer).toMatchObject({ pointsCost: 300, claimDays: 10, bought: null });
    const claim = (who = R2) => api.post(`${V}/portal/rewards/coupons/${offer.id}/claim`).set(who.auth).send({});
    const company = (code, buyer = d2) => api.post(`${V}/rewards/coupons/check`).set(org.auth).send({ code, buyerId: buyer.id, lines: [line()] });
    refused(await company('BUY300'), 409, /is bought with points/);
    refused(await claim(), 409, /You have 0 points available; this coupon needs 300/);
    ok(await api.post(`${V}/rewards/members/${d2.id}/adjust`).set(org.auth).send({ points: 500, reason: 'Opening balance' }), 201);

    const got = ok(await claim(), 201);
    expect(got).toMatchObject({ points: 300, to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(got.code).toMatch(/^PTS-[A-Z2-9]{6}$/);
    expect(await account(d2)).toMatchObject({ available: 200, redeemed: 300 });
    const entry = await RewardEntry.findOne({ tenantId, partnerId: d2.id, kind: 'redeemed' }).lean();
    expect(entry).toMatchObject({ points: -300, balance: 200, ref: { number: got.code } });
    expect(String(entry.ref.couponId)).toBe(got.id);
    refused(await claim(), 409, /You have 200 points available/);

    const page = await mine(R2);
    expect(page.points).toMatchObject({ available: 200, frozen: false });
    expect(page.offers.find((o) => o.code === 'BUY300')).toMatchObject({ pointsCost: 300, bought: 1, blocked: null });
    expect(page.coupons.find((c) => c.code === got.code)).toMatchObject({ points: 300, state: 'active', refunded: false });
    expect(page.coupons.some((c) => c.code === 'BUY300')).toBe(false);
    expect((await mine(R1)).coupons.some((c) => c.code === got.code)).toBe(false);
    refused(await company(got.code, d1), 409, /is not for Lotus Dealer/);
    ok(await company(got.code));

    // Frozen: no buying, no using.
    ok(await api.post(`${V}/rewards/members/${d2.id}/freeze`).set(org.auth).send({ reason: 'Checking the account' }));
    refused(await claim(), 409, /frozen/);
    refused(await company(got.code), 409, /frozen/);
    ok(await api.post(`${V}/rewards/members/${d2.id}/unfreeze`).set(org.auth).send({ reason: 'Checked' }));

    // Stopped by the company before use: points back (that needs the approve right), and it can be bought again.
    refused(await api.post(`${V}/rewards/coupons/${got.id}/stop`).set(manager.auth), 403, /gives the points back/);
    refused(await api.patch(`${V}/rewards/coupons/${got.id}`).set(org.auth).send({ name: 'Changed' }), 409, /bought with points/);
    ok(await api.post(`${V}/rewards/coupons/${got.id}/stop`).set(org.auth));
    expect(await account(d2)).toMatchObject({ available: 500, redeemed: 0 });
    expect(await RewardEntry.findOne({ tenantId, partnerId: d2.id, kind: 'released' }).lean()).toMatchObject({ points: 300, balance: 500 });
    expect((await mine(R2)).coupons.find((c) => c.code === got.code)).toMatchObject({ state: 'stopped', refunded: true });
    expect((await RewardCoupon.findOne({ tenantId, _id: offer.id }).lean()).used).toBe(0);

    // Used on a sale: a later stop gives nothing back.
    const second = ok(await claim(), 201);
    ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: d2.id, lines: [line()], couponCode: second.code, payment: 'full' }), 201);
    ok(await api.post(`${V}/rewards/coupons/${second.id}/stop`).set(org.auth));
    expect((await account(d2)).available).toBe(200);

    // Ended unused: no refund.
    ok(await api.post(`${V}/rewards/members/${d2.id}/adjust`).set(org.auth).send({ points: 100, reason: 'Top up' }), 201);
    const third = ok(await claim(), 201);
    await RewardCoupon.updateOne({ _id: third.id, tenantId }, { $set: { to: day(-1), from: day(-11) } });
    refused(await api.post(`${V}/rewards/coupons/${third.id}/stop`).set(org.auth), 409, /points are not given back/);
    expect((await account(d2)).available).toBe(0);
    refused(await claim(), 409, /bought BUY300 2 times already/);
  });

  it('lists the reimbursements in the Reports centre, for the company only', async () => {
    const rep = ok(await api.get(`${V}/network-reports/coupon_reimb`).query({ from: '2020-01-01' }).set(org.auth));
    expect(rep.key).toBe('coupon_reimb');
    expect(rep.columns.map((c) => c.key)).toContain('amount');
    expect(rep.rows.length).toBe(3);
    expect(rep.cards).toEqual(expect.arrayContaining([{ label: 'To reimburse', value: 12000, type: 'money' }, { label: 'Settled', value: 60000, type: 'money' }]));
    expect(rep.rows.find((r) => r.state === 'Settled')).toMatchObject({ how: 'Credit note CN-2026-14', distributor: 'Harbour Distributors', dealer: 'Lotus Dealer' });
    const sales = await addMember(org, 'sales_executive');
    refused(await api.get(`${V}/rewards/coupon-reimbursements`).set(sales.auth), 403);
    refused(await api.get(`${V}/rewards/coupon-reimbursements`).set(D.auth), 403);
    refused(await api.post(`${V}/portal/rewards/coupons/${C.company.id}/claim`).set(org.auth).send({}), 403);
  });
});
