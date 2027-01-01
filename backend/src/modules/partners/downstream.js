import mongoose from 'mongoose';
import { BillingDoc, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { ymdBounds } from '../billing-plus/util.js';
import { TradePartner, TradeLink, TradeTransfer, ReturnNote, RetailSale, StockBalance, SerialUnit } from './model.js';
import { stockRow, stockTotals } from './stock-levels.js';

/**
 * Downstream sales monitoring (docs/CHANNEL_NETWORK_PLAN.md H2; the brief's 9.5): for a period, a
 * product (or a brand or category) and one distributor or all, what the company sold to each
 * distributor and dealer, what each distributor sold to each of its dealers, what each dealer sold to
 * end customers, and what each holds now. Drill-downs: the bills between two partners, a dealer's
 * retail bills, a partner's stock. Only what is recorded in MangoFlo. Quantities are units, values
 * paise before GST. Staff only (billing.view).
 */

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const SOLD = ['dispatched', 'received']; // packed is only reserved; cancelled never happened
const zero = () => ({ qty: 0, value: 0, bills: 0 });
const add = (a, b) => ({ qty: a.qty + (b?.qty || 0), value: a.value + (b?.value || 0), bills: a.bills + (b?.bills || 0) });
const lineValue = { $ifNull: ['$lines.taxable', { $multiply: ['$lines.qty', '$lines.rate'] }] };

/** The products in scope: one, a brand's, a category's, or all (null). */
async function scopeOf(ctx, q) {
  if (q.productId) return [assertId(q.productId)];
  if (!q.brand && !q.category) return null;
  const f = { tenantId: ctx.tenantId };
  if (q.brand) f.brand = { $regex: `^${escapeRegex(q.brand)}$`, $options: 'i' };
  if (q.category) f.category = { $regex: `^${escapeRegex(q.category)}$`, $options: 'i' };
  const rows = await Product.find(f).setOptions({ withDeleted: true }).select('_id').lean();
  return rows.map((r) => r._id);
}
const lineMatch = (ids) => (ids ? [{ $match: { 'lines.productId': { $in: ids } } }] : []);

/** Sales in the network in the period, by seller and buyer (and product). */
function transfers(ctx, b, ids, match = {}, byProduct = false) {
  return TradeTransfer.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), state: { $in: SOLD }, date: { $gte: b.from, $lt: b.to }, ...match } },
    { $unwind: '$lines' },
    ...lineMatch(ids),
    {
      $group: {
        _id: { s: '$sellerId', b: '$buyerId', ...(byProduct ? { p: '$lines.productId' } : {}) },
        qty: { $sum: '$lines.qty' }, value: { $sum: lineValue }, ids: { $addToSet: '$_id' },
        transit: { $sum: { $cond: [{ $eq: ['$state', 'dispatched'] }, '$lines.qty', 0] } },
        ...(byProduct ? { name: { $first: '$lines.name' } } : {}),
      },
    },
  ]);
}
/** Math.round in an aggregate, for the amounts here (never negative). */
const round = (x) => ({ $floor: { $add: [x, 0.5] } });
/**
 * The notes that took goods off their sale, for the reports (in a $match, then creditedLines before
 * unwinding the lines): returns accepted, shortages credited (J3), and a shortage said delivered whose
 * units a stock audit had found in the company's stock first (orders.js decideShortage): those units
 * (`foundSerials`) were credited, the rest delivered and kept on the sale.
 */
export const CREDITED = { $or: [{ state: 'accepted' }, { state: 'declined', kind: 'shortage', 'foundSerials.0': { $exists: true } }] };
/**
 * After a $match with CREDITED: a shortage said delivered keeps only its found units, each line cut
 * to them and valued as the sale priced them, as orders.js takenBy does (the units at the line's
 * rate, less its coupon discount, plus GST, paise); a line with none of them goes. Others as they are.
 */
export const creditedLines = [{
  $set: {
    lines: {
      $cond: [{ $ne: ['$state', 'declined'] }, '$lines', {
        $filter: {
          as: 'l',
          cond: { $gt: ['$$l.qty', 0] },
          input: {
            $map: {
              input: '$lines',
              as: 'l',
              in: {
                $let: {
                  vars: { f: { $filter: { input: { $ifNull: ['$$l.serials', []] }, as: 's', cond: { $in: ['$$s', { $ifNull: ['$foundSerials', []] }] } } } },
                  in: {
                    $let: {
                      vars: { gross: round({ $multiply: [{ $size: '$$f' }, { $ifNull: ['$$l.rate', 0] }] }) },
                      in: {
                        $let: {
                          vars: { taxable: { $subtract: ['$$gross', round({ $divide: [{ $multiply: ['$$gross', { $ifNull: ['$$l.discountPct', 0] }] }, 100] })] } },
                          in: { $mergeObjects: ['$$l', { qty: { $size: '$$f' }, serials: '$$f', total: { $add: ['$$taxable', round({ $divide: [{ $multiply: ['$$taxable', { $ifNull: ['$$l.gstRate', 0] }] }, 100] })] } }] },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }],
    },
  },
}];

/**
 * Accepted returns in the period, by seller and buyer; `short` the shortages credited in it (J3):
 * goods that did not arrive, counted apart (they were never returned), with the units credited on a
 * shortage said delivered (found in the company's stock first).
 */
function returns(ctx, b, ids) {
  return ReturnNote.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), ...CREDITED, decidedAt: { $gte: b.from, $lt: b.to } } },
    ...creditedLines,
    { $unwind: '$lines' },
    ...lineMatch(ids),
    { $group: { _id: { s: '$sellerId', b: '$buyerId', short: { $eq: ['$kind', 'shortage'] } }, qty: { $sum: '$lines.qty' }, value: { $sum: { $ifNull: ['$lines.total', 0] } } } },
  ]);
}
/** Dealers' bills to end customers in the period, by dealer (and product). */
function retail(ctx, b, ids, dealerIds, byProduct = false) {
  return RetailSale.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), date: { $gte: b.from, $lt: b.to }, ...(dealerIds ? { dealerId: { $in: dealerIds } } : {}) } },
    { $unwind: '$lines' },
    ...lineMatch(ids),
    { $group: { _id: { d: '$dealerId', ...(byProduct ? { p: '$lines.productId' } : {}) }, qty: { $sum: '$lines.qty' }, value: { $sum: lineValue }, ids: { $addToSet: '$_id' }, ...(byProduct ? { name: { $first: '$lines.name' } } : {}) } },
  ]);
}
/** What each partner holds now (on hand, of it kept for packed sales, on its way to it). */
function holdings(ctx, ids, partnerIds) {
  return StockBalance.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), ...(partnerIds ? { partnerId: { $in: partnerIds } } : {}), ...(ids ? { productId: { $in: ids } } : {}) } },
    { $group: { _id: '$partnerId', onHand: { $sum: '$onHand' }, reserved: { $sum: '$reserved' }, incoming: { $sum: '$incoming' } } },
  ]);
}
const flow = (g) => (g ? { qty: g.qty, value: g.value, bills: g.ids?.length || 0, ...(g.transit ? { inTransit: g.transit } : {}) } : zero());
const held = (h) => ({ onHand: h?.onHand || 0, reserved: h?.reserved || 0, incoming: h?.incoming || 0 });

export async function downstream(ctx, q = {}) {
  const b = ymdBounds(q, { defaultFrom: 'fy' });
  const ids = await scopeOf(ctx, q);
  // The distributors in view, their dealers (now, and any that bought from them in the period), and dealers of no one.
  const every = await TradePartner.find({ tenantId: ctx.tenantId, kind: 'distributor' }).select('name code status').sort({ name: 1 }).lean();
  const dists = q.distributorId ? every.filter((d) => String(d._id) === String(assertId(q.distributorId))) : every;
  if (q.distributorId && !dists.length) throw ApiError.notFound('Distributor not found');
  const distIds = dists.map((d) => d._id);
  const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId: { $in: distIds } }).select('distributorId dealerId active').lean();

  const [byPair, ret] = await Promise.all([transfers(ctx, b, ids), returns(ctx, b, ids)]);
  const pairKey = (s, x) => `${s ? String(s) : 'company'}>${String(x)}`;
  const pairs = new Map(byPair.map((g) => [pairKey(g._id.s, g._id.b), g]));
  const back = new Map(ret.filter((g) => !g._id.short).map((g) => [pairKey(g._id.s, g._id.b), g]));
  const short = new Map(ret.filter((g) => g._id.short).map((g) => [pairKey(g._id.s, g._id.b), g]));

  // Dealers under each distributor: linked ones, and any it sold to in the period.
  const under = new Map(distIds.map((d) => [String(d), new Set()]));
  for (const l of links) if (l.active || pairs.has(pairKey(l.distributorId, l.dealerId))) under.get(String(l.distributorId))?.add(String(l.dealerId));
  for (const g of byPair) if (g._id.s && under.has(String(g._id.s))) under.get(String(g._id.s)).add(String(g._id.b));
  const linkedAnywhere = new Set((await TradeLink.find({ tenantId: ctx.tenantId, active: true }).select('dealerId').lean()).map((l) => String(l.dealerId)));
  // Dealers the company sold to directly that have no distributor (only when no distributor is picked).
  const directIds = q.distributorId ? [] : [...new Set(byPair.filter((g) => !g._id.s).map((g) => String(g._id.b)))];
  const allDealerIds = [...new Set([...[...under.values()].flatMap((s) => [...s]), ...directIds])];
  const dealerRows = allDealerIds.length ? await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: allDealerIds.map(oid) } }).select('name code kind status').lean() : [];
  const dealerOf = new Map(dealerRows.filter((d) => d.kind === 'dealer').map((d) => [String(d._id), d]));

  const [sales, stock] = await Promise.all([
    retail(ctx, b, ids, [...dealerOf.keys()].map(oid)),
    holdings(ctx, ids, [...distIds, ...[...dealerOf.keys()].map(oid)]),
  ]);
  const toCustomers = new Map(sales.map((g) => [String(g._id.d), g]));
  const holds = new Map(stock.map((h) => [String(h._id), h]));

  const dealerView = (id, distributorId) => {
    const d = dealerOf.get(id);
    return {
      id, name: d?.name || '—', code: d?.code || '', status: d?.status || null,
      fromDistributor: distributorId ? flow(pairs.get(pairKey(distributorId, id))) : null,
      returnedToDistributor: distributorId ? back.get(pairKey(distributorId, id))?.qty || 0 : 0,
      shortFromDistributor: distributorId ? short.get(pairKey(distributorId, id))?.qty || 0 : 0,
      fromCompany: flow(pairs.get(pairKey(null, id))),
      shortFromCompany: short.get(pairKey(null, id))?.qty || 0,
      toCustomers: flow(toCustomers.get(id)),
      holds: held(holds.get(id)),
    };
  };
  const distributors = dists.map((d) => {
    const id = String(d._id);
    const dealers = [...under.get(id)].filter((x) => dealerOf.has(x)).map((x) => dealerView(x, id)).sort((a, c) => c.fromDistributor.qty - a.fromDistributor.qty || a.name.localeCompare(c.name));
    const toDealers = dealers.reduce((a, r) => add(a, r.fromDistributor), zero());
    return {
      id, name: d.name, code: d.code || '', status: d.status,
      fromCompany: flow(pairs.get(pairKey(null, id))), returnedToCompany: back.get(pairKey(null, id))?.qty || 0, shortFromCompany: short.get(pairKey(null, id))?.qty || 0,
      toDealers, holds: held(holds.get(id)), dealers,
    };
  }).filter((d) => !q.active || d.fromCompany.qty || d.toDealers.qty || d.holds.onHand);
  const direct = directIds.filter((x) => dealerOf.has(x) && !linkedAnywhere.has(x)).map((x) => dealerView(x, null)).sort((a, c) => c.fromCompany.qty - a.fromCompany.qty);

  const dealersAll = [...distributors.flatMap((d) => d.dealers), ...direct];
  const sum = (rows, k) => rows.reduce((a, r) => add(a, r[k]), zero());
  const transit = (f) => f?.inTransit || 0;
  const inTransit = distributors.reduce((a, d) => a + transit(d.fromCompany), 0)
    + dealersAll.reduce((a, d) => a + transit(d.fromCompany) + transit(d.fromDistributor), 0);
  return {
    period: { from: b.fromYmd, to: b.toYmd },
    scope: { productId: q.productId || null, brand: q.brand || null, category: q.category || null, distributorId: q.distributorId || null },
    totals: {
      soldToDistributors: sum(distributors, 'fromCompany'),
      soldToDealersDirect: sum(dealersAll, 'fromCompany'),
      distributorsToDealers: sum(distributors, 'toDealers'),
      dealersToCustomers: sum(dealersAll, 'toCustomers'),
      atDistributors: distributors.reduce((a, d) => a + d.holds.onHand, 0),
      atDealers: dealersAll.reduce((a, d) => a + d.holds.onHand, 0),
      inTransit,
    },
    distributors,
    direct,
    choices: every.map((d) => ({ id: String(d._id), name: d.name })),
    note: 'Only sales recorded in MangoFlo: a partner’s sales made elsewhere are not here.',
  };
}

/** The products moving, each step's quantity (for the product table). */
export async function downstreamProducts(ctx, q = {}) {
  const b = ymdBounds(q, { defaultFrom: 'fy' });
  const ids = await scopeOf(ctx, q);
  const dist = q.distributorId ? assertId(q.distributorId) : null;
  const dealerIds = dist ? (await TradeLink.find({ tenantId: ctx.tenantId, distributorId: dist }).select('dealerId').lean()).map((l) => l.dealerId) : null;
  const kinds = new Map((await TradePartner.find({ tenantId: ctx.tenantId }).select('kind').lean()).map((p) => [String(p._id), p.kind]));
  const [pairs, sales] = await Promise.all([
    transfers(ctx, b, ids, dist ? { $or: [{ sellerId: null, buyerId: dist }, { sellerId: dist }] } : {}, true),
    retail(ctx, b, ids, dealerIds, true),
  ]);
  const by = new Map();
  const row = (p, name) => {
    const k = String(p);
    if (!by.has(k)) by.set(k, { productId: k, name: name || '', toDistributors: 0, toDealersDirect: 0, distributorsToDealers: 0, toCustomers: 0, value: 0 });
    return by.get(k);
  };
  for (const g of pairs) {
    const r = row(g._id.p, g.name);
    if (!g._id.s) {
      if (kinds.get(String(g._id.b)) === 'distributor') { r.toDistributors += g.qty; r.value += g.value; } else r.toDealersDirect += g.qty;
    } else r.distributorsToDealers += g.qty;
  }
  for (const g of sales) row(g._id.p, g.name).toCustomers += g.qty;
  return { period: { from: b.fromYmd, to: b.toYmd }, items: [...by.values()].sort((a, c) => c.toDistributors - a.toDistributors || c.toCustomers - a.toCustomers).slice(0, 200) };
}

/** The bills from one seller (the company, or a distributor) to one buyer in the period, with serials, prices and payment. */
export async function downstreamBills(ctx, q) {
  const b = ymdBounds(q, { defaultFrom: 'fy' });
  const ids = await scopeOf(ctx, q);
  const f = { tenantId: ctx.tenantId, state: { $ne: 'cancelled' }, date: { $gte: b.from, $lt: b.to }, buyerId: assertId(q.buyerId), sellerId: q.sellerId && q.sellerId !== 'company' ? assertId(q.sellerId) : null };
  if (ids) f['lines.productId'] = { $in: ids };
  const rows = await TradeTransfer.find(f).sort({ date: -1 }).limit(200).lean();
  const invoices = new Map((await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: rows.map((t) => t.invoiceId).filter(Boolean) } }).select('amountPaid amountCredited status totals').lean()).map((d) => [String(d._id), d]));
  const keep = (l) => !ids || ids.some((x) => String(x) === String(l.productId));
  return {
    items: rows.map((t) => {
      const inv = t.invoiceId ? invoices.get(String(t.invoiceId)) : null;
      const total = t.totals?.grandTotal || 0;
      const paid = inv ? (inv.amountPaid || 0) : t.paid || 0;
      const credited = inv ? (inv.amountCredited || 0) : t.credited || 0;
      return {
        id: String(t._id), number: t.number, date: t.date, state: t.state, invoiceId: t.invoiceId ? String(t.invoiceId) : null,
        lines: t.lines.filter(keep).map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty, rate: l.rate, discount: l.discount || 0, taxable: l.taxable, total: l.total, serials: l.serials || [], priceList: l.priceList?.name || null })),
        totals: t.totals, coupon: t.coupon?.code ? { code: t.coupon.code, discount: t.coupon.discount } : null,
        paid, credited, due: Math.max(0, total - paid - credited),
      };
    }),
  };
}

/** One dealer's bills to end customers in the period. */
export async function downstreamRetail(ctx, q) {
  const b = ymdBounds(q, { defaultFrom: 'fy' });
  const ids = await scopeOf(ctx, q);
  const dealer = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(q.dealerId), kind: 'dealer' }).select('name').lean();
  if (!dealer) throw ApiError.notFound('Dealer not found');
  const f = { tenantId: ctx.tenantId, dealerId: dealer._id, date: { $gte: b.from, $lt: b.to } };
  if (ids) f['lines.productId'] = { $in: ids };
  const rows = await RetailSale.find(f).sort({ date: -1 }).limit(200).lean();
  const keep = (l) => !ids || ids.some((x) => String(x) === String(l.productId));
  return {
    dealer: { id: String(dealer._id), name: dealer.name },
    items: rows.map((r) => ({
      id: String(r._id), number: r.number, date: r.date, customer: { name: r.customer?.name || '', phone: r.customer?.phone || '' },
      lines: r.lines.filter(keep).map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty, rate: l.rate, discount: l.discount || 0, taxable: l.taxable, total: l.total, serials: l.serials || [] })),
      totals: r.totals, paid: r.paid || 0, mode: r.mode, due: Math.max(0, (r.totals?.grandTotal || 0) - (r.paid || 0)),
    })),
  };
}

/** What one partner holds now, by product, with its serial numbers in stock. */
export async function downstreamStock(ctx, partnerId, q = {}) {
  const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(partnerId), kind: { $in: ['distributor', 'dealer'] } }).select('name kind').lean();
  if (!p) throw ApiError.notFound('Partner not found');
  const ids = await scopeOf(ctx, q);
  const rows = await StockBalance.find({ tenantId: ctx.tenantId, partnerId: p._id, ...(ids ? { productId: { $in: ids } } : {}), $or: [{ onHand: { $ne: 0 } }, { incoming: { $gt: 0 } }, { peak: { $gt: 0 } }] }).sort({ name: 1 }).limit(500).lean();
  const units = await SerialUnit.find({ tenantId: ctx.tenantId, ownerId: p._id, status: 'in_stock', productId: { $in: rows.map((r) => r.productId) } }).select('serial productId').limit(5000).lean();
  const serials = new Map();
  for (const u of units) serials.set(String(u.productId), [...(serials.get(String(u.productId)) || []), u.serial]);
  return {
    partner: { id: String(p._id), name: p.name, kind: p.kind },
    // Balance (onHand) and available, with the low level in force and whether the product is in stock, low or out (stock-levels.js).
    items: rows.map((r) => ({ productId: String(r.productId), name: r.name || '', onHand: r.onHand, reserved: r.reserved, available: r.onHand - r.reserved, incoming: r.incoming, serials: serials.get(String(r.productId)) || [], lowAt: stockRow(r).lowAt, level: stockRow(r).level })),
    totals: stockTotals(rows.map(stockRow)),
  };
}
