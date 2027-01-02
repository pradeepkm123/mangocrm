import { BillingDoc, Customer, Product, Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { clampCreditDays } from '../../utils/creditDays.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { createDoc, setDocStatus, withTxn } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { TradePartner, TradeLink, TradeTransfer, TradeOrder, TradePayment, ReturnNote, SerialUnit } from './model.js';
import { tellPartner, rs, dayIst } from './notices.js';
import { returnLines } from './orders.js';
import { sideOf, trackingOf } from './track.js';
import { onCredit, endOfDay } from '../billing-plus/monthly-credit.js';
import { interStateOf } from '../billing-plus/identity.js';
import { creditApproved, NO_CREDIT, noCreditText } from './credit-gate.js';
import { prepareCheck, saveCheck } from '../payproof/checks.js';
import { recordSalesThrough } from '../procure/sales.js';
import { planDispatch, saveDispatch, settleQuietly, tell as tellRewards } from '../rewards/engine.js';
import { companySaleOnCredit, couponFor, discountLines, giveBackCoupon, pctOf, useCoupon } from '../rewards/coupons.js';
import { beforeDispatch, cancelRewards, dispatchRewards, giveGift, prepareRewards, receiveRewards, recordOf, rewardsOf, toldOfDispatch, toldOfSale } from '../rewards/sale.js';
import { fillRates } from '../pricing/engine.js';
import { unitsLeft } from '../stores/split.js';
import {
  DAY, addDays, idOf, sameId, page, me, partnerBrief, partnerNames, seriesNumber, buildLines, assertAvailable, assertOwnUnits,
  bumpStock, bumpOtherStock, addEvents, policyFor, takeIn, tellStaff, moveState, holdUnits, releaseUnits, atCompany, notSendable, totalsOf,
} from './common.js';

/**
 * Sales inside the network (docs/PARTNER_NETWORK_PLAN.md, phases 3 and 4). A TradeTransfer is the
 * one shared record of a sale: the seller's invoice and the buyer's purchase.
 *  - The company sells to a distributor or dealer: its own invoice is made in the same MongoDB
 *    transaction (books, GST and reports as today; the invoice moves the company's stock).
 *  - A distributor sells to one of its dealers: the transfer is the invoice; the money is on it.
 * Stock: packed (reserved at a partner seller) → dispatched (out of the seller, incoming at the
 * buyer) → received (in the buyer's stock). Serial numbers move with the units, each move recorded.
 */

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });
const dueOf = (t, inv) => (t.sellerId ? Math.max(0, (t.totals?.grandTotal || 0) - (t.paid || 0) - (t.credited || 0))
  : inv ? Math.max(0, (inv.totals?.grandTotal || 0) - (inv.amountPaid || 0) - (inv.amountCredited || 0)) : 0);
/** A partner's sale, net of what was paid and credited on it (negative when a return exceeds what was left). */
const net = (t) => (t.totals?.grandTotal || 0) - (t.paid || 0) - (t.credited || 0);

/** Invoices of the company's sales, by id (for their money). */
async function invoicesOf(ctx, transfers) {
  const ids = transfers.map((t) => t.invoiceId).filter(Boolean);
  if (!ids.length) return new Map();
  const docs = await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('number status totals amountPaid amountCredited dueDate').lean();
  return new Map(docs.map((d) => [String(d._id), d]));
}

/** One sale as either side sees it. `lines` with their serial numbers; never the company's notes or costs. */
export async function transferViews(ctx, list, { lines = false } = {}) {
  const [names, invs, given] = await Promise.all([
    partnerNames(ctx.tenantId, list.flatMap((t) => [t.sellerId, t.buyerId])), invoicesOf(ctx, list),
    // What the sale gave its buyer (points, a bonus, a gift): on a sale's own page, not on the lists.
    lines ? rewardsOf(ctx, list.filter((t) => !t.sellerId)) : new Map(),
  ]);
  const now = new Date();
  return list.map((t) => {
    const inv = t.invoiceId ? invs.get(String(t.invoiceId)) : null;
    const total = t.totals?.grandTotal || 0;
    const balance = t.state === 'cancelled' ? 0 : dueOf(t, inv);
    const dueDate = inv?.dueDate || t.dueDate || null;
    return {
      id: String(t._id), number: t.number, date: t.date, dueDate, state: t.state,
      // Bought on credit (due after the day of the sale) or paid in full at once (due the same day); null when no due day is set.
      payment: !dueDate ? null : onCredit(t.date, dueDate) ? 'credit' : 'full',
      seller: t.sellerId ? { id: String(t.sellerId), name: names.get(String(t.sellerId))?.name || '—' } : { id: null, name: ctx.tenantName || 'The company' },
      buyer: { id: String(t.buyerId), name: names.get(String(t.buyerId))?.name || '—', kind: names.get(String(t.buyerId))?.kind || null },
      invoice: inv ? { id: String(t.invoiceId), number: inv.number, status: inv.status } : null,
      orderId: idOf(t.orderId),
      total, taxable: t.totals?.taxable || 0, tax: t.totals?.tax || 0,
      paid: t.sellerId ? t.paid || 0 : inv ? inv.amountPaid || 0 : 0,
      credited: t.sellerId ? t.credited || 0 : inv ? inv.amountCredited || 0 : 0,
      balance, overdue: balance > 0 && dueDate && new Date(dueDate) < now,
      items: t.lines.reduce((a, l) => a + l.qty, 0),
      shipment: {
        courier: t.shipment?.courier || '', docket: t.shipment?.docket || '', challanNo: t.shipment?.challanNo || '', vehicle: t.shipment?.vehicle || '', note: t.shipment?.note || '',
        dispatchedAt: t.shipment?.dispatchedAt || null, expectedAt: t.shipment?.expectedAt || null, receivedAt: t.shipment?.receivedAt || null,
        tracking: trackingOf(t, sideOf(ctx, t)),
      },
      buyerRef: t.buyerRef || '', note: t.note || '',
      creditOverride: t.creditOverride?.at ? { at: t.creditOverride.at, reason: t.creditOverride.reason || '' } : null,
      coupon: t.coupon?.code ? { code: t.coupon.code, name: t.coupon.name || '', discount: t.coupon.discount || 0 } : null,
      ...(lines ? { rewards: given.get(String(t._id)) || null } : {}),
      ...(lines ? { lines: t.lines.map((l) => ({ productId: String(l.productId), name: l.name, hsn: l.hsn || '', unit: l.unit || '', qty: l.qty, rate: l.rate, gstRate: l.gstRate, discount: l.discount || 0, taxable: l.taxable, tax: l.tax, total: l.total, serials: l.serials || [], batch: l.batch || '', priceList: l.priceList?.name || null })) } : {}),
    };
  });
}
export const transferView = async (ctx, t) => (await transferViews(ctx, [t], { lines: true }))[0];

// ------------------------------------------------------------------ credit between partners

/**
 * The credit position of a dealer with its distributor, by the link's terms: what is owed (sales
 * not paid, less advances), what is overdue, and whether a new sale of `amount` is within terms.
 */
export async function linkCredit(ctx, link, amount = 0) {
  const now = new Date();
  const [open, adv] = await Promise.all([
    TradeTransfer.find({ tenantId: ctx.tenantId, sellerId: link.distributorId, buyerId: link.dealerId, state: { $ne: 'cancelled' } }).select('number sellerId totals paid credited dueDate').lean(),
    TradePayment.aggregate([{ $match: { tenantId: ctx.tenantId, sellerId: link.distributorId, buyerId: link.dealerId, reversedAt: null } }, { $group: { _id: null, t: { $sum: '$unallocated' } } }]),
  ]);
  // What the dealer owes: every sale less what was paid and credited on it (a return beyond a sale's
  // balance is money in the dealer's favour), less advances. The same figure as the statement's.
  const owed = open.reduce((a, t) => a + net(t), 0) - (adv[0]?.t || 0);
  const late = open.filter((t) => dueOf(t) > 0 && t.dueDate && t.dueDate < now);
  const overLimit = link.creditLimit > 0 && owed + amount > link.creditLimit;
  const overdueBlock = Boolean(link.blockOverdue) && late.length > 0;
  const why = overLimit
    ? `This sale takes the dealer over the credit limit you set (owed ${rs(owed)}, limit ${rs(link.creditLimit)})`
    : overdueBlock ? `The dealer has ${late.length} overdue sale${late.length === 1 ? '' : 's'} with you` : '';
  return {
    outstanding: owed, creditLimit: link.creditLimit || 0, creditDays: link.creditDays || 0, blockOverdue: Boolean(link.blockOverdue),
    available: link.creditLimit > 0 ? link.creditLimit - owed : null,
    overdue: { n: late.length, amount: late.reduce((a, t) => a + dueOf(t), 0), bills: late.slice(0, 5).map((t) => ({ id: String(t._id), number: t.number, dueDate: t.dueDate, balance: dueOf(t) })) },
    overLimit, overdueBlock, blocked: overLimit || overdueBlock, why,
  };
}

// ------------------------------------------------------------------ the company sells

/** The company sends stock to a distributor or dealer: its invoice and the shared sale, in one transaction. */
export async function sendFromCompany(ctx, input) {
  const buyer = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(input.buyerId), kind: { $in: ['distributor', 'dealer'] } });
  if (!buyer) throw ApiError.notFound('Partner not found');
  if (buyer.status !== 'active') throw ApiError.conflict(`${buyer.name} is switched off`);
  // A line without a rate takes the company's price list for this buyer (phase H1), else the list price.
  const priced = await fillRates(ctx.tenantId, { sellerId: null, buyer: { id: buyer._id, kind: buyer.kind }, lines: input.lines });
  const { lines } = await buildLines(ctx, priced, { defaultRate: true });
  await assertCompanyUnits(ctx, lines);
  // A dealer buys on credit only once the company has approved credit for it; until then it pays in full (credit-gate.js).
  // Nothing said about payment is full payment for such a dealer, and credit (asked for, or a due date after today) is refused.
  const fullOnly = buyer.kind === 'dealer' && !(await creditApproved(ctx.tenantId, buyer.customerId));
  if (fullOnly && (input.payment === 'credit' || (input.payment === undefined && onCredit(new Date(), input.dueDate)))) throw new ApiError(409, NO_CREDIT, noCreditText(buyer.name));
  const payment = input.payment ?? (fullOnly ? 'full' : undefined);
  let order = null;
  if (input.orderId) {
    order = await TradeOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(input.orderId), buyerId: buyer._id, sellerId: null, state: 'sent' });
    if (!order) throw ApiError.badRequest('This order is not open any more');
  }
  // A coupon (Partner Rewards F3): the one given, or the one the buyer picked on its order ('' for none).
  const code = input.couponCode !== undefined ? input.couponCode : order?.couponCode;
  const applied = code ? await couponFor(ctx, { code, buyerId: buyer._id, sellerId: null, lines, credit: await companySaleOnCredit(ctx, buyer, { payment, dueDate: input.dueDate }) }) : null;
  const pct = lines.map((l, i) => (applied?.perLine[i] ? pctOf(applied.perLine[i], Math.round(l.qty * l.rate)) : 0));
  const notes = [input.note, applied && `Coupon ${applied.coupon.code} (${applied.coupon.name}): ${applied.offer}, before GST`].filter(Boolean).join('\n') || undefined;
  // Bonus points and a gift the person gives with the sale (rewards/sale.js); the gift is taken out of the gift stock with the sale.
  const given = await prepareRewards(ctx, buyer, input.rewards);
  // The kind of GST comes from the two GSTINs' states (the place of supply printed on the partner's copy is the GSTIN's state too), not from the
  // free-text state of the customer, which may be empty or spelled another way; when a GSTIN cannot be read the typed states decide, as before.
  const [org, cust] = await Promise.all([Tenant.findById(ctx.tenantId).select('settings.gstin').lean(), Customer.findOne({ tenantId: ctx.tenantId, _id: buyer.customerId }).select('gstin').lean()]);
  const interState = interStateOf(org?.settings?.gstin, cust?.gstin);
  const saleDay = new Date();
  const { doc, t, gift } = await withTxn(async (session) => {
    if (order) await moveState(TradeOrder, order, 'sent', 'fulfilled', session); // an order is sent once
    const d = await createDoc(ctx, {
      type: 'invoice', customerId: String(buyer.customerId), saveAs: 'final', notes,
      // Full payment: dated and due the same day, so it is not bought on credit. It is due by the end of that day (India time), so it
      // reads "due today" and is not overdue, nor stops new credit, before the day is over.
      ...(payment === 'full' ? { date: saleDay, dueDate: endOfDay(saleDay) } : { dueDate: input.dueDate }),
      reference: order ? `Order ${order.number} from ${buyer.name}` : `Stock sent to ${buyer.name}`,
      ...(interState === null ? {} : { interState }),
      items: lines.map((l, i) => ({
        productId: String(l.productId), name: l.name, hsn: l.hsn, unit: l.unit, qty: l.qty, unitPrice: l.rate, gstRate: l.gstRate, ...(pct[i] ? { discountPct: pct[i] } : {}),
        description: [l.serials?.length ? `Serial no: ${l.serials.join(', ')}` : '', l.batch ? `Batch ${l.batch}` : ''].filter(Boolean).join('\n') || undefined,
      })),
    }, { creditCheck: true, session });
    const tl = lines.map((l, i) => {
      const it = d.items[i];
      return { ...l, taxable: it.taxable, tax: (it.cgst || 0) + (it.sgst || 0) + (it.igst || 0), total: it.total, ...(it.discount ? { discount: it.discount, discountPct: pct[i] } : {}) };
    });
    // The invoice's own discount on each line is the coupon's (a paisa either way from the percentage).
    const discount = tl.reduce((a, l) => a + (l.discount || 0), 0);
    const [x] = await TradeTransfer.create([{
      tenantId: ctx.tenantId, key: `inv:${d._id}`, number: d.number, sellerId: null, buyerId: buyer._id, invoiceId: d._id, orderId: order?._id || null,
      date: d.date, dueDate: d.dueDate, lines: tl,
      totals: { taxable: d.totals.taxable, tax: (d.totals.cgst || 0) + (d.totals.sgst || 0) + (d.totals.igst || 0), grandTotal: d.totals.grandTotal },
      ...(applied ? { coupon: { couponId: applied.coupon._id, code: applied.coupon.code, name: applied.coupon.name, discount } } : {}),
      ...(given ? { rewards: recordOf(given) } : {}),
      note: input.note, createdBy: ctx.userId,
    }], { session });
    if (applied) await useCoupon(ctx, applied, x, discount, session);
    const giftOrder = given?.gift ? await giveGift(ctx, buyer, x, given.gift, session) : null;
    if (order) { order.transferId = x._id; order.decidedAt = new Date(); await order.save({ session }); }
    return { doc: d, t: x, gift: giftOrder };
  });
  await audit(ctx, 'billing.create', { entity: 'BillingDoc', entityId: doc._id, summary: `Created invoice ${doc.number} for stock sent to ${buyer.name}` });
  await audit(ctx, 'partner.sale', { entity: 'TradeTransfer', entityId: t._id, summary: `Packed ${t.number} for ${buyer.name} (${rs(t.totals.grandTotal)})` });
  await toldOfSale(ctx, buyer, t, gift);
  await tellPartner(ctx.tenantId, { _id: buyer._id }, {
    type: 'portal.sale', title: `New invoice ${doc.number}`, link: `/portal/buying/${t._id}`,
    body: `${ctx.tenantName} invoiced ${rs(doc.totals.grandTotal)}${order ? ` for your order ${order.number}` : ''}. It is being packed; you will be told when it is dispatched.`,
  });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  changed(ctx);
  return transferView(ctx, t);
}

/**
 * Serial numbers the company sends: not already out in the network, nor on another of its sales, nor
 * on a shortage still to be decided (J3: reported missing at a receipt, then found in the company's
 * stock by a stock audit). That shortage is decided first, so the unit's points on its last sale come
 * back before a new sale earns any on it.
 */
async function assertCompanyUnits(ctx, lines, { exceptTransfer } = {}) {
  const serials = lines.flatMap((l) => l.serials || []);
  if (!serials.length) return;
  const open = await ReturnNote.findOne({ tenantId: ctx.tenantId, kind: 'shortage', state: 'requested', 'lines.serials': { $in: serials } }).select('number lines.serials').lean();
  if (open) {
    const on = open.lines.flatMap((l) => l.serials || []).filter((s) => serials.includes(s));
    throw ApiError.conflict(`On shortage ${open.number}, still to be decided: ${on.slice(0, 5).join(', ')}${on.length > 5 ? ` and ${on.length - 5} more` : ''}. Decide it first`);
  }
  // Units the company holds (in its stock, passed if inspected, or returned to it), or ones new to the
  // register; never one waiting for inspection, in quarantine, or out with a partner.
  const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: serials } }).select('serial ownerId status storeTransferId').lean();
  const blocked = units.filter((u) => !atCompany(u));
  if (blocked.length) throw ApiError.conflict(notSendable(blocked));
  // A serial typed with a space is in the register without it (goods receipts take spaces out).
  const spaced = serials.filter((s) => /\s/.test(s));
  if (spaced.length) {
    const bare = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: spaced.map((s) => s.replace(/\s+/g, '')) } }).select('serial').lean();
    if (bare.length) throw ApiError.badRequest(`Type these serial numbers without spaces: ${bare.map((u) => u.serial).slice(0, 5).join(', ')}`);
  }
  const busy = await TradeTransfer.findOne({ tenantId: ctx.tenantId, sellerId: null, state: 'packed', 'lines.serials': { $in: serials }, ...(exceptTransfer ? { _id: { $ne: exceptTransfer } } : {}) }).select('number').lean();
  if (busy) throw ApiError.conflict(`Some of these serial numbers are already on ${busy.number}`);
}

// ------------------------------------------------------------------ a distributor sells to its dealer

export async function sellToDealer(ctx, input) {
  const p = me(ctx, 'distributor');
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, distributorId: p.id, dealerId: assertId(input.buyerId), active: true });
  if (!link) throw ApiError.badRequest('This dealer is not one of yours');
  const dealer = await partnerBrief(ctx.tenantId, link.dealerId);
  if (!dealer || dealer.status !== 'active') throw ApiError.conflict('This dealer is switched off');
  // A line without a rate takes the distributor's own price for this dealer (phase H1), else it must be typed.
  const priced = await fillRates(ctx.tenantId, { sellerId: p.id, buyer: { id: link.dealerId, kind: 'dealer' }, lines: input.lines, date: input.date });
  let { lines, totals } = await buildLines(ctx, priced);
  await assertAvailable(ctx, p.id, lines);
  await assertOwnUnits(ctx, p.id, lines);
  let order = null;
  if (input.orderId) {
    order = await TradeOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(input.orderId), buyerId: link.dealerId, sellerId: p.id, state: 'sent' });
    if (!order) throw ApiError.badRequest('This order is not open any more');
  }
  // A coupon (Partner Rewards F3), only one this distributor has agreed to: its discount lowers the lines' value before GST.
  const code = input.couponCode !== undefined ? input.couponCode : order?.couponCode;
  const applied = code ? await couponFor(ctx, { code, buyerId: link.dealerId, sellerId: p.id, lines, credit: clampCreditDays(link.creditDays) > 0 }) : null;
  if (applied) {
    lines = discountLines(lines, applied.perLine);
    totals = totalsOf(lines);
  }
  const date = input.date || new Date();
  const number = await seriesNumber(ctx, p.id, 'sale', 'S', date);
  // Due the link's credit days after the sale, never more than 30 (a link stored with more, before the limit, is cut here).
  const dueOn = addDays(date, clampCreditDays(link.creditDays));
  let credit;
  const t = await withTxn(async (session) => {
    // The link first: a second sale to this dealer at the same time waits for this one, then checks
    // its credit (and its stock, and its serials) against this one's.
    await TradeLink.updateOne({ tenantId: ctx.tenantId, _id: link._id }, { $set: { lastSaleAt: new Date() } }, { session });
    if (order) await moveState(TradeOrder, order, 'sent', 'fulfilled', session);
    credit = await linkCredit(ctx, link, totals.grandTotal);
    if (credit.blocked && !input.overrideCredit) throw new ApiError(409, 'CREDIT_LIMIT', `${credit.why}. Sell anyway only if you accept the risk.`, { credit });
    const [x] = await TradeTransfer.create([{
      tenantId: ctx.tenantId, key: `p:${p.id}:sale:${number}`, number, sellerId: p.id, buyerId: link.dealerId, orderId: order?._id || null,
      date, dueDate: dueOn, lines, totals, note: input.note, createdBy: ctx.userId,
      ...(credit.blocked ? { creditOverride: { by: ctx.userId, at: new Date(), reason: input.overrideReason || credit.why } } : {}),
      ...(applied ? { coupon: { couponId: applied.coupon._id, code: applied.coupon.code, name: applied.coupon.name, discount: applied.discount } } : {}),
    }], { session });
    if (applied) await useCoupon(ctx, applied, x, applied.discount, session);
    for (const l of lines) await bumpStock(ctx.tenantId, p.id, l, { reserved: l.qty }, session);
    await holdUnits(ctx, p.id, lines, x._id, session);
    if (order) { order.transferId = x._id; order.decidedAt = new Date(); await order.save({ session }); }
    return x;
  });
  if (credit.blocked) await audit(ctx, 'partner.credit_override', { entity: 'TradeTransfer', entityId: t._id, summary: `${p.name} sold ${number} to ${dealer.name} beyond its credit terms: ${credit.why}` });
  await audit(ctx, 'partner.sale', { entity: 'TradeTransfer', entityId: t._id, summary: `${p.name} packed ${number} for ${dealer.name} (${rs(totals.grandTotal)})` });
  await tellPartner(ctx.tenantId, { _id: link.dealerId }, {
    type: 'portal.sale', title: `New bill ${number} from ${p.name}`, link: `/portal/buying/${t._id}`,
    body: `${p.name} billed you ${rs(totals.grandTotal)}${order ? ` for your order ${order.number}` : ''}, due ${dayIst(dueOn)}.`,
  });
  changed(ctx);
  return transferView(ctx, t);
}

// ------------------------------------------------------------------ dispatch, receive, cancel

/** The seller's sale: a partner's own (portal), or the company's (staff). */
async function sellersSale(ctx, id) {
  const p = ctx.partner;
  const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(id), sellerId: p ? p.id : null });
  if (!t) throw ApiError.notFound('Sale not found');
  return t;
}

export async function dispatchTransfer(ctx, id, input) {
  const p = ctx.partner;
  const t = await sellersSale(ctx, id);
  if (t.state !== 'packed') throw ApiError.conflict(`This sale is already ${t.state}`);
  if (p) await assertOwnUnits(ctx, p.id, t.lines, { exceptTransfer: t._id });
  else await assertCompanyUnits(ctx, t.lines, { exceptTransfer: t._id });
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: t.lines.map((l) => l.productId) } }).select('brand category').lean();
  const prod = new Map(products.map((x) => [String(x._id), x]));
  const sellerId = p ? p.id : null;
  // Partner Rewards (CHANNEL_NETWORK_PLAN F1): what the sale earns its buyer, worked out before the transaction.
  const rewards = await planDispatch(ctx, t);
  await beforeDispatch(ctx, t);
  let earned = null;
  let withSale = null; // bonus points and the gift given with the company's sale (rewards/sale.js)
  await withTxn(async (session) => {
    await moveState(TradeTransfer, t, 'packed', 'dispatched', session); // dispatched once
    t.set('shipment', { ...(t.shipment?.toObject?.() || {}), ...input, dispatchedAt: input.dispatchedAt || new Date() });
    await t.save({ session });
    const events = [];
    const fromVendors = []; // the company's units bought on purchase orders: sales-through for their vendors
    const leaving = []; // the company's units kept in a warehouse other than the main one
    for (const l of t.lines) {
      if (p) await bumpStock(ctx.tenantId, p.id, l, { reserved: -l.qty, onHand: -l.qty }, session);
      await bumpOtherStock(ctx.tenantId, t.buyerId, l, { incoming: l.qty }, session);
      for (const s of l.serials || []) {
        let u = await SerialUnit.findOne({ tenantId: ctx.tenantId, serial: s, ...(p ? { ownerId: p.id, status: 'in_stock', heldBy: { $in: [t._id, null] } } : {}) }).session(session);
        if (p && !u) throw ApiError.conflict(`${s} is no longer in your stock`);
        // The company sends a unit new to the register, one in its stock or one returned to it; never one
        // waiting for inspection, in quarantine, or out with a partner.
        if (!p && u && !atCompany(u)) throw ApiError.conflict(notSendable([u]));
        if (!u) u = new SerialUnit({ tenantId: ctx.tenantId, serial: s, trail: [] });
        if (!p && u.vendorId) fromVendors.push({ u, l });
        if (!p && u.warehouseId) leaving.push({ warehouseId: u.warehouseId, productId: l.productId, name: l.name });
        const x = prod.get(String(l.productId));
        u.set({ productId: l.productId, name: l.name, brand: x?.brand || u.brand, category: x?.category || u.category, toId: t.buyerId, status: 'in_transit', transferId: t._id, heldBy: null });
        // Leaving the company's warehouses: a unit that comes back is in the main one (modules/stores).
        if (!p) u.set({ ownerId: null, warehouseId: null, bin: undefined });
        u.trail.addToSet(t.buyerId);
        await u.save({ session });
        events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: s, kind: 'sent', partnerId: sellerId, otherId: t.buyerId, ref: { kind: 'TradeTransfer', id: t._id, number: t.number }, by: ctx.userId });
      }
    }
    await addEvents(events, session);
    if (fromVendors.length) await recordSalesThrough(ctx, t, fromVendors, session);
    // The sale took them off the main warehouse's figure; they left another one (modules/stores).
    if (leaving.length) await unitsLeft(ctx, leaving, { kind: 'TradeTransfer', id: t._id, label: t.number }, session);
    earned = await saveDispatch(ctx, t, rewards, session);
    withSale = await dispatchRewards(ctx, t, session);
  });
  if (earned) await tellRewards(ctx, t.buyerId, earned.counted ? 'counted' : 'waiting', earned.counted || earned.waiting, t.number);
  await toldOfDispatch(ctx, t, withSale);
  // Already paid (an advance): its points count now.
  if (earned?.waiting) await settleQuietly(ctx, { transferIds: [t._id] });
  const from = p ? p.name : ctx.tenantName;
  const items = t.lines.reduce((a, l) => a + l.qty, 0);
  await audit(ctx, 'partner.dispatch', { entity: 'TradeTransfer', entityId: t._id, summary: `Dispatched ${t.number}${t.shipment?.docket ? ` (docket ${t.shipment.docket})` : ''}` });
  await tellPartner(ctx.tenantId, { _id: t.buyerId }, {
    type: 'portal.dispatch', title: `Shipment dispatched: ${t.number}`, link: `/portal/buying/${t._id}`,
    body: `${from} sent ${items} item${items === 1 ? '' : 's'}${t.shipment?.courier ? ` by ${t.shipment.courier}` : ''}${t.shipment?.docket ? `, docket ${t.shipment.docket}` : ''}. Mark it received when it arrives.`,
  });
  changed(ctx);
  return transferView(ctx, t);
}

/**
 * The buyer marks a shipment received (optionally scanning its serial numbers to check them). What
 * did not arrive is listed with it (J3): it stays out of the buyer's stock, its units are missing, and
 * a shortage note at the sale's price goes to the seller, who credits it or says it was delivered.
 */
export async function receiveTransfer(ctx, id, input = {}) {
  const p = me(ctx, 'distributor', 'dealer');
  const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(id), buyerId: p.id });
  if (!t) throw ApiError.notFound('Purchase not found');
  if (t.state !== 'dispatched') throw ApiError.conflict(t.state === 'packed' ? 'This has not been dispatched yet' : `This is already ${t.state}`);
  const expected = t.lines.flatMap((l) => l.serials || []);
  const short = input.short?.length ? returnLines(t, [], { lines: input.short }, { missing: true }) : [];
  const shortSerials = new Set(short.flatMap((l) => l.serials || []));
  if (short.length && short.reduce((a, l) => a + l.qty, 0) >= t.lines.reduce((a, l) => a + l.qty, 0)) throw ApiError.badRequest('Nothing arrived? Leave it as dispatched and write to the seller about it');
  if (input.serials?.length) {
    const got = new Set(input.serials.map((s) => String(s).trim().toUpperCase()).filter(Boolean));
    const both = [...got].filter((s) => shortSerials.has(s));
    if (both.length) throw ApiError.badRequest(`Scanned and reported missing: ${both.slice(0, 5).join(', ')}`);
    const missing = expected.filter((s) => !got.has(s) && !shortSerials.has(s));
    const extra = [...got].filter((s) => !expected.includes(s));
    if (missing.length || extra.length) {
      throw new ApiError(400, 'SERIAL_MISMATCH', [missing.length && `Not scanned: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}`, extra.length && `Not on this shipment: ${extra.slice(0, 5).join(', ')}`].filter(Boolean).join('. '), { missing, extra });
    }
  }
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: t.lines.map((l) => l.productId) } }).select('brand category').lean();
  const policies = new Map();
  for (const x of products) policies.set(String(x._id), await policyFor(ctx.tenantId, x));
  const now = new Date();
  const started = [];
  const shortNumber = short.length ? await seriesNumber(ctx, p.id, 'shortage', 'SH') : null;
  let note = null;
  await withTxn(async (session) => {
    started.length = 0; // a transaction tried again starts over
    await moveState(TradeTransfer, t, 'dispatched', 'received', session); // received once
    const left = new Map();
    for (const l of short) left.set(String(l.productId), (left.get(String(l.productId)) || 0) + l.qty);
    t.set('shipment.receivedAt', now);
    t.set('shipment.receivedBy', ctx.userId);
    t.set('shipment.status', 'received');
    // Set, not pushed: a transaction that is tried again must not add the step twice.
    t.set('shipment.trail', [...(t.shipment.trail || []).filter((x) => x.status !== 'received').map((x) => x.toObject?.() ?? x), { status: 'received', at: now, by: 'buyer', byName: ctx.userName || '' }]);
    await t.save({ session });
    const events = [];
    const marked = new Set();
    for (const l of t.lines) {
      // Short goods never come into the buyer's stock. Stock is kept by product, so with a product on
      // two lines it does not matter which line they come off: the product's total is right.
      const k = String(l.productId);
      const gone = Math.min(l.qty, left.get(k) || 0);
      left.set(k, (left.get(k) || 0) - gone);
      await bumpStock(ctx.tenantId, p.id, l, { incoming: -l.qty, onHand: l.qty - gone }, session);
      if (!l.serials?.length) continue;
      const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: l.serials }, toId: p.id, status: 'in_transit' }).session(session);
      for (const u of units) {
        const ref = { kind: 'TradeTransfer', id: t._id, number: t.number };
        if (shortSerials.has(u.serial)) {
          // Missing: still on its way to the buyer as far as the record goes, until the seller decides.
          u.set({ status: 'missing' });
          await asCompany(() => u.save({ session }));
          marked.add(u.serial);
          events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'missing', partnerId: p.id, otherId: t.sellerId || null, ref, note: `Did not arrive (${shortNumber})`, by: ctx.userId });
          continue;
        }
        // Under the brief's rule the months count from the date of the sale to the dealer (12.2); a sale
        // dated that far back (or 0 months) starts its warranty now, on its day.
        const due = takeIn(u, p, policies.get(String(l.productId)) || await policyFor(ctx.tenantId, { _id: l.productId }), now, t.date);
        // The unit changes hands: saved as the company, for this checked shipment's units only.
        await asCompany(() => u.save({ session }));
        events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'received', partnerId: p.id, otherId: t.sellerId || null, ref, by: ctx.userId });
        if (due) started.push(u.serial);
        if (due) events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, at: u.warranty.graceEndsAt, kind: 'warranty_auto', partnerId: p.id, ref, note: `${u.warranty.graceMonths} months after the dealer's purchase` });
      }
    }
    // A unit reported missing is one on its way to the buyer on this sale: the seller decides its note by it.
    const notHere = [...shortSerials].filter((s) => !marked.has(s));
    if (notHere.length) throw ApiError.conflict(`Not on its way to you on ${t.number}: ${notHere.slice(0, 5).join(', ')}${notHere.length > 5 ? ` and ${notHere.length - 5} more` : ''}`);
    await addEvents(events, session);
    if (short.length) {
      [note] = await ReturnNote.create([{
        tenantId: ctx.tenantId, number: shortNumber, kind: 'shortage', transferId: t._id, sellerId: t.sellerId || null, buyerId: p.id, lines: short,
        amount: short.reduce((a, l) => a + l.total, 0), reason: input.shortReason || 'Did not arrive', createdBy: ctx.userId,
      }], { session });
    }
  });
  await audit(ctx, 'partner.receive', { entity: 'TradeTransfer', entityId: t._id, summary: `${p.name} received ${t.number}${note ? `, ${note.lines.reduce((a, l) => a + l.qty, 0)} short (${note.number})` : ''}` });
  await receiveRewards(ctx, t).catch(() => undefined); // the gift that came in the shipment is received with it
  if (note) {
    const n = note.lines.reduce((a, l) => a + l.qty, 0);
    const notice = { type: 'partner.shortage', title: `Shortage ${note.number} on ${t.number} from ${p.name}`, body: `${n} item${n === 1 ? '' : 's'} did not arrive, worth ${rs(note.amount)}: ${note.reason}. Credit it, or say it was delivered.` };
    if (t.sellerId) await tellPartner(ctx.tenantId, { _id: t.sellerId }, { ...notice, link: '/portal/selling?tab=returns' });
    else await tellStaff(ctx.tenantId, 'billing.edit', { ...notice, link: '/billing?tab=partners&view=returns' }, { about: p.id });
    await audit(ctx, 'partner.shortage', { entity: 'ReturnNote', entityId: note._id, summary: `${p.name} reported ${n} item${n === 1 ? '' : 's'} short on ${t.number} (${rs(note.amount)})` });
  }
  // Warranty started at the receipt (19.1, the holder): the dealer's logins hear of it as from the 6-hourly job.
  if (started.length) {
    const list = `${started.slice(0, 4).join(', ')}${started.length > 4 ? ` and ${started.length - 4} more` : ''}`;
    await tellPartner(ctx.tenantId, { _id: p.id }, { type: 'portal.warranty', title: `Warranty started on ${started.length} unit${started.length === 1 ? '' : 's'} in your stock`, body: `The months after your purchase had already passed when ${t.number} arrived: ${list}. Their warranty runs from that day.`, link: '/portal/warranty' });
  }
  const shortWords = note ? `, ${note.lines.reduce((a, l) => a + l.qty, 0)} item(s) short: see ${note.number}` : '';
  if (t.sellerId) {
    await tellPartner(ctx.tenantId, { _id: t.sellerId }, { type: 'portal.received', title: `${p.name} received ${t.number}`, body: `The shipment arrived on ${dayIst(now)}${shortWords}.`, link: `/portal/selling/${t._id}` });
  } else if (t.createdBy) {
    await asCompany(() => notify(ctx.tenantId, t.createdBy, { type: 'partner.received', title: `${p.name} received ${t.number}`, body: `The stock you sent arrived on ${dayIst(now)}${shortWords}.`, link: `/billing?tab=partners&view=sales` }));
  }
  changed(ctx);
  return transferView(ctx, t);
}

/** A sale not dispatched yet is cancelled: its reserved stock is free again (the company's invoice is cancelled). */
export async function cancelTransfer(ctx, id) {
  const p = ctx.partner;
  const t = await sellersSale(ctx, id);
  if (t.state !== 'packed') throw ApiError.conflict('Only a sale that has not been dispatched can be cancelled. Once it is received, the buyer sends a return.');
  if (!p && t.invoiceId) {
    const inv = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: t.invoiceId }).select('status');
    // Its own transaction (it gives the company's stock back); refused while the invoice has payments.
    if (inv && inv.status !== 'Cancelled') await setDocStatus(ctx, String(t.invoiceId), { status: 'Cancelled' });
  }
  await withTxn(async (session) => {
    await moveState(TradeTransfer, t, 'packed', 'cancelled', session); // cancelled once
    await giveBackCoupon(ctx, t, session); // its coupon's use comes back
    await cancelRewards(ctx, t, session); // the gift reserved with it goes back to the gift stock
    if (p) for (const l of t.lines) await bumpStock(ctx.tenantId, p.id, l, { reserved: -l.qty }, session);
    if (p) await releaseUnits(ctx, t._id, session);
    if (t.orderId) await TradeOrder.updateOne({ tenantId: ctx.tenantId, _id: t.orderId, state: 'fulfilled' }, { $set: { state: 'sent', transferId: null } }, { session });
  });
  await audit(ctx, 'partner.cancel', { entity: 'TradeTransfer', entityId: t._id, summary: `Cancelled ${t.number}` });
  await tellPartner(ctx.tenantId, { _id: t.buyerId }, { type: 'portal.sale', title: `${t.number} was cancelled`, body: `${p ? p.name : ctx.tenantName} cancelled it before dispatch.`, link: '/portal/buying' });
  changed(ctx);
  return transferView(ctx, t);
}

// ------------------------------------------------------------------ payments between partners

/**
 * A distributor records money its dealer paid: spread over the sales chosen (else the oldest due
 * first); the rest is an advance. Its transaction reference and proof are checked (modules/payproof).
 * `fromCheck` (set by the server, never by the client): the dealer reported this payment and the
 * distributor verified it; the report's check gets this payment.
 */
export async function recordTradePayment(ctx, input, { fromCheck, decisionNote } = {}) {
  const p = me(ctx, 'distributor');
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, distributorId: p.id, dealerId: assertId(input.buyerId) });
  if (!link) throw ApiError.badRequest('This dealer is not one of yours');
  // A cheque number is kept per payer, by its customer record with the company (as the company's own receipts are).
  const dealer = await partnerBrief(ctx.tenantId, link.dealerId);
  const prep = fromCheck ? null : await prepareCheck(ctx, { mode: input.mode || 'Bank transfer', reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, source: 'portal', partyId: dealer?.customerId || link.dealerId });
  const dealerName = dealer?.name || 'Dealer';
  const pay = await withTxn(async (session) => {
    const f = { tenantId: ctx.tenantId, sellerId: p.id, buyerId: link.dealerId, state: { $ne: 'cancelled' } };
    if (input.transferIds?.length) f._id = { $in: input.transferIds.map(assertId) };
    let open = (await TradeTransfer.find(f).session(session)).filter((t) => dueOf(t) > 0);
    if (input.transferIds?.length) {
      if (open.length !== new Set(input.transferIds).size) throw ApiError.badRequest('Choose open sales to this dealer only');
      open = input.transferIds.map((x) => open.find((t) => String(t._id) === x));
    } else open.sort((a, b) => new Date(a.dueDate || a.date) - new Date(b.dueDate || b.date));
    let left = input.amount;
    const allocations = [];
    for (const t of open) {
      if (left <= 0) break;
      const take = Math.min(left, dueOf(t));
      t.paid += take;
      left -= take;
      allocations.push({ transferId: t._id, number: t.number, amount: take });
      await t.save({ session });
    }
    const [x] = await TradePayment.create([{
      tenantId: ctx.tenantId, sellerId: p.id, buyerId: link.dealerId, amount: input.amount, mode: input.mode || 'Bank transfer', reference: input.reference,
      paidAt: input.date || new Date(), allocations, unallocated: left, note: input.note, recordedBy: ctx.userId,
    }], { session });
    await saveCheck(ctx, prep, {
      kind: 'trade', paymentIds: [x._id], sellerId: p.id, buyerId: link.dealerId, partyName: dealerName, amount: input.amount, paidAt: x.paidAt, note: input.note,
      transferIds: allocations.map((a) => a.transferId), fromCheck, decisionNote,
    }, session);
    return x;
  });
  await audit(ctx, 'partner.payment', { entity: 'TradePayment', entityId: pay._id, summary: `${p.name} recorded ${rs(pay.amount)} received from a dealer` });
  // The dealer's reward points on the sales it paid off count now.
  if (pay.allocations.length) await settleQuietly(ctx, { transferIds: pay.allocations.map((a) => a.transferId) });
  await tellPartner(ctx.tenantId, { _id: link.dealerId }, {
    type: 'portal.payment', title: `Payment recorded: ${rs(pay.amount)}`, link: '/portal/money',
    body: `${p.name} recorded your payment of ${rs(pay.amount)} (${pay.mode}${pay.reference ? `, ${pay.reference}` : ''})${pay.allocations.length ? ` against ${pay.allocations.map((a) => a.number).join(', ')}` : ''}${pay.unallocated ? `; ${rs(pay.unallocated)} kept as an advance` : ''}.`,
  });
  changed(ctx);
  return paymentView(pay);
}

export const paymentView = (x) => ({
  id: String(x._id), sellerId: String(x.sellerId), buyerId: String(x.buyerId), amount: x.amount, mode: x.mode, reference: x.reference || '',
  paidAt: x.paidAt, unallocated: x.unallocated || 0, note: x.note || '', reversedAt: x.reversedAt || null, reverseReason: x.reverseReason || '', allocations: (x.allocations || []).map((a) => ({ transferId: idOf(a.transferId), number: a.number, amount: a.amount })),
});

// ------------------------------------------------------------------ statements and balances

/**
 * Statement of one buyer with one partner seller: sales (debit), payments, accepted returns and
 * credited shortages (credit), with a running balance (what the buyer owes). The same rows for both sides.
 */
export async function tradeStatement(ctx, sellerId, buyerId, q = {}) {
  const from = q.from ? new Date(`${q.from}T00:00:00+05:30`) : null;
  const to = q.to ? new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + DAY) : null;
  const t = { tenantId: ctx.tenantId, sellerId, buyerId };
  const [sales, pays, rets] = await Promise.all([
    TradeTransfer.find({ ...t, state: { $ne: 'cancelled' } }).select('number date dueDate totals').lean(),
    TradePayment.find({ ...t, reversedAt: null }).select('amount mode reference paidAt allocations unallocated').lean(),
    ReturnNote.find({ ...t, state: 'accepted' }).select('number kind amount decidedAt transferId').lean(),
  ]);
  const saleNo = new Map(sales.map((s) => [String(s._id), s.number]));
  // A credited shortage takes the goods that did not arrive off the sale, as a return does.
  const creditRow = (r) => (r.kind === 'shortage'
    ? { kind: 'shortage', ref: `Shortage ${r.number}`, note: `Did not arrive${saleNo.has(String(r.transferId)) ? ` on ${saleNo.get(String(r.transferId))}` : ''}` }
    : { kind: 'return', ref: `Return ${r.number}`, note: '' });
  const all = [
    ...sales.map((s) => ({ date: s.date, order: 0, kind: 'sale', ref: s.number, refId: String(s._id), note: s.dueDate ? `Due ${dayIst(s.dueDate)}` : '', debit: s.totals?.grandTotal || 0, credit: 0 })),
    ...pays.map((x) => ({ date: x.paidAt, order: 1, kind: 'payment', ref: x.allocations?.length ? `Payment · ${x.allocations.map((a) => a.number).join(', ')}` : 'Payment on account', refId: String(x._id), note: [x.mode, x.reference].filter(Boolean).join(' · '), debit: 0, credit: x.amount })),
    ...rets.map((r) => ({ date: r.decidedAt, order: 2, ...creditRow(r), refId: String(r._id), debit: 0, credit: r.amount || 0 })),
  ].sort((a, b) => new Date(a.date) - new Date(b.date) || a.order - b.order);
  let bal = 0;
  let opening = 0;
  const rows = [];
  for (const r of all) {
    bal += r.debit - r.credit;
    if (from && new Date(r.date) < from) { opening = bal; continue; }
    if (to && new Date(r.date) >= to) continue;
    rows.push({ ...r, balance: bal });
  }
  for (const r of rows) delete r.order;
  const closing = rows.length ? rows[rows.length - 1].balance : opening;
  return { from: q.from || null, to: q.to || null, opening, rows, closing, totals: { debit: rows.reduce((a, r) => a + r.debit, 0), credit: rows.reduce((a, r) => a + r.credit, 0) } };
}

/** What each buyer owes this partner seller (or each partner seller is owed by this buyer). */
export async function tradeBalances(ctx, side, partnerId) {
  const key = side === 'seller' ? 'sellerId' : 'buyerId';
  const other = side === 'seller' ? 'buyerId' : 'sellerId';
  const now = new Date();
  // One filter key per side: a buyer's purchases leave out the company's own sales (no partner seller),
  // and a second `sellerId` key here would replace the seller filter and sum every distributor's sales.
  const f = { tenantId: ctx.tenantId, [key]: partnerId, state: { $ne: 'cancelled' } };
  if (side !== 'seller') f.sellerId = { $ne: null };
  const [sales, adv] = await Promise.all([
    TradeTransfer.find(f).select('sellerId buyerId totals paid credited dueDate').lean(),
    TradePayment.aggregate([{ $match: { tenantId: ctx.tenantId, [key]: partnerId, reversedAt: null } }, { $group: { _id: `$${other}`, t: { $sum: '$unallocated' } } }]),
  ]);
  const m = new Map();
  const row = (id) => {
    if (!m.has(String(id))) m.set(String(id), { partnerId: String(id), billed: 0, balance: 0, overdue: 0, overdueCount: 0, advance: 0 });
    return m.get(String(id));
  };
  for (const s of sales) {
    const r = row(s[other]);
    const d = dueOf(s);
    r.billed += s.totals?.grandTotal || 0;
    r.balance += net(s);
    if (d > 0 && s.dueDate && s.dueDate < now) { r.overdue += d; r.overdueCount++; }
  }
  for (const a of adv) { const r = row(a._id); r.advance += a.t; r.balance -= a.t; }
  const names = await partnerNames(ctx.tenantId, [...m.keys()]);
  return [...m.values()].map((r) => ({ ...r, name: names.get(r.partnerId)?.name || '—' }));
}

// ------------------------------------------------------------------ lists

export async function listTransfers(ctx, f, q) {
  const { skip, limit } = page(q);
  const filter = { tenantId: ctx.tenantId, ...f, ...(q.state ? { state: q.state } : {}) };
  const [rows, total] = await Promise.all([TradeTransfer.find(filter).sort({ date: -1, _id: -1 }).skip(skip).limit(limit).lean(), TradeTransfer.countDocuments(filter)]);
  return { items: await transferViews(ctx, rows), total, page: q.page || 1, limit };
}

export async function getTransfer(ctx, id, f) {
  const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...f }).lean();
  if (!t) throw ApiError.notFound('Not found');
  const view = await transferView(ctx, t);
  // Its returns and the shortage reported at its receipt (J3), told apart by kind.
  const returns = await ReturnNote.find({ tenantId: ctx.tenantId, transferId: t._id }).sort({ createdAt: -1 }).select('number kind state amount createdAt').lean();
  return { ...view, returns: returns.map((r) => ({ id: String(r._id), number: r.number, kind: r.kind || 'return', state: r.state, amount: r.amount, createdAt: r.createdAt })), mine: { seller: ctx.partner ? sameId(t.sellerId, ctx.partner.id) : !t.sellerId, buyer: ctx.partner ? sameId(t.buyerId, ctx.partner.id) : false } };
}
