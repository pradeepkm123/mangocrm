import { Product, StockMove } from '../../models/index.js';
import { moveStock } from '../../services/stock.service.js';
import { ApiError } from '../../utils/errors.js';

/**
 * Keeps the stock ledger in step with a document (invoice, challan, credit note, purchase).
 *
 * The desired effect of a document is computed from its lines and state; the moves already
 * logged against it (StockMove.ref) are summed; only the difference is applied. Creating,
 * editing, cancelling, deleting and restoring a document are therefore all the same call, and
 * running it twice changes nothing. All stock changes go through moveStock().
 */

/** Signed stock effect per product for a set of lines: sign −1 takes goods out, +1 brings them in. */
export function linesEffect(lines, sign) {
  const want = new Map();
  for (const l of lines || []) {
    if (!l.productId || !(Number(l.qty) > 0)) continue;
    const k = String(l.productId);
    want.set(k, (want.get(k) || 0) + sign * Number(l.qty));
  }
  return want;
}

/** Stock effect of a billing document in its current state. */
export function docStockPlan(doc) {
  const active = !doc.deletedAt && doc.stockMode !== 'none';
  switch (doc.type) {
    case 'invoice':
      // Draft invoices (saved as draft) take nothing out until they are issued.
      return { kind: 'sale', want: active && !['Cancelled', 'Draft'].includes(doc.status) ? linesEffect(doc.items, -1) : new Map() };
    case 'challan':
      return { kind: 'sale', want: active && ['Issued', 'Sent', 'Converted'].includes(doc.status) ? linesEffect(doc.items, -1) : new Map() };
    case 'credit_note':
      return { kind: 'sale_return', want: active && ['Issued', 'Sent'].includes(doc.status) ? linesEffect(doc.items, 1) : new Map() };
    default:
      return { kind: 'sale', want: new Map() }; // quotations and proformas never move stock
  }
}

/**
 * Apply the difference between the desired effect and what is already logged for `ref`.
 * Products that are not stock-tracked (or were archived) are skipped. Increases are applied
 * before decreases so moving quantity between lines never fails half-way.
 */
export async function syncRefStock(ctx, { ref, kind, want, note, unitCosts = new Map(), allowNegative = false, reversalCanGoNegative = true, session }) {
  const have = await StockMove.aggregate([
    { $match: { tenantId: ctx.tenantId, 'ref.kind': ref.kind, 'ref.id': ref.id } },
    { $group: { _id: '$productId', qty: { $sum: '$qty' } } },
  ]).session(session || null);
  const haveMap = new Map(have.map((h) => [String(h._id), h.qty]));
  const ids = [...new Set([...want.keys(), ...haveMap.keys()])];
  if (!ids.length) return [];
  const tracked = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids }, trackStock: true }).select('_id purchasePrice').session(session || null);
  const trackedMap = new Map(tracked.map((p) => [String(p._id), p]));
  const deltas = ids
    .map((id) => ({ id, d: Math.round(((want.get(id) || 0) - (haveMap.get(id) || 0)) * 1000) / 1000 }))
    .filter((x) => x.d !== 0 && trackedMap.has(x.id))
    .sort((a, b) => b.d - a.d);
  const moves = [];
  for (const { id, d } of deltas) {
    const unitCost = unitCosts.get(id) ?? trackedMap.get(id).purchasePrice ?? 0;
    // Reversals (giving back what a sale took) may proceed even if stock is short; purchases
    // pass reversalCanGoNegative=false so goods already sold cannot be "un-bought".
    const reversal = Math.sign(d) !== Math.sign(want.get(id) || 0) && (haveMap.get(id) || 0) !== 0;
    moves.push(await moveStock(ctx, { productId: id, qty: d, kind, ref, note, unitCost, allowNegative: allowNegative || (reversal && reversalCanGoNegative), session }));
  }
  return moves.filter(Boolean);
}

/** Refuse up front (before a number is taken) when tracked products do not have enough stock. */
export async function assertStockAvailable(ctx, want, { allowNegative = false, previous = new Map() } = {}) {
  if (allowNegative) return;
  const ids = new Set([...want.keys(), ...previous.keys()]);
  const need = [...ids].map((id) => ({ id, q: (want.get(id) || 0) - (previous.get(id) || 0) })).filter((x) => x.q < 0);
  if (!need.length) return;
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: need.map((x) => x.id) }, trackStock: true }).select('name stock unit');
  for (const p of products) {
    const q = -need.find((x) => x.id === String(p._id)).q;
    if (p.stock < q) throw ApiError.conflict(`Not enough stock for ${p.name}: ${p.stock} ${p.unit || ''} available, ${q} needed`.replace(/\s+/g, ' ').trim());
  }
}

/** Stock already logged against a reference (product → signed qty). */
export async function loggedEffect(ctx, ref) {
  const have = await StockMove.aggregate([
    { $match: { tenantId: ctx.tenantId, 'ref.kind': ref.kind, 'ref.id': ref.id } },
    { $group: { _id: '$productId', qty: { $sum: '$qty' } } },
  ]);
  return new Map(have.map((h) => [String(h._id), h.qty]));
}
