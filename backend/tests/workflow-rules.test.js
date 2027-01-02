import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { eventsSaved, dispatchDue } from '../src/jobs/events.js';
import { BusinessEvent, Lead, Notification, Task, User, Service, BillingDoc, Product } from '../src/models/index.js';
import { localDate } from '../src/services/helpers.js';
import { ApprovalRequest, AiAction } from '../src/modules/assist/models.js';
import { WorkflowRun } from '../src/modules/rules/models.js';
import { scanJob } from '../src/modules/rules/index.js';
import { isoWeek } from '../src/modules/rules/catalog.js';
import { followup } from '../src/modules/assist/agents/tasks.js';

useTestApp();

const V = '/api/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn) {
  for (let i = 0; i < 80; i++) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
}
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const rules = async (who) => api.get(`${V}/rules`).set(who.auth);
const setRule = (who, key, body) => api.put(`${V}/rules/${key}`).set(who.auth).send(body);
const check = (who, key) => api.post(`${V}/rules/${key}/check`).set(who.auth);
const setMango = (who, body) => api.put(`${V}/assist/mango/settings`).set(who.auth).send(body);
const runsOf = (tenantId, rule) => WorkflowRun.find({ tenantId, rule }).lean();
let phone = 9700000000;
const newLead = (who, extra = {}) => api.post(`${V}/leads`).set(who.auth).send({ firstName: 'Enquiry', lastName: `Person ${phone}`, phone: String(++phone), source: 'Website', ...extra });
/** Waits for the events emitted so far to be handed out (they run in the background). */
async function settled(tenantId) {
  await eventsSaved();
  await until(async () => !(await BusinessEvent.exists({ tenantId, status: 'pending', nextAt: { $lte: new Date() } })));
}

describe('workflow rules: the rules screen', () => {
  let org, sales;
  beforeAll(async () => {
    org = await newOrg('Rules');
    await setOrgPlan(org, 'enterprise');
    sales = await addMember(org, 'sales_executive');
  });

  it('lists the built-in rules, all off, for people who manage settings only', async () => {
    expect((await rules(sales)).status).toBe(403);
    const r = await rules(org);
    expect(r.status).toBe(200);
    const list = r.body.data.rules;
    expect(list.map((x) => x.key)).toEqual(['new_enquiry', 'silent_customer', 'low_stock', 'invoice_due_soon', 'overdue_payment', 'leave_cover', 'late_delivery', 'repeat_failure', 'slow_approval', 'service_sla', 'blocked_task', 'target_risk', 'vendor_bill_due', 'late_purchase_order', 'partner_bill_due', 'partner_low_stock', 'warranty_grace_ending', 'claim_delayed']);
    expect(list.every((x) => x.on === false)).toBe(true);
    // At the default level 3 a rule that acts files proposals; the others only tell people.
    expect(Object.fromEntries(list.map((x) => [x.key, x.mayDo]))).toMatchObject({ new_enquiry: 'propose', low_stock: 'propose', leave_cover: 'propose', slow_approval: 'tell' });
    expect(list.find((x) => x.key === 'silent_customer').settings).toEqual([{ key: 'days', label: 'Days without contact', min: 2, max: 60, def: 7, value: 7 }]);
  });

  it('checks what is saved, and makes the person who switches a rule on its owner', async () => {
    expect((await setRule(org, 'nope', { on: true })).status).toBe(404);
    expect((await setRule(org, 'silent_customer', { settings: { days: 1 } })).status).toBe(422);
    expect((await setRule(org, 'silent_customer', { settings: { weeks: 3 } })).status).toBe(422);
    expect((await setRule(org, 'silent_customer', { on: true, extra: 1 })).status).toBe(422);
    expect((await setRule(sales, 'silent_customer', { on: true })).status).toBe(403);
    const r = await setRule(org, 'silent_customer', { on: true, settings: { days: 10 } });
    expect(r.status).toBe(200);
    expect(r.body.data.rules.find((x) => x.key === 'silent_customer')).toMatchObject({ on: true, owner: org.user.name, settings: [expect.objectContaining({ value: 10 })] });
    expect((await check(org, 'leave_cover')).status).toBe(400); // runs on its event only
    expect((await check(org, 'low_stock')).status).toBe(400); // off
    expect((await setRule(org, 'silent_customer', { on: false })).body.data.rules.find((x) => x.key === 'silent_customer').on).toBe(false);
  });
});

describe('workflow rules: new enquiry', () => {
  let org, sales, tenantId;
  beforeAll(async () => {
    org = await newOrg('Enquiry');
    await setOrgPlan(org, 'enterprise');
    sales = await addMember(org, 'sales_executive');
    tenantId = org.user.tenantId;
  });

  it('does nothing while the rule is off', async () => {
    expect((await newLead(org, { assigneeId: sales.id })).status).toBe(201);
    await settled(tenantId);
    expect(await WorkflowRun.countDocuments({ tenantId })).toBe(0);
  });

  it('below level 5 it files one proposal; approving it creates the first-call to-do, once', async () => {
    expect((await setRule(org, 'new_enquiry', { on: true })).status).toBe(200);
    const lead = (await newLead(org, { assigneeId: sales.id, priority: 'Hot' })).body.data;
    await settled(tenantId);
    const [run] = await runsOf(tenantId, 'new_enquiry');
    expect(run).toMatchObject({ status: 'proposed', key: `new_enquiry:${lead.id}` });
    const req = await ApprovalRequest.findOne({ tenantId, _id: run.approvalId }).lean();
    expect(req).toMatchObject({ skill: 'tasks.followup', source: 'rule', requestedBy: null, status: 'pending' });
    expect(req.args.items).toEqual([expect.objectContaining({ userId: sales.id, date: today, priority: 'High', related: { kind: 'lead', id: lead.id } })]);
    expect(req.reason).toMatch(/Rule “New enquiry”: First call: Lead #/);
    // Nothing is created until a person approves it.
    expect(await Task.countDocuments({ tenantId, 'related.id': lead.id })).toBe(0);
    // The event handed out again (a retry) files nothing new.
    await BusinessEvent.updateMany({ tenantId, name: 'lead.created', 'payload.leadId': lead.id }, { $set: { status: 'pending', nextAt: new Date(), handled: [] } });
    await dispatchDue();
    expect(await ApprovalRequest.countDocuments({ tenantId, skill: 'tasks.followup' })).toBe(1);
    // The Super Admin approves (the rule asked, so its owner may approve).
    const ok = await api.post(`${V}/assist/approvals/${req._id}/approve`).set(org.auth).send({});
    expect(ok.status).toBe(200);
    const tasks = await Task.find({ tenantId, 'related.id': lead.id }).lean();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ assigneeId: expect.anything(), type: 'Follow-up', priority: 'High', date: today });
    expect(String(tasks[0].assigneeId)).toBe(sales.id);
    expect(await Notification.exists({ tenantId, userId: sales.id, type: 'task.assigned' })).toBeTruthy();
    // In the action log: the rule's request, and the approved action.
    const log = await AiAction.find({ tenantId, skill: 'tasks.followup' }).lean();
    expect(log.map((a) => [a.actor, a.kind])).toEqual(expect.arrayContaining([['rule', 'request'], ['person', 'action']]));
  });

  it('at level 5 it creates the to-do on its own, logged as the rule’s', async () => {
    expect((await setMango(org, { maxLevel: 5 })).status).toBe(200);
    expect((await rules(org)).body.data.rules.find((x) => x.key === 'new_enquiry').mayDo).toBe('act');
    const lead = (await newLead(org, { assigneeId: sales.id })).body.data;
    await settled(tenantId);
    const run = await WorkflowRun.findOne({ tenantId, key: `new_enquiry:${lead.id}` }).lean();
    expect(run.status).toBe('done');
    expect(run.taskIds).toHaveLength(1);
    const t = await Task.findOne({ tenantId, _id: run.taskIds[0] }).lean();
    expect(t).toMatchObject({ title: expect.stringContaining('Call the new enquiry'), date: today });
    expect(await AiAction.exists({ tenantId, actor: 'rule', kind: 'action', skill: 'tasks.followup' })).toBeTruthy();
    // A lead with a follow-up already planned needs no to-do.
    const planned = (await newLead(org, { assigneeId: sales.id, followUp: addDays(today, 2) })).body.data;
    await settled(tenantId);
    expect(await WorkflowRun.exists({ tenantId, key: `new_enquiry:${planned.id}` })).toBeFalsy();
  });

  it('a failed action is tried again with the event, and done once', async () => {
    const spy = vi.spyOn(followup, 'act').mockRejectedValueOnce(new Error('database busy'));
    const lead = (await newLead(org, { assigneeId: sales.id })).body.data;
    await eventsSaved();
    expect(await until(async () => (await WorkflowRun.findOne({ tenantId, key: `new_enquiry:${lead.id}` }).lean())?.status === 'failed')).toBe(true);
    const failed = await WorkflowRun.findOne({ tenantId, key: `new_enquiry:${lead.id}` }).lean();
    expect(failed).toMatchObject({ attempts: 1, error: 'database busy' });
    expect(await AiAction.exists({ tenantId, actor: 'rule', kind: 'failed', error: 'database busy' })).toBeTruthy();
    // The outbox waits before trying again; here it is made due now.
    const ev = { tenantId, name: 'lead.created', 'payload.leadId': lead.id };
    expect(await until(async () => { const e = await BusinessEvent.findOne(ev).lean(); return e?.status === 'pending' && e.lastError && e.lockedUntil === null; })).toBe(true);
    await BusinessEvent.updateOne(ev, { $set: { nextAt: new Date() } });
    await dispatchDue();
    const done = await WorkflowRun.findOne({ tenantId, key: `new_enquiry:${lead.id}` }).lean();
    expect(done).toMatchObject({ status: 'done', attempts: 2 });
    expect(await Task.countDocuments({ tenantId, 'related.id': lead.id })).toBe(1);
    spy.mockRestore();
  });

  it('does nothing while Mango is paused, and stops when its owner can no longer use it', async () => {
    expect((await setMango(org, { paused: true })).status).toBe(200);
    const lead = (await newLead(org, { assigneeId: sales.id })).body.data;
    await settled(tenantId);
    expect(await WorkflowRun.exists({ tenantId, key: `new_enquiry:${lead.id}` })).toBeFalsy();
    expect((await rules(org)).body.data.rules[0].mayDo).toBe('paused');
    expect((await setMango(org, { paused: false })).status).toBe(200);

    // A second admin switches it on and is then deactivated: the rule says why it stopped.
    const admin2 = await addMember(org, 'tenant_admin');
    expect((await setRule(admin2, 'new_enquiry', { on: true })).body.data.rules[0].owner).toMatch(/tenant_admin/);
    await User.updateOne({ tenantId, _id: admin2.id }, { $set: { status: 'inactive' } });
    const lead2 = (await newLead(org, { assigneeId: sales.id })).body.data;
    await settled(tenantId);
    expect(await WorkflowRun.exists({ tenantId, key: `new_enquiry:${lead2.id}` })).toBeFalsy();
    expect(await WorkflowRun.findOne({ tenantId, key: `owner:new_enquiry:${today}` }).lean()).toMatchObject({ status: 'failed', error: expect.stringContaining('can no longer use it') });
    expect((await setRule(org, 'new_enquiry', { on: true })).body.data.rules[0].owner).toBe(org.user.name);
  });

  it('tells the owner and lead managers about an enquiry still untouched after the hours set', async () => {
    const lead = (await newLead(org, { assigneeId: sales.id })).body.data;
    await settled(tenantId);
    const old = new Date(Date.now() - 6 * 3600e3);
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(lead.id) }, { $set: { createdAt: old, updatedAt: old } });
    const r = await check(org, 'new_enquiry');
    expect(r.status).toBe(200);
    expect(r.body.data.result.told).toBeGreaterThanOrEqual(1);
    const n = await Notification.findOne({ tenantId, userId: sales.id, type: 'mango.rule', title: { $regex: /^Not contacted yet/ } }).lean();
    expect(n.link).toBe(`/leads/${lead.id}`);
    // Once only.
    await check(org, 'new_enquiry');
    expect(await Notification.countDocuments({ tenantId, userId: sales.id, type: 'mango.rule', link: `/leads/${lead.id}` })).toBe(1);
  });
});

describe('workflow rules: the regular checks', () => {
  let org, finance, tech, sales, tenantId, cust;
  beforeAll(async () => {
    org = await newOrg('Checks');
    await setOrgPlan(org, 'enterprise');
    [finance, tech, sales] = await Promise.all([addMember(org, 'finance'), addMember(org, 'technician'), addMember(org, 'sales_executive')]);
    tenantId = org.user.tenantId;
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Check Traders', phone: '9840071111' })).body.data;
  });

  it('overdue payment: one proposal with a collection to-do per invoice, finance told, once a week', async () => {
    const inv = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, dueDate: addDays(today, -10), items: [{ name: 'Camera', qty: 2, unitPrice: 5000, gstRate: 18 }] })).body.data;
    const fresh = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, dueDate: addDays(today, -2), items: [{ name: 'Cable', qty: 1, unitPrice: 500, gstRate: 18 }] })).body.data;
    expect((await setRule(org, 'overdue_payment', { on: true })).status).toBe(200);
    const r = await check(org, 'overdue_payment');
    expect(r.body.data.result).toMatchObject({ found: 1, proposed: 1 });
    const run = await WorkflowRun.findOne({ tenantId, key: `overdue:${inv.id}:${isoWeek(new Date())}` }).lean();
    expect(run.status).toBe('proposed');
    const req = await ApprovalRequest.findOne({ tenantId, _id: run.approvalId }).lean();
    expect(req.args.items).toEqual([expect.objectContaining({ title: expect.stringContaining(inv.number), related: { kind: 'customer', id: cust.id }, priority: 'High' })]);
    expect(await Notification.exists({ tenantId, userId: finance.id, type: 'mango.rule', link: `/billing/${inv.id}` })).toBeTruthy();
    expect(await WorkflowRun.exists({ tenantId, key: { $regex: fresh.id } })).toBeFalsy();
    // The next check this week does nothing again.
    expect((await check(org, 'overdue_payment')).body.data.result).toMatchObject({ found: 1, proposed: 0, told: 0 });
    expect(await ApprovalRequest.countDocuments({ tenantId, skill: 'tasks.followup' })).toBe(1);
  });

  it('low stock: the event tells who restocks, once a week while it stays low', async () => {
    const cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 2000, gstRate: 18, trackStock: true, openingStock: 6, lowStockAt: 3 })).body.data;
    expect((await setRule(org, 'low_stock', { on: true })).status).toBe(200);
    const sell = (qty) => api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ productId: cam.id, name: cam.name, qty, unitPrice: 2000, gstRate: 18 }] });
    expect((await sell(2)).status).toBe(201); // 4 left: not low yet
    await settled(tenantId);
    expect(await WorkflowRun.countDocuments({ tenantId, rule: 'low_stock' })).toBe(0);
    expect((await sell(2)).status).toBe(201); // 2 left: low
    await settled(tenantId);
    expect(await BusinessEvent.exists({ tenantId, name: 'stock.low', 'payload.productId': cam.id })).toBeTruthy();
    const n = await Notification.findOne({ tenantId, userId: org.user.id, type: 'mango.rule' }).lean();
    expect(n).toMatchObject({ title: 'Low stock: Bullet Camera (2 Nos left)', link: '/billing?tab=inventory' });
    // Running out the same week, and the regular check, tell no one again.
    expect((await sell(2)).status).toBe(201);
    await settled(tenantId);
    await check(org, 'low_stock');
    expect(await Notification.countDocuments({ tenantId, userId: org.user.id, type: 'mango.rule', title: { $regex: /Bullet Camera/ } })).toBe(1);
    expect(await AiAction.exists({ tenantId, actor: 'rule', kind: 'told', skill: 'rule.low_stock' })).toBeTruthy();
  });

  it('repeated failure and a visit not started tell the people who assign service work', async () => {
    const t1 = (await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Camera offline', product: 'Dome Camera', technicianId: tech.id, scheduledAt: new Date(Date.now() - 3 * 864e5).toISOString() })).body.data;
    for (let i = 0; i < 2; i++) expect((await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'No video', product: 'dome camera ' })).status).toBe(201);
    expect((await setRule(org, 'repeat_failure', { on: true })).status).toBe(200);
    const r = await check(org, 'repeat_failure');
    expect(r.body.data.result).toMatchObject({ found: 1, told: 1 });
    expect(await Notification.findOne({ tenantId, userId: org.user.id, type: 'mango.rule', title: { $regex: /^3 tickets in 30 days: .*Dome Camera.* at Check Traders/i } }).lean()).toBeTruthy();
    expect((await setRule(org, 'late_delivery', { on: true })).status).toBe(200);
    const status = (await Service.findOne({ tenantId, _id: t1.id }).lean()).status;
    expect(['New', 'Assigned']).toContain(status);
    await check(org, 'late_delivery');
    expect(await Notification.findOne({ tenantId, userId: tech.id, type: 'mango.rule', link: `/services/${t1.id}` }).lean()).toMatchObject({ title: expect.stringMatching(/^Visit not started: Ticket #\d+ \(Check Traders\)/) });
  });

  it('silent customer: a lead untouched for the days set gets a follow-up proposal for its owner', async () => {
    const lead = (await newLead(org, { assigneeId: sales.id })).body.data;
    const old = new Date(Date.now() - 12 * 864e5);
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(lead.id) }, { $set: { updatedAt: old } });
    expect((await setRule(org, 'silent_customer', { on: true, settings: { days: 10 } })).status).toBe(200);
    const r = await check(org, 'silent_customer');
    expect(r.body.data.result).toMatchObject({ found: 1, proposed: 1 });
    expect(await Notification.exists({ tenantId, userId: sales.id, type: 'mango.rule', title: { $regex: /^No contact for 12 days/ } })).toBeTruthy();
  });

  it('delayed approval: approvers are reminded about a request waiting longer than the hours set', async () => {
    const [req] = await ApprovalRequest.find({ tenantId, status: 'pending' }).limit(1).lean();
    await ApprovalRequest.collection.updateOne({ _id: req._id }, { $set: { createdAt: new Date(Date.now() - 30 * 3600e3) } });
    expect((await setRule(org, 'slow_approval', { on: true })).status).toBe(200);
    expect((await check(org, 'slow_approval')).body.data.result.told).toBe(1);
    expect(await Notification.findOne({ tenantId, userId: org.user.id, type: 'mango.rule', link: `/mango?tab=approvals&id=${req._id}` }).lean()).toMatchObject({ title: expect.stringMatching(/^Waiting 30 hours:/) });
  });

  it('the 30-minute job runs every rule that is on, and stays inside each company', async () => {
    const other = await newOrg('Other');
    await setOrgPlan(other, 'enterprise');
    expect((await setRule(other, 'overdue_payment', { on: true })).status).toBe(200);
    await scanJob.run({ tenantId: other.user.tenantId, now: new Date() });
    // The other company sees none of this company's invoices, runs or approvals.
    expect(await WorkflowRun.countDocuments({ tenantId: other.user.tenantId, rule: 'overdue_payment' })).toBe(0);
    expect((await api.get(`${V}/rules/runs`).set(other.auth)).body.data.items).toEqual([]);
    expect((await api.get(`${V}/rules/runs?rule=overdue_payment`).set(org.auth)).body.data.items.length).toBeGreaterThan(0);
    const centre = (await api.get(`${V}/rules/centre`).set(other.auth)).body.data;
    expect(centre.watch.find((w) => w.key === 'invoices_overdue')).toMatchObject({ value: 0, amount: 0 });
    expect(centre.approvals.pending).toBe(0);
    await scanJob.run({ tenantId, now: new Date() });
    expect((await api.get(`${V}/rules`).set(org.auth)).body.data.rules.find((x) => x.key === 'overdue_payment').lastScanAt).toBeTruthy();
  });
});

describe('workflow rules: leave', () => {
  it('when leave is approved, the to-dos others gave the person for those days go back to them, after approval', async () => {
    const org = await newOrg('Leave');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const mate = await addMember(org, 'sales_executive');
    const days = Array.from({ length: 30 }, (_, i) => addDays(today, i + 7)).filter((d) => dow(d) !== 0);
    const [from, to] = [days[0], days[1]];
    const given = (await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Visit the dealer', date: to, assigneeId: mate.id })).body.data;
    const later = (await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Quarterly review', date: days[10], assigneeId: mate.id })).body.data;
    const own = (await api.post(`${V}/tasks`).set(mate.auth).send({ title: 'My own note', date: from })).body.data;
    expect((await setRule(org, 'leave_cover', { on: true })).status).toBe(200);
    const lv = await api.post(`${V}/leave`).set(mate.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from, to, reason: 'Family function' });
    expect(lv.status).toBe(201);
    expect((await api.post(`${V}/leave/${lv.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);
    await settled(tenantId);
    const run = await WorkflowRun.findOne({ tenantId, rule: 'leave_cover' }).lean();
    expect(run).toMatchObject({ status: 'proposed', key: `leave:${lv.body.data.id}` });
    const req = await ApprovalRequest.findOne({ tenantId, _id: run.approvalId }).lean();
    expect(req.args).toEqual({ userId: mate.id, from, to, taskIds: [given.id] });
    expect((await api.post(`${V}/assist/approvals/${req._id}/approve`).set(org.auth).send({})).status).toBe(200);
    const back = await Task.find({ tenantId, _id: { $in: [given.id, later.id, own.id] } }).lean();
    const owner = Object.fromEntries(back.map((t) => [t.title, String(t.assigneeId)]));
    expect(owner).toEqual({ 'Visit the dealer': org.user.id, 'Quarterly review': mate.id, 'My own note': mate.id });
    expect(await Notification.findOne({ tenantId, userId: org.user.id, type: 'task.assigned', title: '1 to-do back with you' }).lean()).toBeTruthy();
  });
});

describe('the AI Command Centre', () => {
  it('counts from the database, within the viewer’s permissions', async () => {
    const org = await newOrg('Centre');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const sales = await addMember(org, 'sales_executive');
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Centre Buyer', phone: '9840072222' })).body.data;
    expect((await api.get(`${V}/rules/centre`).set(sales.auth)).status).toBe(403);
    const empty = (await api.get(`${V}/rules/centre`).set(org.auth)).body.data;
    expect(empty).toMatchObject({ mango: { paused: false, maxLevel: 3, ai: { on: false } }, today: { total: 0 }, approvals: { pending: 0 }, rules: { on: 0, total: 18 } });
    expect(empty.watch.find((w) => w.key === 'invoices_overdue')).toMatchObject({ value: 0, amount: 0 });

    await newLead(org, { assigneeId: sales.id });
    await newLead(org, { assigneeId: sales.id, followUp: addDays(today, -2) });
    const inv = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, dueDate: addDays(today, -4), items: [{ name: 'NVR', qty: 1, unitPrice: 10000, gstRate: 18 }] })).body.data;
    await api.post(`${V}/products`).set(org.auth).send({ name: 'Adapter', price: 100, gstRate: 18, trackStock: true, openingStock: 0, lowStockAt: 2 });
    await api.post(`${V}/products`).set(org.auth).send({ name: 'Connector', price: 10, gstRate: 18, trackStock: true, openingStock: 1, lowStockAt: 5 });
    await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Old to-do', date: addDays(today, -3) });
    await api.post(`${V}/assist/run`).set(org.auth).send({ skill: 'leads.pending' });
    const c = (await api.get(`${V}/rules/centre`).set(org.auth)).body.data;
    const w = Object.fromEntries(c.watch.map((x) => [x.key, x]));
    expect(w.leads_today.value).toBe(await Lead.countDocuments({ tenantId, createdAt: { $gte: new Date(Date.parse(`${today}T00:00:00+05:30`)) } }));
    expect(w.leads_today.value).toBe(2);
    expect(w.followups_late.value).toBe(1);
    expect(w.invoices_overdue).toMatchObject({ value: 1, amount: inv.totals.grandTotal });
    expect(w.stock_out.value).toBe(await Product.countDocuments({ tenantId, trackStock: true, stock: { $lte: 0 } }));
    expect([w.stock_out.value, w.stock_low.value]).toEqual([1, 1]);
    expect(w.todos_late.value).toBe(1);
    expect(c.today.kinds.read).toBe(1);
    expect(c.latest[0]).toMatchObject({ kind: 'read', skill: 'leads.pending' });
    expect(await BillingDoc.countDocuments({ tenantId, type: 'invoice' })).toBe(1);

    // A settings manager without billing sees no billing figures.
    const role = (await api.post(`${V}/roles`).set(org.auth).send({ name: 'Ops desk', scope: 'all', permissions: ['settings.manage', 'leads.view', 'tasks.view'] })).body.data;
    const ops = await (async () => {
      const email = `ops-${Date.now()}@example.com`;
      expect((await api.post(`${V}/users`).set(org.auth).send({ name: 'Ops Person', email, roleId: role.id, password: 'Passw0rd!' })).status).toBe(201);
      const login = await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' });
      return { auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
    })();
    const theirs = (await api.get(`${V}/rules/centre`).set(ops.auth)).body.data;
    expect(theirs.watch.map((x) => x.key)).toEqual(['leads_today', 'leads_untouched', 'leads_silent', 'followups_late', 'todos_late']);
  });
});
