import { Service } from '../../models/index.js';
import { SCOPE } from '../../services/service.service.js';
import { findScoped, localDate } from '../../services/helpers.js';
import { can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { notifyPerm, recipientsWithPerm } from '../../services/notification.service.js';

export const OPEN_WORK = ['Assigned', 'In Progress', 'Work Pending'];
export const CLOSED = ['Resolved', 'Cancelled'];

/** Quantities may be fractional (metres of cable); keep three decimals to avoid float drift. */
export const q3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
export const due = (s) => (s.charges || 0) - (s.discount || 0) - (s.paid || 0);
export const currentMonth = () => localDate().slice(0, 7);
export const rupeesText = (paise) => `₹${(Number(paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Material still with the technician: issued from stock and neither used nor returned. */
export const outstanding = (m) => (m.status === 'issued' && !m.bought ? Math.max(0, q3(m.issued - m.used - m.returned)) : 0);

/** A ticket the caller can see (tenant + role scope), or 404. */
export const loadTicket = (ctx, id) => findScoped(Service, ctx, id, SCOPE);

export const isCrew = (ctx, s) => [s.technicianId, s.helperId].some((u) => u && String(u._id || u) === String(ctx.userId));

/** The technician/helper on the job, or someone holding one of `perms`, may act. */
export function assertCrewOr(ctx, s, ...perms) {
  if (isCrew(ctx, s) || perms.some((p) => can(ctx, p))) return;
  throw ApiError.forbidden('Only the technician or helper on this job can do this');
}

export function assertOpen(s, msg = 'This ticket is closed') {
  if (CLOSED.includes(s.status)) throw ApiError.badRequest(msg);
}

export const history = (ctx, s, note) => s.history.push({ from: s.status, to: s.status, by: ctx.userId, byName: ctx.userName, note });

/**
 * Active users whose effective permissions include `perm` (for "needs your decision" notifications).
 * With `branchId` (the record's branch), only people who work in that branch or cover every branch.
 */
export const usersWithPerm = (ctx, perm, { exclude = [], branchId = null, limit = 50 } = {}) => recipientsWithPerm(ctx, perm, { exclude, branchId, limit });

/** A notice to everyone who holds `perm` now (in the record's branch): the guard checks the same permission again at delivery. */
export { notifyPerm };

/**
 * The people a ticket belongs to: its technician, helper and creator. A login whose role covers only its own or its team's records may
 * read the ticket (and so be told of it) only when it covers one of them: pass this as `ownerId` in a notice about the ticket.
 */
export const ticketOwners = (s) => [s.technicianId, s.helperId, s.createdBy].filter(Boolean);

/** Route middleware: any one of the permissions grants access (requirePerm needs all). */
export function anyPerm(...perms) {
  const mw = (req, _res, next) => {
    if (!req.ctx) return next(ApiError.unauthorized());
    return perms.some((p) => req.ctx.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`));
  };
  mw.permissions = perms;
  return mw;
}
