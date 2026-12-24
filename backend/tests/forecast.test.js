import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Lead, Payment, StockMove } from '../src/models/index.js';
import { WorkflowRule } from '../src/modules/rules/models.js';
import { ImprovementProposal } from '../src/modules/forecast/models.js';
import { measureJob } from '../src/modules/forecast/service.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const ago = (days) => new Date(Date.now() - days * DAY);
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

describe('forecasts: worked out from the records, with the history used', () => {
  let org, other, tech, sales, tenantId;
  beforeAll(async () => {
    org = await newOrg('Forecasts');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    tech = await addMember(org, 'technician');
    sales = await addMember(org, 'sales_executive');
    other = await newOrg('Elsewhere');
    await setOrgPlan(other, 'enterprise');
  });

  it('stock runs out at its recent sales speed; returns count back; no sales means no forecast', async () => {
    const cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', sku: 'BC-1', price: 2500, gstRate: 18, trackStock: true, openingStock: 10 })).body.data;
    const idle = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Wall Bracket', price: 300, gstRate: 18, trackStock: true, openingStock: 5 })).body.data;
    const move = (productId, qty, kind, at) => StockMove.create({ tenantId, productId, qty, balance: 0, kind, at });
    await move(cam.id, -6, 'sale', ago(5));
    await move(cam.id, 1, 'sale_return', ago(4));
    await move(cam.id, -20, 'job_issue', ago(40)); // outside 30 days
    await move(cam.id, 50, 'purchase', ago(3)); // stock coming in is not a sale

    const today = localDate('Asia/Kolkata');
    const r30 = await api.get(`${V}/forecast/stock`).set(org.auth);
    expect(r30.status, JSON.stringify(r30.body)).toBe(200);
    expect(r30.body.data.inventory).toEqual({ connected: false });
    const [first, second] = r30.body.data.items;
    // 5 used in 30 days (6 out, 1 back): 10 in stock lasts 60 days.
    expect(first).toMatchObject({ name: 'Bullet Camera', stock: 10, perDay: 0.2, daysLeft: 60, runOutOn: addDays(today, 60), basis: 'mangoflo', history: { days: 30, mangoflo: { out: 6, returned: 1, moves: 2 }, inventory: null } });
    expect(second).toMatchObject({ name: 'Wall Bracket', perDay: 0, daysLeft: null, runOutOn: null });
    expect(second.productId).toBe(idle.id);

    // Over 60 days the older job material counts too: 25 used, 10 lasts 24 days.
    const r60 = (await api.get(`${V}/forecast/stock?days=60`).set(org.auth)).body.data;
    expect(r60.items[0]).toMatchObject({ daysLeft: 24, history: { days: 60, mangoflo: { out: 26, returned: 1, moves: 3 } } });
    expect((await api.get(`${V}/forecast/stock?days=2`).set(org.auth)).status).toBe(422);
    const m = await api.post(`${V}/assist/run`).set(org.auth).send({ skill: 'forecast.stock', args: {} });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.data).toMatchObject({ empty: true, say: 'At the last 30 days’ sales speed (from MangoFlo), no stock-kept product runs out in the next 30 days.' });

    // Who sees it, and another company sees none of it.
    expect((await api.get(`${V}/forecast/stock`).set(tech.auth)).status).toBe(403);
    expect((await api.get(`${V}/forecast/stock`).set(other.auth)).body.data.items).toEqual([]);
  });

  it('payment risk: overdue days, the overdue share and past lateness, with reasons', async () => {
    const cust = async (name, phone) => (await api.post(`${V}/customers`).set(org.auth).send({ name, phone })).body.data;
    const late = await cust('Slow Payer', '9840072001');
    const good = await cust('Prompt Payer', '9840072002');
    const invoice = async (c, price) => {
      const r = await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c.id, items: [{ name: 'Camera kit', qty: 1, unitPrice: price, gstRate: 0 }] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data;
    };
    const setDue = (doc, dueDate) => BillingDoc.updateOne({ tenantId, _id: doc.id }, { $set: { dueDate } });
    // The slow payer paid an earlier invoice 20 days late, and owes ₹10,000 due 40 days ago.
    const paidLate = await invoice(late, 2000);
    await setDue(paidLate, ago(30));
    expect((await api.post(`${V}/payments`).set(org.auth).send({ docId: paidLate.id, amount: 2000, mode: 'Cash' })).status).toBe(201);
    await Payment.updateMany({ tenantId, docId: paidLate.id }, { $set: { receivedAt: ago(10) } });
    await setDue(await invoice(late, 10000), ago(40));
    // The prompt payer paid on time and owes ₹5,000 not yet due.
    const paidOnTime = await invoice(good, 3000);
    await setDue(paidOnTime, ago(5));
    expect((await api.post(`${V}/payments`).set(org.auth).send({ docId: paidOnTime.id, amount: 3000, mode: 'Cash' })).status).toBe(201);
    await Payment.updateMany({ tenantId, docId: paidOnTime.id }, { $set: { receivedAt: ago(6) } });
    await setDue(await invoice(good, 5000), new Date(Date.now() + 10 * DAY));

    const r = await api.get(`${V}/forecast/payments`).set(org.auth);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [a, b] = r.body.data.items;
    // 40 days → 20 points, all of it overdue → 30, paid 1 of 1 late by 20 days → 20.
    expect(a).toMatchObject({ name: 'Slow Payer', due: 1000000, overdue: 1000000, oldestOverdueDays: 40, score: 70, level: 'high', history: { openInvoices: 1, paidInvoices: 1, paidLate: 1 } });
    expect(a.reasons).toEqual(['₹10,000 overdue, the oldest for 40 days', 'Paid 1 of 1 invoice late in the last 12 months, 20 days late on average']);
    expect(b).toMatchObject({ name: 'Prompt Payer', overdue: 0, score: 0, level: 'low' });
    expect(b.reasons).toEqual(['Nothing overdue yet', 'Paid 0 of 1 invoice late in the last 12 months']);

    // Through Mango too, with the same figures.
    const m = await api.post(`${V}/assist/run`).set(org.auth).send({ skill: 'forecast.payments', args: {} });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.data.say).toBe('1 customer may pay late: Slow Payer, ₹10,000 due (₹10,000 overdue, the oldest for 40 days).');
    expect((await api.post(`${V}/assist/run`).set(tech.auth).send({ skill: 'forecast.payments', args: {} })).status).toBe(403);

    expect((await api.get(`${V}/forecast/payments`).set(tech.auth)).status).toBe(403);
    expect((await api.get(`${V}/forecast/payments`).set(other.auth)).body.data.items).toEqual([]);
  });

  it('delays: where enquiries wait longest, only what each person may see', async () => {
    const lead = async (auth, firstName, phone, stage, days, extra = {}) => {
      const r = await api.post(`${V}/leads`).set(auth).send({ firstName, phone, stage, interest: 'Cameras', value: 10000, ...extra });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      await Lead.updateOne({ tenantId, _id: r.body.data.id }, { $set: { stageChangedAt: ago(days) } });
    };
    await lead(org.auth, 'Arun', '9840073001', 'Site Visit', 12);
    await lead(org.auth, 'Bala', '9840073002', 'Site Visit', 8);
    await lead(org.auth, 'Chitra', '9840073003', 'Quotation', 2);
    await lead(sales.auth, 'Devi', '9840073004', 'Contacted', 3);

    const all = (await api.get(`${V}/forecast/delays`).set(org.auth)).body.data;
    const leads = all.sections.find((s) => s.key === 'leads');
    const site = leads.rows.find((x) => x.label === 'Site Visit');
    expect(site).toMatchObject({ count: 2, avgDays: 10, oldestDays: 12, bottleneck: true });
    expect(leads.rows.filter((x) => x.bottleneck)).toHaveLength(1);
    expect(leads.rows.find((x) => x.label === 'Quotation')).toMatchObject({ count: 1, bottleneck: false });
    expect(all.sections.map((s) => s.key)).toEqual(expect.arrayContaining(['leads', 'tickets', 'todos', 'approvals']));

    // The sales person sees their own enquiry only, and no approvals they do not decide.
    const mine = (await api.get(`${V}/forecast/delays`).set(sales.auth)).body.data;
    const myLeads = mine.sections.find((s) => s.key === 'leads');
    expect(myLeads.rows.reduce((n, x) => n + x.count, 0)).toBe(1);
    expect(myLeads.rows.find((x) => x.label === 'Contacted')).toMatchObject({ count: 1, bottleneck: true });
    expect(mine.sections.find((s) => s.key === 'approvals')).toBeUndefined();
    // A technician sees no enquiries at all.
    expect((await api.get(`${V}/forecast/delays`).set(tech.auth)).body.data.sections.find((s) => s.key === 'leads')).toBeUndefined();
  });
});

describe('improvements: a rule is switched on only after approval, and measured before and after', () => {
  let org, other, sales, tenantId, cust;
  beforeAll(async () => {
    org = await newOrg('Improve');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    sales = await addMember(org, 'sales_executive');
    other = await newOrg('Other Improve');
    await setOrgPlan(other, 'enterprise');
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Owing Customer', phone: '9840074001' })).body.data;
  });
  const overdueInvoice = async (price) => {
    const d = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'Service visit', qty: 1, unitPrice: price, gstRate: 0 }] })).body.data;
    await BillingDoc.updateOne({ tenantId, _id: d.id }, { $set: { dueDate: ago(20) } });
    return d;
  };

  it('proposes, waits for approval, switches the rule on as the approver, and measures the change', async () => {
    const a = await overdueInvoice(1000);
    await overdueInvoice(1500);
    expect((await api.post(`${V}/improvements/suggest`).set(sales.auth)).status).toBe(403);
    const s = await api.post(`${V}/improvements/suggest`).set(org.auth);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const p = s.body.data.items.find((x) => x.rule === 'overdue_payment');
    expect(p).toMatchObject({ status: 'proposed', metric: 'overdue_invoices', ruleLabel: 'Overdue payment', before: { value: 2 } });
    expect(p.why).toMatch(/^Overdue invoices: 2 now\. The “Overdue payment” rule is off\./);
    // Nothing changed yet; asking again proposes nothing new.
    expect(await WorkflowRule.findOne({ tenantId, key: 'overdue_payment', on: true }).lean()).toBeNull();
    const again = (await api.post(`${V}/improvements/suggest`).set(org.auth)).body.data;
    expect(again.created).toBe(0);
    expect(again.items.filter((x) => x.rule === 'overdue_payment')).toHaveLength(1);

    // Approving switches it on, owned by the approver, and starts measuring.
    expect((await api.post(`${V}/improvements/${p.id}/approve`).set(sales.auth).send({})).status).toBe(403);
    const ok = await api.post(`${V}/improvements/${p.id}/approve`).set(org.auth).send({ note: 'Try it for two weeks' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'measuring', before: { value: 2, note: 'When it was approved' }, decidedByName: expect.any(String), note: 'Try it for two weeks' });
    expect(new Date(ok.body.data.measureUntil) - Date.now()).toBeGreaterThan(13.9 * DAY);
    const rule = await WorkflowRule.findOne({ tenantId, key: 'overdue_payment' }).lean();
    expect(rule).toMatchObject({ on: true });
    expect(String(rule.ownerId)).toBe(org.user.id);
    expect((await api.post(`${V}/improvements/${p.id}/approve`).set(org.auth).send({})).status).toBe(409);
    // A rule that is on is not proposed again.
    expect((await api.post(`${V}/improvements/suggest`).set(org.auth)).body.data.created).toBe(0);

    // One invoice is paid: the next reading shows the change.
    expect((await api.post(`${V}/payments`).set(org.auth).send({ docId: a.id, amount: 1000, mode: 'Cash' })).status).toBe(201);
    const m = (await api.post(`${V}/improvements/${p.id}/measure`).set(org.auth)).body.data;
    expect(m).toMatchObject({ status: 'measuring', after: { value: 1, note: 'Latest reading' }, change: -1, changePct: -50 });
    expect(m.readings).toHaveLength(2);

    // At the end of the measuring period the job reads it once more and closes it.
    await measureJob.run({ tenantId, now: new Date(Date.now() + 15 * DAY) });
    const done = await ImprovementProposal.findOne({ tenantId, _id: p.id }).lean();
    expect(done).toMatchObject({ status: 'done', after: { value: 1, note: 'At the end of the measuring period' } });
    expect((await api.post(`${V}/improvements/${p.id}/measure`).set(org.auth)).status).toBe(409);

    // Another company sees none of it and cannot decide it.
    expect((await api.get(`${V}/improvements`).set(other.auth)).body.data).toEqual([]);
    expect((await api.post(`${V}/improvements/${p.id}/reject`).set(other.auth).send({})).status).toBe(404);
  });

  it('a "no" is kept: not proposed again for 30 days, and the rule stays off', async () => {
    // Enquiries waiting over a day with the New enquiry rule off.
    const r = await api.post(`${V}/leads`).set(org.auth).send({ firstName: 'Waiting', phone: '9840074002', stage: 'New Enquiry', interest: 'Alarm', value: 5000 });
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(r.body.data.id) }, { $set: { createdAt: ago(2) } }); // createdAt is immutable through Mongoose
    const p = (await api.post(`${V}/improvements/suggest`).set(org.auth)).body.data.items.find((x) => x.rule === 'new_enquiry' && x.status === 'proposed');
    expect(p).toMatchObject({ metric: 'waiting_enquiries', before: { value: 1 } });
    const no = await api.post(`${V}/improvements/${p.id}/reject`).set(org.auth).send({ note: 'We call them the same day already' });
    expect(no.body.data).toMatchObject({ status: 'rejected', note: 'We call them the same day already' });
    expect((await api.post(`${V}/improvements/${p.id}/approve`).set(org.auth).send({})).status).toBe(409);
    const later = (await api.post(`${V}/improvements/suggest`).set(org.auth)).body.data;
    expect(later.items.filter((x) => x.rule === 'new_enquiry').map((x) => x.status)).toEqual(['rejected']);
    expect(await WorkflowRule.findOne({ tenantId, key: 'new_enquiry', on: true }).lean()).toBeNull();
    // Reports viewers read the list; others do not.
    expect((await api.get(`${V}/improvements`).set(sales.auth)).status).toBe(403);
  });
});
