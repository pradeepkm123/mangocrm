import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Role, User } from '../src/models/index.js';
import { ACCESS_ACTIONS, auditStatus, selfCtx, insideLock } from '../src/services/access-audit.js';
import { PARTNER_ROLE, roleMayHold } from '../src/config/permissions.js';

useTestApp();

/**
 * Closing round, item A9: every way a person comes to hold (or stops holding) the HR rights is on record, as the SAME private entry
 * (`hrms.access.*`, written by services/access-audit.js only): creating the account, an invitation accepted, a password set for an invited
 * account, a change of the person's role, of the role itself, of the person's own features, switching off or on, removal, and the
 * partner logins (which can never hold them). One row per change, the same shape, no name in it.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
let n = 0;
const mail = (name) => `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}.${(n += 1)}@example.com`;
const tokenOf = (link) => new URL(link).searchParams.get('token');

let org, tenantId, admin, hrRole, staffRole, roles;
const rows = (extra = {}) => AuditLog.find({ tenantId, action: /^hrms\.access\./, ...extra }).sort({ createdAt: 1, _id: 1 }).setOptions(X).lean();
const since = async (count) => (await rows()).slice(count);
const total = async () => (await rows()).length;
const accept = (link, password = 'Passw0rd!') => api.post(`${V}/auth/accept-invite`).send({ token: tokenOf(link), password });
/** A person made by the Super Admin without a password: an invitation. */
const invite = async (roleId, name = 'Invitee') => {
  const email = mail(name);
  const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId }), 201);
  return { id: made.user.id, email, link: made.devInviteLink };
};

beforeAll(async () => {
  org = await newOrg('AccessPaths');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  roles = ok(await api.get(`${V}/roles`).set(org.auth)).roles;
  hrRole = roles.find((r) => r.key === 'hr').id;
  staffRole = roles.find((r) => r.key === 'staff').id;
}, 120000);

describe('an invited person of the HR lock', () => {
  it('is recorded when made (as before) and again when the invitation is accepted: one row each, naming the person and how', async () => {
    const start = await total();
    const p = await invite(hrRole, 'Invited HR');
    expect(p.link).toBeTruthy();
    const made = await since(start);
    expect(made.map((r) => r.action)).toEqual([ACCESS_ACTIONS.assign]);
    const res = await accept(p.link);
    expect(res.status).toBe(200);
    expect(res.body.data.user.id || res.body.data.user._id).toBeTruthy();
    const after = await since(start);
    expect(after.map((r) => r.action)).toEqual([ACCESS_ACTIONS.assign, ACCESS_ACTIONS.status]);
    const row = after[1];
    expect(String(row.entityId)).toBe(p.id);
    expect(String(row.userId)).toBe(p.id); // it was the person who did it
    expect(row.entity).toBe('User');
    expect(row.changes).toEqual({ status: 'active', via: 'invite' });
    // The person now holds the rights the row is about.
    const me = ok(await api.get(`${V}/auth/me`).set(bearer(res.body.data.accessToken)));
    expect(JSON.stringify(me)).toContain('hrms.manage');
    // Private: the audit viewer of someone who is not HR does not list it, HR's own history does.
    const auditor = await addMember(org, 'sales_executive');
    const base = ok(await api.get(`${V}/users/${auditor.id}/features`).set(org.auth));
    ok(await api.put(`${V}/users/${auditor.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'audit.view'] }));
    expect(JSON.stringify(ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(auditor.auth)))).not.toMatch(/hrms\.access/);
  });

  it('a Super Admin who is invited is recorded too; an ordinary employee is not', async () => {
    const start = await total();
    const plain = await invite(staffRole, 'Invited Plain');
    expect((await accept(plain.link)).status).toBe(200);
    expect(await since(start)).toEqual([]);
    const boss = await invite(roles.find((r) => r.key === 'tenant_admin').id, 'Invited Boss');
    expect((await accept(boss.link)).status).toBe(200);
    expect((await since(start)).map((r) => r.action)).toEqual([ACCESS_ACTIONS.assign, ACCESS_ACTIONS.status]);
  });

  it('a company role that works like HR is inside the lock: its invited person is recorded on acceptance', async () => {
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Recruitment Desk', worksLike: 'hr' }), 201);
    const p = await invite(role.id, 'Invited Like HR');
    const start = await total();
    expect((await accept(p.link)).status).toBe(200);
    const made = await since(start);
    expect(made.map((r) => r.action)).toEqual([ACCESS_ACTIONS.status]);
    expect(made[0].changes).toEqual({ status: 'active', via: 'invite' });
  });

  it('a person switched off after being invited is not switched on by the old link, and nothing is recorded', async () => {
    const p = await invite(hrRole, 'Invited then off');
    ok(await api.patch(`${V}/users/${p.id}`).set(org.auth).send({ status: 'disabled' }));
    const start = await total();
    const res = await accept(p.link);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/invalid or has expired/);
    expect((await User.findById(p.id).setOptions(X).lean()).status).toBe('disabled');
    expect(await since(start)).toEqual([]);
    expect((await api.post(`${V}/auth/login`).send({ email: p.email, password: 'Passw0rd!' })).status).not.toBe(200);
  });

  it('the same link cannot be used twice, and the second try records nothing', async () => {
    const p = await invite(hrRole, 'Invited twice');
    expect((await accept(p.link)).status).toBe(200);
    const start = await total();
    expect((await accept(p.link)).status).toBe(400);
    expect(await since(start)).toEqual([]);
  });
});

describe('a password set by the Super Admin for an invited account', () => {
  it('switches the account on, so it is recorded for an HR person and only once', async () => {
    const p = await invite(hrRole, 'Reset HR');
    const start = await total();
    ok(await api.post(`${V}/users/${p.id}/reset-password`).set(org.auth).send());
    const made = await since(start);
    expect(made.map((r) => r.action)).toEqual([ACCESS_ACTIONS.status]);
    expect(String(made[0].entityId)).toBe(p.id);
    expect(String(made[0].userId)).toBe(admin.id);
    expect(made[0].changes).toEqual({ status: 'active', via: 'password_reset' });
    // Already active: a second reset changes nothing about who holds the rights.
    ok(await api.post(`${V}/users/${p.id}/reset-password`).set(org.auth).send());
    expect(await since(start)).toHaveLength(1);
  });

  it('an ordinary employee is not recorded', async () => {
    const p = await invite(staffRole, 'Reset Plain');
    const start = await total();
    ok(await api.post(`${V}/users/${p.id}/reset-password`).set(org.auth).send());
    expect(await since(start)).toEqual([]);
  });
});

describe('the other ways in, one row each and the same kind of row', () => {
  it('a role change, a role edit, a person’s features, switching off and on, and removal', async () => {
    const start = await total();
    const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Path Person', email: mail('pathperson'), roleId: staffRole, password: 'Passw0rd!' }), 201).user;
    expect(await since(start)).toEqual([]); // an ordinary employee
    // 1. made HR by changing the role
    ok(await api.patch(`${V}/users/${made.id}`).set(org.auth).send({ roleId: hrRole }));
    // 2. switched off, on, and removed
    ok(await api.patch(`${V}/users/${made.id}`).set(org.auth).send({ status: 'disabled' }));
    ok(await api.patch(`${V}/users/${made.id}`).set(org.auth).send({ status: 'active' }));
    // 3. own features while inside the lock
    const base = ok(await api.get(`${V}/users/${made.id}/features`).set(org.auth));
    ok(await api.put(`${V}/users/${made.id}/features`).set(org.auth).send({ permissions: base.effective.filter((p) => p !== 'attendance.manage') }));
    expect((await api.delete(`${V}/users/${made.id}`).set(org.auth)).status).toBe(204);
    // 4. a role edit that hands out the HR rights to a role that did not have them
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Side Desk', worksLike: 'staff', permissions: ['hrms.self'] }), 201);
    ok(await api.put(`${V}/roles/${role.id}`).set(org.auth).send({ name: 'Side Desk', scope: role.scope, permissions: [...role.permissions, 'hrms.manage'] }));
    const made2 = await since(start);
    // One row for each of the five changes to the person, in order; then the rows of the role that was made and handed hrms.self.
    expect(made2.slice(0, 5).map((r) => r.action)).toEqual([ACCESS_ACTIONS.assign, ACCESS_ACTIONS.status, ACCESS_ACTIONS.status, ACCESS_ACTIONS.grant, ACCESS_ACTIONS.status]);
    expect(made2.slice(0, 5).map((r) => r.changes.to || r.changes.status || (r.changes.insideLock ? 'grant' : ''))).toEqual([hrRole, 'disabled', 'active', 'grant', 'removed']);
    expect(made2.slice(5).map((r) => r.action).every((a) => a === ACCESS_ACTIONS.role)).toBe(true);
    expect(made2.slice(5).length).toBeGreaterThanOrEqual(1);
  });

  it('every row is of one shape: a known action, a user or a role, ids and words of the system, never a name or a reason', async () => {
    const all = await rows();
    expect(all.length).toBeGreaterThan(8);
    const summaries = new Set(all.map((r) => r.summary));
    for (const r of all) {
      expect(Object.values(ACCESS_ACTIONS), r.action).toContain(r.action);
      expect(['User', 'Role'], r.action).toContain(r.entity);
      expect(r.entityId, r.action).toBeTruthy();
      expect(r.userId, r.action).toBeTruthy();
    }
    // A small set of fixed sentences: nothing typed by a person can be in them.
    expect(summaries.size).toBeLessThanOrEqual(6);
    for (const s of summaries) expect(s).toMatch(/^(Changed|Looked at) /);
    const text = JSON.stringify(all.map((r) => [r.summary, r.changes]));
    expect(text).not.toMatch(/Invited|Reset|Path Person|Recruitment|Side Desk|@example\.com/);
  });

  it('only access-audit.js writes them: no other module builds an hrms.access entry', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) walk(p);
        else if (f.name.endsWith('.js') && !['access-audit.js', 'access.js'].includes(f.name)) {
          const code = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
          if (/['"`]hrms\.access\./.test(code) || /\baudit\([^)]*ACCESS_ACTIONS/.test(code)) offenders.push(path.relative(SRC, p));
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });

  it('auditStatus and selfCtx: the shared function is silent for a person outside the lock and writes one row inside it', async () => {
    const start = await total();
    const plain = await User.findOne({ tenantId, roleId: staffRole }).setOptions(X);
    await auditStatus(selfCtx(plain, { ip: '10.0.0.1' }), plain, 'active', { via: 'invite' });
    expect(await since(start)).toEqual([]);
    const boss = await User.findById(admin.id).setOptions(X);
    await auditStatus(selfCtx(boss, { ip: '10.0.0.1' }), boss, 'active', { via: 'invite' });
    const made = await since(start);
    expect(made).toHaveLength(1);
    expect(made[0].ip).toBe('10.0.0.1');
    expect(String(made[0].userId)).toBe(admin.id);
    expect(selfCtx(boss)).toMatchObject({ tenantId: boss.tenantId, userId: boss._id, userName: boss.name });
  });
});

describe('partner logins can never be inside the lock, and nothing of the lock is written for them', () => {
  let dist, dealerLogin, D;
  beforeAll(async () => {
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const cd = await customer('Lock Distributor', '9840094001');
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    const add = ok(await api.post(`${V}/partners/network/${dist.id}/logins`).set(org.auth).send({ name: 'Lock Owner', email: mail('lockowner') }), 201);
    dealerLogin = add;
  });

  it('a login the company gives, and its acceptance, record nothing; its team members neither', async () => {
    const start = await total();
    const add = ok(await api.post(`${V}/partners/network/${dist.id}/logins`).set(org.auth).send({ name: 'Second Owner', email: mail('secondowner') }), 201);
    const res = await accept(add.devInviteLink);
    expect(res.status).toBe(200);
    expect(await since(start)).toEqual([]);
    D = { id: add.login.id, auth: bearer(res.body.data.accessToken) };
    // Its administrator adds a person of the partner's own team, who accepts.
    const team = ok(await api.get(`${V}/portal/team`).set(D.auth));
    const sales = team.roles.find((r) => r.key === 'sales');
    const member = ok(await api.post(`${V}/portal/team`).set(D.auth).send({ name: 'Counter Clerk', email: mail('clerk'), roleId: sales.id }), 201);
    expect((await accept(member.devInviteLink)).status).toBe(200);
    expect(await since(start)).toEqual([]);
    // Every one of them holds the hidden partner role, which holds neither right, and reaches no HR route.
    const logins = await User.find({ tenantId, tradePartnerId: { $ne: null } }).setOptions({ ...X, withPartners: true }).lean();
    expect(logins.length).toBeGreaterThanOrEqual(3);
    for (const u of logins) expect(u.permGrants || []).toEqual([]);
    expect(dealerLogin.login.id).toBeTruthy();
    // The proof: the role every partner login is made with is outside the lock and can hold neither right, so no path of a partner login can be recorded.
    expect(insideLock({ key: PARTNER_ROLE })).toBe(false);
    expect(roleMayHold({ key: PARTNER_ROLE }, 'hrms.manage')).toBe(false);
    const held = (await Role.findOne({ tenantId, key: PARTNER_ROLE }).setOptions(X).lean()).permissions;
    expect(held.filter((p) => p.startsWith('hrms.'))).toEqual([]);
    for (const p of ['/hrms/overview', '/hrms/access', '/hrms/my/updates']) expect((await api.get(`${V}${p}`).set(D.auth)).status, p).toBe(403);
  });

  it('a partner login cannot be given the rights by a role change or a personal grant either (refused, nothing recorded)', async () => {
    const start = await total();
    const login = await User.findOne({ tenantId, email: new RegExp('^secondowner') }).setOptions({ ...X, withPartners: true }).lean();
    const grantTry = await api.put(`${V}/users/${login._id}/features`).set(org.auth).send({ permissions: ['hrms.manage', 'hrms.self'] });
    expect(grantTry.status).toBeGreaterThanOrEqual(400);
    const roleTry = await api.patch(`${V}/users/${login._id}`).set(org.auth).send({ roleId: hrRole });
    expect(roleTry.status).toBeGreaterThanOrEqual(400);
    const after = await User.findById(login._id).setOptions({ ...X, withPartners: true }).lean();
    expect(String(after.roleId)).toBe(String(login.roleId));
    expect(after.permGrants || []).toEqual([]);
    expect(await since(start)).toEqual([]);
  });
});

describe('there is no other way to make a login with a role', () => {
  it('no route imports people: the importing routes are for leads and billing, and none of them makes a user', async () => {
    const before = await User.countDocuments({ tenantId }).setOptions({ ...X, withPartners: true });
    const csv = 'name,phone\nAnu,9840095001\n';
    await api.post(`${V}/leads/import`).set(org.auth).attach('file', Buffer.from(csv), { filename: 'leads.csv', contentType: 'text/csv' });
    await api.post(`${V}/billing/import/customers/preview`).set(org.auth).send({ csv });
    expect(await User.countDocuments({ tenantId }).setOptions({ ...X, withPartners: true })).toBe(before);
  });
});
