import { Product, StockMove } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { moveStock } from '../../services/stock.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { productFilter, productsOut, withTxn } from '../../services/billing.service.js';

/** Stock levels of tracked products, with counts per state and the stock valuation (at purchase price). */
export async function inventory(ctx, q) {
  const f = productFilter(ctx, { ...q, tracked: 'true' });
  const rows = await Product.find(f).sort({ name: 1 }).limit(1000);
  const [summary] = await Product.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, trackStock: true } },
    {
      $group: {
        _id: null,
        products: { $sum: 1 },
        units: { $sum: { $max: ['$stock', 0] } },
        value: { $sum: { $multiply: [{ $max: ['$stock', 0] }, { $ifNull: ['$purchasePrice', 0] }] } },
        saleValue: { $sum: { $multiply: [{ $max: ['$stock', 0] }, '$price'] } },
        out: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } },
        low: { $sum: { $cond: [{ $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] }] }, 1, 0] } },
      },
    },
  ]);
  const s = summary || { products: 0, units: 0, value: 0, saleValue: 0, out: 0, low: 0 };
  const data = (await productsOut(ctx, rows)).map((p) => ({ ...p, value: Math.max(0, p.stock) * (p.purchasePrice || 0) }));
  return { data, summary: { products: s.products, units: s.units, value: s.value, saleValue: s.saleValue, out: s.out, low: s.low, in: s.products - s.out - s.low } };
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
