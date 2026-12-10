import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { User, Service, Payment, Tenant } from '../src/models/index.js';
import { CallLog } from '../src/modules/calls/model.js';
import { FieldDay, FieldVisit } from '../src/modules/field/model.js';
import { Attendance } from '../src/modules/hr/models.js';
import { rangeOf, attendanceLabel } from '../src/modules/staffreport/service.js';

useTestApp();

const V1 = '/api/v1';
const X = { crossTenant: true };
const ymdIST = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const ist = (ymd, hhmm) => new Date(`${ymd}T${hhmm}:00+05:30`);
const setPlan = (org, plan) => Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan } }).setOptions(X);

let n = 0;
const call = (tenantId, userId, startedAt, extra = {}) => {
  n += 1;
  return CallLog.create({ tenantId, userId, source: 'manual', phone: `91000${String(n).padStart(5, '0')}`, direction: 'outgoing', startedAt, ...extra });
};

describe('range', () => {
  it('reads two India-time days, this month by default, and refuses bad ranges', () => {
    const now = new Date('2026-02-28T18:40:00Z'); // 00:10 on 1 March in India
    const d = rangeOf({}, now);
    expect([d.fromYmd, d.toYmd, d.today, d.days]).toEqual(['2026-03-01', '2026-03-01', '2026-03-01', 1]);
    expect(d.from.toISOString()).toBe('2026-02-28T18:30:00.000Z');
    expect(d.to.toISOString()).toBe('2026-03-01T18:30:00.000Z');
    const w = rangeOf({ from: '2026-02-23', to: '2026-03-01' }, now);
    expect(w.days).toBe(7);
    expect(() => rangeOf({ from: '2026-03-02', to: '2026-03-01' }, now)).toThrow(/after the end/);
    expect(() => rangeOf({ from: '2025-01-01', to: '2026-03-01' }, now)).toThrow(/at most 366/);
  });

  it('names register days the way the reference does', () => {
    expect(attendanceLabel({ code: 'present' })).toBe('Present');
    expect(attendanceLabel({ code: 'present', late: true, lateMinutes: 12 })).toBe('Late (12 min)');
    expect(attendanceLabel({ code: 'leave', leaveType: 'Sick Leave' })).toBe('Sick Leave');
    expect(attendanceLabel({ code: 'weekoff' })).toBe('Week off');
    expect(attendanceLabel({ code: 'holiday', holiday: 'Pongal' })).toBe('Holiday · Pongal');
    expect(attendanceLabel({ code: 'today' })).toBe('Today (not in yet)');
    expect(attendanceLabel({ code: 'present', extra: true, off: 'weekoff' })).toBe('Worked on a week off');
    expect(attendanceLabel({ code: 'absent', override: { status: 'absent', byName: 'Admin' } })).toBe('Absent (marked by Admin)');
  });
});

describe('staff report', () => {
  let A, B, sales, tech, sup, tl, mgr, other, tA, today, y, q, quote, invoice, won;
  const report = (who, query = q) => api.get(`${V1}/staff-report`).query(query).set(who.auth);
  const rowOf = (d, id) => d.rows.find((r) => r.id === id);

  beforeAll(async () => {
    [A, B] = [await newOrg('Staff report'), await newOrg('Elsewhere')];
    await setPlan(A, 'enterprise');
    await setPlan(B, 'enterprise');
    [sales, tech, sup, tl, mgr] = await Promise.all(['sales_executive', 'technician', 'support_executive', 'team_leader', 'sales_manager'].map((k) => addMember(A, k)));
    other = await addMember(B, 'sales_executive');
    tA = new mongoose.Types.ObjectId(A.user.tenantId);
    await User.updateOne({ tenantId: tA, _id: sales.id }, { $set: { managerId: tl.id } });
    today = ymdIST();
    y = addDays(today, -1);
    q = { from: y, to: today };

    // Leads: the sales executive adds two today and wins one.
    const l1 = (await api.post(`${V1}/leads`).set(sales.auth).send({ firstName: 'Ravi', phone: '9822211001', value: 4500000 })).body.data;
    await api.post(`${V1}/leads`).set(sales.auth).send({ firstName: 'Meena', phone: '9822211002' });
    won = await api.post(`${V1}/leads/${l1.id}/stage`).set(sales.auth).send({ stage: 'Closed Won' });

    // Calls: two answered (2 min + 1 min), a missed one and one before the range do not count.
    await call(tA, sales.id, ist(y, '10:00'), { durationSec: 120, contactName: 'Ravi' });
    await call(tA, sales.id, ist(today, '00:05'), { direction: 'incoming', durationSec: 60 });
    await call(tA, sales.id, ist(y, '11:00'), { direction: 'missed' });
    await call(tA, sales.id, ist(addDays(y, -1), '23:59'), { durationSec: 600 });
    await call(new mongoose.Types.ObjectId(B.user.tenantId), other.id, ist(y, '10:00'), { durationSec: 300 });

    // A quotation and an invoice by the sales executive.
    const customer = (await api.post(`${V1}/customers`).set(A.auth).send({ name: 'Report Customer', phone: '9811122200' })).body.data;
    const item = { name: 'Dome camera', qty: 2, unitPrice: 250000, gstRate: 18 };
    quote = (await api.post(`${V1}/billing/docs`).set(sales.auth).send({ type: 'quotation', customerId: customer.id, items: [item] })).body.data;
    invoice = (await api.post(`${V1}/billing/docs`).set(sales.auth).send({ type: 'invoice', customerId: customer.id, items: [item] })).body.data;

    // Tickets made by support: one finished by the technician, one still open on him, one cancelled.
    const job = (no, f) => Service.create({ tenantId: tA, ticketNo: 7000 + no, customerId: customer.id, createdBy: sup.id, ...f });
    await job(1, { status: 'Awaiting Payment', technicianId: tech.id, doneAt: ist(y, '15:00'), charges: 150000, discount: 10000 });
    await job(2, { status: 'Assigned', technicianId: tech.id });
    await job(3, { status: 'Cancelled', technicianId: tech.id, doneAt: ist(y, '16:00'), charges: 99900 });

    // Money received by support: ₹3,000 cash yesterday and ₹500 by UPI today; one before the range.
    await Payment.create({ tenantId: tA, customerId: customer.id, amount: 300000, mode: 'Cash', receivedBy: sup.id, receivedAt: ist(y, '11:00') });
    await Payment.create({ tenantId: tA, customerId: customer.id, amount: 50000, mode: 'UPI', reference: 'UPI-1', receivedBy: sup.id, receivedAt: ist(today, '00:10') });
    await Payment.create({ tenantId: tA, customerId: customer.id, amount: 777700, mode: 'Cash', receivedBy: sup.id, receivedAt: ist(addDays(y, -2), '11:00') });

    // The technician came in yesterday.
    await Attendance.create({ tenantId: tA, userId: tech.id, date: y, checkIn: { at: ist(y, '09:40'), lat: 13.06, lng: 80.25 }, checkOut: { at: ist(y, '18:10'), lat: 13.06, lng: 80.25 } });

    // The sales executive's field day yesterday: 12.5 km, one completed visit.
    const day = await FieldDay.create({ tenantId: tA, userId: sales.id, date: y, startedAt: ist(y, '09:30'), endedAt: ist(y, '18:00'), km: 12.5, allowance: 6250, petrol: 3000 });
    await FieldVisit.create({
      tenantId: tA, userId: sales.id, dayId: day._id, date: y, target: { kind: 'customer', id: new mongoose.Types.ObjectId(customer.id), label: 'Report Customer' },
      purpose: 'Site survey', checkIn: { lat: 13.06, lng: 80.25, at: ist(y, '11:30') }, checkOut: { lat: 13.06, lng: 80.25, at: ist(y, '12:10') },
    });
  });

  it('counts each person from the records in the dates picked', async () => {
    expect(won.status).toBe(200);
    expect([quote.type, invoice.type]).toEqual(['quotation', 'invoice']);
    const res = await report(A);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.range).toMatchObject({ from: y, to: today, today, days: 2 });
    expect(Object.values(d.columns).every(Boolean)).toBe(true);
    expect(d.rows.map((r) => r.id).sort()).toEqual([A.user.id, sales.id, tech.id, sup.id, tl.id, mgr.id].sort());

    const s = rowOf(d, sales.id);
    expect(s).toMatchObject({ leads: 2, converted: 1, calls: { n: 2, minutes: 3 }, visits: 1, fieldDays: 1, km: 12.5, travel: { allowance: 6250, petrol: 3000, total: 9250 } });
    expect(s.quotations).toEqual({ n: 1, value: quote.totals.grandTotal });
    expect(s.invoices).toEqual({ n: 1, value: invoice.totals.grandTotal });
    expect(s.role).toBe('Sales staff');

    const t = rowOf(d, tech.id);
    expect(t).toMatchObject({ servicesDone: 1, servicesOpen: 1, servicesBilled: 140000, ticketsMade: 0 });
    expect(t.attendance.present).toBeGreaterThanOrEqual(1);

    const u = rowOf(d, sup.id);
    expect(u).toMatchObject({ ticketsMade: 3, collected: { n: 2, total: 350000, cash: 300000, other: 50000 } });

    expect(d.totals).toMatchObject({ leads: 2, converted: 1, calls: { n: 2, minutes: 3 }, servicesDone: 1, collected: { total: 350000 }, visits: 1, km: 12.5 });
    expect(d.highlights.converted).toMatchObject({ id: sales.id, value: 1, sub: '1 lead won of 2 new leads' });
    expect(d.highlights.calls).toMatchObject({ id: sales.id, value: 2, sub: '2 calls · 3 min' });
    expect(d.highlights.collected).toMatchObject({ id: sup.id, value: 350000, sub: '2 payments' });
    expect(d.highlights.services).toMatchObject({ id: tech.id, value: 1, sub: '1 done · 1 open' });
    // The busiest people come first; another organization's call is nowhere.
    expect(d.rows[0].id).toBe(sales.id);
    expect(JSON.stringify(d)).not.toContain(other.id);
  });

  it('shows nobody in a period with no work, and an empty highlight', async () => {
    const old = addDays(y, -40);
    const d = (await report(A, { from: old, to: old })).body.data;
    expect(d.highlights).toEqual({ converted: null, calls: null, collected: null, services: null });
    expect(d.totals.leads).toBe(0);
  });

  it('leaves out figures the viewer may not see', async () => {
    await User.updateOne({ tenantId: tA, _id: mgr.id }, { $set: { permRevokes: ['payments.view'] } });
    const d = (await report(mgr)).body.data;
    expect(d.columns.money).toBe(false);
    expect(rowOf(d, sup.id).collected).toBeUndefined();
    expect(rowOf(d, tech.id).servicesBilled).toBeUndefined();
    expect(d.highlights.collected).toBeUndefined();
    expect(JSON.stringify(d)).not.toContain('350000');
    const p = (await api.get(`${V1}/staff-report/people/${tech.id}`).query(q).set(mgr.auth)).body.data;
    expect(p.money).toBeUndefined();
    expect(p.services[0].amount).toBeUndefined();
    await User.updateOne({ tenantId: tA, _id: mgr.id }, { $set: { permRevokes: [] } });

    // Without the report permission there is no report at all.
    expect((await report(tech)).status).toBe(403);
    expect((await report(sales)).status).toBe(403);
  });

  it('keeps a team leader to their team', async () => {
    const d = (await report(tl)).body.data;
    expect(d.rows.map((r) => r.id).sort()).toEqual([tl.id, sales.id].sort());
    expect(d.columns.money).toBe(false); // team leaders cannot open payments
    expect((await api.get(`${V1}/staff-report/people/${tech.id}`).query(q).set(tl.auth)).status).toBe(404);
    expect((await api.get(`${V1}/staff-report/people/${tech.id}/history`).query(q).set(tl.auth)).status).toBe(404);
    expect((await api.get(`${V1}/staff-report/people/${other.id}`).query(q).set(A.auth)).status).toBe(404);
  });

  it('opens one person with the records behind the figures', async () => {
    const t = (await api.get(`${V1}/staff-report/people/${tech.id}`).query(q).set(A.auth)).body.data;
    expect(t.person).toMatchObject({ id: tech.id, role: 'Technician staff' });
    expect(t.services.map((s) => [s.ticketNo, s.status, s.role])).toEqual(expect.arrayContaining([[7001, 'Awaiting Payment', 'Technician'], [7002, 'Assigned', 'Technician']]));
    expect(t.services.find((s) => s.ticketNo === 7001)).toMatchObject({ customer: 'Report Customer', amount: 140000 });
    const yAtt = t.attendance.find((a) => a.date === y);
    expect(yAtt.in).toBeTruthy();
    expect(yAtt.label).toMatch(/^(Present|Late|Worked on)/);
    expect(t.attendance[0].date >= t.attendance.at(-1).date).toBe(true); // newest first

    const s = (await api.get(`${V1}/staff-report/people/${sales.id}`).query(q).set(A.auth)).body.data;
    expect(s.leads.map((l) => l.name).sort()).toEqual(['Meena', 'Ravi']);
    expect(s.docs.map((x) => x.type).sort()).toEqual(['invoice', 'quotation']);
    expect(s.fieldDays).toEqual([expect.objectContaining({ date: y, km: 12.5, visits: 1, allowance: 6250, petrol: 3000 })]);

    const u = (await api.get(`${V1}/staff-report/people/${sup.id}`).query(q).set(A.auth)).body.data;
    expect(u.money.map((m) => [m.mode, m.amount])).toEqual([['UPI', 50000], ['Cash', 300000]]);
    expect(u.money[0]).toMatchObject({ customer: 'Report Customer', reference: 'UPI-1' });
  });

  it("lists a person's history by day, newest first", async () => {
    const h = (await api.get(`${V1}/staff-report/people/${sales.id}/history`).query(q).set(A.auth)).body.data;
    const texts = h.events.map((e) => e.text);
    expect(texts).toEqual(expect.arrayContaining(['Outgoing call · Ravi · 2 min', 'Missed call · 9100000003']));
    expect(texts.some((x) => /^Visit · Report Customer · Site survey/.test(x))).toBe(true);
    expect(h.events.some((e) => e.kind === 'lead')).toBe(true); // the leads they added, from the activity log
    expect(h.events.every((e) => e.day === ymdIST(new Date(e.at)))).toBe(true);
    const at = h.events.map((e) => new Date(e.at).getTime());
    expect(at).toEqual([...at].sort((a, b) => b - a));
    expect(h.more).toBe(false);
    expect(texts.some((x) => x.includes('600'))).toBe(false); // the call before the range

    const t = (await api.get(`${V1}/staff-report/people/${tech.id}/history`).query(q).set(A.auth)).body.data;
    expect(t.events.find((e) => e.kind === 'attendance').text).toMatch(/^(Present|Late.*) · in 09:40 am · out 06:10 pm$/i);
  });

  it('refuses bad dates', async () => {
    expect((await report(A, { from: today, to: y })).status).toBe(400);
    expect((await report(A, { from: addDays(today, -400), to: today })).status).toBe(400);
    expect((await report(A, { from: '9-12-2026' })).status).toBe(422);
    expect((await api.get(`${V1}/staff-report/people/not-an-id`).set(A.auth)).status).toBe(422);
    const d = (await report(A, {})).body.data;
    expect([d.range.from, d.range.to]).toEqual([`${today.slice(0, 7)}-01`, today]);
  });
});
