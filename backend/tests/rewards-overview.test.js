import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg } from './helpers.js';
import { RewardAccount, RewardEntry } from '../src/modules/rewards/model.js';
import { dayOf } from '../src/modules/rewards/engine.js';
import { V, ok, rewardsWorld } from './rewards-fixture.js';

/**
 * Partner Rewards, package A (docs/CHANNEL_NETWORK_PLAN.md phase F): what the Overview adds (partners,
 * outstanding points, redeemed over all time, coupons running, pending gift requests), the monthly
 * series of points issued against points redeemed (India's calendar), the transaction history of every
 * partner's points with its filters and its file, the value of a point, and the dashboard's two figures.
 * The world is built in rewards-fixture.js (issued 750, redeemed 200, outstanding 745, one coupon running).
 */
useTestApp();

describe('Partner Rewards: overview, monthly series and transaction history', () => {
  let w, other;
  const get = async (path, auth = w.org.auth) => ok(await api.get(`${V}${path}`).set(auth));
  const entries = () => RewardEntry.find({ tenantId: w.tenantId }).sort({ at: 1, _id: 1 }).lean();

  beforeAll(async () => {
    w = await rewardsWorld();
    other = await newOrg('Second rewards org');
  });

  it('counts the partners, the points outstanding, the points redeemed and the coupons running, beside the old figures', async () => {
    const o = await get('/rewards/overview');
    expect(o.partners).toEqual({ distributors: { total: 1, active: 1, withPoints: 1 }, dealers: { total: 2, active: 2, withPoints: 2 } });
    expect(o.now).toMatchObject({ available: 530, waiting: 115, reserved: 100, outstanding: 745, members: 3 });
    expect(o.allTime).toEqual({ issued: 750, redeemed: 200 });
    expect(o.coupons).toEqual({ active: 1 });
    expect(o.gifts).toMatchObject({ requests: 1 }); // the third gift request waits on the company
    // The figures other screens read are all still there.
    expect(o.period).toMatchObject({ issued: 750, earned: 50, targets: 200, added: 500, taken: 20, redeemed: 200 });
    expect(o.tiers.length).toBeGreaterThan(0);
    expect(o).toMatchObject({ enabled: true, earnWhen: 'paid', targets: { open: 0, reached: 1, missed: 0 } });
    // The same total three ways: what partners hold, what the ledger says, and what the accounts say.
    const accounts = await RewardAccount.find({ tenantId: w.tenantId }).lean();
    expect(accounts.reduce((a, x) => a + x.available + x.waiting + x.reserved, 0)).toBe(o.now.outstanding);
    expect(accounts.reduce((a, x) => a + x.redeemed + x.reserved, 0)).toBe(o.allTime.redeemed); // spent on gifts, asked for or approved
    const rows = await entries();
    expect(rows.filter((e) => ['earned', 'target'].includes(e.kind) || (e.kind === 'adjusted' && e.points > 0)).reduce((a, e) => a + e.points, 0)).toBe(o.allTime.issued);
  });

  it('counts a period that holds nothing as zero and leaves the partners and the coupons as they are', async () => {
    const o = await get('/rewards/overview?from=2020-01-01&to=2020-01-31');
    expect(o.period).toMatchObject({ issued: 0, redeemed: 0 });
    expect(o.allTime).toEqual({ issued: 750, redeemed: 200 });
    expect(o.partners.dealers.total).toBe(2);
    expect(o.coupons.active).toBe(1);
  });

  it('draws the last 6 or 12 months of points issued and redeemed, this month last, from the same ledger', async () => {
    const six = await get('/rewards/overview/series');
    expect(six.months).toBe(6);
    expect(six.items).toHaveLength(6);
    const thisMonth = dayOf().slice(0, 7);
    expect(six.items.at(-1)).toMatchObject({ month: thisMonth, issued: 750, redeemed: 200 });
    expect(six.items.slice(0, 5).every((m) => m.issued === 0 && m.redeemed === 0)).toBe(true);
    expect(six.totals).toMatchObject({ issued: 750, redeemed: 200 });
    // The months run on, oldest first, one after another.
    const keys = six.items.map((m) => m.month);
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(6);
    const twelve = await get('/rewards/overview/series?months=12');
    expect(twelve.items).toHaveLength(12);
    expect(twelve.items.at(-1).month).toBe(thisMonth);
    expect(twelve.totals).toMatchObject({ issued: 750, redeemed: 200 });
    // The month's figures are the Overview's figures for the month.
    const o = await get(`/rewards/overview?from=${thisMonth}-01&to=${dayOf()}`);
    expect(six.items.at(-1)).toMatchObject({ issued: o.period.issued, redeemed: o.period.redeemed, takenBack: o.period.takenBack + o.period.taken });
    const bad = await api.get(`${V}/rewards/overview/series?months=7`).set(w.org.auth);
    expect(bad.status).toBe(422);
  });

  it('puts an entry made just after midnight in India into the new month, though it is still the old month in UTC', async () => {
    // An empty company: entries written straight into its ledger, ten minutes into this month by India's clock.
    const month = dayOf().slice(0, 7);
    const at = new Date(new Date(`${month}-01T00:10:00+05:30`));
    const before = new Date(at.getTime() - 20 * 60_000); // ten minutes before midnight: last month
    const tenantId = String(other.user.tenantId);
    const partnerId = '64b000000000000000000001';
    const mk = (when, kind, points) => ({ tenantId, partnerId, at: when, kind, points, balance: 0 });
    await RewardEntry.insertMany([mk(at, 'earned', 40), mk(at, 'redeemed', -15), mk(before, 'earned', 7), mk(before, 'released', 3)]);
    const s = ok(await api.get(`${V}/rewards/overview/series?months=6`).set(other.auth));
    const [prev, now] = s.items.slice(-2);
    expect(now).toMatchObject({ month, issued: 40, redeemed: 15 });
    expect(prev).toMatchObject({ issued: 7, redeemed: -3 }); // points given back are counted against what was redeemed
    expect(at.toISOString().slice(0, 7)).not.toBe(month); // by UTC's calendar the entry belongs to the month before
  });

  it('lists every partner\'s points in one history with the reason of a hand entry and who made it', async () => {
    const all = await get('/rewards/ledger?limit=100');
    const rows = await entries();
    expect(all.total).toBe(rows.length);
    expect(all.items).toHaveLength(rows.length);
    // Points in and out over every line, and the lines are newest first.
    expect(all.totals).toEqual({ in: rows.filter((e) => e.points > 0).reduce((a, e) => a + e.points, 0), out: -rows.filter((e) => e.points < 0).reduce((a, e) => a + e.points, 0) });
    expect(all.items.map((e) => e.at)).toEqual([...all.items.map((e) => e.at)].sort().reverse());
    const hand = all.items.filter((e) => e.kind === 'adjusted');
    expect(hand.map((e) => [e.partner.name, e.points, e.note]).sort()).toEqual([['Bluebird Electronics', 500, 'Anniversary bonus'], ['Northwind Distributors', -20, 'Correction of a double entry']]);
    expect(hand.every((e) => e.byName && e.balance >= 0)).toBe(true);
    expect(all.items.find((e) => e.kind === 'target').ref.targetId).toBeTruthy();
    expect(all.items.filter((e) => e.kind === 'redeemed').every((e) => e.ref.orderId && e.ref.number.startsWith('GR-'))).toBe(true);
  });

  it('filters the history by partner, kind of partner, kind of entry, direction, dates and a search', async () => {
    const list = async (query) => ok(await api.get(`${V}/rewards/ledger`).query({ limit: 100, ...query }).set(w.org.auth));
    const names = (r) => [...new Set(r.items.map((e) => e.partner.name))].sort();
    expect(names(await list({ partnerKind: 'dealer' }))).toEqual(['Bluebird Electronics']); // the other dealer has only waiting points: no entry yet
    expect(names(await list({ partnerKind: 'distributor' }))).toEqual(['Northwind Distributors']);
    expect(names(await list({ partnerId: w.d1.id }))).toEqual(['Bluebird Electronics']);
    expect((await list({ partnerId: w.d1.id, partnerKind: 'distributor' })).total).toBe(0);
    expect((await list({ kind: 'adjusted' })).total).toBe(2);
    expect((await list({ kind: 'adjusted', direction: 'out' })).items.map((e) => e.points)).toEqual([-20]);
    expect((await list({ kind: 'redeemed' })).total).toBe(3);
    expect((await list({ direction: 'in', kind: 'released' })).total).toBe(1);
    const sale = (await list({ kind: 'earned' })).items[0].ref.number;
    expect((await list({ q: sale })).items.map((e) => e.kind)).toContain('earned');
    expect((await list({ q: 'anniversary' })).items.map((e) => e.note)).toEqual(['Anniversary bonus']); // the reason
    expect((await list({ q: 'BLUEBIRD' })).total).toBe((await list({ partnerId: w.d1.id })).total); // the partner's name
    expect((await list({ q: 'no such thing anywhere' })).total).toBe(0);
    expect((await list({ from: dayOf(new Date(Date.now() + 2 * 86400_000)) })).total).toBe(0);
    expect((await list({ to: dayOf(new Date(Date.now() - 2 * 86400_000)) })).total).toBe(0);
    expect((await list({ from: dayOf(), to: dayOf() })).total).toBe((await list({})).total);
    // Pages: the total and the points in and out stay those of the whole filter.
    const p2 = await list({ limit: 4, page: 2 });
    expect(p2.items).toHaveLength(4);
    expect(p2.total).toBe((await list({})).total);
    expect(p2.totals).toEqual((await list({})).totals);
  });

  it('gives the same history as a CSV file, refuses more than 5,000 lines, and asks for the right to export', async () => {
    const res = await api.get(`${V}/rewards/ledger/export`).query({ kind: 'adjusted' }).set(w.org.auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="reward-points-/);
    const lines = res.text.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe('Date and time (IST),Partner,Code,Distributor or dealer,Entry,Points,Points available after,What happened,Reason,Sale or order,Return,Done by,How it was decided');
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).toContain('Bluebird Electronics');
    expect(lines.join('\n')).toContain('Anniversary bonus');
    expect(lines.find((l) => l.includes('Northwind'))).toContain(',-20,');
    const whole = await api.get(`${V}/rewards/ledger/export`).set(w.org.auth);
    expect(whole.text.replace(/^\uFEFF/, '').split('\r\n')).toHaveLength((await entries()).length + 1);
    // Somebody without the right to see rewards (or to export) gets nothing.
    expect((await api.get(`${V}/rewards/ledger/export`).set(w.sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/rewards/ledger`).set(w.sales.auth)).status).toBe(403);
    // More than 5,000 lines: say what to narrow by instead of cutting the file short.
    const tenantId = String(other.user.tenantId);
    await RewardEntry.insertMany(Array.from({ length: 5001 }, (_, i) => ({ tenantId, partnerId: '64b000000000000000000002', at: new Date(Date.now() - i * 1000), kind: 'earned', points: 1, balance: i + 1 })));
    const big = await api.get(`${V}/rewards/ledger/export`).set(other.auth);
    expect(big.status).toBe(400);
    expect(big.body.error.message).toMatch(/at most 5,000/);
    expect((await api.get(`${V}/rewards/ledger/export`).query({ kind: 'released' }).set(other.auth)).status).toBe(200);
  });

  it('keeps the value of a point to the company that set it, in rupees in and paise out, and never guesses it', async () => {
    expect((await get('/rewards/settings')).pointValue).toBeNull();
    expect(ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: 0.5 })).pointValue).toBe(50);
    expect((await get('/rewards/settings')).pointValue).toBe(50);
    expect(ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ enabled: true })).pointValue).toBe(50); // other changes leave it
    expect((await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: 0 })).status).toBe(422);
    expect((await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: 1001 })).status).toBe(422);
    expect((await api.put(`${V}/rewards/settings`).set(w.sales.auth).send({ pointValue: 2 })).status).toBe(403);
    expect((await get('/rewards/settings', other.auth)).pointValue).toBeNull(); // another company's is its own
    expect(ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: null })).pointValue).toBeNull();
    expect(ok(await api.put(`${V}/rewards/settings`).set(w.org.auth).send({ pointValue: '' })).pointValue).toBeNull();
  });

  it('shows the points outstanding and the coupons running on the main dashboard, to those who may see rewards', async () => {
    const mine = await get('/partners/dashboard');
    expect(mine.rewards).toEqual({ outstanding: 745, activeCoupons: 1 });
    expect(mine.gifts).toMatchObject({ requests: 1 });
    const theirs = await api.get(`${V}/partners/dashboard`).set(w.sales.auth);
    if (theirs.status === 200) expect(theirs.body.data.rewards).toBeUndefined();
    else expect(theirs.status).toBe(403);
    expect((await get('/partners/dashboard', other.auth)).rewards).toEqual({ outstanding: 0, activeCoupons: 0 });
  });

  it('counts nothing of another company\'s partners, points or coupons', async () => {
    const o = ok(await api.get(`${V}/rewards/overview`).set(other.auth));
    expect(o.partners).toEqual({ distributors: { total: 0, active: 0, withPoints: 0 }, dealers: { total: 0, active: 0, withPoints: 0 } });
    expect(o.now.outstanding).toBe(0);
    expect(o.coupons.active).toBe(0);
    // Its own history holds only the lines written into it above.
    const mine = ok(await api.get(`${V}/rewards/ledger?limit=100&partnerKind=dealer`).set(other.auth));
    expect(mine.total).toBe(0);
    expect(ok(await api.get(`${V}/rewards/ledger?limit=1`).set(w.org.auth)).items[0].partner.name).toMatch(/Bluebird|Northwind|Corner/);
  });
});
