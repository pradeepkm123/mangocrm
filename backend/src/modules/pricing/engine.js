import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { asCompany } from '../../utils/tenantContext.js';
import { localDate } from '../../services/helpers.js';
import { PriceList } from './model.js';

/**
 * Which price a sale gets (docs/CHANNEL_NETWORK_PLAN.md H1). Every active list of the seller (the
 * company, or a distributor) for this buyer (its kind, or the buyer itself), standard or a campaign
 * running that day, is looked at. In a list, a product's own line comes before its brand's, and a
 * brand's before its category's; the slab for the quantity is used. Across lists the lowest price
 * wins, and the line says which list it came from. No list: null, and the caller keeps its old rule.
 *
 * The lists are read as the company: the caller passes the seller from its trusted context (the
 * company's staff, or the distributor's own portal), and a partner is only ever given the price
 * worked out for itself, never a list.
 */

const norm = (s) => String(s || '').trim().toLowerCase();
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const RANK = { product: 0, brand: 1, category: 2 };

/** The lists of one seller that apply to this buyer on this day. */
export async function listsFor(tenantId, { sellerId = null, buyer, date }) {
  const day = localDate('Asia/Kolkata', date ? new Date(date) : new Date());
  const audience = buyer.kind === 'distributor' ? 'distributors' : 'dealers';
  return asCompany(() => PriceList.find({
    tenantId, ownerId: sellerId ? oid(sellerId) : null, active: true,
    $and: [
      { $or: [{ audience: 'partner', partnerId: oid(buyer.id) }, { audience }] },
      { $or: [{ kind: 'standard' }, { kind: 'campaign', from: { $lte: day }, to: { $gte: day } }] },
    ],
  }).lean());
}

function matches(line, p) {
  if (line.target === 'product') return String(line.productId) === String(p._id);
  if (line.target === 'brand') return !!line.brand && norm(line.brand) === norm(p.brand);
  return !!line.category && norm(line.category) === norm(p.category);
}
/** The slab for this quantity (the one with the largest minimum reached), else the line itself. */
function atQty(line, qty) {
  let best = null;
  for (const s of line.slabs || []) if (qty >= s.minQty && (!best || s.minQty > best.minQty)) best = s;
  return best || line;
}
const priceOf = (rule, listPrice) => (rule.price != null ? rule.price : Math.round((listPrice * (100 - (rule.discountPct || 0))) / 100));

/** One list's line for this product: its own line first, then its brand's, then its category's. */
function lineIn(list, p) {
  let best = null;
  for (const l of list.lines || []) if (matches(l, p) && (!best || RANK[l.target] < RANK[best.target])) best = l;
  return best;
}

/** The best price for one product at one quantity, from the lists given. */
function bestOf(lists, p, qty) {
  let win = null;
  for (const list of lists) {
    const line = lineIn(list, p);
    if (!line) continue;
    const price = priceOf(atQty(line, qty), p.price || 0);
    if (!win || price < win.price) win = { price, list: { id: String(list._id), name: list.name, kind: list.kind, ...(list.kind === 'campaign' ? { to: list.to } : {}) } };
  }
  return win;
}

async function productsOf(tenantId, ids) {
  const rows = await asCompany(() => Product.find({ tenantId, _id: { $in: [...new Set(ids.map(String))].map(oid) } }).select('name price brand category').lean());
  return new Map(rows.map((p) => [String(p._id), p]));
}

/**
 * The prices for some lines of a sale: [{ productId, qty, listPrice, price, list }], in their order.
 * price and list are null where no list applies.
 */
export async function quoteLines(tenantId, { sellerId = null, buyer, lines, date }) {
  const [lists, products] = await Promise.all([listsFor(tenantId, { sellerId, buyer, date }), productsOf(tenantId, lines.map((l) => l.productId))]);
  return lines.map((l) => {
    const p = products.get(String(l.productId));
    const qty = Math.max(1, Number(l.qty) || 1);
    const win = p && lists.length ? bestOf(lists, p, qty) : null;
    return { productId: String(l.productId), qty, listPrice: p?.price ?? null, price: win?.price ?? null, list: win?.list ?? null };
  });
}

/**
 * Fill in the rate of the lines a sale leaves without one, from the seller's lists for the buyer.
 * A rate typed on a line is kept. A line at its list's price (filled here, or the sale form's own
 * price from the same quote) carries the list it came from (priceList).
 */
export async function fillRates(tenantId, { sellerId = null, buyer, lines, date }) {
  if (!lines.length) return lines;
  const quoted = await quoteLines(tenantId, { sellerId, buyer, lines, date });
  return lines.map((l, i) => {
    const q = quoted[i];
    if (q.price == null || (l.rate != null && l.rate !== q.price)) return l;
    return { ...l, rate: q.price, priceList: { listId: q.list.id, name: q.list.name } };
  });
}

/**
 * A price book for some products: the price at one unit and the lower prices from larger quantities
 * ({ minQty, price }), each with its list. For the portal's catalogue: the partner's own prices only.
 */
export async function priceBook(tenantId, { sellerId = null, buyer, products }) {
  const lists = await listsFor(tenantId, { sellerId, buyer });
  const out = new Map();
  if (!lists.length) return out;
  for (const p of products) {
    const one = bestOf(lists, p, 1);
    // Every quantity at which some matching line's slab starts.
    const steps = new Set();
    for (const list of lists) for (const s of lineIn(list, p)?.slabs || []) steps.add(s.minQty);
    const tiers = [];
    let last = one?.price ?? (p.price || 0);
    for (const q of [...steps].sort((a, b) => a - b)) {
      const w = bestOf(lists, p, q);
      if (w && w.price < last) { tiers.push({ minQty: q, price: w.price, list: w.list.name }); last = w.price; }
    }
    if (one || tiers.length) out.set(String(p._id), { price: one?.price ?? null, list: one?.list ?? null, tiers });
  }
  return out;
}
