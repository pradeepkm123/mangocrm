import { AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { audit } from '../../services/audit.service.js';
import { isSuperAdmin, selfFilter, tellHr, holders, superAdminIds, refreshHr, today, sid, oneLine } from './exit-common.js';
import { Settlement } from './settlement-models.js';
import { SETTLEMENT_KIND, EVENT_ACTIONS, LIMITS, OPEN_STATUSES } from './settlement-catalog.js';

/** Small pieces the settlement files share: finding a settlement, the look that is recorded first, the one-write state change with its history and audit entry. */

export { isSuperAdmin, selfFilter, tellHr, holders, superAdminIds, refreshHr, today, sid, oneLine };
export const KIND = SETTLEMENT_KIND;
export const link = (s) => `/hrms/settlements?settlement=${sid(s)}`;

/**
 * A settlement of this company the caller may work on; 404 for anything else. Nobody works, reads or decides their own
 * exit: a person whose own settlement it is (an HR person who is leaving) does not find it (selfFilter), the Super Admin may.
 */
export async function findSettlement(ctx, id) {
  const s = await Settlement.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)), ...selfFilter(ctx) });
  if (!s) throw ApiError.notFound('Settlement not found');
  return s;
}

/**
 * A look at a settlement, or any answer that gives it back, is recorded BEFORE it is given: the settlement id and the
 * action, never a figure or any text of it. If the entry cannot be written the answer is refused (503).
 */
export async function auditFirst(ctx, action, { entityId, summary } = {}) {
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity: KIND, entityId, summary, ip: ctx.ip });
  } catch (err) {
    logger.error({ err, action }, 'settlement read refused: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'It was not opened because the look could not be recorded. Try again.');
  }
}

const STALE = 'This settlement was changed by someone else a moment ago. Open it again and retry.';

/**
 * ONE atomic change of a settlement: it names the state it expects (`expect`: the status and the lines version it was read
 * in), so two people acting at once do not both win and a stale snapshot is never applied later; the loser gets 409. The
 * history entry is written IN THE SAME UPDATE (a change never goes without its history), and the audit entry follows.
 * `summary` is made of facts (a status, a count, a key), never of an amount or anything a person typed: it goes to the
 * audit log as it is. The figures before and after (`lines`) stay in the record's own history.
 */
export async function transition(ctx, s, {
  expect = {}, set = {}, unset, inc, type, summary, lines, conflict = STALE,
}) {
  const entry = { at: new Date(), by: ctx.userId, type, summary: String(summary).slice(0, 300), ...(lines?.length ? { lines } : {}) };
  const update = { $set: set, $push: { history: { $each: [entry], $slice: -LIMITS.history } } };
  if (unset && Object.keys(unset).length) update.$unset = unset;
  if (inc) update.$inc = inc;
  const res = await Settlement.findOneAndUpdate({ tenantId: ctx.tenantId, _id: s._id, ...expect }, update, { returnDocument: 'after' });
  if (!res) throw ApiError.conflict(conflict);
  await audit(ctx, `hrms.settlement.${EVENT_ACTIONS[type]}`, { entity: KIND, entityId: res._id, summary: `${entry.summary} (${res.settlementNo})` });
  return res;
}

/** What clears when the figures change after someone has confirmed or approved them: every confirmation and both approvals. */
export const CLEAR_APPROVALS = {
  'verification.attendanceSalary': 1, 'verification.incentivesClaims': 1, 'verification.benefitsDeductions': 1,
};
export const CLEAR_APPROVAL_SET = { hrApprovedBy: null, hrApprovedAt: null, saApprovedBy: null, saApprovedAt: null };

/** 409 for a settlement that is not open any more (paid or cancelled). */
export function assertOpen(s, what) {
  if (!OPEN_STATUSES.includes(s.status)) {
    throw ApiError.conflict(s.status === 'cancelled' ? `This settlement was cancelled: ${what} is not possible. Start it again from the exit case.` : `This settlement is ${s.status}: ${what} is not possible.`);
  }
}

/** The error of a step the caller must not take (403), with the reason. */
export const refuse = (message) => ApiError.forbidden(message);

/**
 * Three different hands touch the money: one PREPARES the figures, another gives the HR approval, and a third RECORDS THE PAYMENT (the Super Admin
 * gives the last approval in between and may do any of the three). So the payment is not recorded by whoever prepared the figures or gave the HR
 * approval, unless they are the Super Admin.
 */
export const mayRecordPayment = (ctx, s) => isSuperAdmin(ctx) || ![s.preparedBy, s.hrApprovedBy].some((id) => id && String(id) === String(ctx.userId));
