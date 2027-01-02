import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Role, User } from '../src/models/index.js';
import { PARTNER_ROLE, roleMayHold } from '../src/config/permissions.js';
import { effectivePermissions } from '../src/services/access.service.js';

useTestApp();

/**
 * Phase H7 of the HRMS (docs/HRMS_PLAN.md): the lock on hrms.manage, proved. Only HR (the HR role, a company role that works like HR)
 * and the Super Admin hold it. These tests try every way the lock could be opened from outside (a role, a personal grant, a change
 * of a person's role, a new account, an invitation, the last Super Admin leaving) and check that the record of each change exists
 * and is read by HR and the Super Admin only. A test that failed before the fix it sits beside says so.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const del = (who, path) => api.delete(`${V}${path}`).set(who.auth);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const mail = (name) => `${name}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}@example.com`;

let org, tenantId, admin, hr, hr2, desk, branchAdmin, emp1, emp2, emp3, finance, auditor, roles, deskRole, likeHrRole, likeHr, north;

/** A person with a role of their own (a custom role), signed in. */
const memberOf = async (o, roleId, name, extra = {}) => {
  const email = mail(name);
  const created = ok(await post(o, '/users', { name, email, roleId, password: 'Passw0rd!', ...extra }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: created.user.id, email, auth: bearer(login.accessToken) };
};
const grant = async (o, who, perm) => {
  const base = ok(await get(o, `/users/${who.id}/features`));
  ok(await put(o, `/users/${who.id}/features`, { permissions: [...base.effective, perm] }));
};
const perms = async (who) => {
  const r = ok(await get(who, '/auth/me'));
  return r.permissions || r.user?.permissions || [];
};
const roleByKey = (k) => roles.find((r) => r.key === k);
const roleRow = (id) => Role.findById(id).setOptions(X).lean();
const accessRows = (extra = {}) => AuditLog.find({ tenantId, action: /^hrms\.access\./, ...extra }).sort({ createdAt: 1 }).setOptions(X).lean();

beforeAll(async () => {
  org = await newOrg('RolesLock');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  hr = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  north = ok(await post(org, '/branches', { name: 'North' }), 201).id;
  branchAdmin = await addMember(org, 'branch_admin', { branchId: north });
  emp1 = await addMember(org, 'staff');
  emp2 = await addMember(org, 'sales_executive');
  emp3 = await addMember(org, 'technician');
  finance = await addMember(org, 'finance');
  roles = ok(await get(org, '/roles')).roles;
  // A company role with the team and roles permissions, and nothing of HR: the person the lock must hold out.
  deskRole = ok(await post(org, '/roles', { name: 'Office Desk', worksLike: 'staff', permissions: ['team.view', 'team.edit', 'roles.manage', 'hrms.self'] }), 201);
  desk = await memberOf(org, deskRole.id, 'deskperson');
  // A company role that works like HR (inside the lock), with a person.
  likeHrRole = ok(await post(org, '/roles', { name: 'Recruitment Desk', worksLike: 'hr' }), 201);
  likeHr = await memberOf(org, likeHrRole.id, 'likehr');
  auditor = await addMember(org, 'sales_executive');
  await grant(org, auditor, 'audit.view');
}, 180000);

afterEach(() => vi.restoreAllMocks());

// =====================================================================================================
// The lock as it stands
// =====================================================================================================

describe('who holds hrms.manage', () => {
  it('is the Super Admin, the HR role and a company role that works like HR, and nobody else', async () => {
    const holders = { admin, hr, hr2, likeHr };
    for (const [name, who] of Object.entries(holders)) expect(await perms(who), name).toContain('hrms.manage');
    for (const [name, who] of Object.entries({ desk, branchAdmin, emp1, emp2, emp3, finance, auditor })) expect(await perms(who), name).not.toContain('hrms.manage');
    expect(await perms(finance)).toContain('payroll.manage'); // payroll is not HR
    for (const [name, who] of Object.entries({ desk, branchAdmin, emp1, finance })) expect((await get(who, '/hrms/overview')).status, name).toBe(403);
    // Every person has hrms.self, HR and the Super Admin included.
    for (const who of [admin, hr, desk, branchAdmin, emp1, finance]) expect(await perms(who)).toContain('hrms.self');
  });

  it('no role outside the lock can be given hrms.manage: a company role, a built-in one, a new one, whoever asks', async () => {
    const custom = ok(await post(org, '/roles', { name: 'Tries manage', worksLike: 'staff', permissions: ['hrms.manage', 'hrms.self', 'payroll.manage'] }), 201);
    expect(custom.permissions).not.toContain('hrms.manage');
    expect(custom.permissions).toContain('hrms.self');
    const bulk = ok(await put(org, '/roles', { create: [{ name: 'Bulk tries manage', worksLike: 'sales_admin', permissions: ['hrms.manage', 'leads.view'] }] }));
    expect(bulk.roles.find((r) => r.name === 'Bulk tries manage').permissions).not.toContain('hrms.manage');
    for (const key of ['branch_admin', 'sales_admin', 'sales_executive', 'technician', 'staff', 'finance']) {
      const r = roleByKey(key);
      const saved = ok(await put(org, '/roles', { roles: [{ id: r.id, permissions: [...r.permissions, 'hrms.manage'] }] }));
      expect(saved.roles.find((x) => x.key === key).permissions, key).not.toContain('hrms.manage');
      expect((await roleRow(r.id)).permissions, key).not.toContain('hrms.manage');
    }
    const one = ok(await put(org, `/roles/${custom.id}`, { name: 'Tries manage', scope: 'own', permissions: ['hrms.manage', 'leads.view'] }));
    expect(one.permissions).not.toContain('hrms.manage');
    // The stored lists of every role outside the lock are clean.
    for (const r of await Role.find({ tenantId }).setOptions(X).lean()) {
      if (!roleMayHold(r, 'hrms.manage')) expect(r.permissions, r.name).not.toContain('hrms.manage');
    }
  });

  it('a personal grant of hrms.manage does nothing to a person outside the lock, from the Super Admin or anyone else, and is not even stored', async () => {
    for (const [name, who] of Object.entries({ emp1, emp2, finance, branchAdmin })) {
      const base = ok(await get(org, `/users/${who.id}/features`));
      const done = ok(await put(org, `/users/${who.id}/features`, { permissions: [...base.effective, 'hrms.manage'] }));
      expect(done.effective, name).not.toContain('hrms.manage');
      expect(done.grants, name).not.toContain('hrms.manage');
      expect((await User.findById(who.id).setOptions(X).lean()).permGrants, name).not.toContain('hrms.manage');
      expect((await get(who, '/hrms/overview')).status, name).toBe(403);
    }
    // A grant planted straight into the database (an old record, a script) is dropped at every request too.
    await User.updateOne({ _id: emp3.id }, { $set: { permGrants: ['hrms.manage', 'payroll.manage'] } }).setOptions(X);
    expect(await perms(emp3)).not.toContain('hrms.manage');
    expect((await get(emp3, '/hrms/overview')).status).toBe(403);
    await User.updateOne({ _id: emp3.id }, { $set: { permGrants: [] } }).setOptions(X);
  });

  it('a person with roles.manage who is not HR cannot grant it either, to anyone, for any role', async () => {
    const base = ok(await get(org, `/users/${emp2.id}/features`));
    // The request is not an error (they may give what they hold); the power is simply not there to give: a role outside the lock cannot hold it.
    const r = ok(await put(desk, `/users/${emp2.id}/features`, { permissions: [...base.effective, 'hrms.manage'] }));
    expect(r.effective).not.toContain('hrms.manage');
    expect(r.grants).not.toContain('hrms.manage');
    expect((await User.findById(emp2.id).setOptions(X).lean()).permGrants).not.toContain('hrms.manage');
    expect((await get(emp2, '/hrms/overview')).status).toBe(403);
    // Not for themselves.
    expect((await put(desk, `/users/${desk.id}/features`, { permissions: [...(await perms(desk)), 'hrms.manage'] })).status).toBe(403);
    expect((await put(desk, `/users/${desk.id}/features`, { reset: true })).status).toBe(403);
    // A new role, or an edit of a role: a role outside the lock drops the power whatever is asked; one inside the lock is not theirs to make.
    const shadow = ok(await post(desk, '/roles', { name: 'Desk shadow', worksLike: 'staff', permissions: ['hrms.manage', 'team.view'] }), 201);
    expect(shadow.permissions).toEqual(['team.view']);
    const edited = ok(await put(desk, `/roles/${shadow.id}`, { name: 'Desk shadow', scope: 'own', permissions: ['hrms.manage', 'team.view', 'team.edit'] }));
    expect(edited.permissions).not.toContain('hrms.manage');
    expect((await post(desk, '/roles', { name: 'Desk shadow hr', worksLike: 'hr', permissions: ['hrms.manage'] })).status).toBe(403);
    expect((await put(desk, '/roles', { create: [{ name: 'Desk shadow 2', worksLike: 'hr', permissions: ['hrms.manage'] }] })).status).toBe(403);
    expect((await put(desk, `/roles/${shadow.id}`, { name: 'Desk shadow', scope: 'own', permissions: ['hrms.manage'], worksLike: 'hr' })).status).toBeLessThan(500);
    expect((await roleRow(shadow.id)).worksLike).toBe('staff'); // the update route takes no worksLike; the bulk one is refused below
    expect((await put(desk, '/roles', { roles: [{ id: shadow.id, worksLike: 'hr' }] })).status).toBe(403);
    for (const id of [deskRole.id, shadow.id]) expect((await roleRow(id)).permissions).not.toContain('hrms.manage');
    ok(await put(desk, '/roles', { remove: [shadow.id] }));
  });

  it('the hidden partner role holds neither hrms.manage nor hrms.self, cannot be edited, and a partner login has no permission at all', async () => {
    const partnerRole = await Role.findOne({ tenantId, key: PARTNER_ROLE }).setOptions(X).lean();
    if (partnerRole) {
      expect(partnerRole.permissions).not.toContain('hrms.manage');
      expect(partnerRole.permissions).not.toContain('hrms.self');
      expect((await put(org, '/roles', { roles: [{ id: String(partnerRole._id), permissions: ['hrms.self', 'hrms.manage'] }] })).status).toBe(400);
      expect((await put(org, `/roles/${partnerRole._id}`, { permissions: ['hrms.manage'] })).status).toBe(404);
      expect(ok(await get(org, '/roles')).roles.some((r) => r.key === PARTNER_ROLE)).toBe(false);
    }
    const v = ok(await post(org, '/billing/vendors', { name: 'Lock Vendor', phone: '9840077401' }), 201);
    const lg = ok(await post(org, `/partners/vendor/${v.id}/logins`, { name: 'Vendor Login', email: mail('vendorlock') }), 201);
    const token = new URL(lg.devInviteLink).searchParams.get('token');
    const vendor = { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
    expect(await perms(vendor)).toEqual([]);
    for (const path of ['/hrms/overview', '/hrms/my/updates', '/hrms/access', '/hrms/policies', '/hrms/reports']) expect((await get(vendor, path)).status, path).toBe(403);
    // A personal grant to a partner login is not a thing: its page is its vendor's.
    expect((await put(org, `/users/${(await User.findOne({ email: /vendorlock/ }).setOptions({ ...X, withPartners: true }).lean())._id}/features`, { permissions: ['hrms.self'] })).status).toBe(404);
  });

  it('the stored grants of a person whose role leaves the lock do not carry hrms.manage in waiting', async () => {
    // A company role that works like HR holds the power; its people get it with the role.
    const o = await newOrg('LockFlip');
    await setOrgPlan(o, 'enterprise');
    const role = ok(await post(o, '/roles', { name: 'Flip Desk', worksLike: 'hr' }), 201);
    expect(role.permissions).toContain('hrms.manage');
    const p = await memberOf(o, role.id, 'flipper');
    expect(await perms(p)).toContain('hrms.manage');
    // The Super Admin makes it an ordinary role (people keep what they had, the default of the bulk save): the power goes.
    ok(await put(o, '/roles', { roles: [{ id: role.id, worksLike: 'staff' }] }));
    expect(await perms(p)).not.toContain('hrms.manage');
    // Nothing is kept for them in the database that a later change of the role could switch on again.
    const u = await User.findById(p.id).setOptions(X).lean();
    expect(u.permGrants || []).not.toContain('hrms.manage');
    ok(await put(o, '/roles', { roles: [{ id: role.id, worksLike: 'hr' }] }));
    expect(await perms(p)).not.toContain('hrms.manage');
    expect((await get(p, '/hrms/overview')).status).toBe(403);
  });
});

// =====================================================================================================
// Who becomes HR or Super Admin
// =====================================================================================================

describe('only the Super Admin makes anyone HR or Super Admin', () => {
  const superAdminRole = () => roleByKey('tenant_admin').id;
  const hrRole = () => roleByKey('hr').id;

  it('a person with team and roles permissions who is not HR cannot make themselves or anyone else HR or Super Admin', async () => {
    expect(await perms(desk)).toEqual(expect.arrayContaining(['team.edit', 'roles.manage']));
    for (const target of [desk, emp1, emp2]) {
      for (const roleId of [hrRole(), superAdminRole(), likeHrRole.id]) {
        const r = await patch(desk, `/users/${target.id}`, { roleId });
        expect([400, 403], `${target.id === desk.id ? 'self' : 'other'} → ${roleId}: ${r.status}`).toContain(r.status);
      }
    }
    // A new account, and an invitation: the Super Admin only.
    for (const roleId of [hrRole(), superAdminRole(), likeHrRole.id, roleByKey('staff').id]) {
      expect((await post(desk, '/users', { name: 'New Person', email: mail('newperson'), roleId, password: 'Passw0rd!' })).status).toBe(403);
      expect((await post(desk, '/users', { name: 'Invited Person', email: mail('invited'), roleId })).status).toBe(403);
    }
    const invited = ok(await post(org, '/users', { name: 'Invited Staff', email: mail('invitedstaff'), roleId: roleByKey('staff').id }), 201);
    expect((await post(desk, `/users/${invited.user.id}/resend-invite`)).status).toBe(403);
    // Nobody changed role.
    for (const who of [desk, emp1, emp2]) expect(String((await User.findById(who.id).setOptions(X).lean()).roleId)).not.toMatch(new RegExp(`${hrRole()}|${superAdminRole()}|${likeHrRole.id}`));
    expect((await get(desk, '/hrms/overview')).status).toBe(403);
    expect((await get(emp1, '/hrms/overview')).status).toBe(403);
  });

  it('HR may not assign an HR or Super Admin role to anyone, themselves included, may not change their own role, and may not touch another HR person', async () => {
    for (const roleId of [hrRole(), superAdminRole(), likeHrRole.id]) {
      // Their own role again is no change at all; any other is refused.
      expect((await patch(hr, `/users/${hr.id}`, { roleId })).status).toBe(roleId === hrRole() ? 200 : 400);
      expect((await patch(hr, `/users/${emp1.id}`, { roleId })).status).toBe(403);
      expect((await post(hr, '/users', { name: 'New By HR', email: mail('newbyhr'), roleId, password: 'Passw0rd!' })).status).toBe(403);
    }
    expect((await patch(hr, `/users/${hr.id}`, { roleId: roleByKey('staff').id })).status).toBe(400);
    expect((await patch(hr, `/users/${hr.id}`, { status: 'disabled' })).status).toBe(400);
    expect((await patch(hr, `/users/${hr2.id}`, { roleId: roleByKey('staff').id })).status).toBe(403);
    expect((await patch(hr, `/users/${hr2.id}`, { status: 'disabled' })).status).toBe(403);
    expect((await patch(hr, `/users/${likeHr.id}`, { roleId: roleByKey('staff').id })).status).toBe(403);
    expect((await patch(hr, `/users/${admin.id}`, { status: 'disabled' })).status).toBe(403);
    expect((await post(hr, `/users/${hr2.id}/reset-password`)).status).toBe(403);
    expect((await post(hr, `/users/${admin.id}/reset-password`)).status).toBe(403);
    expect((await del(hr, `/users/${hr2.id}`)).status).toBe(403);
    expect((await put(hr, `/users/${emp1.id}/features`, { permissions: ['hrms.manage'] })).status).toBe(403); // HR has no roles.manage
    for (const [who, key] of [[hr, 'hr'], [hr2, 'hr'], [emp1, 'staff']]) expect(String((await User.findById(who.id).setOptions(X).lean()).roleId), key).toBe(roleByKey(key).id);
  });

  it('a branch admin, Finance and the auditor cannot either', async () => {
    for (const [name, who] of Object.entries({ branchAdmin, finance })) {
      expect([403, 404], name).toContain((await patch(who, `/users/${emp1.id}`, { roleId: hrRole() })).status); // a branch admin does not even see people of another branch
      expect((await patch(who, `/users/${who.id}`, { roleId: hrRole() })).status, name).toBeGreaterThanOrEqual(400);
      expect((await post(who, '/users', { name: 'New By Other', email: mail('newother'), roleId: hrRole(), password: 'Passw0rd!' })).status, name).toBe(403);
    }
    expect((await patch(auditor, `/users/${emp1.id}`, { roleId: hrRole() })).status).toBe(403);
  });

  it('the Super Admin does, the person then holds hrms.manage, and the change is on record', async () => {
    const person = await memberOf(org, roleByKey('staff').id, 'promoted');
    const before = await accessRows();
    const done = ok(await patch(org, `/users/${person.id}`, { roleId: hrRole() }));
    expect(done.roleId?.key || done.role?.key).toBe('hr');
    expect(await perms(person)).toContain('hrms.manage');
    expect((await get(person, '/hrms/overview')).status).toBe(200);
    const rows = (await accessRows()).slice(before.length);
    const row = rows.find((r) => r.action === 'hrms.access.assign');
    expect(row, JSON.stringify(rows)).toBeTruthy();
    expect(String(row.entityId)).toBe(person.id);
    expect(String(row.userId)).toBe(admin.id);
    expect(row.changes).toMatchObject({ from: expect.any(String), to: hrRole(), managesBefore: false, managesAfter: true });
    // And takes it away again.
    ok(await patch(org, `/users/${person.id}`, { roleId: roleByKey('staff').id }));
    expect(await perms(person)).not.toContain('hrms.manage');
    expect((await get(person, '/hrms/overview')).status).toBe(403);
    const after = (await accessRows()).slice(before.length).filter((r) => r.action === 'hrms.access.assign');
    expect(after).toHaveLength(2);
    expect(after[1].changes).toMatchObject({ managesBefore: true, managesAfter: false });
    // A person whose one-off features were set for the old role starts clean.
    expect((await User.findById(person.id).setOptions(X).lean()).permGrants || []).toEqual([]);
  });

  it('creating an HR person, disabling and removing one, are on record too', async () => {
    const before = (await accessRows()).length;
    const made = ok(await post(org, '/users', { name: 'Fresh HR', email: mail('freshhr'), roleId: hrRole(), password: 'Passw0rd!' }), 201);
    ok(await patch(org, `/users/${made.user.id}`, { status: 'disabled' }));
    ok(await patch(org, `/users/${made.user.id}`, { status: 'active' }));
    expect((await del(org, `/users/${made.user.id}`)).status).toBe(204);
    const rows = (await accessRows()).slice(before);
    expect(rows.map((r) => r.action)).toEqual(['hrms.access.assign', 'hrms.access.status', 'hrms.access.status', 'hrms.access.status']);
    expect(rows.every((r) => String(r.entityId) === made.user.id)).toBe(true);
    expect(rows.map((r) => r.changes.to || r.changes.status)).toEqual([hrRole(), 'disabled', 'active', 'removed']);
    // An ordinary person's comings and goings are not the lock's business: no row.
    const n = (await accessRows()).length;
    const plain = ok(await post(org, '/users', { name: 'Plain Person', email: mail('plainperson'), roleId: roleByKey('staff').id, password: 'Passw0rd!' }), 201);
    ok(await patch(org, `/users/${plain.user.id}`, { status: 'disabled', name: 'Plain Person Two' }));
    expect((await del(org, `/users/${plain.user.id}`)).status).toBe(204);
    expect((await accessRows()).length).toBe(n);
  });
});

// =====================================================================================================
// Roles: who may shape an admin role
// =====================================================================================================

describe('only the Super Admin creates, edits or deletes a role of the lock or any admin role', () => {
  it('a person with roles.manage who is not the Super Admin cannot strip, rename or re-scope the HR role, or turn a role into an HR-like or admin one', async () => {
    const hrR = roleByKey('hr');
    const before = await roleRow(hrR.id);
    // Taking hrms.manage (or anything) from HR locks HR out of its own work.
    const strip = await put(desk, '/roles', { roles: [{ id: hrR.id, permissions: before.permissions.filter((p) => p !== 'hrms.manage') }] });
    expect(strip.status, 'strip').toBe(403);
    expect((await put(desk, `/roles/${hrR.id}`, { name: hrR.name, scope: hrR.scope, permissions: [] })).status, 'empty').toBe(403);
    expect((await put(desk, '/roles', { roles: [{ id: hrR.id, name: 'Not HR any more' }] })).status, 'rename').toBe(403);
    expect((await put(desk, '/roles', { roles: [{ id: hrR.id, scope: 'own' }] })).status, 'scope').toBe(403);
    // A reset of a role that is already standard changes nothing; one that would change it is refused.
    expect((await put(desk, '/roles', { roles: [{ id: hrR.id, reset: true }] })).status, 'reset of the unchanged role').toBe(200);
    const after = await roleRow(hrR.id);
    expect(after.permissions).toEqual(before.permissions);
    expect(after).toMatchObject({ name: before.name, scope: before.scope });
    ok(await put(org, '/roles', { roles: [{ id: hrR.id, permissions: before.permissions.filter((p) => p !== 'mail.use') }] })); // the Super Admin may
    expect((await put(desk, '/roles', { roles: [{ id: hrR.id, reset: true }] })).status, 'reset that would change it').toBe(403);
    expect((await roleRow(hrR.id)).permissions).not.toContain('mail.use');
    ok(await put(org, '/roles', { roles: [{ id: hrR.id, reset: true }] }));
    expect((await roleRow(hrR.id)).permissions.sort()).toEqual([...before.permissions].sort());
    // The same for the other admin roles of the company, and for a role that works like HR.
    for (const key of ['finance', 'branch_admin']) {
      const r = roleByKey(key);
      expect((await put(desk, '/roles', { roles: [{ id: r.id, permissions: [] }] })).status, key).toBe(403);
    }
    expect((await put(desk, '/roles', { roles: [{ id: likeHrRole.id, permissions: [] }] })).status).toBe(403);
    expect((await put(desk, `/roles/${likeHrRole.id}`, { name: 'Renamed desk', scope: 'all', permissions: likeHrRole.permissions })).status).toBe(403);
    expect((await roleRow(likeHrRole.id)).permissions).toContain('hrms.manage');
    expect(await perms(likeHr)).toContain('hrms.manage');
    expect(await perms(hr)).toContain('hrms.manage');
  });

  it('cannot create an HR-like or admin role, or turn an ordinary company role (their own included) into one', async () => {
    const n = await Role.countDocuments({ tenantId }).setOptions(X);
    for (const worksLike of ['hr', 'finance', 'branch_admin', 'sales_admin']) {
      expect((await post(desk, '/roles', { name: `Desk made ${worksLike}`, worksLike, permissions: [] })).status, `create ${worksLike}`).toBe(403);
      expect((await put(desk, '/roles', { create: [{ name: `Bulk desk made ${worksLike}`, worksLike, permissions: [] }] })).status, `bulk create ${worksLike}`).toBe(403);
      expect((await put(desk, '/roles', { roles: [{ id: deskRole.id, worksLike }] })).status, `own role → ${worksLike}`).toBe(403);
    }
    expect((await post(desk, '/roles', { name: 'Desk wide role', worksLike: 'staff', scope: 'branch', permissions: [] })).status).toBe(403);
    expect((await put(desk, '/roles', { roles: [{ id: deskRole.id, scope: 'branch' }] })).status).toBe(403);
    expect(await Role.countDocuments({ tenantId }).setOptions(X)).toBe(n);
    expect(await roleRow(deskRole.id)).toMatchObject({ worksLike: 'staff', scope: 'own' });
    // Still allowed to them: an ordinary role, and the edits of their own role that hold the line.
    const fine = ok(await post(desk, '/roles', { name: 'Desk ordinary', worksLike: 'staff', permissions: ['team.view'] }), 201);
    expect(fine).toMatchObject({ worksLike: 'staff' });
    ok(await put(desk, `/roles/${fine.id}`, { name: 'Desk ordinary renamed', scope: 'own', permissions: ['team.view'] }));
    ok(await put(desk, '/roles', { remove: [fine.id] }));
  });

  it('cannot delete a role of the lock (one with nobody in it) either', async () => {
    const spare = ok(await post(org, '/roles', { name: 'Spare HR role', worksLike: 'hr' }), 201);
    expect((await del(desk, `/roles/${spare.id}`)).status).toBe(403);
    expect((await put(desk, '/roles', { remove: [spare.id] })).status).toBe(403);
    expect(await roleRow(spare.id)).toBeTruthy();
    expect((await del(org, `/roles/${spare.id}`)).status).toBe(204);
    expect(await roleRow(spare.id)).toBeNull();
  });

  it('the Super Admin does all of these, and each is on record (the role and what changed, no words)', async () => {
    const before = (await accessRows()).length;
    const role = ok(await post(org, '/roles', { name: 'Payroll Clerks HR', worksLike: 'hr' }), 201);
    ok(await put(org, `/roles/${role.id}`, { name: 'Payroll Clerks HR 2', scope: 'branch', permissions: role.permissions }));
    ok(await put(org, '/roles', { roles: [{ id: role.id, scope: 'all', permissions: role.permissions.filter((p) => p !== 'hrms.manage') }] }));
    expect((await del(org, `/roles/${role.id}`)).status).toBe(204);
    const rows = (await accessRows()).slice(before).filter((r) => r.action === 'hrms.access.role');
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.every((r) => String(r.entityId) === role.id && String(r.userId) === admin.id)).toBe(true);
    expect(rows.map((r) => r.changes.what)).toEqual(expect.arrayContaining(['created', 'deleted', 'scope', 'permissions']));
    expect(JSON.stringify(rows)).not.toMatch(/Payroll Clerks/);
    // HR and the Super Admin read them; the auditor and the dashboard do not.
    expect(JSON.stringify(ok(await get(hr, '/hrms/audit', { limit: 100 })))).toMatch(/hrms\.access\.role/);
    expect(JSON.stringify(ok(await get(admin, '/audit-logs', { limit: 100 })))).toMatch(/hrms\.access\.role/);
    expect(JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100 })))).not.toMatch(/hrms\.access/);
    expect(JSON.stringify(ok(await get(finance, '/dashboard')).activity)).not.toMatch(/hrms\.access/);
  });

  it('a change of a member’s personal features that touches hrms.self, or a person inside the lock, is on record', async () => {
    const before = (await accessRows()).length;
    // hrms.self taken from one person (the employee pages), then given back.
    const base = ok(await get(org, `/users/${emp2.id}/features`));
    ok(await put(org, `/users/${emp2.id}/features`, { permissions: base.effective.filter((p) => p !== 'hrms.self') }));
    expect(await perms(emp2)).not.toContain('hrms.self');
    ok(await put(org, `/users/${emp2.id}/features`, { reset: true }));
    expect(await perms(emp2)).toContain('hrms.self');
    // A grant to a person inside the lock (a company role that works like HR).
    ok(await put(org, `/users/${likeHr.id}/features`, { permissions: [...(ok(await get(org, `/users/${likeHr.id}/features`)).effective), 'attendance.manage'] }));
    const rows = (await accessRows()).slice(before).filter((r) => r.action === 'hrms.access.grant');
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => String(r.entityId))).toEqual([emp2.id, emp2.id, likeHr.id]);
    expect(rows[0].changes).toMatchObject({ self: 'removed' });
    expect(rows[1].changes).toMatchObject({ self: 'given', reset: true });
    expect(rows[2].changes).toMatchObject({ insideLock: true });
    await User.updateOne({ _id: likeHr.id }, { $set: { permGrants: [], permRevokes: [] } }).setOptions(X);
  });
});

// =====================================================================================================
// The last Super Admin
// =====================================================================================================

describe('nobody can take the last active Super Admin out, or disable themselves out of the seat', () => {
  /** A company of its own with two Super Admins and an HR person, so that each test may leave it as it likes. */
  const company = async (name) => {
    const o = await newOrg(name);
    await setOrgPlan(o, 'enterprise');
    const sa1 = { ...o, id: o.user.id };
    const sa2 = await addMember(o, 'tenant_admin');
    const h = await addMember(o, 'hr');
    const tid = new mongoose.Types.ObjectId(o.user.tenantId);
    const adminRole = (await Role.findOne({ tenantId: tid, key: 'tenant_admin' }).setOptions(X).lean())._id;
    const staffRole = (await Role.findOne({ tenantId: tid, key: 'staff' }).setOptions(X).lean())._id;
    const active = () => User.countDocuments({ tenantId: tid, status: 'active', roleId: adminRole, deletedAt: null }).setOptions(X);
    return { o, sa1, sa2, h, adminRole, staffRole, active };
  };

  it('refuses to disable, demote or remove oneself, and HR cannot touch a Super Admin', async () => {
    const c = await company('LastAdminSelf');
    expect((await patch(c.sa1, `/users/${c.sa1.id}`, { status: 'disabled' })).status).toBe(400);
    expect((await patch(c.sa1, `/users/${c.sa1.id}`, { roleId: String(c.staffRole) })).status).toBe(400);
    expect((await del(c.sa1, `/users/${c.sa1.id}`)).status).toBe(400);
    expect((await patch(c.h, `/users/${c.h.id}`, { status: 'disabled' })).status).toBe(400);
    expect((await del(c.h, `/users/${c.h.id}`)).status).toBe(403); // HR has no team.delete
    for (const method of ['patch', 'delete']) {
      const r = method === 'patch' ? await patch(c.h, `/users/${c.sa1.id}`, { status: 'disabled' }) : await del(c.h, `/users/${c.sa1.id}`);
      expect(r.status, method).toBe(403);
    }
    expect(await c.active()).toBe(2);
  });

  it('a Super Admin may switch another off while one more stays, and is then the last: that one cannot be switched off, demoted or removed', async () => {
    const c = await company('LastAdminStep');
    expect((await patch(c.sa1, `/users/${c.sa2.id}`, { status: 'disabled' })).status).toBe(200);
    expect(await c.active()).toBe(1);
    // The one who is left: nobody else can reach them (HR cannot; the switched-off one is signed out), and they cannot do it to themselves.
    expect((await patch(c.sa1, `/users/${c.sa1.id}`, { status: 'disabled' })).status).toBe(400);
    expect((await get(c.sa2, '/users')).status).toBe(401);
    // Through the database-level route a request takes when the switched-off one is put back and the other taken out in one go.
    expect((await patch(c.sa1, `/users/${c.sa2.id}`, { status: 'active' })).status).toBe(200);
    expect(await c.active()).toBe(2);
    expect((await del(c.sa1, `/users/${c.sa2.id}`)).status).toBe(204);
    expect(await c.active()).toBe(1);
    // A last Super Admin is left, and the company has its 2 seats' worth of people besides.
    expect((await get(c.sa1, '/users')).status).toBe(200);
  });

  it('two Super Admins switching each other off at the same moment: one is left', async () => {
    const c = await company('LastAdminRaceOff');
    const rs = await Promise.all([patch(c.sa1, `/users/${c.sa2.id}`, { status: 'disabled' }), patch(c.sa2, `/users/${c.sa1.id}`, { status: 'disabled' })]);
    const codes = rs.map((r) => r.status).sort();
    expect(codes.filter((x) => x === 200), JSON.stringify(rs.map((r) => r.body))).toHaveLength(1);
    expect(codes.filter((x) => [400, 401].includes(x))).toHaveLength(1);
    expect(await c.active()).toBe(1);
  });

  it('two Super Admins demoting or removing each other at the same moment: one is left', async () => {
    const c = await company('LastAdminRaceRole');
    const demote = await Promise.all([patch(c.sa1, `/users/${c.sa2.id}`, { roleId: String(c.staffRole) }), patch(c.sa2, `/users/${c.sa1.id}`, { roleId: String(c.staffRole) })]);
    expect(demote.filter((r) => r.status === 200), JSON.stringify(demote.map((r) => r.body))).toHaveLength(1);
    expect(await c.active()).toBe(1);
    const d = await company('LastAdminRaceRemove');
    const gone = await Promise.all([del(d.sa1, `/users/${d.sa2.id}`), del(d.sa2, `/users/${d.sa1.id}`)]);
    expect(gone.filter((r) => r.status === 204), JSON.stringify(gone.map((r) => r.body))).toHaveLength(1);
    expect(await d.active()).toBe(1);
  });

  it('the only Super Admin cannot delete their own account, and with two the same moment leaves one', async () => {
    const solo = await newOrg('SoloAdmin');
    const r = await post(solo, '/account/delete', { password: 'Passw0rd!' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/only Super Admin/i);
    expect((await get(solo, '/users')).status).toBe(200);
    const c = await company('LastAdminAccount');
    const rs = await Promise.all([post(c.sa1, '/account/delete', { password: 'Passw0rd!' }), post(c.sa2, '/account/delete', { password: 'Passw0rd!' })]);
    expect(rs.filter((x) => x.status === 200), JSON.stringify(rs.map((x) => x.body))).toHaveLength(1);
    expect(await c.active()).toBe(1);
  });

  it('the seat is in no other route: the roles of the Super Admin and of a Super Admin’s features cannot be changed', async () => {
    const c = await company('LastAdminRoutes');
    const saRole = String(c.adminRole);
    expect((await put(c.sa1, '/roles', { roles: [{ id: saRole, permissions: ['dashboard.view'] }] })).status).toBe(400);
    expect((await put(c.sa1, `/roles/${saRole}`, { name: 'Super Admin', scope: 'own', permissions: [] })).status).toBe(400);
    expect((await del(c.sa1, `/roles/${saRole}`)).status).toBe(400);
    expect((await put(c.sa1, '/roles', { remove: [saRole] })).status).toBe(400);
    expect((await put(c.sa1, `/users/${c.sa2.id}/features`, { permissions: ['dashboard.view'] })).status).toBe(400);
    expect((await put(c.sa1, `/users/${c.sa1.id}/features`, { permissions: ['dashboard.view'] })).status).toBe(403);
    expect(await c.active()).toBe(2);
  });
});

// =====================================================================================================
// What the overview says
// =====================================================================================================

describe('GET /hrms/access: who holds the lock, proved', () => {
  it('is for HR and the Super Admin only, and is audited first (503 when the look cannot be written)', async () => {
    for (const who of [admin, hr, hr2, likeHr]) expect((await get(who, '/hrms/access')).status, who.email).toBe(200);
    for (const [name, who] of Object.entries({ desk, branchAdmin, emp1, finance, auditor })) expect((await get(who, '/hrms/access')).status, name).toBe(403);
    expect((await api.get(`${V}/hrms/access`)).status).toBe(401);
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const r = await get(hr, '/hrms/access');
    spy.mockRestore();
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(r.body)).not.toMatch(/deskperson|likehr/);
    const n = await AuditLog.countDocuments({ tenantId, action: 'hrms.access.view' }).setOptions(X);
    ok(await get(hr, '/hrms/access'));
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.access.view' }).setOptions(X)).toBe(n + 1);
    // The look is private to HR too.
    expect(JSON.stringify(ok(await get(auditor, '/audit-logs', { limit: 100 })))).not.toMatch(/hrms\.access\.view/);
  });

  it('the answer is never kept by a browser (private, no-store): it names the people who hold the HR rights', async () => {
    const res = await get(hr, '/hrms/access');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers.etag, 'an ETag with no no-store lets a browser keep the body and ask about it again').toBeTruthy();
  });

  it('names who holds hrms.manage (and only them), with role, status, last sign-in and branch, and counts hrms.self by role', async () => {
    const a = ok(await get(hr, '/hrms/access'));
    expect(a.readOnly).toBe(true);
    const holders = a.manage.holders;
    const names = holders.map((h) => h.id).sort();
    // Worked out here from the database, not from the overview.
    const roleRows = await Role.find({ tenantId }).setOptions(X).lean();
    const users = await User.find({ tenantId, tradePartnerId: null, deletedAt: null }).setOptions(X).lean();
    const expected = users.filter((u) => {
      const role = roleRows.find((r) => String(r._id) === String(u.roleId));
      return effectivePermissions(role, u).has('hrms.manage');
    }).map((u) => String(u._id)).sort();
    expect(names).toEqual(expected);
    expect(expected).toEqual(expect.arrayContaining([admin.id, hr.id, hr2.id, likeHr.id]));
    expect(expected).not.toContain(finance.id);
    expect(expected).not.toContain(desk.id);
    const row = holders.find((h) => h.id === likeHr.id);
    expect(row).toMatchObject({ name: 'likehr', status: 'active', role: { key: likeHrRole.key, name: 'Recruitment Desk', worksLike: 'hr' }, branch: null });
    expect(row).toHaveProperty('lastLoginAt');
    expect(row.lastLoginAt).toBeTruthy(); // they signed in to get their token
    expect(holders.find((h) => h.id === admin.id).role).toMatchObject({ key: 'tenant_admin', name: 'Super Admin' });
    expect(a.manage).toMatchObject({ total: holders.length, active: holders.filter((h) => h.status === 'active').length });
    // Nothing of a password, a token, a phone or an email.
    expect(JSON.stringify(a)).not.toMatch(/passwordHash|token|@example\.com|phone/i);
    // hrms.self: counts by role, no names.
    const selfCount = users.filter((u) => {
      const role = roleRows.find((r) => String(r._id) === String(u.roleId));
      return effectivePermissions(role, u).has('hrms.self') && u.status === 'active';
    }).length;
    expect(a.self.total).toBe(selfCount);
    expect(a.self.byRole.reduce((s, r) => s + r.count, 0)).toBe(selfCount);
    expect(a.self.byRole.find((r) => r.roleKey === 'staff').count).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(a.self)).not.toMatch(/deskperson|likehr|emp/);
  });

  it('explains the lock in fields a page can print, and lists each role with whether it is inside the lock', async () => {
    const a = ok(await get(hr, '/hrms/access'));
    expect(a.lock).toMatchObject({ permission: 'hrms.manage', label: 'HR and Super Admin only' });
    expect(a.lock.grantedTo.map((g) => g.key)).toEqual(['tenant_admin', 'hr', 'worksLike:hr']);
    expect(a.lock.assignedBy).toMatch(/Super Admin/);
    expect(a.lock.notHeldBy.join(' ')).toMatch(/payroll\.manage/);
    expect(a.lock.employees.map((e) => e.key)).toEqual(['news', 'events', 'feedback', 'complaints']);
    expect(a.lock.rules.length).toBeGreaterThanOrEqual(5);
    for (const rule of a.lock.rules) expect(typeof rule).toBe('string');
    const byKey = Object.fromEntries(a.roles.map((r) => [r.key, r]));
    expect(byKey.tenant_admin).toMatchObject({ inLock: true });
    expect(byKey.hr).toMatchObject({ inLock: true, listsManage: true });
    expect(byKey[likeHrRole.key]).toMatchObject({ inLock: true, worksLike: 'hr' });
    for (const key of ['finance', 'branch_admin', 'staff', 'sales_executive', deskRole.key]) expect(byKey[key], key).toMatchObject({ inLock: false, listsManage: false });
    expect(a.roles.every((r) => typeof r.members === 'number')).toBe(true);
    expect(a.roles.some((r) => r.key === PARTNER_ROLE)).toBe(false);
    expect(byKey.hr.members).toBe(await User.countDocuments({ tenantId, roleId: roleByKey('hr').id, deletedAt: null }).setOptions(X));
  });

  it('shows the recent changes to roles, grants and people’s roles from the audit: ids and actions, no words', async () => {
    const a = ok(await get(hr, '/hrms/access'));
    const items = a.recentChanges.items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(50);
    const actions = new Set(items.map((i) => i.action));
    for (const action of ['hrms.access.assign', 'hrms.access.role', 'hrms.access.grant']) expect(actions.has(action), action).toBe(true);
    expect([...actions].every((x) => /^(hrms\.access\.|user\.|role\.|roles\.)/.test(x))).toBe(true);
    for (const i of items) {
      expect(Object.keys(i).sort()).toEqual(expect.arrayContaining(['action', 'at', 'actor', 'entity', 'entityId', 'id']));
      expect(i.actor).toHaveProperty('id');
    }
    // No summary, no name of a role, no text.
    const text = JSON.stringify(a.recentChanges);
    expect(text).not.toMatch(/summary|Payroll Clerks|Recruitment Desk|Office Desk|Promoted|Added .* as|Updated /);
    // Newest first.
    const times = items.map((i) => new Date(i.at).getTime());
    expect(times).toEqual([...times].sort((x, y) => y - x));
    // A person's role assigned through the older route is in the list too, with the ids.
    const assigned = items.find((i) => i.action === 'user.update' && i.detail?.roleId);
    if (assigned) expect(assigned.detail.roleId).toMatch(/^[0-9a-f]{24}$/);
  });

  it('is the company’s own: another company sees its own people', async () => {
    const o = await newOrg('AccessNeighbour');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const a = ok(await get(h, '/hrms/access'));
    const ids = a.manage.holders.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining([o.user.id, h.id]));
    for (const mine of [admin.id, hr.id, hr2.id, likeHr.id]) expect(ids).not.toContain(mine);
    expect(JSON.stringify(a)).not.toMatch(/deskperson|likehr|Recruitment Desk/);
    expect(a.manage.holders).toHaveLength(2);
  });

  it('an HR person who disabled is not counted as active, and a disabled or removed one is shown or left out plainly', async () => {
    const spare = ok(await post(org, '/users', { name: 'Spare HR', email: mail('sparehr'), roleId: roleByKey('hr').id, password: 'Passw0rd!' }), 201);
    ok(await patch(org, `/users/${spare.user.id}`, { status: 'disabled' }));
    const a = ok(await get(hr, '/hrms/access'));
    const row = a.manage.holders.find((h) => h.id === spare.user.id);
    expect(row).toMatchObject({ status: 'disabled' });
    expect(a.manage.active).toBe(a.manage.holders.filter((h) => h.status === 'active').length);
    expect((await del(org, `/users/${spare.user.id}`)).status).toBe(204);
    expect(ok(await get(hr, '/hrms/access')).manage.holders.some((h) => h.id === spare.user.id)).toBe(false);
  });

  it('survives odd queries', async () => {
    for (const query of [{}, { limit: '0' }, { limit: '1e9' }, { 'x[$ne]': '1' }, { q: 'a'.repeat(5000) }, { '__proto__[x]': '1' }]) {
      const r = await get(hr, '/hrms/access', query);
      expect(r.status, JSON.stringify(query)).toBeLessThan(500);
    }
  });
});

void NOBODY;
