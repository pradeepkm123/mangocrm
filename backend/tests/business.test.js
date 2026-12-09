import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { computeTotals } from '../src/utils/money.js';
import { fyLabel } from '../src/services/billing.service.js';
import { parseCsv, toCsv } from '../src/services/helpers.js';

useTestApp();

describe('money and GST calculations', () => {
  it('splits intra-state tax into CGST + SGST and rounds the total', () => {
    const { totals, lines } = computeTotals([{ qty: 3, unitPrice: 33333, discountPct: 10, gstRate: 18 }]);
    expect(lines[0].amount).toBe(99999);
    expect(lines[0].discount).toBe(10000);
    expect(lines[0].taxable).toBe(89999);
    expect(lines[0].cgst + lines[0].sgst).toBe(16200);
    expect(totals.igst).toBe(0);
    expect(totals.grandTotal % 100).toBe(0);
    expect(totals.grandTotal - totals.roundOff).toBe(89999 + 16200);
  });
  it('uses IGST for inter-state supply', () => {
    const { totals } = computeTotals([{ qty: 1, unitPrice: 10000, gstRate: 18 }], { interState: true });
    expect(totals).toMatchObject({ cgst: 0, sgst: 0, igst: 1800, grandTotal: 11800 });
  });
  it('labels Indian financial years', () => {
    expect(fyLabel(new Date('2026-03-31T10:00:00Z'))).toBe('2025-26');
    expect(fyLabel(new Date('2026-04-01T10:00:00Z'))).toBe('2026-27');
  });
  it('CSV round-trips quotes and neutralises formulas', () => {
    const csv = toCsv([{ a: 'Hello, "World"', b: '=SUM(A1)' }], [{ label: 'A', get: (r) => r.a }, { label: 'B', get: (r) => r.b }]);
    expect(csv).toContain(`"Hello, ""World"""`);
    expect(csv).toContain(`'=SUM(A1)`);
    expect(parseCsv('Name,Phone\r\n"Doe, J",123\n')).toEqual([{ name: 'Doe, J', phone: '123' }]);
  });
});

describe('lead lifecycle', () => {
  let org;
  beforeAll(async () => { org = await newOrg('Leads'); });

  it('creates leads with sequential numbers and detects duplicates', async () => {
    const a = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Asha', phone: '9123456780', value: 125000.5 });
    expect(a.status).toBe(201);
    expect(a.body.data.value).toBe(12500050); // rupees in, paise stored
    const b = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Bala' });
    expect(b.body.data.leadNo).toBe(a.body.data.leadNo + 1);
    const dup = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Asha again', phone: '9123456780' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.duplicates).toHaveLength(1);
    const forced = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Asha again', phone: '9123456780', allowDuplicate: true });
    expect(forced.status).toBe(201);
  });

  it('records stage transitions and requires a lost reason', async () => {
    const l = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Stage' })).body.data;
    const s = await api.post(`/api/v1/leads/${l.id}/stage`).set(org.auth).send({ stage: 'Site Visit' });
    expect(s.body.data.stage).toBe('Site Visit');
    expect(s.body.data.history.at(-1)).toMatchObject({ from: 'New Enquiry', to: 'Site Visit' });
    expect((await api.post(`/api/v1/leads/${l.id}/stage`).set(org.auth).send({ stage: 'Closed Lost' })).status).toBe(400);
    expect((await api.post(`/api/v1/leads/${l.id}/stage`).set(org.auth).send({ stage: 'Closed Lost', lostReason: 'Budget' })).status).toBe(200);
  });

  it('serialises notes with an id', async () => {
    const l = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Noted' })).body.data;
    const r = await api.post(`/api/v1/leads/${l.id}/notes`).set(org.auth).send({ text: 'Called, will revert' });
    expect(r.status).toBeLessThan(300);
    const lead = (await api.get(`/api/v1/leads/${l.id}`).set(org.auth)).body.data;
    expect(lead.notes.at(-1)).toMatchObject({ text: 'Called, will revert' });
    expect(lead.notes.at(-1).id).toMatch(/^[a-f0-9]{24}$/);
    expect(lead.notes.at(-1)._id).toBeUndefined();
  });

  it('converts a lead to a customer exactly once', async () => {
    const l = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Convert', lastName: 'Me', phone: '9988776655', value: 5000 })).body.data;
    const c = await api.post(`/api/v1/leads/${l.id}/convert`).set(org.auth).send({ createService: true, issueType: 'Installation' });
    expect(c.status).toBe(200);
    expect(c.body.data.customer.name).toBe('Convert Me');
    expect(c.body.data.service.ticketNo).toBeGreaterThan(0);
    expect(c.body.data.lead.stage).toBe('Closed Won');
    expect((await api.post(`/api/v1/leads/${l.id}/convert`).set(org.auth).send({})).status).toBe(409);
    const history = await api.get(`/api/v1/leads/${l.id}`).set(org.auth);
    expect(history.body.data.history.length).toBeGreaterThanOrEqual(2); // original history retained
  });

  it('imports CSV (skipping duplicates and invalid rows) and exports it', async () => {
    const csv = 'Name,Phone,Email,Source,Value\nRavi Kumar,9000011111,ravi@example.com,Website,1000\nNo Phone Person,,,Referral,\n,9000022222,,,\nDup Person,9000011111,,,\nBad Email,9000033333,not-an-email,,\n';
    const r = await api.post('/api/v1/leads/import').set(org.auth).attach('file', Buffer.from(csv), { filename: 'leads.csv', contentType: 'text/csv' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ created: 2, duplicates: 1, invalid: 2 });
    const ex = await api.get('/api/v1/leads/export').set(org.auth);
    expect(ex.headers['content-type']).toContain('text/csv');
    expect(ex.text).toContain('Ravi');
  });

  it('rejects malformed input with field errors', async () => {
    const r = await api.post('/api/v1/leads').set(org.auth).send({ firstName: '', email: 'nope', stage: 'Bogus' });
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.error.details.fieldErrors)).toEqual(expect.arrayContaining(['firstName', 'email', 'stage']));
    expect((await api.get('/api/v1/leads/not-an-id').set(org.auth)).status).toBe(404);
  });
});

describe('service desk workflow', () => {
  let org, tech;
  beforeAll(async () => { org = await newOrg('Service'); tech = await addMember(org, 'technician'); });

  it('moves a ticket through the allowed flow only', async () => {
    const s = (await api.post('/api/v1/services').set(org.auth).send({ customer: { name: 'Walk-in', phone: '9111111111' }, issueType: 'Repair', charges: 1000 })).body.data;
    expect(s.status).toBe('New');
    expect((await api.post(`/api/v1/services/${s.id}/status`).set(org.auth).send({ status: 'Resolved' })).status).toBe(400);
    const a = await api.post(`/api/v1/services/${s.id}/assign`).set(org.auth).send({ technicianId: tech.id });
    expect(a.body.data.status).toBe('Assigned');
    // Technician sees the job (own scope) and starts it.
    const mine = await api.get('/api/v1/services?tab=assigned').set(tech.auth);
    expect(mine.body.data.map((x) => x.id)).toContain(s.id);
    expect((await api.post(`/api/v1/services/${s.id}/status`).set(tech.auth).send({ status: 'In Progress' })).body.data.status).toBe('In Progress');
    // Technician cannot resolve while payment is due; moves to Awaiting Payment.
    expect((await api.post(`/api/v1/services/${s.id}/status`).set(tech.auth).send({ status: 'Resolved' })).status).toBe(400);
    expect((await api.post(`/api/v1/services/${s.id}/status`).set(tech.auth).send({ status: 'Awaiting Payment' })).status).toBe(200);
    expect((await api.post('/api/v1/payments').set(org.auth).send({ serviceId: s.id, amount: 1500 })).status).toBe(400); // over the due
    expect((await api.post('/api/v1/payments').set(org.auth).send({ serviceId: s.id, amount: 1000, mode: 'UPI' })).status).toBe(201);
    const done = await api.post(`/api/v1/services/${s.id}/status`).set(org.auth).send({ status: 'Resolved', resolution: 'Fixed' });
    expect(done.body.data.status).toBe('Resolved');
    expect(done.body.data.paid).toBe(100000);
    expect(done.body.data.history.map((h) => h.to)).toEqual(['New', 'Assigned', 'In Progress', 'Awaiting Payment', 'Resolved']);
  });

  it('requires a reason to cancel', async () => {
    const s = (await api.post('/api/v1/services').set(org.auth).send({ customer: { name: 'Cancel Me', phone: '9222222222' } })).body.data;
    expect((await api.post(`/api/v1/services/${s.id}/status`).set(org.auth).send({ status: 'Cancelled' })).status).toBe(400);
    expect((await api.post(`/api/v1/services/${s.id}/status`).set(org.auth).send({ status: 'Cancelled', cancelReason: 'Duplicate' })).status).toBe(200);
  });
});

describe('quotations, invoices and payments', () => {
  let org, cust, exec;
  beforeAll(async () => {
    org = await newOrg('Billing');
    await api.patch('/api/v1/settings/organization').set(org.auth).send({ state: 'Tamil Nadu' });
    cust = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Karnataka Buyer', state: 'Karnataka', phone: '9333333333' })).body.data;
    exec = await addMember(org, 'sales_executive');
  });

  it('numbers documents per type and financial year, with server-side totals', async () => {
    const q1 = (await api.post('/api/v1/billing/docs').set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'Camera', qty: 2, unitPrice: 1000, gstRate: 18 }] })).body.data;
    const q2 = (await api.post('/api/v1/billing/docs').set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 18 }] })).body.data;
    expect(q1.number).toMatch(/^QT\/\d{4}-\d{2}\/0001$/);
    expect(q2.number).toMatch(/0002$/);
    expect(q1.interState).toBe(true); // TN → KA
    expect(q1.totals).toMatchObject({ taxable: 200000, igst: 36000, grandTotal: 236000 });
  });

  it('requires approval before invoicing, converts once, and tracks partial payments', async () => {
    const q = (await api.post('/api/v1/billing/docs').set(exec.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'NVR', qty: 1, unitPrice: 10000, gstRate: 18 }] })).body.data;
    expect((await api.post(`/api/v1/billing/docs/${q.id}/convert`).set(org.auth).send({ to: 'invoice' })).status).toBe(400);
    expect((await api.post(`/api/v1/billing/docs/${q.id}/status`).set(exec.auth).send({ status: 'Approved' })).status).toBe(403);
    expect((await api.post(`/api/v1/billing/docs/${q.id}/status`).set(org.auth).send({ status: 'Approved' })).status).toBe(200);
    const inv = (await api.post(`/api/v1/billing/docs/${q.id}/convert`).set(org.auth).send({ to: 'invoice' })).body.data;
    expect(inv.number).toMatch(/^INV\//);
    expect(inv.status).toBe('Unpaid');
    expect((await api.post(`/api/v1/billing/docs/${q.id}/convert`).set(org.auth).send({ to: 'invoice' })).status).toBe(409);

    const p1 = await api.post('/api/v1/payments').set(org.auth).send({ docId: inv.id, amount: 5000, mode: 'UPI' });
    expect(p1.status).toBe(201);
    let d = (await api.get(`/api/v1/billing/docs/${inv.id}`).set(org.auth)).body.data;
    expect(d).toMatchObject({ status: 'Partially Paid', amountPaid: 500000, balance: 680000 });
    expect((await api.post('/api/v1/payments').set(org.auth).send({ docId: inv.id, amount: 7000 })).status).toBe(400); // overpay
    await api.post('/api/v1/payments').set(org.auth).send({ docId: inv.id, amount: 6800 });
    d = (await api.get(`/api/v1/billing/docs/${inv.id}`).set(org.auth)).body.data;
    expect(d.status).toBe('Paid');
    expect((await api.patch(`/api/v1/billing/docs/${inv.id}`).set(org.auth).send({ notes: 'x' })).status).toBe(409); // paid docs locked

    // Deleting a payment reverses the balance.
    await api.delete(`/api/v1/payments/${d.payments[0].id}`).set(org.auth);
    d = (await api.get(`/api/v1/billing/docs/${inv.id}`).set(org.auth)).body.data;
    expect(d.status).toBe('Partially Paid');
  });

  it('dashboard reflects billing data from the database', async () => {
    const dash = (await api.get('/api/v1/dashboard?range=year').set(org.auth)).body.data;
    expect(dash.revenue.billed).toBe(1180000);
    expect(dash.revenue.collected).toBe(500000);
    expect(dash.revenue.outstanding).toBe(680000);
    // Monthly series are continuous: 12 IST months, oldest first, current month last
    expect(dash.revenue.trend).toHaveLength(12);
    expect(dash.revenue.trend.at(-1).total).toBe(500000);
    expect(dash.revenue.trend.at(-1).n).toBe(1); // payments counted per month (the chart's tooltip)
    const rep = (await api.get('/api/v1/reports?range=year').set(org.auth)).body.data;
    expect(rep.monthly.map((m) => m.month)).toEqual(dash.revenue.trend.map((t) => t.month));
    expect(rep.monthly.at(-1).billed).toBe(1180000);
  });
});

describe('tasks', () => {
  it('completing a recurring task schedules the next one', async () => {
    const org = await newOrg('Tasks');
    const t = (await api.post('/api/v1/tasks').set(org.auth).send({ title: 'Weekly review', date: '2026-01-05', recurrence: 'weekly' })).body.data;
    await api.patch(`/api/v1/tasks/${t.id}`).set(org.auth).send({ done: true });
    const next = await api.get('/api/v1/tasks?date=2026-01-12').set(org.auth);
    expect(next.body.data.items.map((i) => i.title)).toContain('Weekly review');
  });
});
