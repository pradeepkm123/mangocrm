import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification } from '../src/models/index.js';
import { RewardAccount, RewardAdjustment, RewardEntry, RewardGift, RewardOrder } from '../src/modules/rewards/model.js';

/**
 * The company's hand on a partner's rewards (modules/rewards/accounts.js): freeze and unfreeze, points for many partners at once,
 * reversing a hand line, and the second person that points above the company's limit need. All names are made up.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const message = (r) => r.body.error?.message || r.body.message || '';
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
let n = 0;
async function staffWith(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name, scope: 'all', permissions }), 201);
  const email = `points${++n}-${Date.now()}@example.com`;
  ok(await api.post(`${V}/users`).set(org.auth).send({ name: `${name} person`, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { auth: bearer(login.accessToken), id: login.user.id };
}

describe('Partner Rewards: freeze, points for many, reversal and the second person', () => {
  let org, tenantId, cam, dist, d1, d2, D, R1, R2, approver, approver2, manager, sales;
  const HOME = { name: 'Cedar Receiver', phone: '9840092000', address: '4 Lake Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002' };
  const account = async (p) => (await RewardAccount.findOne({ tenantId, partnerId: p.id }).lean()) || {};
  const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body);
  const adjust = (p, points, reason = 'Test points', who = org) => post(who, `/rewards/members/${p.id}/adjust`, { points, reason });
  const freeze = (p, reason = 'Checking a gift request', who = org) => post(who, `/rewards/members/${p.id}/freeze`, { reason });
  const unfreeze = (p, reason = 'Checked and fine', who = org) => post(who, `/rewards/members/${p.id}/unfreeze`, { reason });
  const limit = async (approvalLimit) => ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ approvalLimit }));
  const gift = async (points = 100, stock = 20) => ok(await post(org, '/rewards/gifts', { name: `Flask ${++n}`, points, stock }), 201);
  const redeem = (who, g) => api.post(`${V}/portal/rewards/gifts/${g.id}/redeem`).set(who.auth).send({ qty: 1, address: HOME });
  const mine = async (who) => ok(await api.get(`${V}/portal/rewards`).set(who.auth));
  const lines = async (p) => ok(await api.get(`${V}/rewards/ledger?partnerId=${p.id}&limit=100`).set(org.auth)).items;
  const sell = async (buyer, login, body = {}) => {
    const s = ok(await post(org, '/partners/transfers', { buyerId: buyer.id, lines: [{ productId: cam.id, qty: 1, rate: 3000 }], ...body }), 201);
    ok(await post(org, `/partners/transfers/${s.id}/dispatch`, {}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
    return s;
  };

  beforeAll(async () => {
    org = await newOrg('Points hand org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    cam = ok(await post(org, '/products', { name: '2MP Bullet Camera', sku: 'RA-CAM', price: 3000, gstRate: 18, trackStock: true, openingStock: 200 }), 201);
    const customer = async (name, phone) => ok(await post(org, '/customers', { name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Lakeside Distributors', '9840092001'), await customer('Cedar Electronics', '9840092002'), await customer('Maple Systems', '9840092003')];
    dist = ok(await post(org, '/partners/network', { customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await post(org, '/partners/network', { customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await post(org, '/partners/network', { customerId: c2.id, kind: 'dealer' }), 201);
    D = await tradeLogin(org, dist.id, 'Lakeside person');
    R1 = await tradeLogin(org, d1.id, 'Cedar person');
    R2 = await tradeLogin(org, d2.id, 'Maple person');
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true, earnWhen: 'dispatched' }));
    ok(await post(org, '/rewards/rules', { name: 'Any product', points: 25 }), 201);
    approver = await staffWith(org, 'Points approver', ['rewards.view', 'rewards.approve']);
    approver2 = await staffWith(org, 'Second approver', ['rewards.view', 'rewards.approve']);
    manager = await staffWith(org, 'Programme manager', ['rewards.view', 'rewards.manage']);
    sales = await addMember(org, 'sales_executive');
  });

  it('freezes with a reason: no gifts and no points by hand, earning goes on, the partner is told; unfreezing gives it all back', async () => {
    ok(await adjust(d1, 1000, 'Opening points'), 201);
    const g = await gift(100);
    const early = ok(await redeem(R1, g), 201); // asked for before the freeze

    // Only the approve right, and a reason.
    expect((await freeze(d1, 'Checking a gift request', manager)).status).toBe(403);
    expect((await freeze(d1, 'Checking a gift request', sales)).status).toBe(403);
    expect((await freeze(d1, ' ')).status).toBe(422);
    expect(ok(await freeze(d1))).toMatchObject({ partnerId: d1.id, frozen: { reason: 'Checking a gift request', byName: expect.any(String) } });
    expect((await freeze(d1)).status).toBe(409);

    // The partner sees it, with the reason but not the person; its points history stays.
    const me = await mine(R1);
    expect(me.frozen).toEqual({ reason: 'Checking a gift request', since: expect.any(String) });
    expect(ok(await api.get(`${V}/portal/rewards/ledger`).set(R1.auth)).items.length).toBeGreaterThan(0);
    expect(ok(await api.get(`${V}/rewards/members/${d1.id}`).set(approver.auth)).frozen.reason).toBe('Checking a gift request');
    expect(ok(await api.get(`${V}/rewards/members`).set(org.auth)).items.find((m) => m.id === d1.id).frozen).toBe(true);
    expect((await mine(R2)).frozen).toBeNull();
    expect(await Notification.countDocuments({ tenantId, type: 'portal.rewards', title: 'Your rewards are frozen' })).toBe(1);

    // No new gift request: nothing is held, neither points nor stock.
    const before = await account(d1);
    const stock = (await RewardGift.findOne({ _id: g.id }).setOptions({ crossTenant: true }).lean()).stock;
    const refused = await redeem(R1, g);
    expect(refused.status).toBe(409);
    expect(message(refused)).toContain('frozen');
    expect(await account(d1)).toMatchObject({ available: before.available, reserved: before.reserved });
    expect((await RewardGift.findOne({ _id: g.id }).setOptions({ crossTenant: true }).lean()).stock).toBe(stock);
    // The request made before waits: it is not approved while frozen, but it can be rejected.
    const approve = await post(org, `/rewards/orders/${early.id}/approve`, {});
    expect(approve.status).toBe(409);
    expect(message(approve)).toContain('frozen');

    // No points by hand (and no bonus with a sale); taking points still works.
    const add = await adjust(d1, 50);
    expect(add.status).toBe(409);
    expect(message(add)).toContain('frozen');
    const bonus = await post(org, '/partners/transfers', { buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 3000 }], rewards: { bonusPoints: 10 } });
    expect(bonus.status).toBe(409);
    ok(await adjust(d1, -10, 'A correction'), 201);

    // Earning is still recorded.
    const earned = (await account(d1)).earned;
    await sell(d1, R1);
    expect((await account(d1)).earned).toBe(earned + 25);

    // Unfreeze, with a reason: once.
    expect((await unfreeze(d1, '')).status).toBe(422);
    expect(ok(await unfreeze(d1))).toMatchObject({ frozen: null });
    expect((await unfreeze(d1)).status).toBe(409);
    expect((await mine(R1)).frozen).toBeNull();
    ok(await redeem(R1, g), 201);
    ok(await post(org, `/rewards/orders/${early.id}/approve`, {}));
    ok(await adjust(d1, 50), 201);
    const actions = (await AuditLog.find({ tenantId, entityId: d1.id, action: /rewards\.(un)?freeze/ }).lean()).map((a) => a.action).sort();
    expect(actions).toEqual(['rewards.freeze', 'rewards.unfreeze']);
  });

  it('a freeze made while a gift request is being written wins: nothing is reserved', async () => {
    const g = await gift(100, 5);
    const before = await account(d1);
    const real = RewardGift.findOneAndUpdate.bind(RewardGift);
    let frozen = false;
    // The request's transaction has started and reserved the stock; the freeze is written before it reaches the points.
    const spy = vi.spyOn(RewardGift, 'findOneAndUpdate').mockImplementation((...args) => (async () => {
      const out = await real(...args);
      if (!frozen) {
        frozen = true;
        await RewardAccount.collection.updateOne({ partnerId: (await RewardAccount.findOne({ tenantId, partnerId: d1.id }).lean()).partnerId }, { $set: { frozen: true } });
      }
      return out;
    })());
    try {
      const res = await redeem(R1, g);
      expect(res.status).toBe(409);
      expect(message(res)).toContain('frozen');
    } finally {
      spy.mockRestore();
    }
    expect(frozen).toBe(true);
    expect(await account(d1)).toMatchObject({ available: before.available, reserved: before.reserved });
    const after = await RewardGift.findOne({ tenantId, _id: g.id }).lean();
    expect(after).toMatchObject({ stock: 5, reserved: 0 });
    expect(await RewardOrder.countDocuments({ tenantId, giftId: g.id })).toBe(0);
    ok(await unfreeze(d1));
  });

  it('adds or takes points for many partners at once, with a result for each and one batch number', async () => {
    ok(await freeze(d2, 'Address to be checked'));
    const res = ok(await post(approver, '/rewards/points/bulk', { audience: 'dealers', points: 200, reason: 'Festival thank you' }), 201);
    expect(res).toMatchObject({ batchId: expect.stringMatching(/^BP-\d{5}$/), done: 1, waiting: 0, failed: 1 });
    expect(res.results.find((r) => r.partnerId === d1.id)).toMatchObject({ status: 'done', message: 'Added 200' });
    expect(res.results.find((r) => r.partnerId === d2.id)).toMatchObject({ status: 'failed', message: expect.stringContaining('frozen') });
    const line = (await lines(d1)).find((e) => e.batchId === res.batchId);
    expect(line).toMatchObject({ points: 200, kind: 'adjusted', note: 'Festival thank you', reversible: true });
    expect((await lines(d2)).some((e) => e.batchId === res.batchId)).toBe(false);
    ok(await unfreeze(d2));

    // Chosen partners; a take that some cannot give, and an id that is not a partner of this company.
    const unknown = '0123456789abcdef01234567';
    const have = (await account(d2)).available || 0;
    const take = ok(await post(org, '/rewards/points/bulk', { audience: 'chosen', partnerIds: [d1.id, d2.id, unknown], points: -(have + 1), reason: 'Correction' }), 201);
    expect(take.done).toBe(1);
    expect(take.results.find((r) => r.partnerId === d2.id)).toMatchObject({ status: 'failed', message: `Only ${have.toLocaleString('en-IN')} points are available to take` });
    expect(take.results.find((r) => r.partnerId === unknown)).toMatchObject({ status: 'failed', message: 'Not a distributor or dealer of your network' });
    expect(take.batchId).not.toBe(res.batchId);
    expect(await AuditLog.countDocuments({ tenantId, action: 'rewards.bulk_points' })).toBe(2);

    // The checks.
    expect((await post(org, '/rewards/points/bulk', { audience: 'chosen', partnerIds: [], points: 5, reason: 'Nobody' })).status).toBe(422);
    expect((await post(org, '/rewards/points/bulk', { audience: 'dealers', points: 5 })).status).toBe(422);
    expect((await post(org, '/rewards/points/bulk', { audience: 'chosen', partnerIds: Array.from({ length: 501 }, (_, i) => i.toString(16).padStart(24, '0')), points: 5, reason: 'Too many' })).status).toBe(422);
    expect((await post(manager, '/rewards/points/bulk', { audience: 'dealers', points: 5, reason: 'Not mine' })).status).toBe(403);
    expect((await post(D, '/rewards/points/bulk', { audience: 'dealers', points: 5, reason: 'A partner' })).status).toBe(403);
  });

  it('reverses a hand line once, by a linked opposite line, and never below zero', async () => {
    const added = ok(await adjust(dist, 300, 'Wrong partner'), 201);
    const start = await account(dist);
    expect((await post(manager, `/rewards/entries/${added.id}/reverse`, { reason: 'Not mine' })).status).toBe(403);
    expect((await post(approver, `/rewards/entries/${added.id}/reverse`, {})).status).toBe(422);
    const done = ok(await post(approver, `/rewards/entries/${added.id}/reverse`, { reason: 'Meant for another partner' }), 201);
    expect(done).toMatchObject({ pending: false });
    const all = await lines(dist);
    expect(all.find((e) => e.id === done.entryId)).toMatchObject({ points: -300, reversal: true, reversible: false, note: 'Meant for another partner', approval: { how: 'Reversed by hand' } });
    expect(all.find((e) => e.id === added.id)).toMatchObject({ reversed: true, reversible: false });
    expect(await account(dist)).toMatchObject({ available: start.available - 300, earned: start.earned - 300 });
    // Once only, and a reversal is not reversed.
    expect((await post(org, `/rewards/entries/${added.id}/reverse`, { reason: 'Again' })).status).toBe(409);
    expect((await post(org, `/rewards/entries/${done.entryId}/reverse`, { reason: 'Undo the undo' })).status).toBe(409);

    // Points already used cannot be taken back below zero: nothing changes.
    const more = ok(await adjust(dist, 500, 'Bonus'), 201);
    const g = await gift(400, 3);
    ok(await redeem(D, g), 201);
    const now = await account(dist);
    const below = await post(org, `/rewards/entries/${more.id}/reverse`, { reason: 'Too late' });
    expect(below.status).toBe(409);
    expect(message(below)).toContain('below zero');
    expect(await account(dist)).toMatchObject({ available: now.available, earned: now.earned });
    expect((await RewardEntry.findOne({ tenantId, _id: more.id }).lean()).reversedBy).toBeUndefined();

    // Lines from sales and gifts are not reversed here.
    await sell(dist, D);
    const sale = (await lines(dist)).find((e) => e.kind === 'earned');
    expect(sale.reversible).toBe(false);
    expect(message(await post(org, `/rewards/entries/${sale.id}/reverse`, { reason: 'Not here' }))).toContain('returns');
    const redeemed = (await lines(dist)).find((e) => e.kind === 'redeemed');
    expect((await post(org, `/rewards/entries/${redeemed.id}/reverse`, { reason: 'Not here' })).status).toBe(409);
    // A portal sees the reversal but never the button's flag or who did it.
    const portal = ok(await api.get(`${V}/portal/rewards/ledger?limit=100`).set(D.auth)).items;
    expect(portal.find((e) => e.reversal)).not.toHaveProperty('reversible');
    expect(portal.find((e) => e.reversal).approval.byName).toBe('');

    // Giving points back to a frozen account is a credit by hand: refused.
    const took = ok(await adjust(dist, -5, 'A take'), 201);
    ok(await freeze(dist, 'Under review'));
    expect((await post(org, `/rewards/entries/${took.id}/reverse`, { reason: 'Give back' })).status).toBe(409);
    ok(await unfreeze(dist));
    ok(await post(org, `/rewards/entries/${took.id}/reverse`, { reason: 'Give back' }), 201);

    // A bonus given with a sale is reversed the same way.
    await sell(d2, R2, { rewards: { bonusPoints: 40, bonusNote: 'Welcome' } });
    const bonusLine = (await lines(d2)).find((e) => e.text.startsWith('Bonus points with'));
    expect(bonusLine.reversible).toBe(true);
    ok(await post(org, `/rewards/entries/${bonusLine.id}/reverse`, { reason: 'Given by mistake' }), 201);
    expect((await lines(d2)).find((e) => e.reversal && e.points === -40)).toMatchObject({ ref: { number: bonusLine.ref.number } });
  });

  it('two reversals of one line at the same moment take the points once', async () => {
    const added = ok(await adjust(d1, 120, 'Twice reversed'), 201);
    const start = (await account(d1)).available;
    const both = await Promise.all([
      post(approver, `/rewards/entries/${added.id}/reverse`, { reason: 'First' }),
      post(approver2, `/rewards/entries/${added.id}/reverse`, { reason: 'Second' }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await account(d1)).available).toBe(start - 120);
    expect(await RewardEntry.countDocuments({ tenantId, reversalOf: added.id })).toBe(1);
  });

  it('above the limit a second person approves or rejects; nothing moves before', async () => {
    expect((await api.put(`${V}/rewards/settings`).set(approver.auth).send({ approvalLimit: 100 })).status).toBe(403);
    expect((await api.put(`${V}/rewards/settings`).set(org.auth).send({ approvalLimit: 0 })).status).toBe(422);
    expect((await limit(100)).approvalLimit).toBe(100);
    const start = (await account(d1)).available;

    const asked = ok(await adjust(d1, 500, 'A large bonus', approver), 201);
    expect(asked).toMatchObject({ pending: true, adjustment: { state: 'pending', points: 500, mine: true, requestedByName: 'Points approver person' } });
    expect((await account(d1)).available).toBe(start);
    const id = asked.adjustment.id;
    // The one who asked cannot decide it; a manager without the approve right neither.
    const own = await post(approver, `/rewards/adjustments/${id}/approve`, {});
    expect(own.status).toBe(403);
    expect(message(own)).toContain('another person');
    expect((await post(approver, `/rewards/adjustments/${id}/reject`, { reason: 'Changed my mind' })).status).toBe(403);
    expect((await post(manager, `/rewards/adjustments/${id}/approve`, {})).status).toBe(403);
    const list = ok(await api.get(`${V}/rewards/adjustments`).set(approver2.auth));
    expect(list).toMatchObject({ total: 1, items: [{ id, mine: false, partner: { id: d1.id } }] });

    expect(ok(await post(approver2, `/rewards/adjustments/${id}/approve`, {}))).toMatchObject({ state: 'approved', decidedByName: 'Second approver person' });
    expect((await account(d1)).available).toBe(start + 500);
    const line = (await lines(d1))[0];
    expect(line).toMatchObject({ points: 500, note: 'A large bonus', byName: 'Second approver person', approval: { how: 'Added by hand, approved by a second person' } });
    expect((await post(approver2, `/rewards/adjustments/${id}/approve`, {})).status).toBe(409);
    expect((await post(approver2, `/rewards/adjustments/${id}/reject`, { reason: 'Too late' })).status).toBe(409);
    // The partner's history says how it was decided, never who.
    const portal = ok(await api.get(`${V}/portal/rewards/ledger`).set(R1.auth)).items[0];
    expect(JSON.stringify(portal)).not.toContain('approver');

    // At or below the limit it applies at once.
    ok(await adjust(d1, 100, 'Small', approver), 201);
    expect((await account(d1)).available).toBe(start + 600);

    // Rejected, with the reason: nothing moves.
    const no = ok(await adjust(d1, -300, 'Take a lot', approver), 201);
    expect((await post(approver2, `/rewards/adjustments/${no.adjustment.id}/reject`, {})).status).toBe(422);
    expect(ok(await post(approver2, `/rewards/adjustments/${no.adjustment.id}/reject`, { reason: 'Not agreed' }))).toMatchObject({ state: 'rejected', decisionReason: 'Not agreed' });
    expect((await account(d1)).available).toBe(start + 600);
    expect(await Notification.countDocuments({ tenantId, type: 'rewards.points', title: 'Point adjustment rejected', userId: approver.id })).toBe(1);

    // A frozen account: asking for a credit is refused; one asked before stays pending until unfrozen.
    const waits = ok(await adjust(d2, 900, 'Before the freeze', approver), 201);
    ok(await freeze(d2, 'Being checked'));
    expect((await adjust(d2, 900, 'After the freeze', approver)).status).toBe(409);
    expect((await post(approver2, `/rewards/adjustments/${waits.adjustment.id}/approve`, {})).status).toBe(409);
    expect((await RewardAdjustment.findOne({ tenantId, _id: waits.adjustment.id }).lean()).state).toBe('pending');
    ok(await unfreeze(d2));
    ok(await post(approver2, `/rewards/adjustments/${waits.adjustment.id}/approve`, {}));

    // Bulk above the limit waits too; a bonus with a sale above it is refused.
    const bulk = ok(await post(approver, '/rewards/points/bulk', { audience: 'dealers', points: 150, reason: 'Big for all' }), 201);
    expect(bulk).toMatchObject({ done: 0, waiting: 2, failed: 0 });
    expect(await RewardAdjustment.countDocuments({ tenantId, batchId: bulk.batchId, state: 'pending' })).toBe(2);
    expect((await post(org, '/partners/transfers', { buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 3000 }], rewards: { bonusPoints: 101 } })).status).toBe(400);
    const pendingBulk = ok(await api.get(`${V}/rewards/adjustments`).set(org.auth)).items.filter((a) => a.batchId === bulk.batchId);
    for (const a of pendingBulk) ok(await post(approver2, `/rewards/adjustments/${a.id}/approve`, {}));
    expect((await lines(d1))[0]).toMatchObject({ batchId: bulk.batchId, points: 150 });

    // A reversal above the limit waits as well; one pending reversal a line.
    const big = (await lines(d1)).find((e) => e.points === 500 && e.reversible);
    const rev = ok(await post(approver, `/rewards/entries/${big.id}/reverse`, { reason: 'It was wrong' }), 201);
    expect(rev).toMatchObject({ pending: true, adjustment: { reversalOf: big.id, points: -500 } });
    expect((await post(approver2, `/rewards/entries/${big.id}/reverse`, { reason: 'Me too' })).status).toBe(409);
    const held = (await account(d1)).available;
    ok(await post(approver2, `/rewards/adjustments/${rev.adjustment.id}/approve`, {}));
    expect((await account(d1)).available).toBe(held - 500);
    expect((await lines(d1))[0]).toMatchObject({ points: -500, reversal: true, approval: { how: 'Reversed, approved by a second person' } });

    // Empty switches it off again.
    expect((await limit(null)).approvalLimit).toBeNull();
    ok(await adjust(d1, 5000, 'No limit now', approver), 201);
  });

  it('two approvals at the same moment add the points once', async () => {
    await limit(10);
    const start = (await account(d1)).available;
    const asked = ok(await adjust(d1, 70, 'Raced', org), 201);
    const both = await Promise.all([
      post(approver, `/rewards/adjustments/${asked.adjustment.id}/approve`, {}),
      post(approver2, `/rewards/adjustments/${asked.adjustment.id}/approve`, {}),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await account(d1)).available).toBe(start + 70);
    expect(await RewardEntry.countDocuments({ tenantId, partnerId: d1.id, note: 'Raced' })).toBe(1);
    await limit(null);
  });

  it('the one who asked can withdraw a waiting request (and nobody else can); nothing moves', async () => {
    const line = ok(await adjust(d1, 90, 'To be reversed later'), 201);
    await limit(10);
    const start = (await account(d1)).available;
    // The only person with the approve right would otherwise be left with a request nobody can close.
    const asked = ok(await adjust(d1, 400, 'Typed by mistake'), 201);
    const id = asked.adjustment.id;
    expect((await post(approver, `/rewards/adjustments/${id}/withdraw`, {})).status).toBe(403);
    expect((await post(manager, `/rewards/adjustments/${id}/withdraw`, {})).status).toBe(403);
    expect(ok(await post(org, `/rewards/adjustments/${id}/withdraw`, {}))).toMatchObject({ state: 'withdrawn', mine: true });
    expect((await post(org, `/rewards/adjustments/${id}/withdraw`, {})).status).toBe(409);
    expect((await post(approver2, `/rewards/adjustments/${id}/approve`, {})).status).toBe(409);
    expect((await account(d1)).available).toBe(start);
    expect(ok(await api.get(`${V}/rewards/adjustments`).set(org.auth)).items.some((a) => a.id === id)).toBe(false);
    expect(ok(await api.get(`${V}/rewards/adjustments?state=withdrawn`).set(org.auth)).items.map((a) => a.id)).toEqual([id]);
    expect(await AuditLog.countDocuments({ tenantId, action: 'rewards.adjust_withdraw' })).toBe(1);

    // A withdrawn reversal frees the line: it can be asked for again.
    const first = ok(await post(org, `/rewards/entries/${line.id}/reverse`, { reason: 'Wrong line' }), 201);
    ok(await post(org, `/rewards/adjustments/${first.adjustment.id}/withdraw`, {}));
    const again = ok(await post(org, `/rewards/entries/${line.id}/reverse`, { reason: 'Right line after all' }), 201);
    expect(again).toMatchObject({ pending: true, adjustment: { points: -90 } });
    ok(await post(approver2, `/rewards/adjustments/${again.adjustment.id}/approve`, {}));
    expect((await account(d1)).available).toBe(start - 90);
    await limit(null);
  });
});
