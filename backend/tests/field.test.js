import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { filterTrack, haversineKm, pathKm } from '../src/modules/field/geo.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const OFFICE = { lat: 13.0604, lng: 80.2496 };
const TNAGAR = { lat: 13.0418, lng: 80.2341 };
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

async function photo(user) {
  const r = await api.post('/api/v1/files').set(user.auth).field('purpose', 'field.photo').attach('file', PNG, { filename: 'odo.png', contentType: 'image/png' });
  expect(r.status).toBe(201);
  return r.body.data.id;
}

/** Backdate a running day so test track points can lie in the past. */
async function backdate(org, userId, minutes) {
  const { FieldDay } = await import('../src/modules/field/model.js');
  const at = new Date(Date.now() - minutes * 60_000);
  await FieldDay.updateOne({ tenantId: org.user.tenantId, userId, date: today() }, { $set: { startedAt: at, 'start.at': at } });
}

describe('field geometry', () => {
  it('measures haversine distance and filters bad GPS fixes', () => {
    expect(haversineKm(OFFICE, TNAGAR)).toBeGreaterThan(2.5);
    expect(haversineKm(OFFICE, TNAGAR)).toBeLessThan(2.8);
    const start = { ...OFFICE, at: new Date(Date.now() - 60 * 60_000) };
    const r = filterTrack(start, [
      { lat: 13.0560, lng: 80.2460, accuracy: 12, at: ago(50) }, // ~0.6 km, fine
      { lat: 13.0500, lng: 80.2420, accuracy: 900, at: ago(45) }, // low accuracy
      { lat: 28.6139, lng: 77.2090, accuracy: 10, at: ago(40) }, // Delhi in 10 minutes: implausible
      { lat: 13.0560, lng: 80.24601, accuracy: 10, at: ago(35) }, // standing still: not stored
      { ...TNAGAR, accuracy: 15, at: ago(20) },
    ], { minAccuracyM: 100, maxSpeedKmh: 150, notBefore: start.at });
    expect(r.accepted).toHaveLength(2);
    expect(r.dropped).toBe(2);
    expect(r.skipped).toBe(1);
    expect(r.km).toBeCloseTo(pathKm([start, ...r.accepted]), 6);
  });
});

describe('field day', () => {
  let org, sales, sales2, staff, manager;
  beforeAll(async () => {
    org = await newOrg('Field');
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'enterprise' } }).setOptions({ crossTenant: true }); // more than 5 users
    [sales, sales2, staff, manager] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'staff'), addMember(org, 'sales_manager')]);
    const s = await api.put('/api/v1/field/settings').set(org.auth).send({ ratePerKm: 4, minAccuracyM: 100, requireCheckinPhoto: false });
    expect(s.status).toBe(200);
    expect(s.body.data.ratePerKm).toBe(400); // rupees in, paise stored
  });

  it('runs a whole day: start, track, check in and out, end with distance and allowance', async () => {
    const odo = await photo(sales);
    const start = await api.post('/api/v1/field/day/start').set(sales.auth).send({ ...OFFICE, accuracy: 12, photoId: odo, odometer: 18240 });
    expect(start.status).toBe(201);
    expect(start.body.data.status).toBe('active');
    expect(start.body.data.day.startPhoto.id).toBe(odo);
    expect((await api.post('/api/v1/field/day/start').set(sales.auth).send(OFFICE)).status).toBe(409);
    await backdate(org, sales.id, 90);

    const tr = await api.post('/api/v1/field/track').set(sales.auth).send({ points: [
      { lat: 13.0560, lng: 80.2460, accuracy: 12, at: ago(80) },
      { lat: 13.0500, lng: 80.2420, accuracy: 900, at: ago(75) },
      { lat: 28.6139, lng: 77.2090, accuracy: 10, at: ago(70) },
      { ...TNAGAR, accuracy: 15, at: ago(60) },
    ] });
    expect(tr.status).toBe(200);
    expect(tr.body.data).toMatchObject({ active: true, accepted: 2, dropped: 2 });
    expect(tr.body.data.km).toBeGreaterThan(2.5);

    // New customer at the door: phone already used by an existing customer → duplicate warning.
    const existing = await api.post('/api/v1/customers').set(org.auth).send({ name: 'Lakshmi Stores', phone: '9840012345' });
    const dup = await api.post('/api/v1/field/visits').set(sales.auth).send({ ...TNAGAR, create: { kind: 'customer', name: 'Lakshmi', phone: '+91 98400 12345' } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.duplicates[0]).toMatchObject({ kind: 'customer', id: existing.body.data.id });
    const look = await api.get('/api/v1/field/targets?phone=098400-12345').set(sales.auth);
    expect(look.body.data[0]).toMatchObject({ kind: 'customer', visible: true });

    const ci = await api.post('/api/v1/field/visits').set(sales.auth).send({ ...TNAGAR, accuracy: 9, target: { kind: 'customer', id: existing.body.data.id }, purpose: 'Sales visit', photoIds: [await photo(sales)] });
    expect(ci.status).toBe(201);
    expect(ci.body.data).toMatchObject({ open: true, target: { kind: 'customer', label: 'Lakshmi Stores' } });
    expect(ci.body.data.photos).toHaveLength(1);
    expect((await api.post('/api/v1/field/visits').set(sales.auth).send({ ...TNAGAR, target: { kind: 'customer', id: existing.body.data.id } })).status).toBe(409);
    expect((await api.post('/api/v1/field/day/end').set(sales.auth).send(OFFICE)).status).toBe(409); // still checked in

    const due = new Date(Date.now() + 3 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const co = await api.post(`/api/v1/field/visits/${ci.body.data.id}/checkout`).set(sales.auth).send({ ...TNAGAR, outcome: 'Interested', notes: 'Wants 4 cameras', nextStep: { kind: 'task', date: due } });
    expect(co.status).toBe(200);
    expect(co.body.data).toMatchObject({ open: false, outcome: 'Interested', nextStep: { kind: 'task', date: due } });
    const todo = await api.get(`/api/v1/tasks?date=${due}`).set(sales.auth);
    expect(todo.body.data.items.map((t) => t.title)).toContain('Follow up: Lakshmi Stores');
    const cust = await api.get(`/api/v1/customers/${existing.body.data.id}`).set(org.auth);
    expect(cust.body.data.notes.at(-1).text).toContain('Field visit · Interested');
    expect((await api.post(`/api/v1/field/visits/${ci.body.data.id}/checkout`).set(sales.auth).send({ ...TNAGAR, outcome: 'Interested' })).status).toBe(409);

    const end = await api.post('/api/v1/field/day/end').set(sales.auth).send({ ...OFFICE, accuracy: 10, odometer: 18246 });
    expect(end.status).toBe(200);
    const d = end.body.data.day;
    expect(end.body.data.status).toBe('ended');
    expect(d.trackKm).toBeGreaterThan(5); // office → T Nagar → back to the office
    expect(d.km).toBe(d.trackKm);
    expect(d.allowance).toBe(Math.round(d.km * 400));
    expect(end.body.data.track.length).toBeGreaterThanOrEqual(4);
    expect((await api.post('/api/v1/field/track').set(sales.auth).send({ points: [{ ...OFFICE, accuracy: 5, at: new Date().toISOString() }] })).body.data.active).toBe(false);
    expect((await api.post('/api/v1/field/visits').set(sales.auth).send({ ...OFFICE, target: { kind: 'customer', id: existing.body.data.id } })).status).toBe(409);

    // Manual km needs a reason; the allowance follows the km that counts.
    expect((await api.post(`/api/v1/field/days/${d.id}/manual-km`).set(sales.auth).send({ km: 12 })).status).toBe(422);
    const man = await api.post(`/api/v1/field/days/${d.id}/manual-km`).set(sales.auth).send({ km: 12, reason: 'Bike meter reading' });
    expect(man.status).toBe(200);
    expect(man.body.data).toMatchObject({ km: 12, manualKm: 12, allowance: 4800, kmFlag: true });
    expect((await api.post(`/api/v1/field/days/${d.id}/manual-km`).set(sales2.auth).send({ km: 1, reason: 'not mine' })).status).toBe(404);
    expect((await api.post(`/api/v1/field/days/${d.id}/manual-km`).set(manager.auth).send({ km: 1, reason: 'manager' })).status).toBe(403);
    const cleared = await api.post(`/api/v1/field/days/${d.id}/manual-km`).set(org.auth).send({ km: null });
    expect(cleared.body.data.km).toBe(d.trackKm);

    // Month and report.
    const mon = await api.get(`/api/v1/field/month?month=${today().slice(0, 7)}`).set(sales.auth);
    expect(mon.body.data.rows[0]).toMatchObject({ date: today(), visits: 1 });
    const rep = await api.get(`/api/v1/field/report?from=${today()}&to=${today()}`).set(manager.auth);
    expect(rep.status).toBe(200);
    expect(rep.body.data.rows.find((r) => r.user.id === sales.id)).toMatchObject({ days: 1, visits: 1, km: d.trackKm });
    const csv = await api.get(`/api/v1/field/report/export?from=${today()}&to=${today()}`).set(manager.auth);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Travel allowance (INR)');
  });

  it('creates a new lead at check-in and enforces the photo rule', async () => {
    await api.put('/api/v1/field/settings').set(org.auth).send({ requireCheckinPhoto: true });
    await api.post('/api/v1/field/day/start').set(sales2.auth).send(OFFICE);
    const noPhoto = await api.post('/api/v1/field/visits').set(sales2.auth).send({ ...TNAGAR, create: { kind: 'lead', name: 'Ganesh Kumar', company: 'GK Motors', phone: '9000011111' } });
    expect(noPhoto.status).toBe(400);
    const ok = await api.post('/api/v1/field/visits').set(sales2.auth).send({ ...TNAGAR, photoIds: [await photo(sales2)], create: { kind: 'lead', name: 'Ganesh Kumar', company: 'GK Motors', phone: '9000011111' } });
    expect(ok.status).toBe(201);
    expect(ok.body.data.createdHere).toBe(true);
    const lead = (await api.get(`/api/v1/leads?q=${encodeURIComponent('GK Motors')}`).set(org.auth)).body.data[0];
    expect(lead).toMatchObject({ firstName: 'Ganesh', lastName: 'Kumar', source: 'Field visit' });
    // Follow-up date goes on the lead.
    const due = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const co = await api.post(`/api/v1/field/visits/${ok.body.data.id}/checkout`).set(sales2.auth).send({ ...TNAGAR, outcome: 'Follow-up needed', nextStep: { kind: 'followup', date: due } });
    expect(co.status).toBe(200);
    expect((await api.get(`/api/v1/leads/${lead.id}`).set(org.auth)).body.data.followUp).toBe(due);
    await api.put('/api/v1/field/settings').set(org.auth).send({ requireCheckinPhoto: false });
  });

  it('refuses people without field permissions and managers-only actions', async () => {
    expect((await api.post('/api/v1/field/day/start').set(staff.auth).send(OFFICE)).status).toBe(403);
    expect((await api.get('/api/v1/field/meta').set(staff.auth)).status).toBe(403);
    expect((await api.get('/api/v1/field/team').set(sales.auth)).status).toBe(403);
    expect((await api.get(`/api/v1/field/report?from=${today()}&to=${today()}`).set(sales.auth)).status).toBe(403);
    expect((await api.put('/api/v1/field/settings').set(manager.auth).send({ ratePerKm: 9 })).status).toBe(403);
    expect((await api.get(`/api/v1/field/day?userId=${sales2.id}`).set(sales.auth)).status).toBe(403);
    expect((await api.post('/api/v1/field/plans').set(sales.auth).send({ userId: sales2.id, date: today(), target: { kind: 'customer', id: sales.id } })).status).toBe(403);
  });

  it('plans visits for field staff, who check in from the plan', async () => {
    const c = await api.post('/api/v1/customers').set(org.auth).send({ name: 'Planned Customer', phone: '9111122222' });
    const plan = await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: sales.id, date: today(), target: { kind: 'customer', id: c.body.data.id }, note: 'Collect cheque' });
    expect(plan.status).toBe(201);
    expect(plan.body.data).toMatchObject({ status: 'planned', user: { id: sales.id }, target: { label: 'Planned Customer' } });
    expect((await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: sales.id, date: today(), target: { kind: 'customer', id: c.body.data.id } })).status).toBe(409);
    expect((await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: staff.id, date: today(), target: { kind: 'customer', id: c.body.data.id } })).status).toBe(400);
    expect((await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: sales.id, date: '2020-01-01', target: { kind: 'customer', id: c.body.data.id } })).status).toBe(400);

    const mine = await api.get(`/api/v1/field/plans?date=${today()}`).set(sales.auth);
    expect(mine.body.data.map((p) => p.id)).toContain(plan.body.data.id);
    const notif = await api.get('/api/v1/notifications').set(sales.auth);
    expect(notif.body.data.items.some((n) => n.type === 'field.plan')).toBe(true);

    // sales2 still has today's day running (previous test) and checks out first.
    const day2 = (await api.get('/api/v1/field/day').set(sales2.auth)).body.data;
    expect(day2.status).toBe('active');
    const p2 = await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: sales2.id, date: today(), target: { kind: 'customer', id: c.body.data.id } });
    const ci = await api.post('/api/v1/field/visits').set(sales2.auth).send({ ...TNAGAR, planId: p2.body.data.id });
    expect(ci.status).toBe(201);
    expect(ci.body.data.planId).toBe(p2.body.data.id);
    const after = (await api.get(`/api/v1/field/plans?date=${today()}&userId=${sales2.id}`).set(manager.auth)).body.data.find((p) => p.id === p2.body.data.id);
    expect(after).toMatchObject({ status: 'visited', visitId: ci.body.data.id });
    expect((await api.patch(`/api/v1/field/plans/${p2.body.data.id}`).set(manager.auth).send({ status: 'cancelled' })).status).toBe(409);

    // Team view shows sales2 at the site and sales' finished day.
    const team = await api.get('/api/v1/field/team').set(manager.auth);
    expect(team.status).toBe(200);
    const row = team.body.data.rows.find((r) => r.user.id === sales2.id);
    expect(row).toMatchObject({ status: 'at_site', at: 'Planned Customer', visits: 2 });
    expect(row.lastPoint).toMatchObject({ lat: TNAGAR.lat, lng: TNAGAR.lng });
    expect(team.body.data.rows.find((r) => r.user.id === sales.id).status).toBe('ended');
    expect(team.body.data.rows.some((r) => r.user.id === staff.id)).toBe(false);

    const cancel = await api.patch(`/api/v1/field/plans/${plan.body.data.id}`).set(manager.auth).send({ status: 'cancelled', cancelReason: 'Customer travelling' });
    expect(cancel.body.data.status).toBe('cancelled');
  });

  it('limits a team leader to their own team', async () => {
    const leader = await addMember(org, 'team_leader');
    const mine = await addMember(org, 'sales_executive', { managerId: leader.id });
    const team = await api.get('/api/v1/field/team').set(leader.auth);
    const ids = team.body.data.rows.map((r) => r.user.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(sales.id);
    expect((await api.get(`/api/v1/field/day?userId=${mine.id}`).set(leader.auth)).status).toBe(200);
    expect((await api.get(`/api/v1/field/day?userId=${sales.id}`).set(leader.auth)).status).toBe(403);
    const c = await api.post('/api/v1/customers').set(org.auth).send({ name: 'Team Customer' });
    expect((await api.post('/api/v1/field/plans').set(leader.auth).send({ userId: sales.id, date: today(), target: { kind: 'customer', id: c.body.data.id } })).status).toBe(403);
    expect((await api.post('/api/v1/field/plans').set(leader.auth).send({ userId: mine.id, date: today(), target: { kind: 'customer', id: c.body.data.id } })).status).toBe(201);
  });

  it('isolates tenants', async () => {
    const other = await newOrg('FieldOther');
    const otherSales = await addMember(other, 'sales_executive');
    const day = (await api.get('/api/v1/field/day').set(sales.auth)).body.data.day;
    expect((await api.get(`/api/v1/field/day?userId=${sales.id}`).set(other.auth)).status).toBe(404);
    expect((await api.post(`/api/v1/field/days/${day.id}/manual-km`).set(other.auth).send({ km: 1, reason: 'cross tenant' })).status).toBe(404);
    const visits = (await api.get(`/api/v1/field/day?userId=${sales2.id}`).set(org.auth)).body.data.visits;
    await api.post('/api/v1/field/day/start').set(otherSales.auth).send(OFFICE);
    expect((await api.post(`/api/v1/field/visits/${visits.at(-1).id}/checkout`).set(otherSales.auth).send({ ...OFFICE, outcome: 'Interested' })).status).toBe(404);
    const plans = (await api.get(`/api/v1/field/plans?date=${today()}`).set(org.auth)).body.data;
    expect((await api.patch(`/api/v1/field/plans/${plans[0].id}`).set(other.auth).send({ note: 'x' })).status).toBe(404);
    const cust = await api.post('/api/v1/customers').set(org.auth).send({ name: 'Org A only' });
    expect((await api.post('/api/v1/field/visits').set(otherSales.auth).send({ ...OFFICE, target: { kind: 'customer', id: cust.body.data.id } })).status).toBe(404);
    expect((await api.get('/api/v1/field/team').set(other.auth)).body.data.rows.map((r) => r.user.id)).not.toContain(sales.id);
  });

  it('ends days left running on an earlier date', async () => {
    const { FieldDay, FieldVisit } = await import('../src/modules/field/model.js');
    const { autoEnd } = await import('../src/modules/field/service.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const tenantId = org.user.tenantId;
    const yday = new Date(Date.now() - 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const at = new Date(Date.now() - 26 * 3600_000);
    const day = await FieldDay.create({ tenantId, userId: manager.id, date: yday, startedAt: at, start: { ...OFFICE, acc: 10, at }, lastPoint: { ...TNAGAR, acc: 10, at: new Date(at.getTime() + 3600_000) } });
    await FieldVisit.create({ tenantId, dayId: day._id, userId: manager.id, date: yday, target: { kind: 'customer', id: day._id, label: 'Someone' }, checkIn: { ...TNAGAR, acc: 10, at: new Date(at.getTime() + 1800_000) } });
    const n = await runWithTenant(tenantId, () => autoEnd({ tenantId: day.tenantId }));
    expect(n).toBeGreaterThanOrEqual(1);
    const closed = await FieldDay.findOne({ tenantId, _id: day._id });
    expect(closed.autoEnded).toBe(true);
    expect(closed.endedAt.getTime()).toBe(at.getTime() + 3600_000);
    const v = await FieldVisit.findOne({ tenantId, dayId: day._id });
    expect(v.autoClosed).toBe(true);
    expect(v.minutes).toBe(30);
  });

  it('is gated by the plan feature', async () => {
    const a = await newOrg('FieldPlan');
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: a.user.tenantId }, { $set: { plan: 'starter' } }).setOptions({ crossTenant: true });
    const r = await api.get('/api/v1/field/meta').set(a.auth);
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_UPGRADE_REQUIRED');
  });
});
