import { Product, StockMove } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { moveStock } from '../../services/stock.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { productFilter, productsOut, withTxn } from '../../services/billing.service.js';
import { pageMeta, parsePaging } from '../../utils/query.js';

const SORTS = { name: { name: 1 }, qty: { stock: -1, name: 1 }, updated: { updatedAt: -1, name: 1 } };
const isLow = { $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] }] };

/** Tracked products in the order asked for; value sorts (stock × price) are worked out in the database. */
function findRows(ctx, f, sort, skip, limit) {
  if (sort !== 'value' && sort !== 'saleValue') return Product.find(f).sort(SORTS[sort] || SORTS.name).skip(skip).limit(limit);
  const price = sort === 'value' ? { $ifNull: ['$purchasePrice', 0] } : '$price';
  return Product.aggregate([
    { $match: { ...f, deletedAt: null } },
    { $addFields: { v: { $multiply: [{ $max: ['$stock', 0] }, price] } } },
    { $sort: { v: -1, name: 1 } }, { $skip: skip }, { $limit: limit }, { $project: { _id: 1 } },
  ]).then(async (ids) => {
    const at = new Map(ids.map((d, i) => [String(d._id), i]));
    const docs = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids.map((d) => d._id) } });
    return docs.sort((a, b) => at.get(String(a._id)) - at.get(String(b._id)));
  });
}

/**
 * Stock levels of tracked products, with counts per state and the stock valuation (at purchase and sale price).
 * q.stock: in | low | out | positive (anything on hand); q.sort: name | qty | updated | value | saleValue.
 * Pass page (and limit) to page through the list; without it up to 1000 products come back.
 */
export async function inventory(ctx, q) {
  const f = productFilter(ctx, { ...q, tracked: 'true' });
  const paged = q.page !== undefined;
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const tracked = { tenantId: ctx.tenantId, deletedAt: null, trackStock: true };
  const [rows, total, [summary], cats] = await Promise.all([
    findRows(ctx, f, q.sort, paged ? paging.skip : 0, paged ? paging.limit : 1000),
    paged ? Product.countDocuments(f) : null,
    Product.aggregate([
      { $match: tracked },
      {
        $group: {
          _id: null,
          products: { $sum: 1 },
          units: { $sum: { $max: ['$stock', 0] } },
          value: { $sum: { $multiply: [{ $max: ['$stock', 0] }, { $ifNull: ['$purchasePrice', 0] }] } },
          saleValue: { $sum: { $multiply: [{ $max: ['$stock', 0] }, '$price'] } },
          out: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } },
          low: { $sum: { $cond: [isLow, 1, 0] } },
          lowUnits: { $sum: { $cond: [isLow, '$stock', 0] } },
        },
      },
    ]),
    Product.aggregate([{ $match: tracked }, { $group: { _id: { $ifNull: ['$category', ''] }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
  ]);
  const s = summary || { products: 0, units: 0, value: 0, saleValue: 0, out: 0, low: 0, lowUnits: 0 };
  const data = (await productsOut(ctx, rows)).map((p) => ({ ...p, value: Math.max(0, p.stock) * (p.purchasePrice || 0), saleValue: Math.max(0, p.stock) * (p.price || 0) }));
  return {
    data,
    summary: { products: s.products, units: s.units, value: s.value, saleValue: s.saleValue, out: s.out, low: s.low, in: s.products - s.out - s.low, lowUnits: s.lowUnits, positive: s.products - s.out },
    categories: cats.map((c) => ({ name: c._id, count: c.n })),
    ...(paged ? { meta: pageMeta(total, paging) } : {}),
  };
}

export async function stockLog(ctx, productId, q = {}) {
  const p = await findScoped(Product, ctx, productId);
  const moves = await StockMove.find({ tenantId: ctx.tenantId, productId: p._id }).sort({ at: -1, _id: -1 }).limit(Math.min(Number(q.limit) || 200, 500)).populate({ path: 'by', select: 'name' });
  return { product: (await productsOut(ctx, [p]))[0], moves };
}

/** Manual adjustment with a reason: add, remove, or set the counted quantity. */
export async function adjust(ctx, { productId, mode, qty, reason, unitCost }) {
  const p = await findScoped(Product, ctx, productId);
  if (!p.trackStock) throw ApiError.badRequest(`${p.name} does not track stock. Turn on stock tracking first.`);
  const delta = mode === 'add' ? qty : mode === 'remove' ? -qty : qty - p.stock;
  if (!delta) throw ApiError.badRequest(mode === 'set' ? `Stock is already ${p.stock}` : 'Quantity must be more than zero');
  const r = await moveStock(ctx, { productId: p._id, qty: delta, kind: 'adjustment', ref: { kind: 'Adjustment', id: p._id, label: 'Manual adjustment' }, note: reason, unitCost: unitCost ?? p.purchasePrice ?? 0 });
  await audit(ctx, 'inventory.adjust', { entity: 'Product', entityId: p._id, summary: `Stock of ${p.name} ${delta > 0 ? '+' : ''}${delta} → ${r.product.stock} (${reason})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'products' });
  return { product: (await productsOut(ctx, [r.product]))[0], move: r.move };
}

/** Physical count: set many products to their counted quantity in one transaction. */
export async function bulkSet(ctx, { items, reason }) {
  const ids = [...new Set(items.map((i) => i.productId))];
  if (ids.length !== items.length) throw ApiError.badRequest('Each product may appear only once');
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) } });
  if (products.length !== ids.length) throw ApiError.badRequest('One or more products were not found');
  const untracked = products.filter((p) => !p.trackStock);
  if (untracked.length) throw ApiError.badRequest(`Stock is not tracked for ${untracked.map((p) => p.name).slice(0, 3).join(', ')}`);
  const byId = new Map(products.map((p) => [String(p._id), p]));
  let changed = 0;
  await withTxn(async (session) => {
    changed = 0;
    for (const it of items) {
      const p = await Product.findOne({ tenantId: ctx.tenantId, _id: byId.get(it.productId)._id }).session(session); // fresh count inside the transaction
      const delta = it.stock - p.stock;
      if (!delta) continue;
      await moveStock(ctx, { productId: p._id, qty: delta, kind: 'adjustment', ref: { kind: 'Adjustment', id: p._id, label: 'Stock count' }, note: reason, unitCost: p.purchasePrice || 0, allowNegative: true, session });
      changed += 1;
    }
  });
  await audit(ctx, 'inventory.bulk', { entity: 'Product', summary: `Stock count: updated ${changed} product${changed === 1 ? '' : 's'} (${reason})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'products' });
  return { changed, unchanged: items.length - changed };
}
