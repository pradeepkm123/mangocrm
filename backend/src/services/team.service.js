import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { User, Role, Tenant, Lead, Service, Task, Session } from '../models/index.js';
import { PLANS, ALL_PERMISSIONS, MODULES } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { assertId } from '../middleware/auth.js';
import { findScoped, assertTenantUser } from './helpers.js';
import { hashPassword, createInvite, changeEmail } from './auth.service.js';
import { audit } from './audit.service.js';
import { entitlement, platformConfig } from './plan.service.js';

const X = { crossTenant: true };

export async function listUsers(ctx) {
  return User.find({ tenantId: ctx.tenantId }).sort({ status: 1, name: 1 })
    .populate([{ path: 'roleId', select: 'name key scope' }, { path: 'managerId', select: 'name' }, { path: 'branchId', select: 'name' }]);
}

/** A user's home branch must be an active branch of the same tenant. */
async function assertBranch(ctx, branchId) {
  if (!branchId) return;
  const Branch = mongoose.models.Branch;
  if (!Branch || !(await Branch.exists({ tenantId: ctx.tenantId, _id: assertId(branchId), active: true }))) throw ApiError.badRequest('Branch not found');
}

/** Lightweight active-member list for pickers (any authenticated member may read names). */
export async function people(ctx) {
  return User.find({ tenantId: ctx.tenantId, status: 'active' }).sort({ name: 1 }).select('name title photoFileId branchId');
}

export async function createUser(ctx, input) {
  const tenant = await Tenant.findById(ctx.tenantId);
  const ent = entitlement(tenant, await platformConfig());
  const count = await User.countDocuments({ tenantId: ctx.tenantId, status: { $ne: 'disabled' } });
  if (count >= ent.seats) throw ApiError.forbidden(`Your ${ent.kind === 'free' ? 'free' : PLANS[ent.plan].name} plan allows ${ent.seats} users. Add users on the Plan page.`);
  if (await User.exists({ email: input.email }).setOptions(X)) throw ApiError.conflict('This email is already registered');
  const role = await Role.findOne({ tenantId: ctx.tenantId, _id: assertId(input.roleId) });
  if (!role) throw ApiError.badRequest('Role not found');
  if (role.key === 'tenant_admin' && ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only a Tenant Admin can create another admin');
  if (input.managerId) await assertTenantUser(ctx, input.managerId, 'Manager');
  await assertBranch(ctx, input.branchId);
  const { password, ...rest } = input;
  const user = await User.create({
    ...rest, tenantId: ctx.tenantId, roleId: role._id,
    status: password ? 'active' : 'invited',
    passwordHash: password ? await hashPassword(password) : undefined,
  });
  const invite = password ? {} : await createInvite(user);
  await audit(ctx, 'user.create', { entity: 'User', entityId: user._id, summary: `Added ${user.name} as ${role.name}` });
  return { user, ...invite };
}

export async function updateUser(ctx, id, data) {
  const user = await findScoped(User, ctx, id);
  if (String(user._id) === String(ctx.userId) && (data.status === 'disabled' || (data.roleId && String(data.roleId) !== String(user.roleId)))) {
    throw ApiError.badRequest('You cannot disable yourself or change your own role');
  }
  if (data.roleId) {
    const role = await Role.findOne({ tenantId: ctx.tenantId, _id: assertId(data.roleId) });
    if (!role) throw ApiError.badRequest('Role not found');
    if (role.key === 'tenant_admin' && ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only a Tenant Admin can grant admin');
  }
  if (data.managerId) {
    if (String(data.managerId) === String(user._id)) throw ApiError.badRequest('A user cannot report to themselves');
    await assertTenantUser(ctx, data.managerId, 'Manager');
  }
  await assertBranch(ctx, data.branchId);
  if (await isLastAdmin(ctx, user) && (data.status === 'disabled' || data.roleId)) throw ApiError.badRequest('The organization needs at least one active Tenant Admin');
  Object.assign(user, data);
  await user.save();
  if (data.status === 'disabled') await Session.updateMany({ tenantId: ctx.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(ctx, 'user.update', { entity: 'User', entityId: user._id, summary: `Updated ${user.name}`, changes: data });
  return user.populate({ path: 'roleId', select: 'name key scope' });
}

async function isLastAdmin(ctx, user) {
  const adminRole = await Role.findOne({ tenantId: ctx.tenantId, key: 'tenant_admin' });
  if (String(user.roleId) !== String(adminRole?._id)) return false;
  return (await User.countDocuments({ tenantId: ctx.tenantId, roleId: adminRole._id, status: 'active' })) <= 1;
}

/** Admin password reset: generates a temporary password shown once to the admin. */
export async function resetUserPassword(ctx, id) {
  const user = await findScoped(User, ctx, id);
  const temp = crypto.randomBytes(6).toString('base64url') + '9a';
  user.passwordHash = await hashPassword(temp);
  user.status = user.status === 'invited' ? 'active' : user.status;
  await user.save();
  await Session.updateMany({ tenantId: ctx.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(ctx, 'user.reset_password', { entity: 'User', entityId: user._id, summary: `Reset password for ${user.name}` });
  return { temporaryPassword: temp };
}

export async function resendInvite(ctx, id) {
  const user = await findScoped(User, ctx, id);
  if (user.status !== 'invited') throw ApiError.badRequest('This user has already joined');
  return createInvite(user);
}

export async function removeUser(ctx, id) {
  const user = await findScoped(User, ctx, id);
  if (String(user._id) === String(ctx.userId)) throw ApiError.badRequest('You cannot delete yourself');
  if (await isLastAdmin(ctx, user)) throw ApiError.badRequest('The organization needs at least one Tenant Admin');
  const open = await Service.countDocuments({ tenantId: ctx.tenantId, technicianId: user._id, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] } });
  if (open) throw ApiError.conflict(`${user.name} has ${open} open job(s). Reassign them first, or disable the account instead.`);
  user.deletedAt = new Date(); user.deletedBy = ctx.userId; user.status = 'disabled';
  user.email = `deleted+${user._id}+${user.email}`; // frees the email for reuse
  await user.save();
  await Session.updateMany({ tenantId: ctx.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(ctx, 'user.delete', { entity: 'User', entityId: user._id, summary: `Removed ${user.name}` });
}

/**
 * The signed-in user's own details (name, phone, job title, preferences) and login email.
 * An email change goes through changeEmail(): current password, unique address, re-verification.
 */
export async function updateMe(ctx, input) {
  const { email, currentPassword, prefs, ...data } = input;
  const user = await User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId });
  if (prefs) user.prefs = { ...(user.prefs?.toObject?.() ?? user.prefs), ...prefs };
  const emailChange = email ? await changeEmail(ctx, user, { email, currentPassword }) : null;
  Object.assign(user, data);
  try {
    await user.save();
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict('An account with this email already exists', { fieldErrors: { email: 'An account with this email already exists' } });
    throw e;
  }
  const out = user.toJSON();
  if (emailChange) out.emailChange = await emailChange.send();
  return out;
}

// ---------------- Roles ----------------
export async function listRoles(ctx) {
  const roles = await Role.find({ tenantId: ctx.tenantId }).sort({ system: -1, name: 1 });
  const counts = await User.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null } }, { $group: { _id: '$roleId', n: { $sum: 1 } } }]);
  const m = new Map(counts.map((c) => [String(c._id), c.n]));
  return { roles: roles.map((r) => ({ ...r.toJSON(), users: m.get(String(r._id)) || 0 })), catalogue: MODULES };
}

export async function createRole(ctx, data) {
  const role = await Role.create({ ...data, tenantId: ctx.tenantId, key: `custom_${crypto.randomBytes(4).toString('hex')}`, system: false });
  await audit(ctx, 'role.create', { entity: 'Role', entityId: role._id, summary: `Created role ${role.name}` });
  return role;
}

export async function updateRole(ctx, id, data) {
  const role = await findScoped(Role, ctx, id);
  if (role.key === 'tenant_admin') throw ApiError.badRequest('The Tenant Admin role always has every permission');
  role.name = data.name; role.scope = data.scope; role.permissions = data.permissions.filter((p) => ALL_PERMISSIONS.includes(p));
  await role.save();
  await audit(ctx, 'role.update', { entity: 'Role', entityId: role._id, summary: `Updated role ${role.name}`, changes: { permissions: role.permissions.length } });
  return role;
}

export async function removeRole(ctx, id) {
  const role = await findScoped(Role, ctx, id);
  if (role.system) throw ApiError.badRequest('System roles cannot be deleted');
  if (await User.exists({ tenantId: ctx.tenantId, roleId: role._id })) throw ApiError.conflict('Move users to another role first');
  await Role.deleteOne({ tenantId: ctx.tenantId, _id: role._id });
  await audit(ctx, 'role.delete', { entity: 'Role', entityId: role._id, summary: `Deleted role ${role.name}` });
}

/** Staff performance report used by Team and Reports. */
export async function performance(ctx, { from, to }) {
  const t = ctx.tenantId;
  const [leadsWon, leadsNew, jobsDone, tasksDone] = await Promise.all([
    Lead.aggregate([{ $match: { tenantId: t, deletedAt: null, stage: 'Closed Won', stageChangedAt: { $gte: from, $lt: to } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 }, value: { $sum: '$value' } } }]),
    Lead.aggregate([{ $match: { tenantId: t, deletedAt: null, createdAt: { $gte: from, $lt: to } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
    Service.aggregate([{ $match: { tenantId: t, deletedAt: null, status: 'Resolved', completedAt: { $gte: from, $lt: to } } }, { $group: { _id: '$technicianId', n: { $sum: 1 } } }]),
    Task.aggregate([{ $match: { tenantId: t, deletedAt: null, done: true, doneAt: { $gte: from, $lt: to } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
  ]);
  const users = await User.find({ tenantId: t, status: 'active' }).select('name');
  const m = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const [w, nl, j, td] = [m(leadsWon), m(leadsNew), m(jobsDone), m(tasksDone)];
  return users.map((u) => {
    const k = String(u._id);
    const assigned = nl.get(k)?.n || 0, won = w.get(k)?.n || 0;
    return { id: k, name: u.name, newLeads: assigned, won, wonValue: w.get(k)?.value || 0, conversion: assigned ? Math.round((won / assigned) * 100) : 0, jobsResolved: j.get(k)?.n || 0, tasksDone: td.get(k)?.n || 0 };
  }).sort((a, b) => b.wonValue - a.wonValue || b.jobsResolved - a.jobsResolved);
}
