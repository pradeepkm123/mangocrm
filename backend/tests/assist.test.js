import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

const V = '/api/v1';
const ymdIST = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const summary = async (who, period = 'today') => {
  const r = await api.get(`${V}/assist/summary?period=${period}`).set(who.auth);
  expect(r.status).toBe(200);
  return r.body.data;
};
const addLead = async (who, body = {}) => {
  const r = await api.post(`${V}/leads`).set(who.auth).send({ firstName: 'Lead', phone: `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, ...body });
  expect(r.status).toBe(201);
  return r.body.data;
};
/** Moves a lead's creation time (bypassing the timestamps plugin) to test period bounds. */
async function setCreatedAt(leadId, at) {
  const { Lead } = await import('../src/models/index.js');
  const mongoose = (await import('mongoose')).default;
  await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(leadId) }, { $set: { createdAt: at } });
}

describe('help summary · access', () => {
  let org, sales, sales2, tech, staff, support;
  beforeAll(async () => {
    org = await newOrg('Assist');
    await setOrgPlan(org, 'enterprise'); // six people: more than a trial's five
    [sales, sales2, tech, staff, support] = await Promise.all([
      addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'technician'), addMember(org, 'staff'), addMember(org, 'support_executive'),
    ]);
  });

  it('needs a session and a known period', async () => {
    expect((await api.get(`${V}/assist/summary`)).status).toBe(401);
    expect((await api.get(`${V}/assist/summary?period=year`).set(org.auth)).status).toBe(422);
    const d = await summary(org); // default: today
    expect(d.period).toBe('today');
  });

  it('counts only the leads a sales executive with own scope can open', async () => {
    const today = ymdIST();
    await addLead(sales, { followUp: today });
    await addLead(sales);
    await addLead(org, { assigneeId: sales2.id, followUp: today });
    await addLead(org, { assigneeId: sales2.id, followUp: '2020-01-01' });

    const mine = await summary(sales);
    expect(mine.scope).toBe('own');
    expect(mine.leads).toMatchObject({ added: 2, followUps: { today: 1, overdue: 0 } });
    const theirs = await summary(sales2);
    expect(theirs.leads).toMatchObject({ added: 2, followUps: { today: 1, overdue: 1 } });
    const all = await summary(org);
    expect(all.scope).toBe('all');
    expect(all.leads).toMatchObject({ added: 4, followUps: { today: 2, overdue: 1 } });
  });

  it('counts calls: own for staff, the team for people with calls.view_team', async () => {
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    expect((await api.post(`${V}/calls`).set(sales.auth).send({ phone: '9840011111', direction: 'outgoing', startedAt: at, durationSec: 90 })).status).toBe(201);
    expect((await api.post(`${V}/calls`).set(sales2.auth).send({ phone: '9840022222', direction: 'missed', startedAt: at })).status).toBe(201);
    const mine = await summary(sales);
    expect(mine.calls).toMatchObject({ team: false, total: 1, outgoing: 1, missed: 0 });
    const all = await summary(org);
    expect(all.calls).toMatchObject({ team: true, total: 2, outgoing: 1, missed: 1 });
    // A technician has no Call leads page, so no call figures at all.
    expect((await summary(tech)).calls).toBeUndefined();
  });

  it('gives money figures only to people with billing permission', async () => {
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Summary Customer', phone: '9840033333' })).body.data;
    const quote = await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'Camera', qty: 2, unitPrice: 1000, gstRate: 18 }] });
    expect(quote.status).toBe(201);
    const inv = await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 18 }] });
    expect(inv.status).toBe(201);
    const paid = Math.round(inv.body.data.totals.grandTotal / 200) * 100; // paise; the API takes rupees
    expect((await api.post(`${V}/payments`).set(org.auth).send({ docId: inv.body.data.id, amount: paid / 100, mode: 'UPI' })).status).toBe(201);

    const admin = await summary(org);
    expect(admin.billing).toEqual({
      quotations: { count: 1, value: quote.body.data.totals.grandTotal },
      invoices: { count: 1, value: inv.body.data.totals.grandTotal },
      collected: { count: 1, amount: paid },
      outstanding: { count: 1, amount: inv.body.data.totals.grandTotal - paid },
    });
    // Sales executives have billing.view (the Billing page), so they see the same totals.
    expect((await summary(sales)).billing.invoices.count).toBe(1);

    // No billing.view: technician, staff, and a support executive (Payments only, not Billing).
    for (const who of [tech, staff, support]) {
      const d = await summary(who);
      expect(d.billing).toBeUndefined();
      expect(JSON.stringify(d)).not.toMatch(/collected|outstanding|quotations|invoices/);
    }
  });

  it('removing billing.view from one person removes their money figures', async () => {
    const { User } = await import('../src/models/index.js');
    const mongoose = (await import('mongoose')).default;
    await User.updateOne({ _id: new mongoose.Types.ObjectId(sales2.id), tenantId: new mongoose.Types.ObjectId(org.user.tenantId) }, { $set: { permRevokes: ['billing.view'] } });
    expect((await summary(sales2)).billing).toBeUndefined();
    await User.updateOne({ _id: new mongoose.Types.ObjectId(sales2.id), tenantId: new mongoose.Types.ObjectId(org.user.tenantId) }, { $set: { permRevokes: [] } });
    expect((await summary(sales2)).billing).toBeDefined();
  });

  it('shows staff only what their pages show: their own to-dos and attendance', async () => {
    const today = ymdIST();
    expect((await api.post(`${V}/tasks`).set(staff.auth).send({ title: 'Clean the store', date: today })).status).toBe(403); // staff have no to-do list
    const t1 = await api.post(`${V}/tasks`).set(tech.auth).send({ title: 'Visit site', date: today });
    expect(t1.status).toBe(201);
    await api.post(`${V}/tasks`).set(tech.auth).send({ title: 'Old job', date: '2020-01-01' });
    await api.patch(`${V}/tasks/${t1.body.data.id}`).set(tech.auth).send({ done: true });
    await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Someone else', date: today });

    const t = await summary(tech);
    expect(t.tasks).toEqual({ done: 1, open: 1, overdue: 1 });
    expect(t.leads).toBeUndefined();
    expect(t.services).toMatchObject({ opened: 0, completed: 0 });

    expect((await api.post(`${V}/attendance/check-in`).set(staff.auth).send({ lat: 13.0605, lng: 80.2497, accuracy: 12 })).status).toBe(201);
    const s = await summary(staff);
    expect(s.attendance.me).toMatchObject({ status: 'present' });
    expect(s.attendance.me.in).toMatch(/^\d{2}:\d{2}$/);
    expect(s.attendance.team).toBeUndefined(); // no team view for staff
    expect(s.tasks).toBeUndefined();
    expect(Object.keys(s).filter((k) => !['period', 'from', 'to', 'today', 'scope'].includes(k))).toEqual(['attendance']);

    const admin = await summary(org);
    expect(admin.attendance.team.today.people).toBeGreaterThanOrEqual(6);
    expect(admin.attendance.team.today.in + admin.attendance.team.today.late).toBeGreaterThanOrEqual(1);
    expect(admin.attendance.team.waiting).toBe(0);

    const month = await summary(staff, 'month');
    expect(month.attendance.me.present).toBeGreaterThanOrEqual(1);
    const adminMonth = await summary(org, 'month');
    expect(adminMonth.attendance.team.month.presentDays).toBeGreaterThanOrEqual(1);
  });

  it('follows the plan: modules outside the plan are left out', async () => {
    const { Tenant } = await import('../src/models/index.js');
    const free = await newOrg('Free plan');
    await addLead(free);
    await Tenant.updateOne({ _id: free.user.tenantId }, { $set: { plan: 'free', subscription: {} } }).setOptions({ crossTenant: true });
    const d = await summary(free);
    for (const k of ['leads', 'calls', 'services', 'field', 'billing']) expect(d[k]).toBeUndefined();
    expect(d.attendance).toBeDefined();
  });
});

describe('help summary · tenants and IST periods', () => {
  let a, b;
  beforeAll(async () => {
    [a, b] = await Promise.all([newOrg('Bounds A'), newOrg('Bounds B')]);
  });

  it('never counts another organization’s records', async () => {
    await addLead(a);
    await Promise.all([addLead(b), addLead(b), addLead(b)]);
    expect((await summary(a)).leads.added).toBe(1);
    expect((await summary(b)).leads.added).toBe(3);
    expect((await summary(a, 'month')).leads.added).toBe(1);
  });

  it('uses India time for today and this month', async () => {
    const today = ymdIST();
    const month = today.slice(0, 7);
    const dayStart = Date.parse(`${today}T00:00:00+05:30`);
    const monthStart = Date.parse(`${month}-01T00:00:00+05:30`);
    const org = await newOrg('Bounds C');
    const times = [dayStart - 1000, dayStart, monthStart - 1000, monthStart];
    for (const at of times) {
      const l = await addLead(org);
      await setCreatedAt(l.id, new Date(at));
    }
    const d = await summary(org);
    expect(d).toMatchObject({ period: 'today', from: today, to: today, today });
    // 23:59:59 IST yesterday is out, 00:00 IST today is in (and the month start too when today is the 1st).
    expect(d.leads.added).toBe(times.filter((t) => t >= dayStart).length);

    const m = await summary(org, 'month');
    const [y, mo] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    expect(m).toMatchObject({ period: 'month', from: `${month}-01`, to: last });
    expect(m.leads.added).toBe(times.filter((t) => t >= monthStart).length);
  });
});
