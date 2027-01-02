import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification } from '../src/models/index.js';
import { RewardAccount, RewardSettings } from '../src/modules/rewards/model.js';
import { tierOf, qualifyingOf, accountView, settingsOf } from '../src/modules/rewards/engine.js';
import { refreshPurchases, syncTiers } from '../src/modules/rewards/tier-watch.js';

/**
 * Partner Rewards, membership tiers v2 (docs/CHANNEL_NETWORK_PLAN.md phase F, section 7): one list of tiers with thresholds and
 * multipliers of their own for distributors and for dealers, an optional basis of purchases in the last 12 months (₹ before GST),
 * a notice (once) when a partner's tier changes, and the Membership tiers tab's figures. Settings saved before stages existed
 * behave exactly as they did.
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

// The function this work moved out of engine.js, as it was, to show the same answers for the same settings.
function oldTierOf(s, q) {
  const tiers = [...s.tiers].sort((a, b) => a.min - b.min);
  let at = tiers[0];
  for (const t of tiers) if (q >= t.min) at = t;
  const next = tiers.find((t) => t.min > q) || null;
  const view = (t) => ({ key: t.key, name: t.name, min: t.min, multiplier: t.multiplier || 1, benefits: t.benefits || [] });
  return {
    tier: view(at),
    next: next ? { ...view(next), needed: next.min - q } : null,
    progress: next ? Math.max(0, Math.min(100, Math.floor(((q - at.min) * 100) / (next.min - at.min)))) : 100,
  };
}

describe('Partner Rewards: membership tiers for distributors and dealers', () => {
  let org, tenantId, ctx, cam, dist, d1, d2, D, R1, R2;
  const bought = {}; // the sales the dealer's purchases are made of
  const mine = async (who) => ok(await api.get(`${V}/portal/rewards`).set(who.auth));
  const settings = () => api.get(`${V}/rewards/settings`).set(org.auth).then((r) => ok(r));
  const put = (body) => api.put(`${V}/rewards/settings`).set(org.auth).send(body);
  const members = async () => Object.fromEntries(ok(await api.get(`${V}/rewards/members?limit=100`).set(org.auth)).items.map((m) => [m.name, m]));
  const give = (p, points, qualifying = true) => api.post(`${V}/rewards/members/${p.id}/adjust`).set(org.auth).send({ points, reason: 'Opening points', qualifying }).then((r) => ok(r, 201));
  const told = (title) => Notification.countDocuments({ tenantId, title }).setOptions({ crossTenant: true });
  const sell = async (buyer, login, lines) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };
  const resell = async (dealer, login, lines) => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };

  beforeAll(async () => {
    org = await newOrg('Tiers v2 org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    ctx = { tenantId, userName: 'MangoFlo' };
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', sku: 'TV-CAM', price: 3000, gstRate: 18, trackStock: true, openingStock: 500 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Acme Distributors', '9840092001'), await customer('Bright Dealer', '9840092002'), await customer('Solo Dealer', '9840092003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false }), 201);
    D = await tradeLogin(org, dist.id, 'Acme person');
    R1 = await tradeLogin(org, d1.id, 'Bright person');
    R2 = await tradeLogin(org, d2.id, 'Solo person');
  });

  it('settings saved before stages existed behave exactly as they did', async () => {
    // The defaults: no stage sets anything, and every stage ends up with the tier's own figures.
    const s = await settings();
    expect(s).toMatchObject({ tierBasis: 'lifetime', unit: 'points' });
    for (const t of s.tiers) {
      expect(t.distributor).toEqual({ min: null, minValue: null, multiplier: null });
      expect(t.dealer).toEqual({ min: null, minValue: null, multiplier: null });
      expect(t.effective.dealer).toEqual({ min: t.min, minValue: null, multiplier: t.multiplier });
      expect(t.effective.distributor).toEqual({ min: t.min, minValue: null, multiplier: t.multiplier });
    }
    // A settings document written by the old code (no stage figures, no rupee figures) is read the same way, with no migration.
    const legacy = {
      tierBasis: '12m',
      tiers: [
        { key: 'bronze', name: 'Bronze', min: 0, multiplier: 1, benefits: [] },
        { key: 'silver', name: 'Silver', min: 2500, multiplier: 1.25, benefits: ['Priority support'] },
        { key: 'gold', name: 'Gold', min: 5000, multiplier: 1.5, benefits: [] },
        { key: 'platinum', name: 'Platinum', min: 15000, multiplier: 2, benefits: [] },
      ],
    };
    for (const q of [0, 1, 2499, 2500, 2501, 4999, 5000, 7777, 14999, 15000, 1e6]) {
      const want = oldTierOf(legacy, q);
      for (const stage of [undefined, 'distributor', 'dealer']) {
        const got = tierOf(legacy, q, stage);
        expect({ tier: got.tier, next: got.next, progress: got.progress }).toEqual(want);
        expect(got.unit).toBe('points');
      }
      expect(tierOf(legacy, q)).toEqual(tierOf(legacy, q, undefined)); // callers that pass no stage are unchanged
    }
    expect(accountView(legacy, { available: 5 }, 2600, 'dealer')).toMatchObject({ available: 5, qualifying: 2600, tier: { name: 'Silver', multiplier: 1.25 }, next: { name: 'Gold', needed: 2400 } });

    // The same document in the database: the settings page, the members and the partner's page read it, and a save that sends no stage
    // figures keeps it working.
    const raw = await RewardSettings.collection.insertOne({ tenantId: new mongoose.Types.ObjectId(tenantId), singleton: true, enabled: true, earnWhen: 'dispatched', ...legacy, createdAt: new Date(), updatedAt: new Date() });
    const view = await settings();
    expect(view.tiers.map((t) => [t.name, t.min, t.multiplier])).toEqual([['Bronze', 0, 1], ['Silver', 2500, 1.25], ['Gold', 5000, 1.5], ['Platinum', 15000, 2]]);
    expect(view.tiers[1].effective.distributor).toEqual({ min: 2500, minValue: null, multiplier: 1.25 });
    await give(dist, 6000);
    await give(d1, 6000);
    for (const who of [D, R1]) expect(await mine(who)).toMatchObject({ tier: { name: 'Gold', multiplier: 1.5 }, next: { name: 'Platinum', needed: 9000 }, unit: 'points', badge: { label: 'Gold member', multiplier: 1.5 } });
    const m = await members();
    expect(m['Acme Distributors'].tier.name).toBe('Gold');
    expect(m['Bright Dealer'].tier.name).toBe('Gold');
    // Saved again with the same old-style tiers: the same tiers come back, still without stage figures.
    const again = ok(await put({ tiers: view.tiers.map(({ key, name, min, multiplier, benefits }) => ({ key, name, min, multiplier, benefits })) }));
    expect(again.tiers.map((t) => [t.key, t.min, t.multiplier])).toEqual(view.tiers.map((t) => [t.key, t.min, t.multiplier]));
    expect(again.tiers.every((t) => t.distributor.min === null && t.dealer.min === null)).toBe(true);
    // Back to the tiers the rest of the tests start from.
    await RewardSettings.collection.deleteOne({ _id: raw.insertedId });
    await RewardAccount.updateMany({ tenantId }, { $set: { available: 0, earned: 0, qualifying: 0 } });
  });

  it('gives distributors and dealers their own thresholds and multipliers on one list of tiers', async () => {
    ok(await put({
      enabled: true, earnWhen: 'dispatched', tierBasis: 'lifetime',
      tiers: [
        { name: 'Bronze', min: 0 },
        { name: 'Silver', min: 1000, multiplier: 1.5, distributor: { min: 2000 }, dealer: { multiplier: 2 } },
        { name: 'Gold', min: 5000, multiplier: 2, benefits: ['Priority dispatch'], distributor: { min: 8000, multiplier: 3 }, dealer: { min: 3000 } },
      ],
    }));
    const s = await settings();
    const gold = s.tiers.find((t) => t.key === 'gold');
    expect(gold.distributor).toEqual({ min: 8000, minValue: null, multiplier: 3 });
    expect(gold.effective).toEqual({ distributor: { min: 8000, minValue: null, multiplier: 3 }, dealer: { min: 3000, minValue: null, multiplier: 2 } });
    expect(s.tiers.find((t) => t.key === 'silver').effective).toEqual({ distributor: { min: 2000, minValue: null, multiplier: 1.5 }, dealer: { min: 1000, minValue: null, multiplier: 2 } });

    // The same 3,500 points: the distributor is Silver (Gold needs 8,000), the dealer Gold (it needs 3,000).
    await give(dist, 3500);
    await give(d1, 3500);
    const m = await members();
    expect(m['Acme Distributors']).toMatchObject({ tier: { key: 'silver', min: 2000, multiplier: 1.5 }, next: { key: 'gold', min: 8000, needed: 4500, multiplier: 3 } });
    expect(m['Bright Dealer']).toMatchObject({ tier: { key: 'gold', min: 3000, multiplier: 2 }, next: null, progress: 100 });
    expect(m['Solo Dealer']).toMatchObject({ tier: { key: 'bronze' }, next: { key: 'silver', needed: 1000 } });

    // What each partner sees: its own stage's thresholds, its badge, its way to the next tier.
    const a = await mine(D);
    expect(a).toMatchObject({ tier: { name: 'Silver' }, badge: { key: 'silver', name: 'Silver', label: 'Silver member', multiplier: 1.5, unit: 'points', qualifying: 3500, next: { name: 'Gold', needed: 4500, min: 8000 } } });
    expect(a.tiers.map((t) => [t.name, t.min, t.multiplier])).toEqual([['Bronze', 0, 1], ['Silver', 2000, 1.5], ['Gold', 8000, 3]]);
    const b = await mine(R1);
    expect(b).toMatchObject({ tier: { name: 'Gold' }, badge: { label: 'Gold member', multiplier: 2, next: null, progress: 100 } });
    expect(b.tiers.map((t) => [t.name, t.min, t.multiplier])).toEqual([['Bronze', 0, 1], ['Silver', 1000, 2], ['Gold', 3000, 2]]);

    // Points earned at a sale use the partner's own stage multiplier (1 point a unit).
    ok(await api.post(`${V}/rewards/rules`).set(org.auth).send({ name: 'A point a unit', points: 1 }), 201);
    const before = { d: (await mine(D)).available, r: (await mine(R1)).available };
    await sell(dist, D, [{ productId: cam.id, qty: 20, rate: 2000 }]); // 20 × 1 × 1.5 (Silver for distributors)
    bought.ten = await resell(d1, R1, [{ productId: cam.id, qty: 10, rate: 2500 }]); // 10 × 1 × 2 (Gold for dealers)
    expect((await mine(D)).available - before.d).toBe(30);
    expect((await mine(R1)).available - before.r).toBe(20);

    // A gift's or a coupon's "lowest tier" is the same tier for both, held to each stage's own threshold.
    const gift = ok(await api.post(`${V}/rewards/gifts`).set(org.auth).send({ name: 'Gold gift', points: 10, stock: 5, minTier: 'gold' }), 201);
    const catalogue = async (who) => ok(await api.get(`${V}/portal/rewards/gifts`).set(who.auth)).items.find((g) => g.id === gift.id);
    expect((await catalogue(D)).lockedTo).toBe('Gold');
    expect((await catalogue(R1)).lockedTo).toBeNull();
    const address = { name: 'Bright Dealer', phone: '9840092002', address: '12 Market Road', pincode: '600001' };
    const refused = await api.post(`${V}/portal/rewards/gifts/${gift.id}/redeem`).set(D.auth).send({ qty: 1, address });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/for Gold members and above/);
    expect((await api.post(`${V}/portal/rewards/gifts/${gift.id}/redeem`).set(R1.auth).send({ qty: 1, address })).status).toBe(201);
    ok(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'GOLDONLY', name: 'Gold members', kind: 'percent', percent: 5, minTier: 'gold', from: '2026-01-01', to: '2099-12-31' }), 201);
    const coupon = async (who) => ok(await api.get(`${V}/portal/rewards/coupons`).set(who.auth)).coupons.find((c) => c.code === 'GOLDONLY');
    expect((await coupon(D)).lockedTo).toBe('Gold');
    expect((await coupon(R1)).lockedTo).toBeNull();
  });

  it('refuses tiers that do not hold together, also when only the basis changes', async () => {
    const tiers = (over) => [
      { name: 'Bronze', min: 0 },
      { name: 'Silver', min: 1000, ...over.silver },
      { name: 'Gold', min: 5000, ...over.gold },
    ];
    const refuse = async (body, words) => {
      const r = await put(body);
      expect(r.status).toBe(400);
      expect(r.body.error.message).toMatch(words);
    };
    await refuse({ tiers: tiers({ silver: { distributor: { min: 9000 } } }) }, /For distributors: each tier must need more points than the one before it/);
    await refuse({ tiers: tiers({ silver: { dealer: { min: 5000 } } }) }, /For dealers: each tier must need more points/);
    await refuse({ tiers: [{ name: 'Bronze', min: 0, dealer: { min: 10 } }, { name: 'Silver', min: 1000 }] }, /For dealers: the lowest tier must start at 0 points/);
    await refuse({ tierBasis: 'purchases12m' }, /every tier needs the purchases it is reached on/);
    await refuse({ tierBasis: 'purchases12m', tiers: tiers({ silver: { minValue: 5000 }, gold: { minValue: 5000 } }).map((t, i) => (i === 0 ? { ...t, minValue: 0 } : t)) }, /each tier must need more purchases than the one before it/);
    await refuse({ tierBasis: 'purchases12m', tiers: tiers({ silver: { minValue: 5000 }, gold: { minValue: 20000 } }) }, /every tier needs the purchases/); // Bronze has none
    // Not saved: the tiers are as they were.
    expect((await settings()).tiers.map((t) => t.name)).toEqual(['Bronze', 'Silver', 'Gold']);
    expect((await put({ tierBasis: 'lifetime', tiers: [{ name: 'Only', min: 10 }] })).status).toBe(422); // one must start at 0 (unchanged check)
    expect((await put({ tiers: tiers({ silver: { distributor: { multiplier: 11 } } }) })).status).toBe(422);
    const sales = await addMember(org, 'sales_executive');
    expect((await api.put(`${V}/rewards/settings`).set(sales.auth).send({ tierBasis: '12m' })).status).toBe(403);
  });

  it('reaches tiers on purchases of the last 12 months in rupees, kept on the account by the job', async () => {
    const purchases = async (p) => (await RewardAccount.findOne({ tenantId, partnerId: p.id }).lean())?.purchases12m;
    // ₹ thresholds: Silver ₹10,000, Gold ₹40,000; dealers need ₹5,000 and ₹35,000. Rupees in, paise kept.
    const saved = ok(await put({
      tierBasis: 'purchases12m',
      tiers: [
        { name: 'Bronze', min: 0, minValue: 0 },
        { name: 'Silver', min: 1000, minValue: 10000, multiplier: 1.5, dealer: { minValue: 5000 } },
        { name: 'Gold', min: 5000, minValue: 40000, multiplier: 2, dealer: { minValue: 35000 } },
      ],
    }));
    expect(saved).toMatchObject({ tierBasis: 'purchases12m', unit: 'rupees' });
    expect(saved.tiers.find((t) => t.key === 'gold')).toMatchObject({ minValue: 4000000, effective: { distributor: { minValue: 4000000 }, dealer: { minValue: 3500000 } } });
    // The purchases so far (the two sales of the test before: ₹40,000 to the distributor, ₹25,000 to the dealer) were written when the
    // basis was saved, before any job run.
    expect(await purchases(dist)).toBe(4000000);
    expect(await purchases(d1)).toBe(2500000);
    expect(await purchases(d2)).toBeUndefined(); // nothing bought, no account
    let m = await members();
    expect(m['Acme Distributors']).toMatchObject({ unit: 'rupees', qualifying: 4000000, tier: { key: 'gold', min: 4000000 }, next: null });
    expect(m['Bright Dealer']).toMatchObject({ qualifying: 2500000, tier: { key: 'silver', min: 500000 }, next: { key: 'gold', min: 3500000, needed: 1000000 }, progress: 66 });
    expect(m['Solo Dealer']).toMatchObject({ qualifying: 0, tier: { key: 'bronze' }, next: { key: 'silver', needed: 500000 } });
    expect(await mine(D)).toMatchObject({ unit: 'rupees', tierBasis: 'purchases12m', badge: { label: 'Gold member', unit: 'rupees', qualifying: 4000000, next: null } });
    expect(await mine(R1)).toMatchObject({ badge: { label: 'Silver member', next: { name: 'Gold', needed: 1000000, min: 3500000 } }, tiers: [{ name: 'Bronze', min: 0 }, { name: 'Silver', min: 500000 }, { name: 'Gold', min: 3500000 }] });

    // A dealer's purchases: another sale (₹10,000) takes it to ₹35,000 = Gold for dealers once the job has run; a read does not sum a year of sales.
    await resell(d1, R1, [{ productId: cam.id, qty: 4, rate: 2500 }]);
    expect(await purchases(d1)).toBe(2500000); // not until the job runs
    await refreshPurchases(ctx);
    expect(await purchases(d1)).toBe(3500000);
    expect((await members())['Bright Dealer']).toMatchObject({ qualifying: 3500000, tier: { key: 'gold' }, next: null });
    // Only what was bought in the last 12 months counts: a sale older than that is left out (job run a year and a week on).
    await refreshPurchases(ctx, { now: new Date(Date.now() + 372 * 86400_000) });
    expect(await purchases(d1)).toBe(0);
    expect(await purchases(dist)).toBe(0);
    await refreshPurchases(ctx);
    expect(await purchases(d1)).toBe(3500000);

    // What came back comes off: 6 of the 14 units returned (₹2,500 each).
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: bought.ten.id, lines: [{ productId: cam.id, qty: 6 }], reason: 'Wrong model' }), 201);
    ok(await api.post(`${V}/portal/trade/returns/${ret.id}/decide`).set(D.auth).send({ accept: true }));
    await refreshPurchases(ctx);
    expect(await purchases(d1)).toBe(3500000 - 6 * 250000);
    m = await members();
    expect(m['Bright Dealer']).toMatchObject({ qualifying: 2000000, tier: { key: 'silver' }, next: { needed: 1500000 } });

    // The basis read by the helper the rest of the module uses.
    const s = await settingsOf(tenantId);
    expect((await qualifyingOf(tenantId, s, [d1.id, d2.id])).get(String(d1.id))).toBe(2000000);
  });

  it('tells a partner once when its tier changes, and audits it; the first sight of a partner is only noted', async () => {
    // Accounts seen for the first time are noted at the tier they are in, with no notice.
    const first = await syncTiers(ctx);
    expect(first).toMatchObject({ told: 0, changed: 0 });
    expect(first.noted).toBeGreaterThanOrEqual(2);
    expect(await told('You are now a Gold member')).toBe(0);
    expect(await RewardAccount.countDocuments({ tenantId, tierKey: { $exists: true } })).toBeGreaterThanOrEqual(2);
    expect(await syncTiers(ctx)).toMatchObject({ told: 0, changed: 0, noted: 0 });
    expect((await RewardAccount.findOne({ tenantId, partnerId: d1.id }).lean()).tierKey).toBe('silver');

    // Up: the dealer buys ₹10,000 more (₹30,000 in all): Gold for dealers needs ₹35,000, so buy ₹17,500 → ₹37,500.
    bought.seven = await resell(d1, R1, [{ productId: cam.id, qty: 7, rate: 2500 }]);
    const [a, b] = await Promise.all([syncTiers(ctx), syncTiers(ctx)]); // two runs at once: told once
    expect(a.changed + b.changed).toBe(1);
    expect(a.told + b.told).toBe(1);
    expect(await told('You are now a Gold member')).toBe(1);
    const up = await Notification.findOne({ tenantId, title: 'You are now a Gold member' }).setOptions({ crossTenant: true }).lean();
    expect(up.body).toMatch(/from Silver to Gold/);
    expect(up.body).toMatch(/×2 points/);
    expect(up.link).toBe('/portal/rewards');
    expect(await syncTiers(ctx)).toMatchObject({ told: 0, changed: 0 });
    expect(await told('You are now a Gold member')).toBe(1);
    let log = await AuditLog.find({ tenantId, action: 'rewards.tier' }).lean();
    expect(log).toHaveLength(1);
    expect(log[0].summary).toBe('Bright Dealer (dealer) moved up from Silver to Gold');
    expect(String(log[0].entityId)).toBe(String(d1.id));

    // Down: a return takes its purchases below ₹35,000 again.
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: bought.seven.id, lines: [{ productId: cam.id, qty: 5 }], reason: 'Not needed' }), 201);
    ok(await api.post(`${V}/portal/trade/returns/${ret.id}/decide`).set(D.auth).send({ accept: true }));
    expect(await syncTiers(ctx)).toMatchObject({ changed: 1, told: 1 });
    expect(await told('Your tier is now Silver')).toBe(1);
    const down = await Notification.findOne({ tenantId, title: 'Your tier is now Silver' }).setOptions({ crossTenant: true }).lean();
    expect(down.body).toMatch(/purchases of the last 12 months are below what it needs \(Gold needs ₹35,000\)/);
    expect(await syncTiers(ctx)).toMatchObject({ changed: 0 });
    log = await AuditLog.find({ tenantId, action: 'rewards.tier' }).sort({ createdAt: 1 }).lean();
    expect(log.map((l) => l.summary)).toEqual(['Bright Dealer (dealer) moved up from Silver to Gold', 'Bright Dealer (dealer) moved down from Gold to Silver']);

    // A tier that is no longer in the list (renamed or removed) is noted, not told.
    await RewardAccount.updateOne({ tenantId, partnerId: d1.id }, { $set: { tierKey: 'removed_tier' } });
    expect(await syncTiers(ctx)).toMatchObject({ changed: 0, told: 0, noted: 1 });
    expect(await told('Your tier is now Silver')).toBe(1);
  });

  it('shows the Membership tiers tab: each tier for distributors and dealers, its members, and who is close to the next', async () => {
    // Solo Dealer buys ₹4,000 from the company (Silver for dealers is ₹5,000): four fifths of the way.
    await sell(d2, R2, [{ productId: cam.id, qty: 2, rate: 2000 }]);
    await refreshPurchases(ctx);
    const v = ok(await api.get(`${V}/rewards/tiers`).set(org.auth));
    expect(v).toMatchObject({ basis: 'purchases12m', unit: 'rupees', total: { distributor: 1, dealer: 2 }, canGoDown: true });
    expect(v.asOf).toBeTruthy();
    expect(v.tiers.map((t) => t.name)).toEqual(['Bronze', 'Silver', 'Gold']);
    const silver = v.tiers.find((t) => t.key === 'silver');
    expect(silver).toMatchObject({ distributor: { min: 1000000, multiplier: 1.5, members: 0 }, dealer: { min: 500000, multiplier: 1.5, members: 1 } });
    const gold = v.tiers.find((t) => t.key === 'gold');
    expect(gold).toMatchObject({ distributor: { min: 4000000, multiplier: 2, members: 1 }, dealer: { min: 3500000, members: 0 } });
    expect(v.tiers.find((t) => t.key === 'bronze')).toMatchObject({ dealer: { members: 1 } }); // the dealer with no purchases
    // Solo Dealer has ₹4,000 of the ₹5,000 Silver needs (80%): close. Bright Dealer has ₹25,000 of ₹35,000 for Gold (two thirds of the way from Silver): not yet.
    expect(v.close.dealer).toEqual([{ id: String(d2.id), name: 'Solo Dealer', tier: 'Bronze', next: 'Silver', needed: 100000, progress: 80 }]);
    expect(v.close.distributor).toEqual([]);
    // Needs the right to see rewards.
    const sales = await addMember(org, 'sales_executive');
    expect((await api.get(`${V}/rewards/tiers`).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/rewards/tiers`).set(D.auth)).status).toBe(403);

    // With points as the basis a partner goes down only when points are taken back ("All time"), or as the months pass ("Last 12 months").
    const back = ok(await put({ tierBasis: 'lifetime' }));
    expect(back).toMatchObject({ tierBasis: 'lifetime', unit: 'points' });
    expect(ok(await api.get(`${V}/rewards/tiers`).set(org.auth))).toMatchObject({ unit: 'points', canGoDown: false, asOf: null });
    expect(ok(await put({ tierBasis: '12m' }))).toMatchObject({ tierBasis: '12m' });
    expect(ok(await api.get(`${V}/rewards/tiers`).set(org.auth)).canGoDown).toBe(true);
  });
});
