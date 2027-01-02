import { Product, Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { escapeRegex } from '../../utils/query.js';
import { WorkflowRule } from '../rules/models.js';
import { PurchaseOrder } from '../procure/models.js';
import { StockBalance, StockAlert, TradePartner, TradeLink, TradeTransfer } from './model.js';
import { me, partnerBrief, tellStaff, DAY } from './common.js';
import { tellPartner } from './notices.js';

/**
 * How much stock each side has, and the reminders when it runs out or low.
 *
 *  1. A vendor sees the company's stock of the products it supplies: what the company holds (balance), what is free to sell
 *     (available), what is on order, and whether each is in stock, low or out. It is told when one runs out or low.
 *  2. The company's staff see each distributor's balance and available stock (downstream.js, the partner's sheet) and are told
 *     when a distributor's product runs out or low.
 *  3. A distributor sees each of its dealers' balance and available stock, and is told when one of them runs out or low.
 *
 * Balance = what the holder has on its shelf (on hand, including units held for a sale not dispatched yet); available = balance less
 * those held units: what it can sell now. Money and prices are never part of it.
 *
 * Out: nothing free to sell of a product it has held (a product still on its way is not "out"). Low: free stock at or under the low
 * level: the holder's own (it sets it on its Stock page), else a fifth of the most it has held at once (`peak`), and for the company's
 * own stock the `lowStockAt` of the product. A product is told again only after a week, or when it gets worse (low, then out); when the
 * stock recovers it is forgotten, so the next time it runs low is told as new.
 */

export const LOW_SHARE = 0.2; // with no level of its own, a holder is low at a fifth of the most it has held ...
export const MIN_PEAK = 5; // ... once it has held at least this many (a holder of fewer has no default low level, only "out")
export const REMIND_AFTER_DAYS = 7;

/** Where a holder's stock of one product stands: 'out', 'low' or 'ok', with the free quantity and the low level in force. */
export function levelOf(r) {
  const onHand = r.onHand || 0;
  const available = onHand - (r.reserved || 0);
  const peak = Math.max(r.peak || 0, onHand);
  const lowAt = r.lowAt > 0 ? r.lowAt : peak >= MIN_PEAK ? Math.floor(peak * LOW_SHARE) : 0;
  // Never held any: nothing to run out of (stock still on its way is neither low nor out).
  if (peak <= 0) return { state: 'ok', available, lowAt };
  if (available <= 0) return { state: 'out', available, lowAt };
  return { state: lowAt > 0 && available <= lowAt ? 'low' : 'ok', available, lowAt };
}

/** The company's own stock of a product: out at nothing, low at or under the level it set (0: no level, so no "low"). */
export function productLevel(p) {
  const stock = p.stock || 0;
  const lowAt = p.lowStockAt || 0;
  return { state: stock <= 0 ? 'out' : lowAt > 0 && stock <= lowAt ? 'low' : 'ok', stock, lowAt };
}

const ORDER = { out: 0, low: 1, ok: 2 };
const byLevel = (a, b) => ORDER[a.level] - ORDER[b.level] || String(a.name).localeCompare(String(b.name));

/** One stock row as a screen shows it. */
export function stockRow(r) {
  const l = levelOf(r);
  return {
    productId: String(r.productId), name: r.name || '', onHand: r.onHand || 0, reserved: r.reserved || 0, available: Math.max(0, l.available), incoming: r.incoming || 0,
    lowAt: l.lowAt, ownLowAt: r.lowAt || 0, level: l.state,
  };
}

/** Products, balance and available units, and how many are low or out, of rows made by stockRow. */
export function stockTotals(items) {
  const held = items.filter((x) => x.onHand > 0 || x.incoming > 0 || x.level !== 'ok');
  return {
    products: held.length, balance: held.reduce((a, x) => a + x.onHand, 0), available: held.reduce((a, x) => a + x.available, 0),
    incoming: held.reduce((a, x) => a + x.incoming, 0), low: held.filter((x) => x.level === 'low').length, out: held.filter((x) => x.level === 'out').length,
  };
}

// ------------------------------------------------------------------ a distributor sees its dealers' stock

/** Rows of stock held by these partners, read as the company (a partner reads only its own record). */
const rowsOf = (tenantId, partnerIds) => asCompany(() => StockBalance.find({ tenantId, partnerId: { $in: partnerIds }, $or: [{ onHand: { $ne: 0 } }, { incoming: { $gt: 0 } }, { peak: { $gt: 0 } }] })
  .select('partnerId productId name onHand reserved incoming lowAt peak').limit(20000).lean());

/** The figures of each partner's stock, by partner id (balance, available, incoming, how many products are low or out): the lists of partners. */
export async function stocksOf(tenantId, partnerIds) {
  const out = new Map(partnerIds.map((id) => [String(id), stockTotals([])]));
  if (!partnerIds.length) return out;
  const by = new Map();
  for (const r of await rowsOf(tenantId, partnerIds)) by.set(String(r.partnerId), [...(by.get(String(r.partnerId)) || []), stockRow(r)]);
  for (const [id, items] of by) out.set(id, stockTotals(items));
  return out;
}

/** What one of this distributor's dealers holds now, by product. Only a dealer it supplies now: never another distributor's. */
export async function dealerStock(ctx, dealerId) {
  const p = me(ctx, 'distributor');
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, distributorId: p.id, dealerId: assertId(dealerId), active: true }).lean();
  if (!link) throw ApiError.notFound('Dealer not found');
  const [dealer, rows] = await Promise.all([partnerBrief(ctx.tenantId, link.dealerId), rowsOf(ctx.tenantId, [link.dealerId])]);
  const items = rows.map(stockRow).sort(byLevel);
  return { dealer: { id: String(link.dealerId), name: dealer?.name || '—' }, items, totals: stockTotals(items) };
}

// ------------------------------------------------------------------ a vendor sees the company's stock of its products

/** The most rows of it sent at once. The levels and totals are counted over every product; the worst come first, so a cap never hides one. */
export const VENDOR_STOCK_ROWS = 500;

/**
 * The company's stock of the products this vendor supplies (the ones on its purchase orders, and the ones made its own in the catalogue):
 * supplied by it so far, the company's balance and available stock, the low level, and what is still on order. A product whose
 * stock the company does not track has no levels. Never costs, prices, customers or other vendors.
 */
export async function vendorStock(ctx, q = {}) {
  const v = me(ctx, 'vendor');
  const t = { tenantId: ctx.tenantId };
  // Its own orders (the partner guard holds this read to them): what it supplied, and what is still to come.
  const orders = await PurchaseOrder.find({ ...t, vendorId: v.vendorId, status: { $ne: 'cancelled' }, vendorState: { $ne: 'declined' } }).select('items.productId items.qty items.received status').lean();
  const supplied = new Map();
  const coming = new Map();
  for (const o of orders) {
    for (const l of o.items) {
      if (!l.productId) continue;
      const k = String(l.productId);
      supplied.set(k, (supplied.get(k) || 0) + (l.received || 0));
      if (['open', 'partly_received'].includes(o.status)) coming.set(k, (coming.get(k) || 0) + Math.max(0, (l.qty || 0) - (l.received || 0)));
    }
  }
  const f = { ...t, active: true, trackStock: true, kind: { $ne: 'service' }, $or: [{ _id: { $in: [...supplied.keys()] } }, { vendorId: v.vendorId }] };
  if (q.q) f.name = new RegExp(escapeRegex(q.q), 'i');
  // The company's products, read as the company, for exactly the ones this vendor supplies: all of them, as the totals count them all.
  const products = await asCompany(() => Product.find(f).select('name sku unit stock lowStockAt').lean());
  const held = await heldForDispatch(ctx.tenantId, products.map((x) => x._id));
  let items = products.map((x) => {
    const l = productLevel(x);
    const packed = held.get(String(x._id)) || 0;
    const free = Math.max(0, x.stock || 0);
    return {
      productId: String(x._id), name: x.name, sku: x.sku || '', unit: x.unit || '',
      supplied: supplied.get(String(x._id)) || 0, balance: free + packed, held: packed, available: free,
      lowAt: l.lowAt, onOrder: coming.get(String(x._id)) || 0, level: l.state,
    };
  }).sort(byLevel);
  const totals = {
    products: items.length, out: items.filter((x) => x.level === 'out').length, low: items.filter((x) => x.level === 'low').length,
    balance: items.reduce((a, x) => a + x.balance, 0), available: items.reduce((a, x) => a + x.available, 0), onOrder: items.reduce((a, x) => a + x.onOrder, 0),
  };
  if (q.level) items = items.filter((x) => x.level === q.level);
  return { items: items.slice(0, VENDOR_STOCK_ROWS), totals };
}

/** Units the company has invoiced to partners and not yet dispatched: off its stock count, still in its warehouse. By product id. */
async function heldForDispatch(tenantId, productIds) {
  if (!productIds.length) return new Map();
  const rows = await asCompany(() => TradeTransfer.aggregate([
    { $match: { tenantId: assertId(String(tenantId)), sellerId: null, state: 'packed' } },
    { $unwind: '$lines' },
    { $match: { 'lines.productId': { $in: productIds } } },
    { $group: { _id: '$lines.productId', qty: { $sum: '$lines.qty' } } },
  ]));
  return new Map(rows.map((r) => [String(r._id), r.qty]));
}

// ------------------------------------------------------------------ the reminders

const list = (xs, n = 4) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ` and ${xs.length - n} more` : ''}`;
/** "Out of stock: A, B. Running low: C (3 left)." for rows { name, available, state }. */
function bodyOf(rows) {
  const out = rows.filter((x) => x.state === 'out');
  const low = rows.filter((x) => x.state === 'low');
  return [out.length && `Out of stock: ${list(out.map((x) => x.name))}.`, low.length && `Running low: ${list(low.map((x) => `${x.name} (${x.available} left)`))}.`].filter(Boolean).join(' ');
}
/** The worst state first: "Out of stock: A", "3 products are out of stock", "Low stock: B", "2 products are running low"; with `who`, "Ben: A is out of stock". */
function titleOf(rows, who) {
  const out = rows.filter((x) => x.state === 'out');
  const pick = out.length ? out : rows;
  const label = out.length ? 'out of stock' : 'running low';
  if (who) return pick.length === 1 ? `${who}: ${pick[0].name} is ${label}` : `${who}: ${pick.length} products are ${label}`;
  return pick.length === 1 ? `${out.length ? 'Out of stock' : 'Low stock'}: ${pick[0].name}` : `${pick.length} products are ${label}`;
}
const add = (map, key, row) => map.set(key, [...(map.get(key) || []), row]);

/**
 * Tells who needs to know that a product ran out or low, once each (see the top of the file). Always on: a job runs it every quarter of
 * an hour. The "Low stock at a partner" rule (rules/catalog.js), when the Super Admin has switched it on, already tells a partner and
 * the people who send it stock about the level the partner set itself, so those two are left to it. Returns how many notices were sent.
 */
export async function remindStockLevels({ tenantId, now = new Date() }) {
  const tid = assertId(String(tenantId));
  // Stock that came in before peaks were kept, or by a route that does not note it.
  await StockBalance.updateMany({ tenantId: tid, $expr: { $gt: ['$onHand', { $ifNull: ['$peak', 0] }] } }, [{ $set: { peak: '$onHand' } }], { updatePipeline: true });
  const [partners, links, rows, alerts, rule, tenant] = await Promise.all([
    TradePartner.find({ tenantId: tid, status: 'active', kind: { $in: ['distributor', 'dealer'] } }).select('name kind').lean(),
    TradeLink.find({ tenantId: tid, active: true }).select('distributorId dealerId').lean(),
    StockBalance.find({ tenantId: tid, peak: { $gt: 0 } }).select('partnerId productId name onHand reserved lowAt peak').limit(50000).lean(),
    StockAlert.find({ tenantId: tid }).select('key state at').lean(),
    WorkflowRule.exists({ tenantId: tid, key: 'partner_low_stock', on: true }),
    Tenant.findById(tid).select('name').lean(),
  ]);
  const toldBy = new Map(alerts.map((a) => [a.key, a]));
  const current = new Map(); // every stock looked at now: key → 'ok' | 'low' | 'out'
  const fire = new Set(); // the ones to tell now
  const decide = (key, state) => {
    current.set(key, state);
    if (state === 'ok') return false;
    const prev = toldBy.get(key);
    // New, worse than it was told, or told more than a week ago.
    const tell = !prev || (prev.state === 'low' && state === 'out') || now - prev.at >= REMIND_AFTER_DAYS * DAY;
    if (tell) fire.add(key);
    return tell;
  };

  // Distributors' and dealers' stock. A dealer a distributor supplies is reported to it; a distributor, and a dealer the company
  // supplies itself, to the company's staff. Each holder hears of its own as well.
  const byId = new Map(partners.map((p) => [String(p._id), p]));
  const supplier = new Map(links.filter((l) => byId.has(String(l.distributorId))).map((l) => [String(l.dealerId), String(l.distributorId)]));
  const own = new Map(); // holder → rows
  const upstream = new Map(); // distributor → dealer → rows
  const staff = new Map(); // holder → rows
  for (const r of rows) {
    const holder = byId.get(String(r.partnerId));
    if (!holder) continue; // switched off: no reminders
    const l = levelOf(r);
    if (!decide(`partner:${r.partnerId}:${r.productId}`, l.state)) continue;
    const row = { name: r.name || 'A product', available: Math.max(0, l.available), state: l.state };
    const ruleTells = rule && r.lowAt > 0; // the rule tells the holder and the staff about a level the holder set
    if (!ruleTells) add(own, String(r.partnerId), row);
    const dist = supplier.get(String(r.partnerId));
    if (holder.kind === 'dealer' && dist) {
      if (!upstream.has(dist)) upstream.set(dist, new Map());
      add(upstream.get(dist), String(r.partnerId), row);
    } else if (!ruleTells) add(staff, String(r.partnerId), row);
  }

  // The company's stock of the products vendors supplied: one decision per product, and each vendor that supplied it is told.
  const vendors = new Map(); // vendor → rows
  const supplied = await PurchaseOrder.aggregate([
    { $match: { tenantId: tid, status: { $ne: 'cancelled' }, vendorState: { $ne: 'declined' } } },
    { $unwind: '$items' },
    { $match: { 'items.productId': { $ne: null } } },
    { $group: { _id: { v: '$vendorId', p: '$items.productId' }, received: { $sum: '$items.received' } } },
    { $match: { received: { $gt: 0 } } },
  ]);
  if (supplied.length) {
    const products = await Product.find({ tenantId: tid, _id: { $in: [...new Set(supplied.map((s) => String(s._id.p)))] }, active: true, trackStock: true }).select('name stock lowStockAt').lean();
    const news = new Map(); // product → its row, when it is to be told now
    for (const p of products) {
      const l = productLevel(p);
      if (decide(`company:${p._id}`, l.state)) news.set(String(p._id), { name: p.name, available: Math.max(0, p.stock || 0), state: l.state });
    }
    for (const s of supplied) if (news.has(String(s._id.p))) add(vendors, String(s._id.v), news.get(String(s._id.p)));
  }

  // What is being told is remembered first (so a second run does not tell it again); what has recovered is forgotten.
  const ops = [...fire].map((key) => ({ updateOne: { filter: { tenantId: tid, key }, update: { $set: { state: current.get(key), at: now } }, upsert: true } }));
  for (const key of toldBy.keys()) if (current.get(key) === 'ok') ops.push({ deleteOne: { filter: { tenantId: tid, key } } });
  if (ops.length) await StockAlert.bulkWrite(ops, { ordered: false });

  let sent = 0;
  const company = tenant?.name || 'The company';
  for (const [id, rs] of own) {
    sent += (await tellPartner(tid, { _id: id }, { type: 'portal.stock_level', title: titleOf(rs), body: `${bodyOf(rs)} Order more from your supplier.`, link: '/portal/stock' })) ? 1 : 0;
  }
  for (const [dist, dealers] of upstream) {
    const one = dealers.size === 1;
    const [firstId, firstRows] = [...dealers][0];
    sent += (await tellPartner(tid, { _id: dist }, {
      type: 'portal.dealer_stock',
      title: one ? titleOf(firstRows, byId.get(firstId)?.name || 'A dealer') : `${dealers.size} dealers are out of stock or running low`,
      body: [...dealers].map(([id, rs]) => (one ? bodyOf(rs) : `${byId.get(id)?.name || 'A dealer'}: ${bodyOf(rs)}`)).join(' '), link: '/portal/selling?tab=dealers',
    })) ? 1 : 0;
  }
  for (const [id, rs] of staff) {
    sent += (await tellStaff(tid, 'billing.create', { type: 'partner.stock_level', title: titleOf(rs, byId.get(id)?.name || 'A partner'), body: bodyOf(rs), link: '/billing?tab=partners' }, { about: id })) ? 1 : 0;
  }
  for (const [vendorId, rs] of vendors) {
    sent += (await tellPartner(tid, { vendorId }, { type: 'portal.stock_level', title: titleOf(rs, `${company}'s stock`), body: `${bodyOf(rs)} Your supply may be needed soon.`, link: '/portal/stock' })) ? 1 : 0;
  }
  return { sent };
}
