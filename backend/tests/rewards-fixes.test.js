import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog } from '../src/models/core.js';
import { PaymentCheck } from '../src/modules/payproof/model.js';
import { RewardAccount, RewardAward } from '../src/modules/rewards/model.js';
import { closeTargets } from '../src/modules/rewards/targets.js';
import { announceDue } from '../src/modules/rewards/announce.js';
import { dayOf } from '../src/modules/rewards/engine.js';

/**
 * Regressions found by a review of Partner Rewards: a cancelled invoice and a credit note are not a
 * payment, points behind a gift request may be gone by the time it is approved, each point is issued
 * once, a frozen account takes no points, and who may see or change what.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let seq = 0;
const mail = (x) => `${x}.${Date.now()}.${(seq += 1)}@example.com`;
const upi = () => `3211${String(Date.now()).slice(-6)}${String((seq += 1)).padStart(3, '0')}`;
const day = (n) => dayOf(new Date(Date.now() + n * 86400_000));
const HOME = { name: 'Test Shop', phone: '9840094001', address: '4 Lake Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' };

describe('Partner Rewards: fixes', () => {
  let org, tenantId, cam, cable, spare;
  const P = {}; // partners by letter, each with its customerId
  const L = {}; // portal logins by letter

  const accept = async (link) => bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(link).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
  const post = async (path, body, status = 201) => ok(await api.post(`${V}${path}`).set(org.auth).send(body), status);
  const put = async (body) => ok(await api.put(`${V}/rewards/settings`).set(org.auth).send(body));
  const mine = async (k) => ok(await api.get(`${V}/portal/rewards`).set(L[k].auth));
  const history = async (k) => ok(await api.get(`${V}/portal/rewards/ledger`).set(L[k].auth)).items;
  const account = (k) => RewardAccount.findOne({ tenantId, partnerId: P[k].id }).lean();
  const sell = async (k, qty, { product = cam, rate = 3000, extra = {} } = {}) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: P[k].id, lines: [{ productId: product.id, qty, rate }], ...extra }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    return s;
  };
  const pay = async (s, rupees = s.total / 100) => ok(await api.post(`${V}/payments`).set(org.auth).send({ docId: s.invoice.id, amount: rupees, mode: 'UPI', reference: upi() }), 201);
  const bounce = async (p) => {
    const check = await PaymentCheck.findOne({ tenantId, kind: 'receipt', paymentIds: p._id || p.id }).lean();
    ok(await api.post(`${V}/payment-checks/${check._id}/reject`).set(org.auth).send({ reason: 'Not in the bank statement' }));
  };
  const cancelDoc = async (id) => ok(await api.post(`${V}/billing/docs/${id}/status`).set(org.auth).send({ status: 'Cancelled' }));
  /** A credit note against a company sale's invoice, not made by a return: `qty` of its units. */
  const creditNote = async (s, k, qty) => post('/billing/docs', {
    type: 'credit_note', customerId: P[k].customerId, againstDocId: s.invoice.id, issue: true, stockMode: 'none',
    items: [{ productId: cam.id, name: cam.name, qty, unitPrice: 3000, gstRate: 18 }],
  });
  const gift = async (points) => post('/rewards/gifts', { name: `Gift of ${points}`, points, stock: 5 });
  const redeem = (k, g) => api.post(`${V}/portal/rewards/gifts/${g.id}/redeem`).set(L[k].auth).send({ qty: 1, address: HOME });
  const netReport = async (key, query = '') => ok(await api.get(`${V}/network-reports/${key}${query}`).set(org.auth));
  const card = (rep, label) => rep.cards.find((c) => c.label === label)?.value;

  beforeAll(async () => {
    org = await newOrg('Rewards fixes');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 500, ...body }), 201);
    cam = await product({ name: 'Dome Camera', sku: 'FX-CAM', price: 3000 });
    cable = await product({ name: 'Cable roll', sku: 'FX-CBL', price: 150 });
    spare = await product({ name: 'Spare bracket', sku: 'FX-SPR', price: 100 });
    let phone = 9840094100;
    const partner = async (k, kind, { login = true } = {}) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: `Partner ${k}`, company: `Partner ${k}`, phone: String((phone += 1)) }), 201);
      P[k] = { ...ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201), customerId: c.id };
      if (!login) return;
      const add = ok(await api.post(`${V}/partners/network/${P[k].id}/logins`).set(org.auth).send({ name: `Login ${k}`, email: mail('partner') }), 201);
      L[k] = { auth: await accept(add.devInviteLink) };
    };
    for (const k of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J']) await partner(k, 'dealer', { login: !['C', 'F'].includes(k) });
    await partner('X', 'distributor');
    await partner('Y', 'distributor');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: P.X.id, dealerId: P.H.id }), 201);
    await put({ enabled: true, earnWhen: 'paid' });
    await post('/rewards/rules', { name: 'Any product', points: 10 });
  });

  beforeEach(async () => { await put({ earnWhen: 'paid' }); }); // a test that switches it leaves no trace

  it('a cancelled invoice takes back points counted at dispatch, also long after, and they cannot be spent', async () => {
    await put({ earnWhen: 'dispatched' });
    const s = await sell('A', 5);
    const old = await sell('A', 2);
    expect(await mine('A')).toMatchObject({ available: 70, waiting: 0 });
    await RewardAward.updateMany({ tenantId, transferId: old.id }, { $set: { countedAt: new Date(Date.now() - 200 * 86400_000) } });
    const g = await gift(50);
    await cancelDoc(s.invoice.id);
    await cancelDoc(old.invoice.id);
    expect((await redeem('A', g)).status).toBe(409); // before anything else read the account
    expect(await mine('A')).toMatchObject({ available: 0, waiting: 0, qualifying: 0, takenBack: 70 });
    expect((await history('A'))[0]).toMatchObject({ kind: 'taken_back' });
    await put({ earnWhen: 'paid' });
  });

  it('a credit note is not a payment: credited units give no points, and a cancelled note gives them back', async () => {
    const full = await sell('B', 4);
    await creditNote(full, 'B', 4);
    expect(await mine('B')).toMatchObject({ available: 0, waiting: 0 });

    const half = await sell('B', 4);
    await creditNote(half, 'B', 2);
    expect(await mine('B')).toMatchObject({ available: 0, waiting: 20 });
    await pay(half, half.total / 200);
    expect(await mine('B')).toMatchObject({ available: 20, waiting: 0 });

    const c = await sell('B', 2);
    await pay(c);
    expect(await mine('B')).toMatchObject({ available: 40, takenBack: 0 });
    const note = await creditNote(c, 'B', 1);
    expect(await mine('B')).toMatchObject({ available: 30, takenBack: 10 });
    expect((await history('B'))[0]).toMatchObject({ kind: 'taken_back', points: -10 });
    await cancelDoc(note.id);
    expect(await mine('B')).toMatchObject({ available: 40, takenBack: 0 });
    expect(await mine('B')).toMatchObject({ available: 40 }); // read again: nothing moves twice
  });

  it('a sale whose invoice was cancelled does not reach a purchase target', async () => {
    const t = (await post('/rewards/targets', { partnerIds: [P.C.id], name: 'Three cameras', basis: 'purchases', measure: 'qty', goal: 3, points: 200, from: day(0), to: day(0) })).items[0];
    const s = await sell('C', 3);
    await cancelDoc(s.invoice.id);
    await closeTargets({ tenantId, userName: 'MangoFlo' }, { now: new Date(Date.now() + 86400_000) });
    const after = ok(await api.get(`${V}/rewards/targets?partnerId=${P.C.id}`).set(org.auth)).items.find((x) => x.id === t.id);
    expect(after).toMatchObject({ achieved: 0 });
    expect(after.state).not.toBe('achieved');
    expect((await account('C'))?.available || 0).toBe(0);
  });

  it('a gift request is not approved while the points it used are taken away', async () => {
    const s = await sell('D', 5);
    const p = await pay(s);
    const g = await gift(50);
    await mine('D');
    const order = ok(await redeem('D', g), 201);
    await bounce(p);
    const r = await api.post(`${V}/rewards/orders/${order.id}/approve`).set(org.auth).send({});
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/below zero/);
    await pay(s);
    ok(await api.post(`${V}/rewards/orders/${order.id}/approve`).set(org.auth).send({}));
  });

  it('a negative balance is not netted off what other partners hold: the overview and the liability report agree', async () => {
    // J spends the 50 points of a sale; then the payment bounces and the invoice is cancelled: J owes 50 points.
    const s = await sell('J', 5);
    const p = await pay(s);
    await mine('J');
    const order = ok(await redeem('J', await gift(50)), 201);
    await post(`/rewards/orders/${order.id}/approve`, {}, 200);
    await bounce(p);
    await cancelDoc(s.invoice.id);
    await mine('J');
    expect(await account('J')).toMatchObject({ available: -50, waiting: 0, reserved: 0 });
    const overview = ok(await api.get(`${V}/rewards/overview`).set(org.auth));
    const liability = await netReport('liability');
    expect(overview.now.outstanding).toBe(card(liability, 'Points outstanding'));
    expect(overview.now.outstanding).toBeGreaterThanOrEqual(0);
  });

  it('a payment that bounced and was made again issues the points once', async () => {
    const early = await post('/rewards/rules', { name: 'Paid early', kind: 'early', points: 20, withinDays: 30 });
    const s = await sell('E', 5);
    const p = await pay(s);
    expect(await mine('E')).toMatchObject({ available: 70 });
    await bounce(p);
    expect(await mine('E')).toMatchObject({ available: 0, waiting: 50, earned: 0, takenBack: 0 });
    await pay(s);
    expect(await mine('E')).toMatchObject({ available: 70, earned: 70, takenBack: 0 });
    const rep = await netReport('loyalty', `?partnerId=${P.E.id}`);
    expect(card(rep, 'Points issued')).toBe(70);
    expect(card(rep, 'Taken back')).toBe(0);
    ok(await api.patch(`${V}/rewards/rules/${early.id}`).set(org.auth).send({ active: false }));
  });

  it('a frozen account does not take the bonus points of a sale made before the freeze, and is told nothing false', async () => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: P.F.id, lines: [{ productId: cable.id, qty: 1, rate: 150 }], rewards: { bonusPoints: 100, bonusNote: 'Shop opening' } }), 201);
    const frozen = ok(await api.post(`${V}/rewards/members/${P.F.id}/freeze`).set(org.auth).send({ reason: 'Under review' }));
    expect(frozen.told).toBe(0); // F has no portal login
    const d = ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    expect(d.rewards.bonus).toMatchObject({ points: 100, given: false, withheld: true });
    expect((await account('F')).available).toBe(0);
    expect(ok(await api.post(`${V}/rewards/members/${P.D.id}/freeze`).set(org.auth).send({ reason: 'Under review' })).told).toBe(1);
    ok(await api.post(`${V}/rewards/members/${P.D.id}/unfreeze`).set(org.auth).send({ reason: 'Checked' }));
  });

  it('the partner report shows a direct gift only once it is approved', async () => {
    const direct = () => post('/rewards/direct-gifts', { partnerId: P.G.id, itemName: 'Welcome kit', qty: 1, reason: 'welcome' });
    const gifts = async () => ok(await api.get(`${V}/portal/trade/business-reports/rewards`).set(L.G.auth)).more[0].rows.map((r) => r.number);
    const first = await direct();
    const second = await direct();
    expect(await gifts()).toEqual([]);
    await post(`/rewards/orders/${first.id}/approve`, {}, 200);
    await post(`/rewards/orders/${second.id}/reject`, { reason: 'Not this month' }, 200);
    expect(await gifts()).toEqual([first.number]);
  });

  it('points given back are not counted as redeemed', async () => {
    await post(`/rewards/members/${P.G.id}/adjust`, { points: 100, reason: 'Welcome points' });
    const g = await gift(100);
    const order = ok(await redeem('G', g), 201);
    await post(`/rewards/orders/${order.id}/reject`, { reason: 'Out of stock today' }, 200);
    const rep = await netReport('loyalty', `?partnerId=${P.G.id}`);
    expect(card(rep, 'Redeemed')).toBe(0);
    expect(rep.rows[0]).toMatchObject({ redeemed: 0, held: 0 });
    const own = ok(await api.get(`${V}/portal/trade/business-reports/rewards`).set(L.G.auth));
    expect(card(own, 'Redeemed in the period')).toBe(0);
  });

  it('the audit does not say a partner without a login was told of a campaign', async () => {
    const c = await post('/rewards/campaigns', { name: 'Bracket week', kind: 'bonus', points: 1, who: 'partners', partnerIds: [P.C.id, P.A.id], scope: 'product', productIds: [spare.id], from: day(0), to: day(5) });
    await announceDue({ tenantId });
    const row = await AuditLog.findOne({ tenantId, action: 'rewards.campaign_announced', entityId: c.id }).lean();
    expect(row.summary).toMatch(/^Told 1 partner of/);
    expect(row.summary).toMatch(/1 had no portal login/);
  });

  it('a partner employee without Rewards access cannot read the points through the Rewards report', async () => {
    const roles = ok(await api.get(`${V}/portal/team`).set(L.G.auth)).roles;
    const hire = async (key) => {
      const add = ok(await api.post(`${V}/portal/team`).set(L.G.auth).send({ name: `Staff ${key}`, email: mail('team'), roleId: roles.find((r) => r.key === key).id }), 201);
      return { auth: await accept(add.devInviteLink) };
    };
    const books = await hire('accountant'); // reports, no rewards
    const list = ok(await api.get(`${V}/portal/trade/business-reports`).set(books.auth));
    expect(list.reports.map((r) => r.key)).not.toContain('rewards');
    expect((await api.get(`${V}/portal/trade/business-reports/rewards`).set(books.auth)).status).toBe(403);
    const seller = await hire('sales'); // reports and rewards.view
    expect((await api.get(`${V}/portal/trade/business-reports/rewards`).set(seller.auth)).status).toBe(200);
  });

  it('only the Super Admin raises or removes the second-person limit', async () => {
    await put({ approvalLimit: 100 });
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Rewards desk', permissions: ['dashboard.view', 'rewards.view', 'rewards.manage'], scope: 'all' }), 201);
    const desk = await addMember(org, role.key);
    const set = (approvalLimit) => api.put(`${V}/rewards/settings`).set(desk.auth).send({ approvalLimit });
    expect((await set(1000)).status).toBe(403);
    expect((await set(null)).status).toBe(403);
    expect((await set(50)).status).toBe(200); // tighter is fine
    await put({ approvalLimit: null });
    expect((await set(500)).status).toBe(200); // none was set
    await put({ approvalLimit: null });
  });

  it('a distributor cannot withdraw from, or learn the code of, a coupon meant for another’s dealer', async () => {
    const c = await post('/rewards/coupons', { code: 'PRIVATE77', name: 'Chosen dealers', kind: 'amount', amount: 50, from: day(0), to: day(30), who: 'partners', partnerIds: [P.H.id], where: 'distributors' });
    expect((await api.post(`${V}/portal/rewards/coupons/${c.id}/agree`).set(L.Y.auth)).status).toBe(404);
    const w = await api.post(`${V}/portal/rewards/coupons/${c.id}/withdraw`).set(L.Y.auth);
    expect(w.status).toBe(404);
    expect(JSON.stringify(w.body)).not.toContain('PRIVATE77');
    ok(await api.post(`${V}/portal/rewards/coupons/${c.id}/agree`).set(L.X.auth));
    ok(await api.post(`${V}/portal/rewards/coupons/${c.id}/withdraw`).set(L.X.auth));
  });

  it('a ledger line says which coupon it bought and whose sale it was', async () => {
    await post(`/rewards/members/${P.H.id}/adjust`, { points: 100, reason: 'Welcome points' });
    const offer = await post('/rewards/coupons', { name: 'Points offer', kind: 'amount', amount: 10, from: day(0), to: day(30), pointsCost: 50 });
    ok(await api.post(`${V}/portal/rewards/coupons/${offer.id}/claim`).set(L.H.auth), 201);
    await put({ earnWhen: 'dispatched' });
    const bought = await sell('X', 3);
    ok(await api.post(`${V}/portal/trade/transfers/${bought.id}/receive`).set(L.X.auth).send({}));
    const own = ok(await api.post(`${V}/portal/trade/sales`).set(L.X.auth).send({ buyerId: P.H.id, lines: [{ productId: cam.id, qty: 1, rate: 3000 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${own.id}/dispatch`).set(L.X.auth).send({}));
    await put({ earnWhen: 'paid' });
    const rows = ok(await api.get(`${V}/rewards/ledger?partnerId=${P.H.id}`).set(org.auth)).items;
    expect(rows.find((e) => e.kind === 'redeemed').ref.couponId).toEqual(expect.any(String));
    expect(rows.find((e) => e.ref.number === own.number).ref.seller).toBe('distributor');
    const theirs = ok(await api.get(`${V}/rewards/ledger?partnerId=${P.X.id}`).set(org.auth)).items;
    expect(theirs.find((e) => e.ref.number === bought.number).ref.seller).toBe('company');
  });
});
