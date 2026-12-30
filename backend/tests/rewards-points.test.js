import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { PaymentCheck } from '../src/modules/payproof/model.js';
import { RewardAward, RewardEntry } from '../src/modules/rewards/model.js';

/**
 * Partner Rewards, F1 (docs/CHANNEL_NETWORK_PLAN.md phase F): points on purchases in the network by
 * rule and campaign, waiting until paid, once per unit and stage, taken back on returns, held when a
 * payment is rejected, dropped when the invoice is cancelled; the ledger, tiers and points by hand.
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
let refN = 0;
const upi = () => `4321${String(Date.now()).slice(-6)}${String(++refN).padStart(2, '0')}`;

describe('Partner Rewards: points, campaigns, the ledger and tiers', () => {
  let org, tenantId, cam, nvr, cable, dist, d1, d2, D, R1, R2, sales;
  const rules = {};
  const camps = {};
  const mine = async (who) => ok(await api.get(`${V}/portal/rewards`).set(who.auth));
  const history = async (who) => ok(await api.get(`${V}/portal/rewards/ledger`).set(who.auth)).items;
  /** The company sells and dispatches; the buyer receives. */
  const sell = async (buyer, login, lines) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  /** The distributor sells to its dealer and dispatches; the dealer receives. */
  const resell = async (dealer, login, lines) => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  const payInvoice = async (s) => ok(await api.post(`${V}/payments`).set(org.auth).send({ docId: s.invoice.id, amount: s.total / 100, mode: 'UPI', reference: upi() }), 201);

  beforeAll(async () => {
    org = await newOrg('Rewards org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'RW-CAM', price: 3000, brand: 'Lumen', category: 'Camera 4MP' });
    nvr = await product({ name: '8ch Recorder', sku: 'RW-NVR', price: 6000, brand: 'Lumen', category: 'Recorder' });
    cable = await product({ name: 'Cable roll', sku: 'RW-CBL', price: 150, brand: 'Wirex', category: 'Cable' });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Parthi Distributor', '9840081001'), await customer('Mani Dealer', '9840081002'), await customer('Solo Dealer', '9840081003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Parthi person');
    R1 = await tradeLogin(org, d1.id, 'Mani person');
    R2 = await tradeLogin(org, d2.id, 'Solo person');
    sales = await addMember(org, 'sales_executive');
  });

  it('earns nothing while the programme is off; rules and campaigns are set up with their checks', async () => {
    await sell(d2, R2, [{ productId: cable.id, qty: 5, rate: 100 }]);
    expect(await RewardAward.countDocuments({ tenantId })).toBe(0);
    expect(ok(await api.get(`${V}/rewards/settings`).set(org.auth))).toMatchObject({ enabled: false, earnWhen: 'paid', tierBasis: 'lifetime', tiers: [{ name: 'Bronze', min: 0 }, { name: 'Silver', min: 2500 }, { name: 'Gold', min: 5000 }, { name: 'Platinum', min: 15000 }, { name: 'Diamond', min: 30000 }] });
    // Silver members earn double base points.
    const tiers = ok(await api.get(`${V}/rewards/settings`).set(org.auth)).tiers.map((t) => ({ ...t, multiplier: t.key === 'silver' ? 2 : 1, ...(t.key === 'gold' ? { benefits: ['Priority support', 'Credit limit review'] } : {}) }));
    expect(ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true, tiers }))).toMatchObject({ enabled: true });
    expect((await api.put(`${V}/rewards/settings`).set(org.auth).send({ tiers: [{ name: 'Only', min: 10 }] })).status).toBe(422); // one must start at 0

    const rule = async (body, status = 201) => api.post(`${V}/rewards/rules`).set(org.auth).send(body).then((r) => ok(r, status));
    rules.all = await rule({ name: 'Any product', points: 1 });
    rules.cam = await rule({ name: '4MP cameras', scope: 'category', values: ['Camera 4MP'], points: 20, serialOnly: true });
    rules.nvr = await rule({ name: 'Recorders', scope: 'product', productIds: [nvr.id], points: 50 });
    rules.cable = await rule({ name: 'Wirex by value', scope: 'brand', values: ['Wirex'], basis: 'value', points: 1, per: 100, stages: ['dealer'], minQty: 5 });
    expect(rules.cable).toMatchObject({ basis: 'value', per: 10000, stages: ['dealer'] });
    expect((await api.post(`${V}/rewards/rules`).set(org.auth).send({ name: 'No products', scope: 'brand', points: 5 })).status).toBe(422);
    expect((await api.post(`${V}/rewards/rules`).set(sales.auth).send({ name: 'Not mine', points: 5 })).status).toBe(403);
    // An update changes only what is sent.
    expect(ok(await api.patch(`${V}/rewards/rules/${rules.cam.id}`).set(org.auth).send({ name: '4MP camera purchase' }))).toMatchObject({ name: '4MP camera purchase', scope: 'category', values: ['Camera 4MP'], serialOnly: true, points: 20 });

    const camp = async (body) => ok(await api.post(`${V}/rewards/campaigns`).set(org.auth).send(body), 201);
    camps.festival = await camp({ name: 'Festival 2x', kind: 'multiplier', multiplier: 2, who: 'dealers', scope: 'category', values: ['Camera 4MP'], from: '2026-01-01', to: '2099-12-31' });
    camps.parthi = await camp({ name: "Parthi's dealers bonus", kind: 'bonus', points: 50, who: 'dealers_of', partnerId: dist.id, scope: 'product', productIds: [cam.id], from: '2026-01-01', to: '2099-12-31' });
    camps.over = await camp({ name: 'January recorders', kind: 'bonus', points: 500, who: 'distributors', scope: 'product', productIds: [nvr.id], from: '2026-01-01', to: '2026-01-31' });
    camps.stopped = await camp({ name: 'Too generous', kind: 'bonus', points: 1000, from: '2026-01-01', to: '2099-12-31' });
    ok(await api.post(`${V}/rewards/campaigns/${camps.stopped.id}/stop`).set(org.auth));
    expect((await api.post(`${V}/rewards/campaigns/${camps.stopped.id}/stop`).set(org.auth)).status).toBe(409);
    expect((await api.post(`${V}/rewards/campaigns`).set(org.auth).send({ name: 'No distributor', kind: 'bonus', points: 5, who: 'dealers_of', from: '2026-01-01', to: '2026-12-31' })).status).toBe(422);
    expect((await api.post(`${V}/rewards/campaigns`).set(org.auth).send({ name: 'A dealer as distributor', kind: 'bonus', points: 5, who: 'distributor', partnerId: d1.id, from: '2026-01-01', to: '2026-12-31' })).status).toBe(400);
    // Started: only its name, description and end date change.
    expect((await api.patch(`${V}/rewards/campaigns/${camps.festival.id}`).set(org.auth).send({ multiplier: 3 })).status).toBe(409);
    expect(ok(await api.patch(`${V}/rewards/campaigns/${camps.festival.id}`).set(org.auth).send({ name: 'Festival double points' }))).toMatchObject({ name: 'Festival double points', multiplier: 2, state: 'active' });
    const states = Object.fromEntries(ok(await api.get(`${V}/rewards/campaigns?state=all`).set(org.auth)).items.map((c) => [c.name, c.state]));
    expect(states).toEqual({ 'Festival double points': 'active', "Parthi's dealers bonus": 'active', 'January recorders': 'ended', 'Too generous': 'stopped' });
  });

  it('the distributor earns on its purchase once it is paid; the rule that fits best wins', async () => {
    const s = await sell(dist, D, [
      { productId: cam.id, qty: 2, rate: 2000, serials: ['RW-A1', 'RW-A2'] },
      { productId: nvr.id, qty: 1, rate: 5000, serials: ['RW-N1'] },
      { productId: cable.id, qty: 10, rate: 100 },
    ]);
    // Cameras 20 each (the category rule beats "any product"), the recorder 50 (product rule), the
    // cable 1 each (the Wirex rule is for dealers). No dealer campaign; the January bonus is over.
    let me = await mine(D);
    expect(me).toMatchObject({ enabled: true, available: 0, waiting: 100, tier: { name: 'Bronze' }, next: { name: 'Silver', needed: 2500 }, waitingSales: [{ number: s.number, points: 100 }] });
    expect(me.campaigns).toEqual([]); // the dealer campaigns are not for it
    await payInvoice(s);
    // Three reads at the same moment each settle: the points count once.
    await Promise.all([1, 2, 3].map(() => mine(D)));
    expect(await RewardEntry.countDocuments({ tenantId, partnerId: dist.id, kind: 'earned' })).toBe(1);
    me = await mine(D);
    expect(me).toMatchObject({ available: 100, waiting: 0, earned: 100, qualifying: 100, tier: { name: 'Bronze' }, next: { name: 'Silver', needed: 2400 }, progress: 4, waitingSales: [] });
    const [e] = await history(D);
    expect(e).toMatchObject({ kind: 'earned', points: 100, balance: 100, qualifying: 100, text: `Purchase on ${s.number}`, ref: { number: s.number }, approval: { how: 'Counted when the sale was fully paid', byName: '' } });
    expect(e.serials.sort()).toEqual(['RW-A1', 'RW-A2', 'RW-N1']);
    expect(e.items).toEqual([{ name: '4MP Dome Camera', qty: 2, points: 40 }, { name: '8ch Recorder', qty: 1, points: 50 }, { name: 'Cable roll', qty: 10, points: 10 }]);
    expect(e.rules.map((r) => r.name).sort()).toEqual(['4MP camera purchase', 'Any product', 'Recorders']);
  });

  it('its dealer earns at its own stage with the campaigns; a return takes back the units\' points; a resale earns again', async () => {
    const s = await resell(d1, R1, [{ productId: cam.id, qty: 2, rate: 3000, serials: ['RW-A1', 'RW-A2'] }, { productId: cable.id, qty: 6, rate: 150 }]);
    // Cameras: 20 × 2 (festival) = 40 each, plus Parthi's 50 each. Cable: ₹900 at 1 per ₹100 = 9 (6 ≥ 5).
    let me = await mine(R1);
    expect(me).toMatchObject({ waiting: 189, available: 0 });
    expect(me.campaigns.map((c) => c.name).sort()).toEqual(['Festival double points', "Parthi's dealers bonus"]);
    expect(me.campaigns.find((c) => c.kind === 'bonus')).toMatchObject({ points: 50, on: '4MP Dome Camera' });
    expect((await mine(R2)).campaigns.map((c) => c.name)).toEqual(['Festival double points']); // not Parthi's dealer
    // The distributor's own points for those units are untouched: another stage.
    expect((await mine(D)).available).toBe(100);
    // The distributor records the dealer's payment: the points count.
    ok(await api.post(`${V}/portal/trade/payments`).set(D.auth).send({ buyerId: d1.id, amount: s.total / 100, mode: 'Cash' }), 201);
    me = await mine(R1);
    expect(me).toMatchObject({ waiting: 0, available: 189 });
    expect((await history(R1))[0]).toMatchObject({ kind: 'earned', points: 189, campaigns: expect.arrayContaining([expect.objectContaining({ name: 'Festival double points' }), expect.objectContaining({ name: "Parthi's dealers bonus" })]) });

    // A unit can earn a source once per stage while it is live (the index).
    const a1 = await RewardAward.findOne({ tenantId, stage: 'dealer', key: 'base', serial: 'RW-A1', live: true }).lean();
    const { _id, createdAt: _c, updatedAt: _u, ...copy } = a1;
    await expect(RewardAward.create({ ...copy, transferId: a1.transferId, line: 9 })).rejects.toMatchObject({ code: 11000 });

    // Returned: RW-A2 and 3 of the 6 cables.
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: s.id, lines: [{ productId: cam.id, qty: 1, serials: ['RW-A2'] }, { productId: cable.id, qty: 3 }], reason: 'Wrong model' }), 201);
    ok(await api.post(`${V}/portal/trade/returns/${ret.id}/decide`).set(D.auth).send({ accept: true }));
    me = await mine(R1);
    expect(me).toMatchObject({ available: 94, takenBack: 95, qualifying: 94 }); // 40 + 50 for RW-A2, half of 9 rounded (5)
    const back = (await history(R1))[0];
    expect(back).toMatchObject({ kind: 'taken_back', points: -95, balance: 94, serials: ['RW-A2'], ref: { number: s.number, returnNumber: ret.number } });
    expect(back.items).toEqual([{ name: '4MP Dome Camera', qty: 1, points: 90 }, { name: 'Cable roll', qty: 3, points: 5 }]);

    // Sold to the dealer again: it earns again, its old points were taken back.
    await resell(d1, R1, [{ productId: cam.id, qty: 1, rate: 3000, serials: ['RW-A2'] }]);
    expect((await mine(R1)).waiting).toBe(90);
  });

  it('counted at dispatch with that setting; held when a payment is rejected; dropped when the invoice is cancelled', async () => {
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ earnWhen: 'dispatched' }));
    await sell(d2, R2, [{ productId: cable.id, qty: 5, rate: 100 }]);
    expect(await mine(R2)).toMatchObject({ available: 5, waiting: 0 });
    expect((await history(R2))[0]).toMatchObject({ kind: 'earned', points: 5, approval: { how: 'Counted when the sale was dispatched' } });
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ earnWhen: 'paid' }));

    const s = await sell(d2, R2, [{ productId: nvr.id, qty: 1, rate: 5000, serials: ['RW-N2'] }]);
    expect(await mine(R2)).toMatchObject({ available: 5, waiting: 50 });
    const pay = await payInvoice(s);
    expect(await mine(R2)).toMatchObject({ available: 55, waiting: 0 });
    // The payment does not hold up: the invoice owes again, the points wait again.
    const check = await PaymentCheck.findOne({ tenantId, kind: 'receipt', paymentIds: pay._id || pay.id }).lean();
    ok(await api.post(`${V}/payment-checks/${check._id}/reject`).set(org.auth).send({ reason: 'Not in the bank statement' }));
    expect(await mine(R2)).toMatchObject({ available: 5, waiting: 50, qualifying: 5 });
    expect((await history(R2))[0]).toMatchObject({ kind: 'held', points: -50, balance: 5 });
    // The invoice is cancelled after all: the waiting points are dropped.
    await BillingDoc.updateOne({ tenantId, _id: s.invoice.id }, { $set: { status: 'Cancelled' } });
    expect(await mine(R2)).toMatchObject({ available: 5, waiting: 0 });
    expect(await RewardAward.findOne({ tenantId, serial: 'RW-N2' }).lean()).toMatchObject({ state: 'dropped', live: false });
  });

  it('points by hand with the reason; tiers and their multiplier; who sees what', async () => {
    expect((await api.post(`${V}/rewards/members/${d1.id}/adjust`).set(sales.auth).send({ points: 10, reason: 'Nope' })).status).toBe(403);
    expect((await api.post(`${V}/rewards/members/${d1.id}/adjust`).set(org.auth).send({ points: -1000, reason: 'Too much' })).status).toBe(409);
    expect((await api.post(`${V}/rewards/members/${d1.id}/adjust`).set(org.auth).send({ points: 10, reason: '' })).status).toBe(422);
    const add = ok(await api.post(`${V}/rewards/members/${dist.id}/adjust`).set(org.auth).send({ points: 2400, reason: 'Welcome to the programme', qualifying: true }), 201);
    expect(add).toMatchObject({ kind: 'adjusted', points: 2400, balance: 2500, qualifying: 2400, note: 'Welcome to the programme', approval: { byName: org.user.name, how: 'Added by hand' } });
    let me = await mine(D);
    expect(me).toMatchObject({ available: 2500, qualifying: 2500, tier: { name: 'Silver', multiplier: 2 }, next: { name: 'Gold', needed: 2500, benefits: ['Priority support', 'Credit limit review'] }, progress: 0 });
    // The partner sees how it was decided, not who.
    expect((await history(D))[0]).toMatchObject({ kind: 'adjusted', note: 'Welcome to the programme', approval: { how: 'Added by hand', byName: '' } });
    // Silver doubles base points: 10 cables at 1 point = 20.
    await sell(dist, D, [{ productId: cable.id, qty: 10, rate: 100 }]);
    expect((await mine(D)).waiting).toBe(20);
    // Spending does not lower qualifying points; taking by hand without "qualifying" does not either.
    ok(await api.post(`${V}/rewards/members/${dist.id}/adjust`).set(org.auth).send({ points: -500, reason: 'Correction' }), 201);
    me = await mine(D);
    expect(me).toMatchObject({ available: 2000, qualifying: 2500, tier: { name: 'Silver' } });

    // Over the last 12 months only: the points added by hand two years ago no longer count for the tier.
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ tierBasis: '12m' }));
    await RewardEntry.collection.updateOne({ partnerId: (await RewardEntry.findOne({ tenantId, kind: 'adjusted', points: 2400 }).lean()).partnerId, kind: 'adjusted', points: 2400 }, { $set: { at: new Date(Date.now() - 730 * 86400_000) } });
    expect(await mine(D)).toMatchObject({ qualifying: 100, tier: { name: 'Bronze' } });
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ tierBasis: 'lifetime' }));

    // Each partner sees only its own points.
    const r2 = await history(R2);
    expect(r2.length).toBe(await RewardEntry.countDocuments({ tenantId, partnerId: d2.id }));
    expect(JSON.stringify(r2)).not.toContain('Parthi');
    // Staff: members by tier, a member's ledger, the overview. Not for sales staff, nor for a partner login.
    const members = ok(await api.get(`${V}/rewards/members?tier=silver`).set(org.auth));
    expect(members.items.map((m) => m.name)).toEqual(['Parthi Distributor']);
    const one = ok(await api.get(`${V}/rewards/members/${d1.id}`).set(org.auth));
    expect(one).toMatchObject({ partner: { name: 'Mani Dealer' }, available: 94, waiting: 90, waitingSales: [expect.objectContaining({ points: 90 })] });
    const led = ok(await api.get(`${V}/rewards/ledger?partnerId=${dist.id}&kind=adjusted`).set(org.auth));
    expect(led.items.map((e) => e.points)).toEqual([-500, 2400]);
    expect(led.items[1].approval.byName).toBe(org.user.name);
    const o = ok(await api.get(`${V}/rewards/overview?from=2020-01-01`).set(org.auth));
    expect(o.now).toMatchObject({ available: 2000 + 94 + 5, waiting: 20 + 90 });
    expect(o.period).toMatchObject({ added: 2400, taken: 500, held: 50, takenBack: 95 });
    expect((await api.get(`${V}/rewards/members`).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/rewards/members`).set(R1.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/rewards`).set(org.auth)).status).toBe(403);
  });
});
