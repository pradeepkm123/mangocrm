import crypto from 'node:crypto';
import { User, Role } from '../models/index.js';
import { ALL_PERMISSIONS, MODULES, STANDARD_PERMISSIONS, SYSTEM_ROLES, SYSTEM_ROLE_SCOPE, PARTNER_ROLE, permissionCatalog, isAdminRole, roleMayHold } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { assertId } from '../middleware/auth.js';
import { findScoped } from './helpers.js';
import { audit } from './audit.service.js';
import { effectivePermissions, overridesFor, OVERRIDE_FIELDS } from './access.service.js';
import { auditRole, auditGrant, insideLock } from './access-audit.js';
import { refreshTenantSockets, refreshUserSockets } from '../realtime/socket.js';

/**
 * Roles & features.
 * - A role's permissions are what a person gets when they are given the role.
 * - A person can have their own grants and revokes on top (effective = role + grants − revokes).
 * - Saving a role either keeps what existing members had (overrides are written for them
 *   automatically) or gives everyone with the role the new set (overrides on the changed
 *   features are cleared).
 * - Nobody can hand out a permission they do not hold themselves, nor change their own features.
 * - The Super Admin role is locked to every permission.
 * - Powers kept to certain roles (ROLE_ONLY: deciding leave is HR's, running HR is HR's) are left out of any other role
 *   and any other person's features when saved.
 * - Only the Super Admin creates, changes or deletes an admin role (the Super Admin's, HR, Finance, a role that runs a branch,
 *   and a company role that works like one of them) and only the Super Admin makes a role one: the same rule as assigning one
 *   to a person (team.service.js). Someone else with roles.manage shapes the ordinary roles.
 * - A change that touches the HR lock (hrms.manage, hrms.self, a role inside the lock) is also recorded privately
 *   (access-audit.js, hrms.access.*).
 */

const clean = (list) => [...new Set((list || []).filter((p) => ALL_PERMISSIONS.includes(p)))].sort();
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
/** The list without the powers this role may not hold (see ROLE_ONLY). */
const forRole = (role, list) => list.filter((p) => roleMayHold(role, p));
const WORKS_LIKE = Object.keys(STANDARD_PERMISSIONS).filter((k) => k !== 'tenant_admin');
const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';

/** 403 unless the caller is the Super Admin, for anything that creates, changes or deletes an admin role, or makes a role one. */
function assertSuperAdminFor(ctx, what) {
  if (!isSuperAdmin(ctx)) throw ApiError.forbidden(`Only the Super Admin can ${what}`);
}
/** Built-ins in their own order (Super Admin, Admin staff, Sales admin, Sales staff, Technician staff, Support staff). */
const BUILT_IN_ORDER = SYSTEM_ROLES.map((r) => r.key);
const builtInRank = (r) => (r.system ? BUILT_IN_ORDER.indexOf(r.key) : BUILT_IN_ORDER.length);

/** Permissions the caller would hand out that they do not hold: refused (no escalation through roles). */
function assertCanGrant(ctx, keys, what) {
  const missing = keys.filter((p) => !ctx.permissions.has(p));
  if (missing.length) throw ApiError.forbidden(`You cannot give ${what} features you do not have yourself: ${missing.join(', ')}`);
}

export async function listRoles(ctx) {
  // Built-ins first in their own order, then the company's roles oldest first (a stable sort keeps that).
  // The partner portal's hidden role is not one of the company's roles.
  const roles = (await Role.find({ tenantId: ctx.tenantId, key: { $ne: PARTNER_ROLE } }).sort({ system: -1, createdAt: 1, name: 1 })).sort((a, b) => builtInRank(a) - builtInRank(b));
  const counts = await User.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null } }, { $group: { _id: '$roleId', n: { $sum: 1 } } }]);
  const m = new Map(counts.map((c) => [String(c._id), c.n]));
  return {
    roles: roles.map((r) => ({ ...r.toJSON(), users: m.get(String(r._id)) || 0 })),
    catalogue: MODULES,
    catalog: permissionCatalog(),
    standard: STANDARD_PERMISSIONS,
    worksLike: WORKS_LIKE,
  };
}

/**
 * New overrides for one member when their role goes from `before` to `after`.
 * keep = true: their effective permissions stay exactly as they were.
 * keep = false: they get the new role set; overrides on the features that changed are dropped,
 * overrides on other features stay.
 * Either way a member is never left holding, in waiting, a power the role after the change may not hold (ROLE_ONLY: a role that
 * stops working like HR must not leave hrms.manage in its people's grants, or the next change of the role would switch it on again).
 */
function nextOverrides(member, role, before, after, keep, roleAfter = role) {
  const mayHold = (p) => roleMayHold({ key: roleAfter.key, worksLike: roleAfter.worksLike }, p);
  if (keep) return overridesFor(after, [...effectivePermissions({ key: role.key, worksLike: role.worksLike, permissions: before }, member)].filter(mayHold));
  const added = after.filter((p) => !before.includes(p));
  const removed = before.filter((p) => !after.includes(p));
  const grants = (member.permGrants || []).filter((p) => !removed.includes(p) && !after.includes(p) && mayHold(p));
  const revokes = (member.permRevokes || []).filter((p) => !added.includes(p) && after.includes(p));
  return { permGrants: clean(grants), permRevokes: clean(revokes) };
}

async function applyRoleChange(ctx, role, after, keep, roleAfter = role) {
  const before = clean(role.permissions);
  let written = 0;
  if (!sameSet(before, after)) {
    const members = await User.find({ tenantId: ctx.tenantId, roleId: role._id }).select(OVERRIDE_FIELDS);
    for (const u of members) {
      const next = nextOverrides(u, role, before, after, keep, roleAfter);
      if (sameSet(clean(u.permGrants), next.permGrants) && sameSet(clean(u.permRevokes), next.permRevokes)) continue;
      await User.updateOne({ tenantId: ctx.tenantId, _id: u._id }, { $set: next });
      written += 1;
    }
    role.permissions = after;
  }
  return { added: after.filter((p) => !before.includes(p)), removed: before.filter((p) => !after.includes(p)), written };
}

/**
 * Save the whole Roles & features dialog at once.
 *   roles:  [{ id, name?, permissions?, scope?, worksLike?, reset? }]  existing roles to change
 *   create: [{ name, worksLike, permissions? }]                          new custom roles
 *   remove: [id]                                                          custom roles to delete (must be empty)
 *   applyToExisting: false keeps what current members have; true gives them the new set.
 * Everything is checked before anything is written.
 */
export async function saveRoles(ctx, { roles = [], create = [], remove = [], applyToExisting = false }) {
  const all = await Role.find({ tenantId: ctx.tenantId, key: { $ne: PARTNER_ROLE } });
  const byId = new Map(all.map((r) => [String(r._id), r]));
  const names = new Set(all.filter((r) => !remove.includes(String(r._id))).map((r) => r.name.trim().toLowerCase()));
  const plan = [];

  for (const e of roles) {
    const role = byId.get(String(e.id));
    if (!role) throw ApiError.badRequest('Role not found');
    if (remove.includes(String(role._id))) continue;
    const before = clean(role.permissions);
    let after = e.permissions ? clean(e.permissions) : before;
    let scope = e.scope || role.scope;
    if (e.reset) {
      if (!role.system) throw ApiError.badRequest('Only built-in roles have a standard set');
      after = clean(STANDARD_PERMISSIONS[role.key]);
      scope = SYSTEM_ROLE_SCOPE[role.key];
    }
    if (role.key === 'tenant_admin') {
      if (!sameSet(before, after) || scope !== role.scope) throw ApiError.badRequest('The Super Admin role always has every feature');
      continue;
    }
    let worksLike = role.worksLike;
    if (e.worksLike !== undefined && !role.system) {
      if (!WORKS_LIKE.includes(e.worksLike)) throw ApiError.badRequest('Pick the built-in role this role works like');
      worksLike = e.worksLike;
      if (!e.scope) scope = SYSTEM_ROLE_SCOPE[worksLike];
    }
    after = forRole({ key: role.key, worksLike }, after);
    const name = e.name?.trim() || role.name;
    if (name.toLowerCase() !== role.name.trim().toLowerCase()) {
      if (names.has(name.toLowerCase())) throw ApiError.conflict(`A role named "${name}" already exists`);
      names.add(name.toLowerCase());
    }
    // Only the Super Admin shapes an admin role, or makes a role one (the same rule as giving one to a person: team.service.js).
    const changed = !sameSet(before, after) || scope !== role.scope || (worksLike || null) !== (role.worksLike || null) || name !== role.name;
    if (changed && !isSuperAdmin(ctx)) {
      if (isAdminRole(role)) assertSuperAdminFor(ctx, 'change an admin role');
      if (isAdminRole({ key: role.key, scope, worksLike })) assertSuperAdminFor(ctx, 'make a role an admin role');
    }
    assertCanGrant(ctx, after.filter((p) => !before.includes(p)), `the ${role.name} role`);
    plan.push({ role, before, after, scope, worksLike, name, reset: !!e.reset });
  }

  const fresh = [];
  for (const c of create) {
    const name = c.name.trim();
    if (names.has(name.toLowerCase())) throw ApiError.conflict(`A role named "${name}" already exists`);
    names.add(name.toLowerCase());
    if (!WORKS_LIKE.includes(c.worksLike)) throw ApiError.badRequest('Pick the built-in role this role works like');
    if (isAdminRole({ worksLike: c.worksLike, scope: SYSTEM_ROLE_SCOPE[c.worksLike] })) assertSuperAdminFor(ctx, 'create an admin role');
    const base = all.find((r) => r.key === c.worksLike);
    const permissions = forRole({ worksLike: c.worksLike }, clean(c.permissions ?? base?.permissions ?? STANDARD_PERMISSIONS[c.worksLike]));
    assertCanGrant(ctx, permissions, `the new ${name} role`);
    fresh.push({ name, worksLike: c.worksLike, scope: SYSTEM_ROLE_SCOPE[c.worksLike], permissions });
  }

  const doomed = [];
  for (const id of remove) {
    const role = byId.get(String(id));
    if (!role) throw ApiError.badRequest('Role not found');
    if (role.system) throw ApiError.badRequest('Built-in roles cannot be deleted');
    if (isAdminRole(role)) assertSuperAdminFor(ctx, 'delete an admin role');
    if (await User.exists({ tenantId: ctx.tenantId, roleId: role._id })) throw ApiError.conflict(`Move the people with the ${role.name} role to another role first`);
    doomed.push(role);
  }

  // ---- write ----
  const changes = [];
  let written = 0;
  const recorded = [];
  for (const p of plan) {
    const was = { name: p.role.name, scope: p.role.scope, worksLike: p.role.worksLike || null, inside: insideLock(p.role) };
    const r = await applyRoleChange(ctx, p.role, p.after, !applyToExisting, { key: p.role.key, worksLike: p.worksLike });
    written += r.written;
    const renamed = p.name !== p.role.name;
    if (renamed) p.role.name = p.name;
    if (p.scope !== p.role.scope) p.role.scope = p.scope;
    if ((p.worksLike || null) !== (p.role.worksLike || null)) p.role.worksLike = p.worksLike;
    if (p.role.isModified()) {
      await p.role.save();
      changes.push({ id: String(p.role._id), name: p.role.name, added: r.added, removed: r.removed, reset: p.reset, ...(renamed ? { renamed: true } : {}) });
      const what = [p.reset && 'reset', (r.added.length || r.removed.length) && 'permissions', p.role.scope !== was.scope && 'scope', (p.role.worksLike || null) !== was.worksLike && 'worksLike', renamed && 'renamed'].filter(Boolean);
      recorded.push({ role: p.role, what, before: p.before, after: p.after, wasInside: was.inside });
    }
  }
  for (const f of fresh) {
    const role = await Role.create({ ...f, tenantId: ctx.tenantId, key: `custom_${crypto.randomBytes(4).toString('hex')}`, system: false });
    changes.push({ id: String(role._id), name: role.name, created: true, worksLike: f.worksLike, features: f.permissions.length });
    recorded.push({ role, what: ['created'], before: [], after: f.permissions, created: true });
  }
  for (const role of doomed) {
    await Role.deleteOne({ tenantId: ctx.tenantId, _id: role._id });
    changes.push({ id: String(role._id), name: role.name, deleted: true });
    recorded.push({ role, what: ['deleted'], before: clean(role.permissions), after: [], wasInside: insideLock(role) });
  }
  for (const x of recorded) for (const what of x.what) await auditRole(ctx, x.role, { what, before: x.before, after: x.after, created: x.created, wasInside: x.wasInside });
  if (changes.length) {
    const parts = changes.map((c) => (c.created ? `created ${c.name}` : c.deleted ? `deleted ${c.name}` : `${c.name}${c.reset ? ' (reset to standard)' : ''} +${c.added.length} −${c.removed.length}`));
    await audit(ctx, 'roles.save', {
      entity: 'Role',
      summary: `Saved roles: ${parts.join(', ')}. ${applyToExisting ? 'People who already had the role got the new features' : 'People who already had the role kept their features'}.`,
      changes: { roles: changes, applyToExisting, peopleUpdated: written },
    });
  }
  // What a role may do changed: the open sockets of the company take the rooms their logins now have (realtime/socket.js).
  if (changes.length) await refreshTenantSockets(ctx.tenantId);
  return { ...(await listRoles(ctx)), saved: changes.length, peopleUpdated: written };
}

/** POST /roles: one custom role. `worksLike` sets its data scope and starting checklist. */
export async function createRole(ctx, data) {
  const worksLike = data.worksLike || null;
  if (worksLike && !WORKS_LIKE.includes(worksLike)) throw ApiError.badRequest('Pick the built-in role this role works like');
  const base = worksLike ? await Role.findOne({ tenantId: ctx.tenantId, key: worksLike }) : null;
  const permissions = forRole({ worksLike }, clean(data.permissions ?? base?.permissions ?? []));
  const scope = data.scope || (worksLike ? SYSTEM_ROLE_SCOPE[worksLike] : 'own');
  if (isAdminRole({ worksLike, scope })) assertSuperAdminFor(ctx, 'create an admin role');
  assertCanGrant(ctx, permissions, 'a role');
  const role = await Role.create({
    name: data.name, permissions, worksLike, scope,
    tenantId: ctx.tenantId, key: `custom_${crypto.randomBytes(4).toString('hex')}`, system: false,
  });
  await auditRole(ctx, role, { created: true, before: [], after: permissions });
  await audit(ctx, 'role.create', { entity: 'Role', entityId: role._id, summary: `Created role ${role.name}` });
  return role;
}

/** PUT /roles/:id: one role. Existing members get the new set unless applyToExisting is false. */
export async function updateRole(ctx, id, data) {
  const role = await findScoped(Role, ctx, id);
  if (role.key === 'tenant_admin') throw ApiError.badRequest('The Super Admin role always has every permission');
  await saveRoles(ctx, { roles: [{ id: String(role._id), name: data.name, scope: data.scope, permissions: data.permissions }], applyToExisting: data.applyToExisting ?? true });
  return Role.findOne({ tenantId: ctx.tenantId, _id: role._id });
}

export async function removeRole(ctx, id) {
  const role = await findScoped(Role, ctx, id);
  if (role.system) throw ApiError.badRequest('System roles cannot be deleted');
  if (isAdminRole(role)) assertSuperAdminFor(ctx, 'delete an admin role');
  if (await User.exists({ tenantId: ctx.tenantId, roleId: role._id })) throw ApiError.conflict('Move users to another role first');
  await Role.deleteOne({ tenantId: ctx.tenantId, _id: role._id });
  await auditRole(ctx, role, { what: 'deleted', before: clean(role.permissions), after: [], wasInside: insideLock(role) });
  await audit(ctx, 'role.delete', { entity: 'Role', entityId: role._id, summary: `Deleted role ${role.name}` });
}

// ---------------- One person's features ----------------

async function loadMember(ctx, id) {
  // Someone held to a branch only reaches the people of their branch.
  const mine = ctx.branchLocked ? { branchId: ctx.homeBranchId } : {};
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...mine }).select(`name status platformRole tradePartnerId ${OVERRIDE_FIELDS}`);
  // A partner portal login has no features to give: it is managed on its vendor's page.
  if (!user || user.tradePartnerId) throw ApiError.notFound('User not found');
  const role = await Role.findOne({ tenantId: ctx.tenantId, _id: user.roleId });
  return { user, role };
}

function featuresView(ctx, user, role) {
  const self = String(user._id) === String(ctx.userId);
  const admin = role?.key === 'tenant_admin';
  return {
    userId: String(user._id),
    name: user.name,
    role: role ? { id: String(role._id), name: role.name, key: role.key, worksLike: role.worksLike || null, permissions: clean(role.permissions) } : null,
    grants: clean(user.permGrants),
    revokes: clean(user.permRevokes).filter((p) => role?.permissions.includes(p)),
    effective: [...effectivePermissions(role, user)].sort(),
    locked: admin ? 'admin' : self ? 'self' : null,
  };
}

export async function memberFeatures(ctx, id) {
  const { user, role } = await loadMember(ctx, id);
  return featuresView(ctx, user, role);
}

/**
 * Set one person's features: `permissions` is the full set they should have (stored as grants and
 * revokes against their role), or `reset` to follow the role again. Only roles.manage (route), never
 * for oneself, never for a Super Admin, and never handing out what the caller does not hold.
 */
export async function setMemberFeatures(ctx, id, { permissions, reset }) {
  const { user, role } = await loadMember(ctx, id);
  if (String(user._id) === String(ctx.userId)) throw ApiError.forbidden('You cannot change your own features. Ask another administrator.');
  if (!role) throw ApiError.badRequest('This person has no role');
  if (role.key === 'tenant_admin') throw ApiError.badRequest('A Super Admin always has every feature');
  if (isAdminRole(role) && ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin can change an admin');
  const current = effectivePermissions(role, user);
  const next = reset ? { permGrants: [], permRevokes: [] } : overridesFor(clean(role.permissions), forRole(role, clean(permissions)));
  const wanted = effectivePermissions(role, next);
  assertCanGrant(ctx, [...wanted].filter((p) => !current.has(p)), 'other people');
  await User.updateOne({ tenantId: ctx.tenantId, _id: user._id }, { $set: next });
  await refreshUserSockets(user._id);
  const granted = [...wanted].filter((p) => !current.has(p)), taken = [...current].filter((p) => !wanted.has(p));
  await audit(ctx, reset ? 'user.features_reset' : 'user.features', {
    entity: 'User', entityId: user._id,
    summary: reset ? `Reset ${user.name}'s features to the ${role.name} role` : `Changed ${user.name}'s features: +${granted.length} −${taken.length}`,
    changes: { granted, removed: taken, grants: next.permGrants, revokes: next.permRevokes },
  });
  await auditGrant(ctx, user, role, { granted, taken, reset: Boolean(reset) });
  user.permGrants = next.permGrants; user.permRevokes = next.permRevokes;
  return featuresView(ctx, user, role);
}
