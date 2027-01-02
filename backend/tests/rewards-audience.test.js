import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, User } from '../src/models/index.js';
import { RewardAward, RewardNotice } from '../src/modules/rewards/model.js';
import { announceDue } from '../src/modules/rewards/announce.js';
import { dayOf } from '../src/modules/rewards/engine.js';
import { V, ok, tradeLogin } from './rewards-fixture.js';

/**
 * Who a reward campaign reaches, and how its partners are told (rewards/audience.js and announce.js): the filters by place,
 * tier, purchases, sales, products and brands; the preview that uses the campaign's own function; the list fixed on the day a
 * filtered campaign starts, which also decides who earns its points; one notice to each partner, never a second one; the
 * optional email, marked sent only when the mail server accepted it; and one notice for a new coupon or gift.
 * All names are made up. The company's relay is a fake SMTP connection: nothing reaches a mail server.
 */
useTestApp();

const X = { crossTenant: true, withPartners: true };
const day = (n = 0) => dayOf(new Date(Date.now() + n * 86400_000));
const later = (n) => new Date(Date.now() + n * 86400_000);
const relay = { mails: [], refuse: '' };

describe('Partner Rewards: who a campaign reaches, and telling them', () => {
  let org, tenantId, cam, cable, dist, d1, d2, d3, D, R1, R2, factories, original;

  const post = async (path, body, status = 201) => ok(await api.post(`${V}${path}`).set(org.auth).send(body), status);
  const get = async (path) => ok(await api.get(`${V}${path}`).set(org.auth));
  const preview = (body, auth = org.auth) => api.post(`${V}/rewards/campaigns/audience`).set(auth).send(body);
  const reached = async (body) => ok(await preview(body)).partners.map((p) => p.name).sort();
  const campaign = (body) => post('/rewards/campaigns', { kind: 'bonus', points: 5, from: day(0), to: day(30), ...body });
  const recipients = (c) => get(`/rewards/campaigns/${c.id}/recipients`);
  const listed = async (c) => (await get('/rewards/campaigns?limit=100')).items.find((x) => x.id === c.id);
  const run = (now) => announceDue({ tenantId }, now ? { now } : {});
  const partnerPage = async (login) => ok(await api.get(`${V}/portal/rewards`).set(login.auth)).campaigns.map((c) => c.name);

  /** Who was told something with this title in the app, by partner. */
  const toldOf = async (title) => {
    const [notes, users] = await Promise.all([
      Notification.find({ tenantId, type: 'portal.rewards', title }).setOptions(X).lean(),
      User.find({ tenantId, tradePartnerId: { $ne: null } }).setOptions(X).select('tradePartnerId').lean(),
    ]);
    const partnerOf = new Map(users.map((u) => [String(u._id), String(u.tradePartnerId)]));
    const label = { [dist.id]: 'dist', [d1.id]: 'd1', [d2.id]: 'd2', [d3.id]: 'd3' };
    return notes.map((n) => label[partnerOf.get(String(n.userId))]).sort();
  };

  const sell = async (buyer, lines, login) => {
    const s = await post('/partners/transfers', { buyerId: buyer.id, lines });
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
  };
  const resell = async (dealer, login, lines) => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(login.auth).send({}));
  };

  beforeAll(async () => {
    ({ factories } = await import('../src/modules/mail/transport.js'));
    original = { ...factories };
    factories.smtp = async () => ({
      verify: async () => true,
      sendMail: async (mail) => {
        relay.mails.push(mail);
        const refused = Boolean(relay.refuse) && mail.to.includes(relay.refuse);
        return { messageId: `<m${relay.mails.length}@relay.test>`, accepted: refused ? [] : [mail.to], rejected: refused ? [mail.to] : [] };
      },
      close() {},
    });

    org = await newOrg('Campaign audience org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = (body) => post('/products', { gstRate: 18, trackStock: true, openingStock: 100, ...body });
    cam = await product({ name: '4MP Dome Camera', sku: 'AU-CAM', price: 3000, brand: 'Lumen', category: 'Camera 4MP' });
    cable = await product({ name: 'Cable roll', sku: 'AU-CBL', price: 150, brand: 'Wirex', category: 'Cable' });
    const partner = async (name, phone, kind, extra) => {
      const c = await post('/customers', { name, phone, company: name, ...extra });
      return { ...(await post('/partners/network', { customerId: c.id, kind })), customerId: c.id };
    };
    dist = await partner('Northwind Distributors', '9840093001', 'distributor', { city: 'Pune', state: 'Maharashtra', email: 'northwind@example.com' });
    d1 = await partner('Alpha Dealer', '9840093002', 'dealer', { city: 'Pune', state: 'Maharashtra', email: 'alpha@example.com' });
    d2 = await partner('Beta Dealer', '9840093003', 'dealer', { city: 'Chennai', state: 'Tamil Nadu' });
    d3 = await partner('Gamma Dealer', '9840093004', 'dealer', { city: 'Chennai', state: 'Tamil Nadu' });
    await post('/partners/links', { distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 0, blockOverdue: false });
    D = await tradeLogin(org, dist.id, 'Northwind audience person');
    R1 = await tradeLogin(org, d1.id, 'Alpha audience person');
    R2 = await tradeLogin(org, d2.id, 'Beta audience person');
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true, earnWhen: 'dispatched', tiers: [{ key: 'bronze', name: 'Bronze', min: 0 }, { key: 'silver', name: 'Silver', min: 1000 }] }));
    await post('/rewards/rules', { name: 'Any product', points: 10 });
    await post(`/rewards/members/${dist.id}/adjust`, { points: 1000, reason: 'Opening points', qualifying: true });
    await sell(dist, [{ productId: cam.id, qty: 2, rate: 3000 }], D);
    await sell(d2, [{ productId: cable.id, qty: 1, rate: 150 }], R2);
    await resell(d1, R1, [{ productId: cam.id, qty: 1, rate: 3000 }]);
  });
  afterAll(() => {
    Object.assign(factories, original);
  });

  it('the preview narrows "who" by place, tier, what they bought or sold, products and brands', async () => {
    expect(ok(await preview({ who: 'all' }))).toMatchObject({ count: 4, distributors: 1, dealers: 3, mail: { ready: false } });
    expect(await reached({ filters: { states: ['maharashtra'] } })).toEqual(['Alpha Dealer', 'Northwind Distributors']);
    expect(await reached({ filters: { cities: ['Chennai'] } })).toEqual(['Beta Dealer', 'Gamma Dealer']);
    expect(await reached({ who: 'dealers', filters: { states: ['Maharashtra'] } })).toEqual(['Alpha Dealer']);
    expect(await reached({ filters: { tiers: ['silver'] } })).toEqual(['Northwind Distributors']);
    expect(await reached({ filters: { boughtMin: 5000 } })).toEqual(['Northwind Distributors']);
    expect(await reached({ filters: { boughtMin: 100 } })).toEqual(['Alpha Dealer', 'Beta Dealer', 'Northwind Distributors']);
    expect(await reached({ filters: { soldMin: 1000 } })).toEqual(['Northwind Distributors']);
    expect(await reached({ filters: { brands: ['lumen'] } })).toEqual(['Alpha Dealer', 'Northwind Distributors']);
    expect(await reached({ filters: { productIds: [cable.id] } })).toEqual(['Beta Dealer']);
    expect(await reached({ who: 'partners', partnerIds: [d1.id, d2.id, d3.id], filters: { cities: ['Chennai'] } })).toEqual(['Beta Dealer', 'Gamma Dealer']);
    expect(await reached({ who: 'dealers_of', partnerId: dist.id })).toEqual(['Alpha Dealer']);
    // Every filter given must match; an empty list narrows nothing.
    expect(await reached({ filters: { cities: ['Chennai'], brands: ['Lumen'] } })).toEqual([]);
    expect((await reached({ filters: { states: [], cities: [], boughtMin: null } }))).toHaveLength(4);
    const options = await get('/rewards/campaigns/audience/options');
    expect(options).toMatchObject({ states: ['Maharashtra', 'Tamil Nadu'], cities: ['Chennai', 'Pune'], brands: ['Lumen', 'Wirex'] });
    expect(options.tiers.map((t) => t.key)).toEqual(['bronze', 'silver']);
    ok(await preview({ filters: { tiers: ['nonesuch'] } }), 400);
    ok(await preview({ filters: { productIds: ['0123456789abcdef01234567'] } }), 400);
  });

  it('a campaign with filters is given its partners on the day it starts, tells exactly them once, and pays only them', async () => {
    const c = await campaign({ name: 'Pune launch', filters: { cities: ['Pune'] } });
    expect(c.filters.cities).toEqual(['Pune']);
    expect(c.audience.reaches).toBe(2);
    expect(c.audience.fixedAt).toBeTruthy();
    await run();
    expect(await toldOf('New campaign: Pune launch')).toEqual(['d1', 'dist']);
    await run();
    expect(await toldOf('New campaign: Pune launch')).toEqual(['d1', 'dist']);

    // A partner that moves to Pune later is not added: the list is the one the campaign started with.
    ok(await api.patch(`${V}/customers/${d2.customerId}`).set(org.auth).send({ city: 'Pune' }));
    expect(await reached({ filters: { cities: ['Pune'] } })).toContain('Beta Dealer');
    const rec = await recipients(c);
    expect(rec.items.map((x) => x.name)).toEqual(['Alpha Dealer', 'Northwind Distributors']);
    expect(rec.items.every((x) => x.told === 1 && x.email === null)).toBe(true);
    expect(await partnerPage(R1)).toContain('Pune launch');
    expect(await partnerPage(R2)).not.toContain('Pune launch');
    await sell(d2, [{ productId: cable.id, qty: 2, rate: 150 }], R2);
    await sell(dist, [{ productId: cable.id, qty: 2, rate: 150 }], D);
    const paid = await RewardAward.find({ tenantId, campaignId: c.id }).setOptions(X).lean();
    expect([...new Set(paid.map((a) => String(a.partnerId)))]).toEqual([dist.id]);
    expect(paid.reduce((a, x) => a + x.points, 0)).toBe(10);
    ok(await api.patch(`${V}/customers/${d2.customerId}`).set(org.auth).send({ city: 'Chennai' }));

    // Once started, its audience cannot be changed.
    ok(await api.patch(`${V}/rewards/campaigns/${c.id}`).set(org.auth).send({ filters: { cities: ['Chennai'] } }), 409);
  });

  it('a campaign that starts later has no list and tells nobody until its first day', async () => {
    const c = await campaign({ name: 'Next week scheme', who: 'dealers', filters: { cities: ['Pune'] }, from: day(3), to: day(20) });
    expect(c.audience).toMatchObject({ reaches: null, fixedAt: null, announcedAt: null });
    // Before it starts its filters can change.
    const changed = ok(await api.patch(`${V}/rewards/campaigns/${c.id}`).set(org.auth).send({ filters: { states: ['Tamil Nadu'] } }));
    expect(changed.filters).toMatchObject({ states: ['Tamil Nadu'], cities: [] });
    await run();
    expect(await toldOf('New campaign: Next week scheme')).toEqual([]);
    expect(await recipients(c)).toMatchObject({ preview: true, total: 2 });
    await run(later(3));
    // The dealer without a portal login is on the list but has nothing to be told through.
    expect(await toldOf('New campaign: Next week scheme')).toEqual(['d2']);
    const rec = await recipients(c);
    expect(rec).toMatchObject({ preview: false, total: 2 });
    expect(rec.items.find((x) => x.id === d3.id).told).toBe(0);
    expect((await listed(c)).audience).toMatchObject({ reaches: 2, told: 1, noLogin: 1, email: null });
  });

  it('"Also email them": sent only when the mail server accepted it, else failed or not set up, for each partner', async () => {
    const unmailed = await campaign({ name: 'Unmailed', alsoEmail: true });
    await run();
    let rec = await recipients(unmailed);
    expect(rec.items.map((x) => x.email)).toEqual(['not_set_up', 'not_set_up', 'not_set_up', 'not_set_up']);
    expect(rec.items[0].emailNote).toBe('Organisation mail is not set up (Mail › Settings)');
    expect(relay.mails).toEqual([]);

    const { setSetting, setSecret } = await import('../src/services/settings.service.js');
    const ctx = { tenantId: org.user.tenantId };
    await setSetting(ctx, 'mail.relay', { enabled: true, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay-user', fromEmail: 'crm@demo.example', fromName: 'Demo Services' });
    await setSecret(ctx, 'mail.relay', { password: 'relay-pass' });
    expect(ok(await preview({ who: 'all' })).mail.ready).toBe(true);
    relay.refuse = 'alpha@';
    const c = await campaign({ name: 'Mailed', alsoEmail: true });
    await run();
    rec = await recipients(c);
    const of = Object.fromEntries(rec.items.map((x) => [x.name, x]));
    expect(of['Northwind Distributors'].email).toBe('sent');
    expect(of['Alpha Dealer'].email).toBe('failed');
    expect(of['Alpha Dealer'].emailNote).toMatch(/refused/);
    // No address on its record: its login's address is used.
    expect(of['Beta Dealer'].email).toBe('sent');
    expect(of['Gamma Dealer']).toMatchObject({ email: 'not_set_up', emailNote: 'No email address on this partner’s record' });
    expect(relay.mails).toHaveLength(3);
    expect(relay.mails.map((m) => m.to)).toContain('northwind@example.com');
    expect(relay.mails[0].subject).toContain('New campaign: Mailed');
    expect(relay.mails[0].text).toContain('/portal/rewards');
    await run();
    expect(relay.mails).toHaveLength(3); // nobody is emailed twice
    expect((await listed(c)).audience.email).toEqual({ sent: 2, failed: 1, notSetUp: 1, waiting: 0 });
    // Off again: later invitations are not sent through the relay.
    await setSetting(ctx, 'mail.relay', { enabled: false });
  });

  it('staff without the rights, partners and other companies are refused', async () => {
    const c = await campaign({ name: 'Private', from: day(5), to: day(9) });
    const member = await addMember(org, 'sales_executive');
    ok(await preview({}, member.auth), 403);
    ok(await api.get(`${V}/rewards/campaigns/${c.id}/recipients`).set(member.auth), 403);
    ok(await preview({}, R1.auth), 403);
    ok(await api.get(`${V}/rewards/campaigns/${c.id}/recipients`).set(R1.auth), 403);
    ok(await api.get(`${V}/rewards/campaigns/${c.id}/recipients`).set(D.auth), 403);
    const other = await newOrg('Campaign other org');
    await setOrgPlan(other, 'enterprise');
    ok(await api.get(`${V}/rewards/campaigns/${c.id}/recipients`).set(other.auth), 404);
    expect(ok(await preview({ who: 'partners', partnerIds: [dist.id] }, other.auth)).count).toBe(0);
  });

  it('a new coupon or gift is told to each partner it is available to, once, also when it becomes available later', async () => {
    const coupon = await post('/rewards/coupons', { code: 'DLR5', name: 'Five off from your distributor', kind: 'amount', amount: 5, who: 'dealers', where: 'distributors', from: day(0), to: day(30) });
    await run();
    expect(await toldOf('New coupon for you: DLR5')).toEqual([]); // the distributor has not agreed to it
    ok(await api.post(`${V}/portal/rewards/coupons/${coupon.id}/agree`).set(D.auth));
    await run();
    await run();
    expect(await toldOf('New coupon for you: DLR5')).toEqual(['d1']);

    await post('/rewards/coupons', { code: 'ALL10', name: 'Ten off', kind: 'amount', amount: 10, from: day(0), to: day(30) });
    await run();
    expect(await toldOf('New coupon for you: ALL10')).toEqual(['d1', 'd2', 'dist']);

    await post('/rewards/gifts', { name: 'Silver hamper', points: 100, stock: 3, minTier: 'silver' });
    await run();
    expect(await toldOf('New gift in your rewards: Silver hamper')).toEqual(['dist']);
    // A dealer that reaches the tier, and one that gets its login, are told then; nobody a second time.
    await post(`/rewards/members/${d1.id}/adjust`, { points: 1000, reason: 'Opening points', qualifying: true });
    await tradeLogin(org, d3.id, 'Gamma audience person');
    await run();
    await run();
    expect(await toldOf('New gift in your rewards: Silver hamper')).toEqual(['d1', 'dist']);
    expect(await toldOf('New coupon for you: ALL10')).toEqual(['d1', 'd2', 'd3', 'dist']);
  });

  it('a partner hears of a coupon only when it is for it, and of a gift only once its rewards are not frozen', async () => {
    await post('/rewards/coupons', { code: 'DIST2', name: 'For distributors', kind: 'amount', amount: 2, who: 'distributors', from: day(0), to: day(30) });
    await run();
    expect(await toldOf('New coupon for you: DIST2')).toEqual(['dist']);

    await post(`/rewards/members/${d2.id}/freeze`, { reason: 'Checking a claim' }, 200);
    await post('/rewards/gifts', { name: 'Steel flask', points: 100, stock: 3 });
    await run();
    expect(await toldOf('New gift in your rewards: Steel flask')).toEqual(['d1', 'd3', 'dist']);
    await post(`/rewards/members/${d2.id}/unfreeze`, { reason: 'Checked' }, 200);
    await run();
    expect(await toldOf('New gift in your rewards: Steel flask')).toEqual(['d1', 'd2', 'd3', 'dist']);
  });

  it('an email a cut-off run left waiting is marked failed once its campaign is over, never sent late', async () => {
    const c = await campaign({ name: 'Cut off', alsoEmail: true });
    await run();
    // As if the server stopped part way: one email not tried, one being sent, both some time ago.
    const old = new Date(Date.now() - 3600_000);
    const where = { tenantId, kind: 'campaign', refId: c.id };
    const set = (partnerId, email) => RewardNotice.collection.updateOne(
      { refId: new mongoose.Types.ObjectId(c.id), partnerId: new mongoose.Types.ObjectId(partnerId) },
      { $set: { email, updatedAt: old }, $unset: { emailNote: '' } },
    );
    await set(dist.id, 'pending');
    await set(d1.id, 'sending');
    ok(await api.post(`${V}/rewards/campaigns/${c.id}/stop`).set(org.auth));
    const mails = relay.mails.length;
    await run();
    const rows = await RewardNotice.find(where).setOptions(X).lean();
    const of = (p) => rows.find((r) => String(r.partnerId) === p.id);
    expect(of(dist)).toMatchObject({ email: 'failed', emailNote: 'Not sent: the campaign was over first' });
    expect(of(d1)).toMatchObject({ email: 'failed', emailNote: 'The send was interrupted: it may not have reached them' });
    expect(relay.mails).toHaveLength(mails);
  });
});
