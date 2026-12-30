import { Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { createDoc, withTxn } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { asCompany } from '../../utils/tenantContext.js';
import { TradePartner, TradeLink, TradeTransfer, TradeOrder, ReturnNote, SerialUnit } from './model.js';
import { tellPartner, rs } from './notices.js';
import { ensureAccount, onReturn as rewardsOnReturn, tell as tellRewards } from '../rewards/engine.js';
import { checkForOrder } from '../rewards/coupons.js';
import { idOf, sameId, page, me, partnerBrief, partnerNames, seriesNumber, assertAvailable, bumpStock, bumpOtherStock, addEvents, tellStaff, moveState } from './common.js';

/**
 * Purchase requests (a distributor or dealer asks its supplier for stock) and returns (a buyer sends
 * goods back against a sale it received). Phase 4 of docs/PARTNER_NETWORK_PLAN.md.
 */
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });

// ------------------------------------------------------------------ purchase requests

async function orderViews(ctx, list) {
  const names = await partnerNames(ctx.tenantId, list.flatMap((o) => [o.buyerId, o.sellerId]));
  return list.map((o) => ({
    id: String(o._id), number: o.number, state: o.state, createdAt: o.createdAt, note: o.note || '', decidedNote: o.decidedNote || '', decidedAt: o.decidedAt || null,
    buyer: { id: String(o.buyerId), name: names.get(String(o.buyerId))?.name || '—', kind: names.get(String(o.buyerId))?.kind || null },
    seller: o.sellerId ? { id: String(o.sellerId), name: names.get(String(o.sellerId))?.name || '—' } : { id: null, name: ctx.tenantName || 'The company' },
    lines: o.lines.map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty })),
    items: o.lines.reduce((a, l) => a + l.qty, 0),
    transferId: idOf(o.transferId),
    couponCode: o.couponCode || '',
  }));
}

/** A distributor asks the company; a dealer asks the company or one of its distributors. */
export async function createOrder(ctx, input) {
  const p = me(ctx, 'distributor', 'dealer');
  let seller = null;
  if (input.sellerId) {
    if (p.kind !== 'dealer') throw ApiError.badRequest('A distributor orders from the company');
    const link = await TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p.id, distributorId: assertId(input.sellerId), active: true });
    if (!link) throw ApiError.badRequest('This distributor does not supply you');
    seller = await partnerBrief(ctx.tenantId, link.distributorId);
    if (seller?.status !== 'active') throw ApiError.conflict('This distributor is switched off');
  }
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) } }).select('name').lean();
  if (products.length !== ids.length) throw ApiError.badRequest('One or more products were not found');
  const name = new Map(products.map((x) => [String(x._id), x.name]));
  // A coupon the buyer picked (Partner Rewards F3): it must be one it may use with this supplier; the
  // supplier applies it on the sale, where the prices give its discount.
  const couponCode = input.couponCode ? await checkForOrder(ctx, input.couponCode, p.id, seller?._id || null) : undefined;
  const number = await seriesNumber(ctx, p.id, 'order', 'PO');
  const o = await TradeOrder.create({
    tenantId: ctx.tenantId, number, buyerId: p.id, sellerId: seller?._id || null, note: input.note, couponCode, createdBy: ctx.userId,
    lines: input.lines.map((l) => ({ productId: assertId(l.productId), name: name.get(l.productId), qty: l.qty })),
  });
  const items = o.lines.reduce((a, l) => a + l.qty, 0);
  const notice = { type: 'partner.order', title: `Order ${number} from ${p.name}`, body: `${items} item${items === 1 ? '' : 's'}${input.note ? `: ${input.note}` : ''}` };
  if (seller) await tellPartner(ctx.tenantId, { _id: seller._id }, { ...notice, link: '/portal/selling?tab=orders' });
  else await tellStaff(ctx.tenantId, 'billing.create', { ...notice, link: '/billing?tab=partners&view=orders' });
  await audit(ctx, 'partner.order', { entity: 'TradeOrder', entityId: o._id, summary: `${p.name} sent order ${number} to ${seller ? seller.name : 'the company'}` });
  changed(ctx);
  return (await orderViews(ctx, [o.toObject()]))[0];
}

export async function listOrders(ctx, f, q) {
  const { skip, limit } = page(q);
  const filter = { tenantId: ctx.tenantId, ...f, ...(q.state ? { state: q.state } : {}) };
  const [rows, total] = await Promise.all([TradeOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), TradeOrder.countDocuments(filter)]);
  return { items: await orderViews(ctx, rows), total, page: q.page || 1, limit };
}

export async function cancelOrder(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const o = await TradeOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(id), buyerId: p.id });
  if (!o) throw ApiError.notFound('Order not found');
  if (o.state !== 'sent') throw ApiError.conflict(`This order is already ${o.state}`);
  await moveState(TradeOrder, o, 'sent', 'cancelled'); // not while it is being sent or declined
  o.decidedAt = new Date();
  await o.save();
  await audit(ctx, 'partner.order_cancel', { entity: 'TradeOrder', entityId: o._id, summary: `${p.name} cancelled order ${o.number}` });
  changed(ctx);
  return (await orderViews(ctx, [o.toObject()]))[0];
}

/** The supplier (the company's staff, or the distributor) says no, with a reason. */
export async function declineOrder(ctx, id, { note }) {
  const p = ctx.partner;
  if (p && p.kind !== 'distributor') throw ApiError.forbidden('Not available for your account');
  const o = await TradeOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(id), sellerId: p ? p.id : null });
  if (!o) throw ApiError.notFound('Order not found');
  if (o.state !== 'sent') throw ApiError.conflict(`This order is already ${o.state}`);
  await moveState(TradeOrder, o, 'sent', 'declined');
  o.decidedAt = new Date();
  o.decidedNote = note;
  await o.save();
  await tellPartner(ctx.tenantId, { _id: o.buyerId }, { type: 'portal.order', title: `Order ${o.number} declined`, body: `${p ? p.name : ctx.tenantName}: ${note}`, link: '/portal/buying?tab=orders' });
  await audit(ctx, 'partner.order_decline', { entity: 'TradeOrder', entityId: o._id, summary: `Declined order ${o.number}: ${note}` });
  changed(ctx);
  return (await orderViews(ctx, [o.toObject()]))[0];
}

// ------------------------------------------------------------------ returns

async function returnViews(ctx, list) {
  const names = await partnerNames(ctx.tenantId, list.flatMap((r) => [r.buyerId, r.sellerId]));
  const sales = await TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: list.map((r) => r.transferId) } }).select('number').lean();
  const sale = new Map(sales.map((s) => [String(s._id), s.number]));
  return list.map((r) => ({
    id: String(r._id), number: r.number, state: r.state, amount: r.amount, reason: r.reason || '', createdAt: r.createdAt, decidedAt: r.decidedAt || null, decidedNote: r.decidedNote || '',
    transfer: { id: String(r.transferId), number: sale.get(String(r.transferId)) || '—' },
    buyer: { id: String(r.buyerId), name: names.get(String(r.buyerId))?.name || '—' },
    seller: r.sellerId ? { id: String(r.sellerId), name: names.get(String(r.sellerId))?.name || '—' } : { id: null, name: ctx.tenantName || 'The company' },
    lines: r.lines.map((l) => ({ productId: idOf(l.productId), name: l.name, qty: l.qty, rate: l.rate, gstRate: l.gstRate, total: l.total, serials: l.serials || [] })),
    hasCreditNote: Boolean(r.creditNoteId),
  }));
}

/** The buyer asks to send goods back against a sale it received: what it has of it in stock, at the sale's price. */
export async function requestReturn(ctx, input) {
  const p = me(ctx, 'distributor', 'dealer');
  const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(input.transferId), buyerId: p.id });
  if (!t) throw ApiError.notFound('Purchase not found');
  if (t.state !== 'received') throw ApiError.conflict('Goods are returned once they have been received');
  const number = await seriesNumber(ctx, p.id, 'return', 'RN');
  const r = await withTxn(async (session) => {
    // The sale first: a second return of it at the same time waits, then counts this one.
    await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: t._id }, { $set: { lastReturnAt: new Date() } }, { session });
    const before = await ReturnNote.find({ tenantId: ctx.tenantId, transferId: t._id, state: { $in: ['requested', 'accepted'] } }).session(session).lean();
    const lines = returnLines(t, before, input);
    await assertAvailable(ctx, p.id, lines);
    const serials = lines.flatMap((l) => l.serials || []);
    if (serials.length) {
      const n = await SerialUnit.countDocuments({ tenantId: ctx.tenantId, serial: { $in: serials }, ownerId: p.id, status: 'in_stock', heldBy: null });
      if (n !== serials.length) throw ApiError.badRequest('Some of these units are not in your stock (sold, on a sale, or with service)');
    }
    const [x] = await ReturnNote.create([{
      tenantId: ctx.tenantId, number, transferId: t._id, sellerId: t.sellerId || null, buyerId: p.id, lines,
      amount: lines.reduce((a, l) => a + l.total, 0), reason: input.reason, createdBy: ctx.userId,
    }], { session });
    return x;
  });
  const { lines } = r;
  const notice = { type: 'partner.return', title: `Return ${number} from ${p.name}`, body: `${lines.reduce((a, l) => a + l.qty, 0)} item(s) against ${t.number}, worth ${rs(r.amount)}: ${input.reason}` };
  if (t.sellerId) await tellPartner(ctx.tenantId, { _id: t.sellerId }, { ...notice, link: '/portal/selling?tab=returns' });
  else await tellStaff(ctx.tenantId, 'billing.edit', { ...notice, link: '/billing?tab=partners&view=returns' });
  await audit(ctx, 'partner.return', { entity: 'ReturnNote', entityId: r._id, summary: `${p.name} asked to return goods worth ${rs(r.amount)} against ${t.number}` });
  changed(ctx);
  return (await returnViews(ctx, [r.toObject()]))[0];
}

/** The lines of a return against sale `t`, by what is left of it after the returns `before`, at the sale's price. */
function returnLines(t, before, input) {
  const back = new Map();
  for (const r of before) for (const l of r.lines) back.set(String(l.productId), (back.get(String(l.productId)) || 0) + l.qty);
  const used = new Set(before.flatMap((r) => r.lines.flatMap((l) => l.serials || [])));
  return input.lines.map((l) => {
    const sold = t.lines.find((x) => String(x.productId) === l.productId);
    if (!sold) throw ApiError.badRequest('A product on the return is not on this purchase');
    const left = sold.qty - (back.get(l.productId) || 0);
    if (l.qty > left) throw ApiError.badRequest(`${sold.name}: at most ${left} can still be returned on ${t.number}`);
    back.set(l.productId, (back.get(l.productId) || 0) + l.qty); // the same product twice on one return counts once over
    const serials = [...new Set((l.serials || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
    if (serials.length && serials.length !== l.qty) throw ApiError.badRequest(`${sold.name}: give one serial number per unit returned, or none`);
    for (const s of serials) {
      if (!(sold.serials || []).includes(s)) throw ApiError.badRequest(`${s} was not on ${t.number}`);
      if (used.has(s)) throw ApiError.badRequest(`${s} is already on a return`);
    }
    if ((sold.serials || []).length && !serials.length) throw ApiError.badRequest(`${sold.name}: give the serial numbers of the units you return`);
    // At the sale's price, with its coupon discount on the line (the same percentage as on the sale).
    const pct = sold.discountPct || 0;
    const gross = Math.round(l.qty * sold.rate);
    const taxable = gross - Math.round((gross * pct) / 100);
    const total = taxable + Math.round((taxable * sold.gstRate) / 100);
    return { productId: sold.productId, name: sold.name, qty: l.qty, rate: sold.rate, ...(pct ? { discountPct: pct } : {}), gstRate: sold.gstRate, total, serials: serials.length ? serials : undefined };
  });
}

export async function listReturns(ctx, f, q) {
  const { skip, limit } = page(q);
  const filter = { tenantId: ctx.tenantId, ...f, ...(q.state ? { state: q.state } : {}) };
  const [rows, total] = await Promise.all([ReturnNote.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), ReturnNote.countDocuments(filter)]);
  return { items: await returnViews(ctx, rows), total, page: q.page || 1, limit };
}

/**
 * The seller decides a return. Accepted, in one transaction: the goods leave the buyer's stock and
 * come back to the seller (a distributor's stock, or the company's through a credit note against its
 * invoice, which also lowers what the buyer owes), and the units go back with them.
 */
export async function decideReturn(ctx, id, { accept, note }) {
  const p = ctx.partner;
  if (p && p.kind !== 'distributor') throw ApiError.forbidden('Not available for your account');
  const r = await ReturnNote.findOne({ tenantId: ctx.tenantId, _id: assertId(id), sellerId: p ? p.id : null });
  if (!r) throw ApiError.notFound('Return not found');
  if (r.state !== 'requested') throw ApiError.conflict(`This return is already ${r.state}`);
  let t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: r.transferId });
  let back = null;
  if (!accept) {
    await moveState(ReturnNote, r, 'requested', 'declined');
    r.set({ decidedAt: new Date(), decidedNote: note });
    await r.save();
  } else {
    const buyer = await partnerBrief(ctx.tenantId, r.buyerId);
    await ensureAccount(ctx.tenantId, r.buyerId);
    await withTxn(async (session) => {
      // The sale first (returns of one sale are decided one at a time), then this return, once.
      await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: r.transferId }, { $set: { lastReturnAt: new Date() } }, { session });
      await moveState(ReturnNote, r, 'requested', 'accepted', session);
      t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: r.transferId }).session(session);
      // Never more back than was sold, whatever was asked for meanwhile.
      const taken = await ReturnNote.find({ tenantId: ctx.tenantId, transferId: r.transferId, state: 'accepted', _id: { $ne: r._id } }).session(session).lean();
      const qtyOf = (lines, productId) => lines.filter((x) => sameId(x.productId, productId)).reduce((a, x) => a + x.qty, 0);
      for (const l of r.lines) {
        const left = qtyOf(t.lines, l.productId) - qtyOf(taken.flatMap((x) => x.lines), l.productId);
        if (qtyOf(r.lines, l.productId) > left) throw ApiError.conflict(`${l.name}: only ${Math.max(0, left)} more can come back on ${t.number}`);
      }
      for (const l of r.lines) {
        await bumpOtherStock(ctx.tenantId, r.buyerId, l, { onHand: -l.qty }, session);
        if (p) await bumpStock(ctx.tenantId, p.id, l, { onHand: l.qty }, session);
      }
      const serials = r.lines.flatMap((l) => l.serials || []);
      if (serials.length) {
        const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: serials } }).session(session);
        for (const u of units) {
          if (!sameId(u.ownerId, r.buyerId) || u.status !== 'in_stock' || u.heldBy) throw ApiError.conflict(`${u.serial} is no longer in the buyer's stock`);
          u.set({ ownerId: p ? p.id : null, status: p ? 'in_stock' : 'returned', receivedAt: new Date(), transferId: t._id });
          await saveAsSeller(u, session);
        }
        await addEvents(units.map((u) => ({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'returned', partnerId: p ? p.id : null, otherId: r.buyerId, ref: { kind: 'ReturnNote', id: r._id, number: r.number }, by: ctx.userId })), session);
      }
      if (p) {
        t.credited = (t.credited || 0) + r.amount;
        await t.save({ session });
      } else if (t.invoiceId) {
        const cn = await createDoc(ctx, {
          type: 'credit_note', customerId: String(buyer.customerId), againstDocId: String(t.invoiceId), issue: true, notes: `Return ${r.number} from ${buyer.name}${r.reason ? `: ${r.reason}` : ''}`,
          items: r.lines.map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty, unitPrice: l.rate, ...(l.discountPct ? { discountPct: l.discountPct } : {}), gstRate: l.gstRate, description: l.serials?.length ? `Serial no: ${l.serials.join(', ')}` : undefined })),
        }, { session });
        r.creditNoteId = cn._id;
      }
      r.set({ decidedAt: new Date(), decidedNote: note });
      await r.save({ session });
      // Partner Rewards: the returned units' points come back (CHANNEL_NETWORK_PLAN F1).
      back = await rewardsOnReturn(ctx, r, t, session);
    });
  }
  if (back?.takenBack) await tellRewards(ctx, r.buyerId, 'taken_back', back.takenBack, `${r.number} (returned against ${t.number})`);
  await tellPartner(ctx.tenantId, { _id: r.buyerId }, {
    type: 'portal.return', title: `Return ${r.number} ${accept ? 'accepted' : 'declined'}`, link: '/portal/buying?tab=returns',
    body: accept ? `${rs(r.amount)} is credited to you against ${t?.number}.` : `${p ? p.name : ctx.tenantName}: ${note || 'declined'}`,
  });
  await audit(ctx, accept ? 'partner.return_accept' : 'partner.return_decline', { entity: 'ReturnNote', entityId: r._id, summary: `${accept ? 'Accepted' : 'Declined'} return ${r.number}` });
  if (accept && !p) emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  changed(ctx);
  return (await returnViews(ctx, [r.toObject()]))[0];
}

/** A unit coming back from the buyer changes hands: saved as the company, for this checked return's units only. */
const saveAsSeller = (u, session) => asCompany(() => u.save({ session }));

/** Staff: the network's partners, for pickers. */
export async function partnerChoices(ctx) {
  const list = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: ['distributor', 'dealer'] }, status: 'active' }).sort({ name: 1 }).select('name kind').lean();
  return list.map((x) => ({ id: String(x._id), name: x.name, kind: x.kind }));
}
