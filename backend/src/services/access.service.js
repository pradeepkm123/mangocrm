import { ALL_PERMISSIONS, SUPER_ADMIN_ONLY } from '../config/permissions.js';
import { Role, User } from '../models/index.js';

/**
 * Effective permissions of one person:
 *   role permissions + the person's grants − the person's revokes.
 * The Super Admin role is never narrowed: it keeps every permission whatever overrides say, so an
 * organization always has someone who can fix roles. Unknown keys are ignored.
 */
export function effectivePermissions(role, user) {
  const base = new Set((role?.permissions || []).filter((p) => ALL_PERMISSIONS.includes(p)));
  if (!role || role.key === 'tenant_admin') return base;
  for (const p of user?.permGrants || []) if (ALL_PERMISSIONS.includes(p)) base.add(p);
  for (const p of user?.permRevokes || []) base.delete(p);
  for (const p of SUPER_ADMIN_ONLY) base.delete(p); // whatever a role or grant says
  return base;
}

/** Smallest overrides that give exactly `wanted` on top of `rolePerms`. */
export function overridesFor(rolePerms, wanted) {
  const r = new Set(rolePerms), w = new Set(wanted);
  return {
    permGrants: [...w].filter((p) => !r.has(p) && ALL_PERMISSIONS.includes(p)).sort(),
    permRevokes: [...r].filter((p) => !w.has(p)).sort(),
  };
}

/** Fields a user query must select for effectivePermissions(). */
export const OVERRIDE_FIELDS = 'roleId permGrants permRevokes';

/**
 * Mongo filter for users whose EFFECTIVE permissions include `perm`: their role has it and they have not
 * had it removed, or it was given to them personally. Super Admins always keep it (overrides never narrow
 * them, and a personal grant on top of that role changes nothing). Combine with other conditions via $and.
 */
export async function permissionFilter(tenantId, perm, { crossTenant = false } = {}) {
  const X = { crossTenant };
  if (!ALL_PERMISSIONS.includes(perm)) return { _id: { $in: [] } };
  const roles = await Role.find({ tenantId, $or: [{ permissions: perm }, { key: 'tenant_admin' }] }).select('_id key permissions').setOptions(X);
  const admin = roles.filter((r) => r.key === 'tenant_admin');
  const withPerm = roles.filter((r) => r.key !== 'tenant_admin' && r.permissions.includes(perm)).map((r) => r._id);
  return {
    $or: [
      { roleId: { $in: admin.filter((r) => r.permissions.includes(perm)).map((r) => r._id) } },
      { roleId: { $in: withPerm }, permRevokes: { $ne: perm } },
      { roleId: { $nin: admin.map((r) => r._id) }, permGrants: perm },
    ],
  };
}

/**
 * Who may hear about a record filed in `branchId`: people whose role covers every branch (the Super
 * Admin and other organization-wide roles), and everyone else only for records of their own branch
 * (or of none). Put it next to permissionFilter, inside `$and`, when telling people about a record.
 */
export async function branchAudience(tenantId, branchId, { crossTenant = false } = {}) {
  if (!branchId) return {};
  const wide = await Role.find({ tenantId, scope: 'all' }).select('_id').setOptions({ crossTenant });
  return { $or: [{ roleId: { $in: wide.map((r) => r._id) } }, { branchId: { $in: [branchId._id || branchId, null] } }] };
}

/**
 * Does this person have the permission? For checks about someone other than the caller (an assignee,
 * a phone's owner). Reads their role and their own overrides. `crossTenant` for token-authenticated routes.
 */
export async function userHasPermission(tenantId, userId, perm, { crossTenant = false } = {}) {
  const X = { crossTenant };
  const user = await User.findOne({ _id: userId?._id || userId, tenantId }).setOptions(X).select(OVERRIDE_FIELDS);
  if (!user) return false;
  const role = await Role.findOne({ _id: user.roleId, tenantId }).setOptions(X).select('key permissions');
  return effectivePermissions(role, user).has(perm);
}
