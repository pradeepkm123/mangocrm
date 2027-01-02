import mongoose from 'mongoose';
import { SerialUnit } from './model.js';
import { SalesThrough, VendorClaim } from '../procure/models.js';
import { unitTotals } from '../procure/sales.js';
import { readerOf, unread } from '../conversations/service.js';
import { localDate } from '../../services/helpers.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { DAY, me } from './common.js';
import { partnerCan } from './staff.js';
import { moneyBlock } from './vendor-dashboard-money.js';
import { ordersBlock, stockBlock } from './vendor-dashboard-orders.js';

/**
 * A vendor's overview, everything that matters about its business with the company in one reply (GET /portal/vendor/dashboard).
 *
 * The vendor is the one the login belongs to (ctx.partner.vendorId): no id is read from the request, and every query below also passes the
 * partner guard (scopes.js). Each block is worked out, and sent, only when the login's role may open the page it leads to; a block the role
 * may not see is null and its queries are never run:
 *   money     Money: see     bills, payments, credit (the Bills, Payments, Credit and Ledger pages)
 *   orders    Orders: see    orders, dispatches, requests for quotation
 *   stock     Orders: see    the company's stock of its goods (the Stock page)
 *   claims    Claims: see    shortage and damage claims
 *   sales     Reports: see   sales-through
 * "Needs your attention" (`attention`) holds only what this login can act on now: it needs the page's "see" and the action's own permission
 * (Orders: create and change; Money: approve; Claims: create and change), and unread messages need Messages: see. What waits for an answer the login
 * can see but not give is `others` (the same keys and counts), so the screen never says nothing is waiting while something waits for someone else.
 * Money is integer paise, dates are ISO, days are India time. Nothing here is typed in: every number is counted from the records.
 */

const CLAIM_LIST = 8;
const SALES_TOP = 5;
const SALES_DAYS = 30;
const oid = (x) => new mongoose.Types.ObjectId(String(x));

/** Shortage and damage claims: what is open (waiting for its answer, agreed, disputed), with their value, and the ones to look at first. */
async function claimsBlock(ctx, vid) {
  const t = { tenantId: ctx.tenantId, vendorId: vid };
  const [groups, asked, rest] = await Promise.all([
    VendorClaim.aggregate([
      { $match: { ...t, deletedAt: null, state: { $in: ['open', 'acknowledged', 'disputed'] } } },
      { $group: { _id: '$state', count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$amount', 0] } } } },
    ]),
    VendorClaim.find({ ...t, state: 'open' }).sort({ createdAt: -1 }).limit(CLAIM_LIST).select('number kind state amount createdAt').lean(),
    VendorClaim.find({ ...t, state: { $in: ['acknowledged', 'disputed'] } }).sort({ createdAt: -1 }).limit(CLAIM_LIST).select('number kind state amount createdAt').lean(),
  ]);
  const by = new Map(groups.map((g) => [g._id, g]));
  const of = (s) => ({ count: by.get(s)?.count || 0, amount: by.get(s)?.amount || 0 });
  const [toAnswer, agreed, disputed] = [of('open'), of('acknowledged'), of('disputed')];
  return {
    open: { count: toAnswer.count + agreed.count + disputed.count, amount: toAnswer.amount + agreed.amount + disputed.amount },
    toAnswer, agreed, disputed,
    items: [...asked, ...rest].slice(0, CLAIM_LIST).map((c) => ({ id: String(c._id), number: c.number, kind: c.kind, state: c.state, amount: c.amount || 0, createdAt: c.createdAt })),
    // For the "needs your attention" strip only.
    attn: { toAnswer: { count: toAnswer.count, id: toAnswer.count === 1 ? String(asked[0]?._id || '') || null : null } },
  };
}

/**
 * Sales-through: where its units are now (the Sales-through page's own totals), and in the last 30 days how many the company sent on and how many
 * were sold to customers, with the products that moved most. Quantities only: who bought and at what price are not in the records it reads.
 */
async function salesBlock(ctx, vid, now) {
  const since = new Date(now.getTime() - SALES_DAYS * DAY);
  const [sent, totals, sold] = await Promise.all([
    SalesThrough.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), vendorId: oid(vid), sentAt: { $gte: since } } },
      { $group: { _id: { $ifNull: ['$productId', '$name'] }, productId: { $first: '$productId' }, name: { $first: '$name' }, qty: { $sum: '$qty' } } },
    ]),
    // The units are the company's register: read as the company, for this vendor's units only, for their status and sale day.
    asCompany(() => unitTotals(ctx.tenantId, vid)),
    asCompany(() => SerialUnit.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), vendorId: oid(vid), soldAt: { $gte: since } } },
      { $group: { _id: { $ifNull: ['$productId', '$name'] }, productId: { $first: '$productId' }, name: { $first: '$name' }, qty: { $sum: 1 } } },
    ])),
  ]);
  const rows = new Map();
  for (const r of sent) rows.set(String(r._id), { productId: r.productId ? String(r.productId) : null, name: r.name || '', sent: r.qty, sold: 0 });
  for (const r of sold) {
    const x = rows.get(String(r._id)) || { productId: r.productId ? String(r.productId) : null, name: r.name || '', sent: 0, sold: 0 };
    x.sold = r.qty;
    rows.set(String(r._id), x);
  }
  const top = [...rows.values()].sort((a, b) => b.sold - a.sold || b.sent - a.sent || a.name.localeCompare(b.name)).slice(0, SALES_TOP);
  return {
    totals,
    // Sold out of all it has sent on, as a whole percent (null before anything was sent).
    soldPct: totals.sent ? Math.round((totals.sold / totals.sent) * 100) : null,
    last30: { days: SALES_DAYS, sent: sent.reduce((a, r) => a + r.qty, 0), sold: sold.reduce((a, r) => a + r.qty, 0) },
    top,
  };
}

export async function vendorDashboard(ctx) {
  const p = me(ctx, 'vendor');
  const vid = p.vendorId;
  if (!vid) throw ApiError.forbidden('Not available for your account');
  const now = new Date();
  const today = localDate('Asia/Kolkata', now);
  const can = (perm) => partnerCan(p, perm);
  const [money, orders, stock, claims, sales, messages] = await Promise.all([
    can('money.view') ? moneyBlock(ctx, vid, now, today) : null,
    can('orders.view') ? ordersBlock(ctx, vid, now, today) : null,
    can('orders.view') ? stockBlock(ctx) : null,
    can('warranty.view') ? claimsBlock(ctx, vid) : null,
    can('reports.view') ? salesBlock(ctx, vid, now) : null,
    can('messages.view') ? unread(readerOf(ctx)) : null,
  ]);

  // What is waiting, the most pressing first: each item says how many, and (when there is one) which record. A block the login may not see is not read.
  const waits = [];
  const wait = (key, need, count, id) => { if (count > 0) waits.push({ key, can: can(need), count, id }); };
  if (orders) wait('orders', 'orders.manage', orders.attn.waiting.count, orders.attn.waiting.id);
  if (money) wait('credit', 'money.approve', money.credit.requestWaiting ? 1 : 0);
  if (orders) wait('quotes', 'orders.manage', orders.attn.toQuote.count, orders.attn.toQuote.id);
  if (claims) wait('claims', 'warranty.manage', claims.attn.toAnswer.count, claims.attn.toAnswer.id);
  if (orders) wait('invoices', 'orders.manage', orders.attn.noInvoice.count, orders.attn.noInvoice.id);
  // For this login to act on now, and for someone else to answer (it can see them, not act on them).
  const attention = waits.filter((x) => x.can).map((x) => ({ key: x.key, count: x.count, ...(x.count === 1 && x.id ? { id: x.id } : {}) }));
  const others = waits.filter((x) => !x.can).map((x) => ({ key: x.key, count: x.count }));
  if (messages?.unread > 0) attention.push({ key: 'messages', count: messages.unread });
  if (orders) delete orders.attn;
  if (claims) delete claims.attn;

  return { today, attention, others, money, orders, stock, claims, sales };
}
