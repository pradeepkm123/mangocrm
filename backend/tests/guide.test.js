import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { dateClass, score, sortItems, nextOf, toMin } from '../src/modules/guide/rules.js';

useTestApp();

const V = '/api/v1';
const ymdIST = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const today = ymdIST();
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const futureWorking = Array.from({ length: 30 }, (_, i) => addDays(today, i + 7)).filter((d) => dow(d) !== 0);

const guide = async (who) => {
  const r = await api.get(`${V}/guide/today`).set(who.auth);
  expect(r.status).toBe(200);
  return r.body.data;
};
const kinds = (g) => [...new Set(g.items.map((i) => i.kind))];
const addLead = async (who, body = {}) => {
  const r = await api.post(`${V}/leads`).set(who.auth).send({ firstName: 'Guide', lastName: 'Lead', phone: `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, ...body });
  expect(r.status).toBe(201);
  return r.body.data;
};
const addCustomer = async (who, name = 'Guide Customer') => {
  const r = await api.post(`${V}/customers`).set(who.auth).send({ name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
  expect(r.status).toBe(201);
  return r.body.data;
};

describe('guide · priority rules (pure)', () => {
  const d = '2026-03-10';
  it('classes a dated commitment by how late it is', () => {
    expect(dateClass({ due: '2026-03-09', today: d, strict: true })).toBe('critical');
    expect(dateClass({ due: '2026-03-09', today: d })).toBe('high');
    expect(dateClass({ due: '2026-03-09', today: d, important: true })).toBe('critical');
    expect(dateClass({ due: '2026-03-08', today: d })).toBe('critical');
    expect(dateClass({ due: d, today: d })).toBe('high');
    expect(dateClass({ due: '2026-03-13', today: d })).toBe('upcoming');
    expect(dateClass({ due: '2026-03-14', today: d })).toBeNull();
    expect(dateClass({ today: d })).toBe('normal');
  });
  it('orders by class, then lateness and a manager’s assignment, then date; next skips upcoming', () => {
    const it = (key, priority, s, due) => ({ key, priority, score: s, due });
    const list = sortItems([it('u', 'upcoming', 99, '2026-03-11'), it('h1', 'high', 0, d), it('h2', 'high', score({ assignedByOther: true }), d), it('c', 'critical', score({ overdueDays: 1 }), '2026-03-09')]);
    expect(list.map((i) => i.key)).toEqual(['c', 'h2', 'h1', 'u']);
    expect(nextOf(list).key).toBe('c');
    expect(nextOf([it('u', 'upcoming', 0, d)]).key).toBe('u');
    expect(nextOf([])).toBeNull();
    expect(score({ overdueDays: 500 })).toBe(600);
    expect(toMin('09:30')).toBe(570);
    expect(toMin('9:30')).toBeNull();
  });
});

describe('guide · who sees what', () => {
  let org, sales, sales2, tech;
  beforeAll(async () => {
    org = await newOrg('Guide');
    await setOrgPlan(org, 'enterprise');
    [sales, sales2, tech] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'technician')]);
  });

  it('needs a session', async () => {
    expect((await api.get(`${V}/guide/today`)).status).toBe(401);
  });

  it('greets a first visit once and starts in Smart mode with voice off', async () => {
    const first = await guide(sales);
    expect(first.firstVisit).toBe(true);
    expect(first.prefs).toEqual({ mode: 'smart', voice: false, lang: 'en' });
    expect(first.user.name).toMatch(/sales_executive/);
    expect((await guide(sales)).firstVisit).toBe(false);
  });

  it('puts an overdue customer follow-up first, as critical, for its own salesperson only', async () => {
    const late = await addLead(sales, { firstName: 'Overdue', followUp: addDays(today, -2) });
    await addLead(sales, { firstName: 'Today', followUp: today });
    await addLead(sales, { firstName: 'Soon', followUp: addDays(today, 2) });
    await addLead(sales2, { firstName: 'Other', followUp: addDays(today, -1) });

    const g = await guide(sales);
    const fu = g.items.filter((i) => i.kind === 'followup');
    expect(fu.map((i) => i.params.name)).toEqual(['Overdue Lead', 'Today Lead', 'Soon Lead']);
    expect(fu.map((i) => i.priority)).toEqual(['critical', 'high', 'upcoming']);
    expect(fu[0]).toMatchObject({ overdueDays: 2, record: { type: 'lead', id: late.id }, action: { to: `/leads/${late.id}` }, guide: 'log-followup' });
    // After shift start an unmarked check-in is the one thing that outranks it.
    const firstWork = g.items.find((i) => i.kind !== 'checkin');
    expect(firstWork.key).toBe(fu[0].key);
    expect([fu[0].key, g.items.find((i) => i.kind === 'checkin')?.key]).toContain(g.next.key);
    expect(g.counts.overdue).toBeGreaterThanOrEqual(1);
    // Never another salesperson's lead.
    expect(g.items.some((i) => i.params?.name === 'Other Lead')).toBe(false);

    // The Super Admin (scope all) is not told to do the salespeople's follow-ups: a team count instead.
    const admin = await guide(org);
    expect(admin.items.filter((i) => i.kind === 'followup')).toHaveLength(0);
    expect(admin.items.find((i) => i.kind === 'team-followups')).toMatchObject({ count: 2, priority: 'normal' });
  });

  it('gives a technician job work and nothing from pages they cannot open', async () => {
    const cust = await addCustomer(org, 'Tech Customer');
    const s = await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Camera not working' });
    expect(s.status).toBe(201);
    const admin = await guide(org);
    expect(admin.items.find((i) => i.kind === 'ticket-assign' && i.record.id === s.body.data.id)).toMatchObject({ priority: 'high', guide: 'assign-technician' });

    expect((await api.post(`${V}/services/${s.body.data.id}/assign`).set(org.auth).send({ technicianId: tech.id })).status).toBe(200);
    const g = await guide(tech);
    expect(g.items.find((i) => i.kind === 'job-start')).toMatchObject({ record: { id: s.body.data.id }, action: { to: `/services/${s.body.data.id}` } });
    for (const k of ['followup', 'team-followups', 'invoice-overdue', 'quote-convert', 'ticket-assign', 'leads-unassigned', 'leave-decide']) expect(kinds(g)).not.toContain(k);

    // The admin's ticket-assign item left the list with proof: it is counted as done.
    const after = await guide(org);
    expect(after.items.some((i) => i.kind === 'ticket-assign' && i.record.id === s.body.data.id)).toBe(false);
    expect(after.completed.find((c) => c.kind === 'ticket-assign')).toMatchObject({ how: 'Technician assigned' });
  });
});

describe('guide · verified completion and the day plan', () => {
  let org, sales;
  beforeAll(async () => {
    org = await newOrg('GuideDone');
    sales = await addMember(org, 'sales_executive');
  });

  it('ranks work assigned by a manager and counts it done only when the to-do is ticked', async () => {
    const t = await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Send brochure to Ravi', date: today, assigneeId: sales.id, priority: 'High' });
    expect(t.status).toBe(201);
    let g = await guide(sales);
    const it = g.items.find((i) => i.record?.id === t.body.data.id);
    expect(it).toMatchObject({ kind: 'task', priority: 'high' });
    expect(it.reason).toMatch(/assigned by Admin/);
    expect(g.progress).toMatchObject({ done: 0 });

    // Moving the date is not doing the work: the item leaves today's list as "gone", not done.
    const moved = await api.post(`${V}/tasks`).set(sales.auth).send({ title: 'Call back later', date: today });
    await guide(sales);
    expect((await api.patch(`${V}/tasks/${moved.body.data.id}`).set(sales.auth).send({ date: addDays(today, 10) })).status).toBe(200);

    expect((await api.patch(`${V}/tasks/${t.body.data.id}`).set(sales.auth).send({ done: true })).status).toBe(200);
    g = await guide(sales);
    expect(g.items.some((i) => i.record?.id === t.body.data.id)).toBe(false);
    expect(g.completed).toHaveLength(1);
    expect(g.completed[0]).toMatchObject({ kind: 'task', how: 'Marked done', title: 'Send brochure to Ravi' });
    expect(g.progress.done).toBe(1);

    const day = await api.get(`${V}/guide/day`).set(sales.auth);
    expect(day.status).toBe(200);
    expect(day.body.data.done.map((d) => d.title)).toEqual(['Send brochure to Ravi']);
    expect(day.body.data.goneWithoutProof).toBe(1);
    expect((await api.get(`${V}/guide/day?date=${addDays(today, 1)}`).set(sales.auth)).status).toBe(400);
  });

  it('counts a follow-up done when the next follow-up date is set', async () => {
    const lead = await addLead(sales, { firstName: 'Mohan', followUp: today });
    let g = await guide(sales);
    expect(g.items.find((i) => i.record?.id === lead.id)?.kind).toBe('followup');
    expect((await api.patch(`${V}/leads/${lead.id}`).set(sales.auth).send({ followUp: addDays(today, 5) })).status).toBe(200);
    g = await guide(sales);
    expect(g.completed.find((c) => c.kind === 'followup')).toMatchObject({ how: `Next follow-up set for ${addDays(today, 5)}` });
  });

  it('suggests the invoice once a quotation is approved, and marks it done after the convert', async () => {
    const cust = await addCustomer(org);
    const q = await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'Router', qty: 1, unitPrice: 2500, gstRate: 18 }] });
    expect(q.status).toBe(201);
    expect((await api.post(`${V}/billing/docs/${q.body.data.id}/status`).set(org.auth).send({ status: 'Approved' })).status).toBe(200);
    let g = await guide(org);
    expect(g.items.find((i) => i.kind === 'quote-convert')).toMatchObject({ priority: 'high', record: { id: q.body.data.id }, guide: 'convert-quotation' });
    const conv = await api.post(`${V}/billing/docs/${q.body.data.id}/convert`).set(org.auth).send({ to: 'invoice' });
    expect([200, 201]).toContain(conv.status);
    g = await guide(org);
    expect(g.items.some((i) => i.kind === 'quote-convert')).toBe(false);
    expect(g.completed.find((c) => c.kind === 'quote-convert')).toMatchObject({ how: 'Invoice made' });
  });

  it('shows a leave request to the person who can decide it, critical when it starts soon', async () => {
    const r = await api.post(`${V}/leave`).set(sales.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[0], reason: 'Family function' });
    expect(r.status).toBe(201);
    const g = await guide(org);
    expect(g.items.find((i) => i.kind === 'leave-decide')).toMatchObject({ priority: 'high', action: { to: '/attendance?tab=requests' } });
    // The applicant is not asked to approve their own request.
    expect(kinds(await guide(sales))).not.toContain('leave-decide');
  });
});

describe('guide · snooze, dismiss, settings and walkthroughs', () => {
  let org, sales;
  beforeAll(async () => {
    org = await newOrg('GuideHide');
    sales = await addMember(org, 'sales_executive');
  });

  it('snoozes, dismisses and restores a recommendation for this person only', async () => {
    await addLead(sales, { firstName: 'Snooze', followUp: today });
    const key = (await guide(sales)).items.find((i) => i.kind === 'followup').key;
    expect((await api.post(`${V}/guide/snooze`).set(sales.auth).send({ key, for: '1h' })).status).toBe(200);
    let g = await guide(sales);
    expect(g.items.some((i) => i.key === key)).toBe(false);
    expect(g.hidden.find((h) => h.key === key)).toMatchObject({ why: 'snoozed' });

    expect((await api.post(`${V}/guide/restore`).set(sales.auth).send({ key })).status).toBe(200);
    expect((await guide(sales)).items.some((i) => i.key === key)).toBe(true);
    expect((await api.post(`${V}/guide/dismiss`).set(sales.auth).send({ key })).status).toBe(200);
    g = await guide(sales);
    expect(g.items.some((i) => i.key === key)).toBe(false);
    expect(g.hidden.find((h) => h.key === key)).toMatchObject({ why: 'dismissed' });

    // Bad input is refused.
    expect((await api.post(`${V}/guide/snooze`).set(sales.auth).send({ key, for: '5y' })).status).toBe(422);
    expect((await api.post(`${V}/guide/dismiss`).set(sales.auth).send({ key: '{"$gt":""}' })).status).toBe(422);
  });

  it('keeps settings per person and validates them', async () => {
    const p = await api.patch(`${V}/guide/prefs`).set(sales.auth).send({ mode: 'beginner', voice: true, lang: 'ta' });
    expect(p.status).toBe(200);
    expect(p.body.data).toEqual({ mode: 'beginner', voice: true, lang: 'ta' });
    expect((await api.get(`${V}/guide/prefs`).set(org.auth)).body.data).toEqual({ mode: 'smart', voice: false, lang: 'en' });
    expect((await api.patch(`${V}/guide/prefs`).set(sales.auth).send({ mode: 'robot' })).status).toBe(422);
    expect((await api.patch(`${V}/guide/prefs`).set(sales.auth).send({ lang: 'fr' })).status).toBe(422);
    expect((await api.patch(`${V}/guide/prefs`).set(sales.auth).send({ admin: true })).status).toBe(422);
  });

  it('remembers an unfinished walkthrough so it can resume after the next sign-in', async () => {
    const put = (id, body) => api.put(`${V}/guide/walkthroughs/${id}`).set(sales.auth).send(body);
    expect((await put('create-lead', { step: 3, status: 'active', path: '/leads' })).status).toBe(200);
    expect((await guide(sales)).resume).toEqual({ id: 'create-lead', step: 3, status: 'active', path: '/leads' });
    // Starting another pauses the first; finishing it leaves the paused one to resume.
    expect((await put('log-followup', { step: 0, status: 'active' })).status).toBe(200);
    expect((await put('log-followup', { step: 4, status: 'done' })).status).toBe(200);
    expect((await guide(sales)).resume).toMatchObject({ id: 'create-lead', status: 'paused' });
    expect((await put('Bad Id!', { step: 0, status: 'active' })).status).toBe(422);
    expect((await put('create-lead', { step: 1, status: 'active', path: 'javascript:alert(1)' })).status).toBe(422);
    // Another person has nothing to resume.
    expect((await guide(org)).resume).toBeNull();
  });
});

describe('guide · organisations never mix', () => {
  it('keeps each organisation’s work and settings apart', async () => {
    const a = await newOrg('GuideA');
    const b = await newOrg('GuideB');
    const cust = await addCustomer(a, 'Only A');
    expect((await api.post(`${V}/services`).set(a.auth).send({ customerId: cust.id, issueType: 'Org A ticket' })).status).toBe(201);
    await addLead(a, { firstName: 'OrgA', followUp: today });
    expect((await api.patch(`${V}/guide/prefs`).set(a.auth).send({ mode: 'expert' })).status).toBe(200);

    const gb = await guide(b);
    expect(gb.items.some((i) => /Org A|OrgA|Only A/.test(JSON.stringify(i)))).toBe(false);
    expect(gb.prefs.mode).toBe('smart');
    const ga = await guide(a);
    expect(ga.items.some((i) => i.kind === 'ticket-assign')).toBe(true);
    // A key from org A means nothing in org B: restoring it there changes nothing for A.
    const key = ga.items.find((i) => i.kind === 'ticket-assign').key;
    expect((await api.post(`${V}/guide/dismiss`).set(b.auth).send({ key })).status).toBe(200);
    expect((await guide(a)).items.some((i) => i.key === key)).toBe(true);
  });
});
