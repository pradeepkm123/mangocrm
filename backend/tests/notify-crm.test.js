import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import nodemailer from 'nodemailer';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan, addMember } from './helpers.js';
import { Notification, User, Role, Lead, Task } from '../src/models/index.js';
import { signAccess } from '../src/services/auth.service.js';
import { effectivePermissions } from '../src/services/access.service.js';
import { onNotify } from '../src/services/notification.service.js';
import { judge } from '../src/services/notification-guard.js';
import { ruleFor, audiencesOf, staffPageNeeds } from '../src/services/notification-rules.js';
import { ALL_PERMISSIONS } from '../src/config/permissions.js';
import { localDate } from '../src/services/helpers.js';
import { remindNotes } from '../src/modules/notes/index.js';
import { runReminders, runModuleJob } from '../src/jobs/scheduler.js';
import { briefingJob } from '../src/modules/assist/jobs.js';
import { runRule } from '../src/modules/rules/engine.js';
import { RULES as CATALOG } from '../src/modules/rules/catalog.js';
import { WorkflowRun } from '../src/modules/rules/models.js';
import { factories } from '../src/modules/mail/transport.js';
import * as socket from '../src/realtime/socket.js';

/**
 * WHO GETS WHAT for the CRM core (leads, to-dos, notes, profile corrections, calls, WhatsApp, follow-ups, chat, conversations with
 * partners, the Mango assistant and its rules, old data), on the demo company. The real action is done through the API by the login that
 * would really do it, and for every notice type it sends the test reads which logins of the whole company hold a row afterwards (about a
 * hundred staff and the three partner logins): the set is exact, so no other login got one. The live event and the delivery hooks (web
 * push and phone push run from them) must have gone to exactly the same logins as the stored rows, nothing reached another company, and
 * the link of every row opens a page its login may open.
 * Negative cases: a permission taken away just before the action, a switched-off account, a login of another branch, somebody who lost
 * the record or the number the notice is about.
 *
 * Who should be told is the rule of the notification guard (services/notification-guard.js): same company, active, the right kind of
 * login, the permission the subject needs right now, the branch and the records its role covers, and a link it may open.
 */
useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withDeleted: true, withPartners: true };

const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const post = (who, path, body = {}) => api.post(`${V}${path}`).set(who.auth).send(body);
const get = (who, path) => api.get(`${V}${path}`).set(who.auth);
const patch = (who, path, body = {}) => api.patch(`${V}${path}`).set(who.auth).send(body);
const put = (who, path, body = {}) => api.put(`${V}${path}`).set(who.auth).send(body);
const settle = (ms = 60) => new Promise((r) => { setTimeout(r, ms); });
let seq = 0;
/** A phone number no demo record has (leads are refused as duplicates by phone). */
const phone = () => `9700${String(100000 + (seq += 1)).slice(-6)}`;
const uniq = () => `${Date.now().toString(36)}${(seq += 1)}`;
const bearer = (u) => ({ Authorization: `Bearer ${signAccess(u)}` });

describe('who gets what: CRM core notifications on the demo company', { timeout: 300_000 }, () => {
  let tenant, tid, outsideTid, password, t0;
  let roles, branch;
  let live, outsider;
  const people = new Map(); // short name (the part of the demo address before @) -> { id, name, doc, auth }
  const nameOf = new Map(); // user id -> short name
  const hooked = [];
  const originals = new Map();
  const P = (n) => people.get(n);
  const nm = (id) => nameOf.get(String(id)) || `unknown:${id}`;
  const id = (n) => P(n).id;
  const ids = (...n) => n.map((x) => P(x).id);

  // ------------------------------------------------------------------------------------------------ the roster, read from the database

  const fresh = async (name) => User.findOne({ _id: P(name).id }).setOptions(X).lean();
  /** What the login holds right now, read the way a request does (its role, its own grants and removals). */
  const held = async (name) => effectivePermissions(roles.get(String(P(name).doc.roleId)), await fresh(name));
  const mayOpen = async (name, link) => {
    const page = link ? staffPageNeeds(link) : null;
    if (!page) return true;
    const h = await held(name);
    return page.some((p) => h.has(p));
  };
  /** The staff of the company (no partner login) who are active and hold `perm` right now, by short name. */
  async function holders(perm) {
    const out = [];
    for (const u of await User.find({ tenantId: tenant }).setOptions(X).lean()) {
      if (u.tradePartnerId || u.status !== 'active') continue;
      if (effectivePermissions(roles.get(String(u.roleId)), u).has(perm)) out.push(nm(u._id));
    }
    return out.sort();
  }
  /** Of `names`, the ones whose role covers a record of `owner`: all of it, the owner's branch, or the owner's own. */
  async function covering(names, owner) {
    const o = await fresh(owner);
    const out = [];
    for (const n of names) {
      const u = await fresh(n);
      const scope = roles.get(String(u.roleId)).scope;
      if (String(u._id) === String(o._id) || scope === 'all' || (scope === 'branch' && String(u.branchId) === String(o.branchId)) || (scope === 'team' && String(o.managerId) === String(u._id))) out.push(n);
    }
    return out.sort();
  }

  /** Puts the state of a login back as the demo made it. */
  async function change(name, $set) {
    if (!originals.has(name)) {
      const u = await User.findOne({ _id: P(name).id }).setOptions(X).select('status branchId permGrants permRevokes').lean();
      originals.set(name, { status: u.status, branchId: u.branchId, permGrants: u.permGrants || [], permRevokes: u.permRevokes || [] });
    }
    await User.updateOne({ _id: P(name).id }, { $set }).setOptions(X);
  }
  const revoke = async (name, ...perms) => {
    const now = await User.findOne({ _id: P(name).id }).setOptions(X).select('permRevokes').lean();
    await change(name, { permRevokes: [...new Set([...(now.permRevokes || []), ...perms])] });
  };
  const grant = async (name, ...perms) => {
    const now = await User.findOne({ _id: P(name).id }).setOptions(X).select('permGrants').lean();
    await change(name, { permGrants: [...new Set([...(now.permGrants || []), ...perms])] });
  };
  async function restore(...names) {
    for (const n of names) {
      const o = originals.get(n);
      if (!o) continue;
      await User.updateOne({ _id: P(n).id }, { $set: o }).setOptions(X);
      originals.delete(n);
    }
  }
  /** Switching a login off is what the Super Admin does through the team screen. */
  const setStatus = async (name, status) => ok(await patch(P('admin'), `/users/${P(name).id}`, { status }));

  // ------------------------------------------------------------------------------------------------ watching what an action sends

  /**
   * Runs `fn` and gathers what it sent: the stored rows of `types`, the live events and the delivery hooks (web and phone push run from
   * them). `result` is whatever `fn` returned.
   */
  async function around(types, fn) {
    const since = new mongoose.Types.ObjectId();
    live.mockClear();
    hooked.length = 0;
    const result = await fn();
    await settle(60); // the hooks run on the next ticks
    const rows = await Notification.find({ _id: { $gt: since }, type: { $in: [].concat(types) } }).setOptions(X).lean();
    const kinds = new Set([].concat(types));
    const emitted = live.mock.calls.filter(([, ev, payload]) => ev === 'notification' && kinds.has(payload?.type)).map(([to, , payload]) => ({ id: String(to), type: payload.type }));
    return { result, rows, emitted, hooks: hooked.filter((n) => kinds.has(n.type)).map((n) => ({ id: String(n.userId), type: n.type })) };
  }
  const told = (w, type) => [...new Set(w.rows.filter((r) => r.type === type).map((r) => nm(r.userId)))].sort();

  /** Exactly these logins were told of `type`: a row each, a live event each, a push hook each, each link openable, none of another company. */
  async function expectTold(w, type, names) {
    expect(told(w, type), `who was told: ${type}`).toEqual([...names].sort());
    const rows = w.rows.filter((r) => r.type === type);
    const who = new Set(rows.map((r) => String(r.userId)));
    expect(rows.length, `one ${type} row per login`).toBe(who.size);
    expect(new Set(w.emitted.filter((e) => e.type === type).map((e) => e.id)), `live event of ${type}`).toEqual(who);
    expect(new Set(w.hooks.filter((e) => e.type === type).map((e) => e.id)), `push hook of ${type}`).toEqual(who);
    for (const r of rows) {
      expect(String(r.tenantId)).toBe(tid);
      expect(await mayOpen(nm(r.userId), r.link), `${nm(r.userId)} opens ${r.link}`).toBe(true);
    }
    expect(await Notification.countDocuments({ tenantId: outsideTid }).setOptions(X), 'nothing reaches another company').toBe(0);
  }
  const bell = async (name) => ok(await get(P(name), '/notifications'));
  const bellTypes = async (name) => (await bell(name)).items.map((n) => n.type);

  // ------------------------------------------------------------------------------------------------ setup

  beforeAll(async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const seeded = await seedDemo();
    expect(seeded.failures).toEqual([]);
    password = seeded.password;
    t0 = new mongoose.Types.ObjectId();
    const a = await User.findOne({ email: 'admin@demo.local' }).setOptions(X).lean();
    tenant = a.tenantId;
    tid = String(tenant);
    roles = new Map((await Role.find({ tenantId: tenant }).setOptions(X).lean()).map((r) => [String(r._id), r]));
    for (const u of await User.find({ tenantId: tenant }).setOptions(X).lean()) {
      const name = u.email.replace('@demo.local', '');
      people.set(name, { id: String(u._id), name, doc: u, auth: bearer(u) });
      nameOf.set(String(u._id), name);
    }
    branch = Object.fromEntries((await mongoose.models.Branch.find({ tenantId: tenant }).setOptions(X).lean()).map((b) => [b.code, String(b._id)]));
    live = vi.spyOn(socket, 'emitToUser');
    onNotify((n) => { hooked.push(n); });
    // Another company with its own admin and finance: logins that hold every permission there must still hear nothing of this one.
    outsider = await newOrg('Outside');
    await setOrgPlan(outsider, 'enterprise');
    outsideTid = outsider.user.tenantId;
    await addMember(outsider, 'finance');
  }, 600_000);

  afterAll(() => { live?.mockRestore(); });

  // ------------------------------------------------------------------------------------------------ the roster this matrix assumes

  it('the demo roster is what the expectations below assume (so a change of roles shows up here first)', async () => {
    const has = async (n, ...perms) => { const h = await held(n); return perms.filter((p) => !h.has(p)); };
    // The people who write and receive in this file.
    for (const n of ['admin', 'manager', 'leader', 'support', 'nandhini', 'suresh', 'meenakshi']) {
      expect(await has(n, 'leads.view', 'leads.assign', 'tasks.view', 'tasks.assign', 'chat.use'), n).toEqual([]);
    }
    for (const n of ['sales', 'sales2', 'karthik', 'divya', 'ganesh']) expect(await has(n, 'leads.view', 'tasks.view', 'calls.view', 'whatsapp.view', 'chat.use', 'billing.view'), n).toEqual([]);
    // Roles held to their branch or to their own records.
    expect(['admin', 'hr', 'finance'].map((n) => roles.get(String(P(n).doc.roleId)).scope)).toEqual(['all', 'all', 'all']);
    expect(['manager', 'leader', 'support', 'nandhini', 'suresh', 'meenakshi'].map((n) => roles.get(String(P(n).doc.roleId)).scope)).toEqual(Array(6).fill('branch'));
    expect(['sales', 'sales2', 'karthik', 'tech', 'staff', 'divya', 'ganesh'].map((n) => roles.get(String(P(n).doc.roleId)).scope)).toEqual(Array(7).fill('own'));
    expect([P('manager'), P('leader'), P('sales'), P('support'), P('nandhini')].map((p) => String(p.doc.branchId))).toEqual(Array(5).fill(branch.CHN));
    expect([String(P('suresh').doc.branchId), String(P('divya').doc.branchId), String(P('meenakshi').doc.branchId), String(P('ganesh').doc.branchId)]).toEqual([branch.CBE, branch.CBE, branch.MDU, branch.MDU]);
    // Who holds the few powers the notices below are picked by.
    expect(await holders('calls.manage')).toEqual(['admin']);
    expect(await holders('settings.manage')).toEqual(['admin']);
    expect(await holders('outreach.view')).toEqual(['admin']);
    expect(await holders('olddata.manage')).toEqual(['admin', 'finance']);
    expect(await holders('attendance.manage')).toEqual(['admin', 'hr']);
    for (const n of ['staff', 'selvi']) expect((await held(n)).has('tasks.view'), `${n} has no to-do pages`).toBe(false);
    for (const n of ['tech', 'tech2', 'hr', 'finance']) expect((await held(n)).has('leads.view'), `${n} has no lead pages`).toBe(false);
    expect((await held('finance')).has('calls.view_team')).toBe(false);
    // The three partners are portal logins, not staff; staff notices are never theirs.
    for (const n of ['vendor', 'distributor', 'dealer']) expect(Boolean(P(n).doc.tradePartnerId), n).toBe(true);
    for (const n of ['vendor', 'distributor', 'dealer']) expect(await holders('leads.view')).not.toContain(n);
  });

  // ------------------------------------------------------------------------------------------------ leads: services/lead.service.js

  it('a new lead, or one given to someone, is told to that person only (the one who gave it is not told)', async () => {
    const w1 = await around('lead.assigned', () => post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'One', phone: phone(), assigneeId: P('sales').id }));
    expect(w1.result.status).toBe(201);
    const lead1 = w1.result.body.data;
    await expectTold(w1, 'lead.assigned', ['sales']);
    expect(w1.rows[0].link).toBe(`/leads/${lead1.id}`);
    // Keeping it for oneself tells nobody.
    const w2 = await around('lead.assigned', () => post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'Own', phone: phone(), assigneeId: P('manager').id }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'lead.assigned', []);
    // Given to somebody else later: the new one only, and nobody when nothing changed.
    const w3 = await around('lead.assigned', () => patch(P('manager'), `/leads/${lead1.id}`, { assigneeId: P('sales2').id }));
    ok(w3.result);
    await expectTold(w3, 'lead.assigned', ['sales2']);
    const w4 = await around('lead.assigned', () => patch(P('manager'), `/leads/${lead1.id}`, { assigneeId: P('sales2').id, priority: 'Hot' }));
    ok(w4.result);
    await expectTold(w4, 'lead.assigned', []);
    // The Super Admin gives a lead of Chennai to a Coimbatore salesperson: a supported hand-over across branches, so that person is told.
    const w5 = await around('lead.assigned', () => patch(P('admin'), `/leads/${lead1.id}`, { assigneeId: P('divya').id }));
    ok(w5.result);
    await expectTold(w5, 'lead.assigned', ['divya']);
    // The bell and the count of each login are its own.
    expect((await bellTypes('divya'))).toContain('lead.assigned');
    expect((await bellTypes('sales'))).toContain('lead.assigned');
    const before = (await bell('divya')).unread;
    expect(before).toBeGreaterThan(0);
    await post(P('sales'), '/notifications/read', {});
    expect((await bell('sales')).unread).toBe(0);
    expect((await bell('divya')).unread).toBe(before);
    expect(await Notification.countDocuments({ tenantId: tenant, userId: P('manager').id, type: 'lead.assigned', _id: { $gt: t0 } }).setOptions(X), 'the one who gave it is not told').toBe(0);
  });

  it('a lead given to somebody who lost the lead pages a minute ago, or whose account is off, tells nobody', async () => {
    await revoke('sales2', 'leads.view');
    try {
      const w1 = await around('lead.assigned', () => post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'Revoked', phone: phone(), assigneeId: P('sales2').id }));
      expect(w1.result.status).toBe(201);
      await expectTold(w1, 'lead.assigned', []);
      expect((await judge(tid, [P('sales2').id], { type: 'lead.assigned', link: '/leads/1' })).get(P('sales2').id).reason).toBe('permission');
      expect(await bellTypes('sales2')).not.toContain('lead.assigned');
    } finally { await restore('sales2'); }
    // An account that is switched off cannot even be chosen.
    await setStatus('karthik', 'disabled');
    try {
      const w2 = await around('lead.assigned', () => post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'Off', phone: phone(), assigneeId: P('karthik').id }));
      expect(w2.result.status).toBe(400);
      await expectTold(w2, 'lead.assigned', []);
    } finally { await setStatus('karthik', 'active'); }
    // A technician or HR login has no lead pages at all.
    const w3 = await around('lead.assigned', () => post(P('admin'), '/leads', { firstName: 'Matrix', lastName: 'Tech', phone: phone(), assigneeId: P('tech').id }));
    expect(w3.result.status).toBe(201);
    await expectTold(w3, 'lead.assigned', []);
  });

  it('leads given in bulk are told once, with the count of what really changed hands; never to the one who did it', async () => {
    const mk = async (n) => ok(await post(P('manager'), '/leads', { firstName: 'Matrix', lastName: `Bulk${n}`, phone: phone(), assigneeId: P('sales2').id }), 201);
    const [a, b] = [await mk(1), await mk(2)];
    const w1 = await around('lead.assigned', () => post(P('leader'), '/leads/bulk', { ids: [a.id, b.id], action: 'assign', assigneeId: P('sales').id }));
    expect(ok(w1.result)).toEqual({ updated: 2 });
    await expectTold(w1, 'lead.assigned', ['sales']);
    expect(w1.rows[0].title).toMatch(/^2 lead/);
    // Again: nothing changed hands, so nobody is told of "0 lead(s)".
    const w2 = await around('lead.assigned', () => post(P('leader'), '/leads/bulk', { ids: [a.id, b.id], action: 'assign', assigneeId: P('sales').id }));
    ok(w2.result);
    await expectTold(w2, 'lead.assigned', []);
    // Taking them for oneself tells nobody.
    const w3 = await around('lead.assigned', () => post(P('leader'), '/leads/bulk', { ids: [a.id, b.id], action: 'assign', assigneeId: P('leader').id }));
    expect(ok(w3.result)).toEqual({ updated: 2 });
    await expectTold(w3, 'lead.assigned', []);
    // Somebody whose role covers only their own leads cannot hand any over.
    expect((await post(P('sales'), '/leads/bulk', { ids: [a.id], action: 'assign', assigneeId: P('sales2').id })).status).toBe(403);
    expect(await Lead.countDocuments({ tenantId: tenant, _id: a.id, assigneeId: P('leader').id }).setOptions(X)).toBe(1);
  });
  it('a lead given to somebody whose role was changed on the team screen a minute ago is judged by the role as it is now', async () => {
    const eff = ok(await get(P('admin'), `/users/${id('sales2')}/features`)).effective;
    expect(eff).toContain('leads.view');
    ok(await put(P('admin'), `/users/${id('sales2')}/features`, { permissions: eff.filter((p) => p !== 'leads.view') }));
    try {
      const w1 = await around('lead.assigned', () => post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'Screen', phone: phone(), assigneeId: P('sales2').id }));
      expect(w1.result.status).toBe(201);
      await expectTold(w1, 'lead.assigned', []);
    } finally {
      ok(await put(P('admin'), `/users/${id('sales2')}/features`, { reset: true }));
    }
    const w2 = await around('lead.assigned', () => post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'Screen2', phone: phone(), assigneeId: P('sales2').id }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'lead.assigned', ['sales2']);
  });

  it('a calling list is told to the person it is given to, if their role has the calls pages; never to the one who made it', async () => {
    const lead = async (n) => ok(await post(P('manager'), '/leads', { firstName: 'Matrix', lastName: `List${n}`, phone: phone(), assigneeId: P('manager').id }), 201);
    const [a, b] = [await lead(1), await lead(2)];
    const w1 = await around('lead_list.assigned', () => post(P('manager'), '/lead-lists', { name: `Matrix list ${uniq()}`, assigneeId: P('sales').id, leadIds: [a.id, b.id] }));
    expect(w1.result.status).toBe(201);
    const list = w1.result.body.data;
    await expectTold(w1, 'lead_list.assigned', ['sales']);
    expect(w1.rows[0].link).toBe(`/calls?tab=lists&list=${list.id}`);
    const w2 = await around('lead_list.assigned', () => post(P('manager'), '/lead-lists', { name: `Matrix own ${uniq()}`, assigneeId: P('manager').id, leadIds: [a.id] }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'lead_list.assigned', []);
    // Given to somebody else later: that person only.
    const w3 = await around('lead_list.assigned', () => patch(P('manager'), `/lead-lists/${list.id}`, { assigneeId: P('sales2').id }));
    ok(w3.result);
    await expectTold(w3, 'lead_list.assigned', ['sales2']);
    // A role that reads leads but has no calls pages is not told of a list on the calls pages.
    await revoke('sales', 'calls.view');
    try {
      const w4 = await around('lead_list.assigned', () => patch(P('manager'), `/lead-lists/${list.id}`, { assigneeId: P('sales').id }));
      ok(w4.result);
      await expectTold(w4, 'lead_list.assigned', []);
    } finally { await restore('sales'); }
  });

  // ------------------------------------------------------------------------------------------------ to-dos, notes, profile corrections

  it('a to-do given to somebody is told to that person only, while they still have the to-do pages and are in reach of the giver', async () => {
    const todo = (who, body) => post(who, '/tasks', { date: localDate(), ...body });
    const w1 = await around('task.assigned', () => todo(P('manager'), { title: `Matrix task ${uniq()}`, assigneeId: P('sales').id }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'task.assigned', ['sales']);
    expect(w1.rows[0].link).toBe(`/todo?date=${localDate()}`);
    // For oneself, for nobody.
    const w2 = await around('task.assigned', () => todo(P('manager'), { title: `Matrix own ${uniq()}` }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'task.assigned', []);
    // A role with no to-do pages at all (the office assistant) is given it but not told.
    const w3 = await around('task.assigned', () => todo(P('manager'), { title: `Matrix driver ${uniq()}`, assigneeId: P('staff').id }));
    expect(w3.result.status).toBe(201);
    await expectTold(w3, 'task.assigned', []);
    // The to-do pages taken away a minute ago.
    await revoke('sales2', 'tasks.view');
    try {
      const w4 = await around('task.assigned', () => todo(P('manager'), { title: `Matrix revoked ${uniq()}`, assigneeId: P('sales2').id }));
      expect(w4.result.status).toBe(201);
      await expectTold(w4, 'task.assigned', []);
    } finally { await restore('sales2'); }
    // A sales admin is held to the branch: a person of another branch cannot be chosen, so nobody is told. A switched-off account neither.
    const w5 = await around('task.assigned', () => todo(P('manager'), { title: `Matrix far ${uniq()}`, assigneeId: P('suresh').id }));
    expect(w5.result.status).toBe(400);
    await expectTold(w5, 'task.assigned', []);
    await setStatus('karthik', 'disabled');
    try {
      const w6 = await around('task.assigned', () => todo(P('manager'), { title: `Matrix off ${uniq()}`, assigneeId: P('karthik').id }));
      expect(w6.result.status).toBe(400);
      await expectTold(w6, 'task.assigned', []);
    } finally { await setStatus('karthik', 'active'); }
    // Somebody whose role covers only their own to-dos cannot give one to anybody.
    expect((await todo(P('sales'), { title: 'Not allowed', assigneeId: P('sales2').id })).status).toBe(403);
  });

  it('due to-dos and the day\'s follow-ups of leads are told to the person they belong to, once, while they still have those pages', async () => {
    const today = localDate();
    // Everything the demo already had due is marked as reminded, so what follows is this test's own.
    await Task.updateMany({ tenantId: tenant, remindedAt: null }, { $set: { remindedAt: new Date() } }).setOptions(X);
    await User.updateMany({ tenantId: tenant }, { $set: { 'prefs.lastDigest': `fu:${today}` } }).setOptions(X);
    await User.updateMany({ tenantId: tenant, _id: { $in: ids('sales', 'divya', 'tech', 'sales2') } }, { $unset: { 'prefs.lastDigest': 1 } }).setOptions(X);
    const todo = async (who, assignee, title) => ok(await post(who, '/tasks', { date: today, title, assigneeId: P(assignee).id }), 201);
    await todo(P('manager'), 'sales', `Matrix due ${uniq()}`);
    await todo(P('manager'), 'staff', `Matrix due staff ${uniq()}`);
    await todo(P('manager'), 'sales2', `Matrix due revoked ${uniq()}`);
    const lead = async (assignee, by = P('admin')) => ok(await post(by, '/leads', { firstName: 'Matrix', lastName: 'Due', phone: phone(), assigneeId: P(assignee).id, followUp: today }), 201);
    await lead('sales');
    await lead('divya');
    await lead('tech');
    await lead('sales2');
    await revoke('sales2', 'tasks.view', 'leads.view');
    try {
      const w = await around(['task.due', 'lead.followup'], () => runReminders());
      await expectTold(w, 'task.due', ['sales']);
      await expectTold(w, 'lead.followup', ['divya', 'sales']);
    } finally { await restore('sales2'); }
    // Reminded once: the next pass tells nobody.
    const again = await around(['task.due', 'lead.followup'], () => runReminders());
    await expectTold(again, 'task.due', []);
    await expectTold(again, 'lead.followup', []);
  });

  it('a note written for somebody is told to that person only; the link is taken off when they have no to-do pages; a reminder is the owner\'s alone', async () => {
    const note = (who, body) => post(who, '/notes', { day: localDate(), ...body });
    const w1 = await around('note.new', () => note(P('manager'), { userId: P('sales').id, title: 'Matrix note', body: 'Please call the customer today' }));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'note.new', ['sales']);
    expect(w1.rows[0].link).toBe(`/todo?date=${localDate()}`);
    // A note for oneself tells nobody. A note for the office assistant is told without a link to pages they do not have.
    const w2 = await around('note.new', () => note(P('manager'), { title: 'Matrix own note', body: 'Mine' }));
    expect(w2.result.status).toBe(201);
    await expectTold(w2, 'note.new', []);
    const w3 = await around('note.new', () => note(P('manager'), { userId: P('staff').id, title: 'Matrix driver note', body: 'Leave at 9' }));
    expect(w3.result.status).toBe(201);
    await expectTold(w3, 'note.new', ['staff']);
    expect(w3.rows[0].link ?? null).toBeNull();
    expect(w3.rows[0].title).toMatch(/^New note from /);
    // Only people who give to-dos write for others, and only for people they manage: not for another branch.
    const w4 = await around('note.new', () => note(P('sales'), { userId: P('sales2').id, title: 'No', body: 'Not allowed' }));
    expect(w4.result.status).toBe(403);
    await expectTold(w4, 'note.new', []);
    const w5 = await around('note.new', () => note(P('manager'), { userId: P('meenakshi').id, title: 'No', body: 'Another branch' }));
    expect(w5.result.status).toBe(403);
    await expectTold(w5, 'note.new', []);
    // The author hands a note over: the new owner only.
    const mine = ok(w1.result, 201);
    const w6 = await around('note.new', () => patch(P('manager'), `/notes/${mine.id}`, { userId: P('sales2').id }));
    ok(w6.result);
    await expectTold(w6, 'note.new', ['sales2']);
    // Reminders: the notes already due in the demo are sent first, then this one, to its owner alone.
    await remindNotes({ tenantId: tenant });
    const yesterday = localDate('Asia/Kolkata', new Date(Date.now() - 864e5));
    ok(await note(P('sales'), { day: yesterday, time: '00:01', title: 'Matrix reminder', body: 'Ring the customer' }), 201);
    const w7 = await around('note.reminder', () => remindNotes({ tenantId: tenant }));
    expect(w7.result).toBe(1);
    await expectTold(w7, 'note.reminder', ['sales']);
  });

  it('a profile correction goes to whoever manages attendance now, held to the branch when their role is; the answer to the asker only', async () => {
    const ask = (who, note) => post(who, '/work/me/corrections', { note });
    const w1 = await around('work.correction', () => ask(P('sales'), 'My department is Sales'));
    expect(w1.result.status).toBe(201);
    await expectTold(w1, 'work.correction', ['admin', 'hr']);
    const w2 = await around('work.correction', () => post(P('hr'), `/work/corrections/${w1.result.body.data.id}/decide`, { apply: false, note: 'Not now' }));
    ok(w2.result);
    await expectTold(w2, 'work.correction', ['sales']);
    // HR's account is off: the Super Admin only.
    await setStatus('hr', 'disabled');
    try {
      const w3 = await around('work.correction', () => ask(P('sales2'), 'My skills changed'));
      expect(w3.result.status).toBe(201);
      await expectTold(w3, 'work.correction', ['admin']);
    } finally { await setStatus('hr', 'active'); }
    // A branch admin who manages attendance by a personal grant is told of people of its own branch, not of another.
    await grant('nandhini', 'attendance.manage');
    await grant('meenakshi', 'attendance.manage');
    try {
      const w4 = await around('work.correction', () => ask(P('ganesh'), 'I moved to the service team'));
      expect(w4.result.status).toBe(201);
      await expectTold(w4, 'work.correction', ['admin', 'hr', 'meenakshi']);
      const w5 = await around('work.correction', () => ask(P('karthik'), 'My phone number changed'));
      expect(w5.result.status).toBe(201);
      await expectTold(w5, 'work.correction', ['admin', 'hr', 'nandhini']);
    } finally { await restore('nandhini', 'meenakshi'); }
    // Somebody who lost the to-do pages a minute ago is not told of it either.
    await revoke('hr', 'tasks.view');
    try {
      const w6 = await around('work.correction', () => ask(P('tech'), 'My skills changed'));
      expect(w6.result.status).toBe(201);
      await expectTold(w6, 'work.correction', ['admin']);
    } finally { await restore('hr'); }
  });

  // ------------------------------------------------------------------------------------------------ calls

  describe('calls', () => {
    let token;
    const device = (t) => ({ Authorization: `Device ${t}` });
    const minsAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();
    const ingest = (t, calls) => api.post(`${V}/calls/ingest`).set(device(t)).send({ calls });
    const unknownCalls = (n) => Array.from({ length: n }, (_, i) => ({ number: `+91 ${phone()}`, direction: 'incoming', startedAt: minsAgo(60 - i), durationSec: 200 }));
    const pending = async () => ok(await get(P('sales'), '/calls?status=pending')).filter((c) => c.status === 'pending');

    it('a phone\'s new call leads and missed calls are told to its owner alone', async () => {
      token = ok(await post(P('sales'), '/calls/devices', { name: 'Matrix phone' }), 201).token;
      const calls = [...unknownCalls(4), { number: `+91 ${phone()}`, direction: 'missed', startedAt: minsAgo(20), durationSec: 15 }];
      const w = await around(['calls.new', 'calls.missed'], () => ingest(token, calls));
      expect(w.result.status).toBe(200);
      expect(w.result.body.data).toMatchObject({ callLeads: 4, missed: 1 });
      await expectTold(w, 'calls.new', ['sales']);
      await expectTold(w, 'calls.missed', ['sales']);
      expect(w.rows.find((r) => r.type === 'calls.missed').link).toBe('/calls?status=missed');
      // The bell is the owner's own: the salesperson's manager does not see it.
      expect(await bellTypes('sales')).toEqual(expect.arrayContaining(['calls.new', 'calls.missed']));
      expect(await bellTypes('manager')).not.toContain('calls.new');
      // A phone whose owner lost the calls pages a minute ago tells nobody.
      const t2 = ok(await post(P('sales2'), '/calls/devices', { name: 'Matrix phone 2' }), 201).token;
      await revoke('sales2', 'calls.view');
      try {
        const w2 = await around(['calls.new', 'calls.missed'], () => ingest(t2, unknownCalls(1)));
        await expectTold(w2, 'calls.new', []);
        await expectTold(w2, 'calls.missed', []);
      } finally { await restore('sales2'); }
    });

    it('a request to ignore a call goes to those who decide it and can see that person\'s calls; the answer to the asker while they still have the calls pages', async () => {
      const [c1, c2, c3] = await pending();
      const ignore = (c) => post(P('sales'), `/calls/${c.id}/ignore`, { reason: 'Wrong number', note: 'Asked for someone else' });
      // Only the Super Admin decides calls: nobody else, not the sales admins who can see the team's calls.
      const w1 = await around('calls.ignore_request', () => ignore(c1));
      expect(w1.result.status).toBe(200);
      await expectTold(w1, 'calls.ignore_request', ['admin']);
      expect(w1.rows[0].link).toBe('/calls?status=ignore_requested');
      // The answer goes to the salesperson, not to the one who decided.
      const w2 = await around(['calls.ignore_approved', 'calls.ignore_rejected'], () => post(P('admin'), `/calls/${c1.id}/decide`, { approve: true }));
      ok(w2.result);
      await expectTold(w2, 'calls.ignore_approved', ['sales']);
      await expectTold(w2, 'calls.ignore_rejected', []);
      // Somebody is given the power to decide calls: told only if they can see this person's calls. Finance sees no team's calls; Coimbatore's
      // branch admin sees Coimbatore's; HR has neither.
      await grant('leader', 'calls.manage');
      await grant('finance', 'calls.manage');
      await grant('suresh', 'calls.manage');
      await grant('hr', 'calls.manage');
      try {
        const w3 = await around('calls.ignore_request', () => ignore(c2));
        expect(w3.result.status).toBe(200);
        await expectTold(w3, 'calls.ignore_request', ['admin', 'leader']);
        // Who decides is switched off: the others still are told.
        await setStatus('leader', 'disabled');
        try {
          const w4 = await around('calls.ignore_request', () => ignore(c3));
          expect(w4.result.status).toBe(200);
          await expectTold(w4, 'calls.ignore_request', ['admin']);
        } finally { await setStatus('leader', 'active'); }
      } finally { await restore('leader', 'finance', 'suresh', 'hr'); }
      // Not approved: back to the salesperson.
      const w5 = await around(['calls.ignore_approved', 'calls.ignore_rejected'], () => post(P('admin'), `/calls/${c2.id}/decide`, { approve: false, note: 'This is a customer enquiry' }));
      ok(w5.result);
      await expectTold(w5, 'calls.ignore_rejected', ['sales']);
      await expectTold(w5, 'calls.ignore_approved', []);
      // A salesperson who lost the calls pages before the answer is not told of it.
      await revoke('sales', 'calls.view');
      try {
        const w6 = await around(['calls.ignore_approved', 'calls.ignore_rejected'], () => post(P('admin'), `/calls/${c3.id}/decide`, { approve: true }));
        ok(w6.result);
        await expectTold(w6, 'calls.ignore_approved', []);
        await expectTold(w6, 'calls.ignore_rejected', []);
      } finally { await restore('sales'); }
    });

    it('a change of the SIM that is tracked is told to that person alone, if they have the calls pages', async () => {
      const w1 = await around('calls.track', () => put(P('admin'), `/calls/track/${id('sales')}`, { track: 'sim1' }));
      ok(w1.result);
      await expectTold(w1, 'calls.track', ['sales']);
      await revoke('sales', 'calls.view');
      try {
        const w2 = await around('calls.track', () => put(P('admin'), `/calls/track/${id('sales')}`, { track: 'all' }));
        ok(w2.result);
        await expectTold(w2, 'calls.track', []);
      } finally { await restore('sales'); }
    });
  });

  // ------------------------------------------------------------------------------------------------ conversations with partners

  describe('conversations with partners', () => {
    /** The branch and the account manager of the customer record behind a distributor's or dealer's login (a vendor has neither). */
    const account = async (name) => {
      const tp = await mongoose.models.TradePartner.findOne({ _id: P(name).doc.tradePartnerId }).setOptions(X).lean();
      const c = tp?.customerId ? await mongoose.models.Customer.findOne({ _id: tp.customerId }).setOptions(X).lean() : null;
      return { branchId: c?.branchId ? String(c.branchId) : null, ownerId: c?.ownerId ? String(c.ownerId) : null };
    };
    /** Who is told when nobody of the company has written yet: the holders in the branch of the partner's account (roles that cover every branch too). */
    async function readersFor(name, perm) {
      const acc = await account(name);
      const out = [];
      for (const n of await holders(perm)) {
        const u = await fresh(n);
        // The account manager (the owner of the customer record) is told whatever the branch, if the role holds the permission.
        if (!acc.branchId || roles.get(String(u.roleId)).scope === 'all' || !u.branchId || String(u.branchId) === acc.branchId || String(u._id) === acc.ownerId) out.push(n);
      }
      return out.sort();
    }
    const partnersOf = async (name) => (await User.find({ tenantId: tenant, tradePartnerId: P(name).doc.tradePartnerId }).setOptions(X).lean()).filter((u) => u.status === 'active').map((u) => nm(u._id)).sort();

    it('a dealer\'s message to the company is told to the staff whose role reads dealers\' conversations; once one of them writes, to that one', async () => {
      const readers = await readersFor('dealer', 'billing.view');
      expect(readers).toEqual(expect.arrayContaining(['admin', 'finance', 'support', 'sales']));
      for (const n of ['tech', 'hr', 'staff', 'vendor', 'distributor', 'dealer']) expect(readers, n).not.toContain(n);
      // The dealer's account is in Chennai: Coimbatore's and Madurai's people, who read dealers' conversations of their own branches, are not told.
      expect((await account('dealer')).branchId).toBe(branch.CHN);
      for (const n of ['suresh', 'meenakshi', 'divya', 'ganesh']) expect(readers, n).not.toContain(n);
      const w1 = await around('conversation.message', () => post(P('dealer'), '/portal/messages', { to: { kind: 'company' }, subject: `Matrix prices ${uniq()}`, text: 'When does the new price list start?' }));
      expect(w1.result.status).toBe(201);
      const conv = w1.result.body.data;
      await expectTold(w1, 'conversation.message', readers);
      expect(w1.rows[0].link).toBe(`/messages?c=${conv.id}`);
      // A reply from the company: the dealer's own logins are told, nobody of another partner, no staff.
      const w2 = await around(['portal.message', 'conversation.message'], () => post(P('finance'), `/conversations/${conv.id}/messages`, { text: 'From the first of next month.' }));
      ok(w2.result);
      const theirs = told(w2, 'portal.message');
      const own = await partnersOf('dealer');
      expect(theirs).toContain('dealer');
      for (const n of theirs) expect(own, n).toContain(n);
      await expectTold(w2, 'conversation.message', []);
      // The dealer writes again: only the person who wrote for the company.
      const w3 = await around('conversation.message', () => post(P('dealer'), `/portal/messages/${conv.id}`, { text: 'Thanks' }));
      ok(w3.result);
      await expectTold(w3, 'conversation.message', ['finance']);
      // That person lost the right to read dealers' conversations: it goes to everybody who reads them now.
      await revoke('finance', 'billing.view');
      try {
        const w4 = await around('conversation.message', () => post(P('dealer'), `/portal/messages/${conv.id}`, { text: 'Any news?' }));
        ok(w4.result);
        const now = await readersFor('dealer', 'billing.view');
        expect(now).not.toContain('finance');
        await expectTold(w4, 'conversation.message', now);
      } finally { await restore('finance'); }
      // A writer whose account is off is not told either: the others are.
      await setStatus('finance', 'disabled');
      try {
        const w5 = await around('conversation.message', () => post(P('dealer'), `/portal/messages/${conv.id}`, { text: 'Hello?' }));
        ok(w5.result);
        await expectTold(w5, 'conversation.message', await readersFor('dealer', 'billing.view'));
        expect(told(w5, 'conversation.message')).not.toContain('finance');
      } finally { await setStatus('finance', 'active'); }
    });

    it('a vendor\'s message is told to the staff whose role reads vendors\' conversations (purchases), not to those who read dealers\'', async () => {
      const readers = await readersFor('vendor', 'purchases.view');
      expect(readers).toEqual(expect.arrayContaining(['admin', 'finance', 'support', 'suresh', 'meenakshi']));
      for (const n of ['sales', 'sales2', 'manager', 'tech', 'hr', 'staff']) expect(readers, n).not.toContain(n);
      const w1 = await around(['conversation.message', 'portal.message'], () => post(P('vendor'), '/portal/messages', { to: { kind: 'company' }, subject: `Matrix dispatch ${uniq()}`, text: 'Dispatching your order tomorrow.' }));
      expect(w1.result.status).toBe(201);
      await expectTold(w1, 'conversation.message', readers);
      // No partner's login is told of it: not the vendor's own, not the others'.
      await expectTold(w1, 'portal.message', []);
    });
  });

  // ------------------------------------------------------------------------------------------------ chat

  describe('chat', () => {
    const say = (who, chat, body) => post(who, `/chats/${chat}/messages`, body);

    it('a direct message is told to the other person only, while they may use chat; a tag to members of the chat only', async () => {
      const dm = ok(await post(P('sales'), '/chats/dm', { userId: P('support').id })).id;
      const w1 = await around('chat.message', () => say(P('sales'), dm, { text: 'Matrix: the customer agreed' }));
      expect(w1.result.status).toBe(201);
      await expectTold(w1, 'chat.message', ['support']);
      expect(w1.rows[0].link).toBe(`/chat?c=${dm}`);
      // A person who lost the chat pages a minute ago is not told.
      const dm2 = ok(await post(P('sales'), '/chats/dm', { userId: P('tech2').id })).id;
      await revoke('tech2', 'chat.use');
      try {
        const w2 = await around('chat.message', () => say(P('sales'), dm2, { text: 'Matrix: are you there?' }));
        expect(w2.result.status).toBe(201);
        await expectTold(w2, 'chat.message', []);
      } finally { await restore('tech2'); }
      // A partner's login has no chat at all.
      expect((await post(P('dealer'), '/chats/dm', { userId: P('support').id })).status).toBe(403);
      // A group: the ones tagged who are members; somebody outside it, and a member not tagged, hear nothing.
      const group = ok(await post(P('sales'), '/chats', { name: `Matrix ops ${uniq()}`, memberIds: ids('sales2', 'karthik', 'tech') }), 201).id;
      const w3 = await around('chat.mention', () => say(P('sales'), group, { text: 'Please check this', mentions: ids('sales2', 'tech', 'finance', 'sales') }));
      expect(w3.result.status).toBe(201);
      await expectTold(w3, 'chat.mention', ['sales2', 'tech']);
      await revoke('tech', 'chat.use');
      try {
        const w4 = await around('chat.mention', () => say(P('sales'), group, { text: 'Again', mentions: ids('sales2', 'tech') }));
        expect(w4.result.status).toBe(201);
        await expectTold(w4, 'chat.mention', ['sales2']);
      } finally { await restore('tech'); }
    });

    it('a tag in the thread of a lead is told only to those who can still open that lead', async () => {
      const lead = ok(await post(P('manager'), '/leads', { firstName: 'Matrix', lastName: 'Thread', phone: phone(), assigneeId: P('sales').id }), 201);
      const thread = ok(await post(P('sales'), '/chats/record', { kind: 'lead', id: lead.id })).id;
      // The lead goes to somebody else: the salesperson no longer reads it, and stays a member of the thread.
      ok(await patch(P('manager'), `/leads/${lead.id}`, { assigneeId: P('sales2').id }));
      const w1 = await around('chat.mention', () => say(P('sales2'), thread, { text: 'Who has the quote?', mentions: ids('sales', 'manager') }));
      expect(w1.result.status).toBe(201);
      await expectTold(w1, 'chat.mention', ['manager']);
      // A person of another branch, given the lead by the Super Admin, is a member and reads it: told.
      ok(await patch(P('admin'), `/leads/${lead.id}`, { assigneeId: P('divya').id }));
      const w2 = await around('chat.mention', () => say(P('manager'), thread, { text: 'Divya, it is yours now', mentions: ids('divya', 'sales2') }));
      expect(w2.result.status).toBe(201);
      await expectTold(w2, 'chat.mention', ['divya']);
    });
  });

  // ------------------------------------------------------------------------------------------------ WhatsApp

  describe('whatsapp', () => {
    const PHONE_ID = '109876543210555';
    const WABA = '200000000000555';
    const APP_SECRET = 'matrix-app-secret-value';
    let numberId, hook;
    const sign = (raw) => `sha256=${crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
    const inbound = (from, wamid, text = 'Hello') => ({
      object: 'whatsapp_business_account',
      entry: [{ id: WABA, changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '919800000555', phone_number_id: PHONE_ID }, contacts: [{ profile: { name: 'Matrix Caller' }, wa_id: from }], messages: [{ from, id: wamid, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }],
    });
    const receive = (payload) => {
      const raw = JSON.stringify(payload);
      return api.post(hook).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(raw)).send(raw);
    };
    const thread = async (from) => (await get(P('admin'), '/whatsapp/threads?tab=all')).body.data.find((t) => t.phone === from);
    const from = `91${phone()}`;

    it('a customer\'s message is told to the person the chat is assigned to, only while they may still open that number', async () => {
      numberId = ok(await post(P('admin'), '/whatsapp/numbers', { label: 'Matrix', phoneNumberId: PHONE_ID, wabaId: WABA, displayNumber: '+91 98000 00555' }), 201).id;
      ok(await put(P('admin'), '/whatsapp/settings', { accessToken: 'EAAG-matrix-token', appSecret: APP_SECRET }));
      hook = ok(await get(P('admin'), '/whatsapp/settings')).webhookPath;
      ok(await patch(P('admin'), `/whatsapp/numbers/${numberId}`, { defaultAssigneeId: P('sales').id }));
      // A new number becomes a lead and a chat of the number's default person: that person is told of both.
      const w1 = await around(['whatsapp.message', 'lead.assigned'], () => receive(inbound(from, 'wamid.MX1', 'I need a quote for four cameras')));
      expect(w1.result.status).toBe(200);
      await expectTold(w1, 'whatsapp.message', ['sales']);
      await expectTold(w1, 'lead.assigned', ['sales']);
      const t = await thread(from);
      expect(t.assignee.id).toBe(P('sales').id);
      expect(w1.rows.find((r) => r.type === 'whatsapp.message').link).toBe(`/whatsapp?t=${t.id}`);
      // The number is taken away from that person: their customer's words are no longer theirs to be shown.
      ok(await post(P('sales'), `/whatsapp/threads/${t.id}/read`, {}), 200);
      ok(await patch(P('admin'), `/whatsapp/numbers/${numberId}`, { access: 'selected', memberIds: [P('sales2').id] }));
      const w2 = await around('whatsapp.message', () => receive(inbound(from, 'wamid.MX2', 'Hello? Any news on the price?')));
      expect(w2.result.status).toBe(200);
      await expectTold(w2, 'whatsapp.message', []);
      // Given back: told again (and someone who manages WhatsApp by their role is always let in).
      ok(await patch(P('admin'), `/whatsapp/numbers/${numberId}`, { access: 'everyone' }));
      ok(await post(P('sales'), `/whatsapp/threads/${t.id}/read`, {}), 200);
      const w3 = await around('whatsapp.message', () => receive(inbound(from, 'wamid.MX3', 'Are you there?')));
      expect(w3.result.status).toBe(200);
      await expectTold(w3, 'whatsapp.message', ['sales']);
      // Lost the WhatsApp pages a minute ago: not told.
      ok(await post(P('sales'), `/whatsapp/threads/${t.id}/read`, {}), 200);
      await revoke('sales', 'whatsapp.view');
      try {
        const w4 = await around('whatsapp.message', () => receive(inbound(from, 'wamid.MX4', 'Please reply')));
        expect(w4.result.status).toBe(200);
        await expectTold(w4, 'whatsapp.message', []);
      } finally { await restore('sales'); }
      // A message signed with another secret is not from WhatsApp: nobody is told, nothing is stored for anyone.
      const forged = JSON.stringify(inbound(from, 'wamid.MX5', 'Forged'));
      const bad = await around('whatsapp.message', () => api.post(hook).set('Content-Type', 'application/json').set('X-Hub-Signature-256', `sha256=${'0'.repeat(64)}`).send(forged));
      await expectTold(bad, 'whatsapp.message', []);
    });

    it('a chat given to somebody, or somebody added to it, is told to that person if their role has WhatsApp; never to the one who did it', async () => {
      const t = await thread(from);
      const w1 = await around('whatsapp.assigned', () => patch(P('admin'), `/whatsapp/threads/${t.id}`, { assigneeId: P('sales2').id }));
      ok(w1.result);
      await expectTold(w1, 'whatsapp.assigned', ['sales2']);
      expect(w1.rows[0].link).toBe(`/whatsapp?t=${t.id}`);
      // A technician has no WhatsApp pages: the chat can be given, they are not told.
      const w2 = await around('whatsapp.assigned', () => patch(P('admin'), `/whatsapp/threads/${t.id}`, { assigneeId: P('tech').id }));
      ok(w2.result);
      await expectTold(w2, 'whatsapp.assigned', []);
      // Taking a chat for oneself tells nobody.
      ok(await patch(P('admin'), `/whatsapp/threads/${t.id}`, { assigneeId: null }));
      const w3 = await around('whatsapp.assigned', () => patch(P('sales'), `/whatsapp/threads/${t.id}`, { assigneeId: P('sales').id }));
      ok(w3.result);
      await expectTold(w3, 'whatsapp.assigned', []);
      // The manager names the people who handle it: the first is the main person, the others are added; each told, not the manager.
      const w4 = await around('whatsapp.assigned', () => patch(P('admin'), `/whatsapp/threads/${t.id}`, { handlerIds: ids('karthik', 'sales2') }));
      ok(w4.result);
      await expectTold(w4, 'whatsapp.assigned', ['karthik', 'sales2']);
      // A person whose account is switched off cannot be given a chat.
      await setStatus('prakash', 'disabled');
      try { expect((await patch(P('admin'), `/whatsapp/threads/${t.id}`, { assigneeId: P('prakash').id })).status).toBe(400); } finally { await setStatus('prakash', 'active'); }
    });
  });

  // ------------------------------------------------------------------------------------------------ follow-ups of the customer list

  describe('outreach follow-ups', () => {
    let contactId;
    const soon = () => localDate('Asia/Kolkata', new Date(Date.now() + 7 * 864e5));
    const followUp = (by, body = {}) => post(by, '/outreach/followups', { contactId, dueOn: soon(), title: 'Matrix follow-up', ...body });

    it('a follow-up is told to the person it is given to if their role works the follow-up list; never to the one who gave it', async () => {
      ok(await post(P('admin'), '/outreach/contacts/refresh', {}));
      contactId = (await get(P('admin'), '/outreach/contacts')).body.data[0].id;
      expect(contactId).toBeTruthy();
      const w1 = await around('outreach.followup', () => followUp(P('admin'), { assigneeId: P('support').id }));
      expect(w1.result.status).toBe(201);
      const f = w1.result.body.data;
      await expectTold(w1, 'outreach.followup', ['support']);
      expect(w1.rows[0].link).toBe(`/outreach?tab=followups&followup=${f.id}`);
      // For oneself; and for a salesperson whose role has no customer list at all.
      const w2 = await around('outreach.followup', () => followUp(P('admin'), { assigneeId: P('admin').id }));
      expect(w2.result.status).toBe(201);
      await expectTold(w2, 'outreach.followup', []);
      const w3 = await around('outreach.followup', () => followUp(P('admin'), { assigneeId: P('sales').id }));
      expect(w3.result.status).toBe(201);
      await expectTold(w3, 'outreach.followup', []);
      // Given to somebody else later; to a branch admin of another branch (told: the list is the company's own); to one who lost the right a minute ago.
      const w4 = await around('outreach.followup', () => put(P('admin'), `/outreach/followups/${f.id}`, { assigneeId: P('nandhini').id }));
      ok(w4.result);
      await expectTold(w4, 'outreach.followup', ['nandhini']);
      const w5 = await around('outreach.followup', () => put(P('admin'), `/outreach/followups/${f.id}`, { assigneeId: P('suresh').id }));
      ok(w5.result);
      await expectTold(w5, 'outreach.followup', ['suresh']);
      await revoke('manager', 'outreach.followup');
      try {
        const w6 = await around('outreach.followup', () => put(P('admin'), `/outreach/followups/${f.id}`, { assigneeId: P('manager').id }));
        ok(w6.result);
        await expectTold(w6, 'outreach.followup', []);
      } finally { await restore('manager'); }
      await setStatus('leader', 'disabled');
      try { expect((await put(P('admin'), `/outreach/followups/${f.id}`, { assigneeId: P('leader').id })).status).toBe(400); } finally { await setStatus('leader', 'active'); }
      // Only people who see the customer list give follow-ups to others.
      expect((await followUp(P('support'), { assigneeId: P('nandhini').id })).status).toBe(403);
    });
  });

  // ------------------------------------------------------------------------------------------------ mail

  describe('mail', () => {
    it('a sent email refreshes the sender\'s own list and the mail managers\', not every login of the company', async () => {
      const original = { ...factories };
      const keepHosts = process.env.MAIL_ALLOW_PRIVATE_HOSTS;
      process.env.MAIL_ALLOW_PRIVATE_HOSTS = 'true';
      factories.smtp = async () => {
        const t = nodemailer.createTransport({ jsonTransport: true });
        t.verify = async () => true;
        return t;
      };
      factories.imap = async () => ({
        connect: async () => {}, logout: async () => {}, append: async () => {}, mailboxOpen: async (path) => ({ path, exists: 0 }),
        list: async () => [{ path: 'INBOX', name: 'INBOX' }, { path: 'Sent', name: 'Sent', specialUse: '\\Sent' }],
      });
      const toPerm = vi.spyOn(socket, 'emitToPerm');
      const toTenant = vi.spyOn(socket, 'emitToTenant');
      try {
        ok(await put(P('sales'), '/mail/me', {
          email: P('sales').doc.email, fromName: 'Matrix Sales', password: 'app-pass-123',
          smtp: { host: 'smtp.example.com', port: 465, security: 'ssl' }, imap: { host: 'imap.example.com', port: 993, security: 'ssl' },
        }));
        live.mockClear();
        toPerm.mockClear();
        toTenant.mockClear();
        const r = await post(P('sales'), '/mail/send', { to: ['ravi@customer.in'], subject: 'Matrix quotation', text: 'Please find the quote.' });
        expect(r.status).toBe(201);
        const own = live.mock.calls.filter(([, ev, p]) => ev === 'changed' && p?.entity === 'mail').map(([to]) => nm(to));
        expect(own).toEqual(['sales']);
        expect(toPerm.mock.calls.filter(([, , , p]) => p?.entity === 'mail').map(([t, perm]) => [String(t), perm])).toEqual([[tid, 'mail.manage']]);
        expect(toTenant.mock.calls.filter(([, , p]) => p?.entity === 'mail')).toHaveLength(0);
        // The mail log is the sender's own: the salesperson's colleagues cannot open it.
        expect((await get(P('sales2'), '/mail/log')).body.data.map((l) => l.subject)).not.toContain('Matrix quotation');
      } finally {
        toPerm.mockRestore();
        toTenant.mockRestore();
        Object.assign(factories, original);
        if (keepHosts === undefined) delete process.env.MAIL_ALLOW_PRIVATE_HOSTS; else process.env.MAIL_ALLOW_PRIVATE_HOSTS = keepHosts;
      }
    });
  });

  // ------------------------------------------------------------------------------------------------ the Mango assistant

  describe('mango', () => {
    let cust;
    const stepUp = async (who) => ok(await post(who, '/assist/step-up', { password })).token;
    const ask = (who, amount) => post(who, '/assist/approvals', { skill: 'finance.payment', args: { customerId: cust.id, amount, mode: 'UPI' }, said: 'record a UPI payment' });

    it('a request for approval goes to the people who may approve it (settings and the action itself), and the answer to the one who asked, while they may still do it', async () => {
      cust = ok(await post(P('admin'), '/customers', { name: `Matrix Traders ${uniq()}`, phone: phone() }), 201);
      ok(await post(P('admin'), '/billing/docs', { type: 'invoice', customerId: cust.id, items: [{ name: 'NVR', qty: 1, unitPrice: 20000, gstRate: 18 }] }), 201);
      const w1 = await around('mango.approval_request', () => ask(P('finance'), 1000));
      expect(w1.result.status).toBe(201);
      const r1 = w1.result.body.data.request;
      // The Super Admin alone manages settings: the person who asked is not told.
      await expectTold(w1, 'mango.approval_request', ['admin']);
      expect(w1.rows[0].link).toBe(`/mango?tab=approvals&id=${r1.id}`);
      // Somebody else given the settings: told only if they can also do what is asked (HR cannot record payments).
      await grant('support', 'settings.manage');
      await grant('hr', 'settings.manage');
      try {
        const w2 = await around('mango.approval_request', () => ask(P('finance'), 1001));
        expect(w2.result.status).toBe(201);
        await expectTold(w2, 'mango.approval_request', ['admin', 'support']);
        // A request that is already waiting is not filed twice, so nobody is told twice.
        const w3 = await around('mango.approval_request', () => ask(P('finance'), 1001));
        expect(w3.result.status).toBe(201);
        await expectTold(w3, 'mango.approval_request', []);
      } finally { await restore('support', 'hr'); }
      // Approved: the one who asked is told, not the one who approved.
      const w4 = await around('mango.approval', async () => post(P('admin'), `/assist/approvals/${r1.id}/approve`, { stepUp: await stepUp(P('admin')) }));
      ok(w4.result);
      await expectTold(w4, 'mango.approval', ['finance']);
      expect(w4.rows[0].title).toMatch(/^Approved: /);
      // Not approved: likewise, unless the one who asked can no longer do it.
      const reject = async (amount, note) => {
        const filed = ok(await ask(P('finance'), amount), 201).request;
        return around('mango.approval', () => post(P('admin'), `/assist/approvals/${filed.id}/reject`, { note }));
      };
      const w5 = await reject(1002, 'Collect it in cash first');
      ok(w5.result);
      await expectTold(w5, 'mango.approval', ['finance']);
      expect(w5.rows[0].title).toMatch(/^Not approved: /);
      const filed6 = ok(await ask(P('finance'), 1003), 201).request;
      await revoke('finance', 'payments.create');
      try {
        const w6 = await around('mango.approval', () => post(P('admin'), `/assist/approvals/${filed6.id}/reject`, { note: 'No' }));
        ok(w6.result);
        await expectTold(w6, 'mango.approval', []);
      } finally { await restore('finance'); }
      const filed7 = ok(await ask(P('finance'), 1004), 201).request;
      await setStatus('finance', 'disabled');
      try {
        const w7 = await around('mango.approval', () => post(P('admin'), `/assist/approvals/${filed7.id}/reject`, { note: 'No' }));
        ok(w7.result);
        await expectTold(w7, 'mango.approval', []);
      } finally { await setStatus('finance', 'active'); }
    });

    it('the morning briefing goes to each person who manages settings, about what they themselves may see, once a day', async () => {
      ok(await put(P('admin'), '/assist/mango/settings', { briefing: { on: true, time: '00:00' } }));
      await grant('support', 'settings.manage');
      try {
        const w1 = await around('mango.briefing', () => runModuleJob(briefingJob));
        await expectTold(w1, 'mango.briefing', ['admin', 'support']);
        const w2 = await around('mango.briefing', () => runModuleJob(briefingJob));
        await expectTold(w2, 'mango.briefing', []);
      } finally {
        await restore('support');
        ok(await put(P('admin'), '/assist/mango/settings', { briefing: { on: false, time: '09:00' } }));
      }
    });
  });

  // ------------------------------------------------------------------------------------------------ Mango's workflow rules

  describe('workflow rules', () => {
    const rule = (over = {}) => ({
      key: `matrix_${uniq()}`, label: 'Matrix rule', agent: 'crm', settings: {}, need: () => true, reads: 'billing.view', link: '/billing', portalLink: '/portal/money', portalLabel: 'Matrix',
      find: async () => [],
      ...over,
    });
    const wf = () => ({ _id: new mongoose.Types.ObjectId(), ownerId: P('admin').id, settings: {}, act: false });
    const run = (r) => runRule(r, wf(), { tenantId: tenant });

    it('a finding is told to the people it names who may read what it is about: its permission and whose record it is', async () => {
      const everyone = async () => [...people.values()].filter((p) => !p.doc.tradePartnerId).map((p) => p.id);
      const finding = (over = {}) => ({ key: `matrix:${uniq()}`, title: 'Invoice of Sales overdue', reason: 'Overdue by 12 days', link: '/billing', records: [], tell: [], ...over });
      const f1 = finding({ tell: await everyone(), ownerId: P('sales').id });
      const r1 = rule({ find: async () => [f1] });
      const w1 = await around('mango.rule', () => run(r1));
      const expected = await covering(await holders('billing.view'), 'sales');
      expect(expected).toEqual(expect.arrayContaining(['admin', 'finance', 'manager', 'leader', 'support', 'nandhini', 'sales']));
      for (const n of ['sales2', 'karthik', 'suresh', 'meenakshi', 'divya', 'hr', 'tech', 'staff']) expect(expected, n).not.toContain(n);
      await expectTold(w1, 'mango.rule', expected);
      // What the run records as told is who really was: not the people the rule named and the guard left out.
      const recorded = await WorkflowRun.findOne({ tenantId: tenant, key: f1.key }).setOptions(X).lean();
      expect(recorded.status).toBe('told');
      expect(recorded.notified.map(String).sort()).toEqual(ids(...expected).sort());
      // The same finding is not told again.
      const again = await around('mango.rule', () => run(r1));
      await expectTold(again, 'mango.rule', []);
      // A finding about another permission: vendors' bills are for those who read purchases, of any branch.
      const r2 = rule({ reads: 'purchases.view', find: async () => [finding({ title: 'A vendor bill is due', tell: await everyone() })] });
      const w2 = await around('mango.rule', () => run(r2));
      await expectTold(w2, 'mango.rule', await holders('purchases.view'));
      // Nobody is told of a finding whose people are not named.
      const f3 = finding({ ownerId: P('sales').id });
      const w3 = await around('mango.rule', () => run(rule({ find: async () => [f3] })));
      await expectTold(w3, 'mango.rule', []);
      expect((await WorkflowRun.findOne({ tenantId: tenant, key: f3.key }).setOptions(X).lean()).status).toBe('skipped');
      // A person held to their branch hears of a finding of another branch only when it is theirs too: a Coimbatore record.
      const w4 = await around('mango.rule', () => run(rule({ find: async () => [finding({ tell: ids('admin', 'suresh', 'support', 'manager', 'finance'), ownerId: P('divya').id, branchId: branch.CBE })] })));
      await expectTold(w4, 'mango.rule', ['admin', 'finance', 'suresh']);
      // Somebody who lost the permission a minute ago, and somebody switched off.
      await revoke('finance', 'billing.view');
      await setStatus('leader', 'disabled');
      try {
        const w5 = await around('mango.rule', () => run(rule({ find: async () => [finding({ tell: ids('admin', 'finance', 'leader', 'manager'), ownerId: P('sales').id })] })));
        await expectTold(w5, 'mango.rule', ['admin', 'manager']);
      } finally { await restore('finance'); await setStatus('leader', 'active'); }
    });

    it('a finding for a partner\'s logins goes to the logins it names, in the portal\'s own wording; never to staff, never to another partner', async () => {
      const r = rule({
        find: async () => [{
          key: `matrix:${uniq()}`, title: 'Staff text', reason: 'Staff only', link: '/billing', records: [], tell: ids('admin'), ownerId: P('sales').id,
          portal: [{ tell: ids('dealer', 'sales', 'manager'), title: 'Your payment is due', body: 'Pay by Friday', link: '/portal/money' }],
        }],
      });
      const w = await around(['mango.rule', 'portal.rule'], () => run(r));
      await expectTold(w, 'portal.rule', ['dealer']);
      await expectTold(w, 'mango.rule', ['admin']);
      expect(w.rows.find((x) => x.type === 'portal.rule')).toMatchObject({ title: 'Your payment is due', link: '/portal/money' });
      expect(w.rows.find((x) => x.type === 'mango.rule').title).toBe('Staff text');
      expect(await bellTypes('dealer')).toContain('portal.rule');
      expect(await bellTypes('vendor')).not.toContain('portal.rule');
      expect(await bellTypes('distributor')).not.toContain('portal.rule');
    });

    it('the rules of the catalog each say what a person told must read (or have nobody but portal logins and owners to tell)', () => {
      // Objectives are told to their own owner, partners' bills and warranty grace to partners' logins; late deliveries name it on each finding.
      const without = CATALOG.filter((r) => !r.reads).map((r) => r.key).sort();
      expect(without).toEqual(['late_delivery', 'partner_bill_due', 'target_risk', 'warranty_grace_ending']);
      for (const r of CATALOG.filter((x) => x.reads)) for (const p of [].concat(r.reads)) expect(ALL_PERMISSIONS, `${r.key} reads ${p}`).toContain(p);
    });
  });

  // ------------------------------------------------------------------------------------------------ old data

  describe('old data', () => {
    const PDF = (tag) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(`${tag} ${uniq()}`.padEnd(200, ' ')), Buffer.from('\n%%EOF\n')]);
    const send = async (who, tag = 'matrix') => {
      const f = await api.post(`${V}/files`).set(who.auth).field('purpose', 'olddata.file').field('name', `${tag}.pdf`).attach('file', PDF(tag), `${tag}.pdf`);
      return api.post(`${V}/old-data`).set(who.auth).send({ kind: 'invoice', fileIds: [ok(f, 201).id] });
    };

    it('papers sent in are told to the people who work through them (Finance and the Super Admin), never to the sender; the answer to the sender', async () => {
      const handlers = await holders('olddata.manage');
      expect(handlers).toEqual(['admin', 'finance']);
      const w1 = await around('olddata.received', () => send(P('staff')));
      expect(w1.result.status).toBe(201);
      await expectTold(w1, 'olddata.received', ['admin', 'finance']);
      expect(w1.rows[0].link).toBe('/old-data');
      const upload = w1.result.body.data;
      // Finance sends papers in itself: the Super Admin only.
      const w2 = await around('olddata.received', () => send(P('finance'), 'fin'));
      expect(w2.result.status).toBe(201);
      await expectTold(w2, 'olddata.received', ['admin']);
      // Somebody who handles them and lost the right a minute ago, and one switched off: not told.
      await revoke('finance', 'olddata.manage');
      try {
        const w3 = await around('olddata.received', () => send(P('tech'), 'tech'));
        expect(w3.result.status).toBe(201);
        await expectTold(w3, 'olddata.received', ['admin']);
      } finally { await restore('finance'); }
      await setStatus('finance', 'disabled');
      try {
        const w4 = await around('olddata.received', () => send(P('sales'), 'sales'));
        expect(w4.result.status).toBe(201);
        await expectTold(w4, 'olddata.received', ['admin']);
      } finally { await setStatus('finance', 'active'); }
      // Returned: the sender only.
      const w5 = await around('olddata.handled', () => post(P('finance'), `/old-data/${upload.id}/status`, { status: 'returned', reason: 'Please send it again' }));
      ok(w5.result);
      await expectTold(w5, 'olddata.handled', ['staff']);
      // A sender who lost the right to send papers a minute ago is not told of the answer.
      const mine = ok(await send(P('tech'), 'again'), 201);
      await revoke('tech', 'olddata.upload');
      try {
        const w6 = await around('olddata.handled', () => post(P('finance'), `/old-data/${mine.id}/status`, { status: 'returned', reason: 'Please send it again' }));
        ok(w6.result);
        await expectTold(w6, 'olddata.handled', []);
      } finally { await restore('tech'); }
      // A partner's login has no old data at all.
      expect((await post(P('dealer'), '/old-data', { kind: 'invoice', fileIds: [] })).status).toBe(404);
    });
  });

  // ------------------------------------------------------------------------------------------------ the registry, the bell and the whole company

  describe('the registry, the bell and the whole company', () => {
    const MINE = [
      'lead.assigned', 'lead.new', 'lead.followup', 'customer.request', 'lead_list.assigned', 'calls.track', 'calls.new', 'calls.missed', 'calls.ignore_request',
      'calls.ignore_approved', 'calls.ignore_rejected', 'aicalls.done', 'aicalls.paused', 'outreach.campaign', 'outreach.followup', 'outreach.reply',
      'whatsapp.assigned', 'whatsapp.message', 'whatsapp.campaign', 'whatsapp.template', 'task.assigned', 'task.voice', 'task.due', 'task.proof', 'task.blocked',
      'work.correction', 'note.new', 'note.reminder', 'chat.message', 'chat.mention', 'mango.approval_request', 'mango.approval', 'mango.briefing', 'mango.delegation',
      'mango.rule', 'rewards.gift', 'conversation.message', 'olddata.received', 'olddata.handled',
    ];

    it('every type of this area is registered for staff, names permissions that exist, and is refused to a partner login', async () => {
      const staffNames = [...people.values()].filter((p) => !p.doc.tradePartnerId && p.doc.status === 'active').map((p) => p.name);
      const perms = new Map();
      for (const n of staffNames) perms.set(n, await held(n));
      for (const type of MINE) {
        const { rule, known } = ruleFor(type);
        expect(known, `${type} is registered`).toBe(true);
        expect(audiencesOf(rule), `${type} is for staff`).toEqual(['staff']);
        for (const perm of rule.needs || []) expect(ALL_PERMISSIONS, `${type} names ${perm}`).toContain(perm);
        const partners = await judge(tid, ids('vendor', 'distributor', 'dealer'), { type });
        for (const n of ['vendor', 'distributor', 'dealer']) expect(partners.get(P(n).id).reason, `${type} to ${n}`).toBe('wrong_kind');
        if (!rule.needs?.length) continue;
        // Somebody who holds none of what it needs is refused; somebody who holds one of them is not.
        let holder; let other;
        for (const n of staffNames) {
          if (rule.needs.some((p) => perms.get(n).has(p))) holder ||= n; else other ||= n;
        }
        expect(holder, `${type} has somebody who may read it`).toBeTruthy();
        expect((await judge(tid, [P(holder).id], { type })).get(P(holder).id).ok, `${type} to ${holder}`).toBe(true);
        if (other) expect((await judge(tid, [P(other).id], { type })).get(P(other).id).reason, `${type} to ${other}`).toBe('permission');
      }
    });

    it('rows of an old time are left out of the bell and the count of a login whose role no longer reads them', async () => {
      const olds = ['calls.ignore_request', 'mango.approval_request', 'outreach.campaign', 'olddata.received'];
      for (const who of ['sales', 'admin']) for (const type of olds) await Notification.create({ tenantId: tenant, userId: P(who).id, type, title: `Matrix old ${type}` });
      const theirs = await bell('sales');
      const all = theirs.items.map((n) => n.type);
      for (const type of olds) expect(all, `sales does not see ${type}`).not.toContain(type);
      const counted = await Notification.countDocuments({ tenantId: tenant, userId: P('sales').id, readAt: null }).setOptions(X);
      expect(theirs.unread, 'the count leaves them out').toBe(counted - olds.length);
      const boss = (await bell('admin')).items.map((n) => n.type);
      for (const type of olds) expect(boss, `admin sees ${type}`).toContain(type);
    });

    it('reading the bell is each login\'s own, and a partner\'s bell holds nothing of the staff types', async () => {
      const a = (await bell('admin')).unread;
      const s = (await bell('support')).unread;
      expect(a).toBeGreaterThan(0);
      expect((await post(P('support'), '/notifications/read', {})).status).toBe(204);
      expect((await bell('support')).unread).toBe(0);
      expect((await bell('admin')).unread).toBe(a);
      expect(s).toBeGreaterThanOrEqual(0);
      for (const n of ['vendor', 'distributor', 'dealer']) {
        for (const type of await bellTypes(n)) expect(audiencesOf(ruleFor(type).rule), `${n} is told of ${type}`).toContain('partner');
      }
    });

    it('over the whole test: every staff notice went to a login of the company that is not a partner\'s, every portal notice to a partner\'s; nothing to another company', async () => {
      const rows = await Notification.find({ _id: { $gt: t0 } }).setOptions(X).lean();
      expect(rows.length).toBeGreaterThan(50);
      const byUser = new Map((await User.find({ _id: { $in: [...new Set(rows.map((r) => String(r.userId)))] } }).setOptions(X).lean()).map((u) => [String(u._id), u]));
      for (const r of rows) {
        const u = byUser.get(String(r.userId));
        expect(u, `${r.type} has a recipient`).toBeTruthy();
        expect(String(u.tenantId), `${r.type} stays in its company`).toBe(String(r.tenantId));
        expect(String(r.tenantId), `${r.type} is the demo company's`).toBe(tid);
        expect(audiencesOf(ruleFor(r.type).rule), `${r.type} to ${nm(r.userId)}`).toContain(u.tradePartnerId ? 'partner' : 'staff');
      }
      expect(await Notification.countDocuments({ tenantId: outsideTid }).setOptions(X)).toBe(0);
    });
  });
});
