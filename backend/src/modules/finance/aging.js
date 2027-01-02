import mongoose from 'mongoose';
import { BillingDoc, Customer, Task } from '../../models/index.js';
import { branchMatch } from '../../models/plugins.js';
import { BillingProfile, Purchase, Vendor } from '../billing-plus/model.js';
import { customerBalances, vendorBalances } from '../billing-plus/balances.js';
import { rupeesStr } from '../billing-plus/util.js';
import { TradePartner, TradeLink, TradeTransfer } from '../partners/model.js';
import { partnerNames } from '../partners/common.js';
import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { toCsv } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';

/**
 * Outstanding aging (docs/CHANNEL_NETWORK_PLAN.md G2; the brief's 10.5 and 10.8): what is unpaid, by
 * party, in the buckets not due, 1–30, 31–60, 61–90 and 90+ days past the due date (a bill with no
 * due date ages from its date). Three sides:
 * - receivable: the company's invoices, by customer (distributors and dealers among them);
 * - payable: the vendors' bills to the company (purchases.view);
 * - network: each distributor's sales to its dealers, seen by staff and kept in the distributor's ledger.
 * Everything is worked out from the bills when asked. Money is integer paise.
 */

export const BUCKETS = [
  { key: 'notDue', label: 'Not due' },
  { key: 'd1_30', label: '1–30 days' },
  { key: 'd31_60', label: '31–60 days' },
  { key: 'd61_90', label: '61–90 days' },
  { key: 'd90', label: '90+ days' },
];
const KEYS = BUCKETS.map((b) => b.key);
const OVERDUE_KEYS = KEYS.slice(1);
const BUCKET = {
  $switch: {
    branches: [
      { case: { $lte: ['$age', 0] }, then: 'notDue' },
      { case: { $lte: ['$age', 30] }, then: 'd1_30' },
      { case: { $lte: ['$age', 60] }, then: 'd31_60' },
      { case: { $lte: ['$age', 90] }, then: 'd61_90' },
    ],
    default: 'd90',
  },
};
const inBucket = (k) => ({ $sum: { $cond: [{ $eq: ['$bucket', k] }, '$due', 0] } });
const SIDES = {
  receivable: { label: 'Receivables' },
  payable: { label: 'Payables', perm: 'purchases.view' },
  network: { label: 'Network receivables' },
};

/** Unpaid bills of one side, grouped by party: each bucket's amount, the bills, the oldest age. */
function byParty(Model, match, due, party, name) {
  const now = new Date();
  return Model.aggregate([
    { $match: match },
    { $project: { party, name, due, age: { $dateDiff: { startDate: { $ifNull: ['$dueDate', '$date'] }, endDate: now, unit: 'day', timezone: 'Asia/Kolkata' } } } },
    { $match: { due: { $gt: 0 } } },
    { $set: { bucket: BUCKET } },
    {
      $group: {
        _id: '$party', name: { $first: '$name' }, total: { $sum: '$due' }, bills: { $sum: 1 }, oldest: { $max: '$age' },
        ...Object.fromEntries(KEYS.map((k) => [k, inBucket(k)])),
      },
    },
  ]);
}

/** Aggregates do not cast: ids go to them as ObjectIds. */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const bucketsOf = (g) => Object.fromEntries(KEYS.map((k) => [k, g[k] || 0]));
const overdueOf = (b) => OVERDUE_KEYS.reduce((a, k) => a + b[k], 0);

async function receivables(ctx) {
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const groups = await byParty(
    BillingDoc,
    { ...t, ...branchMatch(), type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } },
    { $max: [0, { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $add: [{ $ifNull: ['$amountPaid', 0] }, { $ifNull: ['$amountCredited', 0] }] }] }] },
    '$customerId',
    '$customerSnapshot.name',
  );
  const ids = groups.map((g) => g._id).filter(Boolean);
  const [partners, profiles, names] = await Promise.all([
    TradePartner.find({ tenantId: ctx.tenantId, customerId: { $in: ids } }).select('customerId kind').lean(),
    BillingProfile.find({ tenantId: ctx.tenantId, customerId: { $in: ids } }).select('customerId creditLimit').lean(),
    Customer.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).setOptions({ withDeleted: true }).select('name deletedAt').lean(),
  ]);
  const kindBy = new Map(partners.map((p) => [String(p.customerId), p.kind]));
  const limitBy = new Map(profiles.map((p) => [String(p.customerId), p.creditLimit || 0]));
  const known = new Map(names.map((c) => [String(c._id), c]));
  return groups.map((g) => {
    const k = String(g._id);
    const b = bucketsOf(g);
    return {
      key: `customer:${k}`, side: 'receivable', name: known.get(k)?.name || g.name || '—', kind: kindBy.get(k) || 'customer',
      customerId: k, vendorId: null, provider: null,
      bills: g.bills, total: g.total, overdue: overdueOf(b), oldestDays: Math.max(0, g.oldest || 0), buckets: b, limit: limitBy.get(k) || 0,
      // Archived while money is still owed: its statement opens, the record itself does not. Another branch's: neither.
      ...(known.get(k)?.deletedAt ? { archived: true } : {}),
      ...(known.has(k) ? {} : { open: false }),
    };
  });
}

async function payables(ctx) {
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const groups = await byParty(
    Purchase,
    { ...t, status: { $in: ['Unpaid', 'Partially Paid'] } },
    { $max: [0, { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $ifNull: ['$amountPaid', 0] }] }] },
    '$vendorId',
    '$vendorSnapshot.name',
  );
  const vs = await Vendor.find({ tenantId: ctx.tenantId, _id: { $in: groups.map((g) => g._id).filter(Boolean) } }).select('name creditLimit').lean();
  const vBy = new Map(vs.map((v) => [String(v._id), v]));
  return groups.map((g) => {
    const k = String(g._id);
    const b = bucketsOf(g);
    return {
      key: `vendor:${k}`, side: 'payable', name: vBy.get(k)?.name || g.name || '—', kind: 'vendor',
      customerId: null, vendorId: k, provider: null,
      bills: g.bills, total: g.total, overdue: overdueOf(b), oldestDays: Math.max(0, g.oldest || 0), buckets: b, limit: vBy.get(k)?.creditLimit || 0,
      ...(can(ctx, 'vendors.view') ? {} : { open: false }),
    };
  });
}

/** Each distributor's unpaid sales to each dealer (what a dealer paid ahead is not netted here: it is unallocated money, not a bill). */
async function network(ctx) {
  const groups = await byParty(
    TradeTransfer,
    { tenantId: ctx.tenantId, sellerId: { $ne: null }, state: { $ne: 'cancelled' } },
    { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $add: [{ $ifNull: ['$paid', 0] }, { $ifNull: ['$credited', 0] }] }] },
    { s: '$sellerId', b: '$buyerId' },
    null,
  );
  const [names, links] = await Promise.all([
    partnerNames(ctx.tenantId, groups.flatMap((g) => [g._id.s, g._id.b])),
    TradeLink.find({ tenantId: ctx.tenantId, distributorId: { $in: groups.map((g) => g._id.s) } }).select('distributorId dealerId creditLimit').lean(),
  ]);
  const limitBy = new Map(links.map((l) => [`${l.distributorId}:${l.dealerId}`, l.creditLimit || 0]));
  return groups.map((g) => {
    const b = bucketsOf(g);
    const pair = `${g._id.s}:${g._id.b}`;
    return {
      key: `network:${pair}`, side: 'network', name: names.get(String(g._id.b))?.name || '—', kind: 'dealer',
      customerId: null, vendorId: null, provider: { id: String(g._id.s), name: names.get(String(g._id.s))?.name || '—' },
      bills: g.bills, total: g.total, overdue: overdueOf(b), oldestDays: Math.max(0, g.oldest || 0), buckets: b, limit: limitBy.get(pair) || 0,
    };
  });
}

const LOAD = { receivable: receivables, payable: payables, network };

/** One side's aging, every party (for the dashboard's totals and the page). */
export async function agingRows(ctx, side) {
  const s = SIDES[side];
  if (!s) throw ApiError.badRequest('Choose receivable, payable or network');
  if (s.perm && !can(ctx, s.perm)) throw ApiError.forbidden(`Missing permission: ${s.perm}`);
  return LOAD[side](ctx);
}

export function totalsOf(rows) {
  const buckets = Object.fromEntries(KEYS.map((k) => [k, rows.reduce((a, r) => a + r.buckets[k], 0)]));
  return {
    parties: rows.length, bills: rows.reduce((a, r) => a + r.bills, 0), total: rows.reduce((a, r) => a + r.total, 0),
    overdue: overdueOf(buckets), overdueParties: rows.filter((r) => r.overdue > 0).length, buckets,
  };
}

/** The most overdue first: by the oldest bucket with money in it, then by the amount there. */
const worstFirst = (a, b) => {
  for (const k of [...OVERDUE_KEYS].reverse()) if (b.buckets[k] !== a.buckets[k]) return b.buckets[k] - a.buckets[k];
  return b.total - a.total || a.name.localeCompare(b.name);
};

/**
 * The aging page: one side by party, the most overdue first, with totals; for receivables, the
 * ledger balance (with advances and opening balance) and the open collection to-dos of each party.
 */
export async function aging(ctx, q = {}, { extras = true } = {}) {
  const side = q.side || 'receivable';
  let rows = await agingRows(ctx, side);
  const needle = (q.q || '').trim().toLowerCase();
  if (needle) rows = rows.filter((r) => r.name.toLowerCase().includes(needle) || (r.provider?.name || '').toLowerCase().includes(needle));
  if (q.overdue) rows = rows.filter((r) => r.overdue > 0);
  rows.sort(worstFirst);
  const totals = totalsOf(rows);
  const page = q.page || 1;
  const limit = q.limit || 25;
  const items = rows.slice((page - 1) * limit, page * limit);
  if (extras && side === 'receivable' && items.length) {
    const ids = items.map((r) => oid(r.customerId));
    const [bal, todos] = await Promise.all([
      customerBalances(ctx, ids),
      Task.aggregate([
        { $match: { tenantId: ctx.tenantId, 'related.kind': 'customer', 'related.id': { $in: ids }, done: false, deletedAt: null } },
        { $group: { _id: '$related.id', n: { $sum: 1 } } },
      ]),
    ]);
    const todoBy = new Map(todos.map((x) => [String(x._id), x.n]));
    for (const r of items) {
      r.balance = bal.get(r.customerId)?.balance ?? r.total;
      r.todos = todoBy.get(r.customerId) || 0;
    }
  }
  if (extras && side === 'payable' && items.length) {
    const bal = await vendorBalances(ctx, items.map((r) => oid(r.vendorId)));
    for (const r of items) r.balance = bal.get(r.vendorId)?.balance ?? r.total;
  }
  return { side, buckets: BUCKETS, items, total: rows.length, page, limit, totals };
}

/** The aging as a CSV file (every party of the side, as filtered). */
export async function agingCsv(ctx, q = {}) {
  const side = q.side || 'receivable';
  const { items } = await aging(ctx, { ...q, page: 1, limit: 100000 }, { extras: false });
  const cols = [
    ...(side === 'network' ? [{ label: 'Distributor', get: (r) => r.provider?.name }] : []),
    { label: side === 'payable' ? 'Vendor' : side === 'network' ? 'Dealer' : 'Customer', get: (r) => r.name },
    ...(side === 'receivable' ? [{ label: 'Kind', get: (r) => r.kind }] : []),
    { label: 'Unpaid bills', get: (r) => r.bills },
    ...BUCKETS.map((b) => ({ label: b.label, get: (r) => rupeesStr(r.buckets[b.key]) })),
    { label: 'Total unpaid', get: (r) => rupeesStr(r.total) },
    { label: 'Overdue', get: (r) => rupeesStr(r.overdue) },
    { label: 'Oldest (days past due)', get: (r) => r.oldestDays },
    { label: 'Credit limit', get: (r) => (r.limit ? rupeesStr(r.limit) : '') },
  ];
  await audit(ctx, 'finance.aging.export', { entity: 'aging', summary: `Exported the ${SIDES[side].label.toLowerCase()} aging (${items.length} parties)` });
  return { name: `aging-${side}`, body: toCsv(items, cols) };
}
