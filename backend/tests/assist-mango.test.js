import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { wordsOf } from '../src/modules/assist/agents/memory.js';
import { nameWords } from '../src/modules/assist/agents/common.js';

useTestApp();

const V = '/api/v1';
const run = (who, skill, args = {}, extra = {}) => api.post(`${V}/assist/run`).set(who.auth).send({ skill, args, ...extra });
const ymd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const daysAgo = (n) => ymd(new Date(Date.now() - n * 864e5));
const setMango = (who, body) => api.put(`${V}/assist/mango/settings`).set(who.auth).send(body);
const audited = async (org, action) => {
  const { AuditLog } = await import('../src/models/index.js');
  return AuditLog.findOne({ tenantId: org.user.tenantId, action }).lean();
};

describe('Mango business skills', () => {
  let org, sales, tech, staff, finance, cust;
  beforeAll(async () => {
    org = await newOrg('Mango');
    await setOrgPlan(org, 'enterprise');
    [sales, tech, staff, finance] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'technician'), addMember(org, 'staff'), addMember(org, 'finance')]);
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Sample Traders', phone: '9840070001' })).body.data;
  });

  it('lists what each person may do, within the company’s level', async () => {
    const me = async (who) => (await api.get(`${V}/assist/mango`).set(who.auth)).body.data;
    const admin = await me(org);
    expect(admin.settings).toEqual({ maxLevel: 3, agents: {}, skills: [], paused: false, briefing: { on: false, time: '09:00' }, handsFree: true, employeeVoices: false });
    const ids = admin.skills.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['leads.pending', 'sales.compare', 'finance.outstanding', 'hr.absent', 'service.assign', 'tasks.delegate', 'exec.summary', 'memory.save']));
    // Level 4 (money) is above the default level 3.
    expect(ids).not.toContain('finance.payment');
    const techIds = (await me(tech)).skills.map((s) => s.id);
    expect(techIds).not.toContain('finance.outstanding');
    expect(techIds).not.toContain('leads.pending');
    expect(techIds).toContain('memory.find');
    expect((await api.get(`${V}/assist/mango`)).status).toBe(401);
  });

  it('only people who manage settings change Mango’s settings, and the change is logged', async () => {
    expect((await setMango(sales, { maxLevel: 5 })).status).toBe(403);
    expect((await setMango(org, { maxLevel: 9 })).status).toBe(422);
    expect((await setMango(org, { briefing: { on: true, time: '9am' } })).status).toBe(422);
    const r = await setMango(org, { maxLevel: 1 });
    expect(r.status).toBe(200);
    expect(r.body.data.maxLevel).toBe(1);
    expect(await audited(org, 'mango.settings')).toBeTruthy();
    // Level 1: reads only; opening a new invoice (level 2) is refused.
    expect((await run(org, 'leads.pending')).status).toBe(200);
    const refused = await run(org, 'billing.invoice', { customer: 'Sample Traders' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('MANGO_LEVEL');
    expect((await setMango(org, { maxLevel: 0 })).status).toBe(200);
    expect((await run(org, 'leads.pending')).body.error.code).toBe('MANGO_LEVEL');
    expect((await setMango(org, { maxLevel: 3 })).status).toBe(200);
  });

  it('never does more than the person may do on the page', async () => {
    expect((await run(tech, 'finance.outstanding')).status).toBe(403);
    expect((await run(staff, 'leads.pending')).status).toBe(403);
    expect((await run(sales, 'service.assign', { service: '1' })).status).toBe(403);
    expect((await run(org, 'no.such')).status).toBe(404);
    expect((await run(org, 'leads.pending', { extra: 1 })).status).toBe(422);
  });

  it('answers pending enquiries in the person’s own lead scope', async () => {
    const lead = (who, body) => api.post(`${V}/leads`).set(who.auth).send(body);
    expect((await lead(org, { firstName: 'Admin', lastName: 'Lead', phone: '9840070101', followUp: daysAgo(2) })).status).toBe(201);
    expect((await lead(sales, { firstName: 'Sales', lastName: 'Lead', phone: '9840070102', followUp: daysAgo(0) })).status).toBe(201);
    const all = (await run(org, 'leads.pending')).body.data;
    expect(all.stats.find((s) => s.label === 'Pending').value).toBe('2');
    expect(all.stats.find((s) => s.label === 'Follow-ups overdue').value).toBe('1');
    expect(all.rows[0].to).toMatch(/^\/leads\/[a-f0-9]{24}$/);
    const mine = (await run(sales, 'leads.pending')).body.data;
    expect(mine.stats.find((s) => s.label === 'Pending').value).toBe('1');
    expect(mine.rows.map((r) => r.title)).toEqual([expect.stringContaining('Sales Lead')]);
    // Tamil and Hindi answers.
    expect((await run(org, 'leads.pending', {}, { lang: 'ta' })).body.data.say).toMatch(/[\u0B80-\u0BFF]/);
    expect((await run(org, 'leads.pending', {}, { lang: 'hi' })).body.data.say).toMatch(/[\u0900-\u097F]/);
  });

  it('compares sales and lists outstanding payments from real invoices', async () => {
    const inv = await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, dueDate: daysAgo(3), items: [{ name: 'Camera', qty: 2, unitPrice: 5000, gstRate: 18 }] });
    expect(inv.status).toBe(201);
    const total = inv.body.data.totals.grandTotal;
    const sales1 = (await run(org, 'sales.compare')).body.data;
    expect(sales1.stats[0].value).toBe(`₹${Math.round(total / 100).toLocaleString('en-IN')}`);
    const out = (await run(finance, 'finance.outstanding')).body.data;
    expect(out.rows[0]).toMatchObject({ title: 'Sample Traders', tone: 'bad' });
    expect(out.stats.find((s) => s.label === 'Overdue').value).toBe(`₹${Math.round(total / 100).toLocaleString('en-IN')}`);
  });

  it('opens a new invoice for the customer named, or asks which one', async () => {
    await api.post(`${V}/customers`).set(org.auth).send({ name: 'Sample Traders East', phone: '9840070002' });
    const exact = (await run(org, 'billing.invoice', { customer: 'Sample Traders' })).body.data;
    expect(exact.open).toBe(`/billing/new?type=invoice&customer=${cust.id}`);
    const several = (await run(org, 'billing.invoice', { customer: 'Sample' })).body.data;
    expect(several.choices.map((c) => c.label)).toEqual(expect.arrayContaining(['Sample Traders', 'Sample Traders East']));
    expect((await run(org, 'billing.invoice', { customer: 'Nobody Here' })).body.data.empty).toBe(true);

    // Speech and typing drop the dots and the title: "dr ravi sample" and "ravi sample" find "Dr. Ravi Sample".
    const dr = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dr. Ravi Sample', phone: '9840070003' })).body.data;
    for (const said of ['dr ravi sample', 'Ravi Sample', 'doctor ravi  sample']) {
      expect((await run(org, 'billing.invoice', { customer: said })).body.data.open).toBe(`/billing/new?type=invoice&customer=${dr.id}`);
    }
    // Two customers with the very same name: Mango asks which one, never picks one itself.
    await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dr. Ravi Sample', phone: '9840070004' });
    const twins = (await run(org, 'billing.invoice', { customer: 'dr ravi sample' })).body.data;
    expect(twins.choices).toHaveLength(2);
    expect(twins.open).toBeUndefined();
  });

  it('assigns a ticket only after yes, to an available technician, and logs it', async () => {
    const t = (await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Camera offline' })).body.data;
    const p = (await run(org, 'service.assign', { service: String(t.ticketNo) })).body.data;
    expect(p.proposal).toMatchObject({ needs: 'confirm', args: { service: t.id } });
    // Nothing changed yet.
    expect((await api.get(`${V}/services/${t.id}`).set(org.auth)).body.data.technicianId).toBeFalsy();
    const done = await run(org, 'service.assign', p.proposal.args, { confirm: true });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ done: true });
    expect(done.body.data.audit).toBeUndefined();
    const after = (await api.get(`${V}/services/${t.id}`).set(org.auth)).body.data;
    expect(String(after.technicianId?.id || after.technicianId?._id || after.technicianId)).toBe(p.proposal.args.technicianId);
    expect((await audited(org, 'mango.service.assign')).summary).toContain('Mango assigned');
  });

  it('records a payment only with yes and the password again (level 4)', async () => {
    const inv = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'DVR', qty: 1, unitPrice: 10000, gstRate: 18 }] })).body.data;
    // Level 3 does not allow it.
    expect((await run(org, 'finance.payment', { customer: 'Sample Traders', amount: 500 })).body.error.code).toBe('MANGO_LEVEL');
    expect((await setMango(org, { maxLevel: 4 })).status).toBe(200);
    // Two customers called "Dr. Ravi Sample" (the test above): a payment by that name asks which one.
    const which = (await run(org, 'finance.payment', { customer: 'ravi sample', amount: 500 })).body.data;
    expect(which.title).toBe('Record a payment: which customer?');
    expect(which.choices).toHaveLength(2);
    expect(which.proposal).toBeUndefined();
    const p = (await run(org, 'finance.payment', { customerId: cust.id, amount: 500, mode: 'UPI' })).body.data;
    expect(p.proposal).toMatchObject({ needs: 'password', args: { customerId: cust.id, amount: 500, mode: 'UPI' } });
    const noPw = await run(org, 'finance.payment', p.proposal.args, { confirm: true });
    expect(noPw.status).toBe(403);
    expect(noPw.body.error.code).toBe('STEP_UP_REQUIRED');
    expect((await api.post(`${V}/assist/step-up`).set(org.auth).send({ password: 'wrong' })).status).toBe(400);
    const su = await api.post(`${V}/assist/step-up`).set(org.auth).send({ password: 'Passw0rd!' });
    expect(su.status).toBe(200);
    const { token } = su.body.data;
    // The token is only for Mango: it is no sign-in token, and not someone else's.
    expect((await api.get(`${V}/auth/me`).set({ Authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await run(finance, 'finance.payment', p.proposal.args, { confirm: true, stepUp: token })).body.error.code).toBe('STEP_UP_REQUIRED');
    const done = await run(org, 'finance.payment', p.proposal.args, { confirm: true, stepUp: token });
    expect(done.status).toBe(200);
    expect(done.body.data.title).toBe('Payment recorded');
    const docs = (await api.get(`${V}/billing/docs/${p.proposal.args.docId}`).set(org.auth)).body.data;
    expect(docs.amountPaid).toBe(50000);
    expect(inv.id).toBeTruthy();
    expect((await setMango(org, { maxLevel: 3 })).status).toBe(200);
  });

  it('delegates a to-do to a team and follows it up at level 5', async () => {
    const sales2 = await addMember(org, 'sales_executive');
    const p = (await run(org, 'tasks.delegate', { title: 'Follow up the camera quotations', to: 'the sales team' })).body.data;
    expect(p.proposal.args.userIds.sort()).toEqual([sales.id, sales2.id].sort());
    expect(p.stats.find((s) => s.label === 'Follow-up').value).toBe('Off');
    // Someone without tasks.assign cannot hand out to-dos.
    expect((await run(sales, 'tasks.delegate', { title: 'x x', to: 'technicians' })).status).toBe(403);
    expect((await setMango(org, { maxLevel: 5 })).status).toBe(200);
    const done = (await run(org, 'tasks.delegate', p.proposal.args, { confirm: true })).body.data;
    expect(done.done).toBe(true);
    const myTasks = (await api.get(`${V}/tasks?date=${p.proposal.args.date}&userId=me`).set(sales.auth)).body.data;
    const task = myTasks.items.find((x) => x.title === 'Follow up the camera quotations');
    expect(task).toBeTruthy();
    const status = (await run(org, 'tasks.delegations')).body.data;
    expect(status.rows[0]).toMatchObject({ title: 'Follow up the camera quotations', right: 'Open' });
    // Everyone finishes: the job tells the person who delegated.
    const other = (await api.get(`${V}/tasks?date=${p.proposal.args.date}&userId=me`).set(sales2.auth)).body.data.items.find((x) => x.title === 'Follow up the camera quotations');
    for (const [who, tk] of [[sales, task], [sales2, other]]) expect((await api.patch(`${V}/tasks/${tk.id || tk._id}`).set(who.auth).send({ done: true })).status).toBe(200);
    const { delegationJob } = await import('../src/modules/assist/jobs.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const tenantId = org.user.tenantId;
    const mongoose = (await import('mongoose')).default;
    const tid = new mongoose.Types.ObjectId(String(tenantId));
    await runWithTenant(tid, () => delegationJob.run({ tenantId: tid, now: new Date() }));
    const notes = (await api.get(`${V}/notifications`).set(org.auth)).body.data;
    expect(JSON.stringify(notes)).toContain('All done: Follow up the camera quotations');
    expect((await setMango(org, { maxLevel: 3 })).status).toBe(200);
  });

  it('remembers, finds and forgets notes; company notes need settings permission', async () => {
    const p = (await run(sales, 'memory.save', { text: 'Sample Traders pays on the 10th of every month' })).body.data;
    expect(p.proposal.needs).toBe('confirm');
    expect((await run(sales, 'memory.save', { text: 'For everyone', scope: 'company' })).status).toBe(403);
    expect((await run(sales, 'memory.save', p.proposal.args, { confirm: true })).body.data.done).toBe(true);
    expect((await run(org, 'memory.save', { text: 'Office closes at 7 pm on Saturdays', scope: 'company' }, { confirm: true })).status).toBe(200);
    const found = (await run(sales, 'memory.find', { q: 'when does sample traders pay' })).body.data;
    expect(found.rows[0].title).toBe('Sample Traders pays on the 10th of every month');
    // Someone else's personal note stays theirs; the company note is everyone's.
    const otherFind = (await run(tech, 'memory.find', { q: 'sample traders pays' })).body.data;
    expect(otherFind.empty).toBe(true);
    expect((await run(tech, 'memory.find', { q: 'saturdays' })).body.data.rows[0].title).toContain('7 pm');
    // A company note cannot be forgotten without settings permission.
    expect((await run(sales, 'memory.forget', { q: 'saturdays' })).body.data.empty).toBe(true);
    const f = (await run(sales, 'memory.forget', { q: 'sample traders' })).body.data;
    expect(f.proposal.args.id).toMatch(/^[a-f0-9]{24}$/);
    expect((await run(sales, 'memory.forget', f.proposal.args, { confirm: true })).body.data.done).toBe(true);
    expect((await run(sales, 'memory.find', { q: 'sample traders pays' })).body.data.empty).toBe(true);
  });

  it('keeps Tamil and Hindi words whole in notes and names, and finds a Tamil note', async () => {
    // A vowel sign belongs to its letter: "கேமரா" is one word, not "க" and "மர".
    expect(wordsOf('கேமரா விலை ஜனவரியில் உயரும்')).toEqual(['கேமரா', 'விலை', 'ஜனவரியில்', 'உயரும்']);
    expect(wordsOf('सोमवार को भुगतान')).toEqual(['सोमवार', 'को', 'भुगतान']);
    expect(nameWords('Dr. ரவி சங்கர்')).toEqual(['ரவி', 'சங்கர்']);
    const text = 'கேமரா விலை ஜனவரியில் உயரும்';
    const p = (await run(sales, 'memory.save', { text })).body.data;
    expect((await run(sales, 'memory.save', p.proposal.args, { confirm: true })).body.data.done).toBe(true);
    expect((await run(sales, 'memory.find', { q: 'கேமரா விலை' })).body.data.rows[0].title).toBe(text);
  });

  it('gives the business summary and what needs attention from the records', async () => {
    const s = (await run(org, 'exec.summary')).body.data;
    expect(s.title).toMatch(/^Business summary/);
    expect(s.rows.map((r) => r.title)).toEqual(expect.arrayContaining(['Sales', 'Outstanding', 'Enquiries', 'Overdue payments', 'Follow-ups overdue']));
    // One figure from each part, with a short label.
    expect(s.stats.map((x) => x.label)).toEqual(['Sales this month', 'Outstanding', 'Absent today', 'Pending enquiries']);
    const a = (await run(org, 'exec.insights')).body.data;
    expect(a.rows.find((r) => r.title === 'Follow-ups overdue').sub).toBe('1 lead past the follow-up date');
    // A technician gets only their own share: no money, no leads.
    const techSummary = (await run(tech, 'exec.summary')).body.data;
    expect(techSummary.rows.map((r) => r.title)).not.toContain('Outstanding');
    expect(techSummary.rows.map((r) => r.title)).not.toContain('Overdue payments');
  });

  it('sends the morning briefing once a day to people who manage settings', async () => {
    expect((await setMango(org, { briefing: { on: true, time: '00:00' } })).status).toBe(200);
    const { briefingJob } = await import('../src/modules/assist/jobs.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const mongoose = (await import('mongoose')).default;
    const tid = new mongoose.Types.ObjectId(String(org.user.tenantId));
    await runWithTenant(tid, () => briefingJob.run({ tenantId: tid, now: new Date() }));
    await runWithTenant(tid, () => briefingJob.run({ tenantId: tid, now: new Date() }));
    const mine = (await api.get(`${V}/notifications`).set(org.auth)).body.data;
    expect(JSON.stringify(mine).split('Your morning briefing').length - 1).toBe(1);
    expect(JSON.stringify((await api.get(`${V}/notifications`).set(sales.auth)).body.data)).not.toContain('Your morning briefing');
    expect((await setMango(org, { briefing: { on: false, time: '09:00' } })).status).toBe(200);
  });
});

describe('Mango voice profiles', () => {
  let org, sales;
  const base = Array.from({ length: 40 }, (_, k) => (k < 19 ? 10 - k : k < 38 ? 15 : k === 38 ? 7 : 0.6));
  const near = (d) => base.map((x, k) => (k < 19 ? x + d * (k % 2 ? 1 : -1) : x));
  beforeAll(async () => {
    org = await newOrg('Voice');
    sales = await addMember(org, 'sales_executive');
  });

  it('keeps the owner’s profile encrypted and matches their voice', async () => {
    expect((await api.post(`${V}/assist/voice`).set(org.auth).send({ prints: [base, near(0.5), near(-0.5)] })).status).toBe(422); // no consent
    const r = await api.post(`${V}/assist/voice`).set(org.auth).send({ prints: [base, near(0.5), near(-0.5)], consent: true });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ allowed: true, enrolled: true, lock: true, samples: 3 });
    const { MangoVoice } = await import('../src/modules/assist/models.js');
    const raw = await MangoVoice.findOne({}).select('+profile').setOptions({ crossTenant: true }).lean();
    expect(raw.profile).not.toContain('mean');
    const check = (print) => api.post(`${V}/assist/voice/check`).set(org.auth).send({ print }).then((x) => x.body.data);
    expect(await check(near(0.3))).toEqual({ enrolled: true, match: true });
    expect(await check(near(9))).toEqual({ enrolled: true, match: false });
    expect(await check(base.map((x, k) => (k === 38 ? 8 : x)))).toEqual({ enrolled: true, match: false }); // another pitch
    expect((await api.patch(`${V}/assist/voice`).set(org.auth).send({ lock: false })).body.data.lock).toBe(false);
  });

  it('employees keep a profile only when the company allows it; deleting removes it', async () => {
    expect((await api.post(`${V}/assist/voice`).set(sales.auth).send({ prints: [base, near(0.5), near(-0.5)], consent: true })).status).toBe(403);
    expect((await setMango(org, { employeeVoices: true })).status).toBe(200);
    expect((await api.post(`${V}/assist/voice`).set(sales.auth).send({ prints: [base, near(0.5), near(-0.5)], consent: true })).status).toBe(200);
    expect((await api.get(`${V}/assist/voice/profiles`).set(sales.auth)).status).toBe(403);
    const list = (await api.get(`${V}/assist/voice/profiles`).set(org.auth)).body.data.profiles;
    expect(list).toHaveLength(2);
    expect((await api.delete(`${V}/assist/voice/profiles/${sales.id}`).set(org.auth)).status).toBe(200);
    expect((await api.get(`${V}/assist/voice`).set(sales.auth)).body.data.enrolled).toBe(false);
    expect((await api.delete(`${V}/assist/voice`).set(org.auth)).body.data.enrolled).toBe(false);
    expect((await api.delete(`${V}/assist/voice`).set(org.auth)).status).toBe(404);
    // Readings too different from each other are refused.
    expect((await api.post(`${V}/assist/voice`).set(org.auth).send({ prints: [base, near(12), near(-12)], consent: true })).status).toBe(400);
  });
});

describe('Mango’s service ticket form', () => {
  let org;
  beforeAll(async () => {
    org = await newOrg('Ticket form');
  });

  it('finds the customer by name or takes the open customer page, then saves through the ticket endpoint', async () => {
    const forms = (await api.get(`${V}/assist/forms`).set(org.auth)).body.data.forms;
    const svc = forms.find((f) => f.key === 'service');
    expect(svc).toMatchObject({ title: 'service ticket', post: '/services', open: '/services/:id' });
    expect(svc.fields.find((f) => f.name === 'customerId')).toMatchObject({ kind: 'customer', required: true, ask: true });
    const a = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Sample Stores', phone: '9840070201' })).body.data;
    await api.post(`${V}/customers`).set(org.auth).send({ name: 'Sample Stores Annexe', phone: '9840070202' });
    const check = (value) => api.post(`${V}/assist/forms/service/check`).set(org.auth).send({ field: 'customerId', value }).then((r) => r.body.data);
    expect(await check('sample stores')).toEqual({ ok: true, value: a.id, display: 'Sample Stores' });
    expect(await check(a.id)).toEqual({ ok: true, value: a.id, display: 'Sample Stores' });
    const several = await check('Sample');
    expect(several.ok).toBe(false);
    expect(several.choices).toHaveLength(2);
    expect((await check('Nobody')).error).toContain('no customer');
    expect((await api.post(`${V}/services`).set(org.auth).send({ customerId: a.id, issueType: 'No display', priority: 'High' })).status).toBe(201);
  });
});
