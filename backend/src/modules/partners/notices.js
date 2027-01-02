import { User } from '../../models/index.js';
import { notifyMany } from '../../services/notification.service.js';
import { asCompany } from '../../utils/tenantContext.js';
import { TradePartner } from './model.js';
import { dayText } from '../procure/words.js';
import { ymdOf } from '../billing-plus/util.js';

/**
 * Notices to partners' portal logins. A partner's portal request may not create notifications for
 * anyone else (the partner guard), so the people to tell are looked up, and told, as the company:
 * the recipients here are always the active logins of one named partner, nobody else.
 */
export const rs = (p) => `₹${((p || 0) / 100).toLocaleString('en-IN')}`;

/** A moment as its India-time day in words ("16 Jan 2027"), as the sheets show it: never the UTC day, which is the day before until 05:30. */
export const dayIst = (d) => dayText(ymdOf(d));

/** The active portal logins of one partner: { _id }, or the partner of a { vendorId } / { customerId }. */
export function loginIds(tenantId, which) {
  return asCompany(async () => {
    const tp = await TradePartner.findOne({ tenantId, status: 'active', ...which }).select('_id').lean();
    if (!tp) return [];
    return (await User.find({ tenantId, tradePartnerId: tp._id, status: 'active' }).select('_id').lean()).map((u) => u._id);
  });
}

/**
 * Tells one partner's logins. Never fails what it is called from. Returns how many logins were actually told: the guard
 * (services/notification-guard.js) sends to each login only if its role in the partner may open the page the link names, so a login
 * it refuses is not counted, and "the vendor was told" is never said when nobody was.
 */
export async function tellPartner(tenantId, which, notice) {
  try {
    const ids = await loginIds(tenantId, which);
    if (!ids.length) return 0;
    return (await asCompany(() => notifyMany(tenantId, ids, notice))).length;
  } catch {
    return 0;
  }
}

/** The vendor's active portal logins (kept for phase 1 callers). */
export const vendorLoginIds = (tenantId, vendorId) => loginIds(tenantId, { vendorId });

/** A new purchase order, to the vendor's portal logins. */
export function tellVendorOfOrder(ctx, po) {
  const by = po.expectedAt ? ` Wanted by ${po.expectedAt}.` : '';
  return tellPartner(ctx.tenantId, { vendorId: po.vendorId }, {
    type: 'portal.order', title: `New purchase order ${po.number}`,
    body: `${ctx.tenantName} ordered ${po.items.length} item${po.items.length === 1 ? '' : 's'} worth ${rs(po.totals?.grandTotal)}.${by}`,
    link: `/portal/orders/${po._id}`,
  });
}

/** Money paid to a vendor (one payment, or one spread over several bills). */
export function tellVendorOfPayments(ctx, vendorId, payments) {
  const total = payments.reduce((a, p) => a + (p.amount || 0), 0);
  if (!total) return 0;
  const p = payments[0];
  return tellPartner(ctx.tenantId, { vendorId }, {
    type: 'portal.payment', title: `Payment received: ${rs(total)}`,
    body: `${ctx.tenantName} paid you ${rs(total)} by ${p.mode}${p.reference ? ` (reference ${p.reference})` : ''}.`,
    link: '/portal/payments',
  });
}

/** A payment the company recorded from a distributor or dealer (it shows in their portal). */
export function tellCustomerOfPayment(ctx, customerId, amount, against) {
  if (!amount) return 0;
  return tellPartner(ctx.tenantId, { customerId }, {
    type: 'portal.payment', title: `Payment recorded: ${rs(amount)}`,
    body: `${ctx.tenantName} recorded your payment of ${rs(amount)}${against ? ` against ${against}` : ' on account'}.`,
    link: '/portal/money',
  });
}
