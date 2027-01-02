import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useTestApp, api, app, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, User } from '../src/models/index.js';
import { PushDevice, PushSubscription, nativePushToUser, pushToUser } from '../src/modules/push/index.js';
import { PartnerRole, TradePartner } from '../src/modules/partners/model.js';
import { notify, notifyMany, notifyPerm, onNotify, recipientsWithPerm } from '../src/services/notification.service.js';
import { judge } from '../src/services/notification-guard.js';
import { RULES } from '../src/services/notification-rules.js';
import { usersWithPerm } from '../src/modules/serviceops/common.js';
import { initSocket, emitToTenant, emitToPerm, roomsFor } from '../src/realtime/socket.js';
import * as socket from '../src/realtime/socket.js';
import { logger } from '../src/utils/logger.js';

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const X = { crossTenant: true };

/** The notifications one login sees in its bell (what it lists and counts). */
const bell = async (who) => (await api.get(`${V}/notifications`).set(who.auth)).body.data;
const rowsOf = (tenantId, userId, type) => Notification.find({ tenantId, userId, ...(type ? { type } : {}) }).setOptions(X).lean();

/** Gives a vendor a portal login as the Super Admin and signs it in through the invitation. */
async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, email, auth: bearer(acc.body.data.accessToken), token: acc.body.data.accessToken };
}

const features = (org, who, permissions) => api.put(`${V}/users/${who.id}/features`).set(org.auth).send({ permissions });
const effective = async (org, who) => (await api.get(`${V}/users/${who.id}/features`).set(org.auth)).body.data.effective;

describe('notification guard: who may be sent a notification', () => {
  let org, other, tenantId, hr, finance, sales, tech, staff, vendor, partnerLogin, stored;

  beforeAll(async () => {
    org = await newOrg('Guard');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    other = await newOrg('Guard Other');
    hr = await addMember(org, 'hr');
    finance = await addMember(org, 'finance');
    sales = await addMember(org, 'sales_executive');
    tech = await addMember(org, 'technician');
    staff = await addMember(org, 'staff');
    vendor = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Guard Vendor', phone: '9840077001' })).body.data;
    partnerLogin = await portalLogin(org, vendor.id, 'Guard Vendor Person');
    // Every delivery hook (web push, phone push) sees only what was stored.
    stored = [];
    onNotify((n) => { stored.push(n); });
  });

  const admin = () => ({ id: org.user.id, auth: org.auth });

  it('stores one for a login of the company that the type is for, lists and counts it for that login alone', async () => {
    const n = await notify(tenantId, sales.id, { type: 'lead.assigned', title: 'A lead for you', body: 'Body', link: '/leads/1' });
    expect(n).toBeTruthy();
    expect(n.link).toBe('/leads/1');
    expect(stored.map((x) => String(x._id))).toContain(String(n._id));
    const mine = await bell(sales);
    expect(mine.items.map((x) => x.id)).toContain(String(n._id));
    expect(mine.unread).toBe(1);
    // The same bell is empty for everyone else.
    for (const other2 of [hr, finance, tech, staff, admin()]) expect((await bell(other2)).items.map((x) => x.id)).not.toContain(String(n._id));
    // Another login marking it read changes nothing; the owner marking it does; marking all touches only their own.
    const foreign = await api.post(`${V}/notifications/${n._id}/read`).set(hr.auth);
    expect(foreign.status).toBe(204);
    expect((await bell(sales)).unread).toBe(1);
    await notify(tenantId, hr.id, { type: 'lead.assigned', title: 'HR lead', link: '/leads' }); // hr has no leads.view: refused, so nothing to read
    expect((await bell(hr)).unread).toBe(0);
    await api.post(`${V}/notifications/read`).set(sales.auth);
    expect((await bell(sales)).unread).toBe(0);
  });

  it('refuses a login of another company, and stores nothing for it', async () => {
    const before = await Notification.countDocuments({}).setOptions(X);
    expect(await notify(tenantId, other.user.id, { type: 'team', title: 'Not yours' })).toBeNull();
    expect(await notify(other.user.tenantId, sales.id, { type: 'lead.assigned', title: 'Not yours either' })).toBeNull();
    expect(await Notification.countDocuments({}).setOptions(X)).toBe(before);
    const d = await judge(tenantId, [other.user.id], { type: 'team' });
    expect(d.get(String(other.user.id))).toEqual({ ok: false, reason: 'no_user' });
  });

  it('refuses a switched-off, removed or not yet joined account', async () => {
    const who = await addMember(org, 'sales_executive');
    expect(await notify(tenantId, who.id, { type: 'lead.assigned', title: 'x' })).toBeTruthy();
    const off = await api.patch(`${V}/users/${who.id}`).set(org.auth).send({ status: 'disabled' });
    expect(off.status).toBe(200);
    expect(await notify(tenantId, who.id, { type: 'lead.assigned', title: 'x' })).toBeNull();
    expect((await judge(tenantId, [who.id], { type: 'lead.assigned' })).get(String(who.id)).reason).toBe('inactive');
    // Switched back on, it is told again.
    expect((await api.patch(`${V}/users/${who.id}`).set(org.auth).send({ status: 'active' })).status).toBe(200);
    expect(await notify(tenantId, who.id, { type: 'lead.assigned', title: 'x' })).toBeTruthy();
    // An invitation nobody has accepted yet.
    const role = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles.find((r) => r.key === 'sales_executive');
    const invited = await api.post(`${V}/users`).set(org.auth).send({ name: 'Invited Person', email: `invited.${Date.now()}@example.com`, roleId: role.id });
    expect(invited.status).toBe(201);
    expect(await notify(tenantId, invited.body.data.user.id, { type: 'lead.assigned', title: 'x' })).toBeNull();
    // Removed.
    const gone = await addMember(org, 'sales_executive');
    expect((await api.delete(`${V}/users/${gone.id}`).set(org.auth)).status).toBe(204);
    expect(await notify(tenantId, gone.id, { type: 'lead.assigned', title: 'x' })).toBeNull();
    expect((await judge(tenantId, [gone.id], { type: 'lead.assigned' })).get(String(gone.id)).reason).toBe('no_user');
  });

  it('refuses a leaver whose exit is closed: the account is switched off, so nothing reaches them', async () => {
    const leaver = await addMember(org, 'technician');
    expect(await notify(tenantId, leaver.id, { type: 'service.assigned', title: 'Job', link: '/services/1' })).toBeTruthy();
    // What closing an exit does (hrms/exit-complete.js): updateUser(status disabled) through the team service.
    expect((await api.patch(`${V}/users/${leaver.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    expect(await notify(tenantId, leaver.id, { type: 'service.assigned', title: 'Job' })).toBeNull();
    expect(await notify(tenantId, leaver.id, { type: 'hrms.announcement', title: 'News' })).toBeNull();
  });

  it('keeps a partner login out of staff notices, and staff out of a partner\'s', async () => {
    expect(await notify(tenantId, partnerLogin.id, { type: 'lead.assigned', title: 'Staff only', link: '/leads' })).toBeNull();
    expect(await notify(tenantId, partnerLogin.id, { type: 'hrms.announcement', title: 'News' })).toBeNull();
    expect(await notify(tenantId, partnerLogin.id, { type: 'leave.request', title: 'Leave' })).toBeNull();
    expect(await notify(tenantId, sales.id, { type: 'portal.order', title: 'Partner only', link: '/portal/orders/1' })).toBeNull();
    expect(await notify(tenantId, org.user.id, { type: 'portal.payment', title: 'Partner only', link: '/portal/money' })).toBeNull();
    const kinds = await judge(tenantId, [partnerLogin.id, sales.id], { type: 'lead.assigned' });
    expect(kinds.get(String(partnerLogin.id)).reason).toBe('wrong_kind');
    // The partner's own type reaches it (its role is the business administrator's), with the portal link.
    const mine = await notify(tenantId, partnerLogin.id, { type: 'portal.order', title: 'New order', link: '/portal/orders/1' });
    expect(mine?.link).toBe('/portal/orders/1');
    expect((await bell(partnerLogin)).items.map((x) => x.type)).toEqual(['portal.order']);
    expect((await bell(sales)).items.map((x) => x.type)).not.toContain('portal.order');
  });

  it('never reaches an end customer: they are not logins, and a type for them is sent to nobody through notify()', async () => {
    RULES['test.customer_only'] = { audience: ['customer'] };
    try {
      expect(await notify(tenantId, sales.id, { type: 'test.customer_only', title: 'x' })).toBeNull();
      expect(await notify(tenantId, partnerLogin.id, { type: 'test.customer_only', title: 'x' })).toBeNull();
      expect((await judge(tenantId, [sales.id], { type: 'test.customer_only' })).get(String(sales.id)).reason).toBe('audience');
    } finally {
      delete RULES['test.customer_only'];
    }
  });

  it('checks the permission when it is sent, not when the list of people was made', async () => {
    const people = await recipientsWithPerm({ tenantId }, 'leave.approve');
    expect(people.map((u) => String(u._id))).toContain(String(hr.id));
    // HR is taken out of the decision after the list was made.
    const before = await effective(org, hr);
    expect(before).toContain('leave.approve');
    // leave.approve is HR's alone (ROLE_ONLY), so it goes with the role: move HR to Support staff.
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const moved = await api.patch(`${V}/users/${hr.id}`).set(org.auth).send({ roleId: roles.find((r) => r.key === 'staff').id });
    expect(moved.status).toBe(200);
    const sent = await notifyMany(tenantId, people.map((u) => u._id), { type: 'leave.request', title: 'Leave to decide', needs: 'leave.approve' });
    expect(sent.map((n) => String(n.userId))).not.toContain(String(hr.id));
    expect(sent.map((n) => String(n.userId))).toContain(String(org.user.id));
    // The same person given HR back is told again.
    await api.patch(`${V}/users/${hr.id}`).set(org.auth).send({ roleId: roles.find((r) => r.key === 'hr').id });
    expect((await notify(tenantId, hr.id, { type: 'leave.request', title: 'Leave to decide' }))?.type).toBe('leave.request');
  });

  it('takes a role edited a minute ago into account, and hides what the role no longer reads from the bell', async () => {
    const who = await addMember(org, 'sales_executive');
    expect(await notify(tenantId, who.id, { type: 'lead.followup', title: 'Follow up' })).toBeTruthy();
    expect((await bell(who)).items.map((x) => x.type)).toContain('lead.followup');
    const current = await effective(org, who);
    expect((await features(org, who, current.filter((p) => p !== 'leads.view'))).status).toBe(200);
    expect(await notify(tenantId, who.id, { type: 'lead.followup', title: 'Follow up again' })).toBeNull();
    // The one stored earlier is no longer shown or counted.
    const shown = await bell(who);
    expect(shown.items.map((x) => x.type)).not.toContain('lead.followup');
    expect(shown.unread).toBe(0);
    expect((await rowsOf(tenantId, who.id, 'lead.followup')).length).toBe(1);
    // Given back, it is shown again and told again.
    expect((await features(org, who, current)).status).toBe(200);
    expect((await bell(who)).items.map((x) => x.type)).toContain('lead.followup');
    expect(await notify(tenantId, who.id, { type: 'lead.followup', title: 'And again' })).toBeTruthy();
  });

  it('holds a notice of a branch to the people of that branch (and the roles that cover every branch)', async () => {
    const north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North Guard' })).body.data.id;
    const south = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South Guard' })).body.data.id;
    const inNorth = await addMember(org, 'technician', { branchId: north });
    const inSouth = await addMember(org, 'technician', { branchId: south });
    const nowhere = await addMember(org, 'technician');
    const notice = { type: 'service.status', title: 'A job moved', link: '/services/1', branchId: south };
    expect(await notify(tenantId, inNorth.id, notice)).toBeNull();
    expect((await judge(tenantId, [inNorth.id], notice)).get(String(inNorth.id)).reason).toBe('branch');
    expect(await notify(tenantId, inSouth.id, notice)).toBeTruthy();
    expect(await notify(tenantId, nowhere.id, notice)).toBeTruthy(); // no home branch: covers every branch, as branchAudience does
    expect(await notify(tenantId, org.user.id, notice)).toBeTruthy(); // the Super Admin covers every branch
    // notifyPerm picks the same people: holders in that branch only.
    const picked = await recipientsWithPerm({ tenantId }, 'services.view', { branchId: south });
    expect(picked.map((u) => String(u._id))).toContain(String(inSouth.id));
    expect(picked.map((u) => String(u._id))).not.toContain(String(inNorth.id));
  });

  it('holds a notice about someone\'s record to the roles that cover that person', async () => {
    const boss = await addMember(org, 'technician');
    const report = await addMember(org, 'technician');
    const rival = await addMember(org, 'technician');
    expect((await api.patch(`${V}/users/${report.id}`).set(org.auth).send({ managerId: boss.id })).status).toBe(200);
    const notice = { type: 'service.status', title: 'A job moved', ownerId: report.id };
    expect(await notify(tenantId, report.id, notice)).toBeTruthy(); // their own
    expect(await notify(tenantId, rival.id, notice)).toBeNull(); // scope own: only its own records
    expect((await judge(tenantId, [rival.id], notice)).get(String(rival.id)).reason).toBe('owner');
    expect(await notify(tenantId, org.user.id, notice)).toBeTruthy(); // scope all
    expect(await notify(tenantId, finance.id, { ...notice, type: 'billing.credit_decision', ownerId: report.id })).toBeTruthy(); // finance: scope all
    // A role that covers a team covers the people who report to it.
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const teamRole = roles.find((r) => r.scope === 'team');
    if (teamRole) {
      const lead = await addMember(org, teamRole.key);
      await api.patch(`${V}/users/${report.id}`).set(org.auth).send({ managerId: lead.id });
      const perms = await effective(org, lead);
      if (perms.includes('services.view')) expect(await notify(tenantId, lead.id, notice)).toBeTruthy();
    }
  });

  it('takes the link off when that kind of login cannot open it, and keeps the text when the text is safe', async () => {
    // A staff login is never given a portal link, a partner login never a CRM link.
    const a = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look at this', body: 'Rule text', link: '/portal/money' });
    expect(a).toBeTruthy();
    expect(a.link).toBeUndefined();
    expect((await rowsOf(tenantId, sales.id, 'mango.rule'))[0].link).toBeUndefined();
    const b = await notify(tenantId, partnerLogin.id, { type: 'portal.rule', title: 'Look at this', body: 'Rule text', link: '/leads/123' });
    expect(b).toBeTruthy();
    expect(b.link).toBeUndefined();
    // An address elsewhere is never a link.
    const c = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look', link: 'https://evil.example/x' });
    expect(c.link).toBeUndefined();
    const c2 = await notify(tenantId, sales.id, { type: 'mango.rule', title: 'Look', link: '//evil.example/x' });
    expect(c2.link).toBeUndefined();
    // A page the login may not open: the link goes, the text stays (a birthday wish names nothing private).
    expect(await effective(org, staff)).not.toContain('leads.view');
    const d = await notify(tenantId, staff.id, { type: 'birthday.today', title: 'It is someone\'s birthday', link: '/leads/1' });
    expect(d).toBeTruthy();
    expect(d.link).toBeUndefined();
    // ...and the same notice with a page it may open keeps its link.
    const e = await notify(tenantId, staff.id, { type: 'holiday.wish', title: 'Happy holidays', link: '/holidays' });
    expect(e.link).toBe('/holidays');
    // A type whose text is only for those who may open the page sends nothing otherwise: a partner login with a role that lacks money.
    expect((await judge(tenantId, [partnerLogin.id], { type: 'portal.payment', link: '/portal/money' })).get(String(partnerLogin.id)).ok).toBe(true);
    const sharedNoLink = await judge(tenantId, [org.user.id], { type: 'partner', link: '/portal/buying' });
    expect(sharedNoLink.get(String(org.user.id)).reason).toBe('link'); // a type for both kinds never sends a link of the other kind
  });

  it('fails safe for a type it does not know: the named staff login only, and it says so in the log', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const n = await notify(tenantId, tech.id, { type: 'zzz.never_registered', title: 'Unknown', link: '/services/1' });
    expect(n).toBeTruthy();
    expect(warn.mock.calls.some(([o]) => o?.type === 'zzz.never_registered')).toBe(true);
    expect(await notify(tenantId, partnerLogin.id, { type: 'zzz.never_registered', title: 'Unknown' })).toBeNull();
    // An unknown HR type is HR's alone.
    expect(await notify(tenantId, tech.id, { type: 'hrms.zzz.never_registered', title: 'HR thing' })).toBeNull();
    expect(await notify(tenantId, hr.id, { type: 'hrms.zzz.never_registered', title: 'HR thing' })).toBeTruthy();
    warn.mockRestore();
  });

  it('sends nothing at all for a refused notice: no row, no live event, no push', async () => {
    const live = vi.spyOn(socket, 'emitToUser');
    const before = stored.length;
    const who = await addMember(org, 'staff');
    expect(await notify(tenantId, who.id, { type: 'leave.request', title: 'Not for you' })).toBeNull(); // needs leave.approve
    expect(await notify(tenantId, partnerLogin.id, { type: 'lead.assigned', title: 'Not for you' })).toBeNull();
    expect(stored.length).toBe(before);
    expect(live.mock.calls.filter(([id]) => String(id) === String(who.id) || String(id) === String(partnerLogin.id))).toEqual([]);
    expect((await rowsOf(tenantId, who.id)).length).toBe(0);
    live.mockRestore();
  });

  it('applies the HR rule: HR and the Super Admin get the administrative notices, an employee only news, invitations and their own tickets', async () => {
    const admin$ = { type: 'hrms.exit.new', title: 'Resignation', link: '/hrms/exits?exit=1' };
    expect(await notify(tenantId, hr.id, admin$)).toBeTruthy();
    expect(await notify(tenantId, org.user.id, admin$)).toBeTruthy();
    for (const person of [finance, sales, tech, staff]) expect(await notify(tenantId, person.id, admin$), person.email).toBeNull();
    expect(await notify(tenantId, partnerLogin.id, admin$)).toBeNull();
    for (const type of ['hrms.settlement.approval', 'hrms.grievance.new', 'hrms.asset.return']) {
      expect(await notify(tenantId, staff.id, { type, title: 'x' }), type).toBeNull();
      expect(await notify(tenantId, hr.id, { type, title: 'x' }), type).toBeTruthy();
    }
    // An employee is told news, an invitation and the updates of their own ticket.
    for (const [type, link] of [['hrms.announcement', '/hrms/updates?post=1'], ['hrms.event.invite', '/hrms/events?event=1'], ['hrms.grievance.reply', '/hrms/feedback?ticket=1']]) {
      const n = await notify(tenantId, staff.id, { type, title: 'x', link });
      expect(n?.link, type).toBe(link);
      expect(await notify(tenantId, partnerLogin.id, { type, title: 'x', link }), type).toBeNull();
    }
    // Giving a role the HR power by hand does not make it HR: the power is kept to HR and the Super Admin.
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const sm = roles.find((r) => r.key === 'sales_executive');
    expect((await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: sm.id, permissions: [...sm.permissions, 'hrms.manage'] }] })).status).toBe(200);
    expect(await effective(org, sales)).not.toContain('hrms.manage');
    expect(await notify(tenantId, sales.id, admin$)).toBeNull();
    expect(await notify(tenantId, sales.id, { type: 'hrms.settlement.paid', title: 'x' })).toBeNull();
  });

  it('sends Old Data notices to Finance, the Super Admin and the person who uploaded', async () => {
    const received = { type: 'olddata.received', title: '2 file(s) of old data were uploaded', link: '/old-data' };
    expect(await notify(tenantId, finance.id, received)).toBeTruthy();
    expect(await notify(tenantId, org.user.id, received)).toBeTruthy();
    for (const person of [sales, tech, staff, hr]) expect(await notify(tenantId, person.id, received), person.email).toBeNull();
    expect(await notify(tenantId, partnerLogin.id, received)).toBeNull();
    // The uploader (any staff login, olddata.upload) hears what was done with it; a partner never.
    const handled = { type: 'olddata.handled', title: 'Your upload was filed', link: '/old-data' };
    expect(await notify(tenantId, sales.id, handled)).toBeTruthy();
    expect(await notify(tenantId, partnerLogin.id, handled)).toBeNull();
  });

  it('picks "everyone who holds a permission" one way, for the company, a branch and a partner', async () => {
    const holders = await recipientsWithPerm({ tenantId }, 'payroll.manage');
    const ids = holders.map((u) => String(u._id));
    expect(ids).toEqual(expect.arrayContaining([String(org.user.id), String(hr.id), String(finance.id)]));
    expect(ids).not.toContain(String(sales.id));
    expect(ids).not.toContain(String(partnerLogin.id));
    // By tenant id as well, with exclusions and a limit.
    const byTenant = await recipientsWithPerm(tenantId, 'payroll.manage', { exclude: [hr.id, null] });
    expect(byTenant.map((u) => String(u._id))).not.toContain(String(hr.id));
    expect((await recipientsWithPerm({ tenantId }, 'payroll.manage', { limit: 1 })).length).toBe(1);
    expect(holders.every((u) => u.name)).toBe(true);
    // usersWithPerm (service operations) is the same helper.
    expect((await usersWithPerm({ tenantId }, 'payroll.manage')).map((u) => String(u._id)).sort()).toEqual(ids.slice().sort());
    // A switched-off holder is not picked.
    const off = await addMember(org, 'finance');
    await api.patch(`${V}/users/${off.id}`).set(org.auth).send({ status: 'disabled' });
    expect((await recipientsWithPerm({ tenantId }, 'payroll.manage')).map((u) => String(u._id))).not.toContain(String(off.id));
    // Another company's people never.
    expect((await recipientsWithPerm({ tenantId: other.user.tenantId }, 'payroll.manage')).map((u) => String(u._id))).not.toContain(String(hr.id));
    // Portal logins by the portal permission of their role: the business administrator holds all of them.
    const portal = await recipientsWithPerm({ tenantId }, 'orders.view', { audience: 'partner' });
    expect(portal.map((u) => String(u._id))).toEqual([String(partnerLogin.id)]);
    expect(await recipientsWithPerm({ tenantId }, 'orders.view', { audience: 'partner', partnerId: (await TradePartner.findOne({ tenantId, vendorId: vendor.id }).lean())._id })).toHaveLength(1);
    // notifyPerm tells exactly those, and records the permission it picked them by.
    const told = await notifyPerm({ tenantId, userId: org.user.id }, 'payroll.manage', { type: 'advance.given', title: 'Advance', link: '/payroll' }, { exclude: [org.user.id] });
    expect(told.map((n) => String(n.userId)).sort()).toEqual(ids.filter((id) => id !== String(org.user.id)).sort());
  });

  it('forgets the phones and browsers of an account that is switched off, and sends nothing to them', async () => {
    const who = await addMember(org, 'technician');
    await PushDevice.create({ tenantId, userId: who.id, token: `token-${Date.now()}-${'x'.repeat(30)}` });
    await PushSubscription.create({ tenantId, userId: who.id, endpoint: `https://push.example/${Date.now()}`, keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(12) } });
    expect(await PushDevice.countDocuments({ tenantId, userId: who.id })).toBe(1);
    expect((await api.patch(`${V}/users/${who.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    await vi.waitFor(async () => {
      expect(await PushDevice.countDocuments({ tenantId, userId: who.id }).setOptions(X)).toBe(0);
      expect(await PushSubscription.countDocuments({ tenantId, userId: who.id }).setOptions(X)).toBe(0);
    });
    // A push to the account directly (the test button) is refused as well.
    expect(await pushToUser(tenantId, who.id, { title: 'x' })).toMatchObject({ sent: 0 });
    expect(await nativePushToUser(tenantId, who.id, { title: 'x' })).toMatchObject({ sent: 0 });
  });

  it('sends nothing to a partner whose access was switched off', async () => {
    const v2 = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Guard Vendor Two', phone: '9840077002' })).body.data;
    const p2 = await portalLogin(org, v2.id, 'Guard Vendor Two Person');
    expect(await notify(tenantId, p2.id, { type: 'portal.order', title: 'Order', link: '/portal/orders/1' })).toBeTruthy();
    expect((await api.patch(`${V}/partners/vendor/${v2.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    expect(await notify(tenantId, p2.id, { type: 'portal.order', title: 'Order', link: '/portal/orders/1' })).toBeNull();
    expect(await TradePartner.countDocuments({ tenantId, status: 'disabled' })).toBeGreaterThan(0);
  });

  it('tells a partner\'s people by the role they have inside the partner: the administrator all of it, a role only its own areas', async () => {
    const v3 = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Guard Vendor Three', phone: '9840077003' })).body.data;
    const admin3 = await portalLogin(org, v3.id, 'Guard Vendor Three Boss');
    const clerk = await portalLogin(org, v3.id, 'Guard Vendor Three Clerk');
    const partner = await TradePartner.findOne({ tenantId, vendorId: v3.id }).lean();
    const role = await PartnerRole.create({ tenantId, partnerId: partner._id, key: 'orders_only', name: 'Orders only', permissions: ['orders.view'] });
    await User.updateOne({ tenantId, _id: clerk.id }, { $set: { partnerRoleId: role._id } }).setOptions({ withPartners: true });
    const pay = { type: 'portal.payment', title: 'A payment', link: '/portal/money' };
    expect(await notify(tenantId, admin3.id, pay)).toBeTruthy();
    expect(await notify(tenantId, clerk.id, pay)).toBeNull(); // money.view is not in its role
    expect((await judge(tenantId, [clerk.id], pay)).get(String(clerk.id)).reason).toBe('permission'); // the type itself names money.view, which its role lacks
    // A strict type that names nothing of its own is still for those who may open its page.
    expect((await judge(tenantId, [clerk.id], { ...pay, partnerNeeds: [] })).get(String(clerk.id)).reason).toBe('link');
    expect(await notify(tenantId, clerk.id, { type: 'portal.order', title: 'An order', link: '/portal/orders/1' })).toBeTruthy();
    // The same people, picked by the permission.
    const moneyPeople = (await recipientsWithPerm({ tenantId }, 'money.view', { audience: 'partner', partnerId: partner._id })).map((u) => String(u._id));
    expect(moneyPeople).toEqual([String(admin3.id)]);
    const orderPeople = (await recipientsWithPerm({ tenantId }, 'orders.view', { audience: 'partner', partnerId: partner._id })).map((u) => String(u._id)).sort();
    expect(orderPeople).toEqual([String(admin3.id), String(clerk.id)].sort());
    // One partner's people are never another's.
    const others = (await recipientsWithPerm({ tenantId }, 'orders.view', { audience: 'partner', partnerId: (await TradePartner.findOne({ tenantId, vendorId: vendor.id }).lean())._id })).map((u) => String(u._id));
    expect(others).toEqual([String(partnerLogin.id)]);
  });

  it('counts, lists and reads per login, for staff and partners alike', async () => {
    const one = await addMember(org, 'technician');
    const two = await addMember(org, 'technician');
    await notify(tenantId, one.id, { type: 'service.assigned', title: 'Job 1', link: '/services/1' });
    await notify(tenantId, one.id, { type: 'service.assigned', title: 'Job 2', link: '/services/2' });
    await notify(tenantId, two.id, { type: 'service.assigned', title: 'Job 3', link: '/services/3' });
    expect((await bell(one)).unread).toBe(2);
    expect((await bell(two)).unread).toBe(1);
    const firstOfOne = (await bell(one)).items[0];
    await api.post(`${V}/notifications/${firstOfOne.id}/read`).set(two.auth); // someone else's id
    expect((await bell(one)).unread).toBe(2);
    await api.post(`${V}/notifications/${firstOfOne.id}/read`).set(one.auth);
    expect((await bell(one)).unread).toBe(1);
    expect((await bell(two)).unread).toBe(1);
    // The partner's bell holds only what is for it.
    const mine = await bell(partnerLogin);
    expect(mine.items.every((x) => x.type.startsWith('portal.') || x.type === 'partner')).toBe(true);
    expect(mine.items.length).toBeGreaterThan(0);
  });
});

/** A socket.io client over a plain WebSocket: the wire protocol is small (engine.io 4, socket.io 5), and the backend has no client. */
function connectRaw(port, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    const client = { ws, events: [], closed: false, close: () => ws.close() };
    const timer = setTimeout(() => reject(new Error('socket did not connect')), 8000);
    ws.onmessage = (m) => {
      const d = String(m.data);
      if (d[0] === '0') ws.send(`40${JSON.stringify({ token })}`);
      else if (d === '2') ws.send('3');
      else if (d.startsWith('40')) { clearTimeout(timer); resolve(client); }
      else if (d.startsWith('44')) { clearTimeout(timer); reject(new Error(`refused ${d}`)); }
      else if (d.startsWith('42')) client.events.push(JSON.parse(d.slice(2)));
    };
    ws.onclose = () => { client.closed = true; };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('socket error')); };
  });
}

describe('live events: who hears what, and open sockets follow the login', () => {
  let server, io, port, org, other, tenantId, hr, sales, staff, vendor, partnerLogin, clients;

  // A socket is also in a room named after its own id: only the rooms of the login are of interest.
  const roomsOf = async (userId) => [...((await io.in(`u:${userId}`).fetchSockets())[0]?.rooms || [])].filter((r) => /^[utap]:/.test(r)).sort();
  const heard = (client, entity) => client.events.filter(([name, payload]) => name === 'changed' && payload?.entity === entity).length;
  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    server = http.createServer(app);
    io = initSocket(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    org = await newOrg('Rooms');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    other = await newOrg('Rooms Other');
    hr = await addMember(org, 'hr');
    sales = await addMember(org, 'sales_executive');
    staff = await addMember(org, 'staff');
    vendor = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Rooms Vendor', phone: '9840078001' })).body.data;
    partnerLogin = await portalLogin(org, vendor.id, 'Rooms Vendor Person');
    clients = {
      admin: await connectRaw(port, org.token),
      hr: await connectRaw(port, hr.token),
      sales: await connectRaw(port, sales.token),
      staff: await connectRaw(port, staff.token),
      vendor: await connectRaw(port, partnerLogin.token),
      other: await connectRaw(port, other.token),
    };
  });

  afterAll(async () => {
    for (const c of Object.values(clients || {})) c.close();
    await io?.close();
  });

  it('puts a staff login in the rooms of what it may read, and a partner login in its own room alone', async () => {
    const adminRooms = await roomsOf(org.user.id);
    expect(adminRooms).toEqual(expect.arrayContaining([`u:${org.user.id}`, `t:${tenantId}`, `a:${tenantId}`, `p:${tenantId}:billing.view`, `p:${tenantId}:payroll.manage`, `p:${tenantId}:hrms.manage`, `p:${tenantId}:leads.view`]));
    const salesRooms = await roomsOf(sales.id);
    expect(salesRooms).toEqual(expect.arrayContaining([`u:${sales.id}`, `t:${tenantId}`, `p:${tenantId}:leads.view`, `p:${tenantId}:billing.view`, `p:${tenantId}:customers.view`]));
    for (const not of ['a:', 'p:payroll.manage', 'p:hrms.manage', 'p:payments.verify', 'p:services.view']) expect(salesRooms.some((r) => r.includes(not.replace('p:', `p:${tenantId}:`).replace('a:', `a:${tenantId}`))), not).toBe(false);
    const staffRooms = await roomsOf(staff.id);
    expect(staffRooms).toContain(`p:${tenantId}:hrms.self`);
    expect(staffRooms).not.toContain(`p:${tenantId}:leads.view`);
    expect(staffRooms).not.toContain(`p:${tenantId}:billing.view`);
    expect(await roomsOf(partnerLogin.id)).toEqual([`u:${partnerLogin.id}`]);
    expect((await roomsOf(hr.id))).toEqual(expect.arrayContaining([`p:${tenantId}:payroll.manage`, `p:${tenantId}:hrms.manage`]));
    // The rooms the function says, for a context.
    expect(roomsFor({ tradePartnerId: 'x', tenantId, permissions: new Set(['billing.view']) })).toEqual([]);
  });

  it('sends a change of a module only to the logins that may read it', async () => {
    emitToTenant(tenantId, 'changed', { entity: 'lead' });
    emitToTenant(tenantId, 'changed', { entity: 'payroll' });
    emitToTenant(tenantId, 'changed', { entity: 'hrms' });
    emitToTenant(tenantId, 'changed', { entity: 'billing' });
    emitToTenant(tenantId, 'changed', { entity: 'people' }); // a plain list every staff login reads
    await settle();
    expect(heard(clients.admin, 'lead')).toBe(1);
    expect(heard(clients.sales, 'lead')).toBe(1);
    expect(heard(clients.staff, 'lead')).toBe(0);
    expect(heard(clients.vendor, 'lead')).toBe(0);
    expect(heard(clients.other, 'lead')).toBe(0);
    expect(heard(clients.hr, 'payroll')).toBe(1);
    expect(heard(clients.admin, 'payroll')).toBe(1);
    expect(heard(clients.sales, 'payroll')).toBe(0);
    expect(heard(clients.staff, 'payroll')).toBe(0);
    expect(heard(clients.staff, 'hrms')).toBe(1); // news and invitations: every employee (hrms.self)
    expect(heard(clients.vendor, 'hrms')).toBe(0);
    expect(heard(clients.staff, 'billing')).toBe(0);
    expect(heard(clients.hr, 'billing')).toBe(0);
    expect(heard(clients.sales, 'billing')).toBe(1);
    for (const who of ['admin', 'hr', 'sales', 'staff']) expect(heard(clients[who], 'people'), who).toBe(1);
    expect(heard(clients.vendor, 'people')).toBe(0);
    expect(heard(clients.other, 'people')).toBe(0);
    // A login that holds several permissions of one module hears a change once, not once per permission.
    expect(heard(clients.admin, 'billing')).toBe(1);
  });

  it('emits to a permission directly', async () => {
    const before = heard(clients.hr, 'probe');
    emitToPerm(tenantId, 'payroll.manage', 'changed', { entity: 'probe' });
    emitToPerm(other.user.tenantId, 'payroll.manage', 'changed', { entity: 'probe' });
    await settle();
    expect(heard(clients.hr, 'probe')).toBe(before + 1);
    expect(heard(clients.sales, 'probe')).toBe(0);
    expect(heard(clients.other, 'probe')).toBe(1); // its own company's, only
  });

  it('delivers a notification to the login it is for, on its own room', async () => {
    const n = await notify(tenantId, sales.id, { type: 'lead.assigned', title: 'Live lead', link: '/leads/1' });
    await settle();
    const got = (client) => client.events.filter(([name, p]) => name === 'notification' && p?.id === String(n._id)).length;
    expect(got(clients.sales)).toBe(1);
    for (const who of ['admin', 'hr', 'staff', 'vendor', 'other']) expect(got(clients[who]), who).toBe(0);
    expect(await notify(tenantId, staff.id, { type: 'lead.assigned', title: 'Refused live' })).toBeNull();
    await settle();
    expect(clients.staff.events.filter(([name]) => name === 'notification')).toEqual([]);
  });

  it('moves an open socket to the rooms its login now has when its features change, with no reconnect', async () => {
    const room = `p:${tenantId}:payroll.manage`;
    expect(await roomsOf(sales.id)).not.toContain(room);
    const base = await effective(org, sales);
    expect((await features(org, sales, [...base, 'payroll.manage'])).status).toBe(200);
    await vi.waitFor(async () => expect(await roomsOf(sales.id)).toContain(room));
    emitToTenant(tenantId, 'changed', { entity: 'payroll' });
    await settle();
    expect(heard(clients.sales, 'payroll')).toBe(1);
    expect((await features(org, sales, base)).status).toBe(200);
    await vi.waitFor(async () => expect(await roomsOf(sales.id)).not.toContain(room));
    emitToTenant(tenantId, 'changed', { entity: 'payroll' });
    await settle();
    expect(heard(clients.sales, 'payroll')).toBe(1);
  });

  it('moves every open socket of a role when the role changes', async () => {
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const role = roles.find((r) => r.key === 'staff');
    const room = `p:${tenantId}:calls.view`;
    expect(await roomsOf(staff.id)).not.toContain(room);
    expect((await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: role.id, permissions: [...role.permissions, 'calls.view'] }], applyToExisting: true })).status).toBe(200);
    await vi.waitFor(async () => expect(await roomsOf(staff.id)).toContain(room));
    expect((await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: role.id, permissions: role.permissions }], applyToExisting: true })).status).toBe(200);
    await vi.waitFor(async () => expect(await roomsOf(staff.id)).not.toContain(room));
  });

  it('moves a login to the rooms of its new role when it is given another role', async () => {
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const room = `p:${tenantId}:hrms.manage`;
    expect(await roomsOf(sales.id)).not.toContain(room);
    expect((await api.patch(`${V}/users/${sales.id}`).set(org.auth).send({ roleId: roles.find((r) => r.key === 'hr').id })).status).toBe(200);
    await vi.waitFor(async () => expect(await roomsOf(sales.id)).toContain(room));
    expect((await api.patch(`${V}/users/${sales.id}`).set(org.auth).send({ roleId: roles.find((r) => r.key === 'sales_executive').id })).status).toBe(200);
    await vi.waitFor(async () => expect(await roomsOf(sales.id)).not.toContain(room));
  });

  it('closes the sockets of a login that is switched off, and of a partner that is switched off', async () => {
    expect(clients.staff.closed).toBe(false);
    expect((await api.patch(`${V}/users/${staff.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    await vi.waitFor(() => expect(clients.staff.closed).toBe(true));
    expect(await roomsOf(staff.id)).toEqual([]);
    expect(clients.vendor.closed).toBe(false);
    expect((await api.patch(`${V}/partners/vendor/${vendor.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    await vi.waitFor(() => expect(clients.vendor.closed).toBe(true));
  });

  it('refuses a socket for an account that cannot sign in', async () => {
    await expect(connectRaw(port, 'not-a-token')).rejects.toThrow(/refused/);
    await expect(connectRaw(port, staff.token)).rejects.toThrow(/refused/); // switched off above
  });

  it('closes every socket of a login when all its sessions are ended', async () => {
    expect(clients.hr.closed).toBe(false);
    expect((await api.post(`${V}/auth/logout-all`).set(hr.auth)).status).toBe(200);
    await vi.waitFor(() => expect(clients.hr.closed).toBe(true));
  });

  it('cleans up: nothing of these tests is left connected', async () => {
    const rest = await io.fetchSockets();
    expect(rest.every((s) => [String(org.user.id), String(other.user.id), String(sales.id)].includes(String(s.data.ctx.userId)))).toBe(true);
    expect(await User.countDocuments({ tenantId }).setOptions(X)).toBeGreaterThan(0);
  });
});
