import { Tenant, Role } from '../models/index.js';
import { ALL_PERMISSIONS, PERM_VERSION, ROLE_ADDITIONS, SYSTEM_ROLES, RENAMED_ROLES } from '../config/permissions.js';
import { logger } from '../utils/logger.js';

const X = { crossTenant: true };

/**
 * Upgrades organizations created before the current permission catalogue version:
 * - grants each system role the permissions added for it in later versions,
 *   without removing anything an administrator changed;
 * - Super Admin gets every permission, Read-only every `.view` permission;
 * - creates system roles that did not exist yet (e.g. Support staff, Admin staff, Sales admin);
 * - gives renamed system roles their new default name, unless an administrator renamed them.
 * Idempotent: each tenant records the version it was upgraded to.
 */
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
      else if (def.key === 'read_only') add = ALL_PERMISSIONS.filter((p) => p.endsWith('.view'));
      else for (const [v, byRole] of Object.entries(ROLE_ADDITIONS)) if (Number(v) > version) add.push(...(byRole[def.key] || []));
      if (add.length) await Role.updateOne({ _id: existing._id, tenantId: t._id }, { $addToSet: { permissions: { $each: add } } }).setOptions(X);
      if (RENAMED_ROLES[def.key] && existing.name === RENAMED_ROLES[def.key]) {
        await Role.updateOne({ _id: existing._id, tenantId: t._id }, { $set: { name: def.name } }).setOptions(X);
      }
    }
    await Tenant.updateOne({ _id: t._id }, { $set: { 'settings.permVersion': PERM_VERSION } }).setOptions(X);
    logger.info({ tenant: String(t._id), from: version, to: PERM_VERSION }, 'Upgraded system roles');
  }
  return tenants.length;
}
