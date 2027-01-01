import { BillingProfile } from '../billing-plus/model.js';
import { TradePartner } from './model.js';

/**
 * Who may buy from the company on credit.
 *
 * A distributor buys on the company's own terms: no limit set is no limit, a limit caps it, and a monthly limit caps what it
 * buys on credit in a month (billing-plus/monthly-credit.js).
 *
 * A dealer buys on credit only once the company has APPROVED credit for it: the dealer asks for it (Credit → Ask for credit in its
 * portal), and the Super Admin approves it, all or part, under Finance → Requests (or sets its credit limit in its credit terms).
 * Approving gives it a credit limit above zero; until then, or with no limit, it pays the full amount when it buys.
 */

/** Whether the company has approved credit for this dealer's customer record: a credit limit above zero. */
export async function creditApproved(tenantId, customerId) {
  if (!customerId) return false;
  const profile = await BillingProfile.findOne({ tenantId, customerId }).select('creditLimit').lean();
  return (profile?.creditLimit || 0) > 0;
}

/** The customer records among these that the company has approved credit for (one read). */
export async function creditApprovedAmong(tenantId, customerIds) {
  const ids = customerIds.filter(Boolean);
  if (!ids.length) return new Set();
  const rows = await BillingProfile.find({ tenantId, customerId: { $in: ids }, creditLimit: { $gt: 0 } }).select('customerId').lean();
  return new Set(rows.map((r) => String(r.customerId)));
}

/** Whether a customer record is a dealer of the network (the company's credit to a dealer is approved, not assumed). */
export async function isDealerCustomer(tenantId, customerId) {
  return Boolean(customerId) && Boolean(await TradePartner.exists({ tenantId, customerId, kind: 'dealer' }));
}

export const NO_CREDIT = 'NO_CREDIT';
export const noCreditText = (name) => `${name} has no approved credit yet: it pays the full amount. It can ask for credit in its portal, and you approve it under Finance → Requests (or set its credit limit).`;
