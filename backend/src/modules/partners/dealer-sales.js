import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { asCompany } from '../../utils/tenantContext.js';
import { ymdBounds } from '../billing-plus/util.js';
import { RetailSale, SerialUnit, TradeLink } from './model.js';
import { me, page, partnerNames, warrantyState } from './common.js';

/**
 * A distributor sees the bills its dealers make to their end customers, and nobody else does but the company: another distributor never
 * sees them, and a dealer sees only its own (retail.js). Each bill is stamped with the distributor that supplied the dealer when it was
 * made (supplierId), so a dealer moved to another distributor leaves its earlier bills with the first and gives the second only the
 * later ones. A bill made before that was kept has no stamp: it belongs to the distributor whose link with the dealer held on its day.
 * The company's staff read them all in Network reports (downstream.js). The bill is the dealer's invoice: the customer it names, the
 * products and their serial numbers, the total and what was paid.
 */

/** The dealers this distributor has supplied (now or before). With `dealerId`: that one, or not found. */
async function ownLinks(ctx, p, dealerId) {
  const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId: p.id, ...(dealerId ? { dealerId: assertId(dealerId) } : {}) }).select('dealerId createdAt active endedAt').lean();
  if (dealerId && !links.length) throw ApiError.notFound('Dealer not found');
  return links;
}
/** The filter for the bills this distributor may read: the ones stamped with it, and older ones from the days a link of its own held. */
const ofDistributor = (tenantId, p, links, dealerId) => ({
  tenantId,
  ...(dealerId ? { dealerId: assertId(dealerId) } : {}),
  $or: [
    { supplierId: p.id },
    ...(links.length ? [{ supplierId: null, $or: links.map((l) => ({ dealerId: l.dealerId, date: { $gte: l.createdAt, ...(!l.active && l.endedAt ? { $lt: l.endedAt } : {}) } })) }] : []),
  ],
});

const view = (s, dealerName, units = []) => ({
  id: String(s._id), number: s.number, date: s.date, dealer: { id: String(s.dealerId), name: dealerName || '—' },
  customer: { name: s.customer?.name || '', phone: s.customer?.phone || '', email: s.customer?.email || '', address: s.customer?.address || '' },
  total: s.totals?.grandTotal || 0, taxable: s.totals?.taxable || 0, tax: s.totals?.tax || 0, paid: s.paid || 0, mode: s.mode, note: s.note || '',
  items: s.lines.reduce((a, l) => a + l.qty, 0),
  lines: s.lines.map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty, rate: l.rate, gstRate: l.gstRate, total: l.total, serials: l.serials || [] })),
  warranties: units.map((u) => ({ serial: u.serial, name: u.name, ...warrantyState(u.warranty) })),
});

/** The bills of this distributor's dealers, newest first: all of them, or one dealer's; by a search (number, customer, phone, serial) and days. */
export async function listDealerRetail(ctx, q = {}) {
  const p = me(ctx, 'distributor');
  const links = await ownLinks(ctx, p, q.dealerId);
  const f = ofDistributor(ctx.tenantId, p, links, q.dealerId);
  const and = [];
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    and.push({ $or: [{ number: rx }, { 'customer.name': rx }, { 'customer.phone': rx }, { 'lines.serials': String(q.q).trim().toUpperCase() }] });
  }
  if (q.from || q.to) {
    const b = ymdBounds(q, { defaultFrom: null });
    and.push({ date: { ...(b.from ? { $gte: b.from } : {}), ...(q.to ? { $lt: b.to } : {}) } });
  }
  if (and.length) f.$and = and;
  const { skip, limit } = page(q);
  // The bills are the dealers' own records: read as the company, after the windows above hold them to this distributor's dealers.
  const [rows, total, sum] = await asCompany(() => Promise.all([
    RetailSale.find(f).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    RetailSale.countDocuments(f),
    RetailSale.aggregate([{ $match: f }, { $group: { _id: null, bills: { $sum: 1 }, amount: { $sum: '$totals.grandTotal' }, paid: { $sum: '$paid' } } }]),
  ]));
  const names = await partnerNames(ctx.tenantId, rows.map((r) => r.dealerId));
  return {
    items: rows.map((s) => view(s, names.get(String(s.dealerId))?.name)), total, page: q.page || 1, limit,
    summary: { bills: sum[0]?.bills || 0, amount: sum[0]?.amount || 0, paid: sum[0]?.paid || 0 },
  };
}

/** One bill of one of this distributor's dealers (made while it supplied the dealer), with the warranty of each serial number on it. */
export async function getDealerRetail(ctx, id) {
  const p = me(ctx, 'distributor');
  const links = await ownLinks(ctx, p);
  const s = await asCompany(() => RetailSale.findOne({ ...ofDistributor(ctx.tenantId, p, links), _id: assertId(id) }).lean());
  if (!s) throw ApiError.notFound('Sale not found');
  const [units, names] = await Promise.all([
    asCompany(() => SerialUnit.find({ tenantId: ctx.tenantId, retailSaleId: s._id }).select('serial name warranty').lean()),
    partnerNames(ctx.tenantId, [s.dealerId]),
  ]);
  return view(s, names.get(String(s.dealerId))?.name, units);
}
