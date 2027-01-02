import { z } from 'zod';
import { fields } from '../../validators/index.js';
import mongoose from 'mongoose';
import { Vendor } from '../billing-plus/model.js';
import { SerialUnit } from '../partners/model.js';
import { PurchaseOrder, SalesThrough } from './models.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';

/**
 * Sales-through for vendors (docs/VENDOR_SCM_PLAN.md phase 6, decision 6; CHANNEL_NETWORK_PLAN E3).
 *  - When the company dispatches units it bought from a vendor (received on a purchase order, so the
 *    unit carries the vendor), a record is made for that vendor: product, batch, serials, quantity,
 *    the vendor's orders they came on and the day they were sent.
 *  - The vendor's portal lists its records, with where each unit is now: in the market (with a
 *    distributor or dealer), sold to an end customer, or back with the company. The buyer, its details,
 *    the price and the margin are never in the reply: the record does not hold them, and the units are
 *    read for their status and sale date only.
 *  - Staff see, per vendor and product, how the units received were inspected, sent and sold.
 * By serial (and batch) only: goods without serials are one stock figure per product, with no vendor.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.day('A date as YYYY-MM-DD');
export const ST = {
  list: z.object({
    from: ymd.optional(),
    to: ymd.optional(),
    productId: id.optional(),
    page: z.coerce.number().int().min(1).max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
};
const oid = (x) => new mongoose.Types.ObjectId(String(x));
const IST = '+05:30';

/**
 * At the company's dispatch (partners/trade.js dispatchTransfer, inside its transaction): the units
 * that came from a vendor, as `{ u, l }` (the unit before it is sent, the sale's line), make one record
 * per vendor, product and batch.
 */
export async function recordSalesThrough(ctx, t, rows, session) {
  const groups = new Map();
  for (const { u, l } of rows) {
    const k = `${u.vendorId}|${l.productId || ''}|${u.batch || ''}`;
    const g = groups.get(k) || { vendorId: u.vendorId, productId: l.productId || null, name: l.name, batch: u.batch || undefined, unitIds: [], serials: [], orders: new Set() };
    g.unitIds.push(u._id);
    g.serials.push(u.serial);
    if (u.orderId) g.orders.add(String(u.orderId));
    groups.set(k, g);
  }
  if (!groups.size) return;
  const sentAt = t.shipment?.dispatchedAt || new Date();
  await SalesThrough.create([...groups.values()].map(({ orders, ...g }) => ({
    tenantId: ctx.tenantId, transferId: t._id, ...g, orderIds: [...orders].map(oid), qty: g.serials.length, sentAt,
  })), { session, ordered: true });
}

/** Where a unit is now, as the vendor is told it: in the market, sold to an end customer, or back with us. */
export function whereNow(u) {
  if (!u) return 'market';
  if (u.soldAt || u.status === 'sold') return 'sold';
  if (u.ownerId == null && u.toId == null && ['in_stock', 'returned', 'inspection', 'quarantined', 'vendor_returned'].includes(u.status)) return 'back';
  return 'market';
}

const range = (q) => {
  const at = {};
  if (q.from) at.$gte = new Date(`${q.from}T00:00:00${IST}`);
  if (q.to) at.$lte = new Date(`${q.to}T23:59:59.999${IST}`);
  return Object.keys(at).length ? { sentAt: at } : {};
};

/**
 * The vendor's sales-through: its records, newest first, each unit with where it is now; and its
 * totals over all its units sent out. Built from the record and the unit's status and sale date only.
 */
export async function portalSalesThrough(ctx, q = {}) {
  if (ctx.partner?.kind !== 'vendor' || !ctx.partner.vendorId) throw ApiError.forbidden('Not available for your account');
  const vendorId = ctx.partner.vendorId;
  const f = { tenantId: ctx.tenantId, vendorId, ...range(q), ...(q.productId ? { productId: q.productId } : {}) };
  const limit = q.limit || 25;
  const skip = ((q.page || 1) - 1) * limit;
  const [rows, total] = await Promise.all([
    SalesThrough.find(f).sort({ sentAt: -1, _id: -1 }).skip(skip).limit(limit).select('productId name batch unitIds serials qty orderIds sentAt').lean(),
    SalesThrough.countDocuments(f),
  ]);
  const orders = await PurchaseOrder.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(rows.flatMap((r) => r.orderIds.map(String)))].map(oid) } }).select('number').lean();
  const orderNo = new Map(orders.map((o) => [String(o._id), o.number]));
  // The units are the company's register: read as the company, for these records' units, status and sale date only.
  const [units, totals] = await asCompany(() => Promise.all([
    SerialUnit.find({ tenantId: ctx.tenantId, _id: { $in: rows.flatMap((r) => r.unitIds) } }).select('status ownerId toId soldAt').lean(),
    unitTotals(ctx.tenantId, vendorId),
  ]));
  const unit = new Map(units.map((u) => [String(u._id), u]));
  return {
    items: rows.map((r) => {
      const serials = r.serials.map((s, k) => {
        const u = unit.get(String(r.unitIds[k]));
        const where = whereNow(u);
        return { serial: s, where, soldAt: where === 'sold' ? u?.soldAt || null : null };
      });
      return {
        id: String(r._id), sentAt: r.sentAt, productId: r.productId ? String(r.productId) : null, name: r.name || '', batch: r.batch || '', qty: r.qty,
        orders: r.orderIds.map((o) => orderNo.get(String(o))).filter(Boolean), serials,
        market: serials.filter((x) => x.where === 'market').length, sold: serials.filter((x) => x.where === 'sold').length, back: serials.filter((x) => x.where === 'back').length,
      };
    }),
    total, page: q.page || 1, limit, totals,
  };
}

/** Over all of a vendor's units the company sent out (once or more): where they are now. */
export async function unitTotals(tenantId, vendorId) {
  const [x] = await SerialUnit.aggregate([
    { $match: { tenantId: oid(tenantId), vendorId: oid(vendorId), 'trail.0': { $exists: true } } },
    { $project: { where: whereExpr } },
    { $group: { _id: null, sent: { $sum: 1 }, market: { $sum: { $cond: [{ $eq: ['$where', 'market'] }, 1, 0] } }, sold: { $sum: { $cond: [{ $eq: ['$where', 'sold'] }, 1, 0] } }, back: { $sum: { $cond: [{ $eq: ['$where', 'back'] }, 1, 0] } } } },
  ]);
  return { sent: x?.sent || 0, market: x?.market || 0, sold: x?.sold || 0, back: x?.back || 0 };
}

// whereNow() for the aggregation (a missing field is not null there: $ifNull makes it so).
const isNull = (f) => ({ $eq: [{ $ifNull: [f, null] }, null] });
const whereExpr = {
  $switch: {
    branches: [
      { case: { $or: [{ $not: [isNull('$soldAt')] }, { $eq: ['$status', 'sold'] }] }, then: 'sold' },
      { case: { $and: [isNull('$ownerId'), isNull('$toId'), { $in: ['$status', ['in_stock', 'returned', 'inspection', 'quarantined', 'vendor_returned']] }] }, then: 'back' },
    ],
    default: 'market',
  },
};

/**
 * For staff: a vendor's units received on purchase orders, per product: waiting for inspection, in
 * quarantine, sent back to the vendor, in the company's stock, in the market and sold to end customers.
 */
export async function vendorStockFlow(ctx, vendorId) {
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: assertId(vendorId) }).select('name').lean();
  if (!v) throw ApiError.notFound('Vendor not found');
  const rows = await SerialUnit.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), vendorId: v._id } },
    {
      $project: {
        productId: 1, name: 1,
        bucket: {
          $switch: {
            branches: [
              { case: { $eq: ['$status', 'inspection'] }, then: 'inspection' },
              { case: { $eq: ['$status', 'quarantined'] }, then: 'quarantined' },
              { case: { $eq: ['$status', 'vendor_returned'] }, then: 'sentBack' },
              { case: { $or: [{ $not: [isNull('$soldAt')] }, { $eq: ['$status', 'sold'] }] }, then: 'sold' },
              { case: { $and: [isNull('$ownerId'), isNull('$toId'), { $in: ['$status', ['in_stock', 'returned']] }] }, then: 'inStock' },
            ],
            default: 'market',
          },
        },
      },
    },
    { $group: { _id: { p: '$productId', b: '$bucket' }, name: { $first: '$name' }, n: { $sum: 1 } } },
  ]);
  const by = new Map();
  for (const r of rows) {
    const k = String(r._id.p || '');
    const p = by.get(k) || { productId: r._id.p ? String(r._id.p) : null, name: r.name || '', received: 0, inspection: 0, quarantined: 0, sentBack: 0, inStock: 0, market: 0, sold: 0 };
    p[r._id.b] += r.n;
    p.received += r.n;
    by.set(k, p);
  }
  const products = [...by.values()].sort((a, b) => b.received - a.received || a.name.localeCompare(b.name));
  const sum = (key) => products.reduce((a, p) => a + p[key], 0);
  return {
    vendorId: String(v._id), vendor: v.name, products,
    totals: { received: sum('received'), inspection: sum('inspection'), quarantined: sum('quarantined'), sentBack: sum('sentBack'), inStock: sum('inStock'), market: sum('market'), sold: sum('sold') },
  };
}
