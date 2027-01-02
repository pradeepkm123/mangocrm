import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Tenant, User, Role, Session, FileObject, Service } from '../../models/index.js';
import { audit } from '../../services/audit.service.js';
import { notify, loginEnded } from '../../services/notification.service.js';
import { disconnectUserSockets, disconnectTenantSockets } from '../../realtime/socket.js';
import { keepOneAdmin, AdminGuard } from '../../services/admin-guard.js';
import { auditStatus } from '../../services/access-audit.js';
import { eraseFor as eraseLayout } from '../dashlayout/service.js';
import { eraseFor as eraseOldData } from '../olddata/service.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

const X = { crossTenant: true };
export const PURGE_AFTER_DAYS = 30;

/**
 * "Delete old data" categories. Feature modules add theirs with `wipe: [{ key, label, models,
 * fileKinds? }]` in their module object; a key that already exists gains the extra models.
 * Files whose `ref.kind` is one of the category's model names (or fileKinds) are removed too.
 */
const CORE_WIPES = [
  { key: 'billing', label: 'Billing — invoices, quotations, products, stock and payments', models: ['BillingDoc', 'Product', 'StockMove', 'Payment'] },
  { key: 'services', label: 'Tickets, jobs & customers (with photos)', models: ['Service', 'Customer'] },
  { key: 'leads', label: 'Leads & lead activity', models: ['Lead'] },
  { key: 'todos', label: 'To-do tasks', models: ['Task'] },
  { key: 'notifications', label: 'Notifications', models: ['Notification'] },
  { key: 'notes', label: 'Notes', models: ['Note'] },
  { key: 'users', label: 'All staff logins — every Super Admin login stays', models: [], special: 'users' },
];

export async function wipeCategories() {
  const { modules } = await import('../index.js'); // lazy: this module is itself loaded by the registry
  const map = new Map(CORE_WIPES.map((c) => [c.key, { ...c, models: [...c.models], fileKinds: [...(c.fileKinds || [])] }]));
  for (const m of modules) {
    for (const w of m.wipe || []) {
      const cur = map.get(w.key);
      if (cur) { cur.models.push(...(w.models || [])); cur.fileKinds.push(...(w.fileKinds || [])); } else map.set(w.key, { ...w, models: [...(w.models || [])], fileKinds: [...(w.fileKinds || [])] });
    }
  }
  // Only models that exist in this build (a module may not be installed).
  for (const c of map.values()) c.models = [...new Set(c.models)].filter((n) => mongoose.models[n]);
  return [...map.values()].filter((c) => c.models.length || c.special);
}

const isTenantAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'files' });

/** Deletes a stored file for good: its bytes in GridFS and its record. */
async function dropFile(tenantId, id) {
  const f = await FileObject.findOne({ _id: id, tenantId }).setOptions({ ...X, withDeleted: true });
  if (!f) return false;
  await bucket().delete(f.gridId).catch(() => {});
  await FileObject.deleteOne({ _id: f._id, tenantId }).setOptions(X);
  return true;
}

async function checkPassword(ctx, password) {
  const user = await User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId });
  if (!user?.passwordHash || !(await bcrypt.compare(String(password || ''), user.passwordHash))) throw ApiError.badRequest('Your password is not correct');
  return user;
}

async function adminRoleIds(tenantId) {
  return (await Role.find({ tenantId, key: 'tenant_admin' }).select('_id').setOptions(X)).map((r) => r._id);
}

/** Erases a person's details but keeps their work records (shown as removed). */
async function eraseUser(ctx, user) {
  if (user.photoFileId) await dropFile(user.tenantId, user.photoFileId);
  user.name = 'Deleted user';
  user.email = `deleted+${user._id}@deleted.invalid`; // frees the address; no personal data kept
  user.phone = undefined;
  user.title = undefined;
  user.avatarUrl = undefined;
  user.photoFileId = null;
  user.passwordHash = undefined;
  user.status = 'disabled';
  user.deletedAt = new Date();
  user.deletedBy = ctx.userId;
  await user.save();
  await Session.updateMany({ tenantId: user.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await disconnectUserSockets(user._id);
  loginEnded(user.tenantId, user._id); // the phones and browsers they had are forgotten
  await eraseLayout(user.tenantId, user._id); // their dashboard arrangement (modules/dashlayout) goes with them
  await eraseOldData(user.tenantId, user._id); // the uploads they sent stay with Finance; their name goes (modules/olddata)
}

// ---------- Delete my account ----------

export async function deleteMyAccount(ctx, { password }) {
  if (ctx.platformRole === 'superadmin') throw ApiError.badRequest('The platform owner account cannot be deleted here');
  const user = await checkPassword(ctx, password);
  const admins = await adminRoleIds(ctx.tenantId);
  if (admins.some((id) => String(id) === String(user.roleId))) {
    // A Super Admin leaves only while another active one remains, also when two Super Admins delete their accounts at the same moment: the person
    // is switched off first, under the lock of services/admin-guard.js (the erasing below cannot be undone, so it comes after the check).
    await keepOneAdmin(ctx, user, {
      apply: () => User.updateOne({ tenantId: ctx.tenantId, _id: user._id, status: 'active' }, { $set: { status: 'disabled' } }),
      undo: () => User.updateOne({ tenantId: ctx.tenantId, _id: user._id }, { $set: { status: 'active' } }),
      message: 'You are the only Super Admin. Make someone else an admin first, or delete the whole organization in Settings.',
    });
  }
  const openJobs = await Service.countDocuments({ tenantId: ctx.tenantId, technicianId: user._id, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] } });
  const name = user.name;
  await eraseUser(ctx, user);
  await audit(ctx, 'user.self_delete', { entity: 'User', entityId: user._id, summary: `${name} deleted their account${openJobs ? ` (${openJobs} open jobs need a new technician)` : ''}` });
  await auditStatus(ctx, user, 'removed'); // the private record, when the person held the HR lock (access-audit.js)
  const leaders = await User.find({ tenantId: ctx.tenantId, roleId: { $in: admins }, status: 'active' }).select('_id');
  for (const a of leaders) {
    await notify(ctx.tenantId, a._id, { type: 'team', title: `${name} deleted their account`, body: openJobs ? `${openJobs} open job(s) were assigned to them — assign a new technician.` : 'Their work records stay with the organization.', link: openJobs ? '/services' : '/team' });
  }
  return { deleted: true };
}

// ---------- Delete old data ----------

export async function wipeCounts(ctx) {
  if (!isTenantAdmin(ctx)) throw ApiError.forbidden('Only a Super Admin can delete data');
  const cats = await wipeCategories();
  const admins = await adminRoleIds(ctx.tenantId);
  return Promise.all(cats.map(async (c) => ({
    key: c.key,
    label: c.label,
    count: c.special === 'users'
      ? await User.countDocuments({ tenantId: ctx.tenantId, roleId: { $nin: admins } }).setOptions({ withPartners: true })
      : (await Promise.all(c.models.map((n) => mongoose.models[n].countDocuments({ tenantId: ctx.tenantId }).setOptions({ withDeleted: true })))).reduce((a, b) => a + b, 0),
  })));
}

/** Deletes the chosen categories for good. Super Admin only, with password and "DELETE". */
export async function wipe(ctx, { what, password }) {
  if (!isTenantAdmin(ctx)) throw ApiError.forbidden('Only a Super Admin can delete data');
  await checkPassword(ctx, password);
  const cats = (await wipeCategories()).filter((c) => what.includes(c.key));
  if (!cats.length) throw ApiError.badRequest('Choose what to delete');
  const removed = {};
  const fileKinds = new Set();
  for (const c of cats) {
    if (c.special === 'users') {
      const admins = await adminRoleIds(ctx.tenantId);
      // Portal logins of vendors and dealers go with the staff accounts.
      const staff = await User.find({ tenantId: ctx.tenantId, roleId: { $nin: admins } }).setOptions({ withPartners: true });
      for (const u of staff) {
        await auditStatus(ctx, u, 'removed'); // the private record, when the person held the HR lock (access-audit.js): a bulk erase is a change to who holds it
        await eraseUser(ctx, u);
      }
      removed.users = staff.length;
      continue;
    }
    for (const n of c.models) {
      const r = await mongoose.models[n].deleteMany({ tenantId: ctx.tenantId });
      removed[n] = r.deletedCount;
      fileKinds.add(n.toLowerCase());
    }
    for (const k of c.fileKinds) fileKinds.add(k.toLowerCase());
  }
  if (fileKinds.size) {
    const files = await FileObject.find({ tenantId: ctx.tenantId, 'ref.kind': { $exists: true } }).setOptions({ withDeleted: true }).select('_id ref');
    let n = 0;
    for (const f of files) if (fileKinds.has(String(f.ref?.kind).toLowerCase()) && (await dropFile(ctx.tenantId, f._id))) n += 1;
    if (n) removed.files = n;
  }
  await audit(ctx, 'data.wipe', { entity: 'Tenant', entityId: ctx.tenantId, summary: `Deleted old data: ${cats.map((c) => c.key).join(', ')}`, changes: Object.entries(removed).map(([k, v]) => `${k}: ${v}`) });
  return { removed };
}

// ---------- Delete the organization ----------

export async function requestCompanyDeletion(ctx, { password, confirm }) {
  if (!isTenantAdmin(ctx)) throw ApiError.forbidden('Only a Super Admin can delete the organization');
  if (ctx.platformRole === 'superadmin') throw ApiError.badRequest('The platform organization cannot be deleted');
  await checkPassword(ctx, password);
  const tenant = await Tenant.findById(ctx.tenantId);
  if (String(confirm || '').trim().toLowerCase() !== tenant.name.trim().toLowerCase()) throw ApiError.badRequest('Type the organization name exactly to confirm');
  tenant.status = 'deletion_requested';
  tenant.deletionRequestedAt = new Date();
  tenant.deletionRequestedBy = ctx.userId;
  await tenant.save();
  await Session.updateMany({ tenantId: ctx.tenantId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await disconnectTenantSockets(ctx.tenantId);
  await audit(ctx, 'tenant.delete_request', { entity: 'Tenant', entityId: tenant._id, summary: `${ctx.userName} deleted the organization; data is purged after ${PURGE_AFTER_DAYS} days` });
  const owners = await User.find({ platformRole: 'superadmin', status: 'active' }).select('_id tenantId').setOptions(X);
  for (const o of owners) await notify(o.tenantId, o._id, { type: 'platform', title: `${tenant.name} deleted their account`, body: `Data is purged on or after ${new Date(Date.now() + PURGE_AFTER_DAYS * 864e5).toDateString()} unless you restore it.`, link: '/companies' });
  return { deleted: true, purgeAfterDays: PURGE_AFTER_DAYS };
}

const platformTenantGuard = async (tenant) => {
  if (await User.exists({ tenantId: tenant._id, platformRole: 'superadmin' }).setOptions(X)) throw ApiError.badRequest('The platform organization cannot be deleted');
};

export async function restoreCompany(ctx, id) {
  const t = await Tenant.findById(id);
  if (!t) throw ApiError.notFound('Organization not found');
  if (t.status !== 'deletion_requested') throw ApiError.badRequest('This organization is not waiting to be deleted');
  t.status = 'active';
  t.deletionRequestedAt = undefined;
  t.deletionRequestedBy = undefined;
  await t.save();
  await audit(ctx, 'platform.tenant_restore', { entity: 'Tenant', entityId: t._id, summary: `Restored ${t.name}` });
  return { id: String(t._id), status: t.status };
}

/** Removes every record and file of an organization for good. */
export async function purgeTenant(tenantId) {
  const tenant = await Tenant.findById(tenantId);
  if (!tenant) return null;
  await platformTenantGuard(tenant);
  const files = await FileObject.find({ tenantId }).setOptions({ ...X, withDeleted: true }).select('gridId').lean();
  for (const f of files) await bucket().delete(f.gridId).catch(() => {});
  for (const M of Object.values(mongoose.models).filter((m) => m.schema.path('tenantId'))) {
    await M.deleteMany({ tenantId }).setOptions(X);
  }
  // The last-admin lock rows (the company's, and one for each partner's business administrators) have no tenantId path, so the sweep above does not reach them.
  await AdminGuard.deleteOne({ _id: `admins:${tenantId}` });
  await AdminGuard.deleteMany({ _id: { $regex: `^partner-admins:${tenantId}:` } });
  await Tenant.deleteOne({ _id: tenantId });
  logger.info({ tenantId: String(tenantId), name: tenant.name }, 'organization purged');
  return { name: tenant.name, files: files.length };
}

export async function purgeNow(ctx, id, { confirm }) {
  const t = await Tenant.findById(id);
  if (!t) throw ApiError.notFound('Organization not found');
  if (t.status !== 'deletion_requested') throw ApiError.badRequest('Only an organization that asked to be deleted can be deleted for good');
  if (String(confirm || '').trim() !== t.name.trim()) throw ApiError.badRequest('Type the organization name exactly to confirm');
  const r = await purgeTenant(t._id);
  await audit(ctx, 'platform.tenant_purge', { entity: 'Tenant', entityId: t._id, summary: `Deleted ${r.name} and all its data for good (${r.files} files)` });
  return { purged: true };
}

/** Daily: purge organizations whose deletion was requested more than 30 days ago. */
export async function purgeExpired(tenantId, now = new Date()) {
  const t = await Tenant.findById(tenantId);
  if (t?.status !== 'deletion_requested' || !t.deletionRequestedAt) return;
  if (now - t.deletionRequestedAt < PURGE_AFTER_DAYS * 864e5) return;
  await purgeTenant(t._id);
}
