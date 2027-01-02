import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { LEGACY_ROLES } from './legacy-roles.js';

useTestApp();

const V = '/api/v1';
let seq = 0;
const phone = () => `97${String(Date.now() % 1e6).padStart(6, '0')}${String(++seq).padStart(2, '0')}`;
const roleId = async (org, key) => (await api.get(`${V}/roles`).set(org.auth)).body.data.roles.find((r) => r.key === key).id;
const login = async (email) => {
  const r = await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' });
  return { Authorization: `Bearer ${r.body.data.accessToken}` };
};

/** A company with two branches, an Admin staff for Avadi, and a sales person in each branch. */
async function company(name) {
  const org = await newOrg(name);
  const avadi = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Avadi', code: 'AVD' })).body.data.id;
  const guindy = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Guindy', code: 'GDY' })).body.data.id;
  const admin = await addMember(org, 'branch_admin', { branchId: avadi });
  const salesA = await addMember(org, 'sales_executive', { branchId: avadi });
  const salesG = await addMember(org, 'sales_executive', { branchId: guindy });
  return { org, avadi, guindy, admin, salesA, salesG };
}

describe('branch hierarchy: Super Admin, branch admins and their staff', () => {
  it('ships the Super Admin and seven built-ins: Admin staff, Sales admin, Sales staff, Technician staff, Support staff, HR, Finance', async () => {
    const org = await newOrg('Roles');
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const by = Object.fromEntries(roles.map((r) => [r.key, r]));
    expect(roles.filter((r) => r.system).map((r) => r.name).sort()).toEqual(['Admin staff', 'Finance', 'HR', 'Sales admin', 'Sales staff', 'Super Admin', 'Support staff', 'Technician staff']);
    expect(roles.filter((r) => !r.system)).toEqual([]);
    // Champions: the Super Admin and Admin staff by default.
    expect(by.tenant_admin.permissions).toContain('champions.view');
    expect(by.branch_admin.permissions).toContain('champions.view');
    for (const k of ['sales_admin', 'sales_executive', 'technician', 'staff', 'hr', 'finance']) expect(by[k].permissions, k).not.toContain('champions.view');
    expect(by.tenant_admin.name).toBe('Super Admin');
    expect(by.branch_admin).toMatchObject({ name: 'Admin staff', scope: 'branch' });
    expect(by.sales_admin).toMatchObject({ name: 'Sales admin', scope: 'branch' });
    expect(by.sales_executive.name).toBe('Sales staff');
    expect(by.technician.name).toBe('Technician staff');
    expect(by.staff.name).toBe('Support staff');
    expect(by.branch_admin.permissions).toEqual(expect.arrayContaining(['team.view', 'team.edit', 'leads.view']));
    expect(by.branch_admin.permissions).not.toContain('team.create'); // only the Super Admin creates accounts
    expect(by.branch_admin.permissions).not.toContain('roles.manage');
    expect(by.branch_admin.permissions).not.toContain('settings.manage');
  });

  it('needs a branch for a branch admin, and only the Super Admin creates accounts', async () => {
    const { org, avadi, admin } = await company('Admins');
    const r = await api.post(`${V}/users`).set(org.auth).send({ name: 'No Branch', email: `nb${phone()}@example.com`, roleId: await roleId(org, 'branch_admin'), password: 'Passw0rd!' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/branch this admin runs/);

    for (const key of ['tenant_admin', 'branch_admin', 'sales_admin', 'sales_executive', 'staff']) {
      const res = await api.post(`${V}/users`).set(admin.auth).send({ name: `Want ${key}`, email: `${key}${phone()}@example.com`, roleId: await roleId(org, key), branchId: avadi, password: 'Passw0rd!' });
      expect(res.status, key).toBe(403);
    }
    // A company-wide role would let a new member see every branch.
    const allRole = (await api.post(`${V}/roles`).set(org.auth).send(LEGACY_ROLES.sales_manager)).body.data.id;
    const wide = await api.post(`${V}/users`).set(admin.auth).send({ name: 'Wide', email: `w${phone()}@example.com`, roleId: allRole, password: 'Passw0rd!' });
    expect(wide.status).toBe(403);
  });

  it('lets a branch admin list, edit and reset only their own branch people; the Super Admin adds them', async () => {
    const { org, avadi, guindy, admin, salesA, salesG } = await company('Desk');
    const sales = await roleId(org, 'sales_executive');
    // Even for their own branch, a branch admin cannot create an account.
    const own = await api.post(`${V}/users`).set(admin.auth).send({ name: 'Avadi Sales Two', email: `a2${phone()}@example.com`, roleId: sales, password: 'Passw0rd!' });
    expect(own.status).toBe(403);
    const added = await api.post(`${V}/users`).set(org.auth).send({ name: 'Avadi Sales Two', email: `a2${phone()}@example.com`, roleId: sales, branchId: avadi, password: 'Passw0rd!' });
    expect(added.status).toBe(201);
    expect(String(added.body.data.user.branchId)).toBe(avadi);

    const list = (await api.get(`${V}/users`).set(admin.auth)).body.data;
    expect(list.map((u) => u.id).sort()).toEqual([admin.id, salesA.id, added.body.data.user.id].sort());
    expect(list.every((u) => String(u.branchId?.id || u.branchId) === avadi)).toBe(true);
    // The people pickers stay inside the branch too.
    const people = (await api.get(`${V}/users/people`).set(admin.auth)).body.data.map((u) => u.id);
    expect(people).not.toContain(salesG.id);

    // Another branch's person is not found; moving someone out of the branch is refused.
    expect((await api.patch(`${V}/users/${salesG.id}`).set(admin.auth).send({ title: 'x' })).status).toBe(404);
    expect((await api.post(`${V}/users/${salesG.id}/reset-password`).set(admin.auth)).status).toBe(404);
    expect((await api.patch(`${V}/users/${salesA.id}`).set(admin.auth).send({ branchId: guindy })).status).toBe(403);
    expect((await api.patch(`${V}/users/${salesA.id}`).set(admin.auth).send({ title: 'Senior Sales' })).status).toBe(200);
    const reset = await api.post(`${V}/users/${salesA.id}/reset-password`).set(admin.auth);
    expect(reset.status).toBe(200);
    expect(reset.body.data.temporaryPassword).toMatch(/^.{10,}$/);
  });

  it('never lets anyone but the Super Admin create accounts, not even by a one-person grant', async () => {
    const { org, avadi, admin } = await company('Grant');
    const mine = (await api.get(`${V}/auth/me`).set(admin.auth)).body.data.permissions;
    expect(mine).not.toContain('team.create');
    // The Super Admin ticks "Add team members" for the branch admin through the API: it does not stick.
    await api.put(`${V}/users/${admin.id}/features`).set(org.auth).send({ permissions: [...mine, 'team.create'] });
    expect((await api.get(`${V}/auth/me`).set(admin.auth)).body.data.permissions).not.toContain('team.create');
    const r = await api.post(`${V}/users`).set(admin.auth).send({ name: 'Granted', email: `g${phone()}@example.com`, roleId: await roleId(org, 'sales_executive'), branchId: avadi, password: 'Passw0rd!' });
    expect(r.status).toBe(403);
    // Nor is it offered in Roles & features.
    const catalog = (await api.get(`${V}/roles`).set(org.auth)).body.data.catalog.items.map((i) => i.key);
    expect(catalog).not.toContain('team.create');
    expect((await api.get(`${V}/auth/me`).set(org.auth)).body.data.permissions).toContain('team.create');
  });

  it('keeps admins for the Super Admin: a branch admin cannot change, reset or remove another admin', async () => {
    const { org, avadi, admin, salesA } = await company('Peers');
    const salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
    expect((await api.patch(`${V}/users/${salesAdmin.id}`).set(admin.auth).send({ title: 'x' })).status).toBe(403);
    expect((await api.post(`${V}/users/${salesAdmin.id}/reset-password`).set(admin.auth)).status).toBe(403);
    expect((await api.delete(`${V}/users/${salesAdmin.id}`).set(admin.auth)).status).toBe(403);
    // Nor can they turn a sales person into an admin.
    expect((await api.patch(`${V}/users/${salesA.id}`).set(admin.auth).send({ roleId: await roleId(org, 'sales_admin') })).status).toBe(403);
    // The Super Admin can.
    expect((await api.patch(`${V}/users/${salesAdmin.id}`).set(org.auth).send({ title: 'Sales admin, Avadi' })).status).toBe(200);
    expect((await api.post(`${V}/users/${admin.id}/reset-password`).set(org.auth)).status).toBe(200);
  });

  it('holds a branch admin to their branch: lists, reads by id, edits, and the X-Branch switcher', async () => {
    const { org, avadi, guindy, admin, salesA, salesG } = await company('Records');
    const aLead = await api.post(`${V}/leads`).set(org.auth).set('X-Branch', avadi).send({ firstName: 'Avadi Lead', phone: phone(), assigneeId: salesA.id });
    const gLead = await api.post(`${V}/leads`).set(org.auth).set('X-Branch', guindy).send({ firstName: 'Guindy Lead', phone: phone(), assigneeId: salesG.id });
    expect(aLead.status).toBe(201);
    expect(gLead.status).toBe(201);
    const gCust = await api.post(`${V}/customers`).set(org.auth).set('X-Branch', guindy).send({ name: 'Guindy Traders', phone: phone() });
    expect(gCust.status).toBe(201);

    const leads = async (h) => (await api.get(`${V}/leads`).set(admin.auth).set(h || {})).body.data.map((l) => l.firstName);
    expect(await leads()).toEqual(['Avadi Lead']);
    // Asking for Guindy through the switcher changes nothing.
    expect(await leads({ 'X-Branch': guindy })).toEqual(['Avadi Lead']);
    expect((await api.get(`${V}/leads/${aLead.body.data.id}`).set(admin.auth)).status).toBe(200);
    expect((await api.get(`${V}/leads/${gLead.body.data.id}`).set(admin.auth)).status).toBe(404);
    expect((await api.patch(`${V}/leads/${gLead.body.data.id}`).set(admin.auth).send({ company: 'Mine now' })).status).toBe(404);
    expect((await api.get(`${V}/customers/${gCust.body.data.id}`).set(admin.auth)).status).toBe(404);
    const custs = (await api.get(`${V}/customers`).set(admin.auth)).body.data.map((c) => c.name);
    expect(custs).not.toContain('Guindy Traders');

    // A new record is filed in their branch; filing it in another branch is refused.
    const mine = await api.post(`${V}/leads`).set(admin.auth).send({ firstName: 'Walk-in', phone: phone() });
    expect(mine.status).toBe(201);
    expect(String(mine.body.data.branchId)).toBe(avadi);
    const moved = await api.post(`${V}/leads`).set(admin.auth).send({ firstName: 'Sneaky', phone: phone(), branchId: guindy });
    expect(moved.status).toBe(403);

    // The Super Admin still sees every branch.
    const all = (await api.get(`${V}/leads`).set(org.auth)).body.data.map((l) => l.firstName).sort();
    expect(all).toEqual(['Avadi Lead', 'Guindy Lead', 'Walk-in']);
    const prof = (await api.get(`${V}/auth/me`).set(admin.auth)).body.data;
    expect(prof).toMatchObject({ branchLocked: true, role: { key: 'branch_admin', scope: 'branch' } });
    expect((await api.get(`${V}/auth/me`).set(org.auth)).body.data.branchLocked).toBe(false);
  });

  it('shows the Super Admin every branch with its admins and staff; a branch admin sees only theirs', async () => {
    const { org, avadi, admin } = await company('Tree');
    const tree = (await api.get(`${V}/users/hierarchy`).set(org.auth)).body.data;
    expect(tree.superAdmins).toHaveLength(1);
    const a = tree.branches.find((b) => b.id === avadi);
    expect(a.admins.map((x) => x.id)).toEqual([admin.id]);
    expect(a.staff).toHaveLength(1);
    expect(a.byRole).toEqual([{ role: 'Sales staff', count: 1 }]);
    expect(tree.branches.find((b) => b.name === 'Guindy').admins).toEqual([]);

    const mine = (await api.get(`${V}/users/hierarchy`).set(admin.auth)).body.data;
    expect(mine.branches.map((b) => b.id)).toEqual([avadi]);
    expect(mine.superAdmins).toEqual([]);
  });

  it('lists usernames and sign-in status without any password, limited to the branch', async () => {
    const { org, admin, salesA, salesG } = await company('Logins');
    const all = (await api.get(`${V}/users/logins`).set(org.auth)).body.data;
    expect(all.length).toBe(4);
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/password|Passw0rd/i);
    expect(all.find((u) => u.id === admin.id)).toMatchObject({ username: admin.email, status: 'active', canReset: true, branch: { name: 'Avadi' } });
    expect(all.find((u) => u.id === org.user.id).canReset).toBe(false);

    const mine = (await api.get(`${V}/users/logins`).set(admin.auth)).body.data;
    expect(mine.map((u) => u.id).sort()).toEqual([admin.id, salesA.id].sort());
    expect(mine.find((u) => u.id === salesA.id).canReset).toBe(true);
    expect(mine.some((u) => u.id === salesG.id)).toBe(false);
    // Sign-in history follows the same branch line.
    await login(salesG.email);
    const hist = (await api.get(`${V}/auth/login-history?all=1`).set(admin.auth)).body.data;
    expect(hist.some((e) => String(e.userId) === salesG.id)).toBe(false);
  });

  it('keeps search inside the caller scope (text search no longer widens it)', async () => {
    const { org, salesA, salesG } = await company('Search');
    await api.post(`${V}/leads`).set(org.auth).send({ firstName: 'Zebra Mine', phone: phone(), assigneeId: salesA.id });
    await api.post(`${V}/leads`).set(org.auth).send({ firstName: 'Zebra Theirs', phone: phone(), assigneeId: salesG.id });
    const r = await api.get(`${V}/search?q=Zebra`).set(salesA.auth);
    expect(r.status).toBe(200);
    const titles = (r.body.data.results || r.body.data).filter((x) => x.kind === 'lead').map((x) => x.title);
    expect(titles).toEqual(['Zebra Mine']);
  });

  it('keeps work and notices inside the branch: assignees, round-robin and "needs your decision" alerts', async () => {
    const { org, avadi, guindy, admin, salesA, salesG } = await company('Notices');
    // A branch admin assigns work to their own branch's people only.
    const cross = await api.post(`${V}/leads`).set(admin.auth).send({ firstName: 'Cross', phone: phone(), assigneeId: salesG.id });
    expect(cross.status).toBe(400);
    expect(cross.body.error.message).toMatch(/your branch/);
    expect((await api.post(`${V}/leads`).set(admin.auth).send({ firstName: 'Own', phone: phone(), assigneeId: salesA.id })).status).toBe(201);
    // The Super Admin can still assign across branches.
    expect((await api.post(`${V}/leads`).set(org.auth).set('X-Branch', avadi).send({ firstName: 'Lent', phone: phone(), assigneeId: salesG.id })).status).toBe(201);

    // Round-robin hands a Guindy lead only to people who work leads in Guindy (or every branch).
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { 'settings.leadAutoAssign': 'round_robin' } });
    const picked = new Set();
    for (let i = 0; i < 4; i++) {
      const r = await api.post(`${V}/leads`).set(org.auth).set('X-Branch', guindy).send({ firstName: `Robin ${i}`, phone: phone() });
      expect(r.status).toBe(201);
      picked.add(String(r.body.data.assigneeId?.id || r.body.data.assigneeId));
    }
    expect([...picked].every((id) => [org.user.id, salesG.id].includes(id)), [...picked].join()).toBe(true);
    expect(picked.has(salesG.id)).toBe(true);

    // Alerts about a Guindy ticket skip Avadi's admin; the Super Admin hears about every branch.
    const { usersWithPerm } = await import('../src/modules/serviceops/common.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const ctx = { tenantId: org.user.tenantId };
    const told = async (branchId) => (await runWithTenant(ctx.tenantId, () => usersWithPerm(ctx, 'billing.create', { branchId }))).map((u) => String(u._id));
    expect(await told(guindy)).toEqual(expect.arrayContaining([org.user.id, salesG.id]));
    expect(await told(guindy)).not.toContain(admin.id);
    expect(await told(guindy)).not.toContain(salesA.id);
    expect(await told(avadi)).toEqual(expect.arrayContaining([org.user.id, admin.id, salesA.id]));
    expect(await told(avadi)).not.toContain(salesG.id);
  });

  it('upgrades an existing company: renames untouched default names and creates the new roles', async () => {
    const a = await newOrg('OldCo');
    const { Role, Tenant } = await import('../src/models/index.js');
    const X = { crossTenant: true };
    const t = a.user.tenantId;
    await Role.updateOne({ tenantId: t, key: 'tenant_admin' }, { $set: { name: 'Tenant Admin' } }).setOptions(X);
    await Role.updateOne({ tenantId: t, key: 'technician' }, { $set: { name: 'Engineers' } }).setOptions(X);
    await Role.deleteMany({ tenantId: t, key: { $in: ['branch_admin', 'sales_admin'] } }).setOptions(X);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 4 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const roles = await Role.find({ tenantId: t }).setOptions(X).lean();
    const by = Object.fromEntries(roles.map((r) => [r.key, r]));
    expect(by.tenant_admin.name).toBe('Super Admin');
    expect(by.technician.name).toBe('Engineers'); // chosen by the company, kept
    expect(by.branch_admin).toMatchObject({ name: 'Admin staff', scope: 'branch', system: true });
    expect(by.sales_admin).toMatchObject({ name: 'Sales admin', scope: 'branch', system: true });
  });

  it('upgrades an existing company: retires the extra built-ins, keeping the ones people have as its own roles', async () => {
    const a = await newOrg('OlderCo');
    const { Role, Tenant, User } = await import('../src/models/index.js');
    const X = { crossTenant: true };
    const t = a.user.tenantId;
    const old = (key) => ({ ...LEGACY_ROLES[key], key, tenantId: t, system: true });
    const [manager] = await Role.insertMany(['sales_manager', 'team_leader', 'support_executive', 'read_only'].map(old));
    const m = await addMember(a, 'sales_executive');
    await User.updateOne({ _id: m.id }, { $set: { roleId: manager._id } }).setOptions(X);
    await Role.updateOne({ tenantId: t, key: 'branch_admin' }, { $pull: { permissions: 'champions.view' } }).setOptions(X);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 5 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const by = Object.fromEntries((await Role.find({ tenantId: t }).setOptions(X).lean()).map((r) => [r.key, r]));
    // Nobody had these: gone.
    for (const k of ['team_leader', 'support_executive', 'read_only']) expect(by[k], k).toBeUndefined();
    // Someone has this one: now the company's own role, with the same features and reach.
    expect(by.sales_manager).toMatchObject({ name: 'Sales Manager', system: false, scope: 'all', worksLike: 'sales_admin' });
    // …except deciding leave, which is HR's and the Super Admin's alone from version 9; and like every
    // role it sees the Price List from version 10, Job Vacancies from version 12 and the employee pages of Company Updates
    // (hrms.self: news, events, feedback and complaints) from version 18 (this line was missing 'hrms.self' since the HRMS phase H1 added it), and sending old data (olddata.upload) from version 19.
    expect(by.sales_manager.permissions.sort()).toEqual([...LEGACY_ROLES.sales_manager.permissions.filter((p) => p !== 'leave.approve'), 'price_list.view', 'vacancies.view', 'hrms.self', 'olddata.upload'].sort());
    expect((await api.get(`${V}/leads`).set(m.auth)).status).toBe(200);
    expect(by.branch_admin.permissions).toContain('champions.view');
    expect(by.tenant_admin.permissions).toContain('champions.view');
  });

  it('shows Champions to the Super Admin and Admin staff (their branch), and lets only the Super Admin switch branches', async () => {
    const { org, avadi, guindy, admin, salesA, salesG } = await company('Leaders');
    for (const who of [salesA, salesG]) {
      expect((await api.post(`${V}/leads`).set(who.auth).send({ firstName: 'Board', phone: phone() })).status).toBe(201);
    }
    const leaders = async (auth, branch) => {
      const q = api.get(`${V}/champions?period=month`).set(auth);
      const r = await (branch ? q.set('X-Branch', branch) : q);
      expect(r.status).toBe(200);
      return r.body.data.categories.find((c) => c.key === 'leads').rows.map((x) => x.user.id).sort();
    };
    expect(await leaders(org.auth)).toEqual([salesA.id, salesG.id].sort());
    expect(await leaders(org.auth, guindy)).toEqual([salesG.id]);
    expect(await leaders(admin.auth)).toEqual([salesA.id]); // their branch only
    expect(await leaders(admin.auth, guindy)).toEqual([salesA.id]); // no way out of it
    expect((await api.get(`${V}/champions`).set(salesA.auth)).status).toBe(403);

    // X-Branch counts for the Super Admin only: anyone else sees what their role reaches, and what
    // they add joins their own branch.
    const allRole = (await api.post(`${V}/roles`).set(org.auth).send(LEGACY_ROLES.sales_manager)).body.data.id;
    const email = `all${phone()}@example.com`;
    expect((await api.post(`${V}/users`).set(org.auth).send({ name: 'All Seer', email, roleId: allRole, branchId: avadi, password: 'Passw0rd!' })).status).toBe(201);
    const wide = await login(email);
    const branchOf = (l) => (typeof l.branchId === 'string' ? l.branchId : l.branchId?.id);
    const seen = (await api.get(`${V}/leads?limit=100`).set(wide).set('X-Branch', guindy)).body.data;
    expect(new Set(seen.map(branchOf))).toEqual(new Set([avadi, guindy]));
    const made = await api.post(`${V}/leads`).set(wide).set('X-Branch', guindy).send({ firstName: 'Mine', phone: phone() });
    expect(branchOf(made.body.data)).toBe(avadi);
    const narrowed = (await api.get(`${V}/leads?limit=100`).set(org.auth).set('X-Branch', guindy)).body.data;
    expect(new Set(narrowed.map(branchOf))).toEqual(new Set([guindy]));
  });
});
