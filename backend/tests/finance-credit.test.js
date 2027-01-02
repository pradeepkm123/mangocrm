import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Notification } from '../src/models/index.js';
import { BillingProfile } from '../src/modules/billing-plus/model.js';
import { TradeLink } from '../src/modules/partners/model.js';
import { PartnerCreditRequest, CreditChange } from '../src/modules/finance/model.js';

/**
 * Finance, G1 (docs/CHANNEL_NETWORK_PLAN.md phase G): every credit account on one page (the company's
 * to its distributors and dealers, each distributor's to its dealers, each vendor's to the company)
 * with its figures and filters; requests for more credit with supporting documents, decided by the
 * company or by the distributor asked, the limit changing in the same transaction and only from the
 * limit asked against; withdrawals; the history of every change.
 */
useTestApp();

const V = '/api/v1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status, text) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (text) expect(r.body.error.message).toMatch(text);
};
const fire = (n, fn) => Promise.all(Array.from({ length: n }, () => fn()));
const statuses = (rs) => rs.map((r) => r.status).sort();
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}

describe('Finance: credit accounts and requests for more credit', () => {
  let org, tenantId, cam, cable, cd, c1, c2, dist, d1, d2, D, R1, R2, sales, link, vendor;
  const accounts = async (query = {}, who = org) => ok(await api.get(`${V}/finance/credit-accounts`).query({ limit: 100, ...query }).set(who.auth));
  const row = (list, key) => list.items.find((r) => r.key === key);
  const ask = (who, body) => api.post(`${V}/portal/finance/credit-requests`).set(who.auth).send({ reason: 'Festival season stock', ...body });
  const decide = (id, body, who = org) => api.post(`${V}/finance/credit-requests/${id}/decide`).set(who.auth).send(body);
  const dealerDecide = (id, body, who = D) => api.post(`${V}/portal/finance/credit-requests/${id}/decide`).set(who.auth).send(body);
  const portal = async (who) => ok(await api.get(`${V}/portal/finance/credit`).set(who.auth));
  const told = (title) => Notification.exists({ tenantId, title }).setOptions({ crossTenant: true });
  const profileLimit = async (customerId) => (await BillingProfile.findOne({ tenantId, customerId }).lean())?.creditLimit;
  const linkLimit = async () => (await TradeLink.findOne({ tenantId, _id: link.id }).lean()).creditLimit;

  beforeAll(async () => {
    org = await newOrg('Credit org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    await PartnerCreditRequest.init(); // the one-waiting-request index
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 200, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'CR-CAM', price: 3000 });
    cable = await product({ name: 'Cable roll', sku: 'CR-CBL', price: 400 });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    [cd, c1, c2] = [await customer('Parthi Distributor', '9840085001'), await customer('Mani Dealer', '9840085002'), await customer('Solo Dealer', '9840085003')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    link = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 10000, blockOverdue: false }), 201);
    // The company's credit: ₹50,000 for 30 days to the distributor, ₹20,000 to the first dealer, none set for the other.
    ok(await api.put(`${V}/billing/customers/${cd.id}/profile`).set(org.auth).send({ creditLimit: 50000, creditDays: 30 }));
    ok(await api.put(`${V}/billing/customers/${c1.id}/profile`).set(org.auth).send({ creditLimit: 20000, creditDays: 15, reason: 'Opening terms' }));
    D = await tradeLogin(org, dist.id, 'Parthi person');
    R1 = await tradeLogin(org, d1.id, 'Mani person');
    R2 = await tradeLogin(org, d2.id, 'Solo person');
    sales = await addMember(org, 'sales_executive');
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Lens Vendor', phone: '9840085009', creditLimit: 100000, creditDays: 30 }), 201);

    // The company sells ₹42,480 to the distributor (85% of its limit) and ₹5,900 to the other dealer.
    const sell = async (buyer, lines) => {
      const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
      ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
      return s;
    };
    const s1 = await sell(dist, [{ productId: cam.id, qty: 12 }]);
    ok(await api.post(`${V}/portal/trade/transfers/${s1.id}/receive`).set(D.auth).send({}));
    await sell(d2, [{ productId: cable.id, qty: 12, rate: 400 }]);
    // The second dealer's bill is past its due date.
    await BillingDoc.updateMany({ tenantId, customerId: c2.id, type: 'invoice' }, { $set: { dueDate: new Date(Date.now() - 5 * 86400_000) } });
    // The distributor sells ₹9,440 to its dealer (94% of the ₹10,000 it gives).
    const s2 = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 2, rate: 4000 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s2.id}/dispatch`).set(D.auth).send({}));
  });

  it('lists every credit account with its figures, filters and totals; vendors only for those who may see them', async () => {
    const all = await accounts();
    expect(all.kinds).toEqual(['company', 'network', 'vendor']);
    expect(row(all, `company:${dist.id}`)).toMatchObject({
      kind: 'company', party: { id: dist.id, name: 'Parthi Distributor', kind: 'distributor' }, provider: { kind: 'company' },
      limit: 5000000, days: 30, outstanding: 4248000, used: 4248000, available: 752000, usedPct: 85, over: false, near: true, overdue: { n: 0, amount: 0 }, pendingRequest: null,
    });
    expect(row(all, `company:${d2.id}`)).toMatchObject({ limit: 0, used: 566400, available: null, usedPct: null, near: false, overdue: { n: 1, amount: 566400 } });
    expect(row(all, `network:${link.id}`)).toMatchObject({
      kind: 'network', provider: { id: dist.id, name: 'Parthi Distributor', kind: 'distributor' }, party: { id: d1.id, name: 'Mani Dealer' },
      limit: 1000000, days: 15, outstanding: 944000, used: 944000, usedPct: 94, near: true, active: true,
    });
    expect(row(all, `vendor:${vendor.id}`)).toMatchObject({ kind: 'vendor', provider: { name: 'Lens Vendor', kind: 'vendor' }, limit: 10000000, days: 30, used: 0, usedPct: 0, portal: false });
    expect(all.summary.company).toMatchObject({ n: 3, near: 1, overdue: 1, overdueAmount: 566400, noLimit: 1 });
    expect(all.summary.network).toMatchObject({ n: 1, near: 1 });
    // Worst first: the most used of its limit.
    expect(all.items[0].key).toBe(`network:${link.id}`);

    const near = await accounts({ state: 'near' });
    expect(near.items.map((r) => r.key).sort()).toEqual([`company:${dist.id}`, `network:${link.id}`].sort());
    expect((await accounts({ state: 'overdue' })).items.map((r) => r.key)).toEqual([`company:${d2.id}`]);
    expect((await accounts({ kind: 'network' })).total).toBe(1);
    expect((await accounts({ q: 'mani' })).items.map((r) => r.key).sort()).toEqual([`company:${d1.id}`, `network:${link.id}`].sort());

    // Sales staff see billing, not vendors.
    const theirs = await accounts({}, sales);
    expect(theirs.kinds).toEqual(['company', 'network']);
    expect(theirs.items.some((r) => r.kind === 'vendor')).toBe(false);
    refused(await api.get(`${V}/finance/credit-accounts`).query({ kind: 'vendor' }).set(sales.auth), 403);
    // A partner is not staff.
    refused(await api.get(`${V}/finance/credit-accounts`).set(D.auth), 403);
  });

  it('a partner asks the company for more credit with a document; staff approve part of it, once', async () => {
    refused(await api.post(`${V}/portal/finance/files`).set(D.auth).attach('file', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' }), 400, /photo/);
    const file = ok(await api.post(`${V}/portal/finance/files`).set(D.auth).attach('file', PNG, { filename: 'gst-returns.png', contentType: 'image/png' }), 201);
    const r = ok(await ask(D, { provider: 'company', additional: 20000, fileIds: [file.id] }), 201);
    expect(r).toMatchObject({
      number: expect.stringMatching(/^PCR\/\d{4}-\d{2}\/0001$/), provider: { id: 'company', kind: 'company' }, buyer: { id: dist.id, kind: 'distributor' },
      limitBefore: 5000000, additional: 2000000, requestedLimit: 7000000, outstanding: 4248000, state: 'pending', reason: 'Festival season stock',
    });
    expect(r.files).toEqual([expect.objectContaining({ id: file.id, name: 'gst-returns.png', url: expect.any(String) })]);
    expect(r.customerId).toBeUndefined(); // the portal's view
    expect(await told('Parthi Distributor asks for more credit')).toBeTruthy();

    // The checks: one waiting at a time; a limit to raise; whom it may ask; its own files only.
    refused(await ask(D, { provider: 'company', additional: 5000 }), 409, /still waiting/);
    // A dealer the company has given no credit may ask for it (a first request: partners-dealer-credit.test.js); it files none here.
    expect((await portal(R2)).accounts).toEqual([expect.objectContaining({ provider: expect.objectContaining({ id: 'company' }), limit: 0, firstRequest: true, canAsk: true })]);
    refused(await ask(R1, { provider: d2.id, additional: 5000 }), 400, /does not supply you/);
    refused(await ask(D, { provider: d1.id, additional: 5000 }), 400, /Ask/);
    refused(await ask(R1, { provider: 'company', additional: 5000, fileIds: [file.id] }), 400);
    refused(await ask(R1, { provider: 'company', additional: 0 }), 422);
    refused(await ask(R1, { provider: 'company', additional: 100, reason: '' }), 422);

    // Staff see it with its document; only the company's requests are theirs to decide.
    const list = ok(await api.get(`${V}/finance/credit-requests`).query({ state: 'pending' }).set(org.auth));
    expect(list.pending).toEqual({ company: 1, network: 0 });
    expect(list.items[0]).toMatchObject({ id: r.id, canDecide: true, customerId: cd.id, createdByName: 'Parthi person', files: [expect.objectContaining({ id: file.id })] });
    expect(row(await accounts(), `company:${dist.id}`).pendingRequest).toMatchObject({ id: r.id, additional: 2000000 });
    expect(ok(await api.get(`${V}/finance/credit-requests`).query({ state: 'pending' }).set(sales.auth)).items[0].canDecide).toBe(false);
    refused(await decide(r.id, { decision: 'approve' }, sales), 403);
    refused(await decide(r.id, { decision: 'reject' }), 422); // say why
    refused(await decide(r.id, { decision: 'partial', approvedLimit: 80000 }), 400, /below/);
    refused(await decide(r.id, { decision: 'partial', approvedLimit: 50000 }), 400, /above/);

    const done = ok(await decide(r.id, { decision: 'partial', approvedLimit: 60000, note: 'The rest after the December bills are paid' }));
    expect(done).toMatchObject({ state: 'partly_approved', approvedLimit: 6000000, decidedByName: expect.any(String), now: { limit: 6000000, outstanding: 4248000 } });
    expect(await profileLimit(cd.id)).toBe(6000000);
    refused(await decide(r.id, { decision: 'approve' }), 409, /already partly approved/);
    expect(await told('Credit org 1 approved part of your request for more credit')).toBeTruthy();
    const change = await CreditChange.findOne({ tenantId, requestId: r.id }).lean();
    expect(change).toMatchObject({ kind: 'company', why: 'request', from: { limit: 5000000, days: 30 }, to: { limit: 6000000, days: 30 }, requestNumber: r.number });

    // The partner sees it decided by the company, never by whom.
    const mine = await portal(D);
    expect(mine.requests[0]).toMatchObject({ id: r.id, state: 'partly_approved', decidedByName: 'Credit org 1', decisionNote: 'The rest after the December bills are paid' });
    expect(mine.accounts).toEqual([expect.objectContaining({ provider: expect.objectContaining({ id: 'company' }), limit: 6000000, usedPct: 71, canAsk: true })]);
  });

  it('a dealer asks its distributor, which decides in its portal; a changed limit cannot be decided; withdrawals', async () => {
    const r = ok(await ask(R1, { provider: dist.id, additional: 5000, reason: 'Two new shops' }), 201);
    expect(r).toMatchObject({ provider: { id: dist.id, name: 'Parthi Distributor', kind: 'distributor' }, limitBefore: 1000000, requestedLimit: 1500000, outstanding: 944000 });
    expect(await told('Mani Dealer asks you for more credit')).toBeTruthy();

    // The distributor sees it, with what the dealer owes now; staff see it and may not decide it.
    const view = await portal(D);
    expect(view.toMe).toEqual([expect.objectContaining({ id: r.id, state: 'pending', now: { limit: 1000000, outstanding: 944000, overdue: 0, active: true } })]);
    expect(ok(await api.get(`${V}/finance/credit-requests`).query({ side: 'network' }).set(org.auth)).items[0]).toMatchObject({ id: r.id, canDecide: false, linkId: link.id });
    refused(await decide(r.id, { decision: 'approve' }), 404);
    // Nobody else decides it: a dealer may not, the other dealer does not see it.
    refused(await dealerDecide(r.id, { decision: 'approve' }, R1), 403);
    expect((await portal(R2)).requests).toEqual([]);

    // The distributor changes the limit by hand first: the request asked against the old one cannot be approved.
    ok(await api.patch(`${V}/portal/trade/dealers/${link.id}`).set(D.auth).send({ creditLimit: 12000, reason: 'Good payer' }));
    refused(await dealerDecide(r.id, { decision: 'approve' }), 409, /limit changed/);
    expect(await PartnerCreditRequest.findOne({ tenantId, _id: r.id }).lean()).toMatchObject({ state: 'pending' });
    const rejected = ok(await dealerDecide(r.id, { decision: 'reject', note: 'Raised it to ₹12,000 already' }));
    expect(rejected.toMe.find((x) => x.id === r.id)).toMatchObject({ state: 'rejected', decidedByName: 'Parthi person' });
    expect(await told('Parthi Distributor rejected your request for more credit')).toBeTruthy();

    // Asked again from the new limit, and approved.
    const again = ok(await ask(R1, { provider: dist.id, additional: 3000 }), 201);
    expect(again.limitBefore).toBe(1200000);
    ok(await dealerDecide(again.id, { decision: 'approve', note: 'Fine' }));
    expect(await linkLimit()).toBe(1500000);

    // A request to the company, withdrawn while it waits.
    const w = ok(await ask(R1, { provider: 'company', additional: 10000 }), 201);
    expect((await portal(R1)).accounts.map((a) => [a.provider.id, a.canAsk])).toEqual([['company', false], [dist.id, true]]);
    expect(ok(await api.post(`${V}/portal/finance/credit-requests/${w.id}/withdraw`).set(R1.auth).send({}))).toMatchObject({ state: 'withdrawn' });
    refused(await api.post(`${V}/portal/finance/credit-requests/${w.id}/withdraw`).set(R1.auth).send({}), 409, /already withdrawn/);
    refused(await api.post(`${V}/portal/finance/credit-requests/${again.id}/withdraw`).set(D.auth).send({}), 404); // not the one who asked
    expect(await told('Mani Dealer withdrew ' + w.number)).toBeTruthy();
  });

  it('keeps the history of every change: by hand and by request, for staff and in each side\'s portal', async () => {
    const net = ok(await api.get(`${V}/finance/credit-history`).query({ linkId: link.id }).set(org.auth));
    expect(net.items.map((h) => [h.why, h.from.limit, h.to.limit])).toEqual([['request', 1200000, 1500000], ['edit', 1000000, 1200000]]);
    expect(net.items[1]).toMatchObject({ note: 'Good payer', providerName: 'Parthi Distributor', partyName: 'Mani Dealer', byName: expect.stringContaining('Parthi Distributor') });
    const company = ok(await api.get(`${V}/finance/credit-history`).query({ kind: 'company', customerId: c1.id }).set(org.auth));
    expect(company.items).toEqual([expect.objectContaining({ why: 'edit', from: { limit: 0, days: 0 }, to: { limit: 2000000, days: 15 }, note: 'Opening terms', partnerId: d1.id })]);

    // A vendor's limit changed by hand is in its history, for those who may see vendors.
    ok(await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ creditLimit: 120000 }));
    expect(ok(await api.get(`${V}/finance/credit-history`).query({ vendorId: vendor.id }).set(org.auth)).items[0]).toMatchObject({ kind: 'vendor', from: { limit: 10000000, days: 30 }, to: { limit: 12000000, days: 30 } });
    expect(ok(await api.get(`${V}/finance/credit-history`).set(sales.auth)).items.some((h) => h.kind === 'vendor')).toBe(false);

    // The dealer sees its own accounts' changes; the distributor sees its own and its dealers'.
    const dealer = (await portal(R1)).history;
    expect(dealer.map((h) => h.account)).toEqual(expect.arrayContaining([{ from: 'Parthi Distributor', to: 'You' }, { from: 'Credit org 1', to: 'You' }]));
    expect(dealer[0]).not.toHaveProperty('linkId');
    const distView = (await portal(D)).history;
    expect(distView.map((h) => h.account)).toEqual(expect.arrayContaining([{ from: 'You', to: 'Mani Dealer' }, { from: 'Credit org 1', to: 'You' }]));
    expect((await portal(R2)).history).toEqual([]);
  });

  it('two decisions at once: one is made', async () => {
    const r = ok(await ask(R1, { provider: 'company', additional: 1000 }), 201);
    expect(statuses(await fire(3, () => decide(r.id, { decision: 'approve' })))).toEqual([200, 409, 409]);
    expect(await profileLimit(c1.id)).toBe(2100000);
    expect(await CreditChange.countDocuments({ tenantId, requestId: r.id })).toBe(1);
  });
});
