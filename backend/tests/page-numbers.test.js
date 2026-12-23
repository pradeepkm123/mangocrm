import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg } from './helpers.js';
import { Lead } from '../src/models/index.js';
import { localDate } from '../src/services/helpers.js';
import { leadScore, STAGE_SCORE } from '../src/utils/leadScore.js';
import { rescoreAll } from '../src/services/lead.service.js';
import { LEAD_STAGES, LEAD_PRIORITIES } from '../src/config/permissions.js';

useTestApp();

// The numbers on the Leads and Billing Desk pages: each tile or title line matches the list it opens,
// in the branch picked at the top.
const V1 = '/api/v1';
const as = (who, branch) => {
  const h = (req) => (branch ? req.set(who.auth).set('X-Branch', branch) : req.set(who.auth));
  return {
    get: (p) => h(api.get(V1 + p)),
    post: (p, b = {}) => h(api.post(V1 + p)).send(b),
    patch: (p, b = {}) => h(api.patch(V1 + p)).send(b),
  };
};
const dayFrom = (n) => localDate('Asia/Kolkata', new Date(Date.now() + n * 864e5));
let phone = 0;
const nextPhone = () => `97${String(10000000 + (phone += 1))}`;

describe('Leads page numbers', () => {
  let org, all, H, G, ids;
  beforeAll(async () => {
    org = await newOrg('Lead numbers');
    all = as(org);
    const h = (await all.post('/branches', { name: 'Heaven' })).body.data.id;
    const g = (await all.post('/branches', { name: 'G Media' })).body.data.id;
    H = as(org, h);
    G = as(org, g);
    const lead = async (A, firstName, body = {}) => {
      const r = await A.post('/leads', { firstName, phone: nextPhone(), ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data;
    };
    ids = {
      late: await lead(H, 'Late', { followUp: dayFrom(-2) }),
      today: await lead(H, 'Today', { followUp: dayFrom(0) }),
      later: await lead(H, 'Later', { followUp: dayFrom(3) }),
      won: await lead(H, 'Won', { followUp: dayFrom(-1) }),
      other: await lead(G, 'Other branch', { followUp: dayFrom(0) }),
    };
    expect((await H.post(`/leads/${ids.won.id}/stage`, { stage: 'Closed Won' })).status).toBe(200);
  });

  const names = (r) => r.body.data.map((l) => l.firstName).sort();

  it('lists the same follow-ups the "Follow-ups due" tile counts: today and overdue, open leads only', async () => {
    const stats = (await H.get('/leads/stats')).body.data;
    expect(stats.followUpsDue).toBe(2);
    const due = await H.get('/leads?due=due');
    expect(names(due)).toEqual(['Late', 'Today']);
    expect(due.body.meta.total).toBe(stats.followUpsDue);
    // The narrower lists links elsewhere use (notifications, Mango) still work.
    expect(names(await H.get('/leads?due=today'))).toEqual(['Today']);
    expect(names(await H.get('/leads?due=overdue'))).toEqual(['Late']);
    expect((await H.get('/leads?due=soon')).status).toBe(422);
  });

  it('counts stages for the branch picked at the top, like the list', async () => {
    const inH = (await H.get('/leads/stats')).body.data;
    expect(inH.total).toBe(4);
    expect(inH.stages['New Enquiry'].n).toBe(3);
    expect(inH.stages['Closed Won'].n).toBe(1);
    const inG = (await G.get('/leads/stats')).body.data;
    expect(inG).toMatchObject({ total: 1, followUpsDue: 1 });
    expect(inG.stages['New Enquiry'].n).toBe(1);
    const everywhere = (await all.get('/leads/stats')).body.data;
    expect(everywhere).toMatchObject({ total: 5, followUpsDue: 3 });
    expect((await all.get('/leads?due=due')).body.meta.total).toBe(3);
    for (const [A, s] of [[H, inH], [G, inG], [all, everywhere]]) expect((await A.get('/leads?limit=50')).body.meta.total).toBe(s.total);
  });
});

describe('lead score', () => {
  it('is the chance of winning from the stage and the priority', () => {
    expect(leadScore({ stage: 'New Enquiry', priority: 'Hot' })).toBe(25);
    expect(leadScore({ stage: 'New Enquiry', priority: 'Cold' })).toBe(5); // never below 5 while open
    expect(leadScore({ stage: 'Negotiation', priority: 'Hot' })).toBe(85);
    expect(leadScore({ stage: 'Quotation', priority: 'Warm' })).toBe(55);
    expect(leadScore({ stage: 'Closed Won', priority: 'Cold' })).toBe(100);
    expect(leadScore({ stage: 'Closed Lost', priority: 'Hot' })).toBe(0);
    expect(leadScore({})).toBe(STAGE_SCORE['New Enquiry']); // a new lead is Warm
    for (const stage of LEAD_STAGES) for (const priority of LEAD_PRIORITIES) {
      const s = leadScore({ stage, priority });
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(100);
    }
  });

  it('is worked out on every save, ignores a typed-in score, and weighs expected revenue', async () => {
    const org = await newOrg('Scores');
    const A = as(org);
    const make = async (body) => (await A.post('/leads', { phone: nextPhone(), ...body })).body.data;
    const hot = await make({ firstName: 'Hot', priority: 'Hot', value: 10000, score: 99 });
    expect(hot.score).toBe(25);
    const cold = await make({ firstName: 'Cold', priority: 'Cold', value: 20000, stage: 'Quotation' });
    expect(cold.score).toBe(45);
    expect((await A.post(`/leads/${hot.id}/stage`, { stage: 'Negotiation' })).body.data.score).toBe(85);
    expect((await A.patch(`/leads/${cold.id}`, { priority: 'Hot', score: 1 })).body.data.score).toBe(70);
    const won = await make({ firstName: 'Won', priority: 'Warm', value: 50000 });
    expect((await A.post(`/leads/${won.id}/stage`, { stage: 'Closed Won' })).body.data.score).toBe(100);

    // A lead saved before the score was worked out shows the worked-out one.
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(cold.id) }, { $set: { score: 3 } });
    expect((await A.get(`/leads/${cold.id}`)).body.data.score).toBe(70);
    // npm run leads:rescore stores it, so sorting by score is right too; a second run changes nothing.
    expect(await rescoreAll()).toBe(1);
    expect((await Lead.collection.findOne({ _id: new mongoose.Types.ObjectId(cold.id) })).score).toBe(70);
    expect(await rescoreAll()).toBe(0);
    expect((await A.get('/leads?sort=-score')).body.data.map((l) => l.firstName)).toEqual(['Won', 'Hot', 'Cold']);

    // Expected revenue = each open lead's value x its score (the closed-won lead is not open).
    const open = (await A.get('/leads?limit=50')).body.data.filter((l) => !l.stage.startsWith('Closed'));
    const expected = Math.round(open.reduce((s, l) => s + (l.value * leadScore(l)) / 100, 0));
    const dash = (await A.get('/dashboard')).body.data.leads;
    expect(dash.expectedRevenue).toBe(expected);
    expect(dash.expectedRevenue).toBe(Math.round(1000000 * 0.85 + 2000000 * 0.7)); // values are in paise
  });
});

describe('Billing Desk title line and tab counts', () => {
  let org, all, H, G;
  beforeAll(async () => {
    org = await newOrg('Bill numbers');
    all = as(org);
    const h = (await all.post('/branches', { name: 'Heaven' })).body.data.id;
    const g = (await all.post('/branches', { name: 'G Media' })).body.data.id;
    H = as(org, h);
    G = as(org, g);
    const line = (rupees) => ({ name: 'Camera', qty: 1, unitPrice: rupees, gstRate: 0 });
    const buyer = async (A, name) => (await A.post('/customers', { name, phone: nextPhone() })).body.data;
    const inH = await buyer(H, 'Heaven buyer');
    const inG = await buyer(G, 'G buyer');
    const inv = async (A, customer, rupees, body = {}) => {
      const r = await A.post('/billing/docs', { type: 'invoice', customerId: customer.id, saveAs: 'final', items: [line(rupees)], ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data;
    };
    await inv(H, inH, 1000); // unpaid
    const partial = await inv(H, inH, 2000);
    const paid = await inv(H, inH, 4000);
    const cancelled = await inv(H, inH, 5000);
    await inv(H, inH, 6000, { saveAs: 'draft' });
    await inv(G, inG, 7000);
    expect((await H.post('/payments', { docId: partial.id, amount: 500, mode: 'Cash' })).status).toBe(201);
    expect((await H.post('/payments', { docId: paid.id, amount: 4000, mode: 'UPI' })).status).toBe(201);
    expect((await H.post(`/billing/docs/${cancelled.id}/status`, { status: 'Cancelled' })).status).toBe(200);
    const cn = await H.post('/billing/docs', { type: 'credit_note', customerId: inH.id, againstDocId: partial.id, issue: true, stockMode: 'none', items: [line(300)] });
    expect(cn.status, JSON.stringify(cn.body)).toBe(201);
  });

  it('counts issued invoices only, less credit notes, and what is still to be received', async () => {
    const c = (await H.get('/billing/counts')).body.data;
    // n is every invoice (the tab's All list); the money leaves out the draft and the cancelled one.
    expect(c.invoice).toEqual({ n: 5, total: 700000, paid: 450000, net: 670000, due: 220000 });
    expect(c.credit_note).toMatchObject({ n: 1, total: 30000 });
    const everywhere = (await all.get('/billing/counts')).body.data;
    expect(everywhere.invoice).toEqual({ n: 6, total: 1400000, paid: 450000, net: 1370000, due: 920000 });
    expect((await G.get('/billing/counts')).body.data.invoice).toEqual({ n: 1, total: 700000, paid: 0, net: 700000, due: 700000 });
  });

  it('counts the document tabs for the branch picked at the top, like their lists', async () => {
    for (const [A, n] of [[H, 5], [G, 1], [all, 6]]) {
      expect((await A.get('/billing/tab-counts')).body.data.invoice).toBe(n);
      expect((await A.get('/billing/docs?type=invoice&summary=true&limit=50')).body.meta.tabs.all).toBe(n);
    }
    expect((await H.get('/billing/tab-counts')).body.data.credit_note).toBe(1);
    expect((await G.get('/billing/tab-counts')).body.data.credit_note).toBeUndefined();
  });
});
