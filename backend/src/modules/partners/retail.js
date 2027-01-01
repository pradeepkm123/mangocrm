import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { withTxn } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { RetailSale, SerialUnit, TradeLink } from './model.js';
import { rs } from './notices.js';
import { page, me, seriesNumber, buildLines, assertAvailable, assertOwnUnits, bumpStock, addEvents, policyFor, startWarranty, warrantyState, addDays, tellSuperAdmins } from './common.js';
import { customerOfBill, notice as tellCustomer } from '../mypages/service.js';

/**
 * A dealer's retail billing (phase 4): a sale to an end customer takes the goods out of its stock;
 * each serialised unit is sold to that customer and its warranty starts (Option A: at this sale,
 * unless the dealer's grace period ended first, in which case it started then).
 */
const view = (s, units = []) => ({
  id: String(s._id), number: s.number, date: s.date,
  customer: { name: s.customer?.name || '', phone: s.customer?.phone || '', email: s.customer?.email || '', address: s.customer?.address || '' },
  total: s.totals?.grandTotal || 0, taxable: s.totals?.taxable || 0, tax: s.totals?.tax || 0, paid: s.paid || 0, mode: s.mode, note: s.note || '',
  items: s.lines.reduce((a, l) => a + l.qty, 0),
  lines: s.lines.map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty, rate: l.rate, gstRate: l.gstRate, total: l.total, serials: l.serials || [] })),
  warranties: units.map((u) => ({ serial: u.serial, name: u.name, ...warrantyState(u.warranty) })),
});

export async function createRetailSale(ctx, input) {
  const p = me(ctx, 'dealer');
  const { lines, totals } = await buildLines(ctx, input.lines);
  await assertAvailable(ctx, p.id, lines);
  await assertOwnUnits(ctx, p.id, lines);
  const now = new Date();
  // Backdating a bill is book-keeping; dating it ahead would push its units' warranty out.
  if (input.date && input.date > addDays(now, 1)) throw ApiError.badRequest('A retail bill cannot be dated in the future');
  const date = input.date || now;
  const number = await seriesNumber(ctx, p.id, 'retail', 'R', date);
  const paid = Math.min(input.paid ?? totals.grandTotal, totals.grandTotal);
  // The distributor that supplies the dealer now keeps the right to read this bill, whoever supplies it later (dealer-sales.js).
  const supplier = await TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p.id, active: true }).select('distributorId').lean();
  const out = await withTxn(async (session) => {
    const [s] = await RetailSale.create([{ tenantId: ctx.tenantId, number, dealerId: p.id, supplierId: supplier?.distributorId || null, date, customer: input.customer, lines, totals, paid, mode: input.mode || 'Cash', note: input.note, createdBy: ctx.userId }], { session });
    const events = [];
    const units = [];
    for (const l of lines) {
      await bumpStock(ctx.tenantId, p.id, l, { onHand: -l.qty }, session);
      if (!l.serials?.length) continue;
      // Read in the transaction: a unit sold a moment ago by another bill is not here, and this one stops.
      const list = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: l.serials }, ownerId: p.id, status: 'in_stock', heldBy: null }).session(session);
      if (list.length !== l.serials.length) throw ApiError.conflict(`${l.name}: some of these serial numbers were just sold or put on a sale. Refresh and try again.`);
      for (const u of list) {
        if (!u.warranty?.months) u.set('warranty', { ...(await policyFor(ctx.tenantId, { _id: l.productId })), graceEndsAt: null });
        u.set({ status: 'sold', soldAt: date, retailSaleId: s._id, customer: { name: input.customer.name, phone: input.customer.phone || '' } });
        // The warranty starts no earlier than the dealer had the unit, and no later than today.
        const starts = new Date(Math.min(Math.max(+date, +(u.receivedAt || date)), +now));
        const how = startWarranty(u, starts, 'sale');
        await u.save({ session });
        units.push(u);
        const ref = { kind: 'RetailSale', id: s._id, number };
        events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'sold', partnerId: p.id, ref, note: `Sold to ${input.customer.name}`, by: ctx.userId });
        if (how) events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'warranty_started', partnerId: p.id, ref, note: how === 'grace' ? 'Started when the grace period ended' : 'Started at the sale', by: ctx.userId });
      }
    }
    await addEvents(events, session);
    return { s, units };
  });
  await audit(ctx, 'partner.retail', { entity: 'RetailSale', entityId: out.s._id, summary: `${p.name} sold ${number} to ${input.customer.name} (${rs(totals.grandTotal)})` });
  // The brief's events (19.1): a dealer's sales invoice to the Super Admin; a warranty started to its
  // holder, the customer, on their pages if they have signed in there.
  const items = lines.reduce((a, l) => a + l.qty, 0);
  await tellSuperAdmins(ctx.tenantId, { type: 'partner.retail', title: `${p.name} billed ${input.customer.name}: ${number}`, body: `${rs(totals.grandTotal)} for ${items} item${items === 1 ? '' : 's'}.`, link: '/network-reports?r=end_customer' });
  const started = out.units.filter((u) => u.warranty?.startedAt && u.warranty?.endsAt);
  const holder = started.length ? await customerOfBill(ctx, input.customer) : null;
  if (holder) {
    const names = [...new Set(started.map((u) => u.name).filter(Boolean))].slice(0, 3).join(', ');
    await tellCustomer(ctx.tenantId, holder._id, { title: `Warranty started on ${started.length === 1 ? started[0].serial : `${started.length} products`}`, body: `${names || 'Your purchase'} from ${p.name}: see each warranty in My products.`, link: '/' });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });
  return view(out.s, out.units);
}

export async function listRetail(ctx, q) {
  const p = me(ctx, 'dealer');
  const f = { tenantId: ctx.tenantId, dealerId: p.id };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    f.$or = [{ number: rx }, { 'customer.name': rx }, { 'customer.phone': rx }, { 'lines.serials': String(q.q).trim().toUpperCase() }];
  }
  const { skip, limit } = page(q);
  const [rows, total] = await Promise.all([RetailSale.find(f).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).lean(), RetailSale.countDocuments(f)]);
  return { items: rows.map((s) => view(s)), total, page: q.page || 1, limit };
}

export async function getRetail(ctx, id) {
  const p = me(ctx, 'dealer');
  const s = await RetailSale.findOne({ tenantId: ctx.tenantId, _id: assertId(id), dealerId: p.id }).lean();
  if (!s) throw ApiError.notFound('Sale not found');
  const units = await SerialUnit.find({ tenantId: ctx.tenantId, retailSaleId: s._id }).select('serial name warranty').lean();
  return view(s, units);
}

/** The dealer's end customers, from its retail bills: one row per phone number (or name). */
export async function retailCustomers(ctx, q) {
  const p = me(ctx, 'dealer');
  const match = { tenantId: ctx.tenantId, dealerId: p.id };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    match.$or = [{ 'customer.name': rx }, { 'customer.phone': rx }];
  }
  const rows = await RetailSale.aggregate([
    { $match: match },
    { $sort: { date: -1 } },
    { $group: { _id: { $ifNull: [{ $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$customer.phone', ''] } }, 0] }, '$customer.phone', null] }, { $toLower: '$customer.name' }] }, name: { $first: '$customer.name' }, phone: { $first: '$customer.phone' }, email: { $first: '$customer.email' }, address: { $first: '$customer.address' }, bills: { $sum: 1 }, total: { $sum: '$totals.grandTotal' }, last: { $first: '$date' } } },
    { $sort: { last: -1 } },
    { $limit: 200 },
  ]);
  return { items: rows.map((r) => ({ key: String(r._id), name: r.name || '', phone: r.phone || '', email: r.email || '', address: r.address || '', bills: r.bills, total: r.total, last: r.last })) };
}
