import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api } from './helpers.js';
import { RewardEntry, RewardGift, RewardAward } from '../src/modules/rewards/model.js';
import { TradeTransfer } from '../src/modules/partners/model.js';
import { V, ok, rewardsWorld } from './rewards-fixture.js';

/**
 * The rewards reports of the Reports centre (docs/CHANNEL_NETWORK_PLAN.md phase F, package J): Points
 * transactions, Outstanding reward liability, Reward cost, Campaign performance, and the Distributor
 * and Dealer splits of Loyalty points. Each is checked against the ledger and the Overview on the same
 * world (rewards-fixture.js: issued 750, redeemed 200, outstanding 745), so a figure means the same
 * wherever it is read. A rupee value of a point is used only once the company has set it.
 */
useTestApp();

describe('Rewards reports: they agree with the ledger and the Overview', () => {
  let w;
  const report = async (key, query = {}, auth = w.org.auth) => ok(await api.get(`${V}/network-reports/${key}`).query(query).set(auth));
  const overview = async () => ok(await api.get(`${V}/rewards/overview`).set(w.org.auth));
  const card = (r, label) => r.cards.find((c) => c.label === label)?.value;
  const byName = (r) => Object.fromEntries(r.rows.filter((x) => !x.section).map((x) => [x.name || x.item, x]));

  beforeAll(async () => {
    w = await rewardsWorld('Rewards reports org');
  });

  it('lists them in the Rewards group for those who may open them, and for nobody else', async () => {
    const list = ok(await api.get(`${V}/network-reports`).set(w.org.auth));
    const rewards = list.filter((r) => r.group === 'Rewards').map((r) => r.key);
    // Other reports join this group over time; the ones this file covers must all be in it, in the order the centre lists them.
    const mine = ['loyalty', 'distributor_rewards', 'dealer_rewards', 'points_tx', 'reward_cost', 'liability', 'campaign_perf'];
    expect(rewards.filter((k) => mine.includes(k))).toEqual(mine);
    expect(rewards).toEqual(expect.arrayContaining(['gifts', 'coupons', 'targets']));
    expect(list.find((r) => r.key === 'distributor_rewards')).toMatchObject({ partnerKinds: ['distributor'], filters: ['date', 'partner'] });
    expect(list.find((r) => r.key === 'points_tx').filters).toEqual(['date', 'partner', 'entry']);
    for (const key of ['points_tx', 'reward_cost', 'liability', 'campaign_perf', 'distributor_rewards', 'dealer_rewards']) {
      expect((await api.get(`${V}/network-reports/${key}`).set(w.sales.auth)).status, key).toBe(403);
    }
  });

  it('Points transactions: one line for every entry, the same points as the ledger, the reasons of hand entries', async () => {
    const r = await report('points_tx');
    const ledger = await RewardEntry.find({ tenantId: w.tenantId }).lean();
    expect(r.rows).toHaveLength(ledger.length);
    expect(r.totals.points).toBe(ledger.reduce((a, e) => a + e.points, 0));
    expect(card(r, 'Lines')).toBe(ledger.length);
    expect(card(r, 'Points in')).toBe(ledger.filter((e) => e.points > 0).reduce((a, e) => a + e.points, 0));
    expect(card(r, 'Points out')).toBe(-ledger.filter((e) => e.points < 0).reduce((a, e) => a + e.points, 0));
    const hand = r.rows.filter((x) => x.entry === 'By hand');
    expect(hand.map((x) => [x.partner, x.kind, x.points, x.reason]).sort()).toEqual([['Bluebird Electronics (DLR-001)', 'Dealer', 500, 'Anniversary bonus'], ['Northwind Distributors (DST-001)', 'Distributor', -20, 'Correction of a double entry']]);
    expect(hand.every((x) => x.by)).toBe(true);
    // What the Overview calls issued is earned on sales, target bonuses and points added by hand.
    const issued = r.rows.filter((x) => ['Earned', 'Target bonus'].includes(x.entry) || (x.entry === 'By hand' && x.points > 0)).reduce((a, x) => a + x.points, 0);
    expect(issued).toBe((await overview()).period.issued);
    expect(r.rows.find((x) => x.entry === 'Earned').number).toMatch(/\S/);
    expect(r.rows.filter((x) => x.entry === 'Redeemed').every((x) => x.number.startsWith('GR-'))).toBe(true);
    // Filters: a partner, a kind of entry, dates.
    expect((await report('points_tx', { partnerId: w.d1.id })).rows.every((x) => x.partner === 'Bluebird Electronics (DLR-001)')).toBe(true);
    const one = await report('points_tx', { entry: 'adjusted' });
    expect(one.rows).toHaveLength(2);
    expect(one.scope).toContain('Entry: By hand');
    expect((await report('points_tx', { from: '2020-01-01', to: '2020-01-31' })).rows).toHaveLength(0);
    expect((await api.get(`${V}/network-reports/points_tx`).query({ entry: 'nonsense' }).set(w.org.auth)).status).toBe(422);
    expect((await api.get(`${V}/network-reports/points_tx`).query({ format: 'csv' }).set(w.org.auth)).text).toContain('Anniversary bonus');
  });

  it('Distributor rewards and Dealer rewards: the Loyalty points report for one kind, with issued the same as on the Overview', async () => {
    const all = await report('loyalty');
    const d = await report('distributor_rewards');
    const e = await report('dealer_rewards');
    expect(d.rows.map((x) => x.name)).toEqual(['Northwind Distributors (DST-001)']);
    expect(e.rows.map((x) => x.name)).toEqual(['Bluebird Electronics (DLR-001)']);
    expect(d.totals.earned + e.totals.earned).toBe(all.totals.earned);
    expect(d.totals.adjusted + e.totals.adjusted).toBe(all.totals.adjusted);
    expect(d.totals).toMatchObject({ earned: 50, target: 200, adjusted: -20 });
    expect(e.totals).toMatchObject({ adjusted: 500, redeemed: -200, held: 0 }); // 100 given back comes off what was redeemed
    // Points issued leaves out the points taken by hand: 50 + 200 + 500, as on the Overview.
    expect(card(all, 'Points issued')).toBe((await overview()).period.issued);
    expect(card(d, 'Points issued')).toBe(250);
    expect(card(e, 'Points issued')).toBe(500);
    // The wrong kind of partner is refused.
    expect((await api.get(`${V}/network-reports/dealer_rewards`).query({ partnerId: w.dist.id }).set(w.org.auth)).status).toBe(400);
    expect((await report('dealer_rewards', { partnerId: w.d1.id })).rows).toHaveLength(1);
  });

  it('Outstanding reward liability: points by partner and kind as of now, in rupees only when a point has a value', async () => {
    const r = await report('liability');
    const ov = await overview();
    expect(r.asOf).toBe(true);
    expect(r.from).toBeNull();
    expect(r.totals).toEqual({ available: ov.now.available, waiting: ov.now.waiting, reserved: ov.now.reserved, outstanding: ov.now.outstanding });
    expect(r.rows.map((x) => [x.name, x.kind, x.outstanding])).toEqual([['Bluebird Electronics (DLR-001)', 'Dealer', 435], ['Northwind Distributors (DST-001)', 'Distributor', 230], ['Corner Shop Dealer (DLR-002)', 'Dealer', 80]]);
    expect(r.rows.find((x) => x.name === 'Bluebird Electronics (DLR-001)')).toMatchObject({ available: 300, waiting: 35, reserved: 100 });
    expect(r.columns.map((c) => c.key)).not.toContain('value'); // no value of a point: no rupees, and no guess
    expect(r.scope).toContain('Set the value of a point in Rewards settings to see rupees');
    expect(r.notes).toContain('Set the value of a point in Rewards settings to see rupees');
    expect(r.cards.map((c) => c.label)).toEqual(['Points outstanding', 'Partners holding points']);
    expect(r.more[0].rows.map((x) => [x.name, x.partners, x.outstanding])).toEqual([['Distributors', 1, 230], ['Dealers', 2, 515]]);
    // Once the company says a point is worth ₹0.50, every figure gains its rupees: 745 points is ₹372.50.
    ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: 0.5 }));
    const v = await report('liability');
    expect(v.columns.map((c) => c.key)).toContain('value');
    expect(v.totals.value).toBe(745 * 50);
    expect(v.rows.find((x) => x.name === 'Corner Shop Dealer (DLR-002)').value).toBe(80 * 50);
    expect(card(v, 'Value of those points')).toBe(37250);
    expect(v.scope).toContain('A point is worth ₹0.50');
    expect(v.more[0].rows.find((x) => x.name === 'Dealers').value).toBe(515 * 50);
    // One partner; a login that may not see rewards sees nothing.
    const one = await report('liability', { partnerId: w.dist.id });
    expect(one.rows.map((x) => x.name)).toEqual(['Northwind Distributors (DST-001)']);
    expect(one.more).toEqual([]);
  });

  it('Reward cost: points issued and redeemed as on the Overview, the discounts, the gifts sent, and no grand total', async () => {
    ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: null }));
    const ov = await overview();
    const bare = await report('reward_cost');
    const row = (r, id) => r.rows.find((x) => x.id === id);
    expect(row(bare, 'issued').points).toBe(ov.period.issued);
    expect(row(bare, 'earned').points + row(bare, 'target').points + row(bare, 'adjusted').points).toBe(ov.period.issued);
    expect(row(bare, 'redeemed').points).toBe(ov.period.redeemed);
    expect(row(bare, 'coupons').value).toBe(6000); // the ₹50 and ₹10 coupons, before GST
    expect(row(bare, 'coupons').item).toContain('2 uses');
    expect(bare.rows.filter((x) => !x.section && x.id !== 'coupons' && x.id !== 'gifts').every((x) => x.value === undefined)).toBe(true); // points have no rupees without a value
    expect(bare.notes).toContain('Set the value of a point in Rewards settings to see rupees');
    expect(bare.cards.map((c) => c.label)).toEqual(['Points issued', 'Points redeemed', 'Coupon discounts']);
    expect(bare.totals).toBeNull();
    // The coupon figure is the Coupons report's.
    expect((await report('coupons')).totals.discount).toBe(row(bare, 'coupons').value);

    ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: 0.5 }));
    // A gift that cost ₹1,200 to buy is sent out: the cost of gifts sent comes to that.
    await RewardGift.updateOne({ tenantId: w.tenantId, _id: w.gift.id }, { $set: { purchaseCost: 120000 } });
    ok(await api.post(`${V}/rewards/orders/${w.orders.approved.id}/dispatch`).set(w.org.auth).send({ carrier: 'Any Courier', tracking: 'TRK1' }));
    const v = await report('reward_cost');
    expect(row(v, 'issued')).toMatchObject({ points: 750, value: 750 * 50 });
    expect(row(v, 'redeemed')).toMatchObject({ points: 200, value: 200 * 50 });
    expect(row(v, 'gifts')).toMatchObject({ value: 120000 });
    expect(row(v, 'gifts').item).toContain('1 unit');
    expect(card(v, 'Value of points issued')).toBe(37500);
    // One partner's cost is that partner's: the first dealer had the 500 by hand and the gifts.
    const d1 = await report('reward_cost', { partnerId: w.d1.id });
    expect(row(d1, 'issued').points).toBe(500);
    expect(row(d1, 'redeemed').points).toBe(200);
    expect(row(d1, 'coupons').value).toBe(0);
    expect(row(d1, 'gifts').value).toBe(120000);
    expect(row(await report('reward_cost', { partnerId: w.d2.id }), 'coupons').value).toBe(6000);
    expect(row(await report('reward_cost', { from: '2020-01-01', to: '2020-01-31' }), 'issued').points).toBe(0);
  });

  it('Campaign performance: the partners, units, purchases and points of each campaign, as the Campaigns tab counts them', async () => {
    const r = await report('campaign_perf');
    const names = byName(r);
    expect(Object.keys(names).sort()).toEqual(['Camera bonus', 'Festival double']);
    // The lines they applied to, read from the sales themselves.
    const sale = async (s) => (await TradeTransfer.findOne({ tenantId: w.tenantId, _id: s.id }).lean()).lines;
    const { s1, s2, s3, s4 } = w.sales_;
    const [l1, l2, l3, l4] = [(await sale(s1))[0], (await sale(s2))[0], (await sale(s3))[0], (await sale(s4))[0]];
    expect(names['Camera bonus']).toMatchObject({ kind: 'Bonus a unit', who: 'All distributors and dealers', state: 'Running', partners: 2, units: 3, points: 45, value: l1.taxable + l2.taxable });
    expect(names['Festival double']).toMatchObject({ kind: 'Multiplied points', who: 'All dealers', partners: 2, units: 5, points: 100, value: l2.taxable + l3.taxable + l4.taxable });
    // Points given are the Campaigns tab's own figure, and the award records' total.
    const tab = ok(await api.get(`${V}/rewards/campaigns?state=all`).set(w.org.auth)).items;
    for (const c of tab) expect(names[c.name].points).toBe(c.earned.points);
    expect(names['Camera bonus'].partners).toBe(tab.find((c) => c.name === 'Camera bonus').earned.partners);
    const awarded = await RewardAward.find({ tenantId: w.tenantId, campaignId: { $ne: null }, state: { $in: ['waiting', 'counted'] } }).lean();
    expect(r.totals.points).toBe(awarded.reduce((a, x) => a + x.points - x.back, 0));
    // Units and value are not totalled (a line two campaigns apply to is under each).
    expect(r.totals).toEqual({ points: 145 });
    expect(card(r, 'Campaigns')).toBe(2);
    expect(card(r, 'Running')).toBe(2);
    // A period before the campaigns ran lists none of them; one campaign's run can be left out by dates.
    expect((await report('campaign_perf', { from: '2020-01-01', to: '2020-01-31' })).rows).toHaveLength(0);
  });

  it('gives each as a file too', async () => {
    for (const key of ['points_tx', 'reward_cost', 'liability', 'campaign_perf', 'distributor_rewards', 'dealer_rewards']) {
      const csv = await api.get(`${V}/network-reports/${key}`).query({ format: 'csv' }).set(w.org.auth);
      expect(csv.status, key).toBe(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
    }
    const xlsx = await api.get(`${V}/network-reports/liability`).query({ format: 'xlsx' }).set(w.org.auth).buffer().parse((res, cb) => { const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(xlsx.status).toBe(200);
    expect(xlsx.body.subarray(0, 2).toString()).toBe('PK');
  });
});
