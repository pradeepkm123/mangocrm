import { registerExitProvider } from './exit-registry.js';
import { Settlement } from './settlement-models.js';
import { statusLabel } from './settlement-catalog.js';

/**
 * The settlement area of the HRMS (phase H5), as index.js sees it: its routes and its backup filters. The demo seed is loaded on demand
 * (settlement-seed.js).
 *
 * It also makes itself known to the exit area (H4) with ONE call: the exit tracker's step 9 and the rules for the relieving letter and the
 * closing of a case read the settlement through this provider (exit-registry.js). The answer is `not_started` (no settlement, or a cancelled
 * one), `draft` (being prepared, confirmed or waiting for an approval), `approved` (waiting for the payment) or `paid` (paid, and released).
 * Only `paid` lets a letter be made and the case be closed. It reads only: it changes nothing.
 */
export { registerSettlementRoutes } from './settlement-routes.js';
export { withSettlementFilters } from './settlement-backup.js';

const ANSWERS = {
  draft: { state: 'draft', label: 'Draft, being prepared' },
  verified: { state: 'draft', label: statusLabel('verified') },
  hr_approved: { state: 'draft', label: statusLabel('hr_approved') },
  approved: { state: 'approved', label: statusLabel('approved') },
  paid: { state: 'paid', label: 'Paid' },
  released: { state: 'paid', label: 'Paid, statement released' },
  cancelled: { state: 'not_started', label: 'Cancelled: start it again' },
};
/**
 * A settlement whose payment was recorded as nothing paid to the employee (the net was nil, or the employee owes the company) is closed, and it counts as
 * `paid` for the letters and the completion all the same; but "Paid" would say the wrong thing on the case, so it is called what it is (the settlement list
 * and panel word it the same way).
 */
const CLOSED_NOTHING_PAID = {
  paid: { state: 'paid', label: 'Closed, nothing paid' },
  released: { state: 'paid', label: 'Closed, nothing paid; statement released' },
};

/** What the exit area is told of the settlement of a case. */
export async function settlementProvider(ctx, r) {
  const s = await Settlement.findOne({ tenantId: ctx.tenantId, resignationId: r.id }).select('status payment.direction').lean();
  if (!s) return { state: 'not_started', label: 'Not started' };
  const direction = s.payment?.direction;
  if (CLOSED_NOTHING_PAID[s.status] && direction && direction !== 'to_employee') return CLOSED_NOTHING_PAID[s.status];
  return ANSWERS[s.status] || { state: 'draft', label: statusLabel(s.status) };
}

registerExitProvider('settlement', settlementProvider);
