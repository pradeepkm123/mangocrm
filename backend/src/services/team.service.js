import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { User, Role, Tenant, Lead, Service, Task, Session } from '../models/index.js';
import { PLANS, PARTNER_ROLE, isAdminRole } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { assertId, can } from '../middleware/auth.js';
import { assertTenantUser, branchPeopleIds } from './helpers.js';
import { branchMatch } from '../models/plugins.js';
import { hashPassword, createInvite, changeEmail } from './auth.service.js';
import { audit } from './audit.service.js';
import { entitlement, platformConfig } from './plan.service.js';

const X = { crossTenant: true };

/**
 * The hierarchy. The Super Admin (tenant_admin) runs the company and is the only one who adds,
 * changes, resets or removes an admin (the Super Admin role, or a role that runs a branch: Admin
 * staff, Sales admin). Someone held to a branch manages only the people of their own branch, gives
 * them only own- or team-level roles, and cannot move anyone to another branch.
 */
const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';

/**
 * Usernames and passwords are the Super Admin's to handle: HR (and a custom role that works like HR)
 * neither sees the Usernames & passwords list nor resets anyone's password.
 */
const isHr = (ctx) => ctx.roleKey === 'hr' || ctx.roleWorksLike === 'hr';
const assertMayHandleLogins = (ctx) => { if (isHr(ctx)) throw ApiError.forbidden('Only the Super Admin handles usernames and passwords'); };

/** Filter for the members the caller manages: everyone, or their own branch's people. */
const memberFilter = (ctx) => (ctx.branchLocked ? { branchId: ctx.homeBranchId } : {});

/** The role a member may be given by the caller, or a 403 that says why not. */
function assertAssignable(ctx, role) {
  if (role.key === PARTNER_ROLE) throw ApiError.badRequest('Role not found'); // the partner portal's hidden role
  if (role.key === 'tenant_admin' && !isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin can make someone a Super Admin');
  if (isAdminRole(role) && !isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin can add or change an admin');
  if (ctx.branchLocked && role.scope === 'all') throw ApiError.forbidden('Pick a role that works within your branch');
}

/** A member the caller may manage: in their branch when they are held to one, and never an admin unless they are the Super Admin. */
async function managedMember(ctx, id, { self = false } = {}) {
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...memberFilter(ctx) });
  if (!user) throw ApiError.notFound('User not found');
  if (user.tradePartnerId) throw ApiError.badRequest('This is a partner portal login: manage it on its vendor\'s page');
  if (self && String(user._id) === String(ctx.userId)) return user;
  if (!isSuperAdmin(ctx)) {
    const role = await Role.findOne({ tenantId: ctx.tenantId, _id: user.roleId }).select('key scope worksLike');
    if (isAdminRole(role)) throw ApiError.forbidden('Only the Super Admin can change an admin');
  }
  return user;
}

/** The HR profile model (hr module), when that module is loaded. */
const hrProfiles = () => mongoose.models.HrProfile || null;

/** Save a member's date of birth on their HR profile (null clears it). Used by Birthday Automation. */
async function saveDob(ctx, userId, dob) {
  const HrProfile = hrProfiles();
  if (!HrProfile || dob === undefined) return;
  await HrProfile.findOneAndUpdate(
    { tenantId: ctx.tenantId, userId },
    dob ? { $set: { dob, updatedBy: ctx.userId } } : { $unset: { dob: 1 }, $set: { updatedBy: ctx.userId } },
    { upsert: true, setDefaultsOnInsert: true },
  );
}

export async function listUsers(ctx) {
  const users = await User.find({ tenantId: ctx.tenantId, ...memberFilter(ctx) }).sort({ status: 1, name: 1 })
    .populate([{ path: 'roleId', select: 'name key scope worksLike' }, { path: 'managerId', select: 'name' }, { path: 'branchId', select: 'name code' }]);
  // Dates of birth only for people who edit members (they set them in Team → Edit member).
  const HrProfile = hrProfiles();
  if (!HrProfile || !can(ctx, 'team.edit')) return users;
  const dobs = new Map((await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) }, dob: { $type: 'string' } }).select('userId dob').lean()).map((p) => [String(p.userId), p.dob]));
  return users.map((u) => ({ ...u.toJSON(), dob: dobs.get(String(u._id)) || null }));
}

/**
 * Branches with their admins and staff counts (Team → Branches), for the Super Admin's view of the
 * hierarchy; someone held to a branch sees only theirs.
 */
export async function hierarchy(ctx) {
  const Branch = mongoose.models.Branch;
  const branches = Branch ? await Branch.find({ tenantId: ctx.tenantId, ...(ctx.branchLocked ? { _id: ctx.homeBranchId } : {}) }).sort({ name: 1 }).lean() : [];
  const users = await User.find({ tenantId: ctx.tenantId, status: { $ne: 'disabled' }, ...memberFilter(ctx) })
    .select('name title branchId roleId status lastLoginAt').populate({ path: 'roleId', select: 'name key scope worksLike' }).lean();
  const row = (u) => ({ id: String(u._id), name: u.name, title: u.title || null, status: u.status, lastLoginAt: u.lastLoginAt || null, role: u.roleId ? { name: u.roleId.name, key: u.roleId.key, scope: u.roleId.scope, worksLike: u.roleId.worksLike || null } : null });
  const group = (list) => {
    const admins = list.filter((u) => isAdminRole(u.roleId) && u.roleId?.key !== 'tenant_admin');
    const byRole = new Map();
    for (const u of list) {
      if (!u.roleId || isAdminRole(u.roleId)) continue;
      const k = u.roleId.name;
      byRole.set(k, (byRole.get(k) || 0) + 1);
    }
    return { admins: admins.map(row), staff: list.filter((u) => !isAdminRole(u.roleId)).map(row), byRole: [...byRole].map(([role, count]) => ({ role, count })), total: list.length };
  };
  const superAdmins = ctx.branchLocked ? [] : users.filter((u) => u.roleId?.key === 'tenant_admin').map(row);
  return {
    superAdmins,
    // Branches run by an admin first, then the rest; each by name.
    branches: branches.map((b) => ({ id: String(b._id), name: b.name, code: b.code || null, active: b.active !== false, ...group(users.filter((u) => String(u.branchId) === String(b._id) && u.roleId?.key !== 'tenant_admin')) }))
      .sort((x, y) => Number(!x.admins.length) - Number(!y.admins.length) || x.name.localeCompare(y.name)),
    unassigned: ctx.branchLocked ? null : group(users.filter((u) => !u.branchId && u.roleId?.key !== 'tenant_admin')),
  };
}

/**
 * Usernames & passwords: each member's sign-in name and whether they can sign in. Passwords are
 * stored only as one-way hashes, so they are never shown; Reset gives a new temporary password once.
 */
export async function logins(ctx) {
  assertMayHandleLogins(ctx);
  const users = await User.find({ tenantId: ctx.tenantId, ...memberFilter(ctx) }).sort({ name: 1 })
    .select('name email phone status lastLoginAt branchId roleId lockedUntil')
    .populate([{ path: 'roleId', select: 'name key scope worksLike' }, { path: 'branchId', select: 'name code' }]).lean();
  return users.map((u) => ({
    id: String(u._id), name: u.name, username: u.email, phone: u.phone || null, status: u.status,
    lastLoginAt: u.lastLoginAt || null, locked: Boolean(u.lockedUntil && u.lockedUntil > new Date()),
    role: u.roleId ? { name: u.roleId.name, key: u.roleId.key } : null,
    branch: u.branchId ? { id: String(u.branchId._id), name: u.branchId.name, code: u.branchId.code || null } : null,
    // Who may reset it: not yourself (use Profile), and an admin only by the Super Admin.
    canReset: String(u._id) !== String(ctx.userId) && (isSuperAdmin(ctx) || !isAdminRole(u.roleId)),
  }));
}

/** A manager must be an active member; someone held to a branch picks one from that branch. */
async function assertManager(ctx, managerId) {
  const u = await assertTenantUser(ctx, managerId, 'Manager');
  if (ctx.branchLocked) {
    const m = await User.findOne({ tenantId: ctx.tenantId, _id: u._id }).select('branchId');
    if (String(m?.branchId) !== String(ctx.homeBranchId)) throw ApiError.badRequest('Pick a manager from your branch');
  }
  return u;
}

/** A user's home branch must be an active branch of the same tenant. */
async function assertBranch(ctx, branchId) {
  if (!branchId) return;
  const Branch = mongoose.models.Branch;
  if (!Branch || !(await Branch.exists({ tenantId: ctx.tenantId, _id: assertId(branchId), active: true }))) throw ApiError.badRequest('Branch not found');
}

/** Lightweight active-member list for pickers (any authenticated member may read names); a branch-held caller gets their branch. */
export async function people(ctx) {
  return User.find({ tenantId: ctx.tenantId, status: 'active', ...memberFilter(ctx) }).sort({ name: 1 }).select('name title photoFileId branchId');
}

export async function createUser(ctx, input) {
  if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin can create user accounts');
  const tenant = await Tenant.findById(ctx.tenantId);
  const ent = entitlement(tenant, await platformConfig());
  const count = await User.countDocuments({ tenantId: ctx.tenantId, status: { $ne: 'disabled' } });
  if (count >= ent.seats) throw ApiError.forbidden(`Your ${ent.kind === 'free' ? 'free' : PLANS[ent.plan].name} plan allows ${ent.seats} users. Add users on the Plan page.`);
  if (await User.exists({ email: input.email }).setOptions(X)) throw ApiError.conflict('This email is already registered');
  const role = await Role.findOne({ tenantId: ctx.tenantId, _id: assertId(input.roleId) });
  if (!role) throw ApiError.badRequest('Role not found');
  assertAssignable(ctx, role);
  // Someone held to a branch adds people to that branch only.
  if (ctx.branchLocked) {
    if (input.branchId && String(input.branchId) !== String(ctx.homeBranchId)) throw ApiError.forbidden('You can only add people to your own branch');
    input = { ...input, branchId: ctx.homeBranchId };
  }
  // An admin who runs a branch needs that branch.
  if (role.scope === 'branch' && !input.branchId) throw ApiError.badRequest('Pick the branch this admin runs');
  if (input.managerId) await assertManager(ctx, input.managerId);
  await assertBranch(ctx, input.branchId);
  const { password, dob, ...rest } = input;
  const user = await User.create({
    ...rest, tenantId: ctx.tenantId, roleId: role._id,
    status: password ? 'active' : 'invited',
    passwordHash: password ? await hashPassword(password) : undefined,
  });
  await saveDob(ctx, user._id, dob || undefined);
  const invite = password ? {} : await createInvite(user);
  await audit(ctx, 'user.create', { entity: 'User', entityId: user._id, summary: `Added ${user.name} as ${role.name}` });
  return { user, ...invite };
}

export async function updateUser(ctx, id, input) {
  const { dob, ...data } = input;
  const user = await managedMember(ctx, id, { self: true });
  if (String(user._id) === String(ctx.userId) && (data.status === 'disabled' || (data.roleId && String(data.roleId) !== String(user.roleId)))) {
    throw ApiError.badRequest('You cannot disable yourself or change your own role');
  }
  if (ctx.branchLocked && data.branchId !== undefined && String(data.branchId) !== String(user.branchId)) {
    throw ApiError.forbidden('Only the Super Admin can move someone to another branch');
  }
  let role = null;
  if (data.roleId) {
    role = await Role.findOne({ tenantId: ctx.tenantId, _id: assertId(data.roleId) });
    if (!role) throw ApiError.badRequest('Role not found');
    if (String(role._id) !== String(user.roleId)) assertAssignable(ctx, role);
  }
  if (data.managerId) {
    if (String(data.managerId) === String(user._id)) throw ApiError.badRequest('A user cannot report to themselves');
    await assertManager(ctx, data.managerId);
  }
  await assertBranch(ctx, data.branchId);
  const branchAfter = data.branchId !== undefined ? data.branchId : user.branchId;
  if (!branchAfter) {
    const after = role || await Role.findOne({ tenantId: ctx.tenantId, _id: user.roleId }).select('scope');
    if (after?.scope === 'branch') throw ApiError.badRequest('Pick the branch this admin runs');
  }
  if (await isLastAdmin(ctx, user) && (data.status === 'disabled' || data.roleId)) throw ApiError.badRequest('The organization needs at least one active Super Admin');
  // A new role starts from that role's features: one-person overrides made for the old role are dropped.
  if (data.roleId && String(data.roleId) !== String(user.roleId)) Object.assign(user, { permGrants: [], permRevokes: [] });
  Object.assign(user, data);
  await user.save();
  await saveDob(ctx, user._id, dob);
  if (data.status === 'disabled') await Session.updateMany({ tenantId: ctx.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(ctx, 'user.update', { entity: 'User', entityId: user._id, summary: `Updated ${user.name}`, changes: { ...data, ...(dob !== undefined ? { dob: dob ? 'changed' : 'removed' } : {}) } });
  return user.populate({ path: 'roleId', select: 'name key scope worksLike' });
}

async function isLastAdmin(ctx, user) {
  const adminRole = await Role.findOne({ tenantId: ctx.tenantId, key: 'tenant_admin' });
  if (String(user.roleId) !== String(adminRole?._id)) return false;
  return (await User.countDocuments({ tenantId: ctx.tenantId, roleId: adminRole._id, status: 'active' })) <= 1;
}

/** Admin password reset: generates a temporary password shown once to the admin. */
export async function resetUserPassword(ctx, id) {
  assertMayHandleLogins(ctx);
  const user = await managedMember(ctx, id);
  if (String(user._id) === String(ctx.userId)) throw ApiError.badRequest('Change your own password in Profile');
  const temp = crypto.randomBytes(6).toString('base64url') + '9a';
  user.passwordHash = await hashPassword(temp);
  user.status = user.status === 'invited' ? 'active' : user.status;
  await user.save();
  await Session.updateMany({ tenantId: ctx.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(ctx, 'user.reset_password', { entity: 'User', entityId: user._id, summary: `Reset password for ${user.name}` });
  return { temporaryPassword: temp };
}

export async function resendInvite(ctx, id) {
  if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin can create user accounts');
  const user = await managedMember(ctx, id);
  if (user.status !== 'invited') throw ApiError.badRequest('This user has already joined');
  return createInvite(user);
}

export async function removeUser(ctx, id) {
  const user = await managedMember(ctx, id, { self: true });
  if (String(user._id) === String(ctx.userId)) throw ApiError.badRequest('You cannot delete yourself');
  if (await isLastAdmin(ctx, user)) throw ApiError.badRequest('The organization needs at least one Super Admin');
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

/** Staff performance report used by Team and Reports. */
export async function performance(ctx, { from, to }) {
  const t = ctx.tenantId;
  // While one branch is viewed: its people, and its leads and tickets.
  const people = await branchPeopleIds(ctx);
  const [leadsWon, leadsNew, jobsDone, tasksDone] = await Promise.all([
    Lead.aggregate([{ $match: { tenantId: t, deletedAt: null, ...branchMatch(), stage: 'Closed Won', stageChangedAt: { $gte: from, $lt: to } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 }, value: { $sum: '$value' } } }]),
    Lead.aggregate([{ $match: { tenantId: t, deletedAt: null, ...branchMatch(), createdAt: { $gte: from, $lt: to } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
    Service.aggregate([{ $match: { tenantId: t, deletedAt: null, ...branchMatch(), status: 'Resolved', completedAt: { $gte: from, $lt: to } } }, { $group: { _id: '$technicianId', n: { $sum: 1 } } }]),
    Task.aggregate([{ $match: { tenantId: t, deletedAt: null, done: true, doneAt: { $gte: from, $lt: to } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
  ]);
  const users = await User.find({ tenantId: t, status: 'active', ...(people ? { _id: { $in: people } } : {}) }).select('name');
  const m = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const [w, nl, j, td] = [m(leadsWon), m(leadsNew), m(jobsDone), m(tasksDone)];
  return users.map((u) => {
    const k = String(u._id);
    const assigned = nl.get(k)?.n || 0, won = w.get(k)?.n || 0;
    return { id: k, name: u.name, newLeads: assigned, won, wonValue: w.get(k)?.value || 0, conversion: assigned ? Math.round((won / assigned) * 100) : 0, jobsResolved: j.get(k)?.n || 0, tasksDone: td.get(k)?.n || 0 };
  }).sort((a, b) => b.wonValue - a.wonValue || b.jobsResolved - a.jobsResolved);
}
