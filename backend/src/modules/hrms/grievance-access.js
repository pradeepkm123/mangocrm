import { User, Role, AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { effectivePermissions, permissionFilter } from '../../services/access.service.js';
import { getSetting } from '../../services/settings.service.js';
import { Grievance } from './grievance-models.js';
import { SETTINGS_KEY, TRANSITIONS, LIMITS } from './grievance-catalog.js';

/**
 * WHO MAY SEE A TICKET: the one rule every read and every write of grievances goes through (docs/modules/hrms.md).
 *
 * Two kinds of caller, never mixed:
 *  - the SUBMITTER reads their own ticket through /hrms/my/feedback (the ticket is looked up by `submittedBy`);
 *  - an OFFICER (hrms.manage: HR or the Super Admin) reads through /hrms/grievances, and only what
 *    `officerClauses` lets in. Someone's own ticket is never in their officer view: nobody works, decides or
 *    reopens their own complaint.
 *
 * Officer view, by what the ticket is:
 *  - an ordinary ticket: every officer;
 *  - a SENSITIVE category (harassment, management concern, confidential grievance): the Super Admin, and the HR
 *    officer the Super Admin assigned it to; other HR users do not see it;
 *  - "about HR" (concerns = hr): the Super Admin and the escalation contact; no HR user otherwise;
 *  - "about the Super Admin" (concerns = super_admin): HR and the escalation contact; no Super Admin otherwise.
 * Anyone else (managers, branch admins, Finance, partner logins, other companies) holds no hrms.manage and gets
 * nothing: a ticket the caller may not see answers 404 like one that does not exist.
 *
 * The rule is written once, as a list of clauses (plain equalities on the ticket). `officerMaySee` tests a
 * ticket against them and `officerFilter` turns the same list into a database filter, so a list, a count, a
 * notification's recipients and a single read cannot disagree.
 */

/** What the rule needs to know about someone: who they are, whether they are the Super Admin, whether they hold hrms.manage. */
export const viewerOf = (ctx) => ({ userId: String(ctx.userId), admin: ctx.roleKey === 'tenant_admin', manage: Boolean(ctx.permissions?.has('hrms.manage')) });

/** The escalation contact (an hrms.manage holder the Super Admin names), or null. */
export async function escalationUserId(ctx) {
  const s = await getSetting(ctx, SETTINGS_KEY, {});
  return s.escalationUserId ? String(s.escalationUserId) : null;
}

/** The ways in, for this viewer: a ticket is visible when it matches ANY clause (and is not the viewer's own). */
export function officerClauses(v, escalation) {
  if (!v.manage) return [];
  const contact = Boolean(escalation) && v.userId === String(escalation);
  const clauses = [{ concerns: 'none', sensitive: false }];
  clauses.push(v.admin ? { concerns: 'none', sensitive: true } : { concerns: 'none', sensitive: true, assignedTo: v.userId });
  if (v.admin || contact) clauses.push({ concerns: 'hr' });
  if (!v.admin || contact) clauses.push({ concerns: 'super_admin' });
  return clauses;
}

const same = (a, b) => String(a ?? '') === String(b ?? '');

/** May this officer see (and so work on) this ticket? */
export function officerMaySee(v, ticket, escalation) {
  if (!v.manage || same(ticket.submittedBy, v.userId)) return false;
  return officerClauses(v, escalation).some((c) => Object.entries(c).every(([k, val]) => same(ticket[k], val)));
}

/** The database filter for the tickets this officer may see (the same rule as officerMaySee). Put it inside `$and`. */
export function officerFilter(v, escalation) {
  const clauses = officerClauses(v, escalation);
  if (!clauses.length) return { _id: { $in: [] } };
  return { submittedBy: { $ne: v.userId }, $or: clauses };
}

/** Only the Super Admin gives a confidential ticket to an officer; on any other ticket anyone who may see it can. */
export const mayAssign = (v, ticket) => (ticket.concerns === 'none' && ticket.sensitive ? v.admin : true);

/** The ticket the officer may see, or 404 (a ticket they may not see answers like one that does not exist). */
export async function findVisible(ctx, id, assertId) {
  const ticket = await Grievance.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!ticket || !officerMaySee(viewerOf(ctx), ticket, await escalationUserId(ctx))) throw ApiError.notFound('Ticket not found');
  return ticket;
}

/** The filter, scoped to the company, for the tickets the caller may see. */
export async function visibleFilter(ctx) {
  return { tenantId: ctx.tenantId, ...officerFilter(viewerOf(ctx), await escalationUserId(ctx)) };
}

// ---------- Other people, against the same rule ----------

const viewerOfUser = (user, role) => ({ userId: String(user._id), admin: role?.key === 'tenant_admin', manage: effectivePermissions(role, user).has('hrms.manage') });

/** One active person of the company as the rule sees them, or null (not found, disabled, a partner login). */
export async function viewerById(tenantId, userId) {
  const user = await User.findOne({ tenantId, _id: userId, status: 'active', tradePartnerId: null });
  if (!user) return null;
  return viewerOfUser(user, await Role.findOne({ tenantId, _id: user.roleId }));
}

/** Every active person who holds hrms.manage, as the rule sees them. */
export async function officerViewers(tenantId) {
  const users = await User.find({ tenantId, status: 'active', $and: [await permissionFilter(tenantId, 'hrms.manage')] }).select('_id roleId').lean();
  const roles = await Role.find({ tenantId, _id: { $in: users.map((u) => u.roleId) } }).select('key').lean();
  const key = new Map(roles.map((r) => [String(r._id), r.key]));
  return users.map((u) => ({ userId: String(u._id), admin: key.get(String(u.roleId)) === 'tenant_admin', manage: true }));
}

/** The officers who may see this ticket (ids), nobody who must not. */
export async function officersWhoSee(ctx, ticket) {
  const escalation = await escalationUserId(ctx);
  return (await officerViewers(ctx.tenantId)).filter((v) => officerMaySee(v, ticket, escalation)).map((v) => v.userId);
}

// ---------- Audit ----------

/** The audit actor of what an employee does on their own ticket: not the person (the ticket itself says who sent it). */
export const anonymous = (ctx) => ({ ...ctx, userId: undefined, userName: 'An employee', ip: undefined });

/**
 * An audit entry that must exist BEFORE the answer is given (a ticket read, an export, a file opened): if it
 * cannot be written the answer is refused. Carries the ticket id and the action, never any text of the ticket.
 */
export async function auditFirst(ctx, action, { entityId, summary, changes } = {}) {
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity: 'Grievance', entityId, summary, changes, ip: ctx.ip });
  } catch (err) {
    logger.error({ err, action }, 'grievance read refused: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'It was not opened because the look could not be recorded. Try again.');
  }
}

/**
 * Audit rows about tickets this caller may not see must not show in the HR audit history or the overview
 * (their existence, the ticket id and who acted would give the ticket away). Returns a fragment for an
 * AuditLog filter: `{}` when nothing is hidden, otherwise a `$nor`.
 */
export async function auditHidden(ctx) {
  const cap = LIMITS.hiddenIds;
  const hidden = await Grievance.find({ tenantId: ctx.tenantId, $nor: [officerFilter(viewerOf(ctx), await escalationUserId(ctx))] }).select('_id').limit(cap + 1).lean();
  // More hidden tickets than the filter can list: show no trace of any ticket, rather than let the ones past the list through.
  if (hidden.length > cap) return { $nor: [{ entity: 'Grievance' }] };
  return hidden.length ? { $nor: [{ entity: 'Grievance', entityId: { $in: hidden.map((h) => h._id) } }] } : {};
}

// ---------- The state machine ----------

/** A ticket moves only along TRANSITIONS: anything else is refused with 409 and says where it can go. */
export function assertMove(from, to) {
  if (from === to) throw ApiError.conflict('The ticket is already there');
  if (!(TRANSITIONS[from] || []).includes(to)) {
    const next = (TRANSITIONS[from] || []).join(', ') || 'nowhere';
    throw ApiError.conflict(`A ticket that is “${from}” cannot go to “${to}” (it can go to: ${next})`);
  }
}
