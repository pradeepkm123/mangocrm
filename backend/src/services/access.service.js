import { ALL_PERMISSIONS } from '../config/permissions.js';
import { Role, User } from '../models/index.js';

/**
 * Effective permissions of one person:
 *   role permissions + the person's grants − the person's revokes.
 * The Tenant Admin role is never narrowed: it keeps every permission whatever overrides say, so an
 * organization always has someone who can fix roles. Unknown keys are ignored.
 */
export function effectivePermissions(role, user) {
  const base = new Set((role?.permissions || []).filter((p) => ALL_PERMISSIONS.includes(p)));
  if (!role || role.key === 'tenant_admin') return base;
  for (const p of user?.permGrants || []) if (ALL_PERMISSIONS.includes(p)) base.add(p);
  for (const p of user?.permRevokes || []) base.delete(p);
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
