import { BillingDoc, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { computeTotals } from '../../utils/money.js';
import { assertId } from '../../middleware/auth.js';
import { createDoc, withTxn } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { asCompany } from '../../utils/tenantContext.js';
import { TradePartner, TradeLink, TradeTransfer, TradeOrder, ReturnNote, SerialUnit } from './model.js';
import { tellPartner, rs } from './notices.js';
import { ensureAccount, onReturn as rewardsOnReturn, tell as tellRewards } from '../rewards/engine.js';
import { checkForOrder } from '../rewards/coupons.js';
import { creditApprovedAmong } from './credit-gate.js';
import { idOf, sameId, page, me, partnerBrief, partnerNames, seriesNumber, assertAvailable, bumpStock, bumpOtherStock, addEvents, tellStaff, moveState, policyFor, takeIn } from './common.js';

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
  else await tellStaff(ctx.tenantId, 'billing.create', { ...notice, link: '/billing?tab=partners&view=orders' }, { about: p.id });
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
  // The company’s credit note, by its number (a partner reads only the credit notes made out to it).
  const cnIds = list.map((r) => r.creditNoteId).filter(Boolean);
  const cnNo = new Map((cnIds.length ? await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: cnIds } }).select('number').lean() : []).map((d) => [String(d._id), d.number]));
  // Staff: the units of a shortage still to decide that are in the company's stock again (a stock audit
  // found them), so they are credited, never said delivered; once decided, those it found then.
  const open = ctx.partner ? [] : list.filter((r) => r.kind === 'shortage' && r.state === 'requested');
  const asked = open.flatMap((r) => r.lines.flatMap((l) => l.serials || []));
  const unit = new Map(asked.length ? (await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: asked } }).select('serial ownerId toId transferId').lean()).map((u) => [u.serial, u]) : []);
  const foundOf = (r) => (r.kind !== 'shortage' ? [] : r.state === 'requested' ? r.lines.flatMap((l) => l.serials || []).filter((s) => foundFor(r, unit.get(s))) : r.foundSerials || []);
  return list.map((r) => ({
    id: String(r._id), number: r.number, kind: r.kind || 'return', state: r.state, amount: r.amount, reason: r.reason || '', createdAt: r.createdAt, decidedAt: r.decidedAt || null, decidedNote: r.decidedNote || '',
    transfer: { id: String(r.transferId), number: sale.get(String(r.transferId)) || '—' },
    buyer: { id: String(r.buyerId), name: names.get(String(r.buyerId))?.name || '—' },
    seller: r.sellerId ? { id: String(r.sellerId), name: names.get(String(r.sellerId))?.name || '—' } : { id: null, name: ctx.tenantName || 'The company' },
    lines: r.lines.map((l) => ({ productId: idOf(l.productId), name: l.name, qty: l.qty, rate: l.rate, gstRate: l.gstRate, total: l.total, serials: l.serials || [] })),
    hasCreditNote: Boolean(r.creditNoteId), creditNoteNumber: cnNo.get(String(r.creditNoteId)) || null,
    found: foundOf(r),
  }));
}

/**
 * A unit of shortage `r` found since in the company's own hands (a stock audit counted it): the
 * company's, and no longer on its way to the buyer on that sale. Wherever it is now (on the shelf, on
 * a move between the company's warehouses, missed by a later count), the buyer never got it there.
 */
const foundFor = (r, u) => Boolean(u) && u.ownerId == null && !(sameId(u.toId, r.buyerId) && sameId(u.transferId, r.transferId));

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
    const before = await ReturnNote.find({ tenantId: ctx.tenantId, transferId: t._id, ...TAKING }).session(session).lean();
    const lines = returnLines(t, before.map((x) => ({ ...x, lines: takenBy(x) })), input);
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
  else await tellStaff(ctx.tenantId, 'billing.edit', { ...notice, link: '/billing?tab=partners&view=returns' }, { about: p.id });
  await audit(ctx, 'partner.return', { entity: 'ReturnNote', entityId: r._id, summary: `${p.name} asked to return goods worth ${rs(r.amount)} against ${t.number}` });
  changed(ctx);
  return (await returnViews(ctx, [r.toObject()]))[0];
}

/** `qty` of a sale's (or a note's) line, as the sale priced it: at its rate, less its coupon discount, plus GST (paise). */
function lineValue(l, qty) {
  const gross = Math.round(qty * l.rate);
  const taxable = gross - Math.round((gross * (l.discountPct || 0)) / 100);
  return taxable + Math.round((taxable * l.gstRate) / 100);
}

/** The notes that take goods off a sale (asked for, accepted, or a shortage said delivered whose units a stock audit found, which were credited). */
const TAKING = { $or: [{ state: { $in: ['requested', 'accepted'] } }, { state: 'declined', 'foundSerials.0': { $exists: true } }] };

/**
 * What a note takes off its sale: all of it, or of a shortage said delivered only the units found in
 * the company's stock since it was reported (credited; the rest arrived and can still be returned).
 */
function takenBy(r) {
  if (r.state !== 'declined') return r.lines;
  const found = new Set(r.foundSerials || []);
  return r.lines.flatMap((l) => {
    const s = (l.serials || []).filter((x) => found.has(x));
    return s.length ? [{ ...(l.toObject ? l.toObject() : l), qty: s.length, serials: s, total: lineValue(l, s.length) }] : [];
  });
}

/**
 * The lines of a return against sale `t`, by what is left of it after the returns `before` (asked
 * for or accepted), at the sale's price. `missing`: the same for goods reported missing at the
 * receipt (J3); a shortage asked for or credited counts as gone, one said delivered does not (but
 * its units found in the company's stock, credited, do: `before` passes them through takenBy).
 * A product may be on more than one line of the sale (two prices, say): units with serial numbers
 * are priced on the line they were sold on, units without them from the first line on, after what
 * came back before. A line of the result is one line of the sale (`line`, its index), so one input
 * line may give two.
 */
export function returnLines(t, before, input, { missing = false } = {}) {
  const verb = missing ? 'reported missing' : 'returned';
  const back = new Map(); // per product: units already back (or on their way back)
  const onLine = new Map(); // per sale line: units without serial numbers on a note that names the line
  const loose = new Map(); // per product: those on older notes that do not name it (they took the first lines)
  const used = new Map(); // serial → the kind of note it is on
  const add = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
  for (const r of before) {
    for (const l of r.lines) {
      add(back, String(l.productId), l.qty);
      if (!l.serials?.length) {
        if (Number.isInteger(l.line)) add(onLine, l.line, l.qty);
        else add(loose, String(l.productId), l.qty);
      }
      for (const s of l.serials || []) used.set(s, r.kind || 'return');
    }
  }
  // At the sale line's price, with its coupon discount on the line (the same percentage as on the sale).
  const priced = (i, qty, serials) => {
    const sold = t.lines[i];
    const pct = sold.discountPct || 0;
    return { line: i, productId: sold.productId, name: sold.name, qty, rate: sold.rate, ...(pct ? { discountPct: pct } : {}), gstRate: sold.gstRate, total: lineValue(sold, qty), serials: serials?.length ? serials : undefined };
  };
  const out = [];
  for (const l of input.lines) {
    const k = String(l.productId);
    const sold = t.lines.map((x, i) => ({ x, i })).filter(({ x }) => String(x.productId) === k);
    if (!sold.length) throw ApiError.badRequest(`A product ${missing ? 'reported missing' : 'on the return'} is not on this purchase`);
    const { name } = sold[0].x;
    const left = sold.reduce((a, { x }) => a + x.qty, 0) - (back.get(k) || 0);
    if (l.qty > left) throw ApiError.badRequest(`${name}: at most ${Math.max(0, left)} can be ${verb} on ${t.number}`);
    const serials = [...new Set((l.serials || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
    if (serials.length && serials.length !== l.qty) throw ApiError.badRequest(`${name}: give one serial number per unit ${verb}, or none`);
    if (serials.length) {
      for (const s of serials) {
        if (!sold.some(({ x }) => (x.serials || []).includes(s))) throw ApiError.badRequest(`${s} was not on ${t.number}`);
        // On an earlier note, or given twice on this one (two lines of the same product).
        if (used.has(s)) throw ApiError.badRequest(`${s} is already on ${used.get(s) === 'shortage' ? 'a shortage note' : 'a return'}`);
        used.set(s, missing ? 'shortage' : 'return');
      }
      for (const { x, i } of sold) {
        const mine = serials.filter((s) => (x.serials || []).includes(s));
        if (mine.length) out.push(priced(i, mine.length, mine));
      }
    } else {
      // Units without serial numbers come off the sale's lines that have none, in order: what each has
      // left after the notes that name it, then after the older notes, which took the first lines.
      const plain = sold.filter(({ x }) => !x.serials?.length);
      if (!plain.length) throw ApiError.badRequest(`${name}: give the serial numbers of the units ${missing ? 'that did not arrive' : 'you return'}`);
      let skip = loose.get(k) || 0;
      const free = plain.map(({ x, i }) => {
        const f = Math.max(0, x.qty - (onLine.get(i) || 0));
        const s = Math.min(f, skip);
        skip -= s;
        return f - s;
      });
      const room = free.reduce((a, n) => a + n, 0);
      if (l.qty > room) throw ApiError.badRequest(`${name}: at most ${room} without serial numbers can be ${verb} on ${t.number}`);
      let need = l.qty;
      plain.forEach(({ i }, j) => {
        const take = Math.min(free[j], need);
        if (take) {
          out.push(priced(i, take));
          add(onLine, i, take); // the same product twice on one note takes the next units
        }
        need -= take;
      });
    }
    add(back, k, l.qty); // the same product twice on one note counts once over
  }
  return out;
}

export async function listReturns(ctx, f, q) {
  const { skip, limit } = page(q);
  // kind: returns only (older notes have no kind: they are returns) or shortages only.
  const kind = q.kind === 'shortage' ? { kind: 'shortage' } : q.kind === 'return' ? { kind: { $ne: 'shortage' } } : {};
  const filter = { tenantId: ctx.tenantId, ...f, ...kind, ...(q.state ? { state: q.state } : {}) };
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
  if (r.state !== 'requested') throw ApiError.conflict(`This ${r.kind === 'shortage' ? 'shortage' : 'return'} is already ${r.state}`);
  if (r.kind === 'shortage') return decideShortage(ctx, r, { accept, note });
  let t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: r.transferId });
  let back = null;
  let cn = null;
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
      const taken = await ReturnNote.find({ tenantId: ctx.tenantId, transferId: r.transferId, _id: { $ne: r._id }, $or: [{ state: 'accepted' }, { state: 'declined', 'foundSerials.0': { $exists: true } }] }).session(session).lean();
      const qtyOf = (lines, productId) => lines.filter((x) => sameId(x.productId, productId)).reduce((a, x) => a + x.qty, 0);
      for (const l of r.lines) {
        const left = qtyOf(t.lines, l.productId) - qtyOf(taken.flatMap(takenBy), l.productId);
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
        cn = await creditAgainstInvoice(ctx, t, r, buyer, {
          notes: `Return ${r.number} from ${buyer.name}${r.reason ? `: ${r.reason}` : ''}`,
          items: r.lines.map((l) => ({ productId: String(l.productId), name: l.name, qty: l.qty, unitPrice: l.rate, ...(l.discountPct ? { discountPct: l.discountPct } : {}), gstRate: l.gstRate, description: l.serials?.length ? `Serial no: ${l.serials.join(', ')}` : undefined })),
        }, session);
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
    body: accept ? `${rs(cn ? cn.totals.grandTotal : r.amount)} is credited to you against ${t?.number}.` : `${p ? p.name : ctx.tenantName}: ${note || 'declined'}`,
  });
  await audit(ctx, accept ? 'partner.return_accept' : 'partner.return_decline', { entity: 'ReturnNote', entityId: r._id, summary: `${accept ? 'Accepted' : 'Declined'} return ${r.number}` });
  // createDoc in the caller's transaction leaves its audit to the caller, once it has committed.
  if (cn) await audit(ctx, 'billing.create', { entity: 'BillingDoc', entityId: cn._id, summary: `Created credit note ${cn.number} for return ${r.number}` });
  if (accept && !p) emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  changed(ctx);
  return (await returnViews(ctx, [r.toObject()]))[0];
}

/**
 * A credit note against the company's invoice for sale `t`, for note `r` (the units in `items`: a
 * return, or a shortage credited in whole or in part), in the caller's transaction.
 * Rounded per invoice, not per note: the sale's credit notes together credit what their goods are
 * worth rounded to the rupee, as the invoice was, so a note's rounding never adds up with the next
 * one's (four units at ₹500.60 credited one at a time come to ₹2,002, not 4 × ₹501). `exact`: this one
 * to the paisa (a shortage: the credit is what it is worth). The sale's last units take what is left
 * on the invoice, so it is credited in full once everything is back or credited. A note's own
 * round-off is under ₹2 (shown as such); it is never refused for rounding alone, and never cut for
 * more than rounding: worth more than is left on the invoice (other credit notes took it, say),
 * createDoc refuses it, as it always did.
 * The invoice and the sale's credit notes are read in every branch: they are facts about one invoice,
 * as its amountCredited is (whoever decides, and whichever branch they are held to or viewing).
 */
async function creditAgainstInvoice(ctx, t, r, buyer, { items, notes, exact = false, ...rest }, session) {
  const inv = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: t.invoiceId }).setOptions({ allBranches: true }).select('totals.grandTotal amountCredited taxMode interState').session(session).lean();
  // The credit note's value as createDoc will work it out (a bill of supply carries no GST).
  const value = computeTotals(inv?.taxMode === 'bos' ? items.map((i) => ({ ...i, gstRate: 0 })) : items, { roundOff: false }).totals.grandTotal;
  let fit = { roundOff: !exact };
  if (inv) {
    // The sale's notes credited before this one, and their credit notes as issued (a cancelled one credits nothing).
    const before = await ReturnNote.find({ tenantId: ctx.tenantId, transferId: t._id, _id: { $ne: r._id }, $or: [{ state: 'accepted' }, { state: 'declined', 'foundSerials.0': { $exists: true } }] })
      .select('state lines foundSerials creditNoteId').session(session).lean();
    const ids = before.map((x) => x.creditNoteId).filter(Boolean);
    const cns = ids.length ? await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: ids }, type: 'credit_note', status: { $in: ['Issued', 'Sent'] } }).setOptions({ allBranches: true }).select('totals').session(session).lean() : [];
    // What their goods were worth (before any discount on the total or round-off), and what they credited.
    const worth = cns.reduce((a, d) => a + (d.totals.taxable || 0) + (d.totals.cgst || 0) + (d.totals.sgst || 0) + (d.totals.igst || 0), 0);
    const credited = cns.reduce((a, d) => a + (d.totals.grandTotal || 0), 0);
    // What they credited over their goods' worth (their rounding, before notes were rounded together): this one may give it back.
    const over = Math.max(0, credited - worth);
    const room = inv.totals.grandTotal - (inv.amountCredited || 0);
    const sold = t.lines.reduce((a, l) => a + l.qty, 0);
    const off = before.reduce((a, x) => a + takenBy(x).reduce((s, l) => s + l.qty, 0), 0) + items.reduce((a, i) => a + i.qty, 0);
    let target = exact ? value : Math.round((worth + value) / 100) * 100 - credited;
    // Nothing left of the sale to return or credit: what is left on the invoice, when only rounding is in the way.
    if (off >= sold && Math.abs(room - value) < 200) target = room;
    // Over what is left on the invoice by rounding alone: what is left. By more, it stays over, and createDoc refuses it.
    if (room > 0 && target > room && target - room < 200) target = room;
    if (target === value) fit = { roundOff: false };
    else if (target === Math.round(value / 100) * 100) fit = { roundOff: true };
    else if (target > value ? target - value < 200 : value - target < 100) fit = { roundOff: false, roundBy: target - value };
    // Less than its goods' worth by rounding only (its own, or the earlier notes' given back): off the total.
    // Anything else is not rounding: the note is valued as it is (and refused when it does not fit).
    else if (target >= 0 && target < value && value - target < 200 + over) fit = { roundOff: false, extraDiscount: value - target };
  }
  // A credit note is of the kind of GST its invoice was made with (the typed states of the customer may not say the same).
  return createDoc(ctx, { type: 'credit_note', customerId: String(buyer.customerId), againstDocId: String(t.invoiceId), issue: true, notes, items, ...(typeof inv?.interState === 'boolean' ? { interState: inv.interState } : {}), ...rest, ...fit }, { session });
}

/** A shortage's lines as credit note items, at the sale's prices; `words` say why on each. */
const shortItems = (lines, words) => lines.map((l) => ({
  productId: String(l.productId), name: l.name, qty: l.qty, unitPrice: l.rate, ...(l.discountPct ? { discountPct: l.discountPct } : {}), gstRate: l.gstRate,
  description: l.serials?.length ? `${words}, serial no: ${l.serials.join(', ')}` : words,
}));
const list = (xs) => `${xs.slice(0, 5).join(', ')}${xs.length > 5 ? ` and ${xs.length - 5} more` : ''}`;

/**
 * The seller decides a shortage reported at the receipt (J3), in one transaction, as a return is.
 *  - Credited (accept): the value comes off the bill (a credit note against the company's invoice, at
 *    the sale's prices, or a credit on the distributor's sale) and the reward points for those goods
 *    come back. Its units stay missing, written off: no stock moves (the seller's left at dispatch and
 *    none reached the buyer's), so the credit note moves none either. A unit found since in the
 *    company's own stock (a stock audit counted it) never left: credited, it stays in that stock
 *    (`foundSerials`, so the reports do not call it written off).
 *  - Delivered (decline, with why): the seller says they arrived, so they go into the buyer's stock
 *    as received on the day the shipment was (its warranty rules as at that receipt), the bill stands,
 *    and the buyer is told why. A unit found in the company's stock since cannot have been delivered:
 *    it is credited as above, in the same transaction, and the rest is delivered (a note whose units
 *    were all found is credited, not said delivered).
 */
async function decideShortage(ctx, r, { accept, note }) {
  const p = ctx.partner;
  if (!accept && !note) throw ApiError.badRequest('Say why: the buyer sees it');
  const buyer = await partnerBrief(ctx.tenantId, r.buyerId);
  if (!buyer) throw ApiError.notFound('Buyer not found');
  const serials = r.lines.flatMap((l) => l.serials || []);
  // Delivered units get their warranty policy as at a receipt: by product, category or brand.
  const policies = new Map();
  if (!accept && serials.length) {
    const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(r.lines.map((l) => String(l.productId)))].map(assertId) } }).select('brand category').lean();
    for (const x of products) policies.set(String(x._id), await policyFor(ctx.tenantId, x));
  }
  // Points come back for what is credited: all of it, or the units found when the rest is delivered.
  if (accept || serials.length) await ensureAccount(ctx.tenantId, r.buyerId);
  const by = p ? p.name : ctx.tenantName || 'The company';
  let t = null;
  let back = null;
  let cn = null;
  let found = [];
  let foundAmount = 0;
  const started = [];
  await withTxn(async (session) => {
    started.length = 0; // a transaction tried again starts over
    back = null;
    cn = null;
    found = [];
    foundAmount = 0;
    // The sale first (its returns and shortages are decided one at a time), then this note, once.
    await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: r.transferId }, { $set: { lastReturnAt: new Date() } }, { session });
    await moveState(ReturnNote, r, 'requested', accept ? 'accepted' : 'declined', session);
    t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: r.transferId }).session(session);
    if (!t) throw ApiError.notFound('Sale not found');
    // Each unit on the note: still missing on its way to the buyer on this sale, as reported (`waiting`),
    // or found since in the company's hands (a stock audit of its warehouse counted it; it never left),
    // wherever it is now (foundFor). Either way the buyer never got it on this sale, so it can be
    // credited; only a waiting one can be said delivered.
    const units = serials.length ? await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: serials } }).session(session) : [];
    const unit = new Map(units.map((u) => [u.serial, u]));
    const waiting = (u) => u.status === 'missing' && sameId(u.toId, r.buyerId) && sameId(u.transferId, r.transferId);
    found = serials.filter((s) => foundFor(r, unit.get(s)));
    const isFound = new Set(found);
    if (!accept) {
      const gone = serials.filter((s) => !unit.get(s) || (!waiting(unit.get(s)) && !isFound.has(s)));
      if (gone.length) throw ApiError.conflict(`No longer missing on ${t.number}: ${list(gone)}`);
      if (found.length && found.length >= r.lines.reduce((a, l) => a + l.qty, 0)) throw ApiError.conflict(`Found in the company's stock since it was reported, so not delivered: ${list(found)}. Credit the shortage instead`);
    }
    if (found.length) r.foundSerials = found;
    const ref = { kind: 'ReturnNote', id: r._id, number: r.number };
    const now = new Date();
    if (accept) {
      const lost = units.filter(waiting);
      for (const u of units) {
        // Written off: no longer on its way to the buyer. One found since keeps its place (and any later sale).
        if (!waiting(u) && !(sameId(u.toId, r.buyerId) && sameId(u.transferId, r.transferId))) continue;
        u.set({ toId: null });
        await saveAsSeller(u, session);
      }
      await addEvents(lost.map((u) => ({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'written_off', partnerId: p ? p.id : null, otherId: r.buyerId, ref, note: 'Credited as not delivered', by: ctx.userId })), session);
      if (p) {
        t.credited = (t.credited || 0) + r.amount;
        await t.save({ session });
      } else if (t.invoiceId) {
        // Line for line at the invoice's price, coupon discount and GST, not rounded to the rupee: the
        // credit is the note's amount to the paisa (or what is left on the invoice, when only its
        // rounding is in the way). No stock comes back: none arrived.
        cn = await creditAgainstInvoice(ctx, t, r, buyer, {
          exact: true, stockMode: 'none',
          notes: `Shortage ${r.number} on ${t.number}: not delivered to ${buyer.name}${r.reason ? ` (${r.reason})` : ''}`,
          items: shortItems(r.lines, 'Not delivered'),
        }, session);
        r.creditNoteId = cn._id;
      }
      // Partner Rewards: the points for goods that never arrived come back (CHANNEL_NETWORK_PLAN F1).
      back = await rewardsOnReturn(ctx, r, t, session);
    } else {
      // What arrived goes into the buyer's stock; a unit found in the company's stock stays there.
      for (const l of r.lines) {
        const came = l.qty - (l.serials || []).filter((s) => isFound.has(s)).length;
        if (came) await bumpOtherStock(ctx.tenantId, r.buyerId, l, { onHand: came }, session);
      }
      const holder = { id: r.buyerId, kind: buyer.kind };
      // Delivered with the shipment, as the seller says: received the day it was, for its grace period.
      const receivedAt = t.shipment?.receivedAt || now;
      const events = [];
      for (const u of units) {
        if (isFound.has(u.serial)) continue;
        // As at that receipt; a grace period over by now starts the warranty on the day it ended.
        const due = takeIn(u, holder, policies.get(String(u.productId)) || await policyFor(ctx.tenantId, { _id: u.productId }), now, t.date, receivedAt);
        await saveAsSeller(u, session);
        events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'received', partnerId: r.buyerId, otherId: p ? p.id : null, ref, note: `Delivered, as ${by} said`, by: ctx.userId });
        if (due) {
          started.push(u.serial);
          const w = u.warranty;
          events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, at: w.graceEndsAt, kind: 'warranty_auto', partnerId: r.buyerId, ref, note: w.startRule === 'dealer_purchase' ? `${w.graceMonths} months after the dealer's purchase` : `The ${w.graceMonths}-month grace period ended unsold` });
        }
      }
      // The buyer's own events: written as the company (a distributor's request may write only its own).
      await asCompany(() => addEvents(events, session));
      if (found.length) {
        // The units found are credited, as an accepted shortage's are, with their reward points.
        const part = { _id: r._id, number: r.number, kind: 'shortage', lines: takenBy({ state: 'declined', lines: r.lines, foundSerials: found }) };
        foundAmount = part.lines.reduce((a, l) => a + l.total, 0);
        if (p) {
          t.credited = (t.credited || 0) + foundAmount;
          await t.save({ session });
        } else if (t.invoiceId) {
          cn = await creditAgainstInvoice(ctx, t, r, buyer, {
            exact: true, stockMode: 'none',
            notes: `Shortage ${r.number} on ${t.number}: found in ${by}'s stock, so not delivered to ${buyer.name}`,
            items: shortItems(part.lines, 'Not delivered (found in our stock)'),
          }, session);
          r.creditNoteId = cn._id;
          foundAmount = cn.totals.grandTotal;
        }
        back = await rewardsOnReturn(ctx, part, t, session);
      }
    }
    r.set({ decidedAt: now, decidedNote: note });
    await r.save({ session });
  });
  if (back?.takenBack) await tellRewards(ctx, r.buyerId, 'taken_back', back.takenBack, `${r.number} (short on ${t.number})`);
  const them = found.length === 1 ? 'it' : 'them';
  await tellPartner(ctx.tenantId, { _id: r.buyerId }, {
    type: 'portal.shortage', title: `Shortage ${r.number} ${accept ? 'credited' : 'not accepted'}`, link: '/portal/buying?tab=returns',
    body: accept
      ? `${rs(cn ? cn.totals.grandTotal : r.amount)} is credited to you against ${t.number}${cn ? ` (credit note ${cn.number})` : ''}.`
      : `${by} says the goods were delivered: ${note}. They are in your stock now${found.length ? `, except ${list(found)}: found in ${by}'s stock, so not delivered. ${rs(foundAmount)} is credited to you for ${them}${cn ? ` (credit note ${cn.number})` : ''}` : ''}.`,
  });
  if (started.length) {
    const named = `${started.slice(0, 4).join(', ')}${started.length > 4 ? ` and ${started.length - 4} more` : ''}`;
    await tellPartner(ctx.tenantId, { _id: r.buyerId }, { type: 'portal.warranty', title: `Warranty started on ${started.length} unit${started.length === 1 ? '' : 's'} in your stock`, body: `Their grace period had already ended when ${r.number} was settled as delivered: ${named}. Their warranty runs from the day it ended.`, link: '/portal/warranty' });
  }
  const foundWords = found.length ? `; found in the company's stock since: ${list(found)}${accept ? '' : ` (credited, ${rs(foundAmount)})`}` : '';
  await audit(ctx, accept ? 'partner.shortage_credit' : 'partner.shortage_decline', { entity: 'ReturnNote', entityId: r._id, summary: `${accept ? 'Credited' : 'Did not accept'} shortage ${r.number} on ${t.number} (${rs(r.amount)})${note ? `: ${note}` : ''}${foundWords}` });
  // createDoc in the caller's transaction leaves its audit to the caller, once it has committed.
  if (cn) await audit(ctx, 'billing.create', { entity: 'BillingDoc', entityId: cn._id, summary: `Created credit note ${cn.number} for shortage ${r.number}` });
  if (cn || (accept && !p)) emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  changed(ctx);
  return (await returnViews(ctx, [r.toObject()]))[0];
}

/** A unit coming back from the buyer changes hands: saved as the company, for this checked return's units only. */
const saveAsSeller = (u, session) => asCompany(() => u.save({ session }));

/** Staff: the network's partners, for pickers. */
export async function partnerChoices(ctx) {
  const list = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: ['distributor', 'dealer'] }, status: 'active' }).sort({ name: 1 }).select('name kind customerId').lean();
  // A dealer the company has approved no credit for pays in full (credit-gate.js): the Send stock form offers it only that.
  const approved = await creditApprovedAmong(ctx.tenantId, list.filter((x) => x.kind === 'dealer').map((x) => x.customerId));
  return list.map((x) => ({ id: String(x._id), name: x.name, kind: x.kind, payInFull: x.kind === 'dealer' && !approved.has(String(x.customerId)) }));
}
