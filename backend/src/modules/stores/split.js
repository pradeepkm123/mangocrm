import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { followStockMoves } from '../../services/stock.service.js';
import { Warehouse, WarehouseStock, StoreMove, StoreTransfer } from './model.js';

/**
 * How the company's stock is split over its warehouses (model.js has the rule): the other
 * warehouses' figures are kept; what is on open transfers is on the way or found short; the main
 * warehouse holds the rest of `Product.stock`.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));

/** The main warehouse, made the first time it is needed. */
export async function ensureMain(tenantId, byName) {
  const found = await Warehouse.findOne({ tenantId, main: true });
  if (found) return found;
  try {
    return await Warehouse.create({ tenantId, name: 'Main warehouse', code: 'MAIN', main: true, createdByName: byName || 'MangoFlo' });
  } catch (e) {
    if (e?.code === 11000) {
      const again = await Warehouse.findOne({ tenantId, main: true });
      if (again) return again;
      // The code MAIN is taken by another warehouse: name the main one apart.
      return Warehouse.create({ tenantId, name: 'Main warehouse', code: `MAIN-${Date.now().toString(36).toUpperCase().slice(-4)}`, main: true, createdByName: byName || 'MangoFlo' });
    }
    throw e;
  }
}

/**
 * For each product (or the ones given), what is not in the main warehouse: each other warehouse's
 * figure, what is on the way on transfers, and what was found short and is not found or written off.
 */
export async function elsewhere(tenantId, productIds = null, session = null) {
  const pf = productIds ? { productId: { $in: productIds.map(oid) } } : {};
  const lf = productIds ? { 'lines.productId': { $in: productIds.map(oid) } } : {};
  const [held, open] = await Promise.all([
    WarehouseStock.aggregate([{ $match: { tenantId: oid(tenantId), qty: { $gt: 0 }, ...pf } }, { $project: { warehouseId: 1, productId: 1, qty: 1 } }]).session(session),
    StoreTransfer.aggregate([
      { $match: { tenantId: oid(tenantId), state: { $in: ['dispatched', 'short'] }, ...lf } },
      { $unwind: '$lines' },
      ...(productIds ? [{ $match: { 'lines.productId': { $in: productIds.map(oid) } } }] : []),
      {
        $group: {
          _id: '$lines.productId',
          transit: { $sum: { $cond: [{ $eq: ['$state', 'dispatched'] }, '$lines.qty', 0] } },
          missing: { $sum: { $cond: [{ $eq: ['$state', 'short'] }, { $subtract: ['$lines.qty', { $add: ['$lines.received', '$lines.found', '$lines.writtenOff'] }] }, 0] } },
        },
      },
    ]).session(session),
  ]);
  const out = new Map();
  const row = (pid) => {
    const k = String(pid);
    if (!out.has(k)) out.set(k, { others: 0, transit: 0, missing: 0, byWarehouse: new Map() });
    return out.get(k);
  };
  for (const h of held) {
    const r = row(h.productId);
    r.others += h.qty;
    r.byWarehouse.set(String(h.warehouseId), (r.byWarehouse.get(String(h.warehouseId)) || 0) + h.qty);
  }
  for (const o of open) Object.assign(row(o._id), { transit: o.transit, missing: o.missing });
  return out;
}
const none = { others: 0, transit: 0, missing: 0, byWarehouse: new Map() };
export const mainQty = (stock, e = none) => (stock || 0) - e.others - e.transit - e.missing;

/** What one warehouse holds of a product now. */
export async function heldIn(tenantId, wh, productId, session = null) {
  if (!wh.main) {
    const r = await WarehouseStock.findOne({ tenantId, warehouseId: wh._id, productId }).session(session).lean();
    return r?.qty || 0;
  }
  const p = await Product.findOne({ tenantId, _id: productId }).select('stock').session(session).lean();
  const e = (await elsewhere(tenantId, [productId], session)).get(String(productId));
  return mainQty(p?.stock, e);
}

/** Change a warehouse's figure (never the main one's, which is the rest) and log it. */
export async function bumpHeld(ctx, { warehouseId, productId, name, qty, kind, ref }, session) {
  if (!qty) return;
  const filter = { tenantId: ctx.tenantId, warehouseId, productId };
  if (qty < 0) {
    const r = await WarehouseStock.updateOne({ ...filter, qty: { $gte: -qty } }, { $inc: { qty } }, { session });
    if (!r.modifiedCount) throw ApiError.conflict(`Not enough ${name || 'stock'} in this warehouse any more`);
  } else {
    await WarehouseStock.updateOne(filter, { $inc: { qty }, $set: { name } }, { upsert: true, session });
  }
  await StoreMove.create([{ tenantId: ctx.tenantId, warehouseId, productId, name, qty, kind, ref, byName: ctx.userName }], { session });
}

/**
 * After every stock move that takes stock (bills, job materials, adjustments, sales to partners):
 * when the main warehouse no longer covers it, the rest comes off the other warehouses, largest
 * first, so the warehouses always add up to the stock. Logged as taken by that move.
 */
followStockMoves((ctx, { product, qty, move, session }) => asCompany(async () => {
  if (qty >= 0) return;
  const tenantId = ctx.tenantId;
  const any = await WarehouseStock.exists({ tenantId, productId: product._id, qty: { $gt: 0 } }).session(session || null);
  if (!any) return;
  const e = (await elsewhere(tenantId, [product._id], session)).get(String(product._id));
  let short = -mainQty(product.stock, e);
  if (short <= 0) return;
  const rows = await WarehouseStock.find({ tenantId, productId: product._id, qty: { $gt: 0 } }).sort({ qty: -1 }).session(session || null);
  for (const r of rows) {
    if (short <= 0) break;
    const take = Math.min(r.qty, short);
    const done = await WarehouseStock.updateOne({ _id: r._id, tenantId, qty: { $gte: take } }, { $inc: { qty: -take } }, { session });
    if (!done.modifiedCount) continue;
    short -= take;
    await StoreMove.create([{
      tenantId, warehouseId: r.warehouseId, productId: product._id, name: product.name, qty: -take, kind: 'drawn',
      ref: { kind: move.ref?.kind || 'StockMove', id: move.ref?.id || move._id, label: move.ref?.label || move.note || move.kind },
      byName: ctx.userName,
    }], { session });
  }
}));

/**
 * Units of the company that left a warehouse other than the main one on a sale: the sale took them
 * off the main warehouse's figure, so that warehouse gives as many to the main one.
 */
export async function unitsLeft(ctx, list, ref, session) {
  const by = new Map();
  for (const u of list) {
    const k = `${u.warehouseId}:${u.productId}`;
    by.set(k, { ...u, n: (by.get(k)?.n || 0) + 1 });
  }
  await asCompany(async () => {
    for (const x of by.values()) {
      const r = await WarehouseStock.findOne({ tenantId: ctx.tenantId, warehouseId: x.warehouseId, productId: x.productId }).session(session);
      const take = Math.min(r?.qty || 0, x.n);
      if (take > 0) await bumpHeld(ctx, { warehouseId: x.warehouseId, productId: x.productId, name: x.name, qty: -take, kind: 'drawn', ref }, session);
    }
  });
}
