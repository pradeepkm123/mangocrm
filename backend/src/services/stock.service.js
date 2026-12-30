import { Product, StockMove, PayAdjustment } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { assertId } from '../middleware/auth.js';
import { emitEvent } from '../jobs/events.js';

const followers = [];
/**
 * Called after every stock move, inside its transaction when it has one: fn(ctx, { product, qty,
 * move, session }). The warehouses module (modules/stores) uses it to keep its split of the stock whole.
 */
export function followStockMoves(fn) {
  followers.push(fn);
}

/**
 * The only way to change a product's stock. Atomically applies a signed quantity to
 * Product.stock and writes a StockMove row with the resulting balance.
 *
 *   moveStock(ctx, { productId, qty: -2, kind: 'job_issue', ref: { kind: 'Service', id, label: 'Ticket #12' } })
 *
 * - Products without trackStock are ignored (returns null) so callers can pass any line item.
 * - allowNegative=false (default) refuses to take stock below zero.
 * - Pass `session` to join a caller's transaction.
 */
export async function moveStock(ctx, { productId, qty, kind, ref, note, unitCost = 0, allowNegative = false, session }) {
  const q = Number(qty);
  if (!Number.isFinite(q) || q === 0) throw ApiError.badRequest('Quantity must be a non-zero number');
  const _id = assertId(String(productId));
  const filter = { tenantId: ctx.tenantId, _id, trackStock: true };
  if (q < 0 && !allowNegative) filter.stock = { $gte: -q };
  const p = await Product.findOneAndUpdate(filter, { $inc: { stock: q } }, { returnDocument: 'after', session });
  if (!p) {
    const exists = await Product.findOne({ tenantId: ctx.tenantId, _id }).session(session || null);
    if (!exists) throw ApiError.badRequest('Product not found');
    if (!exists.trackStock) return null;
    throw ApiError.conflict(`Not enough stock for ${exists.name}: ${exists.stock} ${exists.unit || ''} available`.trim());
  }
  const [move] = await StockMove.create([{ tenantId: ctx.tenantId, productId: _id, qty: q, balance: p.stock, kind, unitCost, ref, note, by: ctx.userId }], { session });
  // Modules that keep their own view of the stock follow the move in the same transaction (warehouses).
  for (const fn of followers) await fn(ctx, { product: p, qty: q, move, session });
  // Stock just fell to its low-stock level (or ran out): Mango's low-stock rule tells who restocks.
  // The rule re-reads the product, so a move whose transaction is undone causes nothing.
  const low = p.lowStockAt || 0;
  if (q < 0 && p.stock <= low && p.stock - q > low) emitEvent('stock.low', ctx, { productId: String(_id), stock: p.stock });
  return { product: p, move };
}

/** Stock movements for one product, newest first. */
export async function stockHistory(ctx, productId, { limit = 100 } = {}) {
  return StockMove.find({ tenantId: ctx.tenantId, productId: assertId(productId) }).sort({ at: -1 }).limit(Math.min(Number(limit) || 100, 500)).populate({ path: 'by', select: 'name' });
}

/**
 * Create a payroll adjustment (bonus, deduction, advance recovery, reimbursement) that
 * payroll applies to the user's slip for `month` (YYYY-MM).
 */
export async function addPayAdjustment(ctx, { userId, month, kind, amount, reason, ref, session }) {
  if (!(Number(amount) > 0)) throw ApiError.badRequest('Amount must be greater than zero');
  const [a] = await PayAdjustment.create([{ tenantId: ctx.tenantId, userId: assertId(String(userId)), month, kind, amount: Math.round(amount), reason, ref, createdBy: ctx.userId }], { session });
  return a;
}
