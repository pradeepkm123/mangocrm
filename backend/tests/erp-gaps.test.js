import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, Service, User } from '../src/models/index.js';
import { localDate } from '../src/services/helpers.js';
import { WorkflowRun } from '../src/modules/rules/models.js';

useTestApp();

const V = '/api/v1';
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();

describe('branch on purchases, vendor payments and expenses', () => {
  it('a purchase and an expense take the branch; a branch view lists and adds up its own only', async () => {
    const org = await newOrg('Branch money');
    await setOrgPlan(org, 'enterprise');
    const north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North', code: 'NTH' })).body.data;
    const south = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South', code: 'STH' })).body.data;
    const vendor = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Steel Mart' })).body.data;
    const at = (b) => ({ ...org.auth, 'X-Branch': b });
    const buy = (b, price) => api.post(`${V}/billing/purchases`).set(at(b)).send({ vendorId: vendor.id, items: [{ name: 'Rack', qty: 1, unitPrice: price, gstRate: 18 }] });
    const n = await buy(north.id, 1000);
    const s = await buy(south.id, 3000);
    expect(n.status).toBe(201);
    expect(n.body.data.branchId).toBe(north.id);
    expect(s.body.data.branchId).toBe(south.id);
    const pay = await api.post(`${V}/billing/purchases/${n.body.data.id}/payments`).set(org.auth).send({ amount: 500, mode: 'Cash' });
    expect(pay.status).toBe(201);
    expect(pay.body.data.branchId).toBe(north.id);
    const spent = await api.post(`${V}/billing/expenses`).set(at(south.id)).send({ category: 'Fuel', amount: 250 });
    expect(spent.status, JSON.stringify(spent.body)).toBe(201);
    expect(spent.body.data.branchId).toBe(south.id);

    const listAt = async (b) => (await api.get(`${V}/billing/purchases`).set(b ? at(b) : org.auth)).body;
    expect((await listAt(north.id)).data.map((p) => p.id)).toEqual([n.body.data.id]);
    expect((await listAt(null)).data).toHaveLength(2);
    const ex = async (b) => (await api.get(`${V}/billing/expenses`).set(b ? at(b) : org.auth)).body.data;
    expect(await ex(north.id)).toHaveLength(0);
    expect(await ex(south.id)).toHaveLength(1);
  });
});

describe('leave balances', () => {
  it('shows days per year, taken and waiting; applying past the allowance is refused', async () => {
    const org = await newOrg('Balances');
    await setOrgPlan(org, 'enterprise');
    const mate = await addMember(org, 'sales_executive');
    const types = [{ name: 'Casual Leave', paid: true, perYear: 2 }, { name: 'Sick Leave', paid: true }, { name: 'Unpaid Leave', paid: false }];
    expect((await api.put(`${V}/attendance/settings`).set(org.auth).send({ leaveTypes: types })).status).toBe(200);
    // Working days early next year (all in one leave year).
    const days = Array.from({ length: 20 }, (_, i) => addDays(`${Number(today.slice(0, 4)) + 1}-02-02`, i)).filter((d) => dow(d) !== 0);
    const apply = (from, to) => api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from, to, reason: 'Family' });
    const first = await apply(days[0], days[0]);
    expect(first.status).toBe(201);
    expect((await api.post(`${V}/leave/${first.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);
    expect((await apply(days[2], days[2])).status).toBe(201); // waiting for approval
    const refused = await apply(days[4], days[4]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.error.message).toMatch(/^Only 0 days of Casual Leave left in \d{4} \(2 a year; 1 taken, 1 waiting for approval\)$/);
    const year = days[0].slice(0, 4);
    const b = (await api.get(`${V}/leave/balances`).set(mate.auth).query({ year })).body.data;
    expect(b.types).toEqual([
      { type: 'Casual Leave', paid: true, perYear: 2, taken: 1, pending: 1, left: 0 },
      { type: 'Sick Leave', paid: true, perYear: null, taken: 0, pending: 0, left: null },
      { type: 'Unpaid Leave', paid: false, perYear: null, taken: 0, pending: 0, left: null },
    ]);
    // The manager sees it; another member does not.
    expect((await api.get(`${V}/leave/balances`).set(org.auth).query({ userId: mate.id, year })).body.data.types[0].taken).toBe(1);
    const other = await addMember(org, 'sales_executive');
    expect((await api.get(`${V}/leave/balances`).set(other.auth).query({ userId: mate.id })).status).toBe(404);
  });
});

describe('service response time', () => {
  it('a ticket not picked up, or not finished, in the hours set is escalated once per stage', async () => {
    const org = await newOrg('Response');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    // The technician's manager is told of a late ticket only while their own role can read tickets (a sales role cannot, and is not told).
    const lead = await addMember(org, 'technician');
    const tech = await addMember(org, 'technician');
    await User.updateOne({ tenantId, _id: tech.id }, { $set: { managerId: lead.id } });
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Harbour Clinic', phone: '9840077777' })).body.data;
    const ticket = async (body, hoursAgo) => {
      const t = (await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Camera offline', ...body })).body.data;
      await Service.collection.updateOne({ _id: new mongoose.Types.ObjectId(t.id) }, { $set: { createdAt: new Date(Date.now() - hoursAgo * 3600e3) } });
      return t;
    };
    const unpicked = await ticket({ priority: 'Urgent' }, 2); // Urgent: a quarter of 4 hours
    const fresh = await ticket({}, 1); // Normal: 4 hours, not late yet
    const slow = await ticket({ technicianId: tech.id }, 60); // assigned, 60 h open: past 48

    expect((await api.put(`${V}/rules/service_sla`).set(org.auth).send({ on: true })).status).toBe(200);
    const r = await api.post(`${V}/rules/service_sla/check`).set(org.auth);
    expect(r.body.data.result).toMatchObject({ found: 2, told: 2 });
    const runs = await WorkflowRun.find({ tenantId, rule: 'service_sla' }).lean();
    expect(runs.map((x) => x.key).sort()).toEqual([`sla:finish:${slow.id}`, `sla:pick:${unpicked.id}`].sort());
    expect(runs.some((x) => x.key.includes(fresh.id))).toBe(false);
    const late = runs.find((x) => x.key.startsWith('sla:finish'));
    expect(late.notified.map(String)).toEqual(expect.arrayContaining([tech.id, lead.id, org.user.id]));
    expect(await Notification.exists({ tenantId, userId: lead.id, type: 'mango.rule', title: { $regex: /^Open 60 hours: Ticket #\d+ \(Harbour Clinic\)$/ } })).toBeTruthy();
    // Once per ticket and stage.
    expect((await api.post(`${V}/rules/service_sla/check`).set(org.auth)).body.data.result).toMatchObject({ found: 2, told: 0 });
  });
});
