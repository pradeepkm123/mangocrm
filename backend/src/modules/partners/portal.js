import { BillingDoc, Payment, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { barcodeBranches, barcodeKeys, closestReading } from '../../utils/barcode.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { customerBalances, overdueByCustomer } from '../billing-plus/balances.js';
import { customerLedger } from '../billing-plus/parties.js';
import { defaultCreditDays } from '../billing-plus/settings.js';
import { ymdOf } from '../billing-plus/util.js';
import { partnerBillPdf } from '../partner-invoices/service.js';
import { TradePartner, TradeLink, TradeTransfer, TradeOrder, TradePayment, ReturnNote, RetailSale, StockBalance, SerialUnit, WarrantyClaim } from './model.js';
import { listTransfers, transferViews, tradeBalances, tradeStatement, linkCredit, paymentView } from './trade.js';
import { me, page, partnerNames, sameId, DAY } from './common.js';
import { noteCreditChange } from '../finance/history.js';
import { priceBook } from '../pricing/engine.js';
import { stocksOf, stockRow } from './stock-levels.js';
import { signedUrl } from '../../services/files.service.js';
import { planAwards } from '../rewards/engine.js';
import { ProductFavourite } from './model.js';

/**
 * What a distributor's or dealer's login sees (phase 4). Every query below also passes the partner
 * guard (models/plugins.js + scopes.js), which holds it to the partner's own records whatever the
 * filter says; each reply lists its fields. Money is paise.
 */

const due = (d) => Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0));

/** The company's position with this partner (as its customer): owed, overdue, credit terms. */
async function withCompany(ctx, p) {
  if (!p.customerId) return null;
  const [bal, late, dfltDays] = await Promise.all([customerBalances(ctx, [p.customerId]), overdueByCustomer(ctx, [p.customerId]), defaultCreditDays(ctx)]);
  const b = bal.get(String(p.customerId)) || { balance: 0, billed: 0, received: 0, creditLimit: 0, creditDays: 0 };
  return {
    name: ctx.tenantName || 'The company', owed: b.balance, billed: b.billed, paid: b.received,
    // Every overdue invoice, as the company's own screens count it (not the first 50).
    overdue: { count: late.get(String(p.customerId))?.n || 0, amount: late.get(String(p.customerId))?.amount || 0 },
    // A partner with no days of its own on its billing terms is dated with the company's default: that is what its Credit page says too.
    creditLimit: b.creditLimit || 0, creditDays: b.creditDays || dfltDays,
    available: b.creditLimit ? b.creditLimit - b.balance : null,
  };
}

export async function tradeSummary(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  const t = { tenantId: ctx.tenantId };
  const [company, suppliers, receivables, stock, incoming, packed, ordersToMe, returnsToMe, shortagesToMe, claims, claimsToMe, recentBuys, recentSales, retailMonth, units] = await Promise.all([
    withCompany(ctx, p),
    tradeBalances(ctx, 'buyer', p.id),
    p.kind === 'distributor' ? tradeBalances(ctx, 'seller', p.id) : [],
    StockBalance.aggregate([{ $match: { ...t, partnerId: p.id } }, { $group: { _id: null, onHand: { $sum: '$onHand' }, reserved: { $sum: '$reserved' }, incoming: { $sum: '$incoming' }, low: { $sum: { $cond: [{ $and: [{ $gt: ['$lowAt', 0] }, { $lte: [{ $subtract: ['$onHand', '$reserved'] }, '$lowAt'] }] }, 1, 0] } } } }]),
    TradeTransfer.countDocuments({ ...t, buyerId: p.id, state: 'dispatched' }),
    p.kind === 'distributor' ? TradeTransfer.countDocuments({ ...t, sellerId: p.id, state: 'packed' }) : 0,
    p.kind === 'distributor' ? TradeOrder.countDocuments({ ...t, sellerId: p.id, state: 'sent' }) : 0,
    // Its dealers' returns, and the shortages they reported at a receipt (J3), to decide: counted apart.
    p.kind === 'distributor' ? ReturnNote.countDocuments({ ...t, sellerId: p.id, state: 'requested', kind: { $ne: 'shortage' } }) : 0,
    p.kind === 'distributor' ? ReturnNote.countDocuments({ ...t, sellerId: p.id, state: 'requested', kind: 'shortage' }) : 0,
    WarrantyClaim.countDocuments({ ...t, partnerId: p.id, state: { $in: ['raised', 'forwarded', 'accepted'] } }),
    p.kind === 'distributor' ? WarrantyClaim.countDocuments({ ...t, withId: p.id, state: 'raised' }) : 0,
    TradeTransfer.find({ ...t, buyerId: p.id }).sort({ date: -1 }).limit(5).lean(),
    p.kind === 'distributor' ? TradeTransfer.find({ ...t, sellerId: p.id }).sort({ date: -1 }).limit(5).lean() : [],
    p.kind === 'dealer' ? RetailSale.aggregate([{ $match: { ...t, dealerId: p.id, date: { $gte: new Date(Date.now() - 30 * DAY) } } }, { $group: { _id: null, total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]) : [],
    SerialUnit.countDocuments({ ...t, ownerId: p.id, status: 'in_stock' }),
  ]);
  const s = stock[0] || { onHand: 0, reserved: 0, incoming: 0, low: 0 };
  return {
    kind: p.kind, company, suppliers, receivables,
    owe: (company?.owed || 0) + suppliers.reduce((a, r) => a + r.balance, 0),
    owed: receivables.reduce((a, r) => a + r.balance, 0),
    overdueOwe: (company?.overdue.amount || 0) + suppliers.reduce((a, r) => a + r.overdue, 0),
    overdueOwed: receivables.reduce((a, r) => a + r.overdue, 0),
    stock: { onHand: s.onHand, available: s.onHand - s.reserved, incoming: s.incoming, low: s.low, units },
    incoming, packed, ordersToMe, returnsToMe, shortagesToMe, openClaims: claims, claimsToMe,
    retail30: retailMonth[0] ? { total: retailMonth[0].total, n: retailMonth[0].n } : { total: 0, n: 0 },
    recentBuys: await transferViews(ctx, recentBuys),
    recentSales: await transferViews(ctx, recentSales),
  };
}

// ------------------------------------------------------------------ buying

export const purchases = (ctx, q) => listTransfers(ctx, { buyerId: me(ctx, 'distributor', 'dealer').id, ...(q.seller === 'company' ? { sellerId: null } : q.seller ? { sellerId: assertId(q.seller) } : {}) }, q);
export const sales = (ctx, q) => listTransfers(ctx, { sellerId: me(ctx, 'distributor').id, ...(q.buyer ? { buyerId: assertId(q.buyer) } : {}) }, q);

/** The company's invoices and credit notes to this partner (issued ones), with what is left to pay. */
export async function companyBills(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  if (!p.customerId) return { items: [], total: 0, page: 1, limit: 25 };
  const f = { tenantId: ctx.tenantId, customerId: p.customerId, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Draft', 'Cancelled'] } };
  if (q.status === 'open') f.status = { $in: ['Unpaid', 'Partially Paid'] };
  const { skip, limit } = page(q);
  const [rows, total] = await Promise.all([
    BillingDoc.find(f).sort({ date: -1, seq: -1 }).skip(skip).limit(limit).select('type number date dueDate status totals amountPaid amountCredited').lean(),
    BillingDoc.countDocuments(f),
  ]);
  const links = await TradeTransfer.find({ tenantId: ctx.tenantId, buyerId: p.id, invoiceId: { $in: rows.map((d) => d._id) } }).select('invoiceId').lean();
  const tr = new Map(links.map((x) => [String(x.invoiceId), String(x._id)]));
  // What a credit note is for: a shortage credited (J3) or a return accepted, with the note’s own number.
  const cnIds = rows.filter((d) => d.type === 'credit_note').map((d) => d._id);
  const why = new Map((cnIds.length ? await ReturnNote.find({ tenantId: ctx.tenantId, buyerId: p.id, creditNoteId: { $in: cnIds } }).select('number kind creditNoteId').lean() : []).map((n) => [String(n.creditNoteId), { kind: n.kind || 'return', number: n.number }]));
  const now = new Date();
  return {
    items: rows.map((d) => ({
      id: String(d._id), type: d.type, number: d.number, date: d.date, dueDate: d.dueDate || null, status: d.status, total: d.totals?.grandTotal || 0,
      paid: d.amountPaid || 0, credited: d.amountCredited || 0, balance: d.type === 'invoice' ? due(d) : 0,
      overdue: d.type === 'invoice' && due(d) > 0 && d.dueDate && d.dueDate < now, transferId: tr.get(String(d._id)) || null,
      creditFor: why.get(String(d._id)) || null,
    })),
    total, page: q.page || 1, limit,
  };
}

/** The company's PDF of its own invoice to this partner: the supplier-format invoice (modules/partner-invoices), whatever print template the company chose for its own papers; the company's notes are never printed. */
export async function companyBillPdf(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const d = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(id), customerId: p.customerId }).select('number').lean();
  if (!d) throw ApiError.notFound('Bill not found');
  const buf = await partnerBillPdf(ctx, String(d._id));
  return { name: d.number, buf };
}

/** Statement with the company (its customer statement of this partner) or with one partner on the other side. */
export async function statement(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  if (!q.with || q.with === 'company') {
    if (!p.customerId) throw ApiError.notFound('No account with the company');
    // The company's statement of this partner's own customer record (read as the company, for it only).
    const s = await asCompany(() => customerLedger(ctx, String(p.customerId), q));
    // A credit note for this partner's return or shortage (J3) says which, as the statements between partners do.
    const cnIds = s.rows.filter((r) => r.kind === 'credit_note' && r.refId).map((r) => assertId(r.refId));
    const notes = cnIds.length ? await ReturnNote.find({ tenantId: ctx.tenantId, buyerId: p.id, creditNoteId: { $in: cnIds } }).select('number kind transferId creditNoteId').lean() : [];
    const sales = notes.length ? await TradeTransfer.find({ tenantId: ctx.tenantId, buyerId: p.id, _id: { $in: notes.map((n) => n.transferId) } }).select('number').lean() : [];
    const saleNo = new Map(sales.map((x) => [String(x._id), x.number]));
    const forNote = new Map(notes.map((n) => {
      const sale = saleNo.get(String(n.transferId));
      return [String(n.creditNoteId), n.kind === 'shortage' ? `Shortage ${n.number}: did not arrive${sale ? ` on ${sale}` : ''}` : `Return ${n.number}${sale ? ` against ${sale}` : ''}`];
    }));
    const noteOf = (r) => (r.kind === 'credit_note' && forNote.get(r.refId)) || r.note;
    return { with: { id: 'company', name: ctx.tenantName }, opening: s.opening, rows: s.rows.map((r) => ({ date: r.date, kind: r.kind, ref: r.ref, note: noteOf(r), debit: r.debit, credit: r.credit, balance: r.balance })), closing: s.closing, totals: s.totals, from: s.from, to: s.to };
  }
  const other = assertId(q.with);
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, ...(p.kind === 'dealer' ? { dealerId: p.id, distributorId: other } : { distributorId: p.id, dealerId: other }) }).lean();
  if (!link) throw ApiError.notFound('No account with this partner');
  const [sellerId, buyerId] = p.kind === 'dealer' ? [other, p.id] : [p.id, other];
  const s = await tradeStatement(ctx, sellerId, buyerId, q);
  const names = await partnerNames(ctx.tenantId, [other]);
  return { with: { id: String(other), name: names.get(String(other))?.name || '—' }, ...s };
}

// ------------------------------------------------------------------ stock and catalogue

export async function stock(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const f = { tenantId: ctx.tenantId, partnerId: p.id };
  if (q.q) f.name = new RegExp(escapeRegex(q.q), 'i');
  if (q.filter === 'in') f.onHand = { $gt: 0 };
  let rows = await StockBalance.find(f).sort({ name: 1 }).limit(500).lean();
  // Running low: at or under the level it set, else a fifth of the most it has held; out: none free of what it held (stock-levels.js).
  if (q.filter === 'low') rows = rows.filter((r) => stockRow(r).level !== 'ok');
  const units = await SerialUnit.aggregate([{ $match: { tenantId: ctx.tenantId, ownerId: p.id, status: 'in_stock' } }, { $group: { _id: '$productId', n: { $sum: 1 } } }]);
  const un = new Map(units.map((u) => [String(u._id), u.n]));
  return {
    items: rows.map((r) => ({
      productId: String(r.productId), name: r.name || '', onHand: r.onHand, reserved: r.reserved, available: r.onHand - r.reserved, incoming: r.incoming, lowAt: r.lowAt,
      // `lowAt` is the level it set itself (0: none); `level` and `lowIn` are what is in force: the default is a fifth of the most it has held.
      low: stockRow(r).level !== 'ok', level: stockRow(r).level, lowIn: stockRow(r).lowAt, serials: un.get(String(r.productId)) || 0,
    })),
  };
}

export async function setLowAt(ctx, productId, { lowAt }) {
  const p = me(ctx, 'distributor', 'dealer');
  const r = await StockBalance.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: p.id, productId: assertId(productId) }, { $set: { lowAt } }, { returnDocument: 'after' });
  if (!r) throw ApiError.notFound('You have no stock of this product yet');
  return { productId: String(r.productId), lowAt: r.lowAt };
}

/** The products on sale, narrowed by what is being browsed (not the search box). */
export function catalogFilter(ctx, q) {
  const f = { tenantId: ctx.tenantId, active: true, kind: { $ne: 'service' } };
  if (q.category) f.category = q.category;
  if (q.brand) f.brand = q.brand;
  if (q.fresh) f.createdAt = { $gte: new Date(Date.now() - NEW_FOR) };
  // A series is the product's own, else (for one without) its brand: as the shelves group them.
  if (q.series) {
    const none = { $in: ['', null] };
    f.$and = [q.series === 'Other' ? { series: none, brand: none } : { $or: [{ series: q.series }, { series: none, brand: q.series }] }];
  }
  return f;
}

/** What is read of a product for a partner. Never the purchase price or the vendor. */
export const FIELDS = 'name sku hsn unit price gstRate brand category series barcode photoId createdAt trackStock stock';
/** How long a product counts as a new arrival. */
const NEW_FOR = 30 * DAY;

/**
 * The company's catalogue (names, HSN, the company's list price and GST; never costs), with this
 * partner's stock and its own prices (phase H1): the company's to it, and for a dealer its
 * distributor's to it. Only the prices worked out for this partner, never a list or another's price.
 */
export async function catalog(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const base = { tenantId: ctx.tenantId, active: true, kind: { $ne: 'service' } };
  const f = catalogFilter(ctx, q);
  if (q.fav) f._id = { $in: (await ProductFavourite.find({ tenantId: ctx.tenantId, partnerId: p.id }).select('productId').lean()).map((x) => x.productId) };
  const branches = q.q ? barcodeBranches(q.q) : [];
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    // A scanned barcode: the whole code only, in any case, as the one number or the other way it reads (barcodeBranches).
    f.$or = [{ name: rx }, { sku: rx }, { brand: rx }, { category: rx }, ...branches];
  }
  const { skip, limit } = page(q);
  // A search that is exactly a product's barcode puts that product first (page 1), then the rest by name.
  const { $or: _search, ...others } = f;
  const exact = branches.length ? closestReading(await Product.find({ ...others, $or: branches }).limit(10).select(`${FIELDS} barcodeKeys`).lean(), barcodeKeys(q.q)) : null;
  const first = Boolean(exact) && skip === 0;
  const take = first ? limit - 1 : limit;
  const [found, total] = await Promise.all([
    take > 0 ? Product.find(exact ? { ...f, _id: { $ne: exact._id } } : f).sort(q.sort === 'new' ? { createdAt: -1, _id: -1 } : { name: 1 }).skip(exact && skip ? skip - 1 : skip).limit(take).select(FIELDS).lean() : [],
    Product.countDocuments(f),
  ]);
  const rows = first ? [exact, ...found] : found;
  // The categories and brands to browse by: of everything on sale, whatever is being searched for.
  const all = await Product.find(base).select('category brand').limit(5000).lean();
  const names = (k) => [...new Set(all.map((x) => x[k]).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  return { items: await catalogItems(ctx, p, rows), categories: names('category'), brands: names('brand'), total, page: q.page || 1, limit };
}

/**
 * Products as this partner may see them: its own prices and stock, what one unit earns it in reward points, and of the company's
 * stock only whether there is any (never the quantity, the purchase price or the vendor).
 */
export async function catalogItems(ctx, p, rows) {
  const mine = await StockBalance.find({ tenantId: ctx.tenantId, partnerId: p.id, productId: { $in: rows.map((x) => x._id) } }).select('productId onHand reserved').lean();
  const st = new Map(mine.map((m) => [String(m.productId), m.onHand - m.reserved]));
  const buyer = { id: p.id, kind: p.kind };
  const fromCompany = await priceBook(ctx.tenantId, { sellerId: null, buyer, products: rows });
  let dist = null;
  let fromDist = new Map();
  if (p.kind === 'dealer') {
    const link = await asCompany(() => TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p.id, active: true }).select('distributorId').lean());
    if (link) {
      dist = (await partnerNames(ctx.tenantId, [String(link.distributorId)])).get(String(link.distributorId)) || { name: 'Your distributor' };
      fromDist = await priceBook(ctx.tenantId, { sellerId: link.distributorId, buyer, products: rows });
    }
  }
  const offer = (from, supplier, b, fallback) => ({ from, supplier, price: b?.price ?? fallback, list: b?.list?.name || null, until: b?.list?.to || null, tiers: (b?.tiers || []).map((t) => ({ minQty: t.minQty, price: t.price })) });
  const plan = rows.length ? await planAwards(ctx, { buyerId: p.id, sellerId: null, date: new Date(), lines: rows.map((x) => ({ productId: x._id, name: x.name, qty: 1, rate: fromCompany.get(String(x._id))?.price ?? x.price ?? 0 })) }) : null;
  const points = new Map();
  for (const a of plan?.awards || []) points.set(a.line, (points.get(a.line) || 0) + a.points);
  return rows.map((x, line) => {
      const id = String(x._id);
      const d = fromDist.get(id);
      return {
        points: points.get(line) || 0,
        photo: x.photoId ? signedUrl(x.photoId) : null,
        isNew: Boolean(x.createdAt) && Date.now() - new Date(x.createdAt).getTime() < NEW_FOR,
        companyStock: x.trackStock ? ((x.stock || 0) > 0 ? 'in' : 'out') : null,
        series: x.series || '', id, name: x.name, sku: x.sku || '', hsn: x.hsn || '', unit: x.unit || 'Nos', price: x.price || 0, gstRate: x.gstRate ?? 18, brand: x.brand || '', category: x.category || '', barcode: x.barcode || '', available: st.get(id) || 0,
        prices: [offer('company', ctx.tenantName, fromCompany.get(id), x.price || 0), ...(dist && d ? [offer('distributor', dist.name, d, null)] : [])],
      };
  });
}

// ------------------------------------------------------------------ the other side

/** A distributor's dealers, with the credit terms it gives each and where each stands. */
export async function dealers(ctx) {
  const p = me(ctx, 'distributor');
  const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId: p.id }).sort({ active: -1, createdAt: 1 }).lean();
  // Its dealers' own records, read as the company: name, code and whether this distributor registered it.
  const rows = links.length ? await asCompany(() => TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: links.map((l) => l.dealerId) } }).select('name code registeredBy status').lean()) : [];
  const dl = new Map(rows.map((r) => [String(r._id), r]));
  // What each dealer it supplies now holds: balance, available, and how many products are low or out (stock-levels.js).
  const stock = await stocksOf(ctx.tenantId, links.filter((l) => l.active).map((l) => l.dealerId));
  const out = [];
  for (const l of links) {
    const d = dl.get(String(l.dealerId));
    out.push({
      id: String(l._id), dealer: { id: String(l.dealerId), name: d?.name || '—', code: d?.code || '', status: d?.status || null },
      registeredByMe: sameId(d?.registeredBy, p.id), active: l.active, endedAt: l.active ? null : l.endedAt || null,
      creditDays: l.creditDays, creditLimit: l.creditLimit, blockOverdue: l.blockOverdue, credit: await linkCredit(ctx, l),
      stock: l.active ? stock.get(String(l.dealerId)) : null,
    });
  }
  return { items: out };
}

export async function setDealerTerms(ctx, linkId, input) {
  const p = me(ctx, 'distributor');
  const l = await TradeLink.findOne({ tenantId: ctx.tenantId, _id: assertId(linkId), distributorId: p.id });
  if (!l) throw ApiError.notFound('Dealer not found');
  if (!l.active) throw ApiError.conflict('This dealer is no longer yours');
  const was = { limit: l.creditLimit, days: l.creditDays };
  for (const k of ['creditDays', 'creditLimit', 'blockOverdue']) if (input[k] !== undefined) l[k] = input[k];
  await l.save();
  await noteCreditChange(ctx, { kind: 'network', linkId: l._id, partnerId: l.dealerId, providerId: l.distributorId, from: was, to: { limit: l.creditLimit, days: l.creditDays }, why: 'edit', note: input.reason });
  await audit(ctx, 'partner.terms', { entity: 'TradeLink', entityId: l._id, summary: `${p.name} set its dealer's credit: ${l.creditDays} days, limit ₹${(l.creditLimit / 100).toLocaleString('en-IN')}${l.blockOverdue ? ', overdue stops new credit' : ''}` });
  return { id: String(l._id), creditDays: l.creditDays, creditLimit: l.creditLimit, blockOverdue: l.blockOverdue };
}

/** A dealer's suppliers: the company, and each distributor that supplies it, with what it owes each. */
export async function suppliers(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  const company = await withCompany(ctx, p);
  if (p.kind !== 'dealer') return { items: [{ id: 'company', name: ctx.tenantName, ...company }] };
  // Its one assigned distributor, and any it bought from before and still owes (those it can only pay).
  const [links, bal] = await Promise.all([TradeLink.find({ tenantId: ctx.tenantId, dealerId: p.id }).lean(), tradeBalances(ctx, 'buyer', p.id)]);
  const current = links.find((l) => l.active);
  const former = links.filter((l) => !l.active && (bal.find((x) => sameId(x.partnerId, l.distributorId))?.balance || 0) > 0);
  const shown = [...(current ? [current] : []), ...former];
  // The distributor's name and how to reach it, read as the company (a dealer reads only its own record).
  const rows = shown.length ? await asCompany(() => TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: shown.map((l) => l.distributorId) } }).select('name code customerId').populate({ path: 'customerId', select: 'phone email city' }).lean()) : [];
  const ds = new Map(rows.map((r) => [String(r._id), r]));
  return {
    items: [
      // A dealer buys from the company on credit only once the company approves it (credit-gate.js): until then it pays in full.
      { id: 'company', name: ctx.tenantName, ...company, payInFull: !company.creditLimit },
      ...shown.map((l) => {
        const b = bal.find((x) => sameId(x.partnerId, l.distributorId));
        const d = ds.get(String(l.distributorId));
        return {
          id: String(l.distributorId), name: d?.name || '—', code: d?.code || '', assigned: l.active, phone: l.active ? d?.customerId?.phone || '' : '', email: l.active ? d?.customerId?.email || '' : '', city: d?.customerId?.city || '',
          owed: b?.balance || 0, billed: b?.billed || 0, overdue: { count: b?.overdueCount || 0, amount: b?.overdue || 0 },
          creditLimit: l.active ? l.creditLimit : 0, creditDays: l.creditDays, available: l.active && l.creditLimit ? l.creditLimit - (b?.balance || 0) : null,
        };
      }),
    ],
  };
}

/** Payments: to and from partners on the other side, and to the company. */
export async function payments(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const { skip, limit } = page(q);
  const [trade, total, company] = await Promise.all([
    TradePayment.find({ tenantId: ctx.tenantId, $or: [{ sellerId: p.id }, { buyerId: p.id }] }).sort({ paidAt: -1 }).skip(skip).limit(limit).lean(),
    TradePayment.countDocuments({ tenantId: ctx.tenantId, $or: [{ sellerId: p.id }, { buyerId: p.id }] }),
    p.customerId && (q.page || 1) === 1 ? Payment.find({ tenantId: ctx.tenantId, customerId: p.customerId }).sort({ receivedAt: -1 }).limit(25).populate({ path: 'docId', select: 'number' }).select('amount mode reference receivedAt docId').lean() : [],
  ]);
  const names = await partnerNames(ctx.tenantId, trade.flatMap((x) => [x.sellerId, x.buyerId]));
  return {
    trade: trade.map((x) => ({ ...paymentView(x), direction: sameId(x.sellerId, p.id) ? 'in' : 'out', other: names.get(String(sameId(x.sellerId, p.id) ? x.buyerId : x.sellerId))?.name || '—' })),
    total, page: q.page || 1, limit,
    company: company.map((x) => ({ id: String(x._id), amount: x.amount, mode: x.mode, reference: x.reference || '', paidAt: x.receivedAt, against: x.docId?.number || null })),
  };
}

// ------------------------------------------------------------------ reports

/** By month, for a period: what the partner bought and sold, and its best-selling products. */
export async function reports(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const to = q.to ? new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + DAY) : new Date();
  const from = q.from ? new Date(`${q.from}T00:00:00+05:30`) : new Date(to.getTime() - 180 * DAY);
  const t = { tenantId: ctx.tenantId };
  const month = (f) => ({ $dateToString: { format: '%Y-%m', date: f, timezone: 'Asia/Kolkata' } });
  const sold = p.kind === 'dealer'
    ? RetailSale.aggregate([{ $match: { ...t, dealerId: p.id, date: { $gte: from, $lt: to } } }, { $group: { _id: month('$date'), total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }])
    : TradeTransfer.aggregate([{ $match: { ...t, sellerId: p.id, state: { $ne: 'cancelled' }, date: { $gte: from, $lt: to } } }, { $group: { _id: month('$date'), total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]);
  const top = (p.kind === 'dealer' ? RetailSale : TradeTransfer).aggregate([
    { $match: { ...t, ...(p.kind === 'dealer' ? { dealerId: p.id } : { sellerId: p.id, state: { $ne: 'cancelled' } }), date: { $gte: from, $lt: to } } },
    { $unwind: '$lines' }, { $group: { _id: '$lines.productId', name: { $first: '$lines.name' }, qty: { $sum: '$lines.qty' }, total: { $sum: '$lines.total' } } }, { $sort: { total: -1 } }, { $limit: 10 },
  ]);
  const [bought, s, tp] = await Promise.all([
    TradeTransfer.aggregate([{ $match: { ...t, buyerId: p.id, state: { $ne: 'cancelled' }, date: { $gte: from, $lt: to } } }, { $group: { _id: month('$date'), total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
    sold, top,
  ]);
  const months = [...new Set([...bought, ...s].map((r) => r._id))].sort();
  return {
    // The days asked for (India time), as the screen words them: "From 1 Dec 2026 to 31 Dec 2026".
    from: ymdOf(from), to: ymdOf(q.to ? new Date(to.getTime() - DAY) : to),
    months: months.map((m) => ({ month: m, bought: bought.find((r) => r._id === m)?.total || 0, sold: s.find((r) => r._id === m)?.total || 0, sales: s.find((r) => r._id === m)?.n || 0 })),
    top: tp.map((r) => ({ productId: String(r._id), name: r.name, qty: r.qty, total: r.total })),
    soldLabel: p.kind === 'dealer' ? 'Retail sales' : 'Sales to dealers',
  };
}
