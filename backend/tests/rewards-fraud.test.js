import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { V, ok, rewardsWorld } from './rewards-fixture.js';
import { RewardEntry } from '../src/modules/rewards/model.js';

/**
 * The Fraud monitoring report (Reports centre, Rewards): one delivery address on requests of different
 * partners, many requests in a day, points taken back again and again, and large adjustments by hand. It
 * lists, in neutral words, and blocks nothing. All names are made up.
 */
useTestApp();

describe('Partner Rewards: fraud monitoring report', () => {
  let w;
  const report = async (query = {}, who = w.org) => ok(await api.get(`${V}/network-reports/reward_fraud`).query(query).set(who.auth));
  /** The rows under each heading, without the "None" lines. */
  const blocks = (r) => {
    const out = {};
    let key = null;
    for (const row of r.rows) {
      if (row.section) { key = row.id; out[key] = []; } else if (!row.muted) out[key].push(row);
    }
    return out;
  };

  beforeAll(async () => {
    w = await rewardsWorld('Fraud monitoring org');
    // The first dealer has asked three times already; a fourth request makes a busy day.
    ok(await api.post(`${V}/portal/rewards/gifts/${w.gift.id}/redeem`).set(w.R1.auth).send({ qty: 1, address: { name: 'Maple Person', phone: '9840091002', address: '12 Market Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' } }), 201);
    // Another dealer, the same address written differently.
    ok(await api.post(`${V}/rewards/members/${w.d2.id}/adjust`).set(w.org.auth).send({ points: 6000, reason: 'Opening balance' }), 201);
    ok(await api.post(`${V}/portal/rewards/gifts/${w.gift.id}/redeem`).set(w.R2.auth).send({ qty: 1, address: { name: 'Other Person', phone: '9840091003', address: '12, MARKET ROAD.', city: 'chennai', state: 'Tamil Nadu', pincode: '600001' } }), 201);
    for (let i = 0; i < 3; i += 1) await RewardEntry.create({ tenantId: w.tenantId, partnerId: w.d2.id, kind: 'taken_back', points: -10, balance: 0, text: 'Returned' });
  });

  it('lists each pattern with who, how often and when', async () => {
    const r = await report();
    const b = blocks(r);
    expect(b.address).toHaveLength(1);
    expect(b.address[0]).toMatchObject({ subject: 'Bluebird Electronics, Corner Shop Dealer', count: 5 });
    expect(b.address[0].detail).toContain('12 Market Road');
    expect(b.burst).toEqual([expect.objectContaining({ subject: 'Bluebird Electronics', count: 4, points: 400 })]);
    expect(b.taken).toEqual([expect.objectContaining({ subject: 'Corner Shop Dealer', count: 3, points: 30 })]);
    expect(b.hand).toHaveLength(1);
    expect(b.hand[0]).toMatchObject({ count: 3, points: 6520 }); // +500, −20 and +6,000
    expect(r.cards.map((c) => c.value)).toEqual([1, 1, 1, 1]);
    expect(JSON.stringify([r.rows, r.notes])).not.toMatch(/suspicious|fraudulent|cheat|guilt/i);
  });

  it('holds to a partner, leaves reversals out, and to the period', async () => {
    const d2 = blocks(await report({ partnerId: w.d2.id }));
    expect(d2.address).toHaveLength(1);
    expect(d2.burst).toEqual([]);
    expect(d2.hand).toHaveLength(1);
    // The first dealer's lines by hand are small: not listed.
    expect(blocks(await report({ partnerId: w.d1.id })).hand).toEqual([]);

    const line = await RewardEntry.findOne({ tenantId: w.tenantId, partnerId: w.d2.id, kind: 'adjusted', points: 6000 }).lean();
    // Some of it was spent on the gift request, so top up before the reversal: one more line, then the reversal is not a line.
    ok(await api.post(`${V}/rewards/members/${w.d2.id}/adjust`).set(w.org.auth).send({ points: 200, reason: 'Top up' }), 201);
    ok(await api.post(`${V}/rewards/entries/${line._id}/reverse`).set(w.org.auth).send({ reason: 'Typed for the wrong partner' }), 201);
    expect(blocks(await report()).hand[0]).toMatchObject({ count: 4, points: 6720 });

    const past = await report({ from: '2020-01-01', to: '2020-01-31' });
    expect(Object.values(blocks(past)).flat()).toEqual([]);
    expect(past.rows.filter((x) => x.muted)).toHaveLength(4);
  });

  it('is for those with rewards access, in their own company only', async () => {
    expect((await api.get(`${V}/network-reports/reward_fraud`).set(w.sales.auth)).status).toBe(403);
    const other = await newOrg('Quiet rewards org');
    await setOrgPlan(other, 'enterprise');
    expect(Object.values(blocks(await report({}, other))).flat()).toEqual([]);
    expect((await api.get(`${V}/network-reports/reward_fraud?partnerId=${w.d2.id}`).set(other.auth)).status).toBe(404);
  });

  it('is a file too, with its four headings', async () => {
    const csv = await api.get(`${V}/network-reports/reward_fraud?format=csv`).set(w.org.auth);
    expect(csv.status).toBe(200);
    for (const heading of ['One delivery address on requests of different partners', 'Several gift requests in a short time', 'Points taken back several times', 'Large points adjustments by one person']) expect(csv.text).toContain(heading);
  });
});
