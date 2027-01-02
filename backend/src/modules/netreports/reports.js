import { BillingDoc, Product, StockMove, Service, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId, can } from '../../middleware/auth.js';
import { branchMatch } from '../../models/plugins.js';
import { escapeRegex } from '../../utils/query.js';
import { ymdBounds } from '../billing-plus/util.js';
import { Purchase, Vendor } from '../billing-plus/model.js';
import { TradePartner, TradeLink, TradeTransfer, ReturnNote, RetailSale, StockBalance, SerialUnit, SerialEvent, WarrantyClaim } from '../partners/model.js';
import { VendorClaim, GoodsReceipt } from '../procure/models.js';
import { StoreTransfer, StockAudit, Warehouse } from '../stores/model.js';
import { RewardEntry, RewardAccount, RewardOrder, RewardGift, RewardCoupon, RewardCouponUse, RewardTarget } from '../rewards/model.js';
import { targetViews, amountText } from '../rewards/targets.js';
import { creditAccounts } from '../finance/credit.js';
import { aging } from '../finance/aging.js';
import { REWARD_REPORTS, REWARD_BUILDERS, REWARD_NOW } from './rewards.js';
import { FRAUD_REPORTS, FRAUD_BUILDERS } from './rewards-fraud.js';
import { reimbursementReport } from '../rewards/coupon-funding.js';
import {
  oid, SOLD, T, M, N, P, D, section, sum, totalsOf, ymd, pct, byId, daysSince,
  productScope, linesIn, hasLine, lineOk, productInfo, filterLine, CREDITED, creditedLines,
} from './kit.js';

/**
 * The reports centre (docs/CHANNEL_NETWORK_PLAN.md H4; the brief's 18): the company's thirty reports
 * on its whole network, each for a period and, where it applies, a partner, a vendor, a product, a
 * brand or a category. Each is held to the permission of the page its figures come from; the list
 * shows only those a person may open, and a file of one also needs reports.export (index.js).
 * Only what is recorded in MangoFlo. Money is paise; values are before GST unless a column says so.
 */

const NETWORK = ['distributor', 'dealer'];
const def = (key, title, group, perms, filters, extra = {}) => ({ key, title, group, perms, filters, ...extra });
export const REPORTS = [
  def('vendor_purchases', 'Vendor purchases', 'Buying and selling', ['purchases.view'], ['date', 'vendor', 'product']),
  def('distributor_sales', 'Sales to distributors', 'Buying and selling', ['billing.view'], ['date', 'partner', 'product'], { partnerKinds: ['distributor'] }),
  def('dealer_direct', 'Direct dealer sales', 'Buying and selling', ['billing.view'], ['date', 'partner', 'product'], { partnerKinds: ['dealer'] }),
  def('distributor_dealer', 'Distributor-to-dealer sales', 'Buying and selling', ['billing.view'], ['date', 'partner', 'product'], { partnerKinds: NETWORK }),
  def('end_customer', 'End-customer sales', 'Buying and selling', ['billing.view'], ['date', 'partner', 'product'], { partnerKinds: NETWORK }),
  def('serial_movement', 'Serial number movement', 'Stock', [], ['date', 'partner', 'product', 'serial'], { any: ['billing.view', 'warranty.view'], partnerKinds: NETWORK }),
  def('channel_inventory', 'Channel inventory', 'Stock', ['inventory.view', 'billing.view'], ['partner', 'product'], { partnerKinds: NETWORK }),
  def('stock_aging', 'Stock aging', 'Stock', ['inventory.view'], ['product']),
  def('credit', 'Credit utilisation', 'Money', ['billing.view'], ['partner'], { partnerKinds: NETWORK }),
  def('payables', 'Accounts payable', 'Money', ['purchases.view'], ['vendor']),
  def('receivables', 'Accounts receivable', 'Money', ['billing.view'], ['partner'], { partnerKinds: NETWORK }),
  def('profitability', 'Profitability', 'Money', ['billing.view'], ['date', 'partner', 'product'], { partnerKinds: NETWORK }),
  def('missing', 'Missing products', 'Problems', ['inventory.view'], ['date', 'product']),
  def('damaged', 'Damaged products', 'Problems', ['inventory.view'], ['date', 'product']),
  def('warranty', 'Warranty', 'Problems', ['warranty.view'], ['date', 'partner', 'product'], { partnerKinds: NETWORK }),
  def('replacements', 'Replacements', 'Problems', [], ['date', 'partner', 'product', 'serial'], { any: ['warranty.view', 'purchases.view'], partnerKinds: NETWORK }),
  def('service', 'Service', 'Problems', ['services.view'], ['date', 'product']),
  def('loyalty', 'Loyalty points', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: NETWORK }),
  def('distributor_rewards', 'Distributor rewards', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: ['distributor'] }),
  def('dealer_rewards', 'Dealer rewards', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: ['dealer'] }),
  def('gifts', 'Gift distribution', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: NETWORK }),
  def('coupons', 'Coupons', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: NETWORK }),
  def('coupon_reimb', 'Coupon reimbursements', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: ['distributor'] }),
  def('targets', 'Sales targets', 'Rewards', ['rewards.view'], ['date', 'partner'], { partnerKinds: NETWORK }),
  // Points transactions, Reward cost, Outstanding reward liability and Campaign performance (rewards.js).
  ...REWARD_REPORTS,
  // Fraud monitoring (rewards-fraud.js).
  ...FRAUD_REPORTS,
];

const missingPerms = (ctx, d) => {
  const all = d.perms.filter((p) => !can(ctx, p));
  if (d.any?.length && !d.any.some((p) => can(ctx, p))) all.push(`one of ${d.any.join(', ')}`);
  return all;
};
export const allowedReports = (ctx) => REPORTS.filter((d) => !missingPerms(ctx, d).length).map(({ key, title, group, filters, partnerKinds }) => ({ key, title, group, filters, partnerKinds: partnerKinds || [] }));

/** What the filters offer: partners, vendors (to those who may see purchases), brands and categories. */
export async function choices(ctx) {
  const t = { tenantId: ctx.tenantId };
  const [partners, vendors, brands, categories] = await Promise.all([
    TradePartner.find({ ...t, kind: { $in: NETWORK } }).sort({ kind: 1, name: 1 }).select('kind name code status').lean(),
    can(ctx, 'purchases.view') ? Vendor.find(t).sort({ name: 1 }).select('name').limit(2000).lean() : [],
    Product.distinct('brand', t),
    Product.distinct('category', t),
  ]);
  const clean = (xs) => [...new Set(xs.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))].sort((a, b) => a.localeCompare(b));
  return {
    partners: partners.map((p) => ({ id: String(p._id), name: p.name, code: p.code || '', kind: p.kind, active: p.status === 'active' })),
    vendors: vendors.map((v) => ({ id: String(v._id), name: v.name })),
    brands: clean(brands), categories: clean(categories),
  };
}

// ------------------------------------------------------------------------------------------------
// Helpers

const range = (b) => (b.from ? { $gte: b.from, $lt: b.to } : { $lt: b.to });
const lineValue = { $ifNull: ['$lines.taxable', { $multiply: ['$lines.qty', '$lines.rate'] }] };
// A return line's value before GST: the units at the sale's rate, less its discount.
const returnValue = { $multiply: ['$lines.qty', { $ifNull: ['$lines.rate', 0] }, { $subtract: [1, { $divide: [{ $ifNull: ['$lines.discountPct', 0] }, 100] }] }] };
const SIGN = { $cond: [{ $eq: ['$type', 'credit_note'] }, -1, 1] };
// A shortage reported at a receipt (J3), as against a return: credited, it takes the sale back as a
// return does, but its goods never arrived, so it is shown apart. Older notes have no kind: returns.
const IS_SHORT = { $eq: ['$kind', 'shortage'] };
const SHORT_COLUMNS = [N('shortQty', 'Units short, credited'), M('short', 'Shortages before GST')];
const SHORT_NOTE = (seller) => `Shortages are goods that did not arrive, counted (at the price they were sold at) once ${seller} credited them, in the period it did; of a shortage said delivered, the units a stock audit found in the company’s stock first, which were credited.`;
/** Credited notes (CREDITED) grouped with `short` in their _id: the returns and the shortages, each by key. */
const splitBack = (rows, key) => ({
  backBy: new Map(rows.filter((r) => !r._id.short).map((r) => [key(r), r])),
  shortBy: new Map(rows.filter((r) => r._id.short).map((r) => [key(r), r])),
});
const nameOf = (p) => (p ? (p.code ? `${p.name} (${p.code})` : p.name) : '—');
const KIND = { distributor: 'Distributor', dealer: 'Dealer', vendor: 'Vendor', company: 'Company' };

async function partnerOf(ctx, id) {
  if (!id) return null;
  const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).select('kind name code customerId status').lean();
  if (!p) throw ApiError.notFound('Partner not found');
  return p;
}
async function vendorOf(ctx, id) {
  if (!id) return null;
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).setOptions({ withDeleted: true }).select('name').lean();
  if (!v) throw ApiError.notFound('Vendor not found');
  return v;
}
/** The words under the title: who and what the report was held to. */
async function scopeWords(ctx, q, { partner, vendor } = {}) {
  let product = null;
  if (q.productId) product = (await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(q.productId) }).setOptions({ withDeleted: true }).select('name').lean())?.name || 'a product';
  return filterLine([
    partner && `${KIND[partner.kind]}: ${nameOf(partner)}`, vendor && `Vendor: ${vendor.name}`,
    product && `Product: ${product}`, q.brand && `Brand: ${q.brand}`, q.category && `Category: ${q.category}`, q.serial && `Serial: ${q.serial}`,
  ]);
}

/** Group rows of { [k]: id } under parents: the parent's bold row, then its children indented. */
function grouped(groups, keys) {
  const rows = [];
  for (const g of groups) {
    rows.push({ ...g.head, ...totalsOf(g.children, keys), bold: true });
    for (const c of g.children) rows.push({ ...c, indent: true });
  }
  return rows;
}

// ------------------------------------------------------------------------------------------------
// Buying and selling

async function vendorPurchases(ctx, b, q, ids) {
  const vendor = await vendorOf(ctx, q.vendorId);
  const rows = await Purchase.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), deletedAt: null, ...branchMatch(), status: { $ne: 'Cancelled' }, date: range(b), ...(vendor ? { vendorId: vendor._id } : {}) } },
    { $unwind: '$items' },
    ...linesIn(ids, 'items'),
    {
      $group: {
        _id: { v: '$vendorId', p: { $ifNull: ['$items.productId', '$items.name'] } },
        productId: { $first: '$items.productId' }, name: { $first: '$items.name' }, vname: { $first: '$vendorSnapshot.name' },
        qty: { $sum: '$items.qty' }, value: { $sum: { $ifNull: ['$items.taxable', 0] } },
        tax: { $sum: { $add: [{ $ifNull: ['$items.cgst', 0] }, { $ifNull: ['$items.sgst', 0] }, { $ifNull: ['$items.igst', 0] }] } },
        total: { $sum: { $ifNull: ['$items.total', 0] } }, bills: { $addToSet: '$_id' },
      },
    },
  ]);
  const [info, vendors] = await Promise.all([
    productInfo(ctx, rows.map((r) => r.productId)),
    Vendor.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(rows.map((r) => String(r._id.v)))].map(oid) } }).setOptions({ withDeleted: true }).select('name').lean(),
  ]);
  const vName = byId(vendors);
  const columns = [T('name', 'Vendor / product'), T('brand', 'Brand'), T('category', 'Category'), N('bills', 'Bills'), N('qty', 'Units'), M('value', 'Value before GST'), M('tax', 'GST'), M('total', 'Total')];
  const byVendor = new Map();
  for (const r of rows) {
    const k = String(r._id.v);
    if (!byVendor.has(k)) byVendor.set(k, { name: vName.get(k)?.name || r.vname || '—', bills: new Set(), children: [] });
    const g = byVendor.get(k);
    r.bills.forEach((x) => g.bills.add(String(x)));
    const p = info.get(String(r.productId));
    g.children.push({ id: r.productId ? String(r.productId) : undefined, name: r.name, brand: p?.brand || '', category: p?.category || '', bills: r.bills.length, qty: r.qty, value: r.value, tax: r.tax, total: r.total });
  }
  const groups = [...byVendor.values()].map((g) => ({ head: { name: g.name, bills: g.bills.size }, children: g.children.sort((a, c) => c.value - a.value) })).sort((a, c) => sum(c.children, 'value') - sum(a.children, 'value'));
  const out = grouped(groups, ['qty', 'value', 'tax', 'total']);
  const allBills = new Set(rows.flatMap((r) => r.bills.map(String)));
  const totals = { bills: allBills.size, ...totalsOf(rows, ['qty', 'value', 'tax', 'total']) };
  return {
    columns, rows: out, totals, scope: await scopeWords(ctx, q, { vendor }),
    cards: [{ label: 'Vendors', value: groups.length, type: 'num' }, { label: 'Bills', value: allBills.size, type: 'num' }, { label: 'Bought before GST', value: totals.value, type: 'money' }],
    notes: 'Purchase bills by bill date, cancelled bills left out. With a product, brand or category chosen, only those lines count.',
  };
}

/** The company's own sales to one kind of partner: each partner, then each product it bought. */
async function companySales(ctx, b, q, ids, kind) {
  const partner = await partnerOf(ctx, q.partnerId);
  if (partner && partner.kind !== kind) throw ApiError.badRequest(`Choose a ${kind}`);
  const partners = partner ? [partner] : await TradePartner.find({ tenantId: ctx.tenantId, kind }).select('kind name code').lean();
  const pids = partners.map((p) => p._id);
  const t = { tenantId: oid(ctx.tenantId) };
  const [sold, back] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { ...t, sellerId: null, buyerId: { $in: pids }, state: { $in: SOLD }, date: range(b) } },
      { $unwind: '$lines' },
      ...linesIn(ids),
      {
        $group: {
          _id: { b: '$buyerId', p: '$lines.productId' }, name: { $first: '$lines.name' },
          qty: { $sum: '$lines.qty' }, value: { $sum: lineValue }, tax: { $sum: { $ifNull: ['$lines.tax', 0] } }, bills: { $addToSet: '$_id' },
          transit: { $sum: { $cond: [{ $eq: ['$state', 'dispatched'] }, '$lines.qty', 0] } },
        },
      },
    ]),
    ReturnNote.aggregate([
      { $match: { ...t, sellerId: null, buyerId: { $in: pids }, ...CREDITED, decidedAt: range(b) } },
      ...creditedLines,
      { $unwind: '$lines' },
      ...linesIn(ids),
      { $group: { _id: { b: '$buyerId', p: '$lines.productId', short: IS_SHORT }, name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: returnValue } } },
    ]),
  ]);
  const info = await productInfo(ctx, [...sold, ...back].map((r) => r._id.p));
  const pBy = byId(partners);
  const key = (r) => `${r._id.b}:${r._id.p}`;
  const { backBy, shortBy } = splitBack(back, key);
  const lines = new Map();
  for (const r of sold) lines.set(key(r), { s: r, r: backBy.get(key(r)), sh: shortBy.get(key(r)) });
  for (const r of back) if (!lines.has(key(r))) lines.set(key(r), { s: null, r: backBy.get(key(r)), sh: shortBy.get(key(r)) });
  const byPartner = new Map();
  for (const { s, r, sh } of lines.values()) {
    const x = s || r || sh;
    const k = String(x._id.b);
    if (!byPartner.has(k)) byPartner.set(k, { bills: new Set(), children: [] });
    const g = byPartner.get(k);
    (s?.bills || []).forEach((id) => g.bills.add(String(id)));
    const p = info.get(String(x._id.p));
    const value = s?.value || 0;
    const returned = Math.round(r?.value || 0);
    const short = Math.round(sh?.value || 0);
    g.children.push({
      id: String(x._id.p), name: x.name, brand: p?.brand || '', bills: s?.bills.length || 0, qty: s?.qty || 0, value: Math.round(value), tax: s?.tax || 0,
      transit: s?.transit || 0, returnedQty: r?.qty || 0, returned, shortQty: sh?.qty || 0, short, net: Math.round(value) - returned - short,
    });
  }
  const keys = ['qty', 'value', 'tax', 'transit', 'returnedQty', 'returned', 'shortQty', 'short', 'net'];
  const groups = [...byPartner.entries()].map(([k, g]) => ({ head: { id: k, name: nameOf(pBy.get(k)), bills: g.bills.size }, children: g.children.sort((a, c) => c.value - a.value) })).sort((a, c) => sum(c.children, 'net') - sum(a.children, 'net'));
  const flat = groups.flatMap((g) => g.children);
  const bills = new Set(sold.flatMap((r) => r.bills.map(String)));
  const totals = { bills: bills.size, ...totalsOf(flat, keys) };
  const shorts = totals.shortQty > 0;
  const columns = [T('name', `${KIND[kind]} / product`), T('brand', 'Brand'), N('bills', 'Bills'), N('qty', 'Units'), M('value', 'Value before GST'), M('tax', 'GST'), N('transit', 'On the way'), N('returnedQty', 'Units returned'), M('returned', 'Returns before GST'), ...(shorts ? SHORT_COLUMNS : []), M('net', 'Net value')];
  return {
    columns, rows: grouped(groups, keys), totals, scope: await scopeWords(ctx, q, { partner }),
    cards: [
      { label: `${KIND[kind]}s bought`, value: groups.filter((g) => g.head.bills).length, type: 'num' },
      { label: 'Units', value: totals.qty, type: 'num' }, { label: 'Value before GST', value: totals.value, type: 'money' }, { label: 'Returns before GST', value: totals.returned, type: 'money' },
      ...(shorts ? [{ label: 'Shortages credited before GST', value: totals.short, type: 'money' }] : []),
    ],
    notes: `A sale counts from its dispatch (a packed sale is only kept aside); “on the way” is dispatched and not yet received. Returns are those accepted in the period, at the price they were sold at.${shorts ? ` ${SHORT_NOTE('the company')}` : ''}`,
  };
}

async function distributorDealer(ctx, b, q, ids) {
  const partner = await partnerOf(ctx, q.partnerId);
  const match = { tenantId: oid(ctx.tenantId), sellerId: { $ne: null }, date: range(b) };
  if (partner?.kind === 'distributor') match.sellerId = partner._id;
  if (partner?.kind === 'dealer') match.buyerId = partner._id;
  const rmatch = { tenantId: oid(ctx.tenantId), sellerId: match.sellerId, ...(match.buyerId ? { buyerId: match.buyerId } : {}), ...CREDITED, decidedAt: range(b) };
  const [sold, back] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { ...match, state: { $in: SOLD } } },
      { $unwind: '$lines' },
      ...linesIn(ids),
      {
        $group: {
          _id: { s: '$sellerId', b: '$buyerId' }, qty: { $sum: '$lines.qty' }, value: { $sum: lineValue }, tax: { $sum: { $ifNull: ['$lines.tax', 0] } }, bills: { $addToSet: '$_id' },
          transit: { $sum: { $cond: [{ $eq: ['$state', 'dispatched'] }, '$lines.qty', 0] } },
        },
      },
    ]),
    ReturnNote.aggregate([{ $match: rmatch }, ...creditedLines, { $unwind: '$lines' }, ...linesIn(ids), { $group: { _id: { s: '$sellerId', b: '$buyerId', short: IS_SHORT }, qty: { $sum: '$lines.qty' }, value: { $sum: returnValue } } }]),
  ]);
  const names = await asNames(ctx, [...sold, ...back].flatMap((r) => [r._id.s, r._id.b]));
  const key = (r) => `${r._id.s}:${r._id.b}`;
  const { backBy, shortBy } = splitBack(back, key);
  const pairs = new Map(sold.map((r) => [key(r), { s: r, r: backBy.get(key(r)), sh: shortBy.get(key(r)) }]));
  for (const r of back) if (!pairs.has(key(r))) pairs.set(key(r), { s: null, r: backBy.get(key(r)), sh: shortBy.get(key(r)) });
  const byDist = new Map();
  for (const { s, r, sh } of pairs.values()) {
    const x = s || r || sh;
    const k = String(x._id.s);
    if (!byDist.has(k)) byDist.set(k, { bills: new Set(), children: [] });
    const g = byDist.get(k);
    (s?.bills || []).forEach((id) => g.bills.add(String(id)));
    const value = Math.round(s?.value || 0);
    const returned = Math.round(r?.value || 0);
    const short = Math.round(sh?.value || 0);
    g.children.push({ id: String(x._id.b), name: nameOf(names.get(String(x._id.b))), bills: s?.bills.length || 0, qty: s?.qty || 0, value, tax: s?.tax || 0, transit: s?.transit || 0, returnedQty: r?.qty || 0, returned, shortQty: sh?.qty || 0, short, net: value - returned - short });
  }
  const keys = ['qty', 'value', 'tax', 'transit', 'returnedQty', 'returned', 'shortQty', 'short', 'net'];
  const groups = [...byDist.entries()].map(([k, g]) => ({ head: { id: k, name: nameOf(names.get(k)), bills: g.bills.size }, children: g.children.sort((a, c) => c.net - a.net) })).sort((a, c) => sum(c.children, 'net') - sum(a.children, 'net'));
  const flat = groups.flatMap((g) => g.children);
  const bills = new Set(sold.flatMap((r) => r.bills.map(String)));
  const totals = { bills: bills.size, ...totalsOf(flat, keys) };
  const shorts = totals.shortQty > 0;
  const columns = [T('name', 'Distributor / dealer'), N('bills', 'Bills'), N('qty', 'Units'), M('value', 'Value before GST'), M('tax', 'GST'), N('transit', 'On the way'), N('returnedQty', 'Units returned'), M('returned', 'Returns before GST'), ...(shorts ? SHORT_COLUMNS : []), M('net', 'Net value')];
  return {
    columns, rows: grouped(groups, keys), totals, scope: await scopeWords(ctx, q, { partner }),
    cards: [{ label: 'Distributors selling', value: groups.length, type: 'num' }, { label: 'Dealers buying', value: flat.filter((r) => r.bills).length, type: 'num' }, { label: 'Units', value: totals.qty, type: 'num' }, { label: 'Value before GST', value: totals.value, type: 'money' }],
    notes: `Distributors’ invoices to their dealers, as recorded in MangoFlo, from their dispatch. Returns are those accepted in the period.${shorts ? ` ${SHORT_NOTE('the distributor')}` : ''}`,
  };
}
const asNames = (ctx, ids) => partnerNamesWithCode(ctx, ids);
async function partnerNamesWithCode(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  return byId(await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: list.map(oid) } }).select('name code kind customerId').lean());
}

/** The dealers a report is held to: one dealer, a distributor's dealers (now or before), or every dealer (null). */
async function dealersOf(ctx, partner) {
  if (!partner) return null;
  if (partner.kind === 'dealer') return [partner._id];
  const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId: partner._id }).select('dealerId').lean();
  return links.map((l) => l.dealerId);
}

async function endCustomer(ctx, b, q, ids) {
  const partner = await partnerOf(ctx, q.partnerId);
  const dealers = await dealersOf(ctx, partner);
  const rows = await RetailSale.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), date: range(b), ...(dealers ? { dealerId: { $in: dealers } } : {}) } },
    { $unwind: '$lines' },
    ...linesIn(ids),
    {
      $group: {
        _id: { d: '$dealerId', p: '$lines.productId' }, name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, value: { $sum: lineValue },
        total: { $sum: { $ifNull: ['$lines.total', 0] } }, bills: { $addToSet: '$_id' }, customers: { $addToSet: { $ifNull: ['$customer.phone', '$customer.name'] } },
      },
    },
  ]);
  const [names, info] = await Promise.all([asNames(ctx, rows.map((r) => r._id.d)), productInfo(ctx, rows.map((r) => r._id.p))]);
  const byDealer = new Map();
  for (const r of rows) {
    const k = String(r._id.d);
    if (!byDealer.has(k)) byDealer.set(k, { bills: new Set(), customers: new Set(), children: [] });
    const g = byDealer.get(k);
    r.bills.forEach((x) => g.bills.add(String(x)));
    r.customers.filter(Boolean).forEach((x) => g.customers.add(String(x)));
    g.children.push({ id: String(r._id.p), name: r.name, brand: info.get(String(r._id.p))?.brand || '', bills: r.bills.length, customers: r.customers.filter(Boolean).length, qty: r.qty, value: Math.round(r.value), total: r.total });
  }
  const columns = [T('name', 'Dealer / product'), T('brand', 'Brand'), N('bills', 'Bills'), N('customers', 'Customers'), N('qty', 'Units'), M('value', 'Value before GST'), M('total', 'With GST')];
  const keys = ['qty', 'value', 'total'];
  const groups = [...byDealer.entries()].map(([k, g]) => ({ head: { id: k, name: nameOf(names.get(k)), bills: g.bills.size, customers: g.customers.size }, children: g.children.sort((a, c) => c.value - a.value) })).sort((a, c) => sum(c.children, 'value') - sum(a.children, 'value'));
  const flat = groups.flatMap((g) => g.children);
  const bills = new Set(rows.flatMap((r) => r.bills.map(String)));
  const customers = new Set(rows.flatMap((r) => r.customers.filter(Boolean).map((c) => `${String(r._id.d)}:${c}`)));
  const totals = { bills: bills.size, customers: customers.size, ...totalsOf(flat, keys) };
  return {
    columns, rows: grouped(groups, keys), totals, scope: await scopeWords(ctx, q, { partner }),
    cards: [{ label: 'Dealers selling', value: groups.length, type: 'num' }, { label: 'Retail bills', value: bills.size, type: 'num' }, { label: 'Units', value: totals.qty, type: 'num' }, { label: 'Value before GST', value: totals.value, type: 'money' }],
    notes: `Dealers’ retail bills to end customers, as billed in their portals.${partner?.kind === 'distributor' ? ' For a distributor: the dealers it supplies or supplied, whoever sold them the goods.' : ''} A customer is counted by phone number (by name without one), once for each dealer.`,
  };
}

// ------------------------------------------------------------------------------------------------
// Stock

const EVENT = {
  sent: 'Sent', received: 'Received', sold: 'Sold to a customer', returned: 'Returned', warranty_started: 'Warranty started', warranty_auto: 'Warranty started (grace ended)',
  claim: 'Warranty claim', claim_closed: 'Claim closed', replaced: 'Replaced', purchased: 'Bought from the vendor', inspected: 'Inspected', quarantined: 'Quarantined',
  vendor_claim: 'Vendor claim', returned_to_vendor: 'Returned to the vendor',
  missing: 'Did not arrive (reported short)', written_off: 'Written off (shortage credited)',
  found: 'Found in a stock audit', lost: 'Not found in a stock audit',
};
const UNIT = { in_transit: 'On the way', in_stock: 'In stock', sold: 'Sold', with_service: 'With service', replaced: 'Replaced', returned: 'Returned', inspection: 'Under inspection', quarantined: 'Quarantined', vendor_returned: 'Returned to the vendor', missing: 'Missing' };
const MOVES_MAX = 3000;

async function serialMovement(ctx, b, q, ids) {
  const partner = await partnerOf(ctx, q.partnerId);
  const f = { tenantId: ctx.tenantId, at: range(b) };
  if (partner) f.$or = [{ partnerId: partner._id }, { otherId: partner._id }];
  if (q.serial) f.serial = { $regex: escapeRegex(q.serial.trim().toUpperCase()) };
  if (ids) {
    const units = await SerialUnit.find({ tenantId: ctx.tenantId, productId: { $in: ids } }).select('_id').limit(50000).lean();
    f.unitId = { $in: units.map((u) => u._id) };
  }
  const events = await SerialEvent.find(f).sort({ at: -1, _id: -1 }).limit(MOVES_MAX + 1).lean();
  const cut = events.length > MOVES_MAX;
  const list = events.slice(0, MOVES_MAX);
  const [units, names] = await Promise.all([
    SerialUnit.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(list.map((e) => String(e.unitId)))].map(oid) } }).select('name status ownerId').lean(),
    asNames(ctx, list.flatMap((e) => [e.partnerId, e.otherId])),
  ]);
  const uBy = byId(units);
  const company = ctx.tenantName || 'The company';
  const who = (id) => (id ? nameOf(names.get(String(id))) : company);
  const columns = [D('date', 'Date'), T('serial', 'Serial number'), T('name', 'Product'), T('event', 'Event'), T('party', 'By'), T('other', 'Other side'), T('ref', 'Reference'), T('status', 'Status now')];
  const rows = list.map((e) => {
    const u = uBy.get(String(e.unitId));
    return {
      id: String(e._id), date: ymd(e.at), serial: e.serial, name: u?.name || '—', event: EVENT[e.kind] || e.kind, party: who(e.partnerId),
      other: e.otherId || ['sent', 'received', 'returned', 'missing', 'written_off'].includes(e.kind) ? who(e.otherId) : '', ref: e.ref?.number || '', status: UNIT[u?.status] || '',
    };
  });
  const count = (k) => list.filter((e) => e.kind === k).length;
  return {
    columns, rows, totals: null, scope: await scopeWords(ctx, q, { partner }),
    cards: [{ label: 'Events', value: list.length, type: 'num' }, { label: 'Serial numbers', value: new Set(list.map((e) => e.serial)).size, type: 'num' }, { label: 'Sent', value: count('sent'), type: 'num' }, { label: 'Sold to customers', value: count('sold'), type: 'num' }],
    notes: `Each serial number’s events in the period, newest first: bought, inspected, sent, received (or reported missing at the receipt, then written off or delivered), sold, returned, claimed and replaced, and the company’s stock audits finding a unit or not.${cut ? ` Only the latest ${MOVES_MAX} are shown: choose a shorter period, a product or a partner.` : ''} Moves between the company’s own warehouses are on the Warehouses page.`,
  };
}

async function channelInventory(ctx, b, q, ids) {
  const partner = await partnerOf(ctx, q.partnerId);
  const t = { tenantId: ctx.tenantId };
  if (partner) {
    const [bal, serials] = await Promise.all([
      StockBalance.find({ ...t, partnerId: partner._id, ...(ids ? { productId: { $in: ids } } : {}) }).lean(),
      SerialUnit.aggregate([{ $match: { tenantId: oid(ctx.tenantId), ownerId: partner._id, status: 'in_stock', ...(ids ? { productId: { $in: ids } } : {}) } }, { $group: { _id: '$productId', n: { $sum: 1 } } }]),
    ]);
    const info = await productInfo(ctx, bal.map((r) => r.productId));
    const sBy = byId(serials);
    const rows = bal.filter((r) => r.onHand || r.reserved || r.incoming).map((r) => {
      const p = info.get(String(r.productId));
      return { id: String(r.productId), name: p?.name || r.name, brand: p?.brand || '', onHand: r.onHand, reserved: r.reserved, available: r.onHand - r.reserved, incoming: r.incoming, serials: sBy.get(String(r.productId))?.n || 0, low: r.lowAt && r.onHand - r.reserved <= r.lowAt ? 'Low' : '' };
    }).sort((a, c) => c.onHand - a.onHand || a.name.localeCompare(c.name));
    const keys = ['onHand', 'reserved', 'available', 'incoming', 'serials'];
    const totals = totalsOf(rows, keys);
    return {
      columns: [T('name', 'Product'), T('brand', 'Brand'), N('onHand', 'On hand'), N('reserved', 'Kept for packed sales'), N('available', 'Available'), N('incoming', 'On the way to it'), N('serials', 'Serial numbers in stock'), T('low', 'Low stock')],
      rows, totals, scope: await scopeWords(ctx, q, { partner }),
      cards: [{ label: 'Products held', value: rows.filter((r) => r.onHand > 0).length, type: 'num' }, { label: 'Units on hand', value: totals.onHand, type: 'num' }, { label: 'On the way', value: totals.incoming, type: 'num' }],
      notes: `${nameOf(partner)}’s stock now, as kept in MangoFlo. “Low” is below the level the partner set.`,
    };
  }
  const [products, held, kinds] = await Promise.all([
    Product.find({ ...t, kind: { $ne: 'service' }, ...(ids ? { _id: { $in: ids } } : {}) }).select('name brand category stock purchasePrice').lean(),
    StockBalance.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), ...(ids ? { productId: { $in: ids } } : {}) } },
      { $group: { _id: { p: '$productId', w: '$partnerId' }, onHand: { $sum: '$onHand' }, incoming: { $sum: '$incoming' } } },
    ]),
    TradePartner.find({ ...t, kind: { $in: NETWORK } }).select('kind').lean(),
  ]);
  const kindOf = new Map(kinds.map((k) => [String(k._id), k.kind]));
  const at = new Map();
  for (const h of held) {
    const k = String(h._id.p);
    if (!at.has(k)) at.set(k, { distributor: 0, dealer: 0, incoming: 0, holders: 0 });
    const x = at.get(k);
    const kind = kindOf.get(String(h._id.w));
    if (kind) x[kind] += h.onHand;
    x.incoming += h.incoming;
    if (h.onHand > 0) x.holders += 1;
  }
  const rows = products.map((p) => {
    const x = at.get(String(p._id)) || { distributor: 0, dealer: 0, incoming: 0, holders: 0 };
    const company = p.stock || 0;
    const total = company + x.distributor + x.dealer + x.incoming;
    return { id: String(p._id), name: p.name, brand: p.brand || '', company, distributor: x.distributor, dealer: x.dealer, incoming: x.incoming, total, holders: x.holders, value: Math.round(total * (p.purchasePrice || 0)) };
  }).filter((r) => r.company || r.distributor || r.dealer || r.incoming).sort((a, c) => c.total - a.total || a.name.localeCompare(c.name));
  const keys = ['company', 'distributor', 'dealer', 'incoming', 'total', 'value'];
  const totals = totalsOf(rows, keys);
  return {
    columns: [T('name', 'Product'), T('brand', 'Brand'), N('company', 'With the company'), N('distributor', 'At distributors'), N('dealer', 'At dealers'), N('incoming', 'On the way to partners'), N('total', 'In the channel'), N('holders', 'Partners holding'), M('value', 'Value at purchase price')],
    rows, totals, scope: await scopeWords(ctx, q),
    cards: [{ label: 'With the company', value: totals.company, type: 'num' }, { label: 'At distributors', value: totals.distributor, type: 'num' }, { label: 'At dealers', value: totals.dealer, type: 'num' }, { label: 'On the way', value: totals.incoming, type: 'num' }],
    notes: 'Stock now, at every level: the company’s (all its warehouses), each partner’s on hand (with what it keeps for packed sales) and what is on its way to partners. Valued at the company’s purchase price today.',
  };
}

const AGE = [{ key: 'a30', upTo: 30, label: '0–30 days' }, { key: 'a60', upTo: 60, label: '31–60 days' }, { key: 'a90', upTo: 90, label: '61–90 days' }, { key: 'a180', upTo: 180, label: '91–180 days' }, { key: 'older', upTo: Infinity, label: 'Over 180 days' }];

async function stockAging(ctx, b, q, ids) {
  const products = await Product.find({ tenantId: ctx.tenantId, kind: { $ne: 'service' }, stock: { $gt: 0 }, ...(ids ? { _id: { $in: ids } } : {}) }).select('name brand stock purchasePrice').lean();
  const pids = products.map((p) => p._id);
  const [ins, sales] = pids.length ? await Promise.all([
    StockMove.aggregate([{ $match: { tenantId: oid(ctx.tenantId), productId: { $in: pids }, qty: { $gt: 0 } } }, { $sort: { at: -1 } }, { $group: { _id: '$productId', moves: { $push: { at: '$at', qty: '$qty' } } } }]),
    StockMove.aggregate([{ $match: { tenantId: oid(ctx.tenantId), productId: { $in: pids }, kind: 'sale' } }, { $group: { _id: '$productId', at: { $max: '$at' } } }]),
  ]) : [[], []];
  const inBy = byId(ins);
  const soldBy = byId(sales);
  const now = Date.now();
  const rows = products.map((p) => {
    const r = { id: String(p._id), name: p.name, brand: p.brand || '', stock: p.stock, ...Object.fromEntries(AGE.map((a) => [a.key, 0])), oldest: 0, lastSold: ymd(soldBy.get(String(p._id))?.at), value: Math.round(p.stock * (p.purchasePrice || 0)) };
    // First in, first out: what is left is what came in last.
    let left = p.stock;
    for (const m of inBy.get(String(p._id))?.moves || []) {
      if (left <= 0) break;
      const take = Math.min(left, m.qty);
      const age = daysSince(m.at, now);
      r[AGE.find((a) => age <= a.upTo).key] += take;
      r.oldest = Math.max(r.oldest, age);
      left -= take;
    }
    if (left > 0) r.older += left; // stock older than its recorded moves
    r.slow = r.a90 + r.a180 + r.older ? 'Slow' : '';
    return r;
  }).sort((a, c) => c.older + c.a180 - (a.older + a.a180) || c.oldest - a.oldest);
  const keys = ['stock', ...AGE.map((a) => a.key), 'value'];
  const totals = totalsOf(rows, keys);
  const slowValue = rows.reduce((a, r) => a + Math.round(((r.a180 + r.older) / (r.stock || 1)) * r.value), 0);
  return {
    columns: [T('name', 'Product'), T('brand', 'Brand'), N('stock', 'In stock'), ...AGE.map((a) => N(a.key, a.label)), N('oldest', 'Oldest (days)'), D('lastSold', 'Last sold'), M('value', 'Value at purchase price')],
    rows, totals, scope: await scopeWords(ctx, q),
    cards: [{ label: 'Units in stock', value: totals.stock, type: 'num' }, { label: 'Over 90 days', value: totals.a180 + totals.older, type: 'num' }, { label: 'Over 90 days at cost', value: slowValue, type: 'money' }],
    notes: 'The company’s own stock now, aged first in, first out: what is in stock is taken to be what came in last (purchases, returns, adjustments). Partners’ stock is in Channel inventory.',
  };
}

// ------------------------------------------------------------------------------------------------
// Money

const CREDIT_KIND = { company: 'The company’s credit to its partners', network: 'Distributors’ credit to their dealers', vendor: 'Vendors’ credit to the company' };
const creditState = (r) => (r.over ? 'Over the limit' : r.near ? 'Near the limit' : r.limit ? 'Within the limit' : 'No limit');

async function credit(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  let { items } = await creditAccounts(ctx, { limit: 100000 });
  if (partner) items = items.filter((r) => r.party.id === String(partner._id) || r.provider.id === String(partner._id));
  const columns = [T('party', 'Given to'), T('provider', 'Given by'), N('days', 'Days'), M('limit', 'Limit'), M('used', 'Used'), M('available', 'Available'), P('usedPct', 'Used'), M('overdue', 'Overdue'), T('state', 'State')];
  const rows = [];
  const cards = [];
  for (const kind of ['company', 'network', 'vendor']) {
    const list = items.filter((r) => r.kind === kind);
    if (!list.length) continue;
    rows.push(section(columns, CREDIT_KIND[kind]));
    for (const r of list) {
      rows.push({
        id: r.key, party: r.party.code ? `${r.party.name} (${r.party.code})` : r.party.name, provider: r.provider.name, days: r.days, limit: r.limit, used: r.used,
        available: r.available, usedPct: r.usedPct, overdue: r.overdue.amount, state: creditState(r), muted: r.active === false,
      });
    }
    rows.push({ party: 'Subtotal', ...totalsOf(list, ['limit', 'used']), overdue: list.reduce((a, r) => a + r.overdue.amount, 0), state: `${list.filter((r) => r.over).length} over the limit`, bold: true });
    if (kind !== 'vendor') cards.push({ label: kind === 'company' ? 'Company credit used' : 'Distributors’ credit used', value: sum(list, 'used'), type: 'money' });
  }
  cards.push({ label: 'Accounts over the limit', value: items.filter((r) => r.over).length, type: 'num' });
  return {
    columns, rows, totals: null, scope: await scopeWords(ctx, q, { partner }), cards,
    notes: 'Credit now, worst first: used is what is owed now (and kept for packed sales); a limit of 0 is no limit. Vendors’ credit is shown to those who may see vendors.',
  };
}

const AGING_COLS = [N('bills', 'Bills'), M('notDue', 'Not due'), M('d1_30', '1–30 days'), M('d31_60', '31–60 days'), M('d61_90', '61–90 days'), M('d90', '90+ days'), M('total', 'Outstanding'), N('oldestDays', 'Oldest overdue (days)')];
const agingRow = (r) => ({ bills: r.bills, ...r.buckets, total: r.total, oldestDays: r.oldestDays || 0 });
const AGING_KEYS = ['bills', 'notDue', 'd1_30', 'd31_60', 'd61_90', 'd90', 'total'];

async function payables(ctx, b, q) {
  const vendor = await vendorOf(ctx, q.vendorId);
  let { items } = await aging(ctx, { side: 'payable', limit: 100000 });
  if (vendor) items = items.filter((r) => r.vendorId === String(vendor._id));
  const rows = items.map((r) => ({ id: r.vendorId, ...(r.open !== false && can(ctx, 'billing.view') ? { link: `/billing/ledger/vendor/${r.vendorId}` } : {}), name: r.name, ...agingRow(r), balance: r.balance }));
  const totals = totalsOf(rows, [...AGING_KEYS, 'balance']);
  return {
    columns: [T('name', 'Vendor'), ...AGING_COLS, M('balance', 'Ledger balance')], rows, totals, scope: await scopeWords(ctx, q, { vendor }),
    cards: [{ label: 'Owed to vendors', value: totals.total, type: 'money' }, { label: 'Overdue', value: totals.total - totals.notDue, type: 'money' }, { label: 'Vendors', value: rows.length, type: 'num' }],
    notes: 'Unpaid purchase bills by vendor, by how long they are past their due date, most overdue first. The ledger balance also counts advances and opening balances.',
  };
}

async function receivables(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: NETWORK }, customerId: { $ne: null } }).select('name code kind customerId').lean();
  const byCustomer = new Map(partners.map((p) => [String(p.customerId), p]));
  const [company, network] = await Promise.all([aging(ctx, { side: 'receivable', limit: 100000 }, { extras: false }), aging(ctx, { side: 'network', limit: 100000 }, { extras: false })]);
  let own = company.items.filter((r) => byCustomer.has(r.customerId));
  let net = network.items;
  if (partner) {
    const pid = String(partner._id);
    own = own.filter((r) => byCustomer.get(r.customerId)._id.toString() === pid);
    net = net.filter((r) => r.provider?.id === pid || r.key.endsWith(`:${pid}`));
  }
  const columns = [T('name', 'Owed by'), T('to', 'Owed to'), ...AGING_COLS];
  const rows = [];
  const company2 = ctx.tenantName || 'The company';
  if (own.length) {
    rows.push(section(columns, 'Owed to the company by its partners'));
    for (const r of own) rows.push({ id: r.customerId, ...(r.open === false ? {} : { link: `/billing/ledger/customer/${r.customerId}` }), name: nameOf(byCustomer.get(r.customerId)), to: company2, ...agingRow(r) });
    rows.push({ name: 'Subtotal', ...totalsOf(own.map(agingRow), AGING_KEYS), bold: true });
  }
  if (net.length) {
    rows.push(section(columns, 'Owed to distributors by their dealers'));
    for (const r of net) rows.push({ id: r.key, name: r.name, to: r.provider?.name || '—', ...agingRow(r) });
    rows.push({ name: 'Subtotal', ...totalsOf(net.map(agingRow), AGING_KEYS), bold: true });
  }
  const ownT = totalsOf(own.map(agingRow), AGING_KEYS);
  const netT = totalsOf(net.map(agingRow), AGING_KEYS);
  return {
    columns, rows, totals: null, scope: await scopeWords(ctx, q, { partner }),
    cards: [{ label: 'Owed to the company', value: ownT.total, type: 'money' }, { label: 'Of it overdue', value: ownT.total - ownT.notDue, type: 'money' }, { label: 'Owed to distributors', value: netT.total, type: 'money' }, { label: 'Of it overdue', value: netT.total - netT.notDue, type: 'money' }],
    notes: 'Unpaid bills now by how long they are past their due date: the company’s invoices to its distributors and dealers, and distributors’ sales to their dealers. Other customers are in Finance › Aging.',
  };
}

async function profitability(ctx, b, q, ids) {
  const partner = await partnerOf(ctx, q.partnerId);
  const partners = partner ? (partner.customerId ? [partner] : []) : await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: NETWORK }, customerId: { $ne: null } }).select('name code kind customerId').lean();
  const byCustomer = new Map(partners.map((p) => [String(p.customerId), p]));
  const rows = await BillingDoc.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), deletedAt: null, ...branchMatch(), customerId: { $in: partners.map((p) => p.customerId) }, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: range(b) } },
    { $unwind: '$items' },
    ...linesIn(ids, 'items'),
    {
      $group: {
        _id: { c: '$customerId', p: { $ifNull: ['$items.productId', '$items.name'] } },
        productId: { $first: '$items.productId' }, name: { $first: '$items.name' },
        qty: { $sum: { $multiply: ['$items.qty', SIGN] } }, sales: { $sum: { $multiply: [{ $ifNull: ['$items.taxable', 0] }, SIGN] } },
        cost: { $sum: { $multiply: ['$items.qty', { $ifNull: ['$items.costPrice', 0] }, SIGN] } },
        qtyNoCost: { $sum: { $cond: [{ $and: [{ $ne: ['$items.productId', null] }, { $not: [{ $gt: ['$items.costPrice', 0] }] }] }, { $multiply: ['$items.qty', SIGN] }, 0] } },
      },
    },
  ]);
  const info = await productInfo(ctx, rows.map((r) => r.productId));
  for (const r of rows) if (r.qtyNoCost) r.cost += Math.round(r.qtyNoCost * (info.get(String(r.productId))?.purchasePrice || 0));
  const line = (x) => ({ ...x, profit: x.sales - x.cost, margin: pct(x.sales - x.cost, x.sales) });
  const add = (m, k, seed, r) => {
    if (!m.has(k)) m.set(k, { ...seed, qty: 0, sales: 0, cost: 0 });
    const x = m.get(k);
    x.qty += r.qty; x.sales += r.sales; x.cost += r.cost;
  };
  const byKind = new Map();
  const byPartner = new Map();
  const byProduct = new Map();
  for (const r of rows) {
    const p = byCustomer.get(String(r._id.c));
    if (!p) continue;
    add(byKind, p.kind, { name: p.kind === 'distributor' ? 'Sales to distributors' : 'Direct sales to dealers' }, r);
    add(byPartner, String(p._id), { id: String(p._id), name: nameOf(p), kind: p.kind }, r);
    add(byProduct, String(r._id.p), { id: r.productId ? String(r.productId) : undefined, name: r.name, brand: info.get(String(r.productId))?.brand || '' }, r);
  }
  const columns = [T('name', 'Channel / partner'), N('qty', 'Units'), M('sales', 'Sales before GST'), M('cost', 'Cost'), M('profit', 'Gross profit'), P('margin', 'Margin')];
  const out = [];
  for (const kind of NETWORK) {
    const k = byKind.get(kind);
    if (!k) continue;
    out.push({ ...line(k), bold: true });
    for (const p of [...byPartner.values()].filter((x) => x.kind === kind).sort((a, c) => c.sales - c.cost - (a.sales - a.cost))) out.push({ ...line(p), indent: true });
  }
  const all = [...byKind.values()];
  const tot = line({ qty: sum(all, 'qty'), sales: sum(all, 'sales'), cost: sum(all, 'cost') });
  const products = [...byProduct.values()].map(line).sort((a, c) => c.profit - a.profit);
  return {
    columns, rows: out, totals: { qty: tot.qty, sales: tot.sales, cost: tot.cost, profit: tot.profit, margin: tot.margin }, scope: await scopeWords(ctx, q, { partner }),
    more: [{
      title: 'By product',
      columns: [T('name', 'Product'), T('brand', 'Brand'), N('qty', 'Units'), M('sales', 'Sales before GST'), M('cost', 'Cost'), M('profit', 'Gross profit'), P('margin', 'Margin')],
      rows: products, totals: { qty: tot.qty, sales: tot.sales, cost: tot.cost, profit: tot.profit, margin: tot.margin },
    }],
    cards: [{ label: 'Sales before GST', value: tot.sales, type: 'money' }, { label: 'Cost', value: tot.cost, type: 'money' }, { label: 'Gross profit', value: tot.profit, type: 'money' }, { label: 'Margin', value: tot.margin, type: 'pct' }],
    notes: 'The company’s invoices less its credit notes to its distributors and dealers in the period. Cost is the purchase price kept on each line when it was billed (the product’s purchase price today where none was). What partners make on their own sales is not known to MangoFlo.',
  };
}

// ------------------------------------------------------------------------------------------------
// Problems

const CLAIM_STATE = { open: 'Open', acknowledged: 'Acknowledged by the vendor', disputed: 'Disputed by the vendor', settled: 'Settled', cancelled: 'Cancelled' };
const OPEN_CLAIM = ['open', 'acknowledged', 'disputed'];

async function warehouseNames(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  return byId(list.length ? await Warehouse.find({ tenantId: ctx.tenantId, _id: { $in: list.map(oid) } }).select('name code').lean() : []);
}

// A shortage a distributor or dealer reported when receiving a sale (J3), as its seller decided it.
const SHORT_STATE = { requested: 'Waiting for the seller', accepted: 'Credited, written off', declined: 'Said delivered: in stock' };

/** "a", "a and b", "a, b and c". */
const inWords = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

async function missing(ctx, b, q, ids) {
  const t = { tenantId: ctx.tenantId };
  const ok = lineOk(ids);
  const vendors = can(ctx, 'purchases.view');
  // Partners' shortages are their purchases from the company or a distributor: shown with billing.view.
  const network = can(ctx, 'billing.view');
  const [transfers, audits, claims, shortages] = await Promise.all([
    StoreTransfer.find({ ...t, state: { $in: ['short', 'received', 'closed'] }, receivedAt: range(b), ...hasLine(ids) }).sort({ receivedAt: 1 }).lean(),
    StockAudit.find({ ...t, state: 'approved', decidedAt: range(b), ...hasLine(ids) }).sort({ decidedAt: 1 }).lean(),
    vendors ? VendorClaim.find({ ...t, kind: 'shortage', createdAt: range(b), ...hasLine(ids) }).sort({ createdAt: 1 }).lean() : [],
    network ? ReturnNote.find({ ...t, kind: 'shortage', createdAt: range(b), ...hasLine(ids) }).sort({ createdAt: 1 }).lean() : [],
  ]);
  const [wh, vendorRows, names, sales] = await Promise.all([
    warehouseNames(ctx, [...transfers.flatMap((x) => [x.fromId, x.toId]), ...audits.map((a) => a.warehouseId)]),
    claims.length ? Vendor.find({ ...t, _id: { $in: [...new Set(claims.map((c) => String(c.vendorId)))].map(oid) } }).setOptions({ withDeleted: true }).select('name').lean() : [],
    asNames(ctx, shortages.flatMap((n) => [n.sellerId, n.buyerId])),
    shortages.length ? TradeTransfer.find({ ...t, _id: { $in: shortages.map((n) => n.transferId) } }).select('number').lean() : [],
  ]);
  const vName = byId(vendorRows);
  const saleNo = byId(sales);
  const company = ctx.tenantName || 'The company';
  const who = (id) => (id ? nameOf(names.get(String(id))) : company);
  const rows = [];
  for (const x of transfers) {
    for (const l of x.lines.filter(ok)) {
      const short = l.qty - (l.received || 0);
      if (short <= 0) continue;
      const pending = Math.max(0, short - (l.found || 0) - (l.writtenOff || 0));
      rows.push({
        id: `${x._id}:${l.productId}`, link: '/warehouses?tab=transfers', date: ymd(x.receivedAt), source: `Transfer ${wh.get(String(x.fromId))?.name || '—'} → ${wh.get(String(x.toId))?.name || '—'}`, ref: x.number,
        name: l.name, short, resolved: l.found || 0, writtenOff: l.writtenOff || 0, pending, state: pending ? 'Pending' : 'Resolved',
      });
    }
  }
  for (const a of audits) {
    for (const l of a.lines.filter(ok)) {
      if (l.counted == null || l.counted >= l.expected) continue;
      const short = l.expected - l.counted;
      rows.push({ id: `${a._id}:${l.productId}`, link: '/warehouses?tab=audits', date: ymd(a.decidedAt), source: `Stock audit, ${wh.get(String(a.warehouseId))?.name || '—'}`, ref: a.number, name: l.name, short, resolved: 0, writtenOff: short, pending: 0, state: 'Written off on approval' });
    }
  }
  for (const c of claims) {
    for (const l of c.lines.filter(ok)) {
      const replaced = l.replaced || 0;
      const open = OPEN_CLAIM.includes(c.state);
      const pending = open ? Math.max(0, l.qty - replaced) : 0;
      rows.push({
        id: `${c._id}:${l.productId}`, link: can(ctx, 'billing.view') ? `/billing?tab=buying&claim=${c._id}` : undefined, date: ymd(c.createdAt), source: `Short from ${vName.get(String(c.vendorId))?.name || 'a vendor'}`, ref: c.number,
        name: l.name, short: l.qty, resolved: replaced, writtenOff: !open && c.settledBy !== 'replacement' ? Math.max(0, l.qty - replaced) : 0, pending, state: CLAIM_STATE[c.state] || c.state,
      });
    }
  }
  // Reported when the sale was received: waiting for the seller, credited (written off) or said delivered.
  // A unit a stock audit found in the company's stock before the note was decided (foundSerials) is
  // credited but not lost: found, not written off.
  for (const n of shortages) {
    const sale = saleNo.get(String(n.transferId))?.number;
    const foundSet = new Set(n.foundSerials || []);
    n.lines.forEach((l, i) => {
      if (!ok(l)) return;
      const found = (l.serials || []).filter((s) => foundSet.has(s)).length;
      let state = SHORT_STATE[n.state] || n.state;
      if (found && n.state === 'accepted') state = found >= l.qty ? 'Credited, found in the company’s stock' : `Credited: ${found} found in the company’s stock, ${l.qty - found} written off`;
      if (found && n.state === 'declined') state = `Said delivered: in stock; ${found} found in the company’s stock, credited`;
      rows.push({
        id: `${n._id}:${i}`, ...(n.sellerId ? {} : { link: '/partners?view=returns' }), date: ymd(n.createdAt),
        source: `Delivery ${who(n.sellerId)} → ${who(n.buyerId)}`, ref: sale ? `${n.number} · ${sale}` : n.number, name: l.name, short: l.qty,
        resolved: n.state === 'declined' ? l.qty : n.state === 'accepted' ? found : 0, writtenOff: n.state === 'accepted' ? l.qty - found : 0, pending: n.state === 'requested' ? l.qty : 0, state,
      });
    });
  }
  rows.sort((a, c) => a.date.localeCompare(c.date));
  const keys = ['short', 'resolved', 'writtenOff', 'pending'];
  const totals = totalsOf(rows, keys);
  const resolvedLabel = network ? 'Found, delivered or replaced' : 'Found or replaced';
  const where = ['on transfers between warehouses (when received)', 'on approved stock audits'];
  if (vendors) where.push('on vendors’ deliveries (shortage claims)');
  if (network) where.push('on deliveries to distributors and dealers (reported when received: written off once the seller credits them, in stock if it says they were delivered, found if a stock audit counted them in the company’s stock first)');
  const hidden = [!vendors && 'Vendors’ shortages are shown to those who may see purchases.', !network && 'Distributors’ and dealers’ shortages are shown to those who may see billing.'].filter(Boolean);
  return {
    columns: [D('date', 'Date'), T('source', 'Where'), T('ref', 'Reference'), T('name', 'Product'), N('short', 'Short'), N('resolved', resolvedLabel), N('writtenOff', 'Written off or settled'), N('pending', 'Still missing'), T('state', 'State')],
    rows, totals, scope: await scopeWords(ctx, q),
    cards: [{ label: 'Units short', value: totals.short, type: 'num' }, { label: 'Still missing', value: totals.pending, type: 'num' }, { label: resolvedLabel, value: totals.resolved, type: 'num' }],
    notes: [`Shortages found in the period: ${inWords(where)}.`, ...hidden].join(' '),
  };
}

async function damaged(ctx, b, q, ids) {
  const t = { tenantId: ctx.tenantId };
  const ok = lineOk(ids);
  const vendors = can(ctx, 'purchases.view');
  const [units, claims] = await Promise.all([
    SerialUnit.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), 'quality.state': 'damaged', 'quality.at': range(b), ...(ids ? { productId: { $in: ids } } : {}) } },
      { $group: { _id: '$productId', name: { $first: '$name' }, n: { $sum: 1 }, quarantined: { $sum: { $cond: [{ $eq: ['$status', 'quarantined'] }, 1, 0] } }, returned: { $sum: { $cond: [{ $eq: ['$status', 'vendor_returned'] }, 1, 0] } }, last: { $max: '$quality.at' } } },
    ]),
    vendors ? VendorClaim.find({ ...t, kind: 'damage', createdAt: range(b), ...hasLine(ids) }).sort({ createdAt: 1 }).lean() : [],
  ]);
  const vName = byId(claims.length ? await Vendor.find({ ...t, _id: { $in: [...new Set(claims.map((c) => String(c.vendorId)))].map(oid) } }).setOptions({ withDeleted: true }).select('name').lean() : []);
  const columns = [D('date', 'Date'), T('source', 'Where'), T('ref', 'Reference'), T('name', 'Product'), N('qty', 'Damaged'), N('held', 'Held (quarantined)'), N('replaced', 'Replaced'), N('returned', 'Returned to the vendor'), T('state', 'State')];
  const rows = [];
  if (units.length) {
    rows.push(section(columns, 'Found damaged on inspection (serial numbers)'));
    for (const u of units.sort((a, c) => c.n - a.n)) rows.push({ id: String(u._id), date: ymd(u.last), source: 'Goods receipt inspection', ref: '', name: u.name || '—', qty: u.n, held: u.quarantined, replaced: 0, returned: u.returned, state: u.quarantined ? 'Held' : 'Dealt with' });
  }
  if (claims.length) {
    rows.push(section(columns, 'Damage claims to vendors'));
    for (const c of claims) {
      for (const l of c.lines.filter(ok)) {
        rows.push({ id: `${c._id}:${l.productId}`, link: can(ctx, 'billing.view') ? `/billing?tab=buying&claim=${c._id}` : undefined, date: ymd(c.createdAt), source: vName.get(String(c.vendorId))?.name || 'A vendor', ref: c.number, name: l.name, qty: l.qty, held: 0, replaced: l.replaced || 0, returned: l.returned || 0, state: CLAIM_STATE[c.state] || c.state });
      }
    }
  }
  const leaf = rows.filter((r) => !r.section);
  const totals = totalsOf(leaf, ['qty', 'held', 'replaced', 'returned']);
  return {
    columns, rows, totals, scope: await scopeWords(ctx, q),
    cards: [{ label: 'Units damaged', value: totals.qty, type: 'num' }, { label: 'Held now', value: totals.held, type: 'num' }, { label: 'Claims open', value: claims.filter((c) => OPEN_CLAIM.includes(c.state)).length, type: 'num' }],
    notes: `Units found damaged when inspected after a goods receipt in the period${vendors ? ', and damage claims raised to vendors in it (a unit of a claim is counted on the claim too)' : '; vendors’ claims are shown to those who may see purchases'}. Faults after a sale are in the Warranty report.`,
  };
}

const CLAIM = { raised: 'Raised', forwarded: 'Forwarded to the company', accepted: 'Accepted', resolved: 'Resolved', rejected: 'Rejected' };
const OUTCOME = { repaired: 'Repaired', replaced: 'Replaced', rejected: 'Rejected' };

async function warranty(ctx, b, q, ids) {
  const partner = await partnerOf(ctx, q.partnerId);
  const now = new Date();
  const umatch = { tenantId: oid(ctx.tenantId), 'warranty.months': { $gt: 0 }, ...(ids ? { productId: { $in: ids } } : {}), ...(partner ? { $or: [{ ownerId: partner._id }, { trail: partner._id }] } : {}) };
  const cf = { tenantId: ctx.tenantId, createdAt: range(b) };
  if (partner) cf.$or = [{ partnerId: partner._id }, { supplierId: partner._id }];
  if (ids) cf.unitId = { $in: (await SerialUnit.find({ tenantId: ctx.tenantId, productId: { $in: ids } }).select('_id').limit(50000).lean()).map((u) => u._id) };
  const [units, claims] = await Promise.all([
    SerialUnit.aggregate([
      { $match: umatch },
      {
        $group: {
          _id: '$productId', name: { $first: '$name' },
          active: { $sum: { $cond: [{ $and: [{ $ne: [{ $ifNull: ['$warranty.startedAt', null] }, null] }, { $gt: ['$warranty.endsAt', now] }] }, 1, 0] } },
          expired: { $sum: { $cond: [{ $and: [{ $ne: [{ $ifNull: ['$warranty.endsAt', null] }, null] }, { $lte: ['$warranty.endsAt', now] }] }, 1, 0] } },
          waiting: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$warranty.startedAt', null] }, null] }, 1, 0] } },
        },
      },
    ]),
    WarrantyClaim.find(cf).sort({ createdAt: -1 }).limit(3000).lean(),
  ]);
  const names = await asNames(ctx, claims.flatMap((c) => [c.partnerId, c.supplierId]));
  const unitsOf = await SerialUnit.find({ tenantId: ctx.tenantId, _id: { $in: claims.map((c) => c.unitId) } }).select('productId').lean();
  const prodOf = new Map(unitsOf.map((u) => [String(u._id), String(u.productId)]));
  const claimsBy = new Map();
  for (const c of claims) {
    const k = prodOf.get(String(c.unitId)) || 'none';
    if (!claimsBy.has(k)) claimsBy.set(k, { raised: 0, open: 0, repaired: 0, replaced: 0, rejected: 0 });
    const x = claimsBy.get(k);
    x.raised += 1;
    if (['raised', 'forwarded', 'accepted'].includes(c.state)) x.open += 1;
    if (c.outcome) x[c.outcome] += 1;
  }
  const uBy = byId(units);
  const pids = [...new Set([...units.map((u) => String(u._id)), ...claimsBy.keys()].filter((k) => k !== 'none' && k !== 'null'))];
  const info = await productInfo(ctx, pids);
  const rows = pids.map((k) => {
    const u = uBy.get(k);
    const c = claimsBy.get(k) || { raised: 0, open: 0, repaired: 0, replaced: 0, rejected: 0 };
    return { id: k, name: info.get(k)?.name || u?.name || '—', brand: info.get(k)?.brand || '', active: u?.active || 0, expired: u?.expired || 0, waiting: u?.waiting || 0, ...c };
  }).sort((a, c) => c.raised - a.raised || c.active - a.active);
  const keys = ['active', 'expired', 'waiting', 'raised', 'open', 'repaired', 'replaced', 'rejected'];
  const totals = totalsOf(rows, keys);
  const company = ctx.tenantName || 'The company';
  return {
    columns: [T('name', 'Product'), T('brand', 'Brand'), N('active', 'Under warranty'), N('expired', 'Warranty ended'), N('waiting', 'Not started'), N('raised', 'Claims raised'), N('open', 'Claims open'), N('repaired', 'Repaired'), N('replaced', 'Replaced'), N('rejected', 'Rejected')],
    rows, totals, scope: await scopeWords(ctx, q, { partner }),
    more: [{
      title: 'Claims raised in the period',
      columns: [D('date', 'Date'), T('number', 'Claim'), T('serial', 'Serial number'), T('name', 'Product'), T('by', 'Raised by'), T('supplier', 'Supplied by'), T('customer', 'Customer'), T('problem', 'Problem'), T('state', 'State'), T('outcome', 'Outcome'), N('days', 'Days open')],
      rows: claims.map((c) => ({
        id: String(c._id), date: ymd(c.createdAt), number: c.number, serial: c.serial, name: c.name || '—', by: nameOf(names.get(String(c.partnerId))), supplier: c.supplierId ? nameOf(names.get(String(c.supplierId))) : company,
        customer: c.customer?.name || '', problem: (c.problem || '').slice(0, 120), state: CLAIM[c.state] || c.state, outcome: OUTCOME[c.outcome] || '', days: ['resolved', 'rejected'].includes(c.state) ? null : daysSince(c.createdAt),
      })),
      totals: null,
    }],
    cards: [{ label: 'Under warranty now', value: totals.active, type: 'num' }, { label: 'Warranty ended', value: totals.expired, type: 'num' }, { label: 'Not started yet', value: totals.waiting, type: 'num' }, { label: 'Claims open', value: claims.filter((c) => ['raised', 'forwarded', 'accepted'].includes(c.state)).length, type: 'num' }],
    notes: 'Warranties of serial numbers now: under warranty, ended, or not started (not sold to a customer and its grace time not over). Claims are those raised in the period.',
  };
}

/**
 * The replacement register (docs/CHANNEL_NETWORK_PLAN.md J2; the brief's 11): every unit given in
 * place of another, in one list. The network's warranty claims closed by a replacement (warranty.view:
 * the unit, the one given for it, who raised the claim and the distributor it came through, the
 * customer, the warranty the new unit carries; the company's warranty desk always gives the new unit),
 * and the vendors' replacements received against shortage and damage claims (purchases.view: what was
 * short or damaged, what came instead, on which receipt, from which vendor).
 */
async function replacements(ctx, b, q, ids) {
  const t = { tenantId: ctx.tenantId };
  const network = can(ctx, 'warranty.view');
  const vendors = can(ctx, 'purchases.view');
  const partner = await partnerOf(ctx, q.partnerId);
  const rx = q.serial ? new RegExp(escapeRegex(q.serial.trim().toUpperCase())) : null;
  const pidOk = (pid) => !ids || ids.some((x) => String(x) === String(pid));
  const company = ctx.tenantName || 'The company';
  const rows = [];
  if (network) {
    const cf = { ...t, outcome: 'replaced', closedAt: range(b) };
    if (partner) cf.$or = [{ partnerId: partner._id }, { supplierId: partner._id }];
    const claims = await WarrantyClaim.find(cf).sort({ closedAt: 1 }).limit(3000).lean();
    const [olds, fresh, names] = await Promise.all([
      SerialUnit.find({ ...t, _id: { $in: claims.map((c) => c.unitId) } }).select('productId').lean(),
      SerialUnit.find({ ...t, serial: { $in: claims.map((c) => c.replacementSerial).filter(Boolean) } }).select('serial productId warranty').lean(),
      asNames(ctx, claims.flatMap((c) => [c.partnerId, c.supplierId])),
    ]);
    const oldBy = byId(olds);
    const freshBy = new Map(fresh.map((u) => [u.serial, u]));
    for (const c of claims) {
      const nu = freshBy.get(c.replacementSerial);
      if (!pidOk(oldBy.get(String(c.unitId))?.productId || nu?.productId)) continue;
      if (rx && !rx.test(c.serial) && !rx.test(c.replacementSerial || '')) continue;
      const w = nu?.warranty;
      const raiser = nameOf(names.get(String(c.partnerId)));
      rows.push({
        id: String(c._id), date: ymd(c.closedAt), source: 'Warranty claim', ref: c.number, name: c.name || '—', qty: 1, old: c.serial, fresh: c.replacementSerial || '',
        // Raised by the holder, through the distributor that supplied it (who forwards it); only the
        // company's warranty desk closes a claim by a replacement.
        raisedBy: c.supplierId ? `${raiser}, via ${nameOf(names.get(String(c.supplierId)))}` : raiser, by: company,
        customer: c.customer?.name || '',
        warranty: w?.endsAt ? `To ${ymd(w.endsAt)}${w.startedBy === 'replacement' ? ' (fresh)' : ' (the rest of the old one)'}` : w?.months ? 'Not started yet' : '',
      });
    }
  }
  // A vendor's replacements are the company's own purchases: not a partner's.
  if (vendors && !partner) {
    const receipts = await GoodsReceipt.find({ ...t, claimId: { $ne: null }, receivedAt: range(b), ...hasLine(ids, 'items') }).sort({ receivedAt: 1 }).limit(3000).lean();
    const claims = byId(receipts.length ? await VendorClaim.find({ ...t, _id: { $in: receipts.map((g) => g.claimId) } }).lean() : []);
    const vendorRows = receipts.length ? await Vendor.find({ ...t, _id: { $in: [...new Set(receipts.map((g) => String(g.vendorId)))].map(oid) } }).setOptions({ withDeleted: true }).select('name').lean() : [];
    const vName = byId(vendorRows);
    for (const g of receipts) {
      const c = claims.get(String(g.claimId));
      for (const i of g.items) {
        if (!pidOk(i.productId)) continue;
        const was = (c?.lines || []).find((l) => String(l.lineId) === String(i.lineId));
        const old = (was?.serials || []).join(', ');
        const fresh = (i.serials || []).join(', ');
        if (rx && !rx.test(old) && !rx.test(fresh)) continue;
        rows.push({
          id: `${g._id}:${i.lineId}`, link: can(ctx, 'billing.view') ? `/billing?tab=buying&claim=${g.claimId}` : undefined, date: ymd(g.receivedAt), source: c?.kind === 'damage' ? 'Damage claim to a vendor' : 'Shortage claim to a vendor',
          ref: `${c?.number || '—'} · ${g.number}`, name: i.name, qty: i.qty, old: old || (c?.kind === 'damage' ? 'Damaged goods' : 'Goods short'), fresh: fresh || `${i.qty} without serials`,
          raisedBy: company, by: vName.get(String(g.vendorId))?.name || 'The vendor', customer: '', warranty: '',
        });
      }
    }
  }
  rows.sort((a, c) => a.date.localeCompare(c.date));
  const totals = totalsOf(rows, ['qty']);
  // Units, like the total: a warranty claim is one unit, a vendor's receipt line as many as came.
  const fromNetwork = rows.filter((x) => x.source === 'Warranty claim').reduce((a, x) => a + x.qty, 0);
  return {
    columns: [D('date', 'Date'), T('source', 'Kind'), T('ref', 'Reference'), T('name', 'Product'), N('qty', 'Units'), T('old', 'Replaced'), T('fresh', 'Given instead'), T('raisedBy', 'Asked by'), T('by', 'Replaced by'), T('customer', 'Customer'), T('warranty', 'Warranty of the new unit')],
    rows, totals, scope: await scopeWords(ctx, q, { partner }),
    cards: [{ label: 'Units replaced', value: totals.qty, type: 'num' }, ...(network ? [{ label: 'On warranty claims', value: fromNetwork, type: 'num' }] : []), ...(vendors ? [{ label: 'From vendors', value: totals.qty - fromNetwork, type: 'num' }] : [])],
    notes: [
      network && 'Warranty claims from distributors and dealers closed by a replacement in the period: the unit, the one given for it and the warranty it carries.',
      vendors && (partner ? 'Vendors’ replacements are the company’s own purchases: shown without a partner chosen.' : 'Vendors’ replacements received in the period against shortage and damage claims.'),
      !network && 'Warranty claims are shown to those who may see warranty.',
      !vendors && 'Vendors’ replacements are shown to those who may see purchases.',
    ].filter(Boolean).join(' '),
  };
}

async function service(ctx, b, q, ids) {
  const f = { tenantId: ctx.tenantId, createdAt: range(b) };
  // A ticket names its product in words: it is matched on the names of the products chosen (or the brand).
  if (ids) {
    const names = (await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).setOptions({ withDeleted: true }).select('name').limit(300).lean()).map((p) => p.name).filter(Boolean);
    const words = q.brand && !q.productId ? [q.brand, ...names] : names;
    f.product = words.length ? { $regex: words.map(escapeRegex).join('|'), $options: 'i' } : { $in: [] };
  }
  const tickets = await Service.find(f).select('status technicianId createdAt completedAt closedAt charges kind').lean();
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(tickets.map((x) => String(x.technicianId || '')).filter(Boolean))].map(oid) } }).select('name').lean();
  const uBy = byId(users);
  const by = new Map();
  for (const x of tickets) {
    const k = x.technicianId ? String(x.technicianId) : 'none';
    if (!by.has(k)) by.set(k, { id: k, name: k === 'none' ? 'Not assigned' : uBy.get(k)?.name || '—', tickets: 0, resolved: 0, open: 0, cancelled: 0, days: [], charges: 0 });
    const r = by.get(k);
    r.tickets += 1;
    if (x.status === 'Resolved') {
      r.resolved += 1;
      const end = x.completedAt || x.closedAt;
      if (end) r.days.push((new Date(end) - new Date(x.createdAt)) / 864e5);
      r.charges += x.charges || 0;
    } else if (x.status === 'Cancelled') r.cancelled += 1;
    else r.open += 1;
  }
  const avg = (xs) => (xs.length ? Math.round((xs.reduce((a, d) => a + d, 0) / xs.length) * 10) / 10 : null);
  const rows = [...by.values()].map((r) => ({ ...r, avgDays: avg(r.days), rate: pct(r.resolved, r.tickets - r.cancelled), days: undefined })).sort((a, c) => c.tickets - a.tickets);
  const allDays = [...by.values()].flatMap((r) => r.days);
  const keys = ['tickets', 'resolved', 'open', 'cancelled', 'charges'];
  const totals = { ...totalsOf(rows, keys), avgDays: avg(allDays) };
  totals.rate = pct(totals.resolved, totals.tickets - totals.cancelled);
  let outcomes = null;
  if (can(ctx, 'warranty.view')) {
    const grouped2 = await WarrantyClaim.aggregate([{ $match: { tenantId: oid(ctx.tenantId), updatedAt: range(b), outcome: { $ne: null } } }, { $group: { _id: '$outcome', n: { $sum: 1 } } }]);
    outcomes = Object.fromEntries(grouped2.map((g) => [g._id, g.n]));
  }
  return {
    columns: [T('name', 'Technician'), N('tickets', 'Tickets'), N('resolved', 'Resolved'), N('open', 'Open'), N('cancelled', 'Cancelled'), P('rate', 'Resolved of those not cancelled'), N('avgDays', 'Days to resolve (average)'), M('charges', 'Charges on resolved')],
    rows, totals, scope: await scopeWords(ctx, q),
    cards: [
      { label: 'Tickets', value: totals.tickets, type: 'num' }, { label: 'Resolved', value: totals.resolved, type: 'num' }, { label: 'Days to resolve', value: totals.avgDays ?? 0, type: 'num' },
      ...(outcomes ? [{ label: 'Warranty repairs', value: outcomes.repaired || 0, type: 'num' }, { label: 'Warranty replacements', value: outcomes.replaced || 0, type: 'num' }] : []),
    ],
    notes: `Service tickets and jobs opened in the period, by technician, as they stand now.${ids ? ' A ticket is matched on the product written on it.' : ''}${outcomes ? ' Warranty repairs and replacements are claims decided in the period.' : ''}`,
  };
}

// ------------------------------------------------------------------------------------------------
// Rewards

// `kind`: only distributors or only dealers (the reports Distributor rewards and Dealer rewards); none: both.
async function loyalty(ctx, b, q, _ids, kind) {
  const partner = await partnerOf(ctx, q.partnerId);
  if (partner && kind && partner.kind !== kind) throw ApiError.badRequest(`That partner is not a ${kind}`);
  const ofKind = kind && !partner ? { partnerId: { $in: (await TradePartner.find({ tenantId: ctx.tenantId, kind }).select('_id').lean()).map((p) => p._id) } } : {};
  const rows0 = await RewardEntry.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), at: range(b), ...(partner ? { partnerId: partner._id } : ofKind) } },
    { $group: { _id: { p: '$partnerId', k: '$kind' }, points: { $sum: '$points' }, up: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } } } },
  ]);
  const pids = [...new Set(rows0.map((r) => String(r._id.p)))];
  const [names, accounts] = await Promise.all([asNames(ctx, pids), RewardAccount.find({ tenantId: ctx.tenantId, partnerId: { $in: pids.map(oid) } }).select('partnerId available').lean()]);
  const acc = new Map(accounts.map((a) => [String(a.partnerId), a.available]));
  const by = new Map();
  for (const r of rows0) {
    const k = String(r._id.p);
    if (!by.has(k)) by.set(k, { earned: 0, target: 0, adjusted: 0, redeemed: 0, taken_back: 0, held: 0, released: 0, expired: 0 });
    by.get(k)[r._id.k] = r.points;
  }
  // Points added by hand, leaving out those taken by hand: "issued" is the same figure as on Partner Rewards > Overview.
  const addedByHand = rows0.filter((r) => r._id.k === 'adjusted').reduce((a, r) => a + r.up, 0);
  const rows = [...by.entries()].map(([k, x]) => {
    const p = names.get(k);
    return {
      // Points given back (a gift request rejected or cancelled, a coupon stopped) come off what was redeemed, as on Overview.
      id: k, name: nameOf(p), kind: KIND[p?.kind] || '', earned: x.earned, target: x.target, adjusted: x.adjusted, redeemed: x.redeemed + x.released, takenBack: x.taken_back,
      expired: x.expired, held: x.held, change: Object.values(x).reduce((a, n) => a + n, 0), available: acc.get(k) || 0,
    };
  }).sort((a, c) => c.earned - a.earned);
  const keys = ['earned', 'target', 'adjusted', 'redeemed', 'takenBack', 'expired', 'held', 'change', 'available'];
  const totals = totalsOf(rows, keys);
  return {
    columns: [T('name', 'Partner'), T('kind', 'Kind'), N('earned', 'Earned on sales'), N('target', 'Target bonuses'), N('adjusted', 'Added or taken by hand'), N('redeemed', 'Redeemed'), N('takenBack', 'Taken back'), N('expired', 'Expired'), N('held', 'Held while unpaid'), N('change', 'Change'), N('available', 'Available now')],
    rows, totals, scope: await scopeWords(ctx, q, { partner }),
    // Held points are taken off what was issued: paid again, they are counted (and listed) once more.
    cards: [{ label: 'Points issued', value: totals.earned + totals.target + addedByHand + totals.held, type: 'num' }, { label: 'Redeemed', value: 0 - totals.redeemed, type: 'num' }, { label: 'Taken back', value: 0 - totals.takenBack, type: 'num' }],
    notes: 'Each partner’s points ledger in the period, by kind of entry (points out are negative): earned on sales, bonuses for targets reached, by hand, redeemed for gifts and coupons less points given back, taken back on returns, cancelled invoices and credit notes, expired, and held while a sale is unpaid. Points issued leaves out the points held.',
  };
}

const GIFT_STATE = { requested: 'Requested', approved: 'Approved', packed: 'Packed', dispatched: 'Dispatched', delivered: 'Delivered', rejected: 'Rejected', cancelled: 'Cancelled' };

async function gifts(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const orders = await RewardOrder.find({ tenantId: ctx.tenantId, createdAt: range(b), ...(partner ? { partnerId: partner._id } : {}) }).sort({ createdAt: -1 }).limit(3000).lean();
  const [names, stock] = await Promise.all([asNames(ctx, orders.map((o) => o.partnerId)), RewardGift.find({ tenantId: ctx.tenantId }).sort({ name: 1 }).select('name points stock reserved purchaseCost active').lean()]);
  const rows = orders.map((o) => ({
    id: String(o._id), date: ymd(o.createdAt), number: o.number, kind: o.kind === 'redemption' ? 'Redeemed for points' : 'Direct gift', partner: nameOf(names.get(String(o.partnerId))),
    name: o.name, qty: o.qty, points: o.points || 0, state: GIFT_STATE[o.state] || o.state, delivered: ymd(o.deliveredAt),
  }));
  const live = orders.filter((o) => !['rejected', 'cancelled'].includes(o.state));
  const byGift = new Map();
  for (const o of live) {
    if (!o.giftId) continue;
    const k = String(o.giftId);
    if (!byGift.has(k)) byGift.set(k, { delivered: 0, waiting: 0 });
    byGift.get(k)[o.state === 'delivered' ? 'delivered' : 'waiting'] += o.qty;
  }
  return {
    columns: [D('date', 'Date'), T('number', 'Number'), T('kind', 'Kind'), T('partner', 'Partner'), T('name', 'Gift'), N('qty', 'Qty'), N('points', 'Points'), T('state', 'State'), D('delivered', 'Delivered')],
    rows, totals: { qty: sum(live, 'qty'), points: live.filter((o) => o.kind === 'redemption').reduce((a, o) => a + (o.points || 0), 0) }, scope: await scopeWords(ctx, q, { partner }),
    more: partner ? [] : [{
      title: 'Gift stock',
      columns: [T('name', 'Gift'), N('points', 'Points each'), N('stock', 'In stock now'), N('waiting', 'Asked for, not delivered'), N('delivered', 'Delivered in the period'), M('cost', 'Cost each'), M('value', 'Stock value'), T('active', 'Offered')],
      // Stock value: what the units on hand (free and promised) cost; blank for a gift whose cost nobody entered.
      rows: stock.map((g) => ({ id: String(g._id), name: g.name, points: g.points, stock: g.stock, waiting: byGift.get(String(g._id))?.waiting || 0, delivered: byGift.get(String(g._id))?.delivered || 0, cost: g.purchaseCost || null, value: g.purchaseCost ? g.purchaseCost * (g.stock + (g.reserved || 0)) : null, active: g.active ? 'Yes' : 'No' })),
      totals: null,
    }],
    cards: [{ label: 'Gift orders', value: orders.length, type: 'num' }, { label: 'Delivered', value: orders.filter((o) => o.state === 'delivered').length, type: 'num' }, { label: 'Waiting', value: orders.filter((o) => ['requested', 'approved', 'dispatched'].includes(o.state)).length, type: 'num' }],
    notes: 'Gifts asked for or given in the period, newest first: redeemed for points and given directly. Totals leave out rejected and cancelled ones; the points total is of redemptions.',
  };
}

async function coupons(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const f = { tenantId: ctx.tenantId, at: range(b), ...(partner ? { $or: [{ partnerId: partner._id }, { sellerId: partner._id }] } : {}) };
  const uses = await RewardCouponUse.find(f).sort({ at: -1 }).limit(5000).lean();
  const [list, names] = await Promise.all([
    RewardCoupon.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(uses.map((u) => String(u.couponId)))].map(oid) } }).select('code name').lean(),
    asNames(ctx, uses.flatMap((u) => [u.partnerId, u.sellerId])),
  ]);
  const cBy = byId(list);
  const by = new Map();
  for (const u of uses) {
    const k = String(u.couponId);
    if (!by.has(k)) by.set(k, { id: k, code: cBy.get(k)?.code || u.code || '—', name: cBy.get(k)?.name || '', uses: 0, givenBack: 0, discount: 0, partners: new Set() });
    const x = by.get(k);
    if (u.state === 'used') { x.uses += 1; x.discount += u.discount; x.partners.add(String(u.partnerId)); } else x.givenBack += 1;
  }
  const rows = [...by.values()].map((x) => ({ ...x, partners: x.partners.size })).sort((a, c) => c.discount - a.discount);
  const company = ctx.tenantName || 'The company';
  const totals = totalsOf(rows, ['uses', 'givenBack', 'discount']);
  return {
    columns: [T('code', 'Code'), T('name', 'Coupon'), N('uses', 'Uses'), N('givenBack', 'Given back'), M('discount', 'Discount given'), N('partners', 'Partners using it')],
    rows, totals, scope: await scopeWords(ctx, q, { partner }),
    more: [{
      title: 'Each use',
      columns: [D('date', 'Date'), T('code', 'Code'), T('number', 'Sale'), T('buyer', 'Bought by'), T('seller', 'Sold by'), M('discount', 'Discount'), T('state', 'State')],
      rows: uses.map((u) => ({ id: String(u._id), date: ymd(u.at), code: u.code || cBy.get(String(u.couponId))?.code || '', number: u.number || '', buyer: nameOf(names.get(String(u.partnerId))), seller: u.sellerId ? nameOf(names.get(String(u.sellerId))) : company, discount: u.discount, state: u.state === 'used' ? 'Used' : 'Given back (sale cancelled or returned)' })),
      totals: null,
    }],
    cards: [{ label: 'Coupons used', value: rows.length, type: 'num' }, { label: 'Uses', value: totals.uses, type: 'num' }, { label: 'Discount given', value: totals.discount, type: 'money' }],
    notes: 'Coupons used on sales in the period; the discount is before GST, and a use given back (its sale cancelled) is not counted in it.',
  };
}

const BASIS = { purchases: 'Purchases', downstream: 'Sales to dealers', end_customer: 'Sales to end customers', group: 'Group purchases', collection: 'Payment collection' };
const TARGET_STATE = { active: 'Running', upcoming: 'Not started', closing: 'Ended, being worked out', reached: 'Reached', missed: 'Missed', cancelled: 'Cancelled' };

async function targets(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const f = { tenantId: ctx.tenantId, from: { $lte: b.toYmd }, ...(b.fromYmd ? { to: { $gte: b.fromYmd } } : {}), ...(partner ? { partnerId: partner._id } : {}) };
  const list = await RewardTarget.find(f).sort({ to: 1, _id: 1 }).limit(2000).lean();
  const views = await targetViews(ctx, list);
  const rows = views.map((x) => ({
    id: x.id, partner: x.partner.name, target: x.name, basis: BASIS[x.basis] || x.basis, from: x.from, to: x.to, goal: amountText(x, x.goal), achieved: amountText(x, x.achieved),
    left: x.left ? amountText(x, x.left) : '', pct: x.pct, state: TARGET_STATE[x.state] || x.state, reward: x.rewardText, points: x.points || '', muted: x.state === 'cancelled',
  }));
  const n = (s) => views.filter((x) => x.state === s).length;
  return {
    columns: [T('partner', 'Partner'), T('target', 'Target'), T('basis', 'Counts'), D('from', 'From'), D('to', 'To'), T('goal', 'Goal'), T('achieved', 'Achieved'), T('left', 'Left'), P('pct', 'Done'), T('state', 'State'), T('reward', 'Reward'), N('points', 'Bonus points')],
    rows, totals: null, scope: await scopeWords(ctx, q, { partner }),
    cards: [{ label: 'Targets', value: views.length, type: 'num' }, { label: 'Reached', value: n('reached'), type: 'num' }, { label: 'Missed', value: n('missed'), type: 'num' }, { label: 'Running', value: n('active'), type: 'num' }],
    notes: 'Sales targets whose time overlaps the period. A running target shows what is done so far; an ended one what it came to.',
  };
}

// ------------------------------------------------------------------------------------------------

const builders = {
  vendor_purchases: vendorPurchases,
  distributor_sales: (ctx, b, q, ids) => companySales(ctx, b, q, ids, 'distributor'),
  dealer_direct: (ctx, b, q, ids) => companySales(ctx, b, q, ids, 'dealer'),
  distributor_dealer: distributorDealer,
  end_customer: endCustomer,
  serial_movement: serialMovement,
  channel_inventory: channelInventory,
  stock_aging: stockAging,
  credit, payables, receivables, profitability, missing, damaged, warranty, replacements, service, loyalty, gifts, coupons, targets,
  distributor_rewards: (ctx, b, q, ids) => loyalty(ctx, b, q, ids, 'distributor'),
  dealer_rewards: (ctx, b, q, ids) => loyalty(ctx, b, q, ids, 'dealer'),
  ...REWARD_BUILDERS,
  ...FRAUD_BUILDERS,
  coupon_reimb: reimbursementReport,
};
// Reports of how things stand now: the period does not apply.
const NOW = new Set(['channel_inventory', 'stock_aging', 'credit', 'payables', 'receivables', ...REWARD_NOW]);

export async function runReport(ctx, key, q = {}) {
  const d = REPORTS.find((r) => r.key === key);
  if (!d) throw ApiError.notFound('Report not found');
  const miss = missingPerms(ctx, d);
  if (miss.length) throw ApiError.forbidden(`Missing permission: ${miss.join(', ')}`);
  const b = ymdBounds(q, { defaultFrom: 'month' });
  const ids = d.filters.includes('product') ? await productScope(ctx, q) : null;
  const out = await builders[key](ctx, b, q, ids);
  return { key, title: d.title, from: NOW.has(key) ? null : b.fromYmd, to: b.toYmd, asOf: NOW.has(key), filters: d.filters, ...out };
}
