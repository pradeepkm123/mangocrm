import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
});

describe('Money timeline (Payments → Accounts & timeline)', () => {
  let org, A, buyer, cash, bank, early, sale, supplier;
  const timeline = async (who, query = '') => {
    const r = await who.get(`/billing/timeline${query}`);
    expect(r.status).toBe(200);
    return r.body;
  };

  beforeAll(async () => {
    org = await newOrg('Money');
    A = as(org);
    buyer = (await A.post('/customers', { name: 'Timeline Buyer', phone: `9${String(Date.now()).slice(-9)}` })).body.data;
    // Recorded before any account exists, so it is not filed under one.
    early = (await A.post('/payments', { customerId: buyer.id, amount: 700, mode: 'UPI', reference: 'UTR-EARLY' })).body.data;
    cash = (await A.post('/billing/accounts', { name: 'Cash in hand', kind: 'cash', openingBalance: 1000 })).body.data;
    bank = (await A.post('/billing/accounts', { name: 'Current account', kind: 'bank', openingBalance: 5000 })).body.data;
    sale = (await A.post('/payments', { customerId: buyer.id, amount: 1500, mode: 'Cash', reference: 'RCPT-1' })).body.data;
    supplier = (await A.post('/billing/vendors', { name: 'Timeline Supplier' })).body.data;
    expect((await A.post('/billing/vendor-payments', { vendorId: supplier.id, amount: 400, mode: 'Bank transfer', accountId: bank.id })).status).toBe(201);
    expect((await A.post('/billing/expenses', { category: 'Rent', amount: 1000, mode: 'Cash' })).status).toBe(201);
    expect((await A.post('/billing/account-entries', { kind: 'receipt', accountId: bank.id, amount: 2000, party: 'Owner capital' })).status).toBe(201);
    expect((await A.post('/billing/account-entries', { kind: 'payment', accountId: cash.id, amount: 300, party: 'Tea and snacks' })).status).toBe(201);
    expect((await A.post('/billing/account-entries', { kind: 'contra', accountId: cash.id, toAccountId: bank.id, amount: 500, note: 'Deposit' })).status).toBe(201);
  });

  it('lists every rupee in and out, newest first, and does not count transfers as received or paid', async () => {
    expect(early.accountId).toBeNull();
    expect(sale.accountId).toBe(cash.id);
    const r = await timeline(A);
    expect(r.meta.total).toBe(7);
    expect(r.meta.totals).toEqual({
      in: 420000, out: 170000, net: 250000, n: 6,
      transfers: { n: 1, amount: 50000 },
      customerPayments: { n: 2, amount: 220000 },
    });
    expect(r.meta.kinds).toEqual(['payment', 'vendor_payment', 'expense', 'entry']);
    const dates = r.data.map((x) => new Date(x.date).getTime());
    expect([...dates].sort((a, b) => b - a)).toEqual(dates);

    const paid = r.data.find((x) => x.id === sale.id);
    expect(paid).toMatchObject({ source: 'payment', dir: 'in', amount: 150000, mode: 'Cash', reference: 'RCPT-1', account: { id: cash.id, name: 'Cash in hand', kind: 'cash' } });
    expect(paid.party).toMatchObject({ kind: 'customer', id: buyer.id, name: 'Timeline Buyer' });
    expect(paid.by?.name).toBeTruthy();
    expect(r.data.find((x) => x.id === early.id).account).toBeNull();
    const move = r.data.find((x) => x.dir === 'transfer');
    expect(move).toMatchObject({ source: 'entry', entryKind: 'contra', amount: 50000, account: { id: cash.id }, toAccount: { id: bank.id }, note: 'Deposit' });
    expect(r.data.find((x) => x.source === 'vendor_payment')).toMatchObject({ dir: 'out', party: { kind: 'vendor', name: 'Timeline Supplier' }, account: { id: bank.id } });
    expect(r.data.find((x) => x.source === 'expense')).toMatchObject({ dir: 'out', amount: 100000, links: [{ kind: 'expense', label: 'Rent' }], account: { id: cash.id } });
  });

  it('filters by account (or no account), by direction and by period', async () => {
    const c = await timeline(A, `?accountId=${cash.id}`);
    expect(c.meta.total).toBe(4); // sale, rent, tea, transfer out
    expect(c.meta.totals).toMatchObject({ in: 150000, out: 130000, transfers: { n: 1, amount: 50000 } });
    const b = await timeline(A, `?accountId=${bank.id}`);
    expect(b.data.map((x) => x.source).sort()).toEqual(['entry', 'entry', 'vendor_payment']);
    const none = await timeline(A, '?accountId=none');
    expect(none.data.map((x) => x.id)).toEqual([early.id]);
    expect(none.meta.totals).toMatchObject({ in: 70000, out: 0, n: 1 });

    const ins = await timeline(A, '?dir=in');
    expect(ins.meta.total).toBe(3);
    expect(ins.data.every((x) => x.dir === 'in')).toBe(true);
    expect(ins.meta.totals).toMatchObject({ in: 420000, out: 0, transfers: { n: 0 } });
    const outs = await timeline(A, '?dir=out');
    expect(outs.data.map((x) => x.amount).sort((x, y) => x - y)).toEqual([30000, 40000, 100000]);

    const old = await timeline(A, '?from=2020-01-01&to=2020-01-31');
    expect(old.meta).toMatchObject({ total: 0, from: '2020-01-01', to: '2020-01-31', totals: { in: 0, out: 0 } });
    const page = await timeline(A, '?limit=2&page=2');
    expect(page.data).toHaveLength(2);
    expect(page.meta).toMatchObject({ total: 7, page: 2, pages: 4 });
  });

  it('searches party names, references, categories and exact amounts', async () => {
    const ids = async (text) => (await timeline(A, `?q=${encodeURIComponent(text)}`)).data.map((x) => x.source + ':' + x.amount);
    expect(await ids('timeline supplier')).toEqual(['vendor_payment:40000']);
    expect(await ids('RCPT-1')).toEqual(['payment:150000']);
    expect(await ids('₹1,500')).toEqual(['payment:150000']);
    expect(await ids('Rent')).toEqual(['expense:100000']);
    expect(await ids('Tea')).toEqual(['entry:30000']);
    expect((await ids('Timeline Buyer')).sort()).toEqual(['payment:150000', 'payment:70000']);
    expect(await ids('no such thing')).toEqual([]);
  });

  it('shows each kind only to people allowed to see it', async () => {
    const desk = as(await addMember(org, 'support_executive')); // payments.view only
    const r = await timeline(desk);
    expect(r.meta.kinds).toEqual(['payment']);
    expect(r.data.every((x) => x.source === 'payment')).toBe(true);
    expect(r.meta.totals).toMatchObject({ in: 220000, out: 0, transfers: { n: 0, amount: 0 } });
    expect((await desk.get('/billing/accounts')).status).toBe(403);
    const sales = as(await addMember(org, 'sales_executive')); // none of payments / accounts / purchases / expenses
    expect((await sales.get('/billing/timeline')).status).toBe(403);
    expect((await sales.get('/billing/timeline/export')).status).toBe(403);
    // Filing needs payments.create or accounts.manage.
    expect((await desk.patch(`/billing/timeline/payment/${early.id}/account`, { accountId: bank.id })).status).toBe(403);
  });

  it('rejects bad filters', async () => {
    expect((await A.get('/billing/timeline?dir=sideways')).status).toBe(422);
    expect((await A.get('/billing/timeline?accountId=abc')).status).toBe(422);
    expect((await A.get('/billing/timeline?from=2026-02-10&to=2026-02-01')).status).toBe(400);
  });

  it('exports the filtered list as CSV', async () => {
    const r = await A.get('/billing/timeline/export?dir=in');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    const lines = r.text.replace(/^\s*/, '').split('\r\n'); // drops the UTF-8 BOM Excel needs
    expect(lines[0]).toBe('Date,Time,Direction,Amount,Mode,Linked,Party,Reference,Note,Account,To account,By');
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).every((l) => l.includes(',Received,'))).toBe(true);
    expect(r.text).toContain('1500.00');
    expect(lines.find((l) => l.includes('UTR-EARLY'))).toContain('No account chosen');
  });

  it('files a payment saved without an account, once, into an active account of the same business', async () => {
    const before = (await A.get('/billing/accounts')).body.data;
    expect(before.unassigned).toEqual({ amount: 70000, n: 1, out: 0, nOut: 0 });
    const bankBefore = before.accounts.find((a) => a.id === bank.id).balance;

    expect((await A.patch(`/billing/timeline/payment/${early.id}/account`, { accountId: 'nope' })).status).toBe(422);
    expect((await A.patch(`/billing/timeline/invoice/${early.id}/account`, { accountId: bank.id })).status).toBe(404);
    const other = await newOrg('Other');
    const foreign = (await as(other).post('/billing/accounts', { name: 'Elsewhere', kind: 'bank' })).body.data;
    expect((await A.patch(`/billing/timeline/payment/${early.id}/account`, { accountId: foreign.id })).status).toBe(400);
    expect((await as(other).patch(`/billing/timeline/payment/${early.id}/account`, { accountId: foreign.id })).status).toBe(404);

    const r = await A.patch(`/billing/timeline/payment/${early.id}/account`, { accountId: bank.id });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: early.id, source: 'payment', account: { id: bank.id, name: 'Current account' } });
    expect((await A.patch(`/billing/timeline/payment/${early.id}/account`, { accountId: cash.id })).status).toBe(409);

    const after = (await A.get('/billing/accounts')).body.data;
    expect(after.unassigned).toMatchObject({ amount: 0, n: 0 });
    expect(after.accounts.find((a) => a.id === bank.id).balance).toBe(bankBefore + 70000);
    expect((await timeline(A, '?accountId=none')).meta.total).toBe(0);
    const log = (await A.get('/audit-logs?limit=5')).body.data;
    expect(log.some((e) => e.action === 'account.file' && /Filed a payment received of ₹700 under Current account/.test(e.summary))).toBe(true);
  });
});
