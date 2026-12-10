import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
});

describe('expenses: amount with GST included, and who paid', () => {
  let A, org, staff;
  beforeAll(async () => {
    org = await newOrg('ExpenseGst');
    A = as(org);
    staff = await addMember(org, 'sales_executive');
  });

  it('splits a GST-inclusive bill so the total stays exactly what was paid', async () => {
    const cat = (await A.get('/billing/expense-categories')).body.data[0];
    const r = await A.post('/billing/expenses', { category: cat, amount: 1000, gstRate: 18, gstIncluded: true, paidById: staff.id, payee: 'Stationery shop' });
    expect(r.status).toBe(201);
    // ₹1,000 incl. 18% → ₹847.46 + ₹152.54
    expect(r.body.data).toMatchObject({ amount: 84746, total: 100000, gstIncluded: true, cgst: 7627, sgst: 7627, igst: 0 });

    const list = (await A.get('/billing/expenses?from=2000-01-01')).body.data;
    const row = list.find((e) => e.id === r.body.data.id);
    expect(row.paidById).toMatchObject({ id: staff.id });

    // the same total entered without GST included
    const plain = (await A.post('/billing/expenses', { category: cat, amount: 1000, gstRate: 18 })).body.data;
    expect(plain).toMatchObject({ amount: 100000, total: 118000, gstIncluded: false });

    // edit: switching to "included" treats the entered amount as the total
    const ed = (await A.patch(`/billing/expenses/${plain.id}`, { amount: 1180, gstIncluded: true })).body.data;
    expect(ed).toMatchObject({ amount: 100000, total: 118000, gstIncluded: true });
    // no GST rate: "included" means nothing
    const none = (await A.post('/billing/expenses', { category: cat, amount: 500, gstRate: 0, gstIncluded: true })).body.data;
    expect(none).toMatchObject({ amount: 50000, total: 50000, gstIncluded: false });
  });

  it('rejects a payer from another organization', async () => {
    const other = await newOrg('ExpenseGstOther');
    const outsider = await addMember(other, 'sales_executive');
    const cat = (await A.get('/billing/expense-categories')).body.data[0];
    const r = await A.post('/billing/expenses', { category: cat, amount: 100, paidById: outsider.id });
    expect([400, 404]).toContain(r.status);
  });
});
