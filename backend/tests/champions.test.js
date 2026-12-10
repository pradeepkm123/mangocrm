import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { User, Lead, Service, Payment, AuditLog, Tenant } from '../src/models/index.js';
import { CallLog } from '../src/modules/calls/model.js';
import { FieldVisit } from '../src/modules/field/model.js';
import { champions, periodBounds, rankEntries } from '../src/modules/champions/service.js';
import { contextForUser } from '../src/middleware/auth.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

const V1 = '/api/v1';
const X = { crossTenant: true };
const oid = () => new mongoose.Types.ObjectId();
const ymdIST = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** An instant given as India local date + time. */
const ist = (ymd, hhmm, ss = '00') => new Date(`${ymd}T${hhmm}:${ss}+05:30`);

const setPlan = (org, plan) => Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan } }).setOptions(X);
const board = (who, period = 'yesterday') => api.get(`${V1}/champions?period=${period}`).set(who.auth);
/** Opens Champions to one member (Team → their features), as the Super Admin would. */
async function openChampions(org, member) {
  const now = (await api.get(`${V1}/users/${member.id}/features`).set(org.auth)).body.data.effective;
  expect((await api.put(`${V1}/users/${member.id}/features`).set(org.auth).send({ permissions: [...now, 'champions.view'] })).status).toBe(200);
}
const cat = (data, key) => data.categories.find((c) => c.key === key);
const rowsOf = (data, key) => (cat(data, key)?.rows || []).map((r) => ({ id: r.user.id, rank: r.rank, tier: r.tier, value: r.value }));

let n = 0;
const call = (tenantId, userId, startedAt, extra = {}) => {
  n += 1;
  return CallLog.create({ tenantId, userId, source: 'manual', phone: `90000${String(n).padStart(5, '0')}`, direction: 'outgoing', startedAt, ...extra });
};
const visit = (tenantId, userId, date, done = true) => FieldVisit.create({
  tenantId, userId, dayId: oid(), date, target: { kind: 'customer', id: oid(), label: 'Site' },
  checkIn: { lat: 13.06, lng: 80.25, at: ist(date, '10:00') }, ...(done ? { checkOut: { lat: 13.06, lng: 80.25, at: ist(date, '10:40') } } : {}),
});

describe('ranking', () => {
  it('drops zeros, lets ties share a place and keeps places 1 to 3', () => {
    const out = rankEntries([
      { id: 'a', name: 'Asha', value: 10 }, { id: 'b', name: 'Bala', value: 8 }, { id: 'c', name: 'Chitra', value: 8 },
      { id: 'd', name: 'Dev', value: 5 }, { id: 'e', name: 'Esha', value: 0 },
    ]);
    expect(out.map((e) => [e.id, e.rank, e.tier])).toEqual([['a', 1, 'platinum'], ['b', 2, 'gold'], ['c', 2, 'gold']]);
    const tied = rankEntries([{ id: 'x', name: 'X', value: 3 }, { id: 'y', name: 'Y', value: 3 }, { id: 'z', name: 'Z', value: 1 }]);
    expect(tied.map((e) => [e.id, e.tier])).toEqual([['x', 'platinum'], ['y', 'platinum'], ['z', 'silver']]);
    expect(rankEntries([])).toEqual([]);
  });

  it('computes period bounds in India time', () => {
    // 00:10 on 1 March in India is still 28 February in UTC.
    const now = new Date('2026-02-28T18:40:00Z');
    const y = periodBounds('yesterday', now);
    expect([y.fromYmd, y.toYmd, y.label]).toEqual(['2026-02-28', '2026-02-28', 'Saturday, 28 February']);
    expect(y.from.toISOString()).toBe('2026-02-27T18:30:00.000Z');
    expect(y.to.toISOString()).toBe('2026-02-28T18:30:00.000Z');
    const m = periodBounds('month', now);
    expect([m.fromYmd, m.toYmd, m.label]).toEqual(['2026-03-01', '2026-03-31', 'March 2026']);
    const l = periodBounds('last_month', now);
    expect([l.fromYmd, l.toYmd, l.label]).toEqual(['2026-02-01', '2026-02-28', 'February 2026']);
    expect(l.from.toISOString()).toBe('2026-01-31T18:30:00.000Z');
    const jan = periodBounds('last_month', new Date('2026-01-10T06:00:00Z'));
    expect([jan.fromYmd, jan.toYmd]).toEqual(['2025-12-01', '2025-12-31']);
  });
});

describe('champions', () => {
  let A, B, s1, s2, tech, sup, staff, gone, bUser, tA, today, y, lead3;
  beforeAll(async () => {
    [A, B] = [await newOrg('Champions'), await newOrg('Other')];
    await setPlan(A, 'enterprise');
    await setPlan(B, 'enterprise');
    [s1, s2, tech, sup, staff, gone] = await Promise.all(['sales_executive', 'sales_executive', 'technician', 'support_executive', 'staff', 'sales_executive'].map((k) => addMember(A, k)));
    bUser = await addMember(B, 'sales_executive');
    // Champions is the Super Admin's and Admin staff's by default; these members are given it.
    for (const m of [s1, sup, staff]) await openChampions(A, m);
    await openChampions(B, bUser);
    tA = new mongoose.Types.ObjectId(A.user.tenantId);
    const tB = new mongoose.Types.ObjectId(B.user.tenantId);
    today = ymdIST();
    y = addDays(today, -1);
    const before = addDays(y, -1);

    // Calls: s1 and s2 tie on 3 (missed calls and calls outside yesterday do not count), the admin made 1.
    await call(tA, s1.id, ist(y, '00:00'));
    await call(tA, s1.id, ist(y, '12:00'), { direction: 'incoming' });
    await call(tA, s1.id, ist(y, '23:59', '59'), { direction: 'incoming', status: 'accepted', match: { kind: 'lead', id: oid(), label: 'New lead' } });
    await call(tA, s1.id, ist(y, '10:00'), { direction: 'missed' });
    await call(tA, s1.id, ist(today, '00:00'));
    await call(tA, s1.id, ist(before, '23:59', '59'));
    await call(tA, s2.id, ist(y, '10:00'));
    await call(tA, s2.id, ist(y, '11:00'));
    await call(tA, A.user.id, ist(y, '09:00'));
    for (let i = 0; i < 5; i += 1) await call(tA, gone.id, ist(y, '15:00'));
    for (let i = 0; i < 9; i += 1) await call(tB, bUser.id, ist(y, '15:00'));
    await User.updateOne({ tenantId: tA, _id: gone.id }, { $set: { status: 'disabled' } });

    // Money: support received ₹5,000, the admin ₹2,000; the technician's payment is today.
    const customer = (await api.post(`${V1}/customers`).set(A.auth).send({ name: 'Paying Customer', phone: '9811100000' })).body.data;
    await Payment.create({ tenantId: tA, customerId: customer.id, amount: 500000, receivedBy: sup.id, receivedAt: ist(y, '09:00') });
    await Payment.create({ tenantId: tA, customerId: customer.id, amount: 200000, receivedBy: A.user.id, receivedAt: ist(y, '15:00') });
    await Payment.create({ tenantId: tA, customerId: customer.id, amount: 900000, receivedBy: tech.id, receivedAt: ist(today, '00:01') });

    // Jobs: three for the technician (one only resolved, one with him as his own helper), one as helper for staff; a cancelled one does not count.
    const job = (no, f) => Service.create({ tenantId: tA, ticketNo: 9000 + no, customerId: customer.id, ...f });
    await job(1, { status: 'Awaiting Payment', technicianId: tech.id, helperId: staff.id, doneAt: ist(y, '14:00') });
    await job(2, { status: 'Resolved', technicianId: tech.id, completedAt: ist(y, '16:00') });
    await job(3, { status: 'Cancelled', technicianId: tech.id, doneAt: ist(y, '17:00') });
    await job(4, { status: 'Resolved', technicianId: tech.id, helperId: tech.id, doneAt: ist(y, '18:00'), completedAt: ist(y, '18:10') });
    await job(5, { status: 'Resolved', technicianId: staff.id, doneAt: ist(today, '00:30') });

    // Leads: s1 added two yesterday (one with a note typed on the form), s2 one today.
    const l1 = (await api.post(`${V1}/leads`).set(s1.auth).send({ firstName: 'Ravi', phone: '9822200001', note: 'Wants 4 cameras' })).body.data;
    const l2 = (await api.post(`${V1}/leads`).set(s1.auth).send({ firstName: 'Meena', phone: '9822200002' })).body.data;
    await api.post(`${V1}/leads`).set(s2.auth).send({ firstName: 'Today', phone: '9822200003' });
    for (const l of [l1, l2]) await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(l.id) }, { $set: { createdAt: ist(y, '10:00'), 'notes.$[].at': ist(y, '10:00') } });

    // Follow-ups by s2 on an older lead: a note, a new follow-up date and a call with the lead.
    lead3 = (await api.post(`${V1}/leads`).set(A.auth).send({ firstName: 'Older', phone: '9822200004', assigneeId: s2.id })).body.data;
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(lead3.id) }, { $set: { createdAt: ist(addDays(today, -20), '10:00') } });
    expect((await api.post(`${V1}/leads/${lead3.id}/notes`).set(s2.auth).send({ text: 'Called, wants a demo' })).status).toBe(201);
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(lead3.id) }, { $set: { 'notes.$[].at': ist(y, '16:30') } });
    expect((await api.patch(`${V1}/leads/${lead3.id}`).set(s2.auth).send({ followUp: addDays(today, 3) })).status).toBe(200);
    await AuditLog.collection.updateMany({ tenantId: tA, action: 'lead.update', userId: new mongoose.Types.ObjectId(s2.id) }, { $set: { createdAt: ist(y, '16:40') } });
    await call(tA, s2.id, ist(y, '16:00'), { match: { kind: 'lead', id: new mongoose.Types.ObjectId(lead3.id), label: 'Older' }, status: 'existing' });

    // Visits: s1 completed one yesterday; s2's is still open.
    await visit(tA, s1.id, y);
    await visit(tA, s2.id, y, false);
  });

  it('ranks yesterday in every category, with ties, tiers and only active members', async () => {
    const res = await board(sup);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect([d.period, d.from, d.to]).toEqual(['yesterday', y, y]);
    expect(d.label).toBe(new Date(`${y}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }));
    expect(d.categories.map((c) => c.key)).toEqual(['money', 'services', 'leads', 'calls', 'followups', 'visits']);
    expect(d.empty).toBe(false);

    const calls = rowsOf(d, 'calls');
    expect(calls.filter((r) => r.tier === 'platinum').map((r) => r.id).sort()).toEqual([s1.id, s2.id].sort());
    expect(calls.find((r) => r.id === s1.id).value).toBe(3);
    expect(calls.find((r) => r.id === s2.id).value).toBe(3);
    expect(calls.find((r) => r.id === A.user.id)).toMatchObject({ rank: 3, tier: 'silver', value: 1 });
    expect(calls.some((r) => r.tier === 'gold')).toBe(false);
    expect(calls.some((r) => r.id === gone.id)).toBe(false); // disabled
    expect(calls.some((r) => r.id === bUser.id)).toBe(false); // other organization

    expect(rowsOf(d, 'money')).toEqual([{ id: sup.id, rank: 1, tier: 'platinum', value: 500000 }, { id: A.user.id, rank: 2, tier: 'gold', value: 200000 }]);
    expect(cat(d, 'money').valuesHidden).toBe(false);
    expect(rowsOf(d, 'services')).toEqual([{ id: tech.id, rank: 1, tier: 'platinum', value: 3 }, { id: staff.id, rank: 2, tier: 'gold', value: 1 }]);
    expect(rowsOf(d, 'leads')).toEqual([{ id: s1.id, rank: 1, tier: 'platinum', value: 2 }]);
    expect(rowsOf(d, 'followups')).toEqual([{ id: s2.id, rank: 1, tier: 'platinum', value: 3 }]);
    expect(rowsOf(d, 'visits')).toEqual([{ id: s1.id, rank: 1, tier: 'platinum', value: 1 }]);

    const row = cat(d, 'money').rows[0];
    expect(row.user).toMatchObject({ id: sup.id, role: 'Support Executive' });
    expect(row.you).toBe(true);
    expect(d.me).toEqual({ rank: 1, tier: 'platinum', category: 'money', title: 'Most money collected' });
  });

  it('hides money amounts from people who cannot see payments, but keeps the ranking', async () => {
    const d = (await board(staff)).body.data;
    const money = cat(d, 'money');
    expect(money.valuesHidden).toBe(true);
    expect(money.rows.map((r) => [r.user.id, r.tier, r.value])).toEqual([[sup.id, 'platinum', null], [A.user.id, 'gold', null]]);
    expect(JSON.stringify(money)).not.toContain('500000');
    // Counts stay visible, and the viewer's best place drives the banner.
    expect(cat(d, 'services').rows.find((r) => r.you)).toMatchObject({ value: 1, tier: 'gold' });
    expect(d.me).toEqual({ rank: 2, tier: 'gold', category: 'services', title: 'Most services done' });
    // The first category with the best place wins: s1 is first in leads, calls and visits.
    expect((await board(s1)).body.data.me).toMatchObject({ tier: 'platinum', category: 'leads' });
  });

  it('counts this month and last month by India dates', async () => {
    const m = (await board(sup, 'month')).body.data;
    expect(m.from).toBe(`${today.slice(0, 7)}-01`);
    // Today's payment is in this month; yesterday's too unless today is the 1st.
    const sameMonth = y.slice(0, 7) === today.slice(0, 7);
    const money = rowsOf(m, 'money');
    expect(money[0]).toMatchObject({ id: tech.id, value: 900000, tier: 'platinum' });
    expect(money.some((r) => r.id === sup.id)).toBe(sameMonth);
    const last = (await board(sup, 'last_month')).body.data;
    expect(last.to).toBe(addDays(`${today.slice(0, 7)}-01`, -1));
    expect(rowsOf(last, 'money').some((r) => r.id === tech.id)).toBe(false);
  });

  it('keeps organizations apart', async () => {
    const d = (await board(bUser)).body.data;
    expect(rowsOf(d, 'calls')).toEqual([{ id: bUser.id, rank: 1, tier: 'platinum', value: 9 }]);
    for (const k of ['money', 'services', 'leads', 'followups', 'visits']) expect(rowsOf(d, k)).toEqual([]);
    expect(d.me).toMatchObject({ category: 'calls', tier: 'platinum' });
  });

  it('leaves out categories the plan does not include', async () => {
    await setPlan(B, 'starter'); // leads, service, billing
    expect((await board(bUser)).body.data.categories.map((c) => c.key)).toEqual(['money', 'services', 'leads', 'calls', 'followups']);
    await setPlan(B, 'free'); // attendance only
    const d = (await board(bUser)).body.data;
    expect(d.categories.map((c) => c.key)).toEqual(['money']);
    expect(d.empty).toBe(true);
    expect(d.me).toBeNull();
    await setPlan(B, 'enterprise');
  });

  it('is for the Super Admin, Admin staff and whoever is given it, and checks the period', async () => {
    expect((await api.get(`${V1}/champions`)).status).toBe(401);
    expect((await board(A)).status).toBe(200);
    for (const m of [s2, tech]) expect((await board(m)).status).toBe(403);
    expect((await board(staff)).status).toBe(200);
    expect((await api.get(`${V1}/champions`).set(staff.auth)).body.data.period).toBe('yesterday');
    expect((await board(staff, 'week')).status).toBe(422);
  });

  it('places records on the right side of midnight (fixed clock)', async () => {
    const C = await newOrg('Clock');
    await setPlan(C, 'enterprise');
    const tC = new mongoose.Types.ObjectId(C.user.tenantId);
    const me = C.user.id;
    // "Now" is 00:10 on 1 March, India time.
    const now = new Date('2026-02-28T18:40:00Z');
    await call(tC, me, ist('2026-02-28', '23:59', '59')); // yesterday, last month
    await call(tC, me, ist('2026-02-28', '00:00')); // yesterday, last month
    await call(tC, me, ist('2026-02-27', '23:59', '59')); // last month only
    await call(tC, me, ist('2026-03-01', '00:05')); // this month only
    await call(tC, me, ist('2026-02-01', '00:00')); // last month only
    await call(tC, me, ist('2026-01-31', '23:59', '59')); // none
    await visit(tC, me, '2026-02-28');
    await visit(tC, me, '2026-03-01');
    const ctx = await contextForUser(await User.findOne({ tenantId: tC, _id: me }));
    const run = (period) => runWithTenant(tC, () => champions(ctx, { period, now }));
    const value = async (period, key) => (await run(period)).categories.find((c) => c.key === key).rows[0]?.value || 0;
    expect(await value('yesterday', 'calls')).toBe(2);
    expect(await value('month', 'calls')).toBe(1);
    expect(await value('last_month', 'calls')).toBe(4);
    expect(await value('yesterday', 'visits')).toBe(1);
    expect(await value('month', 'visits')).toBe(1);
    expect(await value('last_month', 'visits')).toBe(1);
    expect((await run('yesterday')).label).toBe('Saturday, 28 February');
  });
});
