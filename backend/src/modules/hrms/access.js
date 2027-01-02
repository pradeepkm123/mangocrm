import mongoose from 'mongoose';
import { User, Role, AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { ROLE_ONLY, ROLE_ONLY_LABEL, SYSTEM_ROLES, PARTNER_ROLE } from '../../config/permissions.js';
import { effectivePermissions } from '../../services/access.service.js';
import { ACCESS_ACTIONS, LOCK_PERM, SELF_PERM, insideLock } from '../../services/access-audit.js';
import { peopleNamed, sid } from './common.js';

/**
 * Who holds the HR lock, proved (docs/HRMS_PLAN.md H7, docs/modules/hrms.md "Phase H7"). Read only, for HR and the Super Admin
 * (hrms.manage). Everything here is read from the people and the roles of the company as they are now, and from the audit log for
 * the recent changes: nothing is stored, nothing is typed. Reading it is recorded first (`hrms.access.view`; no entry, no answer: 503).
 *
 *  - `manage`: every person who holds hrms.manage (name, role, status, last sign-in, branch). No email, no phone.
 *  - `self`: how many people hold hrms.self, by role. No names.
 *  - `lock`: the rule in printable fields.
 *  - `roles`: each role of the company, whether it is inside the lock, and how many people have it.
 *  - `recentChanges`: what changed lately in roles, features and people's roles, as ids and actions. No summary and no name of a role.
 */

export const ACCESS_LIMITS = { people: 20_000, changes: 50 };
const CHANGE_ACTIONS = ['role.create', 'role.delete', 'roles.save', 'user.create', 'user.delete', 'user.features', 'user.features_reset'];

/** The look is recorded BEFORE it is given: no entry, no answer (503). */
async function auditFirst(ctx) {
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action: ACCESS_ACTIONS.view, entity: 'HrAccess', summary: 'Opened who holds the HR roles and permissions', ip: ctx.ip });
  } catch (err) {
    logger.error({ err }, 'HR access overview refused: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'Who holds the HR rights was not shown, because the look could not be recorded. Try again.');
  }
}

/** The lock, as sentences a page can print. The rule itself is read from the permission table, not copied. */
function lockView() {
  const keys = ROLE_ONLY[LOCK_PERM] || [];
  const named = (key) => SYSTEM_ROLES.find((r) => r.key === key)?.name || key;
  return {
    permission: LOCK_PERM,
    label: ROLE_ONLY_LABEL[LOCK_PERM] || 'HR and Super Admin only',
    grantedTo: [
      { key: 'tenant_admin', name: named('tenant_admin'), why: 'The Super Admin role holds every permission and is never narrowed.' },
      ...keys.map((key) => ({ key, name: named(key), why: `The built-in ${named(key)} role carries it.` })),
      ...keys.map((key) => ({ key: `worksLike:${key}`, name: `A company role that works like ${named(key)}`, why: `It holds the permission only when its checklist lists it; a role that does not work like ${named(key)} cannot hold it, whatever its checklist or a personal grant says.` })),
    ],
    assignedBy: 'Only the Super Admin gives anyone the Super Admin, HR or any other admin role, creates accounts and invitations, and creates, changes or deletes an admin role. HR cannot give HR or Super Admin to anyone, themselves included, and cannot change their own role.',
    notHeldBy: [
      'Finance: payroll.manage (pay runs) carries no HR power',
      'Admin staff, Sales admin and every other role and employee: they hold only the four employee functions (hrms.self)',
      'Vendor, distributor and dealer logins and customers: they see nothing of HR',
    ],
    employees: [
      { key: 'news', label: 'Read news and announcements' },
      { key: 'events', label: 'See events and invitations, and answer them' },
      { key: 'feedback', label: 'Send feedback to HR' },
      { key: 'complaints', label: 'Send confidential complaints to HR' },
    ],
    rules: [
      'hrms.manage is dropped from any role that is not the Super Admin, HR or a role that works like HR, whatever its checklist says.',
      'A personal grant of hrms.manage to a person whose role is outside the lock has no effect and is not stored.',
      'Nobody gives what they do not hold themselves: a person without hrms.manage cannot put it on any role or any person.',
      'Only the Super Admin creates, changes or deletes an admin role, or turns a role into one.',
      'Nobody changes their own role or switches themselves off; the last active Super Admin cannot be switched off, moved to another role or removed, also when two requests arrive at the same moment.',
      'Every change to who holds the lock is recorded privately (hrms.access.*): HR and the Super Admin read it; nobody else does.',
    ],
  };
}

const lean = (q) => q.lean();

/** The detail of one audit row, as ids, actions and counts only (never a summary, a name or a list of permissions). */
function detailOf(a) {
  const c = a.changes || {};
  switch (a.action) {
    case ACCESS_ACTIONS.assign: return { from: c.from ?? null, to: c.to ?? null, managesBefore: Boolean(c.managesBefore), managesAfter: Boolean(c.managesAfter) };
    case ACCESS_ACTIONS.status: return { status: c.status ?? null, ...(c.via ? { via: String(c.via) } : {}) };
    case ACCESS_ACTIONS.role: return { what: c.what ?? null, insideLock: Boolean(c.insideLock), ...(c.manage ? { manage: c.manage } : {}), ...(c.self ? { self: c.self } : {}), ...(c.added !== undefined ? { added: c.added, removed: c.removed } : {}) };
    case ACCESS_ACTIONS.grant: return { insideLock: Boolean(c.insideLock), ...(c.manage ? { manage: c.manage } : {}), ...(c.self ? { self: c.self } : {}), ...(c.reset ? { reset: true } : {}), granted: c.granted ?? 0, removed: c.removed ?? 0 };
    case 'user.update': return { ...(c.roleId ? { roleId: String(c.roleId) } : {}), ...(c.status ? { status: String(c.status) } : {}) };
    case 'user.features':
    case 'user.features_reset': {
      const granted = Array.isArray(c.granted) ? c.granted : [];
      const removed = Array.isArray(c.removed) ? c.removed : [];
      const mention = (p) => (granted.includes(p) ? 'given' : removed.includes(p) ? 'removed' : undefined);
      return { granted: granted.length, removed: removed.length, ...(mention(LOCK_PERM) ? { manage: mention(LOCK_PERM) } : {}), ...(mention(SELF_PERM) ? { self: mention(SELF_PERM) } : {}) };
    }
    case 'roles.save': return {
      roles: (c.roles || []).map((r) => ({ id: r.id ? String(r.id) : null, ...(r.created ? { created: true } : {}), ...(r.deleted ? { deleted: true } : {}), ...(r.renamed ? { renamed: true } : {}), ...(r.reset ? { reset: true } : {}), added: Array.isArray(r.added) ? r.added.length : 0, removed: Array.isArray(r.removed) ? r.removed.length : 0 })),
      applyToExisting: Boolean(c.applyToExisting), peopleUpdated: c.peopleUpdated ?? 0,
    };
    default: return {};
  }
}

async function recentChanges(ctx) {
  const rows = await lean(AuditLog.find({
    tenantId: ctx.tenantId,
    $or: [
      { $and: [{ action: /^hrms\.access\./ }, { action: { $ne: ACCESS_ACTIONS.view } }] },
      { action: { $in: CHANGE_ACTIONS } },
      { action: 'user.update', $or: [{ 'changes.roleId': { $exists: true } }, { 'changes.status': { $exists: true } }] },
    ],
  }).sort({ createdAt: -1, _id: -1 }).limit(ACCESS_LIMITS.changes));
  const people = await peopleNamed(ctx.tenantId, rows.map((a) => a.userId));
  return rows.map((a) => ({
    id: sid(a), action: a.action, at: a.createdAt, entity: a.entity || null, entityId: a.entityId ? String(a.entityId) : null,
    actor: { id: a.userId ? String(a.userId) : null, name: people.get(String(a.userId))?.name || null },
    touchesLock: a.action.startsWith('hrms.access.'), detail: detailOf(a),
  }));
}

export async function accessOverview(ctx) {
  await auditFirst(ctx);
  const [roleRows, userRows] = await Promise.all([
    lean(Role.find({ tenantId: ctx.tenantId, key: { $ne: PARTNER_ROLE } }).select('name key scope worksLike permissions system createdAt')),
    lean(User.find({ tenantId: ctx.tenantId }).select('name status lastLoginAt branchId roleId permGrants permRevokes').limit(ACCESS_LIMITS.people + 1)),
  ]);
  const truncated = userRows.length > ACCESS_LIMITS.people;
  const users = userRows.slice(0, ACCESS_LIMITS.people);
  const roleOf = new Map(roleRows.map((r) => [String(r._id), r]));
  const members = new Map();
  const managers = [];
  const selfByRole = new Map();
  let selfTotal = 0;
  for (const u of users) {
    const role = roleOf.get(String(u.roleId));
    if (!role) continue; // the partner role, or a role that is gone: not one of the company's people
    members.set(String(role._id), (members.get(String(role._id)) || 0) + 1);
    const eff = effectivePermissions(role, u);
    if (eff.has(LOCK_PERM)) managers.push({ u, role });
    if (eff.has(SELF_PERM) && u.status === 'active') {
      selfTotal += 1;
      selfByRole.set(String(role._id), (selfByRole.get(String(role._id)) || 0) + 1);
    }
  }
  const Branch = mongoose.models.Branch;
  const branchIds = [...new Set(managers.map((m) => m.u.branchId).filter(Boolean).map(String))];
  const branches = Branch && branchIds.length ? new Map((await lean(Branch.find({ tenantId: ctx.tenantId, _id: { $in: branchIds } }).select('name'))).map((b) => [String(b._id), b.name])) : new Map();
  const rank = (m) => (m.role.key === 'tenant_admin' ? 0 : m.role.key === 'hr' ? 1 : 2);
  const holders = managers.sort((a, b) => rank(a) - rank(b) || String(a.u.name).localeCompare(String(b.u.name)) || String(a.u._id).localeCompare(String(b.u._id))).map(({ u, role }) => ({
    id: String(u._id), name: u.name, status: u.status, lastLoginAt: u.lastLoginAt || null,
    role: { id: String(role._id), key: role.key, name: role.name, worksLike: role.worksLike || null },
    branch: u.branchId ? { id: String(u.branchId), name: branches.get(String(u.branchId)) || null } : null,
  }));
  const roles = roleRows.map((r) => ({
    id: String(r._id), key: r.key, name: r.name, worksLike: r.worksLike || null, scope: r.scope, system: Boolean(r.system),
    inLock: insideLock(r), listsManage: (r.permissions || []).includes(LOCK_PERM), listsSelf: (r.permissions || []).includes(SELF_PERM), members: members.get(String(r._id)) || 0,
  })).sort((a, b) => Number(b.inLock) - Number(a.inLock) || a.name.localeCompare(b.name));
  return {
    readOnly: true,
    note: 'Read from the people and roles of the company as they are now. Who holds the HR rights, and any HR or admin role, is changed only by the Super Admin, on the Team page (people and their roles; the Roles & features button there). This page changes nothing.',
    lock: lockView(),
    manage: { total: holders.length, active: holders.filter((h) => h.status === 'active').length, holders },
    self: {
      total: selfTotal,
      byRole: roleRows.filter((r) => selfByRole.has(String(r._id))).map((r) => ({ roleKey: r.key, roleName: r.name, count: selfByRole.get(String(r._id)) })).sort((a, b) => b.count - a.count || a.roleName.localeCompare(b.roleName)),
    },
    roles,
    recentChanges: {
      items: await recentChanges(ctx),
      note: `The latest ${ACCESS_LIMITS.changes} changes to roles, to people (added, removed, given another role, switched off or on) and to their features, newest first, with who made each. Each entry records what changed and never a typed name, note or reason; the Audit History holds the full trail.`,
    },
    truncated,
  };
}
