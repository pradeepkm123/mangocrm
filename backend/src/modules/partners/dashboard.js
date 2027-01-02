import mongoose from 'mongoose';
import { BillingDoc, Product } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { branchValue } from '../../models/plugins.js';
import { localDate, resolveRange } from '../../services/helpers.js';
import { Purchase } from '../billing-plus/model.js';
import { customerBalances, vendorBalances } from '../billing-plus/balances.js';
import { monthly } from '../billing-plus/overview.js';
import { monthKeys } from '../billing-plus/util.js';
import { lateFilter } from '../billing-plus/bill-due.js';
import { PurchaseOrder } from '../procure/models.js';
import { PaymentCheck } from '../payproof/model.js';
import { giftCounts } from '../rewards/gifts.js';
import { dashboardFigures as rewardFigures } from '../rewards/overview.js';
import { ReturnNote, RetailSale, SerialUnit, StockBalance, TradeLink, TradeOrder, TradePartner, TradePayment, TradeTransfer, WarrantyClaim } from './model.js';

const OPEN_CLAIM = ['raised', 'forwarded', 'accepted'];
const DUE = { $max: [0, { $subtract: [{ $subtract: ['$totals.grandTotal', '$amountPaid'] }, { $ifNull: ['$amountCredited', 0] }] }] };
const NET = { $subtract: [{ $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $ifNull: ['$paid', 0] }] }, { $ifNull: ['$credited', 0] }] };
const one = (rows, k = 'v') => rows[0]?.[k] || 0;

/**
 * The Super Admin dashboard's partner network figures (docs/CHANNEL_NETWORK_PLAN.md, phase D): who is
 * in the network, what was sold into it and inside it, what partners owe and the company owes its
 * vendors, stock across the network, open claims, payments to check and sales against purchases.
 *
 * The network belongs to the whole company (partners, their sales and stock have no branch), so the
 * figures are worked out only while every branch is viewed: with one branch open the answer says so,
 * and nobody limited to a branch sees another branch's money through it. Each part needs the
 * permission of the page it opens; every figure is an aggregation of the records, none is stored.
 */
export async function networkDashboard(ctx, q = {}) {
  const r = resolveRange(q);
  const out = { range: { from: r.fromYmd, to: r.toYmd, key: q.range || 'month' } };
  if (branchValue()) return { ...out, allBranches: false };
  out.allBranches = true;
  const tid = new mongoose.Types.ObjectId(String(ctx.tenantId));
  const t = { tenantId: tid };
  const inRange = { $gte: r.from, $lt: r.to };
  const now = new Date();
  const jobs = [];
  const trade = can(ctx, 'customers.view'); // distributors and dealers (Partners › Partners)
  const vend = can(ctx, 'vendors.view');
  const partners = await TradePartner.find(t).select('kind status customerId').lean();
  const kindOf = new Map(partners.map((p) => [String(p._id), p.kind]));

  if (trade || vend) {
    jobs.push(Promise.all([
      TradeLink.distinct('dealerId', { ...t, active: true }),
      TradePartner.aggregate([{ $match: { ...t, createdAt: inRange } }, { $group: { _id: { kind: '$kind', byDistributor: { $ne: [{ $ifNull: ['$registeredBy', null] }, null] } }, n: { $sum: 1 } } }]),
    ]).then(([linked, added]) => {
      const linkedSet = new Set(linked.map(String));
      const count = (kind) => {
        const of = partners.filter((p) => p.kind === kind);
        return { active: of.filter((p) => p.status === 'active').length, disabled: of.filter((p) => p.status !== 'active').length, added: added.filter((a) => a._id.kind === kind).reduce((s, a) => s + a.n, 0) };
      };
      out.partners = {
        ...(vend ? { vendors: count('vendor') } : {}),
        ...(trade ? {
          distributors: count('distributor'),
          dealers: {
            ...count('dealer'),
            withoutDistributor: partners.filter((p) => p.kind === 'dealer' && p.status === 'active' && !linkedSet.has(String(p._id))).length,
            addedByDistributors: added.filter((a) => a._id.kind === 'dealer' && a._id.byDistributor).reduce((s, a) => s + a.n, 0),
          },
        } : {}),
      };
    }));
  }

  if (can(ctx, 'billing.view')) {
    jobs.push(Promise.all([
      TradeTransfer.aggregate([{ $match: { ...t, sellerId: null, state: { $ne: 'cancelled' }, date: inRange } }, { $group: { _id: '$buyerId', v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      TradeTransfer.aggregate([{ $match: { ...t, sellerId: { $ne: null }, state: { $ne: 'cancelled' }, date: inRange } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      RetailSale.aggregate([{ $match: { ...t, date: inRange } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 }, units: { $sum: { $sum: '$lines.qty' } } } }]),
      TradeOrder.countDocuments({ ...t, sellerId: null, state: 'sent' }),
      // Returns asked for, and shortages reported at a receipt (J3), both waiting for the company: decided
      // on the same list, counted apart (older notes have no kind: they are returns).
      ReturnNote.countDocuments({ ...t, sellerId: null, state: 'requested', kind: { $ne: 'shortage' } }),
      ReturnNote.countDocuments({ ...t, sellerId: null, state: 'requested', kind: 'shortage' }),
      TradeTransfer.aggregate([{ $match: { ...t, sellerId: null, state: { $in: ['packed', 'dispatched'] } } }, { $group: { _id: '$state', n: { $sum: 1 } } }]),
    ]).then(([company, inner, retail, orders, returns, shortages, ship]) => {
      const byKind = (kind) => company.filter((c) => kindOf.get(String(c._id)) === kind).reduce((a, c) => ({ v: a.v + c.v, n: a.n + c.n }), { v: 0, n: 0 });
      out.sales = {
        toNetwork: { amount: company.reduce((a, c) => a + c.v, 0), n: company.reduce((a, c) => a + c.n, 0), distributors: byKind('distributor'), dealers: byKind('dealer') },
        distributorsToDealers: { amount: one(inner), n: one(inner, 'n') },
        retail: { amount: one(retail), n: one(retail, 'n'), units: one(retail, 'units') },
        waiting: { orders, returns, shortages, toDispatch: ship.find((s) => s._id === 'packed')?.n || 0, onTheWay: ship.find((s) => s._id === 'dispatched')?.n || 0 },
      };
    }));

    // What distributors and dealers owe the company (their customer records' balances, as in Billing),
    // and what dealers owe their distributors (the sales between them, less advances).
    const cust = partners.filter((p) => p.kind !== 'vendor' && p.customerId);
    const custKind = new Map(cust.map((p) => [String(p.customerId), p.kind]));
    const ids = cust.map((p) => p.customerId);
    jobs.push(Promise.all([
      ids.length ? customerBalances(ctx, ids) : new Map(),
      ids.length ? BillingDoc.aggregate([{ $match: { ...t, deletedAt: null, customerId: { $in: ids }, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: now } } }, { $group: { _id: null, v: { $sum: DUE }, n: { $sum: 1 } } }]) : [],
      TradeTransfer.aggregate([
        { $match: { ...t, sellerId: { $ne: null }, state: { $ne: 'cancelled' } } },
        // A sale with no due date is never overdue (in an expression a missing date sorts before every date).
        { $group: { _id: { s: '$sellerId', b: '$buyerId' }, net: { $sum: NET }, overdue: { $sum: { $cond: [{ $and: [{ $eq: [{ $type: '$dueDate' }, 'date'] }, { $lt: ['$dueDate', now] }, { $gt: [NET, 0] }] }, NET, 0] } } } },
      ]),
      TradePayment.aggregate([{ $match: { ...t, reversedAt: null } }, { $group: { _id: { s: '$sellerId', b: '$buyerId' }, adv: { $sum: '$unallocated' } } }]),
    ]).then(([bal, late, pairs, adv]) => {
      const owe = { distributor: 0, dealer: 0 };
      for (const [k, row] of bal) if (row.balance > 0 && custKind.has(k)) owe[custKind.get(k)] += row.balance;
      const advance = new Map(adv.map((a) => [`${a._id.s}:${a._id.b}`, a.adv]));
      const dealersOwe = pairs.reduce((a, p) => a + Math.max(0, p.net - (advance.get(`${p._id.s}:${p._id.b}`) || 0)), 0);
      out.receivables = {
        total: owe.distributor + owe.dealer, distributors: owe.distributor, dealers: owe.dealer,
        overdue: one(late), overdueInvoices: one(late, 'n'),
        dealersOweDistributors: dealersOwe, dealersOverdueToDistributors: pairs.reduce((a, p) => a + p.overdue, 0),
      };
    }));
  }

  if (can(ctx, 'purchases.view')) {
    jobs.push(Promise.all([
      vendorBalances(ctx),
      Purchase.aggregate([{ $match: { ...t, deletedAt: null, status: { $in: ['Unpaid', 'Partially Paid'] }, ...lateFilter(now) } }, { $group: { _id: null, v: { $sum: { $subtract: ['$totals.grandTotal', '$amountPaid'] } }, n: { $sum: 1 } } }]),
      Purchase.aggregate([{ $match: { ...t, deletedAt: null, status: { $ne: 'Cancelled' }, date: inRange } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      PurchaseOrder.aggregate([{ $match: { ...t, deletedAt: null, status: { $in: ['open', 'partly_received'] } } }, { $group: { _id: { $ifNull: ['$vendorState', 'sent'] }, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]), // older orders have no vendor side: read as sent
    ]).then(([vb, overdue, bills, orders]) => {
      const po = (s) => orders.find((o) => o._id === s)?.n || 0;
      out.purchases = {
        billed: one(bills), bills: one(bills, 'n'),
        payable: [...vb.values()].reduce((a, x) => a + Math.max(0, x.balance), 0), overdue: one(overdue), overdueBills: one(overdue, 'n'),
        openOrders: { n: orders.reduce((a, o) => a + o.n, 0), amount: orders.reduce((a, o) => a + o.v, 0), waitingVendor: po('sent'), dispatched: po('dispatched') },
      };
    }));
  }

  // Units in stock: the company's own (Billing stock) with inventory.view; the partners' with customers.view.
  if (can(ctx, 'inventory.view') || trade) {
    jobs.push(Promise.all([
      can(ctx, 'inventory.view') ? Product.aggregate([{ $match: { ...t, trackStock: true, active: true } }, { $group: { _id: null, v: { $sum: { $max: ['$stock', 0] } }, n: { $sum: 1 } } }]) : null,
      trade ? StockBalance.aggregate([{ $match: { ...t, onHand: { $gt: 0 } } }, { $group: { _id: '$partnerId', v: { $sum: '$onHand' } } }]) : null,
      trade ? SerialUnit.aggregate([{ $match: { ...t, status: { $in: ['in_transit', 'inspection', 'quarantined'] } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]) : null,
    ]).then(([own, held, units]) => {
      const by = (kind) => (held || []).filter((h) => kindOf.get(String(h._id)) === kind).reduce((a, h) => a + h.v, 0);
      out.stock = {
        ...(own ? { company: one(own), products: one(own, 'n') } : {}),
        ...(held ? { distributors: by('distributor'), dealers: by('dealer') } : {}),
        ...(units ? { inTransit: units.find((u) => u._id === 'in_transit')?.n || 0, onHold: units.filter((u) => u._id !== 'in_transit').reduce((a, u) => a + u.n, 0) } : {}),
      };
    }));
  }

  if (can(ctx, 'warranty.view')) {
    jobs.push(Promise.all([
      WarrantyClaim.aggregate([{ $match: { ...t, state: { $in: OPEN_CLAIM } } }, { $group: { _id: { withUs: { $eq: [{ $ifNull: ['$withId', null] }, null] } }, n: { $sum: 1 }, oldest: { $min: '$createdAt' } } }]),
      WarrantyClaim.countDocuments({ ...t, state: { $in: ['resolved', 'rejected'] }, closedAt: inRange }),
      WarrantyClaim.countDocuments({ ...t, createdAt: inRange }),
    ]).then(([open, closed, raised]) => {
      const us = open.find((o) => o._id.withUs);
      const them = open.find((o) => !o._id.withUs);
      const oldest = [us?.oldest, them?.oldest].filter(Boolean).sort((a, b) => a - b)[0];
      out.claims = { open: (us?.n || 0) + (them?.n || 0), withUs: us?.n || 0, withDistributors: them?.n || 0, oldestDays: oldest ? Math.floor((now - oldest) / 864e5) : null, raised, closed };
    }));
  }

  if (can(ctx, 'payments.verify')) {
    jobs.push(PaymentCheck.aggregate([{ $match: { ...t, removedAt: null, kind: { $in: ['receipt', 'vendor'] }, state: { $in: ['waiting', 'flagged'] } } }, { $group: { _id: '$state', n: { $sum: 1 } } }])
      .then((rows) => { out.checks = { waiting: rows.find((x) => x._id === 'waiting')?.n || 0, flagged: rows.find((x) => x._id === 'flagged')?.n || 0 }; }));
  }

  // Gift orders waiting on the company (Partner Rewards, phase F2): requests and direct gifts to approve, gifts to dispatch.
  if (can(ctx, 'rewards.view')) {
    jobs.push(giftCounts(ctx.tenantId).then((g) => { out.gifts = g; }));
    // The points partners hold and the coupons running now (package A of phase F): optional tiles on the dashboard.
    jobs.push(rewardFigures(ctx.tenantId).then((r) => { out.rewards = r; }));
  }

  // Sales (invoices less credit notes) against purchases (bills), month by month, the same as Billing › Overview.
  if (can(ctx, 'billing.view')) {
    jobs.push(monthly(ctx, monthKeys(localDate(), 12), { received: false, purchases: can(ctx, 'purchases.view') }).then((rows) => { out.trend = rows; }));
  }

  await Promise.all(jobs);
  return out;
}
