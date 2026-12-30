import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { TradeTransfer } from '../src/modules/partners/model.js';

/**
 * Finance, G2 (docs/CHANNEL_NETWORK_PLAN.md phase G): the aging by party for receivables, payables
 * and the network, in the buckets not due, 1–30, 31–60, 61–90 and 90+ days past due, most overdue
 * first, with collection to-dos and a CSV; and the finance dashboard's figures, each block shown only
 * to those who may see it.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const daysAgo = (n) => new Date(Date.now() - n * 86400_000);
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}

describe('Finance: aging and the dashboard', () => {
  let org, tenantId, cd, c2, dist, d1, d2, sales, vendor, link;
  const aging = async (query = {}, who = org) => ok(await api.get(`${V}/finance/aging`).query({ limit: 100, ...query }).set(who.auth));
  const dashboard = async (who = org, query = {}) => ok(await api.get(`${V}/finance/dashboard`).query(query).set(who.auth));

  beforeAll(async () => {
    org = await newOrg('Aging org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    const cam = await product({ name: '4MP Dome Camera', sku: 'AG-CAM', price: 3000 });
    const cable = await product({ name: 'Cable roll', sku: 'AG-CBL', price: 400 });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    cd = await customer('Parthi Distributor', '9840086001');
    const c1 = await customer('Mani Dealer', '9840086002');
    c2 = await customer('Solo Dealer', '9840086003');
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    link = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 10000, blockOverdue: false }), 201);
    const D = await tradeLogin(org, dist.id, 'Parthi person');
    sales = await addMember(org, 'sales_executive');

    // Three sales of ₹3,540 to the distributor, one of ₹2,360 to the other dealer.
    const sell = async (buyer, lines) => {
      const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
      ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
      return s;
    };
    const first = await sell(dist, [{ productId: cam.id, qty: 1 }]);
    ok(await api.post(`${V}/portal/trade/transfers/${first.id}/receive`).set(D.auth).send({}));
    await sell(dist, [{ productId: cam.id, qty: 1 }]);
    await sell(dist, [{ productId: cam.id, qty: 1 }]);
    await sell(d2, [{ productId: cable.id, qty: 5, rate: 400 }]);
    // Due 10, 45 and 100 days ago; the dealer's in 10 days.
    const bills = await BillingDoc.find({ tenantId, customerId: cd.id, type: 'invoice' }).sort({ createdAt: 1 }).lean();
    await Promise.all([10, 45, 100].map((n, i) => BillingDoc.updateOne({ tenantId, _id: bills[i]._id }, { $set: { dueDate: daysAgo(n) } })));
    await BillingDoc.updateMany({ tenantId, customerId: c2.id, type: 'invoice' }, { $set: { dueDate: daysAgo(-10) } });
    ok(await api.put(`${V}/billing/customers/${cd.id}/profile`).set(org.auth).send({ creditLimit: 20000, creditDays: 30 }));
    // The other dealer pays ₹1,000 on account: its balance is lower, its unpaid bill the same.
    ok(await api.post(`${V}/payments`).set(org.auth).send({ customerId: c2.id, amount: 1000, mode: 'Cash' }), 201);

    // The distributor sells ₹4,720 to its dealer, due 40 days ago.
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 4000 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    await TradeTransfer.updateOne({ tenantId, _id: s.id }, { $set: { dueDate: daysAgo(40) } });

    // A vendor's bill of ₹5,000, due 70 days ago.
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Lens Vendor', phone: '9840086009', creditLimit: 50000 }), 201);
    const b = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, items: [{ name: 'Lot', qty: 1, unitPrice: 5000, gstRate: 0 }] }), 201);
    await Purchase.updateOne({ tenantId, _id: b.id }, { $set: { dueDate: daysAgo(70) } });
  });

  it('ages receivables by party in 30-day buckets, most overdue first, with balances and collection to-dos', async () => {
    const r = await aging();
    expect(r.buckets.map((b) => b.label)).toEqual(['Not due', '1–30 days', '31–60 days', '61–90 days', '90+ days']);
    expect(r.items.map((x) => x.name)).toEqual(['Parthi Distributor', 'Solo Dealer']);
    expect(r.items[0]).toMatchObject({
      kind: 'distributor', customerId: cd.id, bills: 3, total: 1062000, overdue: 1062000, oldestDays: 100, limit: 2000000, balance: 1062000, todos: 0,
      buckets: { notDue: 0, d1_30: 354000, d31_60: 354000, d61_90: 0, d90: 354000 },
    });
    expect(r.items[1]).toMatchObject({ kind: 'dealer', total: 236000, overdue: 0, balance: 136000, buckets: { notDue: 236000 } });
    expect(r.totals).toMatchObject({ parties: 2, bills: 4, total: 1298000, overdue: 1062000, overdueParties: 1, buckets: { notDue: 236000, d1_30: 354000, d31_60: 354000, d61_90: 0, d90: 354000 } });
    expect((await aging({ overdue: 'true' })).items.map((x) => x.name)).toEqual(['Parthi Distributor']);
    expect((await aging({ q: 'solo' })).items.map((x) => x.name)).toEqual(['Solo Dealer']);

    // A collection to-do on the customer shows on its row.
    ok(await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Collect ₹10,620 from Parthi Distributor', date: '2026-12-31', type: 'Follow-up', related: { kind: 'customer', id: cd.id } }), 201);
    expect((await aging()).items[0].todos).toBe(1);
  });

  it('ages payables for those who may see purchases, and the network apart', async () => {
    const p = await aging({ side: 'payable' });
    expect(p.items).toEqual([expect.objectContaining({ name: 'Lens Vendor', vendorId: vendor.id, kind: 'vendor', total: 500000, overdue: 500000, oldestDays: 70, limit: 5000000, balance: 500000, buckets: expect.objectContaining({ d61_90: 500000 }) })]);
    expect((await api.get(`${V}/finance/aging`).query({ side: 'payable' }).set(sales.auth)).status).toBe(403);

    const n = await aging({ side: 'network' }, sales);
    expect(n.items).toEqual([expect.objectContaining({ name: 'Mani Dealer', kind: 'dealer', provider: { id: dist.id, name: 'Parthi Distributor' }, total: 472000, overdue: 472000, limit: 1000000, buckets: expect.objectContaining({ d31_60: 472000 }) })]);
    expect(n.items[0].key).toBe(`network:${dist.id}:${d1.id}`);
    expect(link.id).toBeTruthy();
  });

  it('exports the aging as CSV', async () => {
    const r = await api.get(`${V}/finance/aging/export`).query({ side: 'receivable' }).set(org.auth).buffer(true).parse((res, cb) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => cb(null, s)); });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/aging-receivable\.csv/);
    const lines = r.body.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('Customer,Kind,Unpaid bills,Not due,1–30 days,31–60 days,61–90 days,90+ days,Total unpaid,Overdue,Oldest (days past due),Credit limit');
    expect(lines[1]).toBe('Parthi Distributor,distributor,3,0.00,3540.00,3540.00,0.00,3540.00,10620.00,10620.00,100,20000.00');
    expect(lines).toHaveLength(3);
  });

  it('the dashboard: owed both ways, overdue, collections, advances, credit used, settlements, the network apart', async () => {
    const d = await dashboard();
    expect(d.receivable.owed).toBe(1198000);
    expect(d.receivable.aging).toMatchObject({ total: 1298000, overdue: 1062000, overdueParties: 1 });
    expect(d.receivable.aging.buckets.map((b) => b.amount)).toEqual([236000, 354000, 354000, 0, 354000]);
    expect(d.payable).toMatchObject({ owed: 500000, aging: { overdue: 500000 } });
    expect(d.collected).toEqual({ amount: 100000, n: 1 });
    expect(d.paid).toEqual({ amount: 0, n: 0 });
    expect(d.advances).toEqual({ fromCustomers: 0, toVendors: 0 });
    expect(d.credit.given).toMatchObject({ accounts: 3, limited: 1, limit: 2000000, used: 1062000, pct: 53, over: 0, noLimit: 2 });
    expect(d.credit.taken).toMatchObject({ limited: 1, limit: 5000000, used: 500000, pct: 10 });
    expect(d.credit.network).toMatchObject({ limited: 1, limit: 1000000, used: 472000, pct: 47 });
    expect(d.network).toMatchObject({ owed: 472000, accounts: 1, aging: { overdue: 472000 } });
    expect(d.pending).toMatchObject({ creditApprovals: 0, creditRequests: 0, networkRequests: 0, vendorNotes: { amount: 0, n: 0 } });
    expect(d.pending.paymentChecks).toEqual(expect.objectContaining({ n: expect.any(Number) }));
    expect(d.bank).toEqual({ statement: null });

    // Sales staff see billing, not purchases, vendors or payment checks.
    const s = await dashboard(sales);
    expect(s.receivable.owed).toBe(1198000);
    expect(s).toMatchObject({ payable: null, paid: null, bank: null, advances: { toVendors: null }, credit: { taken: null }, pending: { paymentChecks: null, vendorNotes: null } });

    // An empty period collects nothing; a backwards one is refused.
    expect((await dashboard(org, { from: '2026-01-01', to: '2026-01-31' })).collected).toEqual({ amount: 0, n: 0 });
    expect((await api.get(`${V}/finance/dashboard`).query({ from: '2026-02-01', to: '2026-01-01' }).set(org.auth)).status).toBe(422);
  });
});
