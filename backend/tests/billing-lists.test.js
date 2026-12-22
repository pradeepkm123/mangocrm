import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const V1 = '/api/v1';
const as = (who, branch) => {
  const h = (req) => (branch ? req.set(who.auth).set('X-Branch', branch) : req.set(who.auth));
  return {
    get: (p) => h(api.get(V1 + p)),
    post: (p, b = {}) => h(api.post(V1 + p)).send(b),
  };
};
const DAY = 864e5;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const line = (rupees, name = 'Camera') => ({ name, qty: 1, unitPrice: rupees, gstRate: 0 });

describe('document lists: status tabs, filters, sorting and totals', () => {
  let org, A, kavya, arun, docs;
  const list = async (q) => {
    const r = await A.get(`/billing/docs?${new URLSearchParams({ summary: 'true', limit: '50', ...q })}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const numbers = (body) => body.data.map((d) => d.number).sort();

  beforeAll(async () => {
    org = await newOrg('Lists');
    A = as(org);
    kavya = (await A.post('/customers', { name: 'Kavya Stores', phone: '9876500011' })).body.data;
    arun = (await A.post('/customers', { name: 'Arun Traders', phone: '9876500022' })).body.data;
    const inv = async (body) => {
      const r = await A.post('/billing/docs', { type: 'invoice', customerId: kavya.id, saveAs: 'final', ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data;
    };
    // GST 0 and round numbers keep the totals easy to check (amounts in rupees).
    docs = {
      unpaid: await inv({ items: [line(1000)], dueDate: new Date(Date.now() + 10 * DAY).toISOString() }),
      overdue: await inv({ items: [line(2000)], date: ago(40), dueDate: ago(10) }),
      partial: await inv({ customerId: arun.id, items: [line(3000)] }),
      paid: await inv({ customerId: arun.id, items: [line(4000)] }),
      cancelled: await inv({ items: [line(5000)] }),
      draft: await inv({ items: [line(6000)], saveAs: 'draft' }),
    };
    expect((await A.post('/payments', { docId: docs.partial.id, amount: 1000, mode: 'Cash' })).status).toBe(201);
    expect((await A.post('/payments', { docId: docs.paid.id, amount: 4000, mode: 'UPI' })).status).toBe(201);
    expect((await A.post(`/billing/docs/${docs.cancelled.id}/status`, { status: 'Cancelled' })).status).toBe(200);
    // Delivery details: a vehicle = by transport; received with no vehicle or driver = collected.
    expect((await A.post(`/billing/docs/${docs.paid.id}/delivery`, { vehicle: 'TN 09 AB 1234', driver: 'Murugan' })).status).toBe(200);
    expect((await A.post(`/billing/docs/${docs.partial.id}/delivery`, { deliveredTo: 'Arun (at the counter)', deliveredAt: ago(0) })).status).toBe(200);
  });

  it('counts every invoice tab over the same filters and filters by tab', async () => {
    const all = await list({ type: 'invoice' });
    expect(all.meta.tabs).toEqual({ all: 6, unpaid: 2, partial: 1, paid: 1, overdue: 1, cancelled: 1, drafts: 1 });
    expect(all.meta.total).toBe(6);
    const overdue = await list({ type: 'invoice', tab: 'overdue' });
    expect(numbers(overdue)).toEqual([docs.overdue.number]);
    expect(overdue.meta.tabs.all).toBe(6); // the counts ignore the tab itself
    expect(numbers(await list({ type: 'invoice', tab: 'unpaid' }))).toEqual([docs.unpaid.number, docs.overdue.number].sort());
    expect(numbers(await list({ type: 'invoice', tab: 'drafts' }))).toEqual([docs.draft.number]);
    // Search narrows the counts too.
    const arunOnly = await list({ type: 'invoice', q: 'Arun' });
    expect(arunOnly.meta.tabs).toMatchObject({ all: 2, partial: 1, paid: 1, unpaid: 0, overdue: 0 });
  });

  it('sums the invoices in view: total without cancelled, received and due', async () => {
    const all = await list({ type: 'invoice' });
    // ₹1,000 + 2,000 + 3,000 + 4,000 in paise; the cancelled ₹5,000 and the ₹6,000 draft count nowhere.
    expect(all.meta.sums).toEqual({ total: 1000000, received: 500000, due: 500000 }); // due: 1,000 + 2,000 + 2,000 left on the partial
    expect((await list({ type: 'invoice', tab: 'paid' })).meta.sums).toEqual({ total: 400000, received: 400000, due: 0 });
    // On their own tab, cancelled documents and drafts show their value.
    expect((await list({ type: 'invoice', tab: 'cancelled' })).meta.sums.total).toBe(500000);
    expect((await list({ type: 'invoice', tab: 'drafts' })).meta.sums).toEqual({ total: 600000, received: 0, due: 0 });
  });

  it('filters by amount, bill number, customer and delivery', async () => {
    expect(numbers(await list({ type: 'invoice', amountMin: '2000', amountMax: '3000' }))).toEqual([docs.overdue.number, docs.partial.number].sort());
    expect(numbers(await list({ type: 'invoice', number: docs.paid.number }))).toEqual([docs.paid.number]);
    expect(numbers(await list({ type: 'invoice', customer: '9876500022' }))).toEqual([docs.partial.number, docs.paid.number].sort());
    expect(numbers(await list({ type: 'invoice', delivery: 'transport' }))).toEqual([docs.paid.number]);
    expect(numbers(await list({ type: 'invoice', delivery: 'collected' }))).toEqual([docs.partial.number]);
    expect((await list({ type: 'invoice', delivery: 'none' })).meta.total).toBe(4);
    const r = await A.get('/billing/docs?type=invoice&delivery=boat');
    expect(r.status).toBe(400);
    expect((await A.get('/billing/docs?type=invoice&amountMin=abc')).status).toBe(400);
    expect((await A.get('/billing/docs?type=invoice&tab=lost')).status).toBe(400); // invoices have no Lost tab
  });

  it('sorts by amount, customer and number, and names who made each document', async () => {
    const asc = await list({ type: 'invoice', sort: 'amount' });
    expect(asc.data.map((d) => d.totals.grandTotal)).toEqual([100000, 200000, 300000, 400000, 500000, 600000]);
    const desc = await list({ type: 'invoice', sort: '-amount' });
    expect(desc.data[0].totals.grandTotal).toBe(600000);
    const byCustomer = await list({ type: 'invoice', sort: 'customer' });
    expect(byCustomer.data[0].customerSnapshot.name).toBe('Arun Traders');
    const byNumber = await list({ type: 'invoice', sort: '-number' });
    expect(byNumber.data.map((d) => d.number)).toEqual([...byNumber.data.map((d) => d.number)].sort().reverse());
    expect(asc.data[0].createdByName).toBe(org.user.name);
    // Without summary=true the list stays as before: no extra work for other callers.
    const plain = (await A.get('/billing/docs?type=invoice')).body;
    expect(plain.meta.tabs).toBeUndefined();
  });

  it('maps quotation statuses to Open, Closed and Lost, and totals the closed ones', async () => {
    const q = async (rupees, saveAs = 'final') => (await A.post('/billing/docs', { type: 'quotation', customerId: kavya.id, items: [line(rupees)], saveAs })).body.data;
    const open = await q(100);
    const approved = await q(200);
    const rejected = await q(300);
    const converted = await q(400);
    await q(500, 'draft');
    const cancelled = await q(600);
    expect((await A.post(`/billing/docs/${approved.id}/status`, { status: 'Approved' })).status).toBe(200);
    expect((await A.post(`/billing/docs/${rejected.id}/status`, { status: 'Rejected' })).status).toBe(200);
    expect((await A.post(`/billing/docs/${converted.id}/convert`, { to: 'proforma' })).status).toBe(201);
    expect((await A.post(`/billing/docs/${cancelled.id}/status`, { status: 'Cancelled' })).status).toBe(200);
    const all = await list({ type: 'quotation' });
    expect(all.meta.tabs).toEqual({ all: 6, open: 1, closed: 2, lost: 1, cancelled: 1, drafts: 1 });
    expect(all.meta.sums).toEqual({ total: 100000, closed: 60000 }); // 100+200+300+400 (not the draft or the cancelled one), closed 200+400
    expect(numbers(await list({ type: 'quotation', tab: 'open' }))).toEqual([open.number]);
    expect(numbers(await list({ type: 'quotation', tab: 'lost' }))).toEqual([rejected.number]);
    // The proforma made from it: its own list, with no Lost tab.
    const pf = await list({ type: 'proforma' });
    expect(pf.meta.tabs).toEqual({ all: 1, open: 0, closed: 0, cancelled: 0, drafts: 1 }); // a conversion starts as a draft
  });

  it('exports what the list shows', async () => {
    const csv = await A.get('/billing/export?type=invoice&tab=paid');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(docs.paid.number);
    expect(csv.text).not.toContain(docs.unpaid.number);
  });

  it('keeps the counts and totals to the viewed branch and the organization', async () => {
    const b = (await A.post('/branches', { name: 'Madurai' })).body.data.id;
    const other = (await A.post('/branches', { name: 'Trichy' })).body.data.id;
    const inB = await as(org, b).post('/billing/docs', { type: 'invoice', customerId: kavya.id, items: [line(700)], saveAs: 'final' });
    expect(inB.status).toBe(201);
    // The six invoices made before there were branches have no branch: they show under All branches only.
    const fromOther = (await as(org, other).get('/billing/docs?type=invoice&summary=true&limit=50')).body;
    expect(fromOther.meta.tabs.all).toBe(0);
    expect(fromOther.data.map((d) => d.number)).not.toContain(inB.body.data.number);
    const fromB = (await as(org, b).get('/billing/docs?type=invoice&summary=true&limit=50')).body;
    expect(fromB.meta.tabs.all).toBe(1);
    expect(fromB.meta.sums.total).toBe(70000);
    const all = (await A.get('/billing/docs?type=invoice&summary=true&limit=50')).body;
    expect(all.meta.tabs.all).toBe(7);
    expect(all.meta.sums.total).toBe(1000000 + 70000);
    // Another organization sees none of it.
    const stranger = as(await newOrg('Stranger'));
    expect((await stranger.get('/billing/docs?type=invoice&summary=true')).body.meta.tabs.all).toBe(0);
  });
});

describe('purchase list: status tabs, filters, sorting and totals', () => {
  let org, A, vendor, other, bills;
  const list = async (q) => {
    const r = await A.get(`/billing/purchases?${new URLSearchParams({ summary: 'true', limit: '50', ...q })}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const numbers = (body) => body.data.map((d) => d.number).sort();

  beforeAll(async () => {
    org = await newOrg('Buys');
    A = as(org);
    vendor = (await A.post('/billing/vendors', { name: 'Sri Ganesh Distributors', phone: '9840011223' })).body.data;
    other = (await A.post('/billing/vendors', { name: 'Coastal Cables', phone: '9840099887' })).body.data;
    const buy = async (body) => {
      const r = await A.post('/billing/purchases', { vendorId: vendor.id, ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data;
    };
    bills = {
      unpaid: await buy({ billNo: 'SG-101', items: [line(1000, 'Cable')], dueDate: new Date(Date.now() + 5 * DAY).toISOString() }),
      overdue: await buy({ billNo: 'SG-102', items: [line(2000, 'Cable')], date: ago(30), dueDate: ago(3) }),
      partial: await buy({ vendorId: other.id, billNo: 'CC-7', items: [line(3000, 'Rack')] }),
      paid: await buy({ vendorId: other.id, billNo: 'CC-8', items: [line(4000, 'Rack')] }),
      cancelled: await buy({ billNo: 'SG-103', items: [line(5000, 'Cable')] }),
    };
    expect((await A.post(`/billing/purchases/${bills.partial.id}/payments`, { amount: 1000, mode: 'Cash' })).status).toBe(201);
    expect((await A.post(`/billing/purchases/${bills.paid.id}/payments`, { amount: 4000, mode: 'Cash' })).status).toBe(201);
    expect((await A.post(`/billing/purchases/${bills.cancelled.id}/cancel`)).status).toBe(200);
  });

  it('counts the tabs, filters by tab and sums total, paid and due', async () => {
    const all = await list({});
    expect(all.meta.tabs).toEqual({ all: 5, unpaid: 2, partial: 1, paid: 1, overdue: 1, cancelled: 1 });
    expect(all.meta.sums).toEqual({ total: 1000000, paid: 500000, due: 500000 });
    expect(numbers(await list({ tab: 'overdue' }))).toEqual([bills.overdue.number]);
    const cc = await list({ vendor: 'coastal' });
    expect(cc.meta.tabs).toMatchObject({ all: 2, partial: 1, paid: 1, unpaid: 0 });
    expect((await A.get('/billing/purchases?tab=drafts')).status).toBe(422); // purchases have no drafts
  });

  it('filters by amount and bill number (ours or the vendor’s), sorts and names who recorded it', async () => {
    expect(numbers(await list({ amountMin: '2500', amountMax: '4000' }))).toEqual([bills.partial.number, bills.paid.number].sort());
    expect(numbers(await list({ number: 'cc-8' }))).toEqual([bills.paid.number]);
    expect(numbers(await list({ q: '9840011223' }))).toEqual([bills.unpaid.number, bills.overdue.number, bills.cancelled.number].sort());
    const asc = await list({ sort: 'amount' });
    expect(asc.data.map((p) => p.totals.grandTotal)).toEqual([100000, 200000, 300000, 400000, 500000]);
    expect((await list({ sort: 'vendor' })).data[0].vendorSnapshot.name).toBe('Coastal Cables');
    expect(asc.data[0].createdByName).toBe(org.user.name);
    expect((await A.get('/billing/purchases?sort=price')).status).toBe(422);
  });

  it('needs purchases.view', async () => {
    const lead = await addMember(org, 'team_leader'); // billing.view but not purchases.view
    expect((await api.get(`${V1}/billing/purchases?summary=true`).set(lead.auth)).status).toBe(403);
    expect((await api.get(`${V1}/billing/docs?type=invoice&summary=true`).set(lead.auth)).status).toBe(200);
  });
});
