import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Notification } from '../src/models/index.js';
import { PaymentCheck } from '../src/modules/payproof/model.js';
import { RewardAccount, RewardAward, RewardEntry, RewardSettings } from '../src/modules/rewards/model.js';
import { addMonthsYmd, byDay, expiryDayOf, replay, runExpiry } from '../src/modules/rewards/expiry.js';
import { dayOf } from '../src/modules/rewards/engine.js';
import { V, ok, tradeLogin } from './rewards-fixture.js';

/**
 * Partner Rewards: points expiring after N months (oldest first, reminders, never below what was spent), and the early-payment
 * bonus (given when a sale is paid in time, taken back when the payment does not go through). All names are made up.
 */
useTestApp();

const DAY = 86400_000;
const today = () => dayOf();
const shift = (ymd, n) => new Date(Date.parse(ymd) + n * DAY).toISOString().slice(0, 10);
const noon = (ymd) => new Date(`${ymd}T12:00:00+05:30`);
const HOME = { name: 'Lakeside Electronics', phone: '9840077002', address: '4 Tank Road', city: 'Madurai', state: 'Tamil Nadu', pincode: '625001' };
let refN = 0;
const upi = () => `6543${String(Date.now()).slice(-6)}${String(++refN).padStart(2, '0')}`;

describe('points expiry: days and oldest-first', () => {
  it('adds months to the end of a shorter month', () => {
    expect(addMonthsYmd('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsYmd('2027-01-31', 13)).toBe('2028-02-29');
    expect(addMonthsYmd('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonthsYmd('2026-03-31', 12)).toBe('2027-03-31');
  });

  it('counts a point by its India day, or from the day expiry was switched on if later', () => {
    const s = { expiryMonths: 12, expirySince: '2025-01-01' };
    expect(expiryDayOf(new Date('2026-01-31T18:29:59Z'), s)).toBe('2027-01-31'); // 31 January in India
    expect(expiryDayOf(new Date('2026-01-31T18:30:00Z'), s)).toBe('2027-02-01'); // 1 February in India
    expect(expiryDayOf(new Date('2026-01-31T18:30:00Z'), { ...s, expirySince: '2026-06-01' })).toBe('2027-06-01');
    const lots = [{ at: new Date('2026-01-31T18:30:00Z'), left: 40 }];
    expect(byDay(lots, s, '2027-02-01')).toEqual({ due: 0, upcoming: [{ day: '2027-02-01', points: 40, daysLeft: 0 }] }); // usable through its day
    expect(byDay(lots, s, '2027-02-02')).toEqual({ due: 40, upcoming: [] });
  });

  const entry = (id, kind, points, extra = {}) => ({ _id: `e${id}`, at: new Date(Date.UTC(2026, 0, id)), kind, points, qualifying: 0, ref: {}, ...extra });
  const left = (entries) => Object.fromEntries(replay(entries).lots.map((l) => [l.entryId, l.left]));

  it('spends, releases and takes back oldest first', () => {
    const ledger = [
      entry(1, 'earned', 100, { qualifying: 100, ref: { transferId: 't1' } }),
      entry(2, 'adjusted', 50),
      entry(3, 'redeemed', -60, { ref: { orderId: 'o1' } }),
      entry(4, 'earned', 80, { qualifying: 80, ref: { transferId: 't2' } }),
      entry(5, 'redeemed', -70, { ref: { orderId: 'o2' } }),
      entry(6, 'released', 60, { ref: { orderId: 'o1' } }), // back into the points it came out of
      entry(7, 'taken_back', -30, { qualifying: -30, ref: { transferId: 't2' } }), // from that sale's own points
      entry(8, 'redeemed', -10, { ref: { couponId: 'c1' } }),
      entry(9, 'released', 10, { ref: { couponId: 'c1' } }),
      entry(10, 'adjusted', -5),
    ];
    expect(left(ledger)).toEqual({ e1: 55, e2: 20, e4: 50 });
    expect(Object.values(left(ledger)).reduce((a, n) => a + n, 0)).toBe(ledger.reduce((a, e) => a + e.points, 0));
  });

  it('repays points taken when none were left, and remembers what expired of a sale', () => {
    const owing = [entry(1, 'earned', 50, { qualifying: 50, ref: { transferId: 't1' } }), entry(2, 'redeemed', -50, { ref: { orderId: 'o1' } }), entry(3, 'taken_back', -20, { qualifying: -20, ref: { transferId: 't1' } }), entry(4, 'adjusted', 30)];
    expect(left(owing)).toEqual({ e4: 10 });
    const gone = [entry(1, 'earned', 50, { qualifying: 50, ref: { transferId: 't1' } }), entry(2, 'expired', -50)];
    expect(replay(gone).expiredOf.get('t1|goods')).toBe(50);
  });
});

describe('points expiry: settings, reminders, the job and what is shown', () => {
  let org, tenantId, cam, dist, d1, d2, D, R1, R2, sales, gift;

  const mine = async (who) => ok(await api.get(`${V}/portal/rewards`).set(who.auth));
  const member = async (p) => ok(await api.get(`${V}/rewards/members/${p.id}`).set(org.auth));
  const account = (p) => RewardAccount.findOne({ tenantId, partnerId: p.id }).lean();
  const adjust = async (p, points, extra = {}) => ok(await api.post(`${V}/rewards/members/${p.id}/adjust`).set(org.auth).send({ points, reason: 'Made-up top up', ...extra }), 201);
  const put = async (body, auth = org.auth) => api.put(`${V}/rewards/settings`).set(auth).send(body);
  const job = (now = new Date()) => runExpiry({ tenantId, userName: 'MangoFlo' }, { now });
  const expired = (p) => RewardEntry.find({ tenantId, partnerId: p.id, kind: 'expired' }).sort({ at: 1 }).lean();
  const told = async (re) => (await Notification.find({ tenantId, type: 'portal.rewards' }).lean()).filter((n) => re.test(n.title));
  const move = (id, ms) => RewardEntry.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(id)) }, { $set: { at: new Date(ms) } });
  /** Moves a partner's whole ledger back by so many days, keeping its order. */
  const age = async (p, days) => {
    const list = await RewardEntry.find({ tenantId, partnerId: p.id }).sort({ at: 1, _id: 1 }).lean();
    for (const [i, e] of list.entries()) await move(e._id, Date.now() - days * DAY + i * 1000);
  };
  const since = (ymd) => RewardSettings.updateOne({ tenantId, singleton: true }, { $set: { expirySince: ymd } });
  const sale = async (path, who, body) => ok(await api.post(`${V}${path}`).set(who.auth).send(body), 201);

  beforeAll(async () => {
    org = await newOrg('Expiry org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: '4MP Dome Camera', sku: 'EX-CAM', price: 1000, gstRate: 18, trackStock: true, openingStock: 200 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Harbour Distributors', '9840077001'), await customer('Lakeside Electronics', '9840077002'), await customer('Hilltop Dealer', '9840077003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d2.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Harbour person');
    R1 = await tradeLogin(org, d1.id, 'Lakeside person');
    R2 = await tradeLogin(org, d2.id, 'Hilltop person');
    sales = await addMember(org, 'sales_executive');
    ok(await put({ enabled: true, earnWhen: 'dispatched' }));
    await sale('/rewards/rules', org, { name: 'Any product', points: 10 });
    gift = await sale('/rewards/gifts', org, { name: 'Desk lamp', points: 300, stock: 20 });
  });

  it('is off until months are set; switching it on starts the clock for points already held', async () => {
    expect(ok(await api.get(`${V}/rewards/settings`).set(org.auth))).toMatchObject({ expiryMonths: null, expirySince: null });
    await adjust(d1, 1000, { qualifying: true });
    ok(await api.post(`${V}/portal/rewards/gifts/${gift.id}/redeem`).set(R1.auth).send({ qty: 1, address: HOME }), 201);
    await adjust(d1, 500);
    await age(d1, 1000); // earned long ago
    expect(await job(new Date(Date.now() + 40 * DAY))).toMatchObject({ expired: 0, reminded: 0 });

    for (const bad of [5, 121, 7.5, 'soon']) expect((await put({ expiryMonths: bad })).status, String(bad)).toBe(422);
    expect((await put({ expiryMonths: 12 }, sales.auth)).status).toBe(403);
    expect(ok(await put({ expiryMonths: 12 }))).toMatchObject({ expiryMonths: 12, expirySince: today() });
    expect(ok(await put({ expiryMonths: 18 }))).toMatchObject({ expiryMonths: 18, expirySince: today() });
    expect(ok(await put({ expiryMonths: '' }))).toMatchObject({ expiryMonths: null, expirySince: null });
    expect(ok(await put({ expiryMonths: 12 }))).toMatchObject({ expiryMonths: 12, expirySince: today() });

    // Nothing is lost on the day it is switched on: the months of old points start today.
    expect(await job()).toMatchObject({ expired: 0, reminded: 0 });
    const day = addMonthsYmd(today(), 12);
    expect((await member(d1)).expiring).toMatchObject({ on: true, months: 12, soon: 0, next: { day, points: 1200 }, upcoming: [{ day, points: 1200 }] });
    expect((await mine(R1)).expiring).toMatchObject({ on: true, next: { day, points: 1200 } });
    expect((await mine(R2)).expiring).toMatchObject({ on: true, soon: 0, next: null });
  });

  it('reminds once at each of 60, 30 and 7 days', async () => {
    const day = addMonthsYmd(today(), 12);
    const run = async (before) => (await job(noon(shift(day, -before)))).reminded;
    expect(await run(61)).toBe(0);
    expect(await run(50)).toBe(1);
    expect(await run(50)).toBe(0);
    expect(await run(31)).toBe(0);
    expect(await run(30)).toBe(1);
    expect(await run(29)).toBe(0);
    expect(await run(7)).toBe(1);
    expect(await run(6)).toBe(0);
    expect(await job(noon(day))).toMatchObject({ expired: 0, reminded: 0 }); // still usable on its day
    const notes = await told(/expire soon/);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toMatchObject({ title: '1,200 reward points expire soon', link: '/portal/rewards' });
  });

  it('expires what is past its day, only points that can be spent, once; released points keep their date; the tier stays', async () => {
    const before = await account(d1);
    expect(before).toMatchObject({ available: 1200, reserved: 300, qualifying: 1000 });
    await age(d1, 400);
    await since(shift(today(), -400));
    expect(await job()).toMatchObject({ expired: 1200, failed: 0 });
    expect(await job()).toMatchObject({ expired: 0, reminded: 0 });
    expect(await account(d1)).toMatchObject({ available: 0, reserved: 300, expired: 1200, qualifying: 1000 });
    expect(await expired(d1)).toEqual([expect.objectContaining({ points: -1200, balance: 0, qualifying: 0, text: 'Points expired: not used within 12 months' })]);
    expect(await told(/reward points expired/)).toHaveLength(1);

    // The gift request is turned down: its points come back with the date they had, so they lapse too.
    const order = ok(await api.get(`${V}/rewards/orders`).set(org.auth)).items.find((o) => o.kind === 'redemption');
    ok(await api.post(`${V}/rewards/orders/${order.id}/reject`).set(org.auth).send({ reason: 'Not this month' }));
    expect(await account(d1)).toMatchObject({ available: 300, reserved: 0 });
    expect(await job()).toMatchObject({ expired: 300 });
    expect(await account(d1)).toMatchObject({ available: 0, expired: 1500 });
    expect(await expired(d1)).toHaveLength(2);

    expect(await member(d1)).toMatchObject({ expired: 1500, expiring: { on: true, soon: 0, next: null } });
    const portal = await mine(R1);
    expect(portal).toMatchObject({ expired: 1500, available: 0, expiring: { on: true, soon: 0 } });
    const history = ok(await api.get(`${V}/portal/rewards/ledger`).set(R1.auth)).items;
    expect(history.filter((e) => e.kind === 'expired')).toHaveLength(2);
    expect(ok(await api.get(`${V}/rewards/overview`).set(org.auth)).period.expired).toBe(1500);
  });

  it('points past their day cannot be shown or spent before the job has run', async () => {
    const a = await adjust(d1, 200);
    await move(a.id, Date.now() - 399 * DAY);
    expect(await mine(R1)).toMatchObject({ available: 0, expired: 1700 }); // taken off as it was read
    const b = await adjust(d1, 400);
    await move(b.id, Date.now() - 398 * DAY);
    expect((await api.post(`${V}/portal/rewards/gifts/${gift.id}/redeem`).set(R1.auth).send({ qty: 1, address: HOME })).status).toBe(409);
    expect(await account(d1)).toMatchObject({ available: 0, expired: 2100 });
  });

  it('does not take points twice when a sale is returned after they expired', async () => {
    await sale('/partners/transfers', org, { buyerId: dist.id, lines: [{ productId: cam.id, qty: 10, rate: 1000 }] }).then(async (s) => {
      ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
      ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({}));
    });
    const s = await sale('/portal/trade/sales', D, { buyerId: d2.id, lines: [{ productId: cam.id, qty: 5, rate: 1000 }] });
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(R2.auth).send({}));
    expect(await account(d2)).toMatchObject({ available: 50, qualifying: 50 });
    await age(d2, 400);
    expect(await job()).toMatchObject({ expired: expect.any(Number) });
    expect(await account(d2)).toMatchObject({ available: 0, expired: 50 });
    const ret = await sale('/portal/trade/returns', R2, { transferId: s.id, lines: [{ productId: cam.id, qty: 2 }], reason: 'Wrong model' });
    ok(await api.post(`${V}/portal/trade/returns/${ret.id}/decide`).set(D.auth).send({ accept: true }));
    expect(await account(d2)).toMatchObject({ available: 0, takenBack: 0, qualifying: 30, expired: 50 });
    const back = await RewardEntry.findOne({ tenantId, partnerId: d2.id, kind: 'taken_back' }).lean();
    expect(back).toMatchObject({ points: 0, qualifying: -20, balance: 0 });
  });

  it('does not reverse a credit by hand once its points have expired', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Canal Street Dealer', phone: '9840077004', company: 'Canal Street Dealer' }), 201);
    const d3 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    const a = await adjust(d3, 40);
    await move(a.id, Date.now() - 396 * DAY);
    expect(await job()).toMatchObject({ expired: 40 });
    await adjust(d3, 60);
    const r = await api.post(`${V}/rewards/entries/${a.id}/reverse`).set(org.auth).send({ reason: 'Given to the wrong partner' });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('already expired');
    expect(await account(d3)).toMatchObject({ available: 60, expired: 40 });
  });

  it('nothing lapses while the programme is off', async () => {
    const a = await adjust(d1, 90);
    await move(a.id, Date.now() - 397 * DAY);
    ok(await put({ enabled: false }));
    expect(await job()).toMatchObject({ expired: 0 });
    expect((await mine(R1)).expiring).toMatchObject({ on: false });
    expect(await account(d1)).toMatchObject({ available: 90 });
    ok(await put({ enabled: true }));
    // Frozen rewards do not lapse either, and no lapse date is shown while they are.
    ok(await api.post(`${V}/rewards/members/${d1.id}/freeze`).set(org.auth).send({ reason: 'Checking a gift request' }));
    expect(await job()).toMatchObject({ expired: 0, reminded: 0 });
    expect((await member(d1)).expiring).toMatchObject({ on: true, soon: 0, next: null });
    expect(await account(d1)).toMatchObject({ available: 90 });
    ok(await api.post(`${V}/rewards/members/${d1.id}/unfreeze`).set(org.auth).send({ reason: 'Checked and fine' }));
  });

  it('shows the Points expiry report to those who may open rewards reports', async () => {
    await adjust(d2, 70);
    const r = ok(await api.get(`${V}/network-reports/points_expiry`).set(org.auth));
    const row = Object.fromEntries(r.rows.map((x) => [x.name.split(' (')[0], x]));
    // d1's 90 points are past their day (the job has not run since the programme was switched on again).
    expect(row['Lakeside Electronics']).toMatchObject({ kind: 'Dealer', available: 90, d30: 90, later: 0, expired: 2100 });
    expect(row['Hilltop Dealer']).toMatchObject({ available: 70, d30: 0, d60: 0, later: 70, expired: 50, first: addMonthsYmd(today(), 12) });
    expect(r.totals.expired).toBe(2190);
    expect(r.cards.find((c) => c.label === 'Expired in all').value).toBe(2190);
    expect(r.more[0].rows.length).toBe(await RewardEntry.countDocuments({ tenantId, kind: 'expired' }));
    expect(r.scope).toContain('12 months');
    const one = ok(await api.get(`${V}/network-reports/points_expiry`).query({ partnerId: d2.id }).set(org.auth));
    expect(one.rows.map((x) => x.name.split(' (')[0])).toEqual(['Hilltop Dealer']);
    const old = ok(await api.get(`${V}/network-reports/points_expiry`).query({ from: '2020-01-01', to: '2020-01-31' }).set(org.auth));
    expect(old.totals.expired).toBe(0);
    expect((await api.get(`${V}/network-reports/points_expiry`).query({ format: 'csv' }).set(org.auth)).text).toContain('Lapse within 30 days');
    expect((await api.get(`${V}/network-reports/points_expiry`).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/network-reports/points_expiry`).set(R1.auth)).status).toBe(403);
    const loyalty = ok(await api.get(`${V}/network-reports/loyalty`).set(org.auth));
    expect(loyalty.totals.expired).toBe(-2190);
  });
});

describe('the early-payment bonus', () => {
  let org, tenantId, cam, dist, d1, D, R1;

  const mine = async (who = D) => ok(await api.get(`${V}/portal/rewards`).set(who.auth));
  const account = (p = dist) => RewardAccount.findOne({ tenantId, partnerId: p.id }).lean();
  const early = (s) => RewardAward.find({ tenantId, transferId: s.id, key: /^e:/ }).sort({ withinDays: 1 }).lean();
  const sell = async (qty = 2) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty, rate: 1000 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({}));
    return s;
  };
  const pay = async (s) => ok(await api.post(`${V}/payments`).set(org.auth).send({ docId: s.invoice.id, amount: s.total / 100, mode: 'UPI', reference: upi() }), 201);
  const backdate = (s, days) => BillingDoc.updateOne({ tenantId, _id: s.invoice.id }, { $set: { date: new Date(Date.now() - days * DAY) } });

  beforeAll(async () => {
    org = await newOrg('Early payment org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: '8MP Bullet Camera', sku: 'EP-CAM', price: 1000, gstRate: 18, trackStock: true, openingStock: 200 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1] = [await customer('Riverside Distributors', '9840066001'), await customer('Gatehouse Dealer', '9840066002')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Riverside person');
    R1 = await tradeLogin(org, d1.id, 'Gatehouse person');
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true, earnWhen: 'paid' }));
    const rule = async (body) => ok(await api.post(`${V}/rewards/rules`).set(org.auth).send(body), 201);
    await rule({ name: 'Any product', points: 10 });
    expect((await api.post(`${V}/rewards/rules`).set(org.auth).send({ kind: 'early', name: 'No days', points: 5 })).status).toBe(422);
    const week = await rule({ kind: 'early', name: 'Paid in a week', points: 500, withinDays: 7 });
    expect(week).toMatchObject({ kind: 'early', withinDays: 7, points: 500, scope: 'all', minQty: 1 });
    await rule({ kind: 'early', name: 'Paid in a month', points: 200, withinDays: 30 });
    const changed = ok(await api.patch(`${V}/rewards/rules/${week.id}`).set(org.auth).send({ name: 'Paid within a week', scope: 'brand', values: ['Lumen'] }));
    expect(changed).toMatchObject({ kind: 'early', name: 'Paid within a week', scope: 'all', values: [] });
  });

  it('gives the best bonus met when the sale is paid in time; takes it back on a bounce and gives it again', async () => {
    const s = await sell();
    expect(await early(s)).toHaveLength(2);
    expect(await mine()).toMatchObject({ waiting: 20, available: 0 }); // the bonus is not "waiting" points
    expect(ok(await api.get(`${V}/partners/transfers/${s.id}`).set(org.auth)).rewards.points).toEqual({ waiting: 20, counted: 0 });
    const p = await pay(s);
    expect(await mine()).toMatchObject({ available: 520, waiting: 0, earned: 520, qualifying: 20 });
    expect(await mine()).toMatchObject({ available: 520 }); // once
    expect((await early(s)).map((a) => [a.withinDays, a.state])).toEqual([[7, 'counted'], [30, 'dropped']]);
    const [bonus] = await RewardEntry.find({ tenantId, partnerId: dist.id, qualifying: 0, kind: 'earned' }).lean();
    expect(bonus).toMatchObject({ points: 500, text: `Early payment on ${s.number}` });
    expect(await Notification.countDocuments({ tenantId, title: '500 bonus points for paying early' })).toBeGreaterThan(0);

    const check = await PaymentCheck.findOne({ tenantId, kind: 'receipt', paymentIds: p.id || p._id }).lean();
    ok(await api.post(`${V}/payment-checks/${check._id}/reject`).set(org.auth).send({ reason: 'Not in the bank statement' }));
    expect(await mine()).toMatchObject({ available: 0, waiting: 20, qualifying: 0 });
    expect((await early(s)).map((a) => [a.withinDays, a.state])).toEqual([[7, 'waiting'], [30, 'waiting']]);
    await pay(s);
    expect(await mine()).toMatchObject({ available: 520, waiting: 0 });
    expect(await account()).toMatchObject({ earned: 520, takenBack: 0 }); // given, held, given again: issued counts the bonus once
  });

  it('paid later gives the longer rule, or nothing; a cancelled sale takes it back', async () => {
    const at = async () => (await account()).available;
    const start = await at();
    const late = await sell();
    await backdate(late, 10);
    await pay(late);
    await mine();
    expect(await at()).toBe(start + 20 + 200);
    const tooLate = await sell();
    await backdate(tooLate, 40);
    await pay(tooLate);
    await mine();
    expect(await at()).toBe(start + 220 + 20);
    expect((await early(tooLate)).every((a) => a.state === 'dropped')).toBe(true);
    await BillingDoc.updateOne({ tenantId, _id: late.invoice.id }, { $set: { status: 'Cancelled' } });
    await mine();
    expect(await at()).toBe(start + 20);
    expect((await early(late)).map((a) => a.state).sort()).toEqual(['dropped', 'taken_back']);
  });

  it('works on a distributor\'s sale paid to the distributor', async () => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 1000 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(R1.auth).send({}));
    expect(await mine(R1)).toMatchObject({ waiting: 10, available: 0 });
    ok(await api.post(`${V}/portal/trade/payments`).set(D.auth).send({ buyerId: d1.id, amount: s.total / 100, mode: 'UPI', reference: upi() }), 201);
    expect(await mine(R1)).toMatchObject({ available: 510, waiting: 0, qualifying: 10 });
  });
});
