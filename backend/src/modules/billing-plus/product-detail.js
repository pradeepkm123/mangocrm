import { BillingDoc, Customer, Product, Service, StockMove, User } from '../../models/index.js';
import { branchMatch } from '../../models/plugins.js';
import { assertId, can, hasFeature, scopeIds } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { openableIds } from '../../services/openable.js';
import { grossOf, productsOut } from '../../services/billing.service.js';
import { escapeRegex, pageMeta, parsePaging } from '../../utils/query.js';

/**
 * Product detail window and the stock timeline of the Billing desk.
 *  - productDetail: prices with and without GST, margin, stock, sold in the last 30 days (invoices less
 *    goods-returning credit notes), materials given to engineers on service tickets, and the stock history.
 *  - productFacets: counts per category and stock state for the Products tab chips, and the stock value.
 *  - stockTimeline: every stock movement across products, newest first, paged.
 * Stock figures need inventory.view; ticket rows need services.view and follow the services scope.
 */

const DAY = 864e5;
export const MOVE_KINDS = ['opening', 'purchase', 'sale', 'sale_return', 'purchase_return', 'job_issue', 'job_return', 'adjustment', 'transfer'];

/** Where a stock move's source opens in the app. */
function linkOf(ref) {
  if (!ref?.id) return null;
  if (ref.kind === 'BillingDoc') return { kind: 'doc', id: String(ref.id) };
  if (ref.kind === 'Purchase') return { kind: 'purchase', id: String(ref.id) };
  if (ref.kind === 'Service') return { kind: 'ticket', id: String(ref.id) };
  return null;
}

const userOut = (u) => (u && u.name ? { id: String(u._id), name: u.name } : null);

function moveOut(m) {
  const p = m.productId && typeof m.productId === 'object' && m.productId.name ? m.productId : null;
  return {
    id: String(m._id),
    qty: m.qty,
    balance: m.balance,
    kind: m.kind,
    unitCost: m.unitCost || 0,
    note: m.note || '',
    ref: m.ref?.kind ? { kind: m.ref.kind, id: m.ref.id ? String(m.ref.id) : null, label: m.ref.label || '' } : null,
    link: linkOf(m.ref),
    by: userOut(m.by),
    at: m.at,
    ...(p ? { product: { id: String(p._id), name: p.name, sku: p.sku || '', unit: p.unit || '', category: p.category || '', archived: !!p.deletedAt } } : {}),
  };
}

/** A movement of another branch's bill or ticket keeps its label; there is nothing for this login to open. */
async function openMoves(ctx, rows) {
  for (const [kind, page] of [['doc', 'doc'], ['purchase', 'purchase'], ['ticket', 'service']]) {
    const linked = rows.filter((r) => r.link?.kind === kind);
    const open = await openableIds(ctx, page, linked.map((r) => r.link.id));
    for (const r of linked) if (!open.has(r.link.id)) r.link = null;
  }
  return rows;
}

/** Selling or purchase price with and without GST (paise). */
function priceOut(p, net, gross, flag) {
  const without = Number(p[net] || 0);
  const withGst = grossOf(p, net, gross);
  return { without, withGst, gst: withGst - without, savedWithGst: !!p[flag] };
}

/** Is a ticket inside the user's record scope (same rule as scopeFilter on technician, helper, creator)? */
function inScope(ctx, t) {
  const list = scopeIds(ctx);
  if (!list) return true;
  const ids = new Set(list.map(String));
  return [t.technicianId, t.helperId, t.createdBy].some((u) => u && ids.has(String(u)));
}

/** Quantity sold in the last 30 days: invoices less credit notes that took goods back. */
async function soldLast30(ctx, pid) {
  const since = new Date(Date.now() - 30 * DAY);
  const live = { $nin: ['Draft', 'Cancelled'] };
  const rows = await BillingDoc.aggregate([
    {
      $match: {
        tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), date: { $gte: since }, 'items.productId': pid,
        $or: [{ type: 'invoice', status: live }, { type: 'credit_note', status: live, stockMode: { $ne: 'none' } }],
      },
    },
    { $unwind: '$items' },
    { $match: { 'items.productId': pid } },
    { $group: { _id: '$type', qty: { $sum: '$items.qty' }, docs: { $addToSet: '$_id' } } },
  ]);
  const of = (t) => rows.find((r) => r._id === t) || { qty: 0, docs: [] };
  const inv = of('invoice');
  const cn = of('credit_note');
  return { qty: Math.round((inv.qty - cn.qty) * 1000) / 1000, invoices: inv.docs.length, returned: cn.qty };
}

/** Materials of this product given to engineers on service tickets, per ticket. */
async function serviceUse(ctx, pid) {
  const rows = await Service.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), 'materials.productId': pid } },
    { $unwind: '$materials' },
    { $match: { 'materials.productId': pid, 'materials.status': 'issued' } },
    {
      $group: {
        _id: '$_id', ticketNo: { $first: '$ticketNo' }, kind: { $first: '$kind' }, status: { $first: '$status' },
        customerId: { $first: '$customerId' }, technicianId: { $first: '$technicianId' }, helperId: { $first: '$helperId' }, createdBy: { $first: '$createdBy' },
        given: { $sum: { $ifNull: ['$materials.issued', 0] } }, used: { $sum: { $ifNull: ['$materials.used', 0] } }, returned: { $sum: { $ifNull: ['$materials.returned', 0] } },
        lastAt: { $max: '$materials.issuedAt' },
      },
    },
    { $sort: { lastAt: -1, ticketNo: -1 } },
  ]);
  const q3 = (n) => Math.round(n * 1000) / 1000;
  const withNow = (r) => Math.max(0, q3(r.given - r.used - r.returned));
  const totals = rows.reduce((t, r) => ({ given: q3(t.given + r.given), used: q3(t.used + r.used), returned: q3(t.returned + r.returned), withEngineers: q3(t.withEngineers + withNow(r)) }), { given: 0, used: 0, returned: 0, withEngineers: 0 });
  // The ticket rows open the ticket, so a plan without the service desk lists none (the totals stay).
  const seeTickets = can(ctx, 'services.view') && hasFeature(ctx, 'service');
  const visible = seeTickets ? rows.filter((r) => inScope(ctx, r)).slice(0, 50) : [];
  const [customers, users] = await Promise.all([
    Customer.find({ tenantId: ctx.tenantId, _id: { $in: visible.map((r) => r.customerId).filter(Boolean) } }).setOptions({ withDeleted: true, allBranches: true }).select('name'),
    User.find({ tenantId: ctx.tenantId, _id: { $in: visible.map((r) => r.technicianId).filter(Boolean) } }).select('name'),
  ]);
  const name = (list, id) => list.find((x) => String(x._id) === String(id))?.name || '';
  return {
    totals,
    tickets: visible.map((r) => ({
      id: String(r._id), ticketNo: r.ticketNo, kind: r.kind || 'Service', status: r.status,
      customer: name(customers, r.customerId), engineer: name(users, r.technicianId),
      given: r.given, used: r.used, returned: r.returned, withEngineer: withNow(r),
    })),
    ticketCount: rows.length,
    hiddenTickets: rows.length - visible.length,
  };
}

/** Everything the product window shows. q.moves: how many stock movements to return (25 by default). */
export async function productDetail(ctx, id, q = {}) {
  const p = await findScoped(Product, ctx, id);
  const [out] = await productsOut(ctx, [p]);
  const stockView = can(ctx, 'inventory.view');
  const limit = Math.min(Math.max(Number(q.moves) || 25, 1), 500);
  const [sold, use, moves, movesTotal] = await Promise.all([
    soldLast30(ctx, p._id),
    stockView || can(ctx, 'services.view') ? serviceUse(ctx, p._id) : null,
    stockView ? StockMove.find({ tenantId: ctx.tenantId, productId: p._id }).sort({ at: -1, _id: -1 }).limit(limit).populate({ path: 'by', select: 'name' }) : [],
    stockView ? StockMove.countDocuments({ tenantId: ctx.tenantId, productId: p._id }) : 0,
  ]);
  const selling = priceOut(p, 'price', 'priceGross', 'priceInclGst');
  const purchase = priceOut(p, 'purchasePrice', 'purchaseGross', 'purchaseInclGst');
  const margin = selling.without > 0 && purchase.without > 0
    ? { amount: selling.without - purchase.without, pctOnCost: Math.round(((selling.without - purchase.without) / purchase.without) * 1000) / 10 }
    : null;
  return {
    product: { ...out, kind: p.kind || (!p.trackStock && /^99/.test(p.hsn || '') ? 'service' : 'product') },
    selling,
    purchase,
    margin,
    sold,
    service: use,
    moves: await openMoves(ctx, moves.map(moveOut)),
    movesTotal,
    canSeeStock: stockView,
  };
}

/** Counts behind the Products tab chips, and the stock value of what is on hand. */
export async function productFacets(ctx, q = {}) {
  const base = { tenantId: ctx.tenantId, deletedAt: null, ...(q.active === 'true' ? { active: true } : {}) };
  const [cats, [s]] = await Promise.all([
    Product.aggregate([{ $match: base }, { $group: { _id: { $ifNull: ['$category', ''] }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Product.aggregate([
      { $match: base },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          tracked: { $sum: { $cond: ['$trackStock', 1, 0] } },
          low: { $sum: { $cond: [{ $and: ['$trackStock', { $gt: ['$stock', 0] }, { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] }] }, 1, 0] } },
          out: { $sum: { $cond: [{ $and: ['$trackStock', { $lte: ['$stock', 0] }] }, 1, 0] } },
          inStock: { $sum: { $cond: [{ $and: ['$trackStock', { $gt: ['$stock', 0] }] }, 1, 0] } },
          value: { $sum: { $cond: ['$trackStock', { $multiply: [{ $max: ['$stock', 0] }, { $ifNull: ['$purchasePrice', 0] }] }, 0] } },
          saleValue: { $sum: { $cond: ['$trackStock', { $multiply: [{ $max: ['$stock', 0] }, '$price'] }, 0] } },
        },
      },
    ]),
  ]);
  const t = s || { total: 0, tracked: 0, low: 0, out: 0, inStock: 0, value: 0, saleValue: 0 };
  // Every category name used (also on archived products) so the form can offer them.
  const names = (await Product.distinct('category', { tenantId: ctx.tenantId })).filter(Boolean).sort((a, b) => a.localeCompare(b));
  return {
    total: t.total,
    low: t.low,
    out: t.out,
    categories: cats.map((c) => ({ name: c._id, count: c.n })),
    categoryNames: names,
    stock: can(ctx, 'inventory.view') ? { tracked: t.tracked, inStock: t.inStock, value: t.value, saleValue: t.saleValue } : null,
  };
}

/** Every stock movement across products, newest first. Filters: q (product, document, note), kind, productId. */
export async function stockTimeline(ctx, q = {}) {
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 100 });
  const base = { tenantId: ctx.tenantId };
  if (q.productId) base.productId = assertId(q.productId);
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const hit = await Product.find({ tenantId: ctx.tenantId, $or: [{ name: rx }, { sku: rx }, { brand: rx }] }).setOptions({ withDeleted: true }).select('_id').limit(2000);
    base.$or = [{ productId: { $in: hit.map((p) => p._id) } }, { 'ref.label': rx }, { note: rx }];
  }
  const f = q.kind ? { ...base, kind: q.kind } : base;
  const [rows, total, kinds] = await Promise.all([
    StockMove.find(f).sort({ at: -1, _id: -1 }).skip(paging.skip).limit(paging.limit)
      .populate({ path: 'by', select: 'name' })
      .populate({ path: 'productId', select: 'name sku unit category deletedAt', options: { withDeleted: true } }),
    StockMove.countDocuments(f),
    StockMove.aggregate([{ $match: base }, { $group: { _id: '$kind', n: { $sum: 1 } } }]),
  ]);
  return {
    data: await openMoves(ctx, rows.map(moveOut)),
    meta: pageMeta(total, paging),
    kinds: Object.fromEntries(kinds.map((k) => [k._id, k.n])),
  };
}
