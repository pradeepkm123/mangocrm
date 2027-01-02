import { CreditChange } from './model.js';
import { asCompany } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';

/**
 * The amendment history of credit accounts (docs/CHANNEL_NETWORK_PLAN.md G1). Every place that changes
 * a credit limit or credit days calls this: a request decided (in its transaction) and the forms that
 * change them by hand (billing terms, a dealer's terms, a vendor). Written as the company: a
 * partner's portal request may read its own changes but never writes them itself.
 */
export async function recordCreditChange(ctx, change, { session } = {}) {
  const from = { limit: change.from?.limit || 0, days: change.from?.days || 0 };
  const to = { limit: change.to?.limit || 0, days: change.to?.days || 0 };
  if (from.limit === to.limit && from.days === to.days) return null;
  const doc = {
    tenantId: ctx.tenantId, kind: change.kind,
    customerId: change.customerId || null, linkId: change.linkId || null, vendorId: change.vendorId || null,
    partnerId: change.partnerId || null, providerId: change.providerId || null,
    from, to, why: change.why, requestId: change.requestId || null, requestNumber: change.requestNumber || undefined,
    note: change.note ? String(change.note).slice(0, 500) : undefined,
    byId: ctx.userId || null, byName: ctx.userName || '', byPartner: ctx.partner?.name || undefined,
  };
  const [row] = await asCompany(() => CreditChange.create([doc], session ? { session } : {}));
  return row;
}

/**
 * After a change made by hand outside a transaction: the change is made either way, so a failure to
 * write its history is logged (the audit log holds the change too) and never undoes it.
 */
export function noteCreditChange(ctx, change) {
  return recordCreditChange(ctx, change).catch((err) => {
    logger.error({ err, kind: change.kind }, 'credit history: could not record a change');
    return null;
  });
}

/**
 * A change as a screen reads it. A partner reading it in its portal (`portal`, with `company` the company's name) sees who decided as
 * the company, never which of the company's staff did it (the same rule as a request's decision), and not the reason a member of staff
 * typed with a change made by hand: that stays in the company's own history. The decision of a request, the reason a distributor gave
 * for its dealer's terms, and what the system wrote (no person behind it) are for the partner to read.
 */
export const changeView = (c, { portal = false, company = 'The company' } = {}) => ({
  id: String(c._id), kind: c.kind, at: c.createdAt,
  from: { limit: c.from?.limit || 0, days: c.from?.days || 0 },
  to: { limit: c.to?.limit || 0, days: c.to?.days || 0 },
  why: c.why, requestNumber: c.requestNumber || '', note: portal && !c.byPartner && c.byId && c.why === 'edit' ? '' : c.note || '',
  // Nobody's hand behind it: the start-up clamp of credit days to 30 (services/migrations.service.js). The screens say "Changed automatically", not "by hand".
  auto: c.why === 'edit' && !c.byId && !c.byPartner,
  byName: c.byPartner ? (portal ? c.byPartner : `${c.byName || ''}${c.byName ? ' · ' : ''}${c.byPartner}`) : portal ? company : (c.byName || ''),
  ...(portal ? {} : {
    customerId: c.customerId ? String(c.customerId) : null, linkId: c.linkId ? String(c.linkId) : null, vendorId: c.vendorId ? String(c.vendorId) : null,
    partnerId: c.partnerId ? String(c.partnerId) : null, providerId: c.providerId ? String(c.providerId) : null,
  }),
});
