import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { bucketsOf, resolvePeriod } from '../src/modules/billing-plus/insights.js';

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
});
/** A local (IST) time on a fixed day of the test period. */
const on = (ymd) => `${ymd}T10:00:00+05:30`;
/** `n` days from now (negative = ago), for ages counted up to today. */
const fromNow = (n) => new Date(Date.now() + n * 864e5).toISOString();
const ok = async (req) => {
  const r = await req;
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const PERIOD = '?from=2026-06-01&to=2026-06-10';

describe('period and buckets', () => {
  it('compares a period with the same number of days just before it', () => {
    const p = resolvePeriod({ from: '2026-06-01', to: '2026-06-10' });
    expect(p).toMatchObject({ fromYmd: '2026-06-01', toYmd: '2026-06-10', days: 10, bucket: 'day', prev: { fromYmd: '2026-05-22', toYmd: '2026-05-31' } });
    expect(bucketsOf(p)).toHaveLength(10);
  });

  it('uses weeks for a quarter and months for a year, clipping the edge buckets', () => {
    const q = resolvePeriod({ from: '2026-01-01', to: '2026-03-31' });
    expect(q.bucket).toBe('week');
    const weeks = bucketsOf(q);
    expect(weeks).toHaveLength(13);
    expect(weeks.at(-1)).toMatchObject({ start: '2026-03-26', end: '2026-03-31' });
    const y = resolvePeriod({ from: '2025-04-15', to: '2026-03-31' });
    expect(y.bucket).toBe('month');
    const months = bucketsOf(y);
    expect(months).toHaveLength(12);
    expect(months[0]).toMatchObject({ key: '2025-04', start: '2025-04-15', end: '2025-04-30' });
    expect(months[10]).toMatchObject({ key: '2026-02', start: '2026-02-01', end: '2026-02-28' });
  });

  it('refuses a reversed period and one longer than three years', () => {
    expect(() => resolvePeriod({ from: '2026-06-10', to: '2026-06-01' })).toThrow(/after the end/);
    expect(() => resolvePeriod({ from: '2020-01-01', to: '2026-06-01' })).toThrow(/three years/);
  });
});

describe('billing insights from the books', () => {
  let org, A, c1, c2, cash, bank, cam, cable, install, nvr, v1, v2;

  beforeAll(async () => {
    org = await newOrg('Insights');
    A = as(org);
    await A.patch('/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: 'Insights Pvt Ltd' });
    c1 = await ok(A.post('/customers', { name: 'Kumar Traders', state: 'Tamil Nadu', phone: '9876500011' }));
    c2 = await ok(A.post('/customers', { name: 'Selvi Stores', state: 'Tamil Nadu', phone: '9876500012' }));
    cash = await ok(A.post('/billing/accounts', { name: 'Shop cash', kind: 'cash' }));
    bank = await ok(A.post('/billing/accounts', { name: 'Current account', kind: 'bank' }));
    const product = (b) => ok(A.post('/products', { gstRate: 18, ...b }));
    cam = await product({ name: 'Dome Cam', category: 'Cameras', price: 1000, purchasePrice: 600, trackStock: true, openingStock: 10, lowStockAt: 3 });
    cable = await product({ name: 'Cable Roll', category: 'Cables', price: 500, purchasePrice: 300, trackStock: true, openingStock: 2, lowStockAt: 5 });
    install = await product({ name: 'Install', category: 'Services', price: 300, kind: 'service' });
    nvr = await product({ name: 'Old NVR', category: 'Recorders', price: 4000, purchasePrice: 3000, trackStock: true, openingStock: 0 });
    const line = (p, qty) => ({ productId: p.id, name: p.name, qty, unitPrice: p.price / 100, gstRate: p.gstRate });
    // The ages count up to today, so each due date is set against today after the invoice is made: a due date typed on an invoice is at
    // most 30 days after its date (the 30-day limit on credit), which a June invoice read in another month is not.
    const invoice = async (customer, ymd, items, dueDate) => {
      const made = await ok(A.post('/billing/docs', { type: 'invoice', customerId: customer.id, date: on(ymd), items }));
      if (dueDate) await BillingDoc.updateOne({ tenantId: org.user.tenantId, _id: made.id }, { $set: { dueDate: new Date(dueDate) } });
      return made;
    };

    // This period (1–10 June 2026)
    const a = await invoice(c1, '2026-06-02', [line(cam, 2), line(install, 1)], fromNow(-3)); // 2714
    await invoice(c1, '2026-06-05', [line(cable, 1)], fromNow(5)); // 590
    const c = await invoice(c1, '2026-06-08', [line(cam, 1)], fromNow(-1)); // 1180, paid
    await invoice(c2, '2026-06-06', [line(install, 2)], fromNow(-30)); // 708
    await ok(A.post('/billing/docs', { type: 'credit_note', customerId: c1.id, againstDocId: a.id, issue: true, date: on('2026-06-09'), items: [line(install, 1)] })); // 354
    const dropped = await invoice(c2, '2026-06-07', [line(install, 1)]);
    await ok(A.post(`/billing/docs/${dropped.id}/status`, { status: 'Cancelled' }));
    await ok(A.post('/payments', { docId: a.id, amount: 1000, mode: 'Cash', receivedAt: on('2026-06-03'), accountId: cash.id }));
    await ok(A.post('/payments', { docId: c.id, amount: 1180, mode: 'UPI', receivedAt: on('2026-06-09'), accountId: bank.id }));
    // Previous period (22–31 May 2026)
    const d = await invoice(c2, '2026-05-25', [line(cam, 1)], fromNow(-60)); // 1180, paid
    await ok(A.post('/payments', { docId: d.id, amount: 1180, mode: 'Cash', receivedAt: on('2026-05-26'), accountId: cash.id }));

    v1 = await ok(A.post('/billing/vendors', { name: 'Anna Distributors', state: 'Tamil Nadu' }));
    v2 = await ok(A.post('/billing/vendors', { name: 'Bharat Wholesale', state: 'Tamil Nadu' }));
    const bill = (vendor, ymd, rupees, dueDate) => ok(A.post('/billing/purchases', { vendorId: vendor.id, date: on(ymd), dueDate, items: [{ name: 'Stock lot', qty: 1, unitPrice: rupees, gstRate: 18 }] }));
    await bill(v1, '2026-06-04', 1000, fromNow(-8)); // 1180
    const p2 = await bill(v2, '2026-06-07', 2000, fromNow(2)); // 2360
    await ok(A.post(`/billing/purchases/${p2.id}/payments`, { amount: 1000, mode: 'Bank transfer', paidAt: on('2026-06-08'), accountId: bank.id }));
    const p3 = await bill(v1, '2026-05-28', 500); // 590, previous period, paid
    await ok(A.post(`/billing/purchases/${p3.id}/payments`, { amount: 590, mode: 'Cash', paidAt: on('2026-05-29'), accountId: cash.id }));

    await ok(A.post('/billing/expenses', { category: 'Rent', amount: 5000, date: on('2026-06-01'), mode: 'Bank transfer', accountId: bank.id }));
    await ok(A.post('/billing/expenses', { category: 'Internet & phone', amount: 1000, gstRate: 18, date: on('2026-06-05'), mode: 'Cash', accountId: cash.id }));
    await ok(A.post('/billing/expenses', { category: 'Rent', amount: 4000, date: on('2026-05-25'), mode: 'Bank transfer', accountId: bank.id }));

    await ok(A.post('/billing/account-entries', { kind: 'receipt', accountId: cash.id, amount: 200, date: on('2026-06-02'), party: 'Owner' }));
    await ok(A.post('/billing/account-entries', { kind: 'payment', accountId: bank.id, amount: 300, date: on('2026-06-03'), party: 'Bank charges' }));
    await ok(A.post('/billing/account-entries', { kind: 'contra', accountId: cash.id, toAccountId: bank.id, amount: 100, date: on('2026-06-04') }));
  });

  it('charts sales, purchases and expenses per day against the previous period', async () => {
    const d = await ok(A.get(`/billing/insights${PERIOD}`));
    expect(d).toMatchObject({ from: '2026-06-01', to: '2026-06-10', days: 10, bucket: 'day', previous: { from: '2026-05-22', to: '2026-05-31' } });
    const o = d.overview;
    expect(o.series).toHaveLength(10);
    const day = (k) => o.series.find((s) => s.key === k);
    expect(day('2026-06-02')).toMatchObject({ sales: 271400, prevSales: 0, prevStart: '2026-05-23' });
    expect(day('2026-06-09').sales).toBe(-35400); // the credit note
    expect(day('2026-06-04')).toMatchObject({ prevSales: 118000, purchases: 118000, prevExpenses: 400000 }); // 25 May sits ten days earlier
    expect(day('2026-06-07')).toMatchObject({ purchases: 236000, prevPurchases: 59000 });
    expect(o.totals).toEqual({ sales: 483800, invoices: 4, purchases: 354000, bills: 2, expenses: 618000, entries: 2, net: 483800 - 354000 - 618000 });
    expect(o.previous).toEqual({ sales: 118000, invoices: 1, purchases: 59000, bills: 1, expenses: 400000, entries: 1, net: 118000 - 59000 - 400000 });
    expect(o.change).toMatchObject({ sales: 310, purchases: 500, expenses: 54.5, net: -43.2 });
  });

  it('ages unpaid invoices and bills from their due dates', async () => {
    const d = await ok(A.get(`/billing/insights${PERIOD}`));
    const amounts = (x) => Object.fromEntries(x.buckets.map((b) => [b.key, b.amount]));
    expect(d.receivables).toMatchObject({ total: 136000 + 59000 + 70800, count: 3, parties: 2, overdue: 136000 + 70800, overdueCount: 2, oldestDays: 30 });
    expect(amounts(d.receivables)).toEqual({ notDue: 59000, d1_5: 136000, d6_10: 0, d11_20: 0, d20: 70800 });
    expect(d.payables).toMatchObject({ total: 118000 + 136000, count: 2, parties: 2, overdue: 118000, overdueCount: 1, oldestDays: 8 });
    expect(amounts(d.payables)).toEqual({ notDue: 136000, d1_5: 0, d6_10: 118000, d11_20: 0, d20: 0 });
  });

  it('splits money in and out by mode and by account, leaving out transfers', async () => {
    const { cash: f } = await ok(A.get(`/billing/insights${PERIOD}`));
    expect(f.totals).toEqual({ in: 238000, out: 748000, net: -510000, prevIn: 118000, prevOut: 459000, prevNet: -341000 });
    const mode = Object.fromEntries(f.byMode.map((m) => [m.key, [m.in, m.out, m.prevIn, m.prevOut]]));
    expect(mode).toEqual({ Cash: [100000, 118000, 118000, 59000], UPI: [118000, 0, 0, 0], 'Bank transfer': [0, 600000, 0, 400000], entries: [20000, 30000, 0, 0] });
    const acct = Object.fromEntries(f.byAccount.map((m) => [m.label, [m.kind, m.in, m.out, m.prevIn, m.prevOut]]));
    expect(acct).toEqual({ 'Shop cash': ['cash', 120000, 118000, 118000, 59000], 'Current account': ['bank', 118000, 630000, 0, 400000] });
    expect(f.sources).toEqual({ payments: true, vendorPayments: true, expenses: true, entries: true });
  });

  it('summarises expenses, customers, vendors, products, categories and stock', async () => {
    const d = await ok(A.get(`/billing/insights${PERIOD}`));
    expect(d.expenses).toMatchObject({ total: 618000, previous: 400000, change: 54.5, entries: 2, heads: 2, other: { heads: 0, amount: 0 } });
    expect(d.expenses.top.map((e) => [e.name, e.amount, e.share, e.change])).toEqual([['Rent', 500000, 80.9, 25], ['Internet & phone', 118000, 19.1, null]]);

    expect(d.customers).toMatchObject({ total: 2, new: 0, active: 2, repeat: 1, withDues: 2, dues: 265800 });
    expect(d.customers.top.map((c) => [c.name, c.amount, c.invoices, c.share])).toEqual([['Kumar Traders', 413000, 3, 85.4], ['Selvi Stores', 70800, 1, 14.6]]);

    expect(d.vendors).toMatchObject({ total: 2, active: 2, withDues: 2, dues: 254000 });
    expect(d.vendors.top.map((v) => [v.id, v.amount, v.bills, v.share])).toEqual([[v2.id, 236000, 1, 66.7], [v1.id, 118000, 1, 33.3]]);

    expect(d.products).toMatchObject({ active: 4, sold: 3, units: 6, amount: 410000 });
    expect(d.products.top.map((p) => [p.id, p.units, p.amount, p.orders])).toEqual([[cam.id, 3, 300000, 2], [install.id, 2, 60000, 2], [cable.id, 1, 50000, 1]]);

    expect(d.categories).toMatchObject({ active: 4, sold: 3, revenue: 410000, topShare: 73.2, average: 136667 });
    expect(d.categories.rows.map((c) => [c.name, c.revenue, c.units, c.orders])).toEqual([['Cameras', 300000, 3, 2], ['Services', 60000, 2, 2], ['Cables', 50000, 1, 1]]);

    expect(d.inventory).toEqual({ tracked: 3, out: 1, low: 1, healthy: 1, value: 6 * 60000 + 1 * 30000 });
    expect(nvr.id).toBeTruthy();
  });

  it('keeps the earlier summary figures: invoiced, received and month by month', async () => {
    const d = await ok(A.get(`/billing/insights${PERIOD}`));
    expect(d.totals).toEqual({ sales: 519200, invoices: 4, received: 218000, purchases: 354000, expenses: 618000 });
    expect(d.collectionEfficiency).toBe(42);
    expect(d.series).toEqual([{ month: '2026-06', sales: 483800, received: 218000, purchases: 354000, expenses: 618000 }]);
    const year = await ok(A.get('/billing/insights'));
    expect(year.bucket).toBe('month');
    expect(year.series).toHaveLength(12);
  });

  it('leaves out what the person may not see', async () => {
    const seller = await addMember(org, 'sales_executive');
    const d = await ok(as(seller).get(`/billing/insights${PERIOD}`));
    expect(d.show).toMatchObject({ purchases: false, expenses: false, accounts: false, vendors: false, categories: true, inventory: true }); // sales executives may see stock
    expect(d.payables).toBeNull();
    expect(d.vendors).toBeNull();
    expect(d.expenses).toBeNull();
    expect(d.inventory).toMatchObject({ tracked: 3, out: 1, low: 1 });
    expect(d.cash.byAccount).toBeNull();
    expect(d.cash.sources).toEqual({ payments: true, vendorPayments: false, expenses: false, entries: false });
    expect(d.cash.totals).toMatchObject({ in: 218000, out: 0 });
    expect(d.overview.totals).toEqual({ sales: 483800, invoices: 4, net: null });
    expect(d.overview.series[0]).not.toHaveProperty('purchases');
    expect(d.overview.series[0]).not.toHaveProperty('expenses');
    expect(d.totals).toMatchObject({ purchases: 0, expenses: 0 });

    const tech = await addMember(org, 'technician');
    expect((await as(tech).get(`/billing/insights${PERIOD}`)).status).toBe(403);
  });

  it('shows another organization none of these books', async () => {
    const B = as(await newOrg('Elsewhere'));
    const d = await ok(B.get(`/billing/insights${PERIOD}`));
    expect(d.overview.totals).toMatchObject({ sales: 0, purchases: 0, expenses: 0 });
    expect(d.receivables.total).toBe(0);
    expect(d.cash.totals).toMatchObject({ in: 0, out: 0 });
    expect(d.customers).toMatchObject({ total: 0, active: 0, top: [] });
    expect(d.products.top).toEqual([]);
  });

  it('rejects a bad period', async () => {
    expect((await A.get('/billing/insights?from=2026-06-10&to=2026-06-01')).status).toBe(400);
    expect((await A.get('/billing/insights?from=2020-01-01&to=2026-06-01')).status).toBe(400);
    expect((await A.get('/billing/insights?from=yesterday')).status).toBe(422);
  });
});
