import { PurchaseOrder, VendorInvoice, VendorQuote } from '../procure/models.js';
import { STEP_KEYS, stepLabel } from '../procure/courier.js';
import { DAY } from './common.js';
import { orderRow } from './service.js';
import { vendorStock } from './stock-levels.js';

/**
 * The orders blocks of a vendor's overview (vendor-dashboard.js), read with "Orders: see": where its orders stand, the dispatches still on
 * the way, its latest orders, the items the company orders most, its requests for quotation, and the company's stock of its goods that is
 * running low (the Stock page's own figures: partners/stock-levels.js vendorStock).
 *
 * Counted the way the rest of the portal counts them:
 *  - open orders: status open or partly received; waiting for its answer: open and not answered yet (an order made before answers existed has
 *    no answer and is waiting), the same as the overview's tiles have always said;
 *  - a dispatch is on the way until its courier step reaches Delivered or Received (procure/courier.js), and only on an order the company
 *    still expects goods on; every such dispatch is counted, however many orders the vendor has (only the rows shown are cut);
 *  - a dispatch needs an invoice when it is on the way, lists goods, and no invoice of the vendor (made in the portal, or the file it sent with
 *    the dispatch) is recorded for it: the strip counts exactly the ones the card marks.
 * Money is integer paise; a day is India time.
 */

const TOP_DAYS = 90;
const TOP_LIST = 5;
const RECENT_LIST = 6;
const TRANSIT_LIST = 20;
const STOCK_LIST = 12;
const DONE_STEPS = ['delivered', 'received'];

/** The stages an order is in, in the order the screen draws them. */
export const STAGES = ['waiting', 'approved', 'part_dispatched', 'on_the_way', 'part_received', 'received', 'billed', 'closed'];

/** The stage of an order that is not part dispatched (that is worked out from its dispatches). */
function stageOf(status, vendorState) {
  if (status === 'cancelled' || vendorState === 'declined') return 'closed';
  if (status === 'billed') return 'billed';
  if (status === 'received') return 'received';
  if (status === 'partly_received') return 'part_received';
  if (vendorState === 'accepted') return 'approved';
  if (vendorState === 'dispatched') return 'on_the_way';
  return 'waiting';
}

/** The one id in a list of at most two, when there is exactly one: the screen then opens that record instead of the list. */
const only = (rows) => (rows.length === 1 ? String(rows[0]._id) : null);

export async function ordersBlock(ctx, vid, now, today) {
  const t = { tenantId: ctx.tenantId, vendorId: vid };
  const since = new Date(now.getTime() - TOP_DAYS * DAY);
  const [groups, part, shipping, recent, top, quotes] = await Promise.all([
    PurchaseOrder.aggregate([
      { $match: { ...t, deletedAt: null } },
      { $group: { _id: { s: '$status', v: { $ifNull: ['$vendorState', 'sent'] } }, count: { $sum: 1 }, value: { $sum: { $ifNull: ['$totals.grandTotal', 0] } } } },
    ]),
    // Dispatched but not all of it: what its dispatches list is less than what was ordered (a dispatch that lists no items says nothing about quantity).
    PurchaseOrder.aggregate([
      { $match: { ...t, deletedAt: null, status: 'open', vendorState: 'dispatched' } },
      {
        $project: {
          value: { $ifNull: ['$totals.grandTotal', 0] },
          ordered: { $sum: '$items.qty' },
          sent: { $reduce: { input: { $ifNull: ['$shipments', []] }, initialValue: 0, in: { $add: ['$$value', { $sum: '$$this.lines.qty' }] } } },
        },
      },
      { $match: { sent: { $gt: 0 }, $expr: { $lt: ['$sent', { $subtract: ['$ordered', 0.0005] }] } } },
      { $group: { _id: null, count: { $sum: 1 }, value: { $sum: '$value' } } },
    ]),
    // Every dispatch still on the way, on an order the company still expects goods on: no cap, so an old order whose goods never came is there.
    PurchaseOrder.aggregate([
      { $match: { ...t, deletedAt: null, status: { $in: ['open', 'partly_received'] }, vendorState: { $ne: 'declined' }, 'shipments.0': { $exists: true } } },
      { $unwind: '$shipments' },
      { $match: { 'shipments.status': { $nin: DONE_STEPS } } },
      {
        $project: {
          number: 1, shipmentId: '$shipments._id', carrier: '$shipments.carrier', trackingNo: '$shipments.trackingNo', dispatchedOn: '$shipments.dispatchedOn',
          expectedOn: '$shipments.expectedOn', status: '$shipments.status', hasItems: { $gt: [{ $size: { $ifNull: ['$shipments.lines', []] } }, 0] },
        },
      },
    ]),
    PurchaseOrder.find(t).sort({ date: -1 }).limit(RECENT_LIST).select('number date expectedAt status totals.grandTotal items.qty items.received vendorState terms creditDays').lean(),
    // What the company orders most, by value before GST (quantity times the order's price), over the last 90 days; an order it cancelled or the vendor declined is not one.
    PurchaseOrder.aggregate([
      { $match: { ...t, deletedAt: null, status: { $ne: 'cancelled' }, vendorState: { $ne: 'declined' }, date: { $gte: since } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: { $ifNull: ['$items.productId', '$items.name'] }, name: { $first: '$items.name' }, unit: { $first: '$items.unit' },
          qty: { $sum: '$items.qty' }, value: { $sum: { $multiply: ['$items.qty', '$items.unitPrice'] } }, orders: { $addToSet: '$_id' },
        },
      },
      { $project: { name: 1, unit: 1, qty: 1, value: 1, orders: { $size: '$orders' } } },
      { $sort: { value: -1, qty: -1, name: 1 } },
      { $limit: TOP_LIST },
    ]),
    VendorQuote.aggregate([{ $match: { ...t, deletedAt: null, status: { $in: ['sent', 'quoted'] } } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  // The pipeline: every order of the vendor is in exactly one stage.
  const by = new Map(STAGES.map((k) => [k, { key: k, count: 0, value: 0 }]));
  let open = 0;
  for (const g of groups) {
    const s = by.get(stageOf(g._id.s, g._id.v));
    s.count += g.count;
    s.value += g.value;
    if (g._id.s === 'open' || g._id.s === 'partly_received') open += g.count;
  }
  const p = part[0];
  if (p) {
    const a = by.get('on_the_way');
    const b = by.get('part_dispatched');
    a.count -= p.count; a.value -= p.value;
    b.count += p.count; b.value += p.value;
  }
  const waiting = by.get('waiting').count;

  // The dispatches on the way, and which of them still need an invoice.
  const invoiced = shipping.length ? new Set((await VendorInvoice.find({ ...t, shipmentId: { $in: shipping.map((x) => x.shipmentId) } }).select('shipmentId').lean()).map((x) => String(x.shipmentId))) : new Set();
  const way = shipping.map((x) => {
    const step = STEP_KEYS.includes(x.status) ? x.status : 'dispatched';
    const has = invoiced.has(String(x.shipmentId));
    return {
      orderId: String(x._id), orderNumber: x.number, shipmentId: String(x.shipmentId), carrier: x.carrier, trackingNo: x.trackingNo || '',
      dispatchedOn: x.dispatchedOn || null, expectedOn: x.expectedOn || null, status: step, statusLabel: stepLabel(step),
      late: Boolean(x.expectedOn && x.expectedOn < today), hasInvoice: has, needsInvoice: Boolean(x.hasItems) && !has,
    };
  });
  // Soonest expected first, the ones with no date last.
  way.sort((a, b) => (a.expectedOn || '9999-99-99').localeCompare(b.expectedOn || '9999-99-99') || String(a.dispatchedOn || '').localeCompare(String(b.dispatchedOn || '')));

  const q = new Map(quotes.map((r) => [r._id, r.count]));
  // A count of one opens that record: the first such order or request is found only then.
  const [waitingId, toQuoteId] = await Promise.all([
    waiting === 1 ? PurchaseOrder.find({ ...t, status: 'open', vendorState: { $in: ['sent', null] } }).select('_id').limit(2).lean().then(only) : null,
    q.get('sent') === 1 ? VendorQuote.find({ ...t, status: 'sent' }).select('_id').limit(2).lean().then(only) : null,
  ]);
  const bare = way.filter((x) => x.needsInvoice);

  return {
    open, waiting, quotes: { toQuote: q.get('sent') || 0, quoted: q.get('quoted') || 0 },
    pipeline: STAGES.map((k) => by.get(k)),
    transit: { total: way.length, late: way.filter((x) => x.late).length, items: way.slice(0, TRANSIT_LIST) },
    recent: recent.map((o) => orderRow(o)),
    topItems: { days: TOP_DAYS, items: top.map((x) => ({ name: x.name || '', unit: x.unit || '', qty: x.qty, value: Math.round(x.value), orders: x.orders })) },
    // For the "needs your attention" strip only (vendor-dashboard.js takes it out before the reply is sent).
    attn: { waiting: { count: waiting, id: waitingId }, toQuote: { count: q.get('sent') || 0, id: toQuoteId }, noInvoice: { count: bare.length, id: bare.length === 1 ? bare[0].orderId : null } },
  };
}

/** The company's stock of the vendor's goods: how many products are out or running low, and which (the worst first). */
export async function stockBlock(ctx) {
  const s = await vendorStock(ctx, {});
  return {
    totals: { products: s.totals.products, out: s.totals.out, low: s.totals.low, onOrder: s.totals.onOrder },
    items: s.items.filter((x) => x.level !== 'ok').slice(0, STOCK_LIST).map((x) => ({ productId: x.productId, name: x.name, unit: x.unit, available: x.available, lowAt: x.lowAt, onOrder: x.onOrder, level: x.level })),
  };
}
