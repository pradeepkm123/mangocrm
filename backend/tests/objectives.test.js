import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Task } from '../src/models/index.js';
import { ApprovalRequest } from '../src/modules/assist/models.js';
import { standing } from '../src/modules/objectives/measure.js';
import { passages, scorePassage, words } from '../src/modules/objectives/knowledge.js';

useTestApp();

const V = '/api/v1';
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe('objectives: live progress from the records', () => {
  let org, sales, other, cust, north;
  beforeAll(async () => {
    org = await newOrg('Targets');
    await setOrgPlan(org, 'enterprise');
    sales = await addMember(org, 'sales_executive');
    other = await newOrg('Elsewhere');
    await setOrgPlan(other, 'enterprise');
    north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North', code: 'NTH' })).body.data;
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Target Buyer', phone: '9840071111' })).body.data;
  });
  const invoice = (auth, price, extra = {}) => api.post(`${V}/billing/docs`).set(auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'Camera kit', qty: 1, unitPrice: price, gstRate: 0 }], ...extra });

  it('sales count issued invoices in the period (not drafts); a branch or a person counts their own', async () => {
    const from = shift(today, -3);
    const to = shift(today, 10);
    const company = await api.post(`${V}/objectives`).set(org.auth).send({ title: 'December sales', measure: 'sales', from, to, target: 100000 });
    expect(company.status, JSON.stringify(company.body)).toBe(201);
    expect(company.body.data).toMatchObject({ target: 10000000, scope: 'company', progress: { actual: 0, money: true } });
    expect((await invoice(org.auth, 20000)).status).toBe(201);
    expect((await invoice({ ...org.auth, 'X-Branch': north.id }, 5000)).status).toBe(201);
    expect((await invoice(org.auth, 99999, { saveAs: 'draft' })).status).toBe(201);
    const got = (await api.get(`${V}/objectives/${company.body.data.id}`).set(org.auth)).body.data;
    expect(got.progress).toMatchObject({ actual: 2500000, pct: 25, remaining: 7500000 });

    const branch = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'North sales', measure: 'sales', from, to, target: 10000, scope: 'branch', branchId: north.id })).body.data;
    expect(branch).toMatchObject({ branchName: 'North', progress: { actual: 500000, pct: 50 } });
    const mine = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Sales by the admin', measure: 'sales', from, to, target: 25000, scope: 'person', userId: org.user.id })).body.data;
    expect(mine.progress).toMatchObject({ actual: 2500000, pct: 100, state: 'reached' });
    const theirs = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Sales staff calls', measure: 'won_leads', from, to, target: 3, scope: 'person', userId: sales.id })).body.data;
    expect(theirs.progress).toMatchObject({ actual: 0, money: false });

    // Validation, and who sets them.
    expect((await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Backwards', measure: 'sales', from: to, to: from, target: 1 })).status).toBe(422);
    expect((await api.post(`${V}/objectives`).set(org.auth).send({ title: 'No branch', measure: 'sales', from, to, target: 1, scope: 'branch' })).status).toBe(422);
    expect((await api.post(`${V}/objectives`).set(sales.auth).send({ title: 'Mine', measure: 'sales', from, to, target: 1 })).status).toBe(403);
    expect((await api.patch(`${V}/objectives/${company.body.data.id}`).set(org.auth).send({ manual: 5 })).status).toBe(400);

    // Sales staff see the company's objective and their own, not someone else's.
    const seen = (await api.get(`${V}/objectives`).set(sales.auth)).body.data.map((o) => o.title).sort();
    expect(seen).toEqual(['December sales', 'Sales staff calls']);
    expect((await api.get(`${V}/objectives/${mine.id}`).set(sales.auth)).status).toBe(404);
    // Another company sees none of it.
    expect((await api.get(`${V}/objectives`).set(other.auth)).body.data).toEqual([]);
    expect((await api.get(`${V}/objectives/${company.body.data.id}`).set(other.auth)).status).toBe(404);
    expect((await api.patch(`${V}/objectives/${company.body.data.id}`).set(other.auth).send({ title: 'Taken' })).status).toBe(404);

    // A custom objective keeps the figure typed; changes are in its history.
    const custom = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Site surveys', measure: 'custom', from, to, target: 20, unit: 'surveys' })).body.data;
    const typed = (await api.patch(`${V}/objectives/${custom.id}`).set(org.auth).send({ manual: 6 })).body.data;
    expect(typed.progress).toMatchObject({ actual: 6, pct: 30 });
    expect(typed.history[0].what).toBe('Changed: progress 0 → 6');
    expect((await api.post(`${V}/objectives/${custom.id}/plan`).set(org.auth)).status).toBe(400);
  });

  it('without the right to see bills, the company’s sales and collections stay hidden; a person’s own target shows', async () => {
    const tech = await addMember(org, 'technician');
    const from = shift(today, -3);
    const to = shift(today, 10);
    const own = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Service sales by the technician', measure: 'sales', from, to, target: 5000, scope: 'person', userId: tech.id })).body.data;
    const seen = (await api.get(`${V}/objectives`).set(tech.auth)).body.data.map((o) => o.title).sort();
    expect(seen).toEqual(['Service sales by the technician', 'Site surveys']);
    const company = (await api.get(`${V}/objectives`).set(org.auth)).body.data.find((o) => o.title === 'December sales');
    expect((await api.get(`${V}/objectives/${company.id}`).set(tech.auth)).status).toBe(404);
    expect((await api.get(`${V}/objectives/${own.id}`).set(tech.auth)).status).toBe(200);
    // Sales staff can see bills: the company's sales stay in view for them.
    expect((await api.get(`${V}/objectives`).set(sales.auth)).body.data.map((o) => o.title)).toContain('December sales');
  });

  it('at risk once behind the time gone by more than a fifth', () => {
    const o = { from: '2026-12-01', to: '2026-12-31', target: 1000, measure: 'sales' };
    expect(standing(o, 0, '2026-12-05').state).toBe('on_track'); // under a quarter of the period gone
    expect(standing(o, 400, '2026-12-16')).toMatchObject({ state: 'at_risk', timePct: 51.6, daysLeft: 15, perDay: 40 });
    expect(standing(o, 450, '2026-12-16').state).toBe('on_track');
    expect(standing(o, 1000, '2026-12-20').state).toBe('reached');
    expect(standing(o, 999, '2027-01-02').state).toBe('missed');
    expect(standing(o, 0, '2026-11-20').state).toBe('not_started');
  });
});

describe('objectives: a plan is given out only after approval', () => {
  it('drafts to-dos from open quotations and enquiries; nothing is created until a person approves', async () => {
    const org = await newOrg('Plans');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const sales = await addMember(org, 'sales_executive');
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Plan Buyer', phone: '9840072222' })).body.data;
    const q = await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'DVR kit', qty: 1, unitPrice: 48000, gstRate: 18 }] });
    expect(q.status).toBe(201);
    const lead = await api.post(`${V}/leads`).set(org.auth).send({ firstName: 'Kavya', phone: '9840073333', stage: 'Negotiation', interest: 'Office cameras', value: 30000, assigneeId: sales.id });
    expect(lead.status, JSON.stringify(lead.body)).toBe(201);
    const o = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Quarter sales', measure: 'sales', from: shift(today, -20), to: shift(today, 10), target: 500000 })).body.data;
    expect(o.progress.state).toBe('at_risk');

    // Sales staff cannot give to-dos to others, so they cannot plan.
    expect((await api.post(`${V}/objectives/${o.id}/plan`).set(sales.auth)).status).toBe(403);
    const plan = await api.post(`${V}/objectives/${o.id}/plan`).set(org.auth);
    expect(plan.status, JSON.stringify(plan.body)).toBe(201);
    const todos = plan.body.data.todos;
    expect(todos.map((t) => t.title)).toEqual([
      expect.stringMatching(/^Follow up quotation QT\/.+ with Plan Buyer \(₹56,640\)$/),
      expect.stringMatching(/^Call Kavya \(Lead #\d+\) about Office cameras/),
    ]);
    // The enquiry's to-do goes to the person working it; the quotation's to the person who made it.
    expect(todos.map((t) => t.assigneeId)).toEqual([org.user.id, sales.id]);
    expect(todos.every((t) => t.date > today && t.date <= o.to)).toBe(true);
    expect(await Task.countDocuments({ tenantId, description: /^Plan for/ })).toBe(0);
    // Asking again with nothing changed files nothing new.
    const again = (await api.post(`${V}/objectives/${o.id}/plan`).set(org.auth)).body.data;
    expect(again).toMatchObject({ approvalId: plan.body.data.approvalId, created: false });

    const ask = await ApprovalRequest.findOne({ tenantId, _id: plan.body.data.approvalId }).lean();
    expect(ask).toMatchObject({ skill: 'objective.plan', source: 'agent', status: 'pending', records: [{ entity: 'Objective', id: o.id, label: 'Quarter sales' }] });
    expect(ask.say).toContain('Follow up quotation');
    const ok = await api.post(`${V}/assist/approvals/${ask._id}/approve`).set(org.auth).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const made = await Task.find({ tenantId, description: /^Plan for “Quarter sales”/ }).lean();
    expect(made).toHaveLength(2);
    expect(made.find((t) => String(t.assigneeId) === sales.id)).toMatchObject({ type: 'Call', related: expect.objectContaining({ kind: 'lead' }) });
    // Approved once: a second approval does nothing more.
    expect((await api.post(`${V}/assist/approvals/${ask._id}/approve`).set(org.auth).send({})).status).toBe(409);
    expect(await Task.countDocuments({ tenantId, description: /^Plan for/ })).toBe(2);
  });

  it('the Target at risk rule tells people and files the plan for approval, once a week', async () => {
    const org = await newOrg('Risk');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Risk Buyer', phone: '9840074444' })).body.data;
    await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'NVR', qty: 1, unitPrice: 9000, gstRate: 18 }] });
    const o = (await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Risky month', measure: 'sales', from: shift(today, -20), to: shift(today, 10), target: 900000 })).body.data;
    // Not at risk: no finding.
    await api.post(`${V}/objectives`).set(org.auth).send({ title: 'Fine month', measure: 'custom', from: shift(today, -20), to: shift(today, 10), target: 10 });
    expect((await api.put(`${V}/rules/target_risk`).set(org.auth).send({ on: true })).status).toBe(200);
    const r = await api.post(`${V}/rules/target_risk/check`).set(org.auth);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.result.proposed).toBe(1);
    const ask = await ApprovalRequest.findOne({ tenantId, skill: 'objective.plan' }).lean();
    expect(ask.source).toBe('rule');
    expect(ask.args.items[0].objectiveId).toBe(o.id);
    expect(ask.args.items[0].todos[0].title).toMatch(/^Follow up quotation/);
    const again = await api.post(`${V}/rules/target_risk/check`).set(org.auth);
    expect(again.body.data.result.proposed || 0).toBe(0);
    expect(await ApprovalRequest.countDocuments({ tenantId, skill: 'objective.plan' })).toBe(1);
  });
});

describe('knowledge centre: answers name their document', () => {
  let org, sales, other, refund;
  beforeAll(async () => {
    org = await newOrg('Knowledge');
    await setOrgPlan(org, 'enterprise');
    sales = await addMember(org, 'sales_executive');
    other = await newOrg('Other knowledge');
    await setOrgPlan(other, 'enterprise');
    refund = (await api.post(`${V}/knowledge`).set(org.auth).send({
      title: 'Returns and refunds',
      tags: ['policy', 'Policy'],
      body: 'Who this is for: every customer who bought from us.\n\nA customer may return a product within 7 days of delivery with the invoice. Refunds go back to the same payment mode within 5 working days.\n\nInstallation charges are not refunded once the work is done.',
    })).body.data;
    await api.post(`${V}/knowledge`).set(org.auth).send({ title: 'Warranty claims', body: 'Cameras carry a 2 year warranty from the invoice date. The engineer checks the unit before a replacement is ordered.' });
    await api.post(`${V}/knowledge`).set(org.auth).send({ title: 'Draft price rule', body: 'Dealers get 12 percent off the list price on orders above fifty units.', status: 'draft' });
  });

  it('answers with the matching passage and names the document and version', async () => {
    expect(refund).toMatchObject({ version: 1, tags: ['policy'] });
    const a = (await api.get(`${V}/knowledge/ask`).query({ q: 'How many days does a refund take?' }).set(sales.auth)).body.data;
    expect(a.answer.text).toBe('A customer may return a product within 7 days of delivery with the invoice. Refunds go back to the same payment mode within 5 working days.');
    expect(a.answer.source).toMatchObject({ id: refund.id, title: 'Returns and refunds', version: 1 });
    const w = (await api.get(`${V}/knowledge/ask`).query({ q: 'warranty on cameras' }).set(sales.auth)).body.data;
    expect(w.answer.source.title).toBe('Warranty claims');
    // Nothing matches: no answer rather than a made-up one.
    expect((await api.get(`${V}/knowledge/ask`).query({ q: 'office holiday list for Diwali' }).set(sales.auth)).body.data).toEqual({ answer: null, more: [] });
    // A draft is not an answer and is not listed for staff.
    expect((await api.get(`${V}/knowledge/ask`).query({ q: 'dealer discount price' }).set(sales.auth)).body.data.answer).toBeNull();
    expect((await api.get(`${V}/knowledge`).set(sales.auth)).body.data.map((d) => d.title).sort()).toEqual(['Returns and refunds', 'Warranty claims']);
    expect((await api.get(`${V}/knowledge`).set(org.auth)).body.data).toHaveLength(3);
    // Through Mango too, with the source said.
    const m = await api.post(`${V}/assist/run`).set(sales.auth).send({ skill: 'knowledge.answer', args: { question: 'can a customer return a product?' } });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.data.say).toMatch(/\(Source: “Returns and refunds”, version 1\.\)$/);
  });

  it('only managers write; a change of wording is a new version; another company sees nothing', async () => {
    expect((await api.post(`${V}/knowledge`).set(sales.auth).send({ title: 'Mine', body: 'Something staff wrote here.' })).status).toBe(403);
    const v2 = (await api.patch(`${V}/knowledge/${refund.id}`).set(org.auth).send({ body: 'A customer may return a product within 10 days of delivery with the invoice.' })).body.data;
    expect(v2.version).toBe(2);
    expect((await api.patch(`${V}/knowledge/${refund.id}`).set(org.auth).send({ tags: ['returns'] })).body.data.version).toBe(2);
    const a = (await api.get(`${V}/knowledge/ask`).query({ q: 'return within days' }).set(sales.auth)).body.data;
    expect(a.answer).toMatchObject({ text: expect.stringContaining('10 days'), source: { version: 2 } });
    expect((await api.get(`${V}/knowledge`).set(other.auth)).body.data).toEqual([]);
    expect((await api.get(`${V}/knowledge/${refund.id}`).set(other.auth)).status).toBe(404);
    expect((await api.get(`${V}/knowledge/ask`).query({ q: 'return within days' }).set(other.auth)).body.data.answer).toBeNull();
    expect((await api.delete(`${V}/knowledge/${refund.id}`).set(sales.auth)).status).toBe(403);
    expect((await api.delete(`${V}/knowledge/${refund.id}`).set(org.auth)).status).toBe(200);
    expect((await api.get(`${V}/knowledge/${refund.id}`).set(org.auth)).status).toBe(404);
  });

  it('passages and scoring', () => {
    expect(words('What is the refund policy?')).toEqual(['refund', 'policy']);
    const long = `${'Our engineers visit within a day. '.repeat(25)}`;
    expect(passages(`Short one.\n\n${long}`).length).toBeGreaterThan(2);
    expect(scorePassage(['refunds'], 'Refund in 5 days', 'Policy')).toEqual({ hits: 1, score: 1 });
    expect(scorePassage(['policy'], 'Refund in 5 days', 'Policy')).toEqual({ hits: 0, score: 0 });
  });

  it('a Tamil or Hindi question keeps its words whole and finds its document', async () => {
    // A vowel sign belongs to its letter: "கொள்கை" is one word, not "க", "ள", "க"; "what" / "என்ன" / "क्या" say nothing.
    expect(words('நம் விடுப்பு கொள்கை என்ன?')).toEqual(['விடுப்பு', 'கொள்கை']);
    expect(words('हमारी छुट्टी नीति क्या है?')).toEqual(['छुट्टी', 'नीति']);
    const ta = (await api.post(`${V}/knowledge`).set(org.auth).send({
      title: 'விடுப்பு கொள்கை',
      body: 'ஒவ்வொரு ஊழியருக்கும் ஆண்டுக்கு 12 நாள் விடுப்பு உண்டு.\n\nவிடுப்புக்கு இரண்டு நாள் முன்பே விண்ணப்பிக்க வேண்டும்.',
    })).body.data;
    const en = (await api.post(`${V}/knowledge`).set(org.auth).send({ title: 'Leave policy', body: 'Staff get 12 days of paid leave a year. Apply in the app two days before.' })).body.data;
    const a = (await api.get(`${V}/knowledge/ask`).query({ q: 'நம் விடுப்பு கொள்கை என்ன?' }).set(sales.auth)).body.data;
    expect(a.answer).toMatchObject({ text: 'ஒவ்வொரு ஊழியருக்கும் ஆண்டுக்கு 12 நாள் விடுப்பு உண்டு.', source: { id: ta.id, title: 'விடுப்பு கொள்கை' } });
    // Tamil around an English topic word finds the English document.
    const mixed = (await api.get(`${V}/knowledge/ask`).query({ q: 'நம் leave கொள்கை என்ன?' }).set(sales.auth)).body.data;
    expect(mixed.answer.source).toMatchObject({ id: en.id, title: 'Leave policy' });
    // Through Mango, answered in Tamil with the source named.
    const m = await api.post(`${V}/assist/run`).set(sales.auth).send({ skill: 'knowledge.answer', args: { question: 'நம் விடுப்பு கொள்கை என்ன?' }, lang: 'ta' });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.data.say).toMatch(/\(ஆதாரம்: “விடுப்பு கொள்கை”, பதிப்பு 1\.\)$/);
  });
});
