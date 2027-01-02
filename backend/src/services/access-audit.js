import { Role } from '../models/index.js';
import { roleMayHold } from '../config/permissions.js';
import { audit } from './audit.service.js';

/**
 * The record of a change to who holds the HR lock (docs/modules/hrms.md, "Phase H7"). `hrms.manage` is held by the Super Admin,
 * the HR role and a company role that works like HR, and by nobody else; `hrms.self` is the four things every employee does.
 * Whenever a role, a person's role or status, or a person's own features change in a way that touches either, ONE extra audit entry
 * is written here with the action `hrms.access.*`. The action starts with `hrms.`, so it is private to HR and the Super Admin
 * (the dashboard feed, the audit log viewer and the staff report leave it out: modules/hrms/audit-scope.js). The entry names
 * ids and actions and nothing typed: no name of a person or of a role, no reason, no permission list beyond the two it is about.
 * Best effort like every audit entry (services/audit.service.js): it never breaks the change it records.
 */
export const LOCK_PERM = 'hrms.manage';
export const SELF_PERM = 'hrms.self';
export const ACCESS_ACTIONS = {
  assign: 'hrms.access.assign', status: 'hrms.access.status', role: 'hrms.access.role', grant: 'hrms.access.grant', view: 'hrms.access.view',
};

/** Is this role inside the lock: the Super Admin, the HR role, or a company role that works like HR. */
export const insideLock = (role) => Boolean(role) && roleMayHold({ key: role.key, worksLike: role.worksLike }, LOCK_PERM);

const sid = (v) => (v == null ? null : String(v));
const roleOf = (ctx, id) => (id ? Role.findOne({ tenantId: ctx.tenantId, _id: id }).select('key worksLike').lean() : null);

/** A person was given a role (or made with one): recorded when either role is inside the lock. */
export async function auditAssign(ctx, user, { fromRoleId = null, toRoleId }) {
  const [from, to] = await Promise.all([roleOf(ctx, fromRoleId), roleOf(ctx, toRoleId)]);
  if (!insideLock(from) && !insideLock(to)) return;
  await audit(ctx, ACCESS_ACTIONS.assign, {
    entity: 'User', entityId: user._id || user.id, summary: 'Changed the role of a person in the HR lock',
    changes: { from: sid(fromRoleId), to: sid(toRoleId), managesBefore: insideLock(from), managesAfter: insideLock(to) },
  });
}

/**
 * A person whose role is inside the lock was switched off, switched on, or removed; or became active without anybody switching them on:
 * `via` says how (`invite`: they accepted their invitation, `password_reset`: an administrator set a password for an invited account).
 * Every way a person comes to hold, or to lose, the HR rights goes through this function, auditAssign, auditRole or auditGrant: one shape of entry.
 */
export async function auditStatus(ctx, user, status, { via } = {}) {
  if (!insideLock(await roleOf(ctx, user.roleId))) return;
  await audit(ctx, ACCESS_ACTIONS.status, { entity: 'User', entityId: user._id || user.id, summary: 'Changed the status of a person in the HR lock', changes: { status, ...(via ? { via } : {}) } });
}

/** The actor of an entry that the person made themselves, when no signed-in caller exists yet (accepting an invitation). */
export const selfCtx = (user, meta = {}) => ({ tenantId: user.tenantId, userId: user._id, userName: user.name, ip: meta.ip });

/**
 * A role was created, deleted or changed. `what` is one of created, deleted, permissions, scope, worksLike, renamed, reset. A role
 * outside the lock (before and after) is recorded only when the change gave or took `hrms.self` or `hrms.manage`.
 */
export async function auditRole(ctx, role, { what, before, after, created = false, wasInside = false } = {}) {
  const added = (after || []).filter((p) => !(before || []).includes(p));
  const removed = (before || []).filter((p) => !(after || []).includes(p));
  const mention = (p) => (added.includes(p) ? 'given' : removed.includes(p) ? 'removed' : undefined);
  const manage = mention(LOCK_PERM);
  const self = mention(SELF_PERM);
  const inside = insideLock(role);
  if (!inside && !wasInside && !manage && !self) return;
  await audit(ctx, ACCESS_ACTIONS.role, {
    entity: 'Role', entityId: role._id || role.id, summary: 'Changed a role that touches the HR lock',
    changes: { what: created ? 'created' : what, insideLock: inside, ...(wasInside !== inside ? { wasInsideLock: wasInside } : {}), ...(manage ? { manage } : {}), ...(self ? { self } : {}), ...(what === 'permissions' ? { added: added.length, removed: removed.length } : {}) },
  });
}

/** A person's own features were set or reset: recorded for someone inside the lock, or when hrms.self or hrms.manage moved. */
export async function auditGrant(ctx, user, role, { granted = [], taken = [], reset = false } = {}) {
  const mention = (p) => (granted.includes(p) ? 'given' : taken.includes(p) ? 'removed' : undefined);
  const manage = mention(LOCK_PERM);
  const self = mention(SELF_PERM);
  const inside = insideLock(role);
  if (!inside && !manage && !self) return;
  await audit(ctx, ACCESS_ACTIONS.grant, {
    entity: 'User', entityId: user._id || user.id, summary: 'Changed the features of a person',
    changes: { insideLock: inside, ...(manage ? { manage } : {}), ...(self ? { self } : {}), ...(reset ? { reset: true } : {}), granted: granted.length, removed: taken.length },
  });
}
