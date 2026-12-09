import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Service } from '../src/models/index.js';
import { Attendance, LeaveRequest } from '../src/modules/hr/models.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';

async function newTicket(org, body = {}) {
  const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: body.customerName || `Cust ${Math.random().toString(36).slice(2, 7)}`, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` })).body.data;
  const { customerName: _n, ...rest } = body;
  const r = await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Repair', ...rest });
  expect(r.status).toBe(201);
  return { ...r.body.data, customer: cust };
}

/** Assigned → started → work done; returns the done response. */
async function finish(org, tech, id, body = {}) {
  expect((await api.post(`${V}/services/${id}/start`).set(tech.auth).send({})).status).toBe(200);
  const r = await api.post(`${V}/services/${id}/done`).set(tech.auth).send({ resolution: 'Fixed and tested', ...body });
  expect(r.status).toBe(200);
  return r.body.data;
}

describe('service desk status cards and filters', () => {
  let org, tech;
  beforeAll(async () => {
    org = await newOrg('Flow');
    tech = await addMember(org, 'technician');
  });

  it('splits waiting-for-payment into Billing (office bill not made) and Payment, and counts every card', async () => {
    const fresh = await newTicket(org, { issueType: 'Inspection' });
    const assigned = await newTicket(org, { technicianId: tech.id });
    const site = await newTicket(org, { technicianId: tech.id, charges: 500 });
    await finish(org, tech, site.id);
    const office = await newTicket(org, { technicianId: tech.id, charges: 0 });
    const done = await finish(org, tech, office.id, { billing: 'office' });
    expect(done.status).toBe('Awaiting Payment'); // nothing due yet, but the office has not billed

    const c = (await api.get(`${V}/services/counts`).set(org.auth)).body.data;
    expect(c).toMatchObject({ all: 4, open: 4, new: 1, unassigned: 1, assigned: 1, billing: 1, payment: 1, awaiting: 2, resolved: 0 });
    const ids = async (tab) => (await api.get(`${V}/services?tab=${tab}`).set(org.auth)).body.data.map((s) => s.id);
    expect(await ids('billing')).toEqual([office.id]);
    expect(await ids('payment')).toEqual([site.id]);
    expect(await ids('new')).toEqual([fresh.id]);
    expect(await ids('assigned')).toEqual([assigned.id]);

    // Each card carries its stage and who raised it.
    const row = (await api.get(`${V}/services?tab=billing`).set(org.auth)).body.data[0];
    expect(row).toMatchObject({ stage: 'billing', billing: 'office', createdByName: expect.any(String) });
    expect(row.history).toBeUndefined();

    // The pipeline has the same numbers, column by column.
    const pipe = (await api.get(`${V}/services/pipeline`).set(org.auth)).body.data.stages;
    expect(pipe.map((s) => s.key)).toEqual(['new', 'assigned', 'in_progress', 'pending', 'billing', 'payment', 'resolved', 'cancelled']);
    for (const s of pipe) expect(s.count).toBe(c[s.key]);
    expect(pipe.find((s) => s.key === 'billing').items.map((x) => x.id)).toEqual([office.id]);
  });

  it('keeps open tickets in every period and counts closed ones by when they closed', async () => {
    const o = await newOrg('Period');
    const t = await addMember(o, 'technician');
    const open = await newTicket(o, { technicianId: t.id });
    const closed = await newTicket(o, { technicianId: t.id });
    await finish(o, t, closed.id); // nothing due → resolved now
    const old = await newTicket(o, {});
    expect((await api.post(`${V}/services/${old.id}/status`).set(o.auth).send({ status: 'Cancelled', cancelReason: 'Duplicate' })).status).toBe(200);
    const stamped = await Service.findOne({ tenantId: o.user.tenantId, _id: closed.id });
    expect(stamped.status).toBe('Resolved');
    expect(stamped.closedAt).toBeInstanceOf(Date);
    // The cancelled one closed last year; it drops out of this month but stays in all time.
    await Service.updateOne({ tenantId: o.user.tenantId, _id: old.id }, { $set: { closedAt: new Date(Date.now() - 400 * 864e5) } });

    const month = (await api.get(`${V}/services/counts?period=month`).set(o.auth)).body.data;
    expect(month).toMatchObject({ all: 2, open: 1, resolved: 1, cancelled: 0 });
    const ever = (await api.get(`${V}/services/counts?period=all`).set(o.auth)).body.data;
    expect(ever).toMatchObject({ all: 3, cancelled: 1 });
    const list = (await api.get(`${V}/services?tab=all&period=month`).set(o.auth)).body.data.map((s) => s.id).sort();
    expect(list).toEqual([open.id, closed.id].sort());
    expect((await api.get(`${V}/services?tab=cancelled&period=custom&from=2020-01-01&to=2099-12-31`).set(o.auth)).body.data.map((s) => s.id)).toEqual([old.id]);
    expect((await api.get(`${V}/services/counts?period=custom&from=2026-02-01`).set(o.auth)).status).toBe(400);

    // Reopening clears the closing time.
    expect((await api.post(`${V}/services/${old.id}/status`).set(o.auth).send({ status: 'New' })).status).toBe(200);
    expect((await Service.findOne({ tenantId: o.user.tenantId, _id: old.id })).closedAt).toBeUndefined();
  });

  it('filters by issue type and by technician as technician or helper', async () => {
    const o = await newOrg('Filters');
    const [a, b] = await Promise.all([addMember(o, 'technician'), addMember(o, 'technician')]);
    const cctv = await newTicket(o, { issueType: 'CCTV Repair', technicianId: a.id });
    const helped = await newTicket(o, { issueType: 'Installation', technicianId: b.id, helperId: a.id });
    await newTicket(o, { issueType: 'Installation', technicianId: b.id });

    const types = (await api.get(`${V}/services/issue-types`).set(o.auth)).body.data;
    expect(types[0]).toEqual({ name: 'Installation', count: 2 });
    const byType = (await api.get(`${V}/services?tab=all&issueType=cctv%20repair`).set(o.auth)).body.data.map((s) => s.id);
    expect(byType).toEqual([cctv.id]);
    const byTech = (await api.get(`${V}/services?tab=all&technicianId=${a.id}`).set(o.auth)).body.data.map((s) => s.id).sort();
    expect(byTech).toEqual([cctv.id, helped.id].sort());
    expect((await api.get(`${V}/services/counts?technicianId=${a.id}`).set(o.auth)).body.data.all).toBe(2);
    // Regex characters in the issue type are matched literally.
    expect((await api.get(`${V}/services?tab=all&issueType=.*`).set(o.auth)).body.data).toHaveLength(0);
    // Search by ticket number with a leading #.
    expect((await api.get(`${V}/services?tab=all&q=%23${cctv.ticketNo}`).set(o.auth)).body.data.map((s) => s.id)).toEqual([cctv.id]);
  });

  it('lets a technician see only their own tickets on the cards', async () => {
    const o = await newOrg('Scope');
    const [a, b] = await Promise.all([addMember(o, 'technician'), addMember(o, 'technician')]);
    await newTicket(o, { technicianId: a.id });
    await newTicket(o, { technicianId: b.id });
    const mine = (await api.get(`${V}/services/counts`).set(a.auth)).body.data;
    expect(mine.all).toBe(1);
    const pipe = (await api.get(`${V}/services/pipeline`).set(a.auth)).body.data.stages;
    expect(pipe.reduce((n, s) => n + s.count, 0)).toBe(1);
  });
});

describe('service engineers', () => {
  it('groups engineers into free, busy and away with their jobs, check-in and last job done', async () => {
    const org = await newOrg('Engineers');
    const [busy, helperTech, free, away] = await Promise.all([1, 2, 3, 4].map(() => addMember(org, 'technician')));
    const job = await newTicket(org, { technicianId: busy.id, helperId: helperTech.id, customerName: 'Lakshmi Traders' });
    const doneJob = await newTicket(org, { technicianId: free.id });
    await finish(org, free, doneJob.id);
    const today = localDate();
    await Attendance.create({ tenantId: org.user.tenantId, userId: busy.id, date: today, checkIn: { at: new Date() } });
    await LeaveRequest.create({ tenantId: org.user.tenantId, userId: away.id, kind: 'leave', from: today, to: today, days: 1, reason: 'Unwell', status: 'approved' });

    expect((await api.get(`${V}/crew/engineers`).set(busy.auth)).status).toBe(403); // technicians cannot see the board
    const r = await api.get(`${V}/crew/engineers`).set(org.auth);
    expect(r.status).toBe(200);
    const { engineers, counts } = r.body.data;
    const row = (u) => engineers.find((e) => e.id === u.id);
    expect(row(busy)).toMatchObject({ state: 'busy', checkIn: expect.any(String) });
    expect(row(busy).jobs).toEqual([expect.objectContaining({ id: job.id, ticketNo: job.ticketNo, status: 'Assigned', customer: 'Lakshmi Traders', role: 'tech' })]);
    expect(row(helperTech)).toMatchObject({ state: 'busy' });
    expect(row(helperTech).jobs[0]).toMatchObject({ role: 'helper', partner: expect.any(String) });
    expect(row(free)).toMatchObject({ state: 'free', checkIn: null, lastDone: { ticketNo: doneJob.ticketNo } });
    expect(row(away)).toMatchObject({ state: 'away', leave: { kind: 'leave', half: null } });
    expect(counts).toMatchObject({ free: 1, busy: 2, away: 1, all: 4 });
    // Free engineers come first.
    expect(engineers[0].state).toBe('free');
  });
});

describe('office billing: quotation, bill and payment', () => {
  let org, tech, support;
  beforeAll(async () => {
    org = await newOrg('Billing');
    [tech, support] = await Promise.all([addMember(org, 'technician'), addMember(org, 'support_executive')]);
  });

  it('waits for the office bill, then takes payment and resolves', async () => {
    const t = await newTicket(org, { technicianId: tech.id, charges: 300 });
    const done = await finish(org, tech, t.id, { billing: 'office' });
    expect(done.status).toBe('Awaiting Payment');

    // Suggested lines start from the ticket's charges; the bill is still to be made.
    const detail = (await api.get(`${V}/services/${t.id}/job`).set(org.auth)).body.data;
    expect(detail.awaitingBill).toBe(true);
    expect(detail.quoteSuggest).toEqual([expect.objectContaining({ qty: 1, rate: 30000 })]);
    expect(detail.can.quote).toBe(true);
    expect((await api.get(`${V}/services/${t.id}/job`).set(tech.auth)).body.data.can.quote).toBe(false);

    // It cannot resolve before the bill, even when someone pays the whole amount.
    expect((await api.post(`${V}/services/${t.id}/status`).set(org.auth).send({ status: 'Resolved' })).status).toBe(409);

    // The technician cannot price the work; empty and bad lines are refused.
    const lines = [{ label: 'Power supply 12V', qty: 1, rate: 1500, gstRate: 18 }, { label: 'Service charges', qty: 1, rate: 500 }];
    expect((await api.put(`${V}/services/${t.id}/quote`).set(tech.auth).send({ lines })).status).toBe(403);
    expect((await api.put(`${V}/services/${t.id}/quote`).set(org.auth).send({ lines: [] })).status).toBe(422);
    expect((await api.put(`${V}/services/${t.id}/quote`).set(org.auth).send({ lines: [{ label: 'X', qty: 1, rate: 10, gstRate: 7 }] })).status).toBe(422);
    expect((await api.put(`${V}/services/${t.id}/quote`).set(org.auth).send({ lines: [{ label: 'X', qty: 1, rate: 10, productId: '64b7f0c2a1b2c3d4e5f60718' }] })).status).toBe(400);

    // A quotation is saved without touching the charges.
    const q = await api.put(`${V}/services/${t.id}/quote`).set(support.auth).send({ lines, notes: 'Rate card' });
    expect(q.status).toBe(200);
    expect(q.body.data).toMatchObject({ charges: 30000, quote: { lines: [expect.objectContaining({ label: 'Power supply 12V', rate: 150000 }), expect.anything()], notes: 'Rate card' } });

    // Converting it to the bill numbers it, sets the total and moves the ticket to payment.
    const b = await api.post(`${V}/services/${t.id}/bill`).set(support.auth).send({ lines });
    expect(b.status).toBe(201);
    expect(b.body.data).toMatchObject({ bill: { no: 1, total: 200000 }, status: 'Awaiting Payment' });
    expect(b.body.data.service).toMatchObject({ charges: 200000, bill: { no: 1, total: 200000 } });
    expect((await api.get(`${V}/services?tab=payment`).set(org.auth)).body.data.map((s) => s.id)).toContain(t.id);
    expect((await api.get(`${V}/services?tab=billing`).set(org.auth)).body.data.map((s) => s.id)).not.toContain(t.id);

    // Only one bill; charges are locked once billed.
    expect((await api.post(`${V}/services/${t.id}/bill`).set(org.auth).send({ lines })).status).toBe(409);
    expect((await api.put(`${V}/services/${t.id}/quote`).set(org.auth).send({ lines })).status).toBe(409);
    expect((await api.patch(`${V}/services/${t.id}`).set(org.auth).send({ charges: 999 })).status).toBe(409);

    // The technician collects part on site (with him until accounts confirm), the office the rest.
    const p1 = await api.post(`${V}/services/${t.id}/settle`).set(tech.auth).send({ amount: 500, mode: 'Cash' });
    expect(p1.status).toBe(201);
    expect(p1.body.data.resolved).toBe(false);
    const p2 = await api.post(`${V}/services/${t.id}/settle`).set(org.auth).send({ amount: 1500, mode: 'UPI' });
    expect(p2.body.data.resolved).toBe(true);
    const job = (await api.get(`${V}/services/${t.id}/job`).set(org.auth)).body.data;
    expect(job.collections).toEqual([expect.objectContaining({ amount: 50000, status: 'with_collector' })]);
    expect(job.can.confirmCollection).toBe(true);
    const conf = await api.post(`${V}/collections/confirm`).set(org.auth).send({ ids: [job.collections[0].id] });
    expect(conf.status).toBe(200);
  });

  it('refuses a bill before the work is done or below what was paid, and resolves a bill with nothing due', async () => {
    const open = await newTicket(org, { technicianId: tech.id });
    expect((await api.post(`${V}/services/${open.id}/bill`).set(org.auth).send({ lines: [{ label: 'Visit', qty: 1, rate: 100 }] })).status).toBe(400);

    const paid = await newTicket(org, { technicianId: tech.id, charges: 1000 });
    expect((await api.post(`${V}/services/${paid.id}/start`).set(tech.auth).send({})).status).toBe(200);
    expect((await api.post(`${V}/services/${paid.id}/settle`).set(org.auth).send({ amount: 800, mode: 'Cash' })).status).toBe(201);
    expect((await api.post(`${V}/services/${paid.id}/done`).set(tech.auth).send({ resolution: 'Done', billing: 'office' })).body.data.status).toBe('Awaiting Payment');
    expect((await api.post(`${V}/services/${paid.id}/bill`).set(org.auth).send({ lines: [{ label: 'Visit', qty: 1, rate: 500 }] })).status).toBe(400);
    const ok = await api.post(`${V}/services/${paid.id}/bill`).set(org.auth).send({ lines: [{ label: 'Visit', qty: 1, rate: 800 }] });
    expect(ok.status).toBe(201);
    expect(ok.body.data.status).toBe('Resolved');
  });

  it('makes the GST invoice from the bill lines', async () => {
    const t = await newTicket(org, { technicianId: tech.id, charges: 100 });
    await finish(org, tech, t.id, { billing: 'office' });
    await api.post(`${V}/services/${t.id}/bill`).set(org.auth).send({ lines: [{ label: 'Hard disk 1 TB', qty: 2, rate: 4130, gstRate: 18 }, { label: 'Installation', qty: 1, rate: 590, gstRate: 18 }] });
    const inv = await api.post(`${V}/services/${t.id}/workbill`).set(org.auth).send({ gst: true });
    expect(inv.status).toBe(201);
    expect(inv.body.data.doc.total).toBe(885000);
    const doc = (await api.get(`${V}/billing/docs/${inv.body.data.doc.id}`).set(org.auth)).body.data;
    expect(doc.items.map((i) => [i.name, i.qty])).toEqual([['Hard disk 1 TB', 2], ['Installation', 1]]);
  });
});
