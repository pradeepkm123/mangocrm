import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg } from './helpers.js';

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
});
const line = { name: 'Site survey', qty: 1, unitPrice: 1000, gstRate: 18 };

describe('Billing Desk overview: quotations won this month', () => {
  let A, cust;
  beforeAll(async () => {
    const org = await newOrg('DeskQuotes');
    A = as(org);
    await A.patch('/settings/organization', { state: 'Tamil Nadu' });
    cust = (await A.post('/customers', { name: 'Quote Buyer', state: 'Tamil Nadu' })).body.data;
  });

  it('counts won (approved or converted), lost and open quotations with the amount quoted', async () => {
    const before = (await A.get('/billing/overview')).body.data.quotes;
    expect(before).toMatchObject({ n: 0, won: 0, quoted: 0 });
    const mk = async () => (await A.post('/billing/docs', { type: 'quotation', customerId: cust.id, items: [line] })).body.data;
    const q1 = await mk(), q2 = await mk(), q3 = await mk(), q4 = await mk();
    await mk(); // still a draft: open
    await A.post(`/billing/docs/${q1.id}/status`, { status: 'Approved' });
    await A.post(`/billing/docs/${q2.id}/status`, { status: 'Approved' });
    expect((await A.post(`/billing/docs/${q2.id}/convert`, { to: 'invoice' })).status).toBe(201);
    await A.post(`/billing/docs/${q3.id}/status`, { status: 'Rejected' });
    await A.post(`/billing/docs/${q4.id}/status`, { status: 'Cancelled' }); // not counted at all
    const o = (await A.get('/billing/overview')).body.data.quotes;
    expect(o).toMatchObject({ n: 4, won: 2, lost: 1, open: 1, quoted: 4 * 118000, wonAmount: 2 * 118000 });
  });
});

describe('customer shipping address', () => {
  it('is saved on the customer and copied onto their documents', async () => {
    const org = await newOrg('DeskShip');
    const A = as(org);
    const c = (await A.post('/customers', { name: 'Ship Buyer', address: '12 Office Road, Chennai', shippingAddress: 'Godown 4, SIDCO Estate, Ambattur' })).body.data;
    expect(c.shippingAddress).toBe('Godown 4, SIDCO Estate, Ambattur');
    const d = (await A.post('/billing/docs', { type: 'challan', customerId: c.id, items: [line] })).body.data;
    expect(d.customerSnapshot).toMatchObject({ address: '12 Office Road, Chennai', shippingAddress: 'Godown 4, SIDCO Estate, Ambattur' });
    const pdf = await api.get(`${V1}/billing/docs/${d.id}/pdf`).set(org.auth);
    expect(pdf.status).toBe(200);
    // clearing it (same as billing) works too
    const cleared = (await A.patch(`/customers/${c.id}`, { shippingAddress: '' })).body.data;
    expect(cleared.shippingAddress || '').toBe('');
  });
});
