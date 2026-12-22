import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Service, Payment, Tenant } from '../src/models/index.js';
import { resolveRange } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';
const DESK = `${V}/dashboard/service-desk`;
const DAY = 864e5;
const istDay = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const daysAgo = (n) => new Date(Date.now() - n * DAY);
const thisMonth = () => istDay(new Date()).slice(0, 7);
const MONEY = ['collected', 'money14', 'paymentsToday', 'serviceCharges'];

async function ticket(org, body) {
  const r = await api.post(`${V}/services`).set(org.auth).send({ customer: { name: `Cust ${Math.random().toString(36).slice(2, 7)}`, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` }, ...body });
  expect(r.status).toBe(201);
  return r.body.data;
}
/** Puts a ticket in the exact state a fixture needs (dates, status, crew, money in paise). */
const shape = (org, t, set) => Service.updateOne({ tenantId: org.user.tenantId, _id: t.id }, { $set: set }, { timestamps: false, overwriteImmutable: true });
const cid = (t) => t.customerId?.id || t.customerId;
const features = async (org, id) => (await api.get(`${V}/users/${id}/features`).set(org.auth)).body.data;

describe('dashboard service desk', () => {
  let org, other, t1, t2, helper, dispatcher, sales, branch, south;
  const T = {};
  const todayStart = () => resolveRange({ range: 'today' }).from;

  beforeAll(async () => {
    org = await newOrg('Desk');
    await setOrgPlan(org, 'enterprise'); // six people: more than a trial's five
    [t1, t2, helper, dispatcher, sales] = await Promise.all([
      addMember(org, 'technician'), addMember(org, 'technician'), addMember(org, 'technician'), addMember(org, 'support_executive'), addMember(org, 'sales_executive'),
    ]);
    // A dispatcher who assigns work but has no money permission.
    const f = await features(org, dispatcher.id);
    expect((await api.put(`${V}/users/${dispatcher.id}/features`).set(org.auth).send({ permissions: f.effective.filter((p) => p !== 'payments.view') })).status).toBe(200);
    branch = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data;
    south = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South' })).body.data;
    const oid = (m) => m.id;
    const now = new Date();
    const old = daysAgo(40); // always in an earlier month and outside the last 14 days

    // Created one after another so "latest" order is the reverse of this list.
    T.s4 = await ticket(org, { issueType: 'Wiring' });
    T.s10 = await ticket(org, { issueType: 'CCTV' });
    T.s8 = await ticket(org, {});
    T.s1 = await ticket(org, { issueType: 'Repair' });
    T.s2 = await ticket(org, { issueType: 'Installation', kind: 'Job' });
    T.s3 = await ticket(org, { issueType: 'Repair', kind: 'Job' });
    T.s5 = await ticket(org, { issueType: 'Inspection', kind: 'Job' });
    T.s6 = await ticket(org, { issueType: 'Networking' });
    T.s7 = await ticket(org, { issueType: 'Repair' });
    T.s9 = await ticket(org, { issueType: 'Installation', kind: 'Job' });
    T.s12 = await ticket(org, { issueType: 'Repair' });

    await Promise.all([
      shape(org, T.s1, { status: 'New', technicianId: null }),
      shape(org, T.s2, { status: 'New', technicianId: null }),
      shape(org, T.s3, { status: 'Assigned', technicianId: oid(t1), helperId: oid(helper), history: [{ from: 'New', to: 'Assigned', at: now }] }),
      shape(org, T.s4, { status: 'In Progress', technicianId: oid(t1), branchId: branch.id, createdAt: old, history: [{ from: 'New', to: 'Assigned', at: old }] }),
      shape(org, T.s5, { status: 'Work Pending', technicianId: oid(t2), helperId: oid(t1) }),
      shape(org, T.s6, { status: 'Awaiting Payment', technicianId: oid(t2), charges: 150000, discount: 10000, paid: 40000, doneAt: now }),
      shape(org, T.s7, { status: 'Resolved', technicianId: oid(t1), helperId: oid(helper), charges: 100000, paid: 120000, doneAt: now, completedAt: now }),
      shape(org, T.s8, { status: 'Resolved', technicianId: null, createdAt: daysAgo(5), completedAt: daysAgo(3) }),
      shape(org, T.s9, { status: 'Cancelled', technicianId: oid(t1), charges: 50000 }),
      shape(org, T.s10, { status: 'Resolved', technicianId: oid(t1), helperId: oid(t2), branchId: south.id, createdAt: old, doneAt: old, completedAt: old }),
      shape(org, T.s12, { status: 'New', deletedAt: now }),
    ]);

    const tid = org.user.tenantId;
    const at = (s) => new Date(todayStart().getTime() + s * 1000);
    await Payment.create([
      { tenantId: tid, customerId: cid(T.s6), serviceId: T.s6.id, amount: 25000, mode: 'UPI', receivedAt: at(1), receivedBy: t2.id },
      { tenantId: tid, customerId: cid(T.s6), serviceId: T.s6.id, amount: 15000, mode: 'Cash', receivedAt: at(2) },
      { tenantId: tid, customerId: cid(T.s1), amount: 60000, mode: 'Card', receivedAt: at(3) },
      { tenantId: tid, customerId: cid(T.s1), amount: 99900, mode: 'Cash', receivedAt: daysAgo(40) },
      { tenantId: tid, customerId: cid(T.s1), amount: 70000, mode: 'Cash', receivedAt: at(4), deletedAt: new Date() },
    ]);

    // Another company with its own ticket and technician.
    other = await newOrg('OtherDesk');
    other.tech = await addMember(other, 'technician');
    const o = await ticket(other, { issueType: 'Repair', kind: 'Job', technicianId: other.tech.id });
    expect(o.status).toBe('Assigned');
  });

  it('counts tiles, the last 14 days, open tickets, issue types, workload and latest from the fixtures', async () => {
    const r = await api.get(DESK).set(org.auth);
    expect(r.status).toBe(200);
    const d = r.body.data;
    const s8ThisMonth = istDay(daysAgo(3)).slice(0, 7) === thisMonth();
    expect(d.tiles).toEqual({
      new: 2, notAssigned: 2, assigned: 1, inProgress: 1, workPending: 1, openJobs: 3, awaitingPayment: 1,
      resolvedThisMonth: 1 + (s8ThisMonth ? 1 : 0),
    });
    expect(d.openNow).toEqual([
      { status: 'New', n: 2 }, { status: 'Assigned', n: 1 }, { status: 'In Progress', n: 1 }, { status: 'Work Pending', n: 1 }, { status: 'Awaiting Payment', n: 1 },
    ]);

    // Last 14 IST days, oldest first, today last.
    expect(d.tickets14).toHaveLength(14);
    expect(d.tickets14[13].day).toBe(istDay(new Date()));
    expect(d.tickets14[0].day).toBe(istDay(daysAgo(13)));
    const on = (n) => d.tickets14.find((x) => x.day === istDay(daysAgo(n)));
    expect(on(0)).toMatchObject({ opened: 7, finished: 2 }); // s1 s2 s3 s5 s6 s7 s9 opened; s6 s7 done
    expect(on(5)).toMatchObject({ opened: 1, finished: 0 }); // s8 opened
    expect(on(3)).toMatchObject({ opened: 0, finished: 1 }); // s8 resolved without doneAt
    expect(d.tickets14.reduce((a, x) => a + x.opened, 0)).toBe(8);
    expect(d.tickets14.reduce((a, x) => a + x.finished, 0)).toBe(3);

    // Top five named types; Wiring and the blank one merge into Other. The deleted ticket is not counted.
    expect(d.issueTypes).toEqual({
      total: 10,
      items: [
        { type: 'Repair', n: 3 }, { type: 'Installation', n: 2 }, { type: 'CCTV', n: 1 }, { type: 'Inspection', n: 1 }, { type: 'Networking', n: 1 },
        { type: 'Other', n: 2, other: true },
      ],
    });

    expect(d.workload.map((w) => [w.id, w.n])).toEqual([[t1.id, 2], [t2.id, 1]]);
    expect(d.workload[0].branches).toEqual(['North']);

    expect(d.latest.map((x) => x.id)).toEqual([T.s9.id, T.s7.id, T.s6.id, T.s5.id, T.s3.id]);
    const s3 = d.latest.find((x) => x.id === T.s3.id);
    expect(s3).toMatchObject({ ticketNo: T.s3.ticketNo, kind: 'Job', status: 'Assigned', issueType: 'Repair', technician: expect.stringMatching(/^technician/), helper: expect.stringMatching(/^technician/) });
    expect(s3.customer.name).toMatch(/^Cust /);
  });

  it('adds money for payments.view / billing.view: today, this month, 14 days, today\'s list and service-charge collection', async () => {
    const d = (await api.get(DESK).set(org.auth)).body.data;
    expect(d.collected).toEqual({ today: 100000, payments: 3, customers: 2, month: 100000, monthPayments: 3 });
    expect(d.money14).toHaveLength(14);
    expect(d.money14[13]).toEqual({ day: istDay(new Date()), total: 100000, n: 3 });
    expect(d.money14.reduce((a, x) => a + x.total, 0)).toBe(100000);
    expect(d.paymentsToday.map((p) => [p.amount, p.mode])).toEqual([[60000, 'Card'], [15000, 'Cash'], [25000, 'UPI']]);
    expect(d.paymentsToday[2]).toMatchObject({ for: { kind: 'ticket', id: T.s6.id, ref: `#${T.s6.ticketNo}` }, receivedBy: expect.stringMatching(/^technician/) });
    expect(d.paymentsToday[0].for).toBeNull();
    // Tickets opened this month, not cancelled: s6 billed 1500 − 100, paid 400; s7 billed 1000, paid capped at 1000.
    expect(d.serviceCharges).toMatchObject({ billed: 240000, paid: 140000, outstanding: 100000 });
  });

  it('gives the crew table for the month to services.assign, with the documented definitions', async () => {
    const d = (await api.get(DESK).set(org.auth)).body.data;
    expect(d.crew.month).toBe(thisMonth());
    const row = (u) => d.crew.rows.find((x) => x.id === u.id);
    expect(row(t1)).toMatchObject({
      openAsTech: 2, openAsHelper: 1, // s3 s4 as technician, s5 as helper
      inMonth: { finishedAsTech: 1, assignedAsTech: 2, finishedAsHelper: 0, assignedAsHelper: 1 }, // s7 done; s3 s7 given (s9 cancelled, s4 older)
      allTime: { finishedAsTech: 2, finishedAsHelper: 0 }, // s7 s10
    });
    expect(row(t2)).toMatchObject({ openAsTech: 1, openAsHelper: 0, inMonth: { finishedAsTech: 1, assignedAsTech: 2, finishedAsHelper: 0, assignedAsHelper: 0 }, allTime: { finishedAsTech: 1, finishedAsHelper: 1 } });
    expect(row(helper)).toMatchObject({ openAsTech: 0, openAsHelper: 1, inMonth: { finishedAsHelper: 1, assignedAsHelper: 2 }, allTime: { finishedAsHelper: 1 } });
    // Dispatchers without field work are left out.
    expect(row(dispatcher)).toBeUndefined();
    expect(row({ id: org.user.id })).toBeUndefined();

    const prev = istDay(daysAgo(40)).slice(0, 7);
    const p = (await api.get(`${DESK}?month=${prev}`).set(org.auth)).body.data;
    expect(p.crew.month).toBe(prev);
    expect(p.crew.rows.find((x) => x.id === t1.id).inMonth).toEqual({ finishedAsTech: 1, assignedAsTech: 2, finishedAsHelper: 0, assignedAsHelper: 0 }); // s10 done; s4 s10 given
    expect(p.crew.rows.find((x) => x.id === t2.id).inMonth).toEqual({ finishedAsTech: 0, assignedAsTech: 0, finishedAsHelper: 1, assignedAsHelper: 1 });
    // Live figures do not change with the month.
    expect(p.tiles).toEqual(d.tiles);
  });

  it('lists one person\'s open jobs with their role on each', async () => {
    const r = await api.get(`${DESK}/crew/${t1.id}`).set(org.auth);
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.user).toMatchObject({ id: t1.id });
    expect(d).toMatchObject({ month: thisMonth(), openAsTech: 2, openAsHelper: 1, inMonth: { finishedAsTech: 1, assignedAsTech: 2 }, allTime: { finishedAsTech: 2 } });
    const jobs = Object.fromEntries(d.openJobs.map((j) => [j.id, j]));
    expect(Object.keys(jobs).sort()).toEqual([T.s3.id, T.s4.id, T.s5.id].sort());
    expect(jobs[T.s3.id]).toMatchObject({ role: 'technician', status: 'Assigned', ticketNo: T.s3.ticketNo });
    expect(jobs[T.s4.id]).toMatchObject({ role: 'technician', status: 'In Progress', branch: 'North' });
    expect(jobs[T.s5.id]).toMatchObject({ role: 'helper', status: 'Work Pending' });
    expect(jobs[T.s5.id].customer.name).toMatch(/^Cust /);
  });

  it('shows an own-scope technician only their tickets, without money or crew', async () => {
    const r = await api.get(DESK).set(t1.auth);
    expect(r.status).toBe(200);
    const d = r.body.data;
    // t1 is on s3 s4 s5(helper) s7 s9 s10.
    expect(d.tiles).toEqual({ new: 0, notAssigned: 0, assigned: 1, inProgress: 1, workPending: 1, openJobs: 2, awaitingPayment: 0, resolvedThisMonth: 1 });
    expect(d.issueTypes.total).toBe(6);
    expect(d.latest.map((x) => x.id)).toEqual([T.s9.id, T.s7.id, T.s5.id, T.s3.id, expect.any(String)]);
    for (const x of d.latest) expect([T.s3, T.s4, T.s5, T.s7, T.s9, T.s10].map((s) => s.id)).toContain(x.id);
    expect(d.workload.map((w) => [w.id, w.n])).toEqual([[t1.id, 2], [t2.id, 1]]); // t2 leads s5, which t1 helps on
    for (const k of [...MONEY, 'crew']) expect(d).not.toHaveProperty(k);
    expect((await api.get(`${DESK}/crew/${t1.id}`).set(t1.auth)).status).toBe(403);
  });

  it('leaves money out without payments.view or billing.view, and keeps crew for services.assign', async () => {
    const d = (await api.get(DESK).set(dispatcher.auth)).body.data;
    for (const k of MONEY) expect(d).not.toHaveProperty(k);
    expect(d.crew.rows.find((x) => x.id === t1.id).openAsTech).toBe(2);
    expect((await api.get(`${DESK}/crew/${t1.id}`).set(dispatcher.auth)).status).toBe(200);
  });

  it('refuses people without services.view (403) and bad months (422)', async () => {
    expect((await api.get(DESK).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${DESK}/crew/${t1.id}`).set(sales.auth)).status).toBe(403);
    const [y, m] = thisMonth().split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    expect((await api.get(`${DESK}?month=${next}`).set(org.auth)).status).toBe(422);
    expect((await api.get(`${DESK}?month=2026-13`).set(org.auth)).status).toBe(422);
    expect((await api.get(`${DESK}?month=bad`).set(org.auth)).status).toBe(422);
    expect((await api.get(DESK)).status).toBe(401);
  });

  it('narrows to the branch being viewed (tickets with no branch show under All branches only)', async () => {
    const north = (await api.get(DESK).set(org.auth).set('X-Branch', branch.id)).body.data;
    expect(north.issueTypes.total).toBe(1); // s4 only; s10 is South's
    const southView = (await api.get(DESK).set(org.auth).set('X-Branch', south.id)).body.data;
    expect(southView.issueTypes.total).toBe(1); // s10 only; s4 is North's
    expect(southView.tiles.inProgress).toBe(0);
    // Open work: s4 (In Progress) is North's; South's s10 is finished.
    expect(Object.fromEntries(north.workload.map((w) => [w.id, w.n]))).toEqual({ [t1.id]: 1 });
    expect(southView.workload).toEqual([]);
  });

  it('keeps companies apart', async () => {
    const d = (await api.get(DESK).set(other.auth)).body.data;
    expect(d.tiles).toMatchObject({ new: 0, assigned: 1, openJobs: 1 });
    expect(d.issueTypes.total).toBe(1);
    expect(d.collected).toMatchObject({ today: 0, payments: 0, month: 0 });
    expect(d.serviceCharges).toMatchObject({ billed: 0, paid: 0 });
    expect(d.crew.rows.map((x) => x.id)).toEqual([other.tech.id]);
    expect(d.latest).toHaveLength(1);
    // Someone from another company is unknown here, both ways; a malformed id too.
    expect((await api.get(`${DESK}/crew/${t1.id}`).set(other.auth)).status).toBe(404);
    expect((await api.get(`${DESK}/crew/${other.tech.id}`).set(org.auth)).status).toBe(404);
    expect((await api.get(`${DESK}/crew/not-an-id`).set(org.auth)).status).toBe(404);
  });

  it('is gated by the service plan feature', async () => {
    const z = await newOrg('NoService');
    await Tenant.updateOne({ _id: z.user.tenantId }, { $set: { plan: 'free' } }).setOptions({ crossTenant: true });
    const r = await api.get(DESK).set(z.auth);
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_UPGRADE_REQUIRED');
  });
});
