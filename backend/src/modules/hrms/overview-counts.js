import { User } from '../../models/index.js';
import { Resignation } from './exit-models.js';
import { Settlement } from './settlement-models.js';
import { HrPolicy } from './policies-models.js';
import { selfFilter, today } from './exit-common.js';
import { getLettersSettings } from './documents-settings.js';
import { documentFacts } from './documents.js';
import { COUNT_LIMITS } from './common.js';

/**
 * The counts the H7 phase adds to the HR landing page (docs/HRMS_PLAN.md), every one read from the tables when the page is asked
 * for: employee papers missing, exits open, settlements waiting for an approval, policies in force. Nothing is stored or typed.
 * The exit and settlement counts leave out the caller's own case (the leaver rule), exactly as their lists do.
 */

/**
 * How many active employees lack at least one required paper, and how many papers are missing in all (a paper counts when it is approved or released).
 * Counted from the first `COUNT_LIMITS.documentPeople` employees; `truncated: true` says the company has more, and `cap` is the number counted from.
 */
export async function documentGaps(ctx, { branchId } = {}) {
  const settings = await getLettersSettings(ctx);
  const found = await User.find({ tenantId: ctx.tenantId, status: 'active', tradePartnerId: null, ...(branchId ? { branchId } : {}) }).select('_id').sort({ _id: 1 }).limit(COUNT_LIMITS.documentPeople + 1).lean();
  const truncated = found.length > COUNT_LIMITS.documentPeople;
  const people = truncated ? found.slice(0, COUNT_LIMITS.documentPeople) : found;
  if (!people.length || !settings.requiredTypes.length) return { employees: people.length, employeesMissing: 0, missing: 0, required: settings.requiredTypes.length, truncated, cap: COUNT_LIMITS.documentPeople };
  const facts = await documentFacts(ctx, people.map((p) => p._id));
  let employeesMissing = 0;
  let missing = 0;
  for (const p of people) {
    const gone = settings.requiredTypes.filter((t) => !facts.get(String(p._id)).present.has(t)).length;
    if (gone) employeesMissing += 1;
    missing += gone;
  }
  return { employees: people.length, employeesMissing, missing, required: settings.requiredTypes.length, truncated, cap: COUNT_LIMITS.documentPeople };
}

export async function hrCounts(ctx) {
  const t = today();
  const base = { tenantId: ctx.tenantId, ...selfFilter(ctx) };
  const [documents, exitsOpen, exitsOverdue, awaitingHr, awaitingSuperAdmin, awaitingPayment, policiesCurrent, policiesDraft] = await Promise.all([
    documentGaps(ctx, { branchId: ctx.branchLocked && ctx.homeBranchId ? ctx.homeBranchId : undefined }),
    Resignation.countDocuments({ ...base, open: true }),
    Resignation.countDocuments({ ...base, open: true, lastDay: { $lt: t } }),
    Settlement.countDocuments({ ...base, status: 'verified' }),
    Settlement.countDocuments({ ...base, status: 'hr_approved' }),
    Settlement.countDocuments({ ...base, status: 'approved' }),
    HrPolicy.countDocuments({ tenantId: ctx.tenantId, status: 'current' }),
    HrPolicy.countDocuments({ tenantId: ctx.tenantId, status: 'draft' }),
  ]);
  return {
    documents: { employeesMissing: documents.employeesMissing, missing: documents.missing, required: documents.required, truncated: documents.truncated, cap: documents.cap },
    exits: { open: exitsOpen, overdue: exitsOverdue },
    settlements: { awaitingApproval: awaitingHr + awaitingSuperAdmin, awaitingHrApproval: awaitingHr, awaitingSuperAdminApproval: awaitingSuperAdmin, awaitingPayment },
    policies: { current: policiesCurrent, draft: policiesDraft },
  };
}
