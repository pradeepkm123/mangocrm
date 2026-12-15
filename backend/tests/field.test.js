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

  it('lists the latest customers and leads with their details before anything is typed', async () => {
    const c = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Browse Customer', company: 'Browse Co', phone: '9333300001', address: '5 Mount Road', city: 'Chennai' })).body.data;
    const lead = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Browse', lastName: 'Lead', company: 'Lead Co', phone: '9333300002', location: 'Adyar, Chennai', priority: 'Hot', assigneeId: sales.id });
    expect(lead.status).toBe(201);
    const l = lead.body.data;

    const all = await api.get('/api/v1/field/targets').set(org.auth);
    expect(all.status).toBe(200);
    expect(all.body.data.length).toBeLessThanOrEqual(20);
    expect(all.body.data[0]).toMatchObject({ kind: 'lead', id: l.id, label: `#${l.leadNo} Browse Lead`, company: 'Lead Co', address: 'Adyar, Chennai', stage: 'New Enquiry', priority: 'Hot', assignee: expect.stringContaining('sales_executive'), visits: 0, lastVisit: null });
    expect(all.body.data[1]).toMatchObject({ kind: 'customer', id: c.id, label: 'Browse Customer', company: 'Browse Co', address: '5 Mount Road, Chennai', visits: 0 });

    const one = await api.get('/api/v1/field/targets?kind=customer&limit=1').set(org.auth);
    expect(one.body.data).toHaveLength(1);
    expect(one.body.data[0]).toMatchObject({ kind: 'customer', id: c.id });
    const found = await api.get('/api/v1/field/targets?q=Browse').set(org.auth);
    expect(found.body.data.map((x) => x.id).sort()).toEqual([c.id, l.id].sort());
    expect((await api.get('/api/v1/field/targets?limit=0').set(org.auth)).status).toBe(422);
    // The city is added to the address only when the address does not already name it.
    const twice = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'City Twice', address: '39, Main Road, KK Nagar, Chennai', city: 'Chennai' })).body.data;
    expect((await api.get('/api/v1/field/targets?q=City%20Twice').set(org.auth)).body.data[0]).toMatchObject({ id: twice.id, address: '39, Main Road, KK Nagar, Chennai' });

    // Field staff see only their own leads.
    expect((await api.get('/api/v1/field/targets?kind=lead').set(sales.auth)).body.data.map((x) => x.id)).toContain(l.id);
    expect((await api.get('/api/v1/field/targets?kind=lead').set(sales2.auth)).body.data.map((x) => x.id)).not.toContain(l.id);

    // A manager who plans visits but does not do them still gets the list for the plan dialog.
    const planner = await addMember(org, 'sales_manager');
    const { User } = await import('../src/models/index.js');
    await User.updateOne({ tenantId: org.user.tenantId, _id: planner.id }, { $set: { permRevokes: ['field.use'] } });
    const list = await api.get('/api/v1/field/targets').set(planner.auth);
    expect(list.status).toBe(200);
    expect(list.body.data.map((x) => x.id)).toContain(c.id);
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

describe('field dashboard, petrol, hand-noted km and plans', () => {
  let org, rep, rep2, staff, mgr;
  const yday = () => new Date(Date.now() - 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const daysAgo = (n) => new Date(Date.now() - n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  beforeAll(async () => {
    org = await newOrg('FieldGaps');
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'enterprise' } }).setOptions({ crossTenant: true });
    [rep, rep2, staff, mgr] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'staff'), addMember(org, 'sales_manager')]);
  });

  it('stores an optional petrol amount per km in the settings', async () => {
    const meta = await api.get('/api/v1/field/meta').set(rep.auth);
    expect(meta.body.data.settings.petrolPerKm).toBe(0); // off by default
    const s = await api.put('/api/v1/field/settings').set(org.auth).send({ ratePerKm: 4, petrolPerKm: 2.5 });
    expect(s.status).toBe(200);
    expect(s.body.data).toMatchObject({ ratePerKm: 400, petrolPerKm: 250 });
    expect((await api.put('/api/v1/field/settings').set(org.auth).send({ petrolPerKm: -1 })).status).toBe(422);
    expect((await api.put('/api/v1/field/settings').set(mgr.auth).send({ petrolPerKm: 3 })).status).toBe(403);
  });

  it('adds hand-noted km during the day; petrol and the claim follow the km that count', async () => {
    expect((await api.post('/api/v1/field/day/km').set(rep.auth).send({ km: 3 })).status).toBe(409); // day not started
    expect((await api.post('/api/v1/field/day/km').set(staff.auth).send({ km: 3 })).status).toBe(403);
    await api.post('/api/v1/field/day/start').set(rep.auth).send({ ...OFFICE, accuracy: 10 });
    await backdate(org, rep.id, 90);
    await api.post('/api/v1/field/track').set(rep.auth).send({ points: [{ ...TNAGAR, accuracy: 10, at: ago(60) }] });

    expect((await api.post('/api/v1/field/day/km').set(rep.auth).send({ km: 0 })).status).toBe(422);
    expect((await api.post('/api/v1/field/day/km').set(rep.auth).send({})).status).toBe(422);
    const a = await api.post('/api/v1/field/day/km').set(rep.auth).send({ km: 3, note: 'GPS off near Guindy' });
    expect(a.status).toBe(200);
    let d = a.body.data.day;
    expect(a.body.data.status).toBe('active');
    expect(d.addedKm).toBe(3);
    expect(d.kmEntries).toEqual([expect.objectContaining({ km: 3, note: 'GPS off near Guindy' })]);
    expect(d.km).toBeCloseTo(d.trackKm + 3, 1);
    expect(d).toMatchObject({ rate: 400, petrolRate: 250, allowance: Math.round(d.km * 400), petrol: Math.round(d.km * 250) });
    expect(d.claim).toBe(d.allowance + d.petrol);
    expect(d.kmFlag).toBe(true); // 3 km by hand on a ~2.6 km GPS track

    const b = await api.post('/api/v1/field/day/km').set(rep.auth).send({ km: 0.4 });
    d = b.body.data.day;
    expect(d.addedKm).toBe(3.4);
    expect(d.kmEntries).toHaveLength(2);

    // Team today carries petrol and the claim, per person and in the totals.
    const team = (await api.get('/api/v1/field/team').set(mgr.auth)).body.data;
    const row = team.rows.find((r) => r.user.id === rep.id);
    expect(row).toMatchObject({ km: d.km, allowance: d.allowance, petrol: d.petrol, claim: d.claim, kmFlag: true });
    expect(team.totals.petrol).toBe(team.rows.reduce((s, r) => s + r.petrol, 0));
    expect(team.totals.claim).toBe(team.totals.allowance + team.totals.petrol);

    // Ending the day recomputes the track and keeps the hand-noted km on top of it.
    const end = await api.post('/api/v1/field/day/end').set(rep.auth).send({ ...OFFICE, accuracy: 10 });
    d = end.body.data.day;
    expect(d.trackKm).toBeGreaterThan(5);
    expect(d.km).toBeCloseTo(d.trackKm + 3.4, 1);
    expect(d.petrol).toBe(Math.round(d.km * 250));
    expect(d.claim).toBe(Math.round(d.km * 400) + Math.round(d.km * 250));
    expect(d.kmFlag).toBe(true);
    expect((await api.post('/api/v1/field/day/km').set(rep.auth).send({ km: 1 })).status).toBe(409); // day ended

    // Month and report include petrol and the claim in their totals; the CSV has the columns.
    const mon = (await api.get(`/api/v1/field/month?month=${today().slice(0, 7)}`).set(rep.auth)).body.data;
    expect(mon.rows[0]).toMatchObject({ date: today(), addedKm: 3.4, petrol: d.petrol, claim: d.claim });
    expect(mon.totals).toMatchObject({ petrol: d.petrol, claim: d.claim });
    const rep_ = (await api.get(`/api/v1/field/report?from=${today()}&to=${today()}&userId=${rep.id}`).set(mgr.auth)).body.data;
    expect(rep_.rows[0]).toMatchObject({ petrol: d.petrol, claim: d.claim, manualDays: 1 });
    expect(rep_.totals).toMatchObject({ petrol: d.petrol, claim: d.claim });
    const csv = await api.get(`/api/v1/field/report/export?from=${today()}&to=${today()}`).set(mgr.auth);
    expect(csv.text).toContain('Petrol (INR),Travel claim (INR)');
    expect(csv.text).toContain(`${(d.petrol / 100).toFixed(2)},${(d.claim / 100).toFixed(2)}`);
    expect(csv.text.trim().split('\r\n').at(-1)).toMatch(/^Total,/);

    // A later change of the rates does not touch an ended day: a correction uses the frozen rates.
    await api.put('/api/v1/field/settings').set(org.auth).send({ petrolPerKm: 10 });
    const fixKm = await api.post(`/api/v1/field/days/${d.id}/manual-km`).set(rep.auth).send({ km: 20, reason: 'Bike meter' });
    expect(fixKm.body.data).toMatchObject({ km: 20, allowance: 8000, petrol: 5000, claim: 13000 });
    await api.put('/api/v1/field/settings').set(org.auth).send({ petrolPerKm: 2.5 });
  });

  it('does not flag a small hand-noted addition and refuses additions over an override', async () => {
    await api.post('/api/v1/field/day/start').set(rep2.auth).send({ ...OFFICE, accuracy: 10 });
    await backdate(org, rep2.id, 90);
    await api.post('/api/v1/field/track').set(rep2.auth).send({ points: [{ ...TNAGAR, accuracy: 10, at: ago(60) }] });
    const r = await api.post('/api/v1/field/day/km').set(rep2.auth).send({ km: 1 });
    expect(r.body.data.day).toMatchObject({ addedKm: 1, kmFlag: false });
    const day = r.body.data.day;
    // An override for the whole day replaces GPS + additions; more additions would not count, so they are refused.
    const ov = await api.post(`/api/v1/field/days/${day.id}/manual-km`).set(rep2.auth).send({ km: 4, reason: 'Meter' });
    expect(ov.body.data.km).toBe(4);
    expect((await api.post('/api/v1/field/day/km').set(rep2.auth).send({ km: 1 })).status).toBe(409);
    const cleared = await api.post(`/api/v1/field/days/${day.id}/manual-km`).set(rep2.auth).send({ km: null });
    expect(cleared.body.data.km).toBeCloseTo(day.trackKm + 1, 1);
  });

  it('shows the day’s plans and earlier plans still not done, with contact details and a saved location', async () => {
    const { FieldPlan } = await import('../src/modules/field/model.js');
    const c = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Ravi', company: 'Sri Balaji Traders', phone: '9444455555', address: '12 Usman Road', city: 'Chennai' })).body.data;
    const p = await api.post('/api/v1/field/plans').set(mgr.auth).send({ userId: rep2.id, date: today(), target: { kind: 'customer', id: c.id }, note: 'Bring the catalogue' });
    expect(p.status).toBe(201);
    // Plans cannot be made for past dates through the API, so move two of them back in time.
    const old = await api.post('/api/v1/field/plans').set(mgr.auth).send({ userId: rep2.id, date: today(), target: { kind: 'customer', id: (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Old Plan Co' })).body.data.id } });
    const gone = await api.post('/api/v1/field/plans').set(mgr.auth).send({ userId: rep2.id, date: today(), target: { kind: 'customer', id: (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Cancelled Co' })).body.data.id } });
    await FieldPlan.updateOne({ tenantId: org.user.tenantId, _id: old.body.data.id }, { $set: { date: daysAgo(2) } });
    await FieldPlan.updateOne({ tenantId: org.user.tenantId, _id: gone.body.data.id }, { $set: { date: daysAgo(2), status: 'cancelled' } });

    // A check-in at the customer saves where they are; the plan can then be navigated to.
    const ci = await api.post('/api/v1/field/visits').set(rep2.auth).send({ ...TNAGAR, accuracy: 8, target: { kind: 'customer', id: c.id } });
    await api.post(`/api/v1/field/visits/${ci.body.data.id}/checkout`).set(rep2.auth).send({ ...TNAGAR, outcome: 'Interested' });

    const v = (await api.get('/api/v1/field/day').set(rep2.auth)).body.data;
    const plan = v.plans.find((x) => x.id === p.body.data.id);
    expect(plan).toMatchObject({
      overdue: false, note: 'Bring the catalogue', createdBy: { id: mgr.id },
      target: { name: 'Ravi', company: 'Sri Balaji Traders', phone: '9444455555', address: '12 Usman Road, Chennai', location: { lat: TNAGAR.lat, lng: TNAGAR.lng } },
    });
    expect(v.overdue.map((x) => x.id)).toEqual([old.body.data.id]);
    expect(v.overdue[0]).toMatchObject({ overdue: true, date: daysAgo(2), status: 'planned' });
    expect(v.overdue[0].target.location).toBeNull();

    // On the earlier date itself the plan is that day's plan, not overdue.
    const then = (await api.get(`/api/v1/field/day?date=${daysAgo(2)}`).set(rep2.auth)).body.data;
    expect(then.plans.find((x) => x.id === old.body.data.id)).toMatchObject({ overdue: false });
    expect(then.overdue.map((x) => x.id)).not.toContain(old.body.data.id);

    // A manager sees the same overdue plan on the person's day; checking in from it clears it.
    expect((await api.get(`/api/v1/field/day?userId=${rep2.id}`).set(mgr.auth)).body.data.overdue.map((x) => x.id)).toEqual([old.body.data.id]);
    const fromPlan = await api.post('/api/v1/field/visits').set(rep2.auth).send({ ...TNAGAR, planId: old.body.data.id });
    expect(fromPlan.status).toBe(201);
    await api.post(`/api/v1/field/visits/${fromPlan.body.data.id}/checkout`).set(rep2.auth).send({ ...TNAGAR, outcome: 'Interested' });
    expect((await api.get('/api/v1/field/day').set(rep2.auth)).body.data.overdue).toEqual([]);
  });

  it('plans a visit from a lead; the person sees it with the lead’s details', async () => {
    const lead = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Meena', lastName: 'Iyer', company: 'Iyer Clinics', phone: '9555566666', location: 'Anna Nagar, Chennai' });
    expect(lead.status).toBe(201);
    const id = lead.body.data.id;
    const target = { kind: 'lead', id };
    expect((await api.post('/api/v1/field/plans').set(rep.auth).send({ userId: rep2.id, date: today(), target })).status).toBe(403); // no field.view_team
    expect((await api.post('/api/v1/field/plans').set(mgr.auth).send({ userId: rep2.id, date: yday(), target })).status).toBe(400);
    const p = await api.post('/api/v1/field/plans').set(mgr.auth).send({ userId: rep2.id, date: today(), target, note: 'Wants a quote for 10 cameras' });
    expect(p.status).toBe(201);
    expect(p.body.data.target).toMatchObject({ kind: 'lead', id, name: 'Meena Iyer', company: 'Iyer Clinics' });
    const v = (await api.get('/api/v1/field/day').set(rep2.auth)).body.data;
    expect(v.plans.find((x) => x.id === p.body.data.id)).toMatchObject({
      status: 'planned', note: 'Wants a quote for 10 cameras', createdBy: { id: mgr.id },
      target: { kind: 'lead', id, name: 'Meena Iyer', company: 'Iyer Clinics', phone: '9555566666', address: 'Anna Nagar, Chennai' },
    });
    const notif = await api.get('/api/v1/notifications').set(rep2.auth);
    expect(notif.body.data.items.some((n) => n.type === 'field.plan' && n.body.includes('Meena Iyer'))).toBe(true);
  });

  it('serves a dashboard for the team, and for field staff only their own figures', async () => {
    expect((await api.get('/api/v1/field/dashboard?date=08-12-2026').set(mgr.auth)).status).toBe(422);
    expect((await api.get('/api/v1/field/dashboard').set(staff.auth)).status).toBe(403);
    const dash = await api.get('/api/v1/field/dashboard').set(mgr.auth);
    expect(dash.status).toBe(200);
    const b = dash.body.data;
    const team = (await api.get('/api/v1/field/team').set(mgr.auth)).body.data;
    expect(b).toMatchObject({ date: today(), self: false });
    expect(b.totals).toEqual(team.totals);
    expect(b.totals).toMatchObject({ onField: 2, visits: 2 });
    expect(b.rows.map((r) => r.user.id).sort()).toEqual(team.rows.map((r) => r.user.id).sort());
    expect(b.rows.find((r) => r.user.id === rep2.id)).toMatchObject({ status: 'active', visits: 2 });
    // Today's plans for rep2: the customer plan and the lead plan (both still planned); the old one was visited.
    expect(b.plans).toMatchObject({ total: 2, visited: 0, pending: 2, overdue: 0 });
    expect(b.trend).toHaveLength(7);
    expect(b.trend.at(-1)).toEqual({ date: today(), visits: 2 });
    expect(b.trend[0].date).toBe(daysAgo(6));
    // Live today, how the visits went and the latest visits come from the same day's records.
    expect(b.live.atSite + b.live.moving + b.live.ended + b.live.notStarted).toBe(b.totals.staff);
    expect(b.live.atSite + b.live.moving).toBeGreaterThanOrEqual(1);
    expect(b.outcomes.reduce((s, o) => s + o.count, 0)).toBe(2);
    expect(b.latest).toHaveLength(2);
    expect(b.latest.every((x) => x.user.id === rep2.id && x.user.name)).toBe(true);
    expect(new Date(b.latest[0].at).getTime()).toBeGreaterThanOrEqual(new Date(b.latest[1].at).getTime());
    expect(team.visits).toBeUndefined(); // the team view keeps its shape

    // Overdue is counted for the dashboard's people.
    const { FieldPlan } = await import('../src/modules/field/model.js');
    const c = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Late Co' })).body.data;
    const late = await api.post('/api/v1/field/plans').set(mgr.auth).send({ userId: rep.id, date: today(), target: { kind: 'customer', id: c.id } });
    await FieldPlan.updateOne({ tenantId: org.user.tenantId, _id: late.body.data.id }, { $set: { date: yday() } });
    const b2 = (await api.get('/api/v1/field/dashboard').set(mgr.auth)).body.data;
    expect(b2.plans.overdue).toBe(1);
    expect(b2.plans.items.find((x) => x.id === late.body.data.id)).toMatchObject({ overdue: true, date: yday(), user: { id: rep.id } });

    // Field staff without field.view_team: the same dashboard, limited to themselves.
    const mine = (await api.get('/api/v1/field/dashboard').set(rep.auth)).body.data;
    expect(mine.self).toBe(true);
    expect(mine.rows.map((r) => r.user.id)).toEqual([rep.id]);
    expect(mine.totals).toMatchObject({ staff: 1, onField: 1, visits: 0 });
    expect(mine.totals.claim).toBe(mine.rows[0].claim);
    expect(mine.plans).toMatchObject({ total: 0, overdue: 1 });
    expect(mine.plans.items.every((x) => x.user.id === rep.id)).toBe(true);

    // A past date: nothing recorded yet.
    const past = (await api.get(`/api/v1/field/dashboard?date=${daysAgo(3)}`).set(mgr.auth)).body.data;
    expect(past.totals).toMatchObject({ onField: 0, visits: 0, km: 0, claim: 0 });
    expect(past.trend.at(-1).date).toBe(daysAgo(3));

    // Another organization sees none of it.
    const other = await newOrg('FieldGapsOther');
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: other.user.tenantId }, { $set: { plan: 'enterprise' } }).setOptions({ crossTenant: true });
    const o = (await api.get('/api/v1/field/dashboard').set(other.auth)).body.data;
    expect(o.rows.map((r) => r.user.id)).not.toContain(rep.id);
    expect(o.totals).toMatchObject({ visits: 0, claim: 0 });
    expect(o.plans).toMatchObject({ total: 0, overdue: 0, items: [] });
  });
});
