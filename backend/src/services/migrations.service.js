import { Tenant, Role, User } from '../models/index.js';
import { ALL_PERMISSIONS, PERM_VERSION, ROLE_ADDITIONS, EVERY_ROLE_ADDITIONS, SYSTEM_ROLES, RENAMED_ROLES, RETIRED_ROLES, ROLE_ONLY, PARTNER_ROLE, roleMayHold } from '../config/permissions.js';
import { logger } from '../utils/logger.js';

const X = { crossTenant: true };

/** The built-in role a retired one that people still have is closest to (its starting checklist in Roles & features). */
const RETIRED_WORKS_LIKE = { sales_manager: 'sales_admin', team_leader: 'sales_admin', support_executive: 'branch_admin', read_only: 'staff' };

/**
 * Upgrades organizations created before the current permission catalogue version:
 * - grants each system role the permissions added for it in later versions,
 *   without removing anything an administrator changed;
 * - Super Admin gets every permission;
 * - creates system roles that did not exist yet (e.g. Support staff, Admin staff, Sales admin);
 * - gives renamed system roles their new default name, unless an administrator renamed them;
 * - retires the dropped built-in roles (RETIRED_ROLES): deleted where nobody has them, otherwise kept
 *   as the company's own role (same features and reach) so nobody loses access;
 * - (version 9) takes powers kept to certain roles (ROLE_ONLY: deciding leave is HR's and the Super
 *   Admin's) away from every other role and person, so Roles & features shows what really applies;
 * - gives every role, the company's own roles included, the permissions added for all of them in later
 *   versions (EVERY_ROLE_ADDITIONS, e.g. version 10: seeing the Price List; version 12: Job Vacancies).
 * Idempotent: each tenant records the version it was upgraded to.
 */
/** Removes each ROLE_ONLY power from the roles, and the personal grants, that may not hold it. */
async function dropKeptPowers(tenantId) {
  const roles = await Role.find({ tenantId }).select('_id key worksLike').setOptions(X);
  for (const perm of Object.keys(ROLE_ONLY)) {
    const others = roles.filter((r) => !roleMayHold(r, perm)).map((r) => r._id);
    if (!others.length) continue;
    await Role.updateMany({ tenantId, _id: { $in: others } }, { $pull: { permissions: perm } }).setOptions(X);
    await User.updateMany({ tenantId, roleId: { $in: others } }, { $pull: { permGrants: perm } }).setOptions({ ...X, withDeleted: true });
  }
}

export async function upgradeTenantRoles() {
  const tenants = await Tenant.find({ $or: [{ 'settings.permVersion': { $lt: PERM_VERSION } }, { 'settings.permVersion': { $exists: false } }] }).setOptions(X);
  for (const t of tenants) {
    // Read the stored value: Mongoose would fill in the schema default for a missing field.
    const raw = await Tenant.collection.findOne({ _id: t._id }, { projection: { 'settings.permVersion': 1 } });
    const version = raw?.settings?.permVersion ?? 1;
    const roles = await Role.find({ tenantId: t._id, system: true }).setOptions(X);
    const byKey = new Map(roles.map((r) => [r.key, r]));
    for (const def of SYSTEM_ROLES) {
      const existing = byKey.get(def.key);
      if (!existing) {
        await Role.create({ ...def, tenantId: t._id, system: true });
        continue;
      }
      let add = [];
      if (def.key === 'tenant_admin') add = ALL_PERMISSIONS;
      else for (const [v, byRole] of Object.entries(ROLE_ADDITIONS)) if (Number(v) > version) add.push(...(byRole[def.key] || []));
      if (add.length) await Role.updateOne({ _id: existing._id, tenantId: t._id }, { $addToSet: { permissions: { $each: add } } }).setOptions(X);
      if (RENAMED_ROLES[def.key] && existing.name === RENAMED_ROLES[def.key]) {
        await Role.updateOne({ _id: existing._id, tenantId: t._id }, { $set: { name: def.name } }).setOptions(X);
      }
    }
    for (const r of roles.filter((x) => RETIRED_ROLES.includes(x.key))) {
      if (await User.exists({ tenantId: t._id, roleId: r._id }).setOptions(X)) {
        await Role.updateOne({ _id: r._id, tenantId: t._id }, { $set: { system: false, worksLike: RETIRED_WORKS_LIKE[r.key] } }).setOptions(X);
      } else {
        await Role.deleteOne({ _id: r._id, tenantId: t._id }).setOptions(X);
      }
    }
    if (version < 9) await dropKeptPowers(t._id);
    const forAll = Object.entries(EVERY_ROLE_ADDITIONS).filter(([v]) => Number(v) > version).flatMap(([, perms]) => perms);
    // Not the partner portal's hidden role: it holds no permission.
    if (forAll.length) await Role.updateMany({ tenantId: t._id, key: { $nin: ['tenant_admin', PARTNER_ROLE] } }, { $addToSet: { permissions: { $each: forAll } } }).setOptions(X);
    await Tenant.updateOne({ _id: t._id }, { $set: { 'settings.permVersion': PERM_VERSION } }).setOptions(X);
    logger.info({ tenant: String(t._id), from: version, to: PERM_VERSION }, 'Upgraded system roles');
  }
  return tenants.length;
}
