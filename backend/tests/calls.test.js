import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { normalizePhone, phoneRegex } from '../src/modules/calls/phone.js';
import { INGEST_LIMIT } from '../src/modules/calls/index.js';

useTestApp();

const ymdIST = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const minsAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();
const device = (token) => ({ Authorization: `Device ${token}` });

async function enterprise(org) {
  const { Tenant } = await import('../src/models/index.js');
  await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'enterprise' } }).setOptions({ crossTenant: true });
}

describe('phone numbers', () => {
  it('normalises Indian numbers and matches stored formats', () => {
    expect(normalizePhone('+91 98400 12345')).toBe('9840012345');
    expect(normalizePhone('098400-12345')).toBe('9840012345');
    expect(normalizePhone('9840012345')).toBe('9840012345');
    expect(phoneRegex('+919840012345').test('98400 12345')).toBe(true);
    expect(phoneRegex('9840012345').test('9840012346')).toBe(false);
    expect(phoneRegex('123')).toBeNull();
  });
});

describe('call leads', () => {
  let org, sales, sales2, support, staff, token, deviceId, lead;
  beforeAll(async () => {
    org = await newOrg('Calls');
    await enterprise(org);
    [sales, sales2, support, staff] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'support_executive'), addMember(org, 'staff')]);
    lead = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Known', lastName: 'Lead', phone: '98410 00001' })).body.data;
    await api.post('/api/v1/customers').set(org.auth).send({ name: 'Known Customer', phone: '9752000000' });
  });

  it('registers a phone, shows the token once and stores only its hash', async () => {
    const r = await api.post('/api/v1/calls/devices').set(sales.auth).send({ name: 'Work phone' });
    expect(r.status).toBe(201);
    token = r.body.data.token;
    deviceId = r.body.data.device.id;
    expect(token).toMatch(/^cdv_/);
    expect(r.body.data.device.tokenTail).toBe(token.slice(-4));
    const list = await api.get('/api/v1/calls/devices').set(sales.auth);
    expect(list.body.data).toHaveLength(1);
    expect(JSON.stringify(list.body.data)).not.toContain(token);
    const { CallDevice } = await import('../src/modules/calls/model.js');
    const raw = await CallDevice.findOne({ tenantId: org.user.tenantId, _id: deviceId }).select('+tokenHash').lean();
    expect(raw.tokenHash).not.toContain(token);
    // Only managers register phones for other people.
    expect((await api.post('/api/v1/calls/devices').set(sales.auth).send({ name: 'Not mine', userId: sales2.id })).status).toBe(403);
    const forOther = await api.post('/api/v1/calls/devices').set(org.auth).send({ name: 'Sneha phone', userId: sales2.id });
    expect(forOther.body.data.device.user.id).toBe(sales2.id);
    expect((await api.post('/api/v1/calls/devices').set(org.auth).send({ name: 'Staff phone', userId: staff.id })).status).toBe(400);
  });

  it('ingests call logs idempotently and classifies them', async () => {
    expect((await api.post('/api/v1/calls/ingest').send({ calls: [] })).status).toBe(401);
    expect((await api.post('/api/v1/calls/ingest').set(device('cdv_forged')).send({ calls: [{ number: '1', direction: 'incoming', startedAt: minsAgo(1) }] })).status).toBe(401);
    const status = await api.get('/api/v1/calls/ingest').set(device(token));
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({ user: { id: sales.id }, minCallSeconds: 60 });

    const calls = [
      { number: '+91 99999 00001', direction: 'incoming', startedAt: minsAgo(50), durationSec: 240 }, // unknown → call lead
      { number: '+91 99999 00002', direction: 'incoming', startedAt: minsAgo(45), durationSec: 180 }, // unknown → call lead
      { number: '+91 99999 00003', direction: 'incoming', startedAt: minsAgo(44), durationSec: 120 }, // unknown → call lead
      { number: '+919841000001', direction: 'incoming', startedAt: minsAgo(40), durationSec: 200 }, // existing lead
      { number: '09752000000', direction: 'incoming', startedAt: minsAgo(35), durationSec: 300 }, // customer
      { number: '9999900004', direction: 'incoming', startedAt: minsAgo(30), durationSec: 20 }, // too short
      { number: '9999900005', direction: 'outgoing', startedAt: minsAgo(25), durationSec: 400 },
      { number: '9999900006', direction: 'missed', startedAt: minsAgo(20), durationSec: 15 },
      { number: '9999900007', direction: 'incoming', startedAt: new Date(Date.now() + 3600_000).toISOString(), durationSec: 90 }, // future → invalid
    ];
    const r = await api.post('/api/v1/calls/ingest').set(device(token)).send({ calls });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ received: 9, created: 8, duplicates: 0, invalid: 1, callLeads: 3 });
    const again = await api.post('/api/v1/calls/ingest').set(device(token)).send({ calls });
    expect(again.body.data).toMatchObject({ created: 0, duplicates: 8 });

    const counts = (await api.get('/api/v1/calls/counts').set(sales.auth)).body.data;
    expect(counts).toMatchObject({ pending: 3, existing: 1, all: 8 });
    const all = (await api.get('/api/v1/calls?status=all').set(sales.auth)).body.data;
    const byPhone = Object.fromEntries(all.map((c) => [c.phone, c]));
    expect(byPhone['9841000001']).toMatchObject({ status: 'existing', match: { kind: 'lead' } });
    expect(byPhone['9841000001'].leadId.id).toBe(lead.id);
    expect(byPhone['9752000000']).toMatchObject({ status: null, match: { kind: 'customer', label: 'Known Customer' } });
    expect(byPhone['9999900006']).toMatchObject({ direction: 'missed', durationSec: 0, status: null });
    // Other staff do not see these calls.
    expect((await api.get('/api/v1/calls/counts').set(sales2.auth)).body.data.all).toBe(0);
    const notif = await api.get('/api/v1/notifications').set(sales.auth);
    expect(notif.body.data.items.some((n) => n.type === 'calls.new')).toBe(true);
  });

  it('adds a call to leads through the lead service, or links the existing lead', async () => {
    const pending = (await api.get('/api/v1/calls?status=pending').set(sales.auth)).body.data;
    const c1 = pending.find((c) => c.phone === '9999900001');
    expect((await api.post(`/api/v1/calls/${c1.id}/accept`).set(support.auth).send({ firstName: 'X' })).status).toBe(403); // no leads.create
    expect((await api.post(`/api/v1/calls/${c1.id}/accept`).set(sales2.auth).send({ firstName: 'X' })).status).toBe(404); // not their call
    const acc = await api.post(`/api/v1/calls/${c1.id}/accept`).set(sales.auth).send({ firstName: 'Ravi', company: 'Ravi Agencies', interest: 'CCTV' });
    expect(acc.status).toBe(200);
    expect(acc.body.data.status).toBe('accepted');
    const created = (await api.get(`/api/v1/leads/${acc.body.data.lead.id}`).set(org.auth)).body.data;
    expect(created).toMatchObject({ firstName: 'Ravi', company: 'Ravi Agencies', source: 'Phone call', phone: '9999900001' });
    expect(created.notes[0].text).toContain('incoming call');
    expect((await api.post(`/api/v1/calls/${c1.id}/accept`).set(sales.auth).send({ firstName: 'Ravi' })).status).toBe(409);

    // The number became a lead after the call was captured → "already a lead".
    const c2 = pending.find((c) => c.phone === '9999900002');
    const l2 = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Early', phone: '+91-99999-00002' });
    const ex = await api.post(`/api/v1/calls/${c2.id}/accept`).set(sales.auth).send({ firstName: 'Late' });
    expect(ex.body.data).toMatchObject({ status: 'existing', lead: { id: l2.body.data.id } });
  });

  it('needs approval when staff ignore a call, and can be undone', async () => {
    const c3 = (await api.get('/api/v1/calls?status=pending').set(sales.auth)).body.data.find((c) => c.phone === '9999900003');
    expect((await api.post(`/api/v1/calls/${c3.id}/ignore`).set(sales.auth).send({ reason: 'Made up reason' })).status).toBe(400);
    const req = await api.post(`/api/v1/calls/${c3.id}/ignore`).set(sales.auth).send({ reason: 'Wrong number', note: 'Asked for someone else' });
    expect(req.body.data.status).toBe('ignore_requested');
    const adminBell = await api.get('/api/v1/notifications').set(org.auth);
    expect(adminBell.body.data.items.some((n) => n.type === 'calls.ignore_request')).toBe(true);
    expect((await api.post(`/api/v1/calls/${c3.id}/decide`).set(sales.auth).send({ approve: true })).status).toBe(403);

    const rej = await api.post(`/api/v1/calls/${c3.id}/decide`).set(org.auth).send({ approve: false, note: 'This is a customer enquiry' });
    expect(rej.body.data).toMatchObject({ status: 'pending', decisionNote: 'This is a customer enquiry' });
    await api.post(`/api/v1/calls/${c3.id}/ignore`).set(sales.auth).send({ reason: 'Wrong number' });
    const withdraw = await api.post(`/api/v1/calls/${c3.id}/undo`).set(sales.auth);
    expect(withdraw.body.data.status).toBe('pending');
    await api.post(`/api/v1/calls/${c3.id}/ignore`).set(sales.auth).send({ reason: 'Wrong number' });
    const appr = await api.post(`/api/v1/calls/${c3.id}/decide`).set(org.auth).send({ approve: true });
    expect(appr.body.data).toMatchObject({ status: 'ignored', ignoreReason: 'Wrong number' });
    expect((await api.post(`/api/v1/calls/${c3.id}/undo`).set(sales.auth)).status).toBe(403);
    expect((await api.post(`/api/v1/calls/${c3.id}/undo`).set(org.auth)).body.data.status).toBe('pending');
    // A manager's own ignore applies at once.
    expect((await api.post(`/api/v1/calls/${c3.id}/ignore`).set(org.auth).send({ reason: 'Spam / promotional call' })).body.data.status).toBe('ignored');
  });

  it('logs calls by hand, applies the minimum length, and undoes manual entries only', async () => {
    expect((await api.put('/api/v1/calls/settings').set(sales.auth).send({ minCallMinutes: 2 })).status).toBe(403);
    const set = await api.put('/api/v1/calls/settings').set(org.auth).send({ minCallMinutes: 2, reasons: ['Wrong number', 'Spam / promotional call', 'Wrong number'] });
    expect(set.body.data).toMatchObject({ minCallMinutes: 2, reasons: ['Wrong number', 'Spam / promotional call'] });
    const short = await api.post('/api/v1/calls').set(sales2.auth).send({ phone: '9888800001', direction: 'incoming', startedAt: minsAgo(10), durationSec: 100 });
    expect(short.status).toBe(201);
    expect(short.body.data).toMatchObject({ source: 'manual', status: null });
    const long = await api.post('/api/v1/calls').set(sales2.auth).send({ phone: '9888800002', direction: 'incoming', startedAt: minsAgo(5), durationSec: 150, contactName: 'Walk-in' });
    expect(long.body.data.status).toBe('pending');
    expect((await api.post('/api/v1/calls').set(sales2.auth).send({ phone: '9888800003', direction: 'incoming', startedAt: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(422);
    expect((await api.delete(`/api/v1/calls/${long.body.data.id}`).set(sales.auth)).status).toBe(404);
    expect((await api.delete(`/api/v1/calls/${long.body.data.id}`).set(sales2.auth)).status).toBe(204);
    expect((await api.get('/api/v1/calls/counts').set(sales2.auth)).body.data.all).toBe(1);
    const captured = (await api.get('/api/v1/calls?status=all').set(sales.auth)).body.data[0];
    expect((await api.delete(`/api/v1/calls/${captured.id}`).set(sales.auth)).status).toBe(400);
    await api.put('/api/v1/calls/settings').set(org.auth).send({ minCallMinutes: 1 });
  });

  it('reports per staff and exports CSV', async () => {
    const day = ymdIST(), from = ymdIST(new Date(Date.now() - 864e5)); // the calls were in the last hour
    const r = await api.get(`/api/v1/calls/report?from=${from}&to=${day}`).set(org.auth);
    expect(r.status).toBe(200);
    const row = r.body.data.rows.find((x) => x.user.id === sales.id);
    expect(row).toMatchObject({ calls: 8, incoming: 6, outgoing: 1, missed: 1, accepted: 1, existing: 2, ignored: 1, pending: 0 });
    expect(row.talkSec).toBe(240 + 180 + 120 + 200 + 300 + 20 + 400);
    expect(r.body.data.days.reduce((a, d) => a + d.calls, 0)).toBe(9);
    // Staff only see their own numbers.
    const mine = await api.get(`/api/v1/calls/report?from=${from}&to=${day}`).set(sales2.auth);
    expect(mine.body.data.rows.map((x) => x.user.id)).toEqual([sales2.id]);
    expect((await api.get(`/api/v1/calls/report?from=${day}&to=${day}&userId=${sales.id}`).set(sales2.auth)).status).toBe(403);
    const csv = await api.get(`/api/v1/calls/report/export?from=${day}&to=${day}`).set(org.auth);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Talk time (min)');
  });

  it('refuses people without call permissions', async () => {
    expect((await api.get('/api/v1/calls').set(staff.auth)).status).toBe(403);
    expect((await api.post('/api/v1/calls/devices').set(staff.auth).send({ name: 'x' })).status).toBe(403);
    expect((await api.get('/api/v1/calls/settings').set(support.auth)).status).toBe(200);
  });

  it('rate limits uploads per phone and stops revoked phones', async () => {
    const d = (await api.post('/api/v1/calls/devices').set(sales2.auth).send({ name: 'Spare' })).body.data;
    let last;
    for (let i = 0; i <= INGEST_LIMIT; i++) last = await api.get('/api/v1/calls/ingest').set(device(d.token));
    expect(last.status).toBe(429);
    // Another phone is not affected.
    expect((await api.get('/api/v1/calls/ingest').set(device(token))).status).toBe(200);
    expect((await api.delete(`/api/v1/calls/devices/${deviceId}`).set(sales2.auth)).status).toBe(403);
    expect((await api.delete(`/api/v1/calls/devices/${deviceId}`).set(sales.auth)).status).toBe(204);
    expect((await api.get('/api/v1/calls/ingest').set(device(token))).status).toBe(401);
  });

  it('isolates tenants', async () => {
    const other = await newOrg('CallsOther');
    const call = (await api.get('/api/v1/calls?status=all').set(org.auth)).body.data[0];
    expect((await api.post(`/api/v1/calls/${call.id}/accept`).set(other.auth).send({ firstName: 'X' })).status).toBe(404);
    expect((await api.post(`/api/v1/calls/${call.id}/ignore`).set(other.auth).send({ reason: 'Wrong number' })).status).toBe(404);
    expect((await api.get('/api/v1/calls/counts').set(other.auth)).body.data.all).toBe(0);
    const devs = (await api.get('/api/v1/calls/devices').set(org.auth)).body.data;
    expect((await api.delete(`/api/v1/calls/devices/${devs[0].id}`).set(other.auth)).status).toBe(404);
    expect((await api.get('/api/v1/calls/devices').set(other.auth)).body.data).toHaveLength(0);
  });

  it('is gated by the leads plan feature, also for the phone app', async () => {
    const { PLANS } = await import('../src/config/permissions.js');
    const d = (await api.post('/api/v1/calls/devices').set(sales2.auth).send({ name: 'Plan check' })).body.data;
    const before = PLANS.enterprise.modules;
    PLANS.enterprise.modules = before.filter((f) => f !== 'leads');
    try {
      expect((await api.get('/api/v1/calls').set(sales2.auth)).status).toBe(402);
      expect((await api.get('/api/v1/calls/ingest').set(device(d.token))).status).toBe(402);
    } finally {
      PLANS.enterprise.modules = before;
    }
  });
});

describe('lead lists', () => {
  let org, manager, sales, sales2, staff, leads;
  beforeAll(async () => {
    org = await newOrg('Lists');
    await enterprise(org);
    [manager, sales, sales2, staff] = await Promise.all([addMember(org, 'sales_manager'), addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'staff')]);
    leads = [];
    for (const [i, stage] of ['New Enquiry', 'New Enquiry', 'Contacted', 'Quotation'].entries()) {
      const l = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: `Prospect ${i}`, phone: `90000000${10 + i}`, stage })).body.data;
      leads.push(l);
    }
    await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'No phone', stage: 'New Enquiry' });
  });

  it('builds a list from filters or picked leads and tracks progress', async () => {
    const prev = await api.post('/api/v1/lead-lists/preview').set(manager.auth).send({ stage: ['New Enquiry', 'Contacted'] });
    expect(prev.body.data.count).toBe(3); // leads without a phone are left out
    const l = await api.post('/api/v1/lead-lists').set(manager.auth).send({ name: 'Call this week', assigneeId: sales.id, filter: { stage: ['New Enquiry', 'Contacted'] } });
    expect(l.status).toBe(201);
    expect(l.body.data.progress).toMatchObject({ total: 3, done: 0, pending: 3 });
    expect((await api.post('/api/v1/lead-lists').set(manager.auth).send({ name: 'Bad', assigneeId: staff.id, leadIds: [leads[0].id] })).status).toBe(400);
    expect((await api.post('/api/v1/lead-lists').set(sales.auth).send({ name: 'Mine', assigneeId: sales.id, leadIds: [leads[0].id] })).status).toBe(403);

    // The assignee sees the list (even though these leads are not assigned to them) and records progress.
    const mine = await api.get('/api/v1/lead-lists').set(sales.auth);
    expect(mine.body.data.map((x) => x.id)).toEqual([l.body.data.id]);
    expect((await api.get('/api/v1/lead-lists').set(sales2.auth)).body.data).toHaveLength(0);
    expect((await api.get(`/api/v1/lead-lists/${l.body.data.id}`).set(sales2.auth)).status).toBe(404);
    const full = (await api.get(`/api/v1/lead-lists/${l.body.data.id}`).set(sales.auth)).body.data;
    expect(full.items[0].lead).toMatchObject({ phone: expect.any(String) });
    const first = full.items[0].leadId;
    const up = await api.patch(`/api/v1/lead-lists/${l.body.data.id}/items/${first}`).set(sales.auth).send({ status: 'interested', note: 'Site visit Friday' });
    expect(up.body.data.progress).toMatchObject({ done: 1, interested: 1 });
    const leadNow = (await api.get(`/api/v1/leads/${first}`).set(org.auth)).body.data;
    expect(leadNow.notes.at(-1).text).toContain('Interested — Site visit Friday');
    expect((await api.patch(`/api/v1/lead-lists/${l.body.data.id}/items/${leads[3].id}`).set(sales.auth).send({ status: 'called' })).status).toBe(404);

    // Managers add, remove, reassign and delete.
    const add = await api.post(`/api/v1/lead-lists/${l.body.data.id}/items`).set(manager.auth).send({ leadIds: [leads[3].id, leads[0].id] });
    expect(add.body.data).toMatchObject({ added: 1, progress: { total: 4 } });
    const rm = await api.delete(`/api/v1/lead-lists/${l.body.data.id}/items/${leads[3].id}`).set(manager.auth);
    expect(rm.body.data.progress.total).toBe(3);
    const re = await api.patch(`/api/v1/lead-lists/${l.body.data.id}`).set(manager.auth).send({ assigneeId: sales2.id });
    expect(re.body.data.assignee.id).toBe(sales2.id);
    expect((await api.patch(`/api/v1/lead-lists/${l.body.data.id}`).set(sales.auth).send({ name: 'x' })).status).toBe(403);
    const bell = await api.get('/api/v1/notifications').set(sales2.auth);
    expect(bell.body.data.items.some((n) => n.type === 'lead_list.assigned')).toBe(true);

    const other = await newOrg('ListsOther');
    expect((await api.get(`/api/v1/lead-lists/${l.body.data.id}`).set(other.auth)).status).toBe(404);
    expect((await api.post('/api/v1/lead-lists').set(other.auth).send({ name: 'Steal', assigneeId: other.user.id, leadIds: [leads[0].id] })).status).toBe(400);
    expect((await api.delete(`/api/v1/lead-lists/${l.body.data.id}`).set(other.auth)).status).toBe(404);
    expect((await api.delete(`/api/v1/lead-lists/${l.body.data.id}`).set(manager.auth)).status).toBe(204);
    expect((await api.get(`/api/v1/lead-lists/${l.body.data.id}`).set(sales2.auth)).status).toBe(404);
  });
});
