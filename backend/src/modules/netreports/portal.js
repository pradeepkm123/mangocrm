import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { ymdBounds } from '../billing-plus/util.js';
import { TradeLink, TradeTransfer, ReturnNote, RetailSale, StockBalance, SerialUnit } from '../partners/model.js';
import { me, partnerNames } from '../partners/common.js';
import { partnerCan } from '../partners/staff.js';
import { linkCredit } from '../partners/trade.js';
import { portalCredit } from '../finance/credit.js';
import { RewardAccount, RewardEntry, RewardOrder } from '../rewards/model.js';
import {
  oid, SOLD, T, M, N, P, D, section, sum, totalsOf, ymd, byId, daysSince, pct,
  productScope, linesIn, hasLine, lineOk, filterLine, CREDITED, creditedLines,
} from './kit.js';

/**
 * A distributor's and a dealer's own reports in its portal (docs/CHANNEL_NETWORK_PLAN.md H4; the
 * brief's 15.14): what it bought, what it sold, its stock, its credit, what is owed to it, how each
 * product moved, its returns and its points. Its own records only: every query names the partner,
 * and the partner guard holds it there too. The company's figures (its prices to others, its costs,
 * other partners) never appear. Same report shape as the staff reports centre.
 */

const both = ['distributor', 'dealer'];
export const PORTAL_REPORTS = [
  { key: 'purchases', title: 'Purchases', kinds: both, filters: ['date', 'partner', 'product'] },
  { key: 'sales', title: 'Dealer sales', dealerTitle: 'Retail sales', kinds: both, filters: ['date', 'partner', 'product'], dealerFilters: ['date', 'product'] },
  { key: 'stock', title: 'Product stock', kinds: both, filters: ['product'] },
  { key: 'credit', title: 'Credit utilisation', kinds: both, filters: [] },
  { key: 'collections', title: 'Outstanding collections', kinds: both, filters: ['partner'], dealerFilters: [] },
  { key: 'movement', title: 'Product movement', kinds: both, filters: ['date', 'product'] },
  { key: 'returns', title: 'Returns and shortages', kinds: both, filters: ['date', 'partner', 'product'] },
  // The points ledger and gifts: the Rewards area's people only, as on the Rewards page itself.
  { key: 'rewards', title: 'Rewards', kinds: both, filters: ['date'], perm: 'rewards.view' },
];
const shown = (p) => (d) => ({ key: d.key, title: p.kind === 'dealer' && d.dealerTitle ? d.dealerTitle : d.title, filters: (p.kind === 'dealer' && d.dealerFilters) || d.filters });
const mayRun = (p) => (d) => d.kinds.includes(p.kind) && (!d.perm || partnerCan(p, d.perm));

const range = (b) => (b.from ? { $gte: b.from, $lt: b.to } : { $lt: b.to });
const lineValue = { $ifNull: ['$lines.taxable', { $multiply: ['$lines.qty', '$lines.rate'] }] };
const returnValue = { $multiply: ['$lines.qty', { $ifNull: ['$lines.rate', 0] }, { $subtract: [1, { $divide: [{ $ifNull: ['$lines.discountPct', 0] }, 100] }] }] };
const companyName = (ctx) => ctx.tenantName || 'The company';
// A shortage reported at a receipt (J3), as against a return: credited, it takes the sale back as a
// return does, but its goods never arrived, so it is shown apart. Older notes have no kind: returns.
const IS_SHORT = { $eq: ['$kind', 'shortage'] };
const NOT_SHORT = { kind: { $ne: 'shortage' } };
const SHORT_COLUMNS = [N('shortQty', 'Units short, credited'), M('short', 'Shortages before GST')];
/** Credited notes (CREDITED) grouped with `short` in their _id: the returns and the shortages, each by key. */
const splitBack = (rows, key) => ({
  backBy: new Map(rows.filter((r) => !r._id.short).map((r) => [key(r), r])),
  shortBy: new Map(rows.filter((r) => r._id.short).map((r) => [key(r), r])),
});

/** The reports this partner has, and what its filters offer: who it deals with and the products it holds or held. */
export async function portalReportList(ctx) {
  const p = me(ctx, ...both);
  const t = { tenantId: ctx.tenantId };
  const [sellers, links, products] = await Promise.all([
    TradeTransfer.distinct('sellerId', { ...t, buyerId: p.id }),
    p.kind === 'distributor' ? TradeLink.find({ ...t, distributorId: p.id }).select('dealerId').lean() : [],
    StockBalance.find({ ...t, partnerId: p.id }).select('productId name').sort({ name: 1 }).lean(),
  ]);
  const ids = [...sellers.filter(Boolean), ...links.map((l) => l.dealerId)];
  const names = await partnerNames(ctx.tenantId, ids);
  const partners = [
    { id: 'company', name: companyName(ctx), kind: 'company' },
    ...sellers.filter(Boolean).map((id) => ({ id: String(id), name: names.get(String(id))?.name || '—', kind: 'distributor' })),
    ...links.map((l) => ({ id: String(l.dealerId), name: names.get(String(l.dealerId))?.name || '—', kind: 'dealer' })),
  ];
  return {
    reports: PORTAL_REPORTS.filter(mayRun(p)).map(shown(p)),
    partners: [...new Map(partners.map((x) => [x.id, x])).values()],
    products: products.map((r) => ({ id: String(r.productId), name: r.name || '—' })),
  };
}

/** The other side a report is held to: 'company', a partner's id, or none. */
function otherSide(q) {
  if (!q.partnerId) return undefined;
  return q.partnerId === 'company' ? null : assertId(q.partnerId);
}
async function words(ctx, q, other) {
  let who = '';
  if (other === null) who = companyName(ctx);
  else if (other) who = (await partnerNames(ctx.tenantId, [other])).get(String(other))?.name || '—';
  let product = '';
  if (q.productId) product = (await StockBalance.findOne({ tenantId: ctx.tenantId, partnerId: ctx.partner.id, productId: assertId(q.productId) }).select('name').lean())?.name || 'a product';
  return filterLine([who && `With: ${who}`, product && `Product: ${product}`, q.brand && `Brand: ${q.brand}`, q.category && `Category: ${q.category}`]);
}
const nameIn = (names, ctx) => (id) => (id ? names.get(String(id))?.name || '—' : companyName(ctx));

/** Children grouped under a bold row for each parent. */
function grouped(groups, keys) {
  return groups.flatMap((g) => [{ ...g.head, ...totalsOf(g.children, keys), bold: true }, ...g.children.map((c) => ({ ...c, indent: true }))]);
}

// ------------------------------------------------------------------------------------------------

async function purchases(ctx, p, b, q, ids) {
  const other = otherSide(q);
  const t = { tenantId: oid(ctx.tenantId) };
  const sellerMatch = other === undefined ? {} : { sellerId: other };
  const [sold, back] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { ...t, buyerId: oid(p.id), ...sellerMatch, state: { $in: SOLD }, date: range(b) } },
      { $unwind: '$lines' }, ...linesIn(ids),
      {
        $group: {
          _id: { s: '$sellerId', p: '$lines.productId' }, name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: lineValue },
          total: { $sum: { $ifNull: ['$lines.total', 0] } }, bills: { $addToSet: '$_id' }, transit: { $sum: { $cond: [{ $eq: ['$state', 'dispatched'] }, '$lines.qty', 0] } },
        },
      },
    ]),
    ReturnNote.aggregate([
      { $match: { ...t, buyerId: oid(p.id), ...sellerMatch, ...CREDITED, decidedAt: range(b) } },
      ...creditedLines, { $unwind: '$lines' }, ...linesIn(ids),
      { $group: { _id: { s: '$sellerId', p: '$lines.productId', short: IS_SHORT }, name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: returnValue } } },
    ]),
  ]);
  const names = await partnerNames(ctx.tenantId, [...sold, ...back].map((r) => r._id.s));
  const who = nameIn(names, ctx);
  const key = (r) => `${r._id.s}:${r._id.p}`;
  const { backBy, shortBy } = splitBack(back, key);
  const all = new Map(sold.map((r) => [key(r), { s: r, r: backBy.get(key(r)), sh: shortBy.get(key(r)) }]));
  for (const r of back) if (!all.has(key(r))) all.set(key(r), { s: null, r: backBy.get(key(r)), sh: shortBy.get(key(r)) });
  const by = new Map();
  for (const { s, r, sh } of all.values()) {
    const x = s || r || sh;
    const k = String(x._id.s);
    if (!by.has(k)) by.set(k, { name: who(x._id.s), bills: new Set(), children: [] });
    const g = by.get(k);
    (s?.bills || []).forEach((id) => g.bills.add(String(id)));
    g.children.push({ name: x.name, bills: s?.bills.length || 0, qty: s?.qty || 0, value: Math.round(s?.value || 0), total: s?.total || 0, transit: s?.transit || 0, returnedQty: r?.qty || 0, returned: Math.round(r?.value || 0), shortQty: sh?.qty || 0, short: Math.round(sh?.value || 0) });
  }
  const keys = ['qty', 'value', 'total', 'transit', 'returnedQty', 'returned', 'shortQty', 'short'];
  const groups = [...by.values()].map((g) => ({ head: { name: g.name, bills: g.bills.size }, children: g.children.sort((a, c) => c.value - a.value) }));
  const flat = groups.flatMap((g) => g.children);
  const totals = { bills: new Set(sold.flatMap((r) => r.bills.map(String))).size, ...totalsOf(flat, keys) };
  const shorts = totals.shortQty > 0;
  return {
    columns: [T('name', 'Supplier / product'), N('bills', 'Bills'), N('qty', 'Units'), M('value', 'Value before GST'), M('total', 'With GST'), N('transit', 'On the way'), N('returnedQty', 'Units returned'), M('returned', 'Returns before GST'), ...(shorts ? SHORT_COLUMNS : [])],
    rows: grouped(groups, keys), totals, scope: await words(ctx, q, other),
    cards: [{ label: 'Bills', value: totals.bills, type: 'num' }, { label: 'Units bought', value: totals.qty, type: 'num' }, { label: 'Bought before GST', value: totals.value, type: 'money' }, { label: 'On the way', value: totals.transit, type: 'num' }],
    notes: `What you bought in the period, from its dispatch to you; returns are those accepted in it.${shorts ? ' Shortages are goods that did not arrive, once your supplier credited them in the period (of a shortage said delivered, the units found in its stock, which it credited).' : ''}`,
  };
}

async function sales(ctx, p, b, q, ids) {
  const t = { tenantId: oid(ctx.tenantId) };
  if (p.kind === 'dealer') {
    const rows0 = await RetailSale.aggregate([
      { $match: { ...t, dealerId: oid(p.id), date: range(b) } },
      { $unwind: '$lines' }, ...linesIn(ids),
      { $group: { _id: '$lines.productId', name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: lineValue }, total: { $sum: { $ifNull: ['$lines.total', 0] } }, bills: { $addToSet: '$_id' }, customers: { $addToSet: { $ifNull: ['$customer.phone', '$customer.name'] } } } },
    ]);
    const rows = rows0.map((r) => ({ name: r.name, bills: r.bills.length, customers: r.customers.filter(Boolean).length, qty: r.qty, value: Math.round(r.value), total: r.total })).sort((a, c) => c.value - a.value);
    const totals = { bills: new Set(rows0.flatMap((r) => r.bills.map(String))).size, customers: new Set(rows0.flatMap((r) => r.customers.filter(Boolean).map(String))).size, ...totalsOf(rows, ['qty', 'value', 'total']) };
    return {
      columns: [T('name', 'Product'), N('bills', 'Bills'), N('customers', 'Customers'), N('qty', 'Units'), M('value', 'Value before GST'), M('total', 'With GST')],
      rows, totals, scope: await words(ctx, q),
      cards: [{ label: 'Retail bills', value: totals.bills, type: 'num' }, { label: 'Customers', value: totals.customers, type: 'num' }, { label: 'Units sold', value: totals.qty, type: 'num' }, { label: 'Sales with GST', value: totals.total, type: 'money' }],
      notes: 'Your bills to end customers in the period. A customer is counted by phone number (by name without one).',
    };
  }
  const other = otherSide(q);
  const buyerMatch = other ? { buyerId: other } : {};
  const [sold, back] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { ...t, sellerId: oid(p.id), ...buyerMatch, state: { $in: SOLD }, date: range(b) } },
      { $unwind: '$lines' }, ...linesIn(ids),
      { $group: { _id: { b: '$buyerId', p: '$lines.productId' }, name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: lineValue }, total: { $sum: { $ifNull: ['$lines.total', 0] } }, bills: { $addToSet: '$_id' } } },
    ]),
    ReturnNote.aggregate([
      { $match: { ...t, sellerId: oid(p.id), ...buyerMatch, ...CREDITED, decidedAt: range(b) } },
      ...creditedLines, { $unwind: '$lines' }, ...linesIn(ids),
      { $group: { _id: { b: '$buyerId', p: '$lines.productId', short: IS_SHORT }, name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: returnValue } } },
    ]),
  ]);
  const names = await partnerNames(ctx.tenantId, [...sold, ...back].map((r) => r._id.b));
  const key = (r) => `${r._id.b}:${r._id.p}`;
  const { backBy, shortBy } = splitBack(back, key);
  const all = new Map(sold.map((r) => [key(r), { s: r, r: backBy.get(key(r)), sh: shortBy.get(key(r)) }]));
  for (const r of back) if (!all.has(key(r))) all.set(key(r), { s: null, r: backBy.get(key(r)), sh: shortBy.get(key(r)) });
  const by = new Map();
  for (const { s, r, sh } of all.values()) {
    const x = s || r || sh;
    const k = String(x._id.b);
    if (!by.has(k)) by.set(k, { name: names.get(k)?.name || '—', bills: new Set(), children: [] });
    const g = by.get(k);
    (s?.bills || []).forEach((id) => g.bills.add(String(id)));
    const value = Math.round(s?.value || 0);
    const returned = Math.round(r?.value || 0);
    const short = Math.round(sh?.value || 0);
    g.children.push({ name: x.name, bills: s?.bills.length || 0, qty: s?.qty || 0, value, total: s?.total || 0, returnedQty: r?.qty || 0, returned, shortQty: sh?.qty || 0, short, net: value - returned - short });
  }
  const keys = ['qty', 'value', 'total', 'returnedQty', 'returned', 'shortQty', 'short', 'net'];
  const groups = [...by.values()].map((g) => ({ head: { name: g.name, bills: g.bills.size }, children: g.children.sort((a, c) => c.value - a.value) })).sort((a, c) => sum(c.children, 'net') - sum(a.children, 'net'));
  const flat = groups.flatMap((g) => g.children);
  const totals = { bills: new Set(sold.flatMap((r) => r.bills.map(String))).size, ...totalsOf(flat, keys) };
  const shorts = totals.shortQty > 0;
  return {
    columns: [T('name', 'Dealer / product'), N('bills', 'Bills'), N('qty', 'Units'), M('value', 'Value before GST'), M('total', 'With GST'), N('returnedQty', 'Units returned'), M('returned', 'Returns before GST'), ...(shorts ? SHORT_COLUMNS : []), M('net', 'Net value')],
    rows: grouped(groups, keys), totals, scope: await words(ctx, q, other),
    cards: [
      { label: 'Dealers bought', value: groups.length, type: 'num' }, { label: 'Units sold', value: totals.qty, type: 'num' }, { label: 'Sales before GST', value: totals.value, type: 'money' }, { label: 'Returns before GST', value: totals.returned, type: 'money' },
      ...(shorts ? [{ label: 'Shortages credited before GST', value: totals.short, type: 'money' }] : []),
    ],
    notes: `Your sales to your dealers in the period, from their dispatch; returns are those accepted in it.${shorts ? ' Shortages are goods that did not reach a dealer, once you credited them in the period.' : ''}`,
  };
}

async function stock(ctx, p, b, q, ids) {
  const t = { tenantId: ctx.tenantId };
  const [bal, serials] = await Promise.all([
    StockBalance.find({ ...t, partnerId: p.id, ...(ids ? { productId: { $in: ids } } : {}) }).sort({ name: 1 }).lean(),
    SerialUnit.aggregate([{ $match: { tenantId: oid(ctx.tenantId), ownerId: oid(p.id), status: 'in_stock', ...(ids ? { productId: { $in: ids } } : {}) } }, { $group: { _id: '$productId', n: { $sum: 1 } } }]),
  ]);
  const sBy = byId(serials);
  const rows = bal.filter((r) => r.onHand || r.reserved || r.incoming).map((r) => {
    const available = r.onHand - r.reserved;
    return { name: r.name || '—', onHand: r.onHand, reserved: r.reserved, available, incoming: r.incoming, serials: sBy.get(String(r.productId))?.n || 0, lowAt: r.lowAt || null, low: r.lowAt && available <= r.lowAt ? 'Low' : '' };
  });
  const totals = totalsOf(rows, ['onHand', 'reserved', 'available', 'incoming', 'serials']);
  return {
    columns: [T('name', 'Product'), N('onHand', 'On hand'), N('reserved', 'Kept for packed sales'), N('available', 'Available'), N('incoming', 'On the way to you'), N('serials', 'Serial numbers in stock'), N('lowAt', 'Low-stock level'), T('low', 'Low stock')],
    rows, totals, scope: await words(ctx, q),
    cards: [{ label: 'Products', value: rows.filter((r) => r.onHand > 0).length, type: 'num' }, { label: 'Units on hand', value: totals.onHand, type: 'num' }, { label: 'Available', value: totals.available, type: 'num' }, { label: 'Low', value: rows.filter((r) => r.low).length, type: 'num' }],
    notes: 'Your stock now. “Low” is at or below the low-stock level you set.',
  };
}

const state = (limit, used) => (!limit ? 'No limit' : used > limit ? 'Over the limit' : used >= limit * 0.8 ? 'Near the limit' : 'Within the limit');

async function credit(ctx, p) {
  const { accounts } = await portalCredit(ctx);
  const columns = [T('name', 'Given by / to'), N('days', 'Days'), M('limit', 'Limit'), M('used', 'Used'), M('available', 'Available'), P('usedPct', 'Used'), N('overdueN', 'Overdue bills'), M('overdue', 'Overdue'), T('state', 'State')];
  const rows = [];
  if (accounts.length) {
    rows.push(section(columns, 'Credit you get'));
    for (const a of accounts) rows.push({ name: a.provider.name, days: a.days, limit: a.limit, used: a.used, available: a.available, usedPct: a.usedPct, overdueN: a.overdue.n, overdue: a.overdue.amount, state: state(a.limit, a.used) });
  }
  let given = [];
  if (p.kind === 'distributor') {
    const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId: p.id, active: true }).lean();
    const [names, figures] = await Promise.all([partnerNames(ctx.tenantId, links.map((l) => l.dealerId)), Promise.all(links.map((l) => linkCredit(ctx, l)))]);
    given = links.map((l, i) => {
      const c = figures[i];
      const used = Math.max(0, c.outstanding);
      return { name: names.get(String(l.dealerId))?.name || '—', days: c.creditDays, limit: c.creditLimit, used, available: c.creditLimit ? c.creditLimit - used : null, usedPct: c.creditLimit ? pct(used, c.creditLimit) : null, overdueN: c.overdue.n, overdue: c.overdue.amount, state: state(c.creditLimit, used) };
    }).sort((a, c) => (c.usedPct ?? -1) - (a.usedPct ?? -1));
    if (given.length) {
      rows.push(section(columns, 'Credit you give your dealers'));
      rows.push(...given, { name: 'Subtotal', ...totalsOf(given, ['limit', 'used', 'overdueN', 'overdue']), bold: true });
    }
  }
  return {
    columns, rows, totals: null, scope: '',
    cards: [
      ...accounts.map((a) => ({ label: `Available from ${a.provider.name}`, value: a.available ?? 0, type: 'money' })),
      ...(p.kind === 'distributor' ? [{ label: 'Your dealers owe you', value: sum(given, 'used'), type: 'money' }] : []),
    ],
    notes: 'Credit now: used is what is owed now; a limit of 0 is no limit.',
  };
}

const BUCKETS = [{ key: 'notDue', label: 'Not due', upTo: 0 }, { key: 'd1_30', label: '1–30 days', upTo: 30 }, { key: 'd31_60', label: '31–60 days', upTo: 60 }, { key: 'd61_90', label: '61–90 days', upTo: 90 }, { key: 'd90', label: '90+ days', upTo: Infinity }];
const bucketOf = (late) => BUCKETS.find((x) => late <= x.upTo).key;

async function collections(ctx, p, b, q) {
  const now = Date.now();
  if (p.kind === 'dealer') {
    const bills = await RetailSale.find({ tenantId: ctx.tenantId, dealerId: p.id, $expr: { $gt: [{ $ifNull: ['$totals.grandTotal', 0] }, { $ifNull: ['$paid', 0] }] } }).sort({ date: 1 }).limit(5000).lean();
    const by = new Map();
    for (const s of bills) {
      const k = s.customer?.phone || s.customer?.name || '—';
      if (!by.has(k)) by.set(k, { name: s.customer?.name || 'Customer', phone: s.customer?.phone || '', bills: 0, owed: 0, oldest: ymd(s.date), days: daysSince(s.date, now) });
      const x = by.get(k);
      x.bills += 1;
      x.owed += (s.totals?.grandTotal || 0) - (s.paid || 0);
    }
    const rows = [...by.values()].sort((a, c) => c.days - a.days);
    const totals = totalsOf(rows, ['bills', 'owed']);
    return {
      columns: [T('name', 'Customer'), T('phone', 'Phone'), N('bills', 'Unpaid bills'), M('owed', 'Owed'), D('oldest', 'Oldest bill'), N('days', 'Days since')],
      rows, totals, scope: '',
      cards: [{ label: 'Owed by customers', value: totals.owed, type: 'money' }, { label: 'Customers', value: rows.length, type: 'num' }],
      notes: 'Your retail bills not fully paid, now, by customer, the oldest first.',
    };
  }
  const other = otherSide(q);
  const open = await TradeTransfer.find({ tenantId: ctx.tenantId, sellerId: p.id, ...(other ? { buyerId: other } : {}), state: { $ne: 'cancelled' } }).select('buyerId dueDate totals paid credited').lean();
  const names = await partnerNames(ctx.tenantId, open.map((x) => x.buyerId));
  const by = new Map();
  for (const x of open) {
    const owed = (x.totals?.grandTotal || 0) - (x.paid || 0) - (x.credited || 0);
    if (owed <= 0) continue;
    const k = String(x.buyerId);
    if (!by.has(k)) by.set(k, { name: names.get(k)?.name || '—', bills: 0, ...Object.fromEntries(BUCKETS.map((y) => [y.key, 0])), total: 0, oldestDays: 0 });
    const r = by.get(k);
    const late = x.dueDate ? Math.floor((now - new Date(x.dueDate).getTime()) / 864e5) : 0;
    r.bills += 1;
    r[bucketOf(late)] += owed;
    r.total += owed;
    r.oldestDays = Math.max(r.oldestDays, late);
  }
  const rows = [...by.values()].sort((a, c) => c.d90 - a.d90 || c.oldestDays - a.oldestDays || c.total - a.total);
  const keys = ['bills', ...BUCKETS.map((y) => y.key), 'total'];
  const totals = totalsOf(rows, keys);
  return {
    columns: [T('name', 'Dealer'), N('bills', 'Bills'), ...BUCKETS.map((y) => M(y.key, y.label)), M('total', 'Outstanding'), N('oldestDays', 'Oldest overdue (days)')],
    rows, totals, scope: await words(ctx, q, other),
    cards: [{ label: 'Owed to you', value: totals.total, type: 'money' }, { label: 'Overdue', value: totals.total - totals.notDue, type: 'money' }, { label: 'Dealers owing', value: rows.length, type: 'num' }],
    notes: 'Your sales to dealers not fully paid, now, by how long they are past their due date. Advances a dealer paid are not taken off here; its statement shows them.',
  };
}

async function movement(ctx, p, b, q, ids) {
  const t = { tenantId: oid(ctx.tenantId) };
  const flow = (Model, match, field = 'lines', pre = []) => Model.aggregate([{ $match: { ...t, ...match } }, ...pre, { $unwind: `$${field}` }, ...linesIn(ids, field), { $group: { _id: `$${field}.productId`, name: { $first: `$${field}.name` }, qty: { $sum: `$${field}.qty` } } }]);
  const [bought, returnedOut, shortOut, sold, returnedIn, bal] = await Promise.all([
    flow(TradeTransfer, { buyerId: oid(p.id), state: { $in: SOLD }, date: range(b) }),
    flow(ReturnNote, { buyerId: oid(p.id), state: 'accepted', ...NOT_SHORT, decidedAt: range(b) }),
    // Bought (from dispatch) but never arrived, once credited: it never came into the stock. Of a
    // shortage said delivered, the units found in the company's stock first, credited: they never came either.
    flow(ReturnNote, { buyerId: oid(p.id), kind: 'shortage', ...CREDITED, decidedAt: range(b) }, 'lines', creditedLines),
    p.kind === 'dealer' ? flow(RetailSale, { dealerId: oid(p.id), date: range(b) }) : flow(TradeTransfer, { sellerId: oid(p.id), state: { $in: SOLD }, date: range(b) }),
    // A shortage it credited brings nothing back into its stock: only returns do.
    p.kind === 'dealer' ? [] : flow(ReturnNote, { sellerId: oid(p.id), state: 'accepted', ...NOT_SHORT, decidedAt: range(b) }),
    StockBalance.find({ tenantId: ctx.tenantId, partnerId: p.id, ...(ids ? { productId: { $in: ids } } : {}) }).select('productId name onHand incoming').lean(),
  ]);
  const by = new Map();
  const row = (id, name) => {
    const k = String(id);
    if (!by.has(k)) by.set(k, { name: name || '—', bought: 0, returnedOut: 0, shortOut: 0, sold: 0, returnedIn: 0, onHand: 0, incoming: 0 });
    return by.get(k);
  };
  for (const r of bought) row(r._id, r.name).bought = r.qty;
  for (const r of returnedOut) row(r._id, r.name).returnedOut = r.qty;
  for (const r of shortOut) row(r._id, r.name).shortOut = r.qty;
  for (const r of sold) row(r._id, r.name).sold = r.qty;
  for (const r of returnedIn) row(r._id, r.name).returnedIn = r.qty;
  for (const r of bal) Object.assign(row(r.productId, r.name), { onHand: r.onHand, incoming: r.incoming });
  const rows = [...by.values()].map((r) => ({ ...r, net: r.bought - r.returnedOut - r.shortOut - r.sold + r.returnedIn })).filter((r) => r.bought || r.returnedOut || r.shortOut || r.sold || r.returnedIn || r.onHand || r.incoming).sort((a, c) => c.sold - a.sold || a.name.localeCompare(c.name));
  const keys = ['bought', 'returnedOut', 'shortOut', 'sold', 'returnedIn', 'net', 'onHand', 'incoming'];
  const totals = totalsOf(rows, keys);
  const dealer = p.kind === 'dealer';
  const shorts = totals.shortOut > 0;
  return {
    columns: [T('name', 'Product'), N('bought', 'Bought'), N('returnedOut', 'Returned to supplier'), ...(shorts ? [N('shortOut', 'Did not arrive, credited')] : []), N('sold', dealer ? 'Sold to customers' : 'Sold to dealers'), ...(dealer ? [] : [N('returnedIn', 'Returned to you')]), N('net', 'Change in the period'), N('onHand', 'On hand now'), N('incoming', 'On the way to you')],
    rows, totals, scope: await words(ctx, q),
    cards: [{ label: 'Units in', value: totals.bought - totals.shortOut + totals.returnedIn, type: 'num' }, { label: 'Units out', value: totals.sold + totals.returnedOut, type: 'num' }, { label: 'On hand now', value: totals.onHand, type: 'num' }],
    notes: `Units in and out of your stock in the period, product by product: bought (from dispatch), sold, and returns accepted.${shorts ? ' Goods that did not arrive count once your supplier credited them; until then they are in what you bought.' : ' Goods reported as not arrived count once your supplier credits them.'} On hand is now.`,
  };
}

const RETURN_STATE = { requested: 'Waiting', accepted: 'Accepted', declined: 'Declined' };
// A shortage reported at a receipt (J3): credited by the seller, or said delivered (then in stock).
const SHORT_STATE = { requested: 'Waiting', accepted: 'Credited', declined: 'Said delivered' };

async function returns(ctx, p, b, q, ids) {
  const other = otherSide(q);
  const mine = oid(p.id);
  const sides = [{ buyerId: mine, ...(other !== undefined ? { sellerId: other } : {}) }];
  if (p.kind === 'distributor' && other !== null) sides.push({ sellerId: mine, ...(other ? { buyerId: other } : {}) });
  const notes = await ReturnNote.find({ tenantId: ctx.tenantId, createdAt: range(b), $or: sides, ...hasLine(ids) }).sort({ createdAt: -1 }).limit(3000).lean();
  const names = await partnerNames(ctx.tenantId, notes.flatMap((n) => [n.sellerId, n.buyerId]));
  const who = nameIn(names, ctx);
  const ok = lineOk(ids);
  const rows = notes.map((n) => {
    const out = String(n.buyerId) === String(p.id);
    const short = n.kind === 'shortage';
    const lines = n.lines.filter(ok);
    // Said delivered, but some of its units had been found in the seller's stock first: those were credited.
    const found = short && n.state === 'declined' ? lines.flatMap((l) => l.serials || []).filter((s) => (n.foundSerials || []).includes(s)).length : 0;
    return {
      date: ymd(n.createdAt), number: n.number, kind: short ? 'Shortage' : 'Return',
      direction: short ? (out ? 'Did not reach you' : 'Did not reach your dealer') : out ? 'You returned' : 'Returned to you', other: out ? who(n.sellerId) : who(n.buyerId),
      qty: sum(lines, 'qty'), amount: ids ? sum(lines, 'total') : n.amount || sum(n.lines, 'total'),
      state: found ? `Said delivered; ${found} found in ${who(n.sellerId)}’s stock, credited` : (short ? SHORT_STATE : RETURN_STATE)[n.state] || n.state, decided: ymd(n.decidedAt), reason: (n.reason || '').slice(0, 120),
    };
  });
  // Accepted returns and credited shortages: both took the goods off the sale.
  const accepted = rows.filter((r, i) => notes[i].state === 'accepted');
  const shortages = notes.filter((n) => n.kind === 'shortage').length;
  // What they credited, as the other reports count it (CREDITED, then creditedLines): those notes, and of a
  // shortage said delivered its units found in the seller's stock first (credited, never delivered).
  const decided = notes.filter((n) => n.state !== 'requested').map((n) => n._id);
  const credited = decided.length ? await ReturnNote.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), _id: { $in: decided }, ...CREDITED } },
    ...creditedLines, { $unwind: '$lines' }, ...linesIn(ids),
    { $group: { _id: null, v: { $sum: { $ifNull: ['$lines.total', 0] } } } },
  ]) : [];
  const foundCredited = notes.some((n) => n.kind === 'shortage' && n.state === 'declined' && n.lines.filter(ok).some((l) => (l.serials || []).some((s) => (n.foundSerials || []).includes(s))));
  return {
    columns: [D('date', 'Date'), T('number', 'Number'), T('kind', 'Kind'), T('direction', 'Direction'), T('other', 'With'), N('qty', 'Units'), M('amount', 'Amount with GST'), T('state', 'State'), D('decided', 'Decided'), T('reason', 'Reason')],
    rows, totals: { qty: sum(rows, 'qty'), amount: sum(rows, 'amount') }, scope: await words(ctx, q, other),
    cards: [
      { label: 'Returns', value: rows.length - shortages, type: 'num' }, ...(shortages ? [{ label: 'Shortages', value: shortages, type: 'num' }] : []),
      { label: shortages ? 'Accepted or credited' : 'Accepted', value: accepted.length, type: 'num' }, { label: 'Waiting', value: rows.filter((r) => r.state === 'Waiting').length, type: 'num' },
      { label: shortages ? 'Accepted or credited amount' : 'Accepted amount', value: credited[0]?.v || 0, type: 'money' },
    ],
    notes: `Returns asked for in the period, and shortages reported when a shipment was received (goods that did not arrive), both ways, newest first.${foundCredited ? ' The accepted or credited amount includes, on a shortage said delivered, the units found in the seller’s stock first: those were credited, the rest delivered.' : ''}`,
  };
}

const ENTRY = { earned: 'Earned on a sale', taken_back: 'Taken back', held: 'Held while unpaid', released: 'Released', adjusted: 'Adjusted', redeemed: 'Redeemed', target: 'Target bonus', expired: 'Expired' };
const GIFT_STATE = { requested: 'Requested', approved: 'Approved', packed: 'Being packed', dispatched: 'Dispatched', delivered: 'Delivered', rejected: 'Rejected', cancelled: 'Cancelled' };

async function rewards(ctx, p, b) {
  const t = { tenantId: ctx.tenantId, partnerId: p.id };
  const [acc, entries, orders] = await Promise.all([
    RewardAccount.findOne(t).lean(),
    RewardEntry.find({ ...t, at: range(b) }).sort({ at: -1, _id: -1 }).limit(3000).lean(),
    // Requests the partner made, and direct gifts only once the company approved them (as on its gift list, gifts.js).
    RewardOrder.find({ ...t, createdAt: range(b), $or: [{ kind: 'redemption' }, { kind: 'direct', 'history.state': 'approved' }] }).sort({ createdAt: -1 }).limit(1000).lean(),
  ]);
  const rows = entries.map((e) => ({ date: ymd(e.at), kind: ENTRY[e.kind] || e.kind, points: e.points, balance: e.balance, ref: e.ref?.number || e.ref?.returnNumber || '', note: (e.text || e.note || '').slice(0, 120) }));
  const add = (k) => entries.filter((e) => e.kind === k).reduce((a, e) => a + e.points, 0);
  return {
    columns: [D('date', 'Date'), T('kind', 'Entry'), N('points', 'Points'), N('balance', 'Balance after'), T('ref', 'Reference'), T('note', 'Note')],
    rows, totals: { points: sum(rows, 'points') }, scope: '',
    more: [{
      title: 'Gifts',
      columns: [D('date', 'Date'), T('number', 'Number'), T('name', 'Gift'), N('qty', 'Qty'), N('points', 'Points'), T('state', 'State'), D('delivered', 'Delivered')],
      rows: orders.map((o) => ({ date: ymd(o.createdAt), number: o.number, name: o.name, qty: o.qty, points: o.points || 0, state: GIFT_STATE[o.state] || o.state, delivered: ymd(o.deliveredAt) })),
      totals: null,
    }],
    cards: [
      { label: 'Available now', value: acc?.available || 0, type: 'num' }, { label: 'Earned in the period', value: add('earned') + add('held') + add('target'), type: 'num' },
      // Spent on gifts and coupons, less points given back (a request rejected or cancelled, a coupon stopped).
      { label: 'Redeemed in the period', value: 0 - (add('redeemed') + add('released')), type: 'num' }, { label: 'Taken back in the period', value: 0 - add('taken_back'), type: 'num' },
    ],
    notes: 'Your points ledger in the period, newest first, and the gifts you asked for or were given in it.',
  };
}

const builders = { purchases, sales, stock, credit, collections, movement, returns, rewards };
const NOW = new Set(['stock', 'credit', 'collections']);

export async function runPortalReport(ctx, key, q = {}) {
  const p = me(ctx, ...both);
  const d = PORTAL_REPORTS.find((r) => r.key === key && r.kinds.includes(p.kind));
  if (!d) throw ApiError.notFound('Report not found');
  if (!mayRun(p)(d)) throw ApiError.forbidden('Your role does not include Rewards: ask your business administrator');
  const { title, filters } = shown(p)(d);
  const b = ymdBounds(q, { defaultFrom: 'month' });
  const ids = filters.includes('product') ? await productScope(ctx, q) : null;
  const out = await builders[key](ctx, p, b, filters.includes('partner') ? q : { ...q, partnerId: undefined }, ids);
  return { key, title, from: NOW.has(key) ? null : b.fromYmd, to: b.toYmd, asOf: NOW.has(key), filters, ...out };
}
