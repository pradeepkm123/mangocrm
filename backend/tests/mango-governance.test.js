import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { withLease, once } from '../src/jobs/lease.js';
import { onEvent, emitEvent, eventsSaved, dispatchDue, dispatchOne } from '../src/jobs/events.js';
import { runReminders, runModuleJob } from '../src/jobs/scheduler.js';
import { BusinessEvent, JobLease, Notification } from '../src/models/index.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { localDate } from '../src/services/helpers.js';
import { briefingJob } from '../src/modules/assist/jobs.js';

useTestApp();

const V = '/api/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (who, skill, args = {}, extra = {}) => api.post(`${V}/assist/run`).set(who.auth).send({ skill, args, ...extra });
const setMango = (who, body) => api.put(`${V}/assist/mango/settings`).set(who.auth).send(body);
const actions = async (who, q = '') => (await api.get(`${V}/assist/actions${q}`).set(who.auth)).body.data;
const approvals = async (who, q = '') => (await api.get(`${V}/assist/approvals${q}`).set(who.auth)).body.data;
const stepUp = async (who) => (await api.post(`${V}/assist/step-up`).set(who.auth).send({ password: 'Passw0rd!' })).body.data.token;
/** Waits until `fn` is true (a background dispatch), at most 3 s. */
async function until(fn) {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
}

describe('background jobs: leases', () => {
  it('runs a job once at a time, and again after the run ends or its lease expires', async () => {
    let n = 0;
    const slow = () => withLease('test.job:a', 60_000, async () => { n++; await sleep(80); return 'done'; });
    const [a, b] = await Promise.all([slow(), slow()]);
    expect([a.ran, b.ran].sort()).toEqual([false, true]);
    expect(n).toBe(1);
    // Released when it ended: the next run takes it.
    expect((await slow()).ran).toBe(true);
    // A server that stopped mid-run: its lease expires by itself.
    await JobLease.updateOne({ key: 'test.job:b' }, { $set: { owner: 'gone', until: new Date(Date.now() + 60_000) } }, { upsert: true });
    expect((await withLease('test.job:b', 60_000, async () => 1)).ran).toBe(false);
    await JobLease.updateOne({ key: 'test.job:b' }, { $set: { until: new Date(Date.now() - 1) } });
    expect(await withLease('test.job:b', 60_000, async () => 2)).toEqual({ ran: true, result: 2 });
  });

  it('claims a once-only key once', async () => {
    expect(await once('test.once:1')).toBe(true);
    expect(await once('test.once:1')).toBe(false);
    expect(await Promise.all([once('test.once:2'), once('test.once:2')])).toEqual(expect.arrayContaining([true, false]));
  });

  it('two reminder runs at the same moment send a due to-do’s reminder once', async () => {
    const org = await newOrg('Lease');
    const today = localDate('Asia/Kolkata');
    expect((await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Call the dealer back', date: today })).status).toBe(201);
    await Promise.all([runReminders(), runReminders(), runReminders()]);
    await runReminders();
    const sent = await Notification.countDocuments({ tenantId: org.user.tenantId, type: 'task.due', body: 'Call the dealer back' });
    expect(sent).toBe(1);
    // …and the event for it was recorded once.
    await eventsSaved();
    expect(await BusinessEvent.countDocuments({ tenantId: org.user.tenantId, name: 'task.due' })).toBe(1);
  });
});

describe('business events: the outbox', () => {
  let tenantId;
  beforeAll(async () => {
    tenantId = (await newOrg('Outbox')).user.tenantId;
  });

  it('keeps an event until every listener handled it, retries the one that failed, and never runs a done one again', async () => {
    let good = 0;
    let flaky = 0;
    const seen = [];
    onEvent('test.order', async function goodListener(e) { good++; seen.push([e.orderId, String(tenantStore.getStore()?.tenantId)]); });
    onEvent('test.order', async function flakyListener() { flaky++; if (flaky === 1) throw new Error('mail server down'); });
    emitEvent('test.order', { tenantId }, { orderId: 'A1', key: 'order:A1' });
    await eventsSaved();
    expect(await until(async () => (await BusinessEvent.findOne({ tenantId, key: 'order:A1' }).lean())?.attempts === 1 && good === 1)).toBe(true);
    await until(async () => (await BusinessEvent.findOne({ tenantId, key: 'order:A1' }).lean())?.lockedUntil === null);
    let e = await BusinessEvent.findOne({ tenantId, key: 'order:A1' }).lean();
    expect(e.status).toBe('pending');
    expect(e.handled).toEqual(['test.order:goodListener']);
    expect(e.lastError).toContain('mail server down');
    expect(e.nextAt.getTime()).toBeGreaterThan(Date.now());
    // Listeners run in the event's company.
    expect(seen).toEqual([['A1', String(tenantId)]]);
    // Not due yet: nothing runs.
    expect(await dispatchDue()).toBe(0);
    // Due: only the failed listener runs again.
    await BusinessEvent.updateOne({ tenantId, _id: e._id }, { $set: { nextAt: new Date(Date.now() - 1) } });
    expect(await dispatchDue()).toBe(1);
    e = await BusinessEvent.findOne({ tenantId, _id: e._id }).lean();
    expect(e.status).toBe('done');
    expect(e.lastError).toBeUndefined();
    expect([good, flaky]).toEqual([1, 2]);
    // The same happening recorded again is the same event.
    emitEvent('test.order', { tenantId }, { orderId: 'A1', key: 'order:A1' });
    await eventsSaved();
    expect(await BusinessEvent.countDocuments({ tenantId, key: 'order:A1' })).toBe(1);
    expect(await dispatchOne(e._id)).toBe(false);
    expect(good).toBe(1);
  });

  it('gives up after 6 tries and keeps what went wrong', async () => {
    onEvent('test.broken', async function alwaysFails() { throw new Error('nope'); });
    emitEvent('test.broken', { tenantId }, { key: 'broken:1' });
    await eventsSaved();
    await until(async () => (await BusinessEvent.findOne({ tenantId, key: 'broken:1' }).lean())?.attempts >= 1);
    for (let i = 0; i < 8; i++) {
      await until(async () => (await BusinessEvent.findOne({ tenantId, key: 'broken:1' }).lean())?.lockedUntil === null);
      await BusinessEvent.updateOne({ tenantId, key: 'broken:1', status: 'pending' }, { $set: { nextAt: new Date(Date.now() - 1) } });
      await dispatchDue();
    }
    const e = await BusinessEvent.findOne({ tenantId, key: 'broken:1' }).lean();
    expect(e.status).toBe('failed');
    expect(e.attempts).toBe(6);
    expect(e.lastError).toContain('nope');
  });

  it('a run whose lock was taken over (a slow listener) stops without finishing the event', async () => {
    let second = 0;
    onEvent('test.slow', async function slowListener(e) {
      // While this listener runs, its lock expires and another server takes the event.
      await BusinessEvent.updateOne({ tenantId, _id: e.eventId }, { $set: { lockId: 'other-server', lockedUntil: new Date(Date.now() + 60_000) } });
    });
    onEvent('test.slow', async function laterListener() { second++; });
    const ev = await BusinessEvent.create({ tenantId, name: 'test.slow', key: 'slow:1', nextAt: new Date(Date.now() + 60_000) });
    await BusinessEvent.updateOne({ tenantId, _id: ev._id }, { $set: { nextAt: new Date(Date.now() - 1) } });
    expect(await dispatchOne(ev._id)).toBe(false);
    const e = await BusinessEvent.findOne({ tenantId, _id: ev._id }).lean();
    // The first listener's work is recorded; the rest is left to the server that holds the lock.
    expect(e).toMatchObject({ status: 'pending', lockId: 'other-server', handled: ['test.slow:slowListener'] });
    expect(second).toBe(0);
  });

  it('a lease released late by a slower run does not free the next run’s lease', async () => {
    let release;
    const slow = withLease('test.job:c', 60_000, () => new Promise((r) => { release = r; }));
    await until(async () => Boolean(release));
    // The slow run's lease expires; the next run takes it.
    await JobLease.updateOne({ key: 'test.job:c' }, { $set: { until: new Date(Date.now() - 1) } });
    let release2;
    const next = withLease('test.job:c', 60_000, () => new Promise((r) => { release2 = r; }));
    await until(async () => Boolean(release2));
    release('late');
    expect(await slow).toEqual({ ran: true, result: 'late' });
    // Still held by the next run: a third run is refused.
    expect((await withLease('test.job:c', 60_000, async () => 3)).ran).toBe(false);
    release2('ok');
    expect((await next).ran).toBe(true);
    expect((await withLease('test.job:c', 60_000, async () => 4)).ran).toBe(true);
  });

  it('keeps an event nobody listens to as history only', async () => {
    emitEvent('test.unheard', { tenantId }, { x: 1 });
    await eventsSaved();
    const e = await BusinessEvent.findOne({ tenantId, name: 'test.unheard' }).lean();
    expect(e.status).toBe('done');
    expect(e.payload).toEqual({ x: 1 });
  });
});

describe('Mango governance', () => {
  let org, admin2, finance, sales, tech, other, cust;
  beforeAll(async () => {
    org = await newOrg('Gov');
    await setOrgPlan(org, 'enterprise');
    [admin2, finance, sales, tech] = await Promise.all([addMember(org, 'tenant_admin'), addMember(org, 'finance'), addMember(org, 'sales_executive'), addMember(org, 'technician')]);
    other = await newOrg('GovOther');
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Approval Traders', phone: '9840070901' })).body.data;
  });

  it('logs every read, proposal, refusal and decline with what the person said; each sees their own', async () => {
    expect((await run(sales, 'leads.pending', {}, { said: 'show my pending enquiries' })).status).toBe(200);
    expect((await run(tech, 'finance.outstanding', {}, { said: 'who owes us money' })).status).toBe(403);
    // A ticket that does not exist: the read fails, and that is logged too.
    expect((await run(org, 'service.assign', { service: 'nothing-like-this' }, { said: 'assign the camera job' })).status).toBe(404);
    expect((await api.post(`${V}/assist/decline`).set(org.auth).send({ skill: 'service.assign', title: 'Assign a ticket', said: 'no, leave it' })).status).toBe(200);
    expect((await api.post(`${V}/assist/decline`).set(org.auth).send({ skill: 'no.such' })).status).toBe(404);

    const mine = await actions(sales);
    expect(mine.all).toBe(false);
    expect(mine.items).toEqual([expect.objectContaining({ kind: 'read', skill: 'leads.pending', agent: 'crm', reason: 'show my pending enquiries', actor: 'person' })]);
    expect((await actions(tech)).items).toEqual([expect.objectContaining({ kind: 'refused', skill: 'finance.outstanding', error: 'no permission', reason: 'who owes us money' })]);

    const everyone = await actions(org);
    expect(everyone.all).toBe(true);
    expect(everyone.items.map((a) => a.kind)).toEqual(expect.arrayContaining(['declined', 'read', 'refused', 'failed']));
    expect(everyone.items.find((a) => a.kind === 'failed')).toMatchObject({ skill: 'service.assign', reason: 'assign the camera job' });
    expect(everyone.items.find((a) => a.kind === 'declined')).toMatchObject({ reason: 'no, leave it', title: 'Assign a ticket' });
    expect((await actions(org, '?kind=refused')).items.every((a) => a.kind === 'refused')).toBe(true);
    // Another company sees none of it.
    expect((await actions(other)).items).toEqual([]);
    expect((await api.get(`${V}/assist/actions`)).status).toBe(401);
  });

  it('a level per agent and per action lowers the company’s level, never raises it', async () => {
    expect((await setMango(org, { agents: { crm: 0 } })).status).toBe(200);
    const r = await run(org, 'leads.pending');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('MANGO_LEVEL');
    expect(r.body.error.message).toContain('crm agent');
    expect((await run(org, 'sales.compare')).status).toBe(200);
    let me = (await api.get(`${V}/assist/mango`).set(org.auth)).body.data;
    expect(me.skills.map((s) => s.id)).not.toContain('leads.pending');
    expect(me.settings.agents).toEqual({ crm: 0 });
    // The customer and lead forms belong to the CRM agent.
    const forms = (await api.get(`${V}/assist/forms`).set(org.auth)).body.data.forms.map((f) => f.key);
    expect(forms).not.toContain('customer');
    expect(forms).toContain('service');
    expect((await api.post(`${V}/assist/forms/customer/check`).set(org.auth).send({ field: 'name', value: 'X' })).body.error.code).toBe('MANGO_LEVEL');
    // An agent level above the company's level changes nothing.
    expect((await setMango(org, { agents: { crm: null, finance: 5 }, skills: [{ id: 'sales.compare', level: 0 }] })).status).toBe(200);
    expect((await run(org, 'leads.pending')).status).toBe(200);
    expect((await run(org, 'finance.payment', { customerId: cust.id, amount: 1 })).body.error.code).toBe('MANGO_LEVEL');
    expect((await run(org, 'sales.compare')).body.error.message).toContain('for this action');
    me = (await api.get(`${V}/assist/mango`).set(org.auth)).body.data;
    expect(me.settings.agents).toEqual({ finance: 5 });
    expect(me.settings.skills).toEqual([{ id: 'sales.compare', level: 0 }]);
    expect((await setMango(org, { agents: { nobody: 1 } })).status).toBe(422);
    expect((await setMango(org, { skills: [{ id: 'sales.compare', level: 7 }] })).status).toBe(422);
    expect((await setMango(org, { agents: { finance: null }, skills: [{ id: 'sales.compare', level: null }] })).status).toBe(200);
    expect((await api.get(`${V}/assist/mango`).set(org.auth)).body.data.settings).toMatchObject({ agents: {}, skills: [] });
    const cat = (await api.get(`${V}/assist/mango/catalog`).set(org.auth)).body.data.agents;
    expect(cat.find((a) => a.key === 'finance').skills.map((s) => s.id)).toContain('finance.payment');
    expect((await api.get(`${V}/assist/mango/catalog`).set(sales.auth)).status).toBe(403);
  });

  it('the pause switch stops every Mango read and action, and its background work', async () => {
    expect((await setMango(sales, { paused: true })).status).toBe(403);
    expect((await setMango(org, { paused: true, briefing: { on: true, time: '00:00' } })).status).toBe(200);
    const { AuditLog } = await import('../src/models/index.js');
    expect(await AuditLog.exists({ tenantId: org.user.tenantId, action: 'mango.settings', summary: 'Paused Mango AI' })).toBeTruthy();
    for (const res of [
      await run(org, 'leads.pending'),
      await api.get(`${V}/assist/summary`).set(org.auth),
      await api.post(`${V}/assist/forms/service/check`).set(org.auth).send({ field: 'issue', value: 'x' }),
      await api.post(`${V}/guide/ask`).set(org.auth).send({ question: 'what first?' }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('MANGO_PAUSED');
    }
    const me = (await api.get(`${V}/assist/mango`).set(org.auth)).body.data;
    expect(me.skills).toEqual([]);
    expect(me.ask).toEqual([]);
    expect((await api.get(`${V}/assist/forms`).set(org.auth)).body.data.forms).toEqual([]);
    // No morning briefing while paused.
    await runModuleJob(briefingJob);
    expect(await Notification.exists({ tenantId: org.user.tenantId, type: 'mango.briefing' })).toBeFalsy();
    expect((await setMango(org, { paused: false, briefing: { on: false, time: '09:00' } })).status).toBe(200);
    expect((await run(org, 'leads.pending')).status).toBe(200);
  });

  describe('approvals', () => {
    let doc;
    beforeAll(async () => {
      doc = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'NVR', qty: 1, unitPrice: 20000, gstRate: 18 }] })).body.data;
    });

    it('files an action Mango may not do by itself, once, and tells the approvers', async () => {
      // Level 3 (the default) is below a payment's level 4: the finance person may ask for approval.
      const refused = await run(finance, 'finance.payment', { customerId: cust.id, amount: 1000, mode: 'UPI' });
      expect(refused.body.error).toMatchObject({ code: 'MANGO_LEVEL', details: { canAsk: true } });
      expect((await api.get(`${V}/assist/mango`).set(finance.auth)).body.data.ask.map((s) => s.id)).toContain('finance.payment');
      const ask = await api.post(`${V}/assist/approvals`).set(finance.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 1000, mode: 'UPI' }, said: 'record 1000 upi from approval traders' });
      expect(ask.status).toBe(201);
      expect(ask.body.data).toMatchObject({ filed: true, created: true });
      const req = ask.body.data.request;
      expect(req).toMatchObject({ skill: 'finance.payment', level: 4, status: 'pending', needsPassword: true, mine: true, canDecide: false, canWithdraw: true, reason: 'record 1000 upi from approval traders' });
      expect(req.stats.find((s) => s.label === 'Invoice').value).toBe(doc.number);
      // Asked again while waiting: the same request.
      const again = await api.post(`${V}/assist/approvals`).set(finance.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 1000, mode: 'UPI' } });
      expect(again.body.data).toMatchObject({ filed: true, created: false, request: { id: req.id } });
      // Both Super Admins are told; the person who asked is not.
      const told = await Notification.find({ tenantId: org.user.tenantId, type: 'mango.approval_request' }).lean();
      expect(told.map((n) => String(n.userId)).sort()).toEqual([String(org.user.id), String(admin2.id)].sort());
      expect(told[0].link).toBe(`/mango?tab=approvals&id=${req.id}`);
      // Within the level it needs no approval; a person without the permission cannot ask.
      expect((await api.post(`${V}/assist/approvals`).set(org.auth).send({ skill: 'service.assign', args: { service: 'x' } })).status).toBe(400);
      expect((await api.post(`${V}/assist/approvals`).set(sales.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 1 } })).status).toBe(403);
      // The finance person sees their own request; another company sees nothing.
      expect((await approvals(finance)).items.map((i) => i.id)).toEqual([req.id]);
      expect((await approvals(other)).items).toEqual([]);
      expect((await api.post(`${V}/assist/approvals/${req.id}/approve`).set(other.auth).send({})).status).toBe(404);
    });

    it('a money approval needs the approver’s password, runs once, and is logged', async () => {
      const list = await approvals(org);
      const req = list.items.find((i) => i.skill === 'finance.payment');
      expect(req.canDecide).toBe(true);
      expect(list.waitingForMe).toBeGreaterThanOrEqual(1);
      // The person who asked cannot approve it (and has no right to anyway).
      expect((await api.post(`${V}/assist/approvals/${req.id}/approve`).set(finance.auth).send({})).status).toBe(403);
      const noPw = await api.post(`${V}/assist/approvals/${req.id}/approve`).set(org.auth).send({});
      expect(noPw.body.error.code).toBe('STEP_UP_REQUIRED');
      const token = await stepUp(org);
      const [a, b] = await Promise.all([
        api.post(`${V}/assist/approvals/${req.id}/approve`).set(org.auth).send({ stepUp: token }),
        api.post(`${V}/assist/approvals/${req.id}/approve`).set(org.auth).send({ stepUp: token }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const okRes = a.status === 200 ? a : b;
      expect(okRes.body.data.request.status).toBe('done');
      expect(okRes.body.data.answer.title).toBe('Payment recorded');
      const after = (await api.get(`${V}/billing/docs/${doc.id}`).set(org.auth)).body.data;
      expect(after.amountPaid).toBe(100000);
      const log = (await actions(org, '?kind=action')).items.find((x) => x.approvalId === req.id);
      expect(log).toMatchObject({ skill: 'finance.payment', records: [expect.objectContaining({ entity: 'Payment' })] });
      expect(log.reason).toContain('request');
      // The person who asked is told, and sees the result in their own log.
      expect(await Notification.exists({ tenantId: org.user.tenantId, userId: finance.id, title: /^Approved: / })).toBeTruthy();
      expect((await actions(finance)).items.map((x) => x.kind)).toEqual(expect.arrayContaining(['request', 'action']));
      expect((await api.post(`${V}/assist/approvals/${req.id}/reject`).set(org.auth).send({})).status).toBe(409);
    });

    it('nobody approves their own request, and a rejected or withdrawn one never runs', async () => {
      // The Super Admin asks (the finance agent set below level 4); the other Super Admin decides.
      expect((await setMango(org, { maxLevel: 4, agents: { finance: 3 } })).status).toBe(200);
      const ask = await api.post(`${V}/assist/approvals`).set(org.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 50 } });
      const id = ask.body.data.request.id;
      const self = await api.post(`${V}/assist/approvals/${id}/approve`).set(org.auth).send({ stepUp: await stepUp(org) });
      expect(self.body.error.code).toBe('SELF_APPROVAL');
      expect((await approvals(org)).items.find((i) => i.id === id)).toMatchObject({ canDecide: false, canWithdraw: true });
      expect((await approvals(admin2)).items.find((i) => i.id === id)).toMatchObject({ canDecide: true, canWithdraw: false });
      const no = await api.post(`${V}/assist/approvals/${id}/reject`).set(admin2.auth).send({ note: 'Collect it in cash first' });
      expect(no.status).toBe(200);
      expect(no.body.data.request).toMatchObject({ status: 'rejected', note: 'Collect it in cash first' });
      expect((await api.post(`${V}/assist/approvals/${id}/approve`).set(admin2.auth).send({ stepUp: await stepUp(admin2) })).status).toBe(409);
      expect(await Notification.exists({ tenantId: org.user.tenantId, userId: org.user.id, title: /^Not approved: / })).toBeTruthy();

      const ask2 = await api.post(`${V}/assist/approvals`).set(org.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 60 } });
      const id2 = ask2.body.data.request.id;
      expect((await api.post(`${V}/assist/approvals/${id2}/reject`).set(org.auth).send({})).body.data.request).toMatchObject({ status: 'rejected', note: 'Withdrawn' });
      const after = (await api.get(`${V}/billing/docs/${doc.id}`).set(org.auth)).body.data;
      expect(after.amountPaid).toBe(100000);
      expect((await setMango(org, { maxLevel: 3, agents: { finance: null } })).status).toBe(200);
    });

    it('expires after 3 days, and nothing is approved while Mango is paused', async () => {
      const { ApprovalRequest } = await import('../src/modules/assist/models.js');
      const ask = await api.post(`${V}/assist/approvals`).set(finance.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 70 } });
      const id = ask.body.data.request.id;
      expect((await setMango(org, { paused: true })).status).toBe(200);
      expect((await api.post(`${V}/assist/approvals/${id}/approve`).set(org.auth).send({ stepUp: await stepUp(org) })).body.error.code).toBe('MANGO_PAUSED');
      expect((await api.post(`${V}/assist/approvals`).set(finance.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 71 } })).body.error.code).toBe('MANGO_PAUSED');
      expect((await setMango(org, { paused: false })).status).toBe(200);
      await ApprovalRequest.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } }).setOptions({ crossTenant: true });
      const late = await api.post(`${V}/assist/approvals/${id}/approve`).set(org.auth).send({ stepUp: await stepUp(org) });
      expect(late.status).toBe(409);
      expect(late.body.error.message).toContain('expired');
      expect((await approvals(org, '?status=expired')).items.map((i) => i.id)).toContain(id);
    });

    it('two identical asks sent at the same moment file one request', async () => {
      const { ApprovalRequest } = await import('../src/modules/assist/models.js');
      const send = () => api.post(`${V}/assist/approvals`).set(finance.auth).send({ skill: 'finance.payment', args: { customerId: cust.id, amount: 2000, mode: 'UPI' } });
      const res = await Promise.all([send(), send(), send()]);
      expect(res.map((r) => r.status).every((s) => s === 200 || s === 201)).toBe(true);
      const ids = new Set(res.map((r) => r.body.data.request.id));
      expect(ids.size).toBe(1);
      expect(res.filter((r) => r.body.data.created).length).toBe(1);
      const [id] = ids;
      expect(await ApprovalRequest.countDocuments({ tenantId: org.user.tenantId, skill: 'finance.payment', status: 'pending', 'args.amount': 2000 })).toBe(1);
      // Withdrawn, so it is not left waiting.
      expect((await api.post(`${V}/assist/approvals/${id}/reject`).set(finance.auth).send({})).body.data.request.status).toBe('rejected');
    });
  });
});
