import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { creditDaysField, clampCreditDays } from '../../utils/creditDays.js';
import { Product } from '../../models/index.js';
import { Vendor, Purchase, vendorStatus } from '../billing-plus/model.js';
import { PurchaseRequest, PurchaseOrder, GoodsReceipt, VendorInvoice, DispatchSerial, VendorClaim } from './models.js';
import { nextSeq } from '../../models/core.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { withTxn, fyLabel, resolveAccount } from '../../services/billing.service.js';
import { syncRefStock } from '../billing-plus/stock-sync.js';
import { createPurchase } from '../billing-plus/purchases.js';
import { audit } from '../../services/audit.service.js';
import { notify, notifyPerm } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { withLease } from '../../jobs/lease.js';
import { branchLocked } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import { tellVendorOfOrder } from '../partners/service.js';
import { tellPartner, tellVendorOfPayments, rs } from '../partners/notices.js';
import { TERMS, orderMoney, moneyOf, applyAdvance, payAgainstOrder, orderReads, notComingOf, stillToCome, closedShort } from './payments.js';
import { billNoTaken, invoiceKey, linkBillToInvoice, matchOf, shipmentDocs } from './dispatch.js';
import { courierOf, markReceived } from './courier.js';
import { prepareCheck, saveCheck } from '../payproof/checks.js';
import { checkSerials, receiveLine, receiveWhole, saveSerials, serialsOf } from './inspect.js';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.ymd;
const qty = z.coerce.number().positive().max(1e6);
const rupees = z.coerce.number().min(0).max(1e9).transform((v) => Math.round(v * 100));
const same = (a, b) => a != null && b != null && String(a) === String(b);
const r2 = (n) => Math.round(n * 1000) / 1000;

export const S = {
  request: z.object({
    items: z.array(z.object({ productId: id.optional(), name: z.string().trim().min(1).max(200).optional(), qty, note: z.string().trim().max(300).optional() })
      .refine((v) => v.productId || v.name, { message: 'Pick a product or type what is needed', path: ['name'] })).min(1).max(50),
    reason: z.string().trim().max(500).optional(),
    neededBy: ymd.optional(),
    vendorId: id.optional(),
    // The Super Admin's own request with a vendor chosen: approved at once and sent to that vendor for a quote.
    askVendor: z.boolean().optional(),
  }),
  decide: z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }),
  order: z.object({
    vendorId: id,
    requestIds: z.array(id).max(20).optional(),
    expectedAt: ymd.optional(),
    notes: z.string().trim().max(2000).optional(),
    items: z.array(z.object({ productId: id.optional(), name: z.string().trim().min(1).max(200).optional(), qty, unitPrice: rupees, gstRate: z.coerce.number().min(0).max(28).optional(), warrantyMonths: z.coerce.number().int().min(0).max(120).optional() })).min(1).max(100),
    // How it is paid: credit (within creditDays of the bill; the vendor's own credit days if not
    // given), advance (in full before dispatch) or on delivery (in full when it arrives).
    terms: z.enum(TERMS).optional(),
    creditDays: creditDaysField.optional(),
  }),
  pay: z.object({
    amount: z.coerce.number().positive().max(1e9).transform((v) => Math.round(v * 100)),
    mode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other']).default('Bank transfer'),
    reference: z.string().trim().max(120).optional(),
    paidAt: fields.when.optional(),
    accountId: id.optional(),
    note: z.string().trim().max(500).optional(),
    proofFileIds: z.array(id).max(5).optional(), // proof of payment (modules/payproof)
  }),
  receive: z.object({
    // Per line, optionally: the serials scanned (one per unit) and the batch (procure/inspect.js).
    items: z.array(z.object({ lineId: id, qty, ...receiveLine })).min(1).max(100),
    challanNo: z.string().trim().max(60).optional(),
    note: z.string().trim().max(500).optional(),
    receivedAt: fields.when.optional(),
    // With inspection nothing goes into stock until it passes; shipmentId: the vendor's dispatch it is.
    ...receiveWhole,
  }),
  bill: z.object({ billNo: z.string().trim().max(60).optional(), date: fields.when.optional(), dueDate: fields.when.optional() }),
  list: z.object({ status: z.string().max(30).optional(), mine: z.enum(['1', 'true']).optional(), vendorId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id').optional() }),
  idParam: z.object({ id }),
};

export const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'billing' });
export async function number(tenantId, prefix, date = new Date()) {
  const fy = fyLabel(date);
  const seq = await nextSeq(tenantId, `${prefix.toLowerCase()}:${fy}`);
  return { seq, number: `${prefix}/${fy}/${String(seq).padStart(4, '0')}` };
}

export async function productsOf(ctx, ids) {
  const list = ids.length ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name unit hsn gstRate purchasePrice trackStock stock lowStockAt reorderQty vendorId').lean() : [];
  const m = new Map(list.map((p) => [String(p._id), p]));
  if (m.size !== new Set(ids.map(String)).size) throw ApiError.badRequest('One or more products were not found');
  return m;
}

/** The standings that refuse new requests for quotation and new purchase orders (brief §3). */
export const HELD = ['on_hold', 'blocked'];
const STANDING = { on_hold: 'is on hold', blocked: 'is blocked' };

/**
 * The vendor, for something done with it. `refuse`: the standings that refuse it (HELD for a new request
 * for quotation or purchase order: 409 with the reason). What is open with a vendor on hold or blocked
 * still finishes (goods received, bills recorded and paid, notes), so the rest pass none.
 */
export async function vendorOf(ctx, vendorId, { refuse = [] } = {}) {
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: assertId(vendorId) }).lean();
  if (!v) throw ApiError.badRequest('Vendor not found');
  const st = vendorStatus(v);
  if (refuse.includes(st)) {
    throw ApiError.conflict(`${v.name} ${STANDING[st]}${v.statusReason ? `: ${v.statusReason}` : ''}. No new requests for quotation or purchase orders go to it until it is active again.`, { vendorStatus: st, reason: v.statusReason || '' });
  }
  return v;
}

// ------------------------------------------------------------------------------------------------
// Purchase requests

/** Creates a purchase request; `source` 'rule' when the Low stock rule asked for it (after approval). */
export async function createRequest(ctx, input, { source = 'person' } = {}) {
  const prods = await productsOf(ctx, input.items.map((i) => i.productId).filter(Boolean));
  if (input.vendorId) await vendorOf(ctx, input.vendorId, { refuse: input.askVendor ? HELD : ['blocked'] });
  const items = input.items.map((i) => {
    const p = i.productId ? prods.get(String(i.productId)) : null;
    return { productId: p?._id, name: p?.name || i.name, unit: p?.unit, qty: r2(i.qty), note: i.note };
  });
  const { seq, number: num } = await number(ctx.tenantId, 'PR');
  const pr = await PurchaseRequest.create({
    tenantId: ctx.tenantId, number: num, seq, items, reason: input.reason, neededBy: input.neededBy, vendorId: input.vendorId,
    source, requestedBy: ctx.userId, requestedByName: ctx.userName,
  });
  await audit(ctx, 'purchase.request', { entity: 'PurchaseRequest', entityId: pr._id, summary: `Asked to buy ${items.map((i) => `${i.qty} × ${i.name}`).join(', ').slice(0, 200)} (${num})` });
  // Told: everyone who approves purchases (purchases.edit) now and works in the request's branch, never the person asking. The permission
  // and the branch are checked again as each notice is sent; a notice never fails the request.
  try {
    await notifyPerm(ctx, 'purchases.edit', {
      type: 'purchase.request', title: `Purchase request ${num}`, body: `${ctx.userName}: ${items.map((i) => `${i.qty} × ${i.name}`).join(', ').slice(0, 160)}`, link: `/billing?tab=buying&pr=${pr._id}`,
    }, { exclude: [ctx.userId], branchId: pr.branchId, limit: 0 });
  } catch { /* the request stands without it */ }
  changed(ctx.tenantId);
  return pr;
}

/**
 * Approving is for someone with purchases.edit other than the person who asked, unless they run
 * the company (settings.manage).
 */
export async function decideRequest(ctx, prId, { approve, note }) {
  const pr = await PurchaseRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(prId) });
  if (!pr) throw ApiError.notFound('Purchase request not found');
  if (pr.status !== 'pending') throw ApiError.conflict(`This request is already ${pr.status}`);
  if (same(pr.requestedBy, ctx.userId) && !can(ctx, 'settings.manage')) throw ApiError.forbidden('Someone else approves your own purchase request');
  if (!approve && !note) throw ApiError.badRequest('Say why it is not approved');
  // Decided once: two people deciding at the same moment cannot both win.
  const decided = await PurchaseRequest.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: pr._id, status: 'pending' },
    { $set: { status: approve ? 'approved' : 'rejected', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date(), decisionNote: note } },
    { returnDocument: 'after' },
  );
  if (!decided) throw ApiError.conflict('This request was decided a moment ago');
  Object.assign(pr, decided.toObject());
  await audit(ctx, approve ? 'purchase.request.approve' : 'purchase.request.reject', { entity: 'PurchaseRequest', entityId: pr._id, summary: `${approve ? 'Approved' : 'Did not approve'} purchase request ${pr.number}` });
  if (pr.requestedBy && !same(pr.requestedBy, ctx.userId)) {
    // The person who asked hears the answer whichever way they asked (a technician asks for material with materials.use alone): its own
    // type, held to the permissions that let a login raise a request (services/notification-rules.js), not to the buyers' purchases.view.
    await notify(ctx.tenantId, pr.requestedBy, { type: 'purchase.decided', title: `${pr.number} ${approve ? 'approved' : 'not approved'}`, body: note || (approve ? 'It can be ordered now.' : ''), link: `/billing?tab=buying&pr=${pr._id}` });
  }
  changed(ctx.tenantId);
  return pr;
}

export async function cancelRequest(ctx, prId) {
  const pr = await PurchaseRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(prId) });
  if (!pr) throw ApiError.notFound('Purchase request not found');
  if (!same(pr.requestedBy, ctx.userId) && !can(ctx, 'purchases.edit')) throw ApiError.forbidden();
  if (!['pending', 'approved'].includes(pr.status)) throw ApiError.conflict(`This request is already ${pr.status}`);
  pr.status = 'cancelled';
  await pr.save();
  changed(ctx.tenantId);
  return pr;
}

/** Requests: everyone who buys sees all; someone who only asks for goods sees their own. */
export async function listRequests(ctx, q = {}) {
  const own = !can(ctx, 'purchases.view') || q.mine;
  const f = { tenantId: ctx.tenantId, ...(own ? { requestedBy: ctx.userId } : {}), ...(q.status ? { status: q.status } : {}) };
  return PurchaseRequest.find(f).sort({ createdAt: -1 }).limit(100).lean({ virtuals: false }).then((l) => l.map(view));
}

const view = (d) => ({ ...d, id: String(d._id), _id: undefined, __v: undefined, statusRev: undefined, statusStaleAt: undefined });

// ------------------------------------------------------------------------------------------------
// Purchase orders

export const lineTotals = (items) => {
  let taxable = 0;
  let tax = 0;
  for (const i of items) {
    const t = Math.round(i.qty * i.unitPrice);
    taxable += t;
    tax += Math.round((t * (i.gstRate ?? 18)) / 100);
  }
  return { taxable, tax, grandTotal: taxable + tax };
};

/** A purchase order to a vendor, from approved requests or directly. The requests become "ordered". */
export async function createOrder(ctx, input) {
  const v = await vendorOf(ctx, input.vendorId, { refuse: HELD });
  const prods = await productsOf(ctx, input.items.map((i) => i.productId).filter(Boolean));
  const reqs = input.requestIds?.length ? await PurchaseRequest.find({ tenantId: ctx.tenantId, _id: { $in: input.requestIds } }) : [];
  if (reqs.length !== (input.requestIds?.length || 0)) throw ApiError.badRequest('One or more purchase requests were not found');
  const notReady = reqs.find((r) => r.status !== 'approved');
  if (notReady) throw ApiError.conflict(`${notReady.number} is ${notReady.status}; only approved requests are ordered`);
  const items = input.items.map((i) => {
    const p = i.productId ? prods.get(String(i.productId)) : null;
    return { productId: p?._id, name: p?.name || i.name, hsn: p?.hsn, unit: p?.unit, qty: r2(i.qty), unitPrice: i.unitPrice, gstRate: i.gstRate ?? p?.gstRate ?? 18, warrantyMonths: i.warrantyMonths ?? undefined };
  });
  if (items.some((i) => !i.name)) throw ApiError.badRequest('Each line needs a product or a name');
  const terms = input.terms || 'credit';
  // At most 30 days, whatever it comes from: what is typed is refused at the request, and a vendor's or a quote's days stored above 30
  // before the limit are cut here.
  const creditDays = terms === 'credit' ? clampCreditDays(input.creditDays ?? v.creditDays ?? 0) : 0;
  const { seq, number: num } = await number(ctx.tenantId, 'PO');
  const credit = await import('./credit.js');
  let taken = null;
  const po = await withTxn(async (session) => {
    // On credit: the vendor's credit limit binds. Taken first, in this transaction, so two orders made at the same
    // moment cannot both squeeze under it (procure/credit.js takeCredit). Paid in advance or on delivery: never refused by it.
    taken = terms === 'credit' ? await credit.takeCredit(ctx, v._id, lineTotals(items).grandTotal, session) : null;
    const [doc] = await PurchaseOrder.create([{
      tenantId: ctx.tenantId, number: num, seq, vendorId: v._id, vendorSnapshot: { name: v.name, company: v.company, gstin: v.gstin, phone: v.phone },
      requestIds: reqs.map((r) => r._id), items, totals: lineTotals(items), expectedAt: input.expectedAt, notes: input.notes, createdBy: ctx.userId,
      terms, creditDays, vendorState: 'sent',
      quoteId: input.quoteId || null, // set only by accepting a quote (procure/quotes.js), never from a request body
    }], { session });
    if (reqs.length) {
      const moved = await PurchaseRequest.updateMany({ tenantId: ctx.tenantId, _id: { $in: reqs.map((r) => r._id) }, status: 'approved' }, { $set: { status: 'ordered', orderId: doc._id } }, { session });
      // Another order took one of them a moment ago: this order is not made.
      if (moved.modifiedCount !== reqs.length) throw ApiError.conflict('One of these requests was ordered a moment ago');
    }
    return doc;
  });
  await audit(ctx, 'purchase.order', { entity: 'PurchaseOrder', entityId: po._id, summary: `Ordered from ${v.name} (${num}, ₹${(po.totals.grandTotal / 100).toLocaleString('en-IN')}, ${TERM_LABEL[terms]}${terms === 'credit' && creditDays ? ` ${creditDays} days` : ''})` });
  changed(ctx.tenantId);
  await tellVendorOfOrder(ctx, po); // the vendor's partner portal logins, if it has any
  // On credit and now at 80% of the vendor's limit: both sides are told, once (procure/credit.js).
  const creditAlert = await credit.tellCrossing(ctx, taken);
  return { ...(await orderView(ctx, po)), ...(creditAlert ? { creditAlert } : {}) };
}

/**
 * What has been billed of each order line, from the order's bills that are not cancelled: whichever
 * branch the Super Admin is viewing (as orderMoney reads them). `all`: in every branch, for anyone
 * (billing it, its status), so goods are never billed twice.
 */
async function billedOf(ctx, po, { all = false } = {}) {
  const bills = await Purchase.find({ tenantId: ctx.tenantId, orderId: po._id, status: { $ne: 'Cancelled' } }).setOptions(orderReads({ all })).select('number billNo status totals amountPaid orderLines').lean();
  const billed = new Map();
  for (const b of bills) for (const l of b.orderLines || []) billed.set(String(l.lineId), r2((billed.get(String(l.lineId)) || 0) + l.qty));
  return { bills, billed };
}

/**
 * An order's status from its lines: received once nothing is still to come (what a shortage closed as
 * not coming is not awaited: payments.js stillToCome), billed once all that came is billed.
 */
export function statusOf(po, billed, notComing = new Map()) {
  if (po.status === 'cancelled') return 'cancelled';
  if (!po.items.some((i) => i.received > 0)) return 'open';
  const all = po.items.every((i) => stillToCome(i, notComing) <= 0);
  const billedAll = all && po.items.every((i) => (billed.get(String(i._id)) || 0) >= i.received);
  return billedAll ? 'billed' : all ? 'received' : 'partly_received';
}

/** The goods closed as not coming on an order (claims.js closeShort), in every branch, by line. */
async function notComingOn(ctx, po, session = null) {
  const claims = await VendorClaim.find({ tenantId: ctx.tenantId, orderId: po._id, kind: 'shortage', state: 'settled', settledBy: 'short' })
    .setOptions({ allBranches: true }).select('kind state settledBy lines.lineId lines.qty lines.replaced').session(session).lean();
  return notComingOf(claims);
}

/**
 * How many times an order's status is worked out again when something changed it meanwhile. A try fails
 * only when another change to the order landed since the read, so the loop cannot spin for ever: it takes
 * this many changes to the one order within a few milliseconds to use them up. Between tries there is a
 * short random wait, so changes that keep overtaking each other drift apart.
 */
const REFRESH_TRIES = 15;
const REFRESH_PAUSE_MS = 15;
const pause = () => new Promise((resolve) => { setTimeout(resolve, Math.random() * REFRESH_PAUSE_MS); });
/** The code of the conflict `refreshOrderStatus` gives up with. */
export const ORDER_BUSY = 'ORDER_BUSY';
/** The revision a read saw, as a filter: an order made before there was a revision has none, read as 0. */
const revIs = (rev) => (rev ? rev : { $in: [0, null] });

/**
 * Puts an order's status right from its lines, its bills (in every branch) and the goods not coming:
 * after anything that changes what it is worked out from (goods received, a bill recorded, cancelled or
 * deleted, a shortage closed as not coming). With nothing else to come it is received, or billed when all
 * that came is billed (as the journey and the money read it).
 *
 * Several changes can come at the same moment, each working the status out from what it saw. So the
 * order carries a revision (statusRev). The caller makes its change, then this counts the revision, reads
 * the revision and then the records, works the status out, and writes it only if the revision is still the
 * one read (counting it again in the same update). Any other change counts the revision before it works
 * the status out itself, so an answer worked out from records it had not yet changed is dropped at the
 * write and worked out again from what is there now, while "no change" needs no write: the change that
 * overtook that read works the status out again after it. After REFRESH_TRIES it gives up loudly (409,
 * code ORDER_BUSY) rather than leave a status that may be wrong, and, outside a transaction (inside one the
 * whole change is undone with the error), flags the order (statusStaleAt) so the 6-hourly job works its
 * status out again (refreshShortOrders). `bump: false`: a look at an order nothing changed (a job).
 *
 * A caller whose own change is committed already uses `settleOrderStatus` instead: it must go on with what
 * it still has to do, not report a failure it did not have.
 */
export async function refreshOrderStatus(ctx, poId, session = null, { bump = true } = {}) {
  const key = { tenantId: ctx.tenantId, _id: assertId(String(poId)) };
  if (bump) {
    const counted = await PurchaseOrder.updateOne(key, { $inc: { statusRev: 1 } }, { session, timestamps: false }).setOptions({ allBranches: true });
    if (!counted.matchedCount) return null;
  }
  for (let tries = 0; tries < REFRESH_TRIES; tries += 1) {
    // The revision first, then the records: whatever changes after this read counts it past what is read here.
    const po = await PurchaseOrder.findOne(key).setOptions({ allBranches: true }).session(session);
    if (!po || po.status === 'cancelled') return null;
    const rev = po.statusRev || 0;
    const [{ billed }, notComing] = await Promise.all([billedOf(ctx, po, { all: true }), notComingOn(ctx, po, session)]);
    const next = statusOf(po, billed, notComing);
    if (next === po.status) return po;
    const set = await PurchaseOrder.updateOne({ ...key, status: po.status, statusRev: revIs(rev) }, { $set: { status: next }, $inc: { statusRev: 1 } }, { session }).setOptions({ allBranches: true });
    if (set.modifiedCount) {
      po.status = next;
      po.statusRev = rev + 1;
      return po;
    }
    if (tries < REFRESH_TRIES - 1) await pause();
  }
  // Flagged for the job (never inside a transaction: that write would wait for the transaction's own lock on
  // the order, and the transaction is undone by this error anyway).
  if (!session) {
    await PurchaseOrder.updateOne(key, { $set: { statusStaleAt: new Date() } }, { timestamps: false }).setOptions({ allBranches: true })
      .catch((e) => logger.warn({ err: e, orderId: String(poId) }, 'Could not flag an order whose status was not settled'));
  }
  throw new ApiError(409, ORDER_BUSY, 'This order is being changed by someone else right now, so its status could not be settled. Open it again in a moment.');
}

/**
 * `refreshOrderStatus` for a caller whose own change is committed already (a bill recorded or taken back, a
 * shortage closed as not coming): when the order is too busy to settle (ORDER_BUSY) that is not a failure of
 * the change, which went through. The caller goes on with what it still has to do (the advance onto the bill,
 * the audit line, the notice) and gets the order as it is; its status was flagged and is put right by the
 * next change to the order or by the job (refreshShortOrders). Anything else is thrown.
 */
export async function settleOrderStatus(ctx, poId) {
  try {
    return await refreshOrderStatus(ctx, poId);
  } catch (e) {
    if (e?.code !== ORDER_BUSY) throw e;
    logger.warn({ orderId: String(poId), tenantId: String(ctx.tenantId) }, 'An order was too busy for its status to be settled; the job will do it');
    return PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(String(poId)) }).setOptions({ allBranches: true });
  }
}

/**
 * Orders whose status is worked out again by a job, all of them on each run, 200 at a time: those made
 * before the status counted the goods not coming (still partly received with nothing more to come), and
 * any order whose status could not be settled when a change was made to it because it was being changed
 * meanwhile (refreshOrderStatus flagged it: statusStaleAt). A flag is taken off once the order is looked at
 * again, unless it was flagged afresh meanwhile.
 */
export async function refreshShortOrders({ tenantId, batch = 200 }) {
  const ctx = { tenantId };
  const ids = await VendorClaim.distinct('orderId', { tenantId, kind: 'shortage', state: 'settled', settledBy: 'short' });
  let fixed = 0;
  let failed = null;
  let after = null;
  for (;;) {
    const orders = await PurchaseOrder.find({
      tenantId,
      ...(after ? { _id: { $gt: after } } : {}),
      $or: [{ _id: { $in: ids }, status: 'partly_received' }, { statusStaleAt: { $ne: null }, status: { $ne: 'cancelled' } }],
    }).setOptions({ allBranches: true }).select('_id status statusStaleAt').sort({ _id: 1 }).limit(batch).lean();
    for (const o of orders) {
      try {
        // Nothing changed here, so nothing is counted: only a look at what the order's records say now.
        const po = await refreshOrderStatus(ctx, o._id, null, { bump: false });
        if (po && po.status !== o.status) fixed += 1;
        if (o.statusStaleAt) await PurchaseOrder.updateOne({ tenantId, _id: o._id, statusStaleAt: o.statusStaleAt }, { $unset: { statusStaleAt: 1 } }, { timestamps: false }).setOptions({ allBranches: true });
      } catch (e) {
        failed ||= e; // one order busy with someone else's change does not hold up the rest
      }
    }
    if (orders.length < batch) break;
    after = orders.at(-1)._id;
  }
  // The rest are put right; the job still fails loudly for the one it could not settle (the next run tries again).
  if (failed) throw failed;
  return { fixed };
}

const TERM_LABEL = { credit: 'credit', advance: 'advance', on_delivery: 'pay on delivery' };

/** The vendor's side of an order (orders made before it have none: waiting for the vendor). */
const vendorSide = (doc) => ({
  vendorState: doc.vendorState || 'sent', vendorNote: doc.vendorNote || '', acceptedAt: doc.acceptedAt || null, acceptedByName: doc.acceptedByName || '', declinedAt: doc.declinedAt || null,
  shipments: (doc.shipments || []).map((s) => ({ id: String(s._id), carrier: s.carrier, trackingNo: s.trackingNo || '', dispatchedOn: s.dispatchedOn || null, expectedOn: s.expectedOn || null, note: s.note || '', at: s.at, byName: s.byName || '', ...courierOf(s, 'company') })),
  terms: doc.terms || 'credit', creditDays: doc.creditDays || 0,
});

/** An order with the documents before and after it: its requests, its receipts and its bills. */
export async function orderView(ctx, po) {
  const doc = po.toObject ? po.toObject() : po;
  // What is billed counts every branch's bills, as billing it again does (it is refused): someone held
  // to a branch sees a bill filed under another only as "billed in another branch", without its number,
  // amount or link. The order's money (billed, paid, what is owed) is the order's own, from every
  // branch's bills too, the same for every reader (so its totals count that bill); `payable` is what this
  // reader may pay of it (payments.js orderMoney).
  const [{ bills: allBills, billed }, seen, reqs, receipts, money, docs, invoices, notComing] = await Promise.all([
    billedOf(ctx, doc, { all: true }),
    branchLocked() ? Purchase.find({ tenantId: ctx.tenantId, orderId: doc._id, status: { $ne: 'Cancelled' } }).setOptions(orderReads()).select('_id').lean() : null,
    doc.requestIds?.length ? PurchaseRequest.find({ tenantId: ctx.tenantId, _id: { $in: doc.requestIds } }).select('number status requestedByName').lean() : [],
    doc.receiptIds?.length ? GoodsReceipt.find({ tenantId: ctx.tenantId, _id: { $in: doc.receiptIds } }).sort({ receivedAt: 1 }).select('number receivedAt receivedByName challanNo inspection state missing unexpected items.lineId items.name items.qty items.passed items.damaged items.batch').lean() : [],
    moneyOf(ctx.tenantId, doc, { all: true }),
    shipmentDocs(ctx, [doc]),
    VendorInvoice.find({ tenantId: ctx.tenantId, orderId: doc._id }).lean(),
    notComingOn(ctx, doc),
  ]);
  const side = vendorSide(doc);
  const shown = seen ? new Set(seen.map((b) => String(b._id))) : null;
  const bills = shown ? allBills.filter((b) => shown.has(String(b._id))) : allBills;
  return {
    ...view(doc),
    ...side,
    // Each dispatch with what is in it and the vendor's invoice (procure/dispatch.js).
    shipments: side.shipments.map((s) => ({ ...s, lines: docs.get(s.id)?.lines || [], invoice: docs.get(s.id)?.invoice || null })),
    match: matchOf(doc, { billed, invoices, bills, allBills, notComing }),
    openInvoices: invoices.filter((i) => !i.purchaseId).map((i) => ({ id: String(i._id), number: i.number, date: i.date || null, amount: i.amount ?? null })),
    money,
    // notComing: what is closed with the vendor as not coming (not to come, not on the way); toCome: what is still expected.
    items: doc.items.map((i) => ({ ...i, id: String(i._id), _id: undefined, billed: billed.get(String(i._id)) || 0, notComing: closedShort(i, notComing), toCome: stillToCome(i, notComing) })),
    requests: reqs.map((r) => ({ id: String(r._id), number: r.number, status: r.status, requestedByName: r.requestedByName })),
    receipts: receipts.map((r) => ({
      id: String(r._id), number: r.number, receivedAt: r.receivedAt, receivedByName: r.receivedByName, challanNo: r.challanNo,
      inspection: Boolean(r.inspection), state: r.state || 'done', missing: (r.missing || []).length, unexpected: (r.unexpected || []).length,
      items: r.items.map((i) => ({ lineId: String(i.lineId), name: i.name, qty: i.qty, batch: i.batch || '', passed: r.inspection ? i.passed || 0 : null, damaged: r.inspection ? i.damaged || 0 : null })),
    })),
    bills: allBills.map((b) => (shown && !shown.has(String(b._id)) ? { id: null, otherBranch: true }
      : { id: String(b._id), number: b.number, status: b.status, grandTotal: b.totals?.grandTotal || 0, balance: Math.max(0, (b.totals?.grandTotal || 0) - (b.amountPaid || 0)) })),
  };
}

export async function getOrder(ctx, poId) {
  const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(poId) });
  if (!po) throw ApiError.notFound('Purchase order not found');
  return orderView(ctx, po);
}

export async function listOrders(ctx, q = {}) {
  const list = await PurchaseOrder.find({ tenantId: ctx.tenantId, ...(q.status ? { status: q.status } : {}), ...(q.vendorId ? { vendorId: assertId(q.vendorId) } : {}) }).sort({ date: -1 }).limit(100).lean();
  // Each order's money is its own, from its bills in every branch (as on the order's sheet).
  const money = await orderMoney(ctx.tenantId, list, { all: true });
  return list.map((o) => ({ ...view(o), ...vendorSide(o), money: money.get(String(o._id)), items: o.items.map((i) => ({ ...i, id: String(i._id), _id: undefined })) }));
}

export async function cancelOrder(ctx, poId) {
  const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(poId) });
  if (!po) throw ApiError.notFound('Purchase order not found');
  if (po.items.some((i) => i.received > 0)) throw ApiError.conflict('Goods have arrived on this order; it cannot be cancelled');
  if (po.status === 'cancelled') return orderView(ctx, po);
  // Cancelled only while still nothing has arrived, checked in the update itself: goods received at the
  // same moment (which count the revision too) win, and the order is never cancelled over them.
  const done = await PurchaseOrder.updateOne(
    { tenantId: ctx.tenantId, _id: po._id, status: 'open', 'items.received': { $not: { $gt: 0 } } },
    { $set: { status: 'cancelled' }, $inc: { statusRev: 1 } },
  );
  if (!done.modifiedCount) {
    const now = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: po._id });
    if (now?.status === 'cancelled') return orderView(ctx, now); // cancelled a moment ago by someone else (or the vendor declined it)
    throw ApiError.conflict('Goods have arrived on this order; it cannot be cancelled');
  }
  po.status = 'cancelled';
  // Its requests can be ordered again, and the serials the vendor listed on it are free again.
  await PurchaseRequest.updateMany({ tenantId: ctx.tenantId, orderId: po._id, status: 'ordered' }, { $set: { status: 'approved', orderId: null } });
  await DispatchSerial.updateMany({ tenantId: ctx.tenantId, orderId: po._id, status: 'expected' }, { $set: { status: 'withdrawn', live: false } });
  await audit(ctx, 'purchase.order.cancel', { entity: 'PurchaseOrder', entityId: po._id, summary: `Cancelled purchase order ${po.number}` });
  changed(ctx.tenantId);
  await tellPartner(ctx.tenantId, { vendorId: po.vendorId }, { type: 'portal.order', title: `Purchase order ${po.number} cancelled`, body: `${ctx.tenantName} cancelled this order. Please do not send it.`, link: `/portal/orders/${po._id}` });
  return orderView(ctx, po);
}

/**
 * Money paid against an order: onto its open bills first, the rest held as its advance until the
 * vendor's bill is recorded (then it pays that bill). Not more than is still owed on the order.
 */
export async function payOrder(ctx, poId, input) {
  // Proof and reference checks (modules/payproof), before the transaction. The company wrote the cheque.
  const prep = await prepareCheck(ctx, { mode: input.mode, reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, partyId: ctx.tenantId });
  const out = await withTxn(async (session) => {
    const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(poId) }).session(session);
    if (!po) throw ApiError.notFound('Purchase order not found');
    if (po.status === 'cancelled') throw ApiError.conflict('This order was cancelled');
    // Two payments at once on one order: the second waits for the first (it touches the order too).
    await PurchaseOrder.updateOne({ tenantId: ctx.tenantId, _id: po._id }, { $set: { updatedAt: new Date() } }, { session, timestamps: false });
    const before = await moneyOf(ctx.tenantId, po, { session, all: true });
    if (input.amount > before.balance) throw ApiError.badRequest(before.balance > 0 ? `Only ${rs(before.balance)} is still owed on ${po.number}` : `Nothing is owed on ${po.number}`);
    // Held to a branch: what is open on a bill filed under another branch is paid there (payAgainstOrder).
    if (input.amount > before.payable) {
      throw ApiError.forbidden(`You can only work in your own branch: ${rs(before.balance - before.payable)} owed on ${po.number} is on a bill filed under another branch and is paid there${before.payable > 0 ? `; up to ${rs(before.payable)} can be paid here` : ''}`);
    }
    const account = await resolveAccount(ctx, { accountId: input.accountId, mode: input.mode }, session);
    const base = {
      tenantId: ctx.tenantId, vendorId: po.vendorId, mode: input.mode, reference: input.reference, paidAt: input.paidAt || new Date(),
      paidBy: ctx.userId, accountId: account?._id || null, note: input.note || `Against purchase order ${po.number}`,
    };
    const payments = await payAgainstOrder(ctx, po, input.amount, base, session);
    const check = await saveCheck(ctx, prep, {
      kind: 'vendor', paymentIds: payments.map((p) => p._id), vendorId: po.vendorId, partyName: po.vendorSnapshot?.name || 'Vendor',
      amount: input.amount, paidAt: base.paidAt, note: base.note, docIds: [...new Set(payments.map((p) => p.purchaseId).filter(Boolean).map(String))],
    }, session);
    return { po, payments, check };
  });
  await audit(ctx, 'purchase.order.pay', { entity: 'PurchaseOrder', entityId: out.po._id, summary: `Paid ${out.po.vendorSnapshot?.name || 'the vendor'} ${rs(input.amount)} against ${out.po.number} (${input.mode})` });
  await tellVendorOfPayments(ctx, out.po.vendorId, out.payments);
  changed(ctx.tenantId);
  return orderView(ctx, out.po);
}

// ------------------------------------------------------------------------------------------------
// Goods receipts and the vendor's bill

/**
 * Goods that arrived on an order. Each line can bring in at most what is still to come. Serials
 * scanned become units in the serial register, checked against the vendor's dispatch list
 * (procure/inspect.js). Without inspection, stock-kept products go into stock at once at the order's
 * price (one stock move per product, linked to the receipt). With inspection, nothing goes into stock
 * until it passes (inspectReceipt).
 */
export async function receive(ctx, poId, input) {
  const out = await receiveGoods(ctx, poId, input);
  return orderView(ctx, out.po);
}

/**
 * The receipt itself; returns the order and the receipt. A claim's replacement (procure/claims.js)
 * passes `claim`: the receipt is linked to it, and `inTxn(grn, items, session)` runs inside the same
 * transaction. A damage claim's replacement comes in free: it does not count against the order's
 * quantity again (the damaged goods were received and billed already), so it is never billed twice.
 */
export async function receiveGoods(ctx, poId, input, { claim = null, inTxn = null } = {}) {
  const inspection = Boolean(input.inspection);
  const free = claim?.kind === 'damage';
  const out = await withTxn(async (session) => {
    const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(poId) }).session(session);
    if (!po) throw ApiError.notFound('Purchase order not found');
    if (po.status === 'cancelled') throw ApiError.conflict('This order was cancelled');
    const byLine = new Map(po.items.map((i) => [String(i._id), i]));
    const items = [];
    for (const r of input.items) {
      const line = byLine.get(String(r.lineId));
      if (!line) throw ApiError.badRequest('That line is not on this order');
      if (!free) {
        const left = r2(line.qty - line.received);
        if (r.qty > left + 1e-9) throw ApiError.badRequest(`Only ${left} ${line.unit || ''} of ${line.name} are still to come`.replace(/\s+of/, ' of'));
        line.received = r2(line.received + r.qty);
      }
      // A line given twice is one line of the receipt (as before, the quantities add up).
      const had = items.find((x) => same(x.lineId, line._id));
      if (had) { had.qty = r2(had.qty + r.qty); had.serials.push(...serialsOf(r)); had.batch = had.batch || r.batch || undefined; continue; }
      items.push({ lineId: line._id, productId: line.productId, name: line.name, qty: r2(r.qty), serials: serialsOf(r), batch: r.batch || undefined });
    }
    const plan = await checkSerials(ctx, po, input, items, session);
    const { seq, number: num } = await number(ctx.tenantId, 'GRN', input.receivedAt || new Date());
    const [grn] = await GoodsReceipt.create([{
      tenantId: ctx.tenantId, number: num, seq, orderId: po._id, vendorId: po.vendorId, receivedAt: input.receivedAt || new Date(),
      items: items.map((i) => ({ ...i, serials: i.serials.length ? i.serials : undefined, ...(inspection ? { passed: 0, damaged: 0 } : {}) })),
      receivedBy: ctx.userId, receivedByName: ctx.userName, challanNo: input.challanNo, note: input.note, branchId: po.branchId,
      claimId: claim?._id || null, inspection, state: inspection ? 'inspecting' : 'done', shipmentId: plan.shipment?._id || null,
      missing: plan.missing.length ? plan.missing.map((x) => x.serial) : undefined,
      unexpected: plan.unexpected.length ? plan.unexpected : undefined,
      partial: Boolean(input.partial && plan.shipment),
    }], { session });
    await saveSerials(ctx, { po, grn, items, plan, inspection, session });
    if (inTxn) await inTxn(grn, items, session);
    else if (plan.late.length) await lateOnClaims(ctx, grn, plan.late.map((x) => x.serial), session);
    if (!inspection) {
      const want = new Map();
      const costs = new Map();
      for (const i of items) {
        if (!i.productId) continue;
        const k = String(i.productId);
        want.set(k, (want.get(k) || 0) + i.qty);
        costs.set(k, byLine.get(String(i.lineId)).unitPrice);
      }
      await syncRefStock(ctx, { ref: { kind: 'GoodsReceipt', id: grn._id, label: `${num} (${po.number})` }, kind: 'purchase', want, unitCosts: costs, note: `Goods received on ${po.number}`, session });
    }
    po.receiptIds.push(grn._id);
    await po.save({ session });
    // What came is counted and the status worked out from the order as it is now (in this transaction, which
    // fails and runs again if the order changed since it began): a bill or a shortage closed at the same
    // moment is never overwritten by a status worked out before it.
    const now = await refreshOrderStatus(ctx, po._id, session);
    if (!now) throw ApiError.conflict('This order was cancelled');
    return { po: now, grn };
  });
  const scanned = out.grn.items.reduce((a, i) => a + (i.serials?.length || 0), 0);
  await audit(ctx, 'purchase.receive', {
    entity: 'PurchaseOrder', entityId: out.po._id,
    summary: `Received ${claim ? `the replacement for ${claim.number}` : 'goods'} on ${out.po.number} (${out.grn.number})${scanned ? `, ${scanned} serial number${scanned === 1 ? '' : 's'}` : ''}${inspection ? ', for inspection' : ''}${out.grn.missing?.length ? `, ${out.grn.missing.length} missing` : ''}`,
  });
  // The goods came with a dispatch of the vendor: its courier line says the company received it (the vendor is told).
  if (out.grn.shipmentId) {
    await markReceived(ctx, out.po._id, out.grn.shipmentId, out.grn.number);
    out.po = (await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: out.po._id })) || out.po;
  }
  changed(ctx.tenantId);
  return out;
}

/**
 * Serials claimed as missing (procure/claims.js) that turn up on an ordinary receipt count as their
 * shortage claim's replacement, so a claim does not stay open for goods that came.
 */
async function lateOnClaims(ctx, grn, serials, session) {
  const claims = await VendorClaim.find({ tenantId: ctx.tenantId, orderId: grn.orderId, kind: 'shortage', state: { $in: ['open', 'acknowledged', 'disputed'] }, 'lines.serials': { $in: serials } }).session(session);
  for (const c of claims) {
    let came = 0;
    for (const l of c.lines) {
      const n = (l.serials || []).filter((s) => serials.includes(s)).length;
      if (!n) continue;
      l.replaced = Math.min(l.qty, r2((l.replaced || 0) + n));
      came += n;
    }
    c.receiptIds.push(grn._id);
    const done = c.lines.every((l) => (l.replaced || 0) >= l.qty - 1e-9);
    c.history.push({ by: 'company', byName: ctx.userName, action: done ? 'settled: the goods came' : 'some of the goods came', note: `${grn.number}: ${came} of the missing serial number${came === 1 ? '' : 's'}` });
    if (done) c.set({ state: 'settled', settledBy: 'replacement', settledAt: new Date() });
    await c.save({ session });
  }
}

/**
 * The vendor's bill for what arrived and is not billed yet: a purchase (Billing → Purchases) with
 * the order's prices, linked to the order. It moves no stock (the receipts did) and becomes the
 * amount owed to the vendor.
 */
export async function billOrder(ctx, poId, input) {
  // One bill at a time per order: two clicks cannot bill the same goods twice.
  const r = await withLease(`procure.bill:${ctx.tenantId}:${assertId(poId)}`, 120_000, () => billOrderNow(ctx, poId, input));
  if (!r.ran) throw ApiError.conflict('A bill for this order is being recorded right now');
  return r.result;
}

async function billOrderNow(ctx, poId, input) {
  const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(poId) });
  if (!po) throw ApiError.notFound('Purchase order not found');
  const { billed } = await billedOf(ctx, po, { all: true });
  const lines = po.items.map((i) => ({ i, qty: r2(i.received - (billed.get(String(i._id)) || 0)) })).filter((x) => x.qty > 0);
  if (!lines.length) throw ApiError.conflict('Nothing has arrived that is not billed yet');
  // The vendor's bill number is recorded once (docs/VENDOR_SCM_PLAN.md, phase 3).
  const taken = await billNoTaken(ctx, po.vendorId, input.billNo);
  if (taken) throw ApiError.conflict(`Bill number ${input.billNo} is already on ${taken.number}`, { fieldErrors: { billNo: 'Already recorded' } });
  // Due by the order's terms: its credit days after the bill (none set: the vendor's own), or at once.
  // A typed due date is the vendor's own paper and is not refused; only the days the company gives are capped at 30
  // (an old order with more is cut here, the order itself is never rewritten).
  const date = input.date || new Date();
  const billDays = clampCreditDays(po.creditDays);
  const dueDate = input.dueDate
    || (po.terms === 'advance' || po.terms === 'on_delivery' ? date : billDays > 0 ? new Date(new Date(date).getTime() + billDays * 864e5) : undefined);
  // An invoice the vendor made in its portal worked out the type of GST from the two GSTINs' states: the bill takes it, instead of comparing
  // the free-text states of the two records (modules/vendor-invoices).
  const made = input.billNo ? await VendorInvoice.findOne({ tenantId: ctx.tenantId, orderId: po._id, key: invoiceKey(input.billNo), 'lines.0': { $exists: true } }).select('interState').lean() : null;
  const bill = await createPurchase(ctx, {
    vendorId: po.vendorId, billNo: input.billNo, date, dueDate, updateCost: true, ...(typeof made?.interState === 'boolean' ? { interState: made.interState } : {}),
    items: lines.map(({ i, qty: q }) => ({ productId: i.productId, name: i.name, hsn: i.hsn, unit: i.unit, qty: q, unitPrice: i.unitPrice, gstRate: i.gstRate })),
    notes: `Bill for purchase order ${po.number}`,
    orderId: po._id, orderLines: lines.map(({ i, qty: q }) => ({ lineId: i._id, qty: q })), branchId: po.branchId,
  });
  po.billIds.push(bill._id);
  await po.save();
  await linkBillToInvoice(ctx, po, bill); // the vendor's invoice with this number is billed by it
  // The bill is counted on the order and the status worked out from a fresh read, written only if nothing
  // else counted meanwhile (refreshOrderStatus): a bill of the order cancelled at the same moment is never
  // overwritten by what was read before it.
  const now = (await settleOrderStatus(ctx, po._id)) || po;
  // What was paid ahead on the order (advance, or paid on delivery before the bill) now pays the bill.
  await withTxn((session) => applyAdvance(ctx, now, bill._id, session));
  changed(ctx.tenantId);
  return { order: await orderView(ctx, now), bill: { id: String(bill._id), number: bill.number, grandTotal: bill.totals.grandTotal } };
}

// ------------------------------------------------------------------------------------------------
// Reordering

/**
 * What is already asked for or on its way, per product: open requests and undelivered orders (less
 * what a shortage closed as not coming with the vendor left out: it is not on its way).
 */
export async function onOrder(ctx, productIds) {
  const ids = productIds.map((x) => assertId(String(x)));
  const [reqs, orders] = await Promise.all([
    PurchaseRequest.find({ tenantId: ctx.tenantId, status: { $in: ['pending', 'approved'] }, 'items.productId': { $in: ids } }).select('number items').lean(),
    PurchaseOrder.find({ tenantId: ctx.tenantId, status: { $in: ['open', 'partly_received'] }, 'items.productId': { $in: ids } }).select('number status items').lean(),
  ]);
  // Only a partly received order can have goods closed as not coming (as orderMoney reads them).
  const partly = orders.filter((o) => o.status === 'partly_received').map((o) => o._id);
  const claims = partly.length ? await VendorClaim.find({ tenantId: ctx.tenantId, orderId: { $in: partly }, kind: 'shortage', state: 'settled', settledBy: 'short' }).setOptions(orderReads()).select('orderId kind state settledBy lines.lineId lines.qty lines.replaced').lean() : [];
  const notComing = notComingOf(claims); // by order line id, unique across orders
  const m = new Map();
  const add = (pid, n, doc) => {
    const k = String(pid);
    const cur = m.get(k) || { qty: 0, docs: [] };
    cur.qty = r2(cur.qty + n);
    if (!cur.docs.includes(doc)) cur.docs.push(doc);
    m.set(k, cur);
  };
  for (const r of reqs) for (const i of r.items) if (i.productId && ids.some((x) => same(x, i.productId))) add(i.productId, i.qty, r.number);
  for (const o of orders) {
    for (const i of o.items) {
      if (!i.productId || !ids.some((x) => same(x, i.productId))) continue;
      const left = stillToCome(i, notComing);
      if (left > 0) add(i.productId, left, o.number);
    }
  }
  return m;
}

/** How much to ask for: the product's reorder quantity, else enough to reach twice its low-stock level. */
export function reorderQtyOf(p, pending = 0) {
  const want = p.reorderQty > 0 ? p.reorderQty : Math.max(1, 2 * (p.lowStockAt || 0) - (p.stock || 0));
  return Math.max(0, r2(want - pending));
}

/** Products at or below their low-stock level, with what is on order and the quantity to ask for. */
export async function reorderList(ctx) {
  const low = await Product.find({ tenantId: ctx.tenantId, trackStock: true, active: true, $expr: { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] } })
    .sort({ stock: 1 }).limit(200).select('name unit stock lowStockAt reorderQty vendorId purchasePrice').lean();
  const pending = await onOrder(ctx, low.map((p) => p._id));
  const vendors = await Vendor.find({ tenantId: ctx.tenantId, _id: { $in: low.map((p) => p.vendorId).filter(Boolean) } }).select('name').lean();
  const vname = new Map(vendors.map((v) => [String(v._id), v.name]));
  return low.map((p) => {
    const o = pending.get(String(p._id));
    return {
      productId: String(p._id), name: p.name, unit: p.unit, stock: p.stock, lowStockAt: p.lowStockAt || 0,
      onOrder: o?.qty || 0, onOrderIn: o?.docs || [], suggest: reorderQtyOf(p, o?.qty || 0),
      vendorId: p.vendorId ? String(p.vendorId) : null, vendorName: p.vendorId ? vname.get(String(p.vendorId)) || null : null, cost: p.purchasePrice || 0,
    };
  });
}
