import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { LEGACY_ROLES } from './legacy-roles.js';

useTestApp();

const rolesOf = async (org) => (await api.get('/api/v1/roles').set(org.auth)).body.data;
// A built-in role by key, or a retired one (helpers.addMember adds those as the company's own role) by name.
const roleBy = async (org, key) => (await rolesOf(org)).roles.find((r) => r.key === key || (LEGACY_ROLES[key] && r.name === LEGACY_ROLES[key].name));
const me = async (m) => (await api.get('/api/v1/auth/me').set(m.auth)).body.data;
const features = async (org, id) => (await api.get(`/api/v1/users/${id}/features`).set(org.auth)).body.data;
const lead = (org, firstName, assigneeId) => api.post('/api/v1/leads').set(org.auth).send({ firstName, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, assigneeId });
const saveRoles = (org, body) => api.put('/api/v1/roles').set(org.auth).send(body);

describe('roles & features catalog', () => {
  it('lists every role with people counts, the grouped checklist and the shipped defaults', async () => {
    const org = await newOrg('Catalog');
    await addMember(org, 'sales_executive');
    const data = await rolesOf(org);
    expect(data.catalog.groups.slice(0, 6)).toEqual(['Menus', 'Actions', 'Billing', 'Settings lists', 'Attendance & pay', 'Features']);
    const keys = data.catalog.items.map((i) => i.key);
    // Every enforced permission is in the checklist exactly once, and nothing else — except the
    // Super Admin's own powers (creating accounts, changing the Price List, connecting the inventory
    // software), which no other role can be given.
    expect(new Set(keys).size).toBe(keys.length);
    const enforced = Object.entries(data.catalogue).flatMap(([m, a]) => a.map((x) => `${m}.${x}`));
    expect(keys.sort()).toEqual(enforced.filter((k) => !['team.create', 'price_list.manage', 'warehouse.manage'].includes(k)).sort());
    expect(data.catalog.items.find((i) => i.key === 'tasks.assign').group).toBe('Features');
    expect(data.roles.find((r) => r.key === 'sales_executive').users).toBe(1);
    expect(data.standard.technician).toContain('services.edit');
  });
});

describe('per-person features', () => {
  it('adds grants and removes revokes on top of the role, enforced on real routes', async () => {
    const org = await newOrg('Grants');
    const s = await addMember(org, 'sales_executive');
    expect((await api.get('/api/v1/leads/export').set(s.auth)).status).toBe(403);
    const base = await features(org, s.id);
    expect(base.grants).toEqual([]);
    expect(base.locked).toBe(null);

    const wanted = [...base.effective.filter((p) => p !== 'leads.view'), 'leads.export'];
    const put = await api.put(`/api/v1/users/${s.id}/features`).set(org.auth).send({ permissions: wanted });
    expect(put.status).toBe(200);
    expect(put.body.data.grants).toEqual(['leads.export']);
    expect(put.body.data.revokes).toEqual(['leads.view']);
    expect((await api.get('/api/v1/leads/export').set(s.auth)).status).toBe(200);
    expect((await api.get('/api/v1/leads').set(s.auth)).status).toBe(403);
    const perms = (await me(s)).permissions;
    expect(perms).toContain('leads.export');
    expect(perms).not.toContain('leads.view');

    const reset = await api.put(`/api/v1/users/${s.id}/features`).set(org.auth).send({ reset: true });
    expect(reset.body.data.grants).toEqual([]);
    expect((await api.get('/api/v1/leads').set(s.auth)).status).toBe(200);
    expect((await api.get('/api/v1/leads/export').set(s.auth)).status).toBe(403);

    const log = await api.get('/api/v1/audit-logs').set(org.auth);
    expect(log.body.data.map((a) => a.action)).toEqual(expect.arrayContaining(['user.features', 'user.features_reset']));
  });

  it('drops one-person overrides when the person moves to another role', async () => {
    const org = await newOrg('Move');
    const s = await addMember(org, 'sales_executive');
    await api.put(`/api/v1/users/${s.id}/features`).set(org.auth).send({ permissions: ['leads.view', 'leads.export'] });
    const tl = await roleBy(org, 'technician');
    expect((await api.patch(`/api/v1/users/${s.id}`).set(org.auth).send({ roleId: tl.id })).status).toBe(200);
    const f = await features(org, s.id);
    expect(f.grants).toEqual([]);
    expect(f.revokes).toEqual([]);
    expect(f.effective).toEqual([...tl.permissions].sort());
  });
});

describe('saving roles: "also give these features to people who already have the role"', () => {
  it('Off keeps what existing people had; new people get the new set', async () => {
    const org = await newOrg('ToggleOff');
    const a = await addMember(org, 'sales_executive');
    const role = await roleBy(org, 'sales_executive');
    const next = [...role.permissions.filter((p) => p !== 'billing.create'), 'leads.export'];
    const r = await saveRoles(org, { applyToExisting: false, roles: [{ id: role.id, permissions: next }] });
    expect(r.status).toBe(200);
    expect(r.body.data.peopleUpdated).toBe(1);

    // A keeps billing.create and does not get leads.export, through automatic overrides.
    const fa = await features(org, a.id);
    expect(fa.grants).toEqual(['billing.create']);
    expect(fa.revokes).toEqual(['leads.export']);
    expect((await api.get('/api/v1/leads/export').set(a.auth)).status).toBe(403);
    expect((await me(a)).permissions).toContain('billing.create');

    // Someone given the role now gets the new set.
    const c = await addMember(org, 'sales_executive');
    expect((await api.get('/api/v1/leads/export').set(c.auth)).status).toBe(200);
    expect((await me(c)).permissions).not.toContain('billing.create');

    const log = await api.get('/api/v1/audit-logs').set(org.auth);
    const entry = log.body.data.find((x) => x.action === 'roles.save');
    expect(entry.summary).toMatch(/kept their features/);
  });

  it('On gives everyone with the role the new set and clears the overrides that conflict', async () => {
    const org = await newOrg('ToggleOn');
    const a = await addMember(org, 'sales_executive');
    const b = await addMember(org, 'sales_executive');
    const role = await roleBy(org, 'sales_executive');
    // A: personally revoked leads.edit (soon added again by the role) and granted leads.export (soon dropped).
    // B: personally revoked customers.edit, unrelated to the change.
    await api.put(`/api/v1/users/${a.id}/features`).set(org.auth).send({ permissions: [...role.permissions.filter((p) => p !== 'leads.edit'), 'leads.export'] });
    await api.put(`/api/v1/users/${b.id}/features`).set(org.auth).send({ permissions: role.permissions.filter((p) => p !== 'customers.edit') });

    // The role first loses leads.edit and gains leads.export for everyone…
    const mid = [...role.permissions.filter((p) => p !== 'leads.edit'), 'leads.export'];
    expect((await saveRoles(org, { applyToExisting: true, roles: [{ id: role.id, permissions: mid }] })).status).toBe(200);
    // …then gets leads.edit back and loses leads.export, again for everyone.
    expect((await saveRoles(org, { applyToExisting: true, roles: [{ id: role.id, permissions: role.permissions }] })).status).toBe(200);

    const fa = await features(org, a.id);
    expect(fa.grants).toEqual([]);
    expect(fa.revokes).toEqual([]);
    expect((await api.get('/api/v1/leads/export').set(a.auth)).status).toBe(403);
    expect((await me(a)).permissions).toContain('leads.edit');
    const fb = await features(org, b.id);
    expect(fb.revokes).toEqual(['customers.edit']);
  });

  it('resets a built-in role to the shipped standard', async () => {
    const org = await newOrg('Reset');
    const t = await addMember(org, 'technician');
    const role = await roleBy(org, 'technician');
    await saveRoles(org, { applyToExisting: true, roles: [{ id: role.id, permissions: role.permissions.filter((p) => p !== 'services.edit').concat('reports.view') }] });
    expect((await me(t)).permissions).not.toContain('services.edit');
    const r = await saveRoles(org, { applyToExisting: true, roles: [{ id: role.id, reset: true }] });
    expect(r.status).toBe(200);
    const after = r.body.data.roles.find((x) => x.key === 'technician');
    expect([...after.permissions].sort()).toEqual([...r.body.data.standard.technician].sort());
    expect((await me(t)).permissions).toContain('services.edit');
    expect((await me(t)).permissions).not.toContain('reports.view');
    // Custom roles have no standard set.
    const c = await api.post('/api/v1/roles').set(org.auth).send({ name: 'Helper', worksLike: 'staff' });
    expect((await saveRoles(org, { roles: [{ id: c.body.data.id, reset: true }] })).status).toBe(400);
  });

  it('creates a custom role that works like a built-in one (data scope and starting checklist), and deletes it when empty', async () => {
    const org = await newOrg('Custom');
    const r = await saveRoles(org, { create: [{ name: 'Marketing Executive', worksLike: 'sales_executive' }, { name: 'Zone Lead', worksLike: 'branch_admin' }] });
    expect(r.status).toBe(200);
    const mk = r.body.data.roles.find((x) => x.name === 'Marketing Executive');
    const se = r.body.data.roles.find((x) => x.key === 'sales_executive');
    expect(mk.scope).toBe('own');
    expect(mk.worksLike).toBe('sales_executive');
    expect([...mk.permissions].sort()).toEqual([...se.permissions].sort());
    expect(r.body.data.roles.find((x) => x.name === 'Zone Lead').scope).toBe('branch');
    expect((await saveRoles(org, { create: [{ name: 'marketing executive', worksLike: 'staff' }] })).status).toBe(409);
    expect((await saveRoles(org, { create: [{ name: 'Boss', worksLike: 'tenant_admin' }] })).status).toBe(400);
    // Only the five built-ins can be worked like; the retired ones are gone.
    expect((await saveRoles(org, { create: [{ name: 'Old Lead', worksLike: 'team_leader' }] })).status).toBe(400);

    // A person in the custom role sees only their own leads (works like Sales Executive).
    const m = await addMember(org, mk.key);
    const other = await addMember(org, 'sales_executive');
    await lead(org, 'Mine', m.id);
    await lead(org, 'Theirs', other.id);
    const seen = await api.get('/api/v1/leads').set(m.auth);
    expect(seen.status).toBe(200);
    expect(seen.body.data.map((l) => l.firstName)).toEqual(['Mine']);

    expect((await saveRoles(org, { remove: [mk.id] })).status).toBe(409);
    const zone = r.body.data.roles.find((x) => x.name === 'Zone Lead');
    const del = await saveRoles(org, { remove: [zone.id] });
    expect(del.status).toBe(200);
    expect(del.body.data.roles.some((x) => x.id === zone.id)).toBe(false);
    const sys = await roleBy(org, 'staff');
    expect((await saveRoles(org, { remove: [sys.id] })).status).toBe(400);
  });
});

describe('no escalation', () => {
  it('keeps the Tenant Admin role and admins locked to everything', async () => {
    const org = await newOrg('Locked');
    const admin = await roleBy(org, 'tenant_admin');
    expect((await saveRoles(org, { roles: [{ id: admin.id, permissions: ['dashboard.view'] }] })).status).toBe(400);
    expect((await api.put(`/api/v1/roles/${admin.id}`).set(org.auth).send({ name: 'Admin', scope: 'all', permissions: [] })).status).toBe(400);
    const other = await addMember(org, 'tenant_admin');
    const f = await features(org, other.id);
    expect(f.locked).toBe('admin');
    expect((await api.put(`/api/v1/users/${other.id}/features`).set(org.auth).send({ permissions: ['dashboard.view'] })).status).toBe(400);
    expect((await me(other)).permissions).toContain('roles.manage');
  });

  it('never lets anyone grant themselves anything or hand out what they do not hold', async () => {
    const org = await newOrg('Escalate');
    const mgr = await addMember(org, 'sales_manager');
    const s = await addMember(org, 'sales_executive');
    // Without roles.manage: no role or feature changes at all.
    expect((await api.put(`/api/v1/users/${s.id}/features`).set(mgr.auth).send({ permissions: ['leads.view'] })).status).toBe(403);
    expect((await api.put('/api/v1/roles').set(s.auth).send({ roles: [] })).status).toBe(403);
    expect((await api.put(`/api/v1/users/${s.id}/features`).set(s.auth).send({ permissions: ['settings.manage'] })).status).toBe(403);

    // The admin gives the manager roles.manage personally.
    const mf = await features(org, mgr.id);
    await api.put(`/api/v1/users/${mgr.id}/features`).set(org.auth).send({ permissions: [...mf.effective, 'roles.manage'] });
    expect((await me(mgr)).permissions).toContain('roles.manage');

    // Not for themselves…
    expect((await api.put(`/api/v1/users/${mgr.id}/features`).set(mgr.auth).send({ permissions: [...mf.effective, 'roles.manage', 'settings.manage'] })).status).toBe(403);
    expect((await api.put(`/api/v1/users/${mgr.id}/features`).set(mgr.auth).send({ reset: true })).status).toBe(403);
    // …not through their own role or a new role…
    const sm = await roleBy(org, 'sales_manager');
    expect((await saveRoles(mgr, { roles: [{ id: sm.id, permissions: [...sm.permissions, 'settings.manage'] }] })).status).toBe(403);
    expect((await saveRoles(mgr, { create: [{ name: 'Shadow admin', worksLike: 'staff', permissions: ['settings.manage'] }] })).status).toBe(403);
    expect((await api.post('/api/v1/roles').set(mgr.auth).send({ name: 'Shadow', permissions: ['audit.view'] })).status).toBe(403);
    // …and not to others beyond what they hold.
    const sf = await features(org, s.id);
    expect((await api.put(`/api/v1/users/${s.id}/features`).set(mgr.auth).send({ permissions: [...sf.effective, 'settings.manage'] })).status).toBe(403);
    // What they do hold they may give.
    expect((await api.put(`/api/v1/users/${s.id}/features`).set(mgr.auth).send({ permissions: [...sf.effective, 'leads.export'] })).status).toBe(200);
    expect((await me(s)).permissions).not.toContain('settings.manage');

    // Overrides cannot be smuggled in through the member edit form.
    await api.patch(`/api/v1/users/${s.id}`).set(org.auth).send({ name: 'Renamed', permGrants: ['settings.manage'] });
    expect((await me(s)).permissions).not.toContain('settings.manage');
  });

  it('applies a person’s revoke to checks made about them (technician picker)', async () => {
    const org = await newOrg('Picker');
    const t = await addMember(org, 'technician');
    const list = async () => (await api.get('/api/v1/services/technicians').set(org.auth)).body.data.map((x) => x.id);
    expect(await list()).toContain(t.id);
    const f = await features(org, t.id);
    await api.put(`/api/v1/users/${t.id}/features`).set(org.auth).send({ permissions: f.effective.filter((p) => p !== 'services.edit') });
    expect(await list()).not.toContain(t.id);
  });
});
