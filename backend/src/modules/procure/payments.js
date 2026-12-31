import { Purchase, VendorPayment } from '../billing-plus/model.js';
import { GoodsReceipt, PurchaseOrder, VendorClaim } from './models.js';
import { localDate } from '../../services/helpers.js';
import { branchLocked, currentBranchId } from '../../utils/tenantContext.js';
import { paymentSplit } from '../payproof/checks.js';

/**
 * How an order's own records (its receipts, claims, bills and payments) are read once the order is:
 * whichever branch the Super Admin is viewing (they were filed under the order's branch, or under the
 * receiver's when it had none), but for someone held to a branch, in what they are shown, only theirs
 * and the shared ones. `all`: every branch's, for anyone, where the reads decide what may be done (what
 * is left to bill or to pay, the order's status), so nothing is billed or paid twice for records the
 * reader does not see.
 */
export const orderReads = ({ all = false } = {}) => (all || !branchLocked() ? { allBranches: true } : {});

const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;
const EPS = 1e-9;

/** Per order line id: the quantity of shortage claims closed as not coming with the vendor (claims.js closeShort), less what came for them. */
export function notComingOf(claims = []) {
  const notComing = new Map();
  for (const c of claims) {
    if (c.kind !== 'shortage' || c.state !== 'settled' || c.settledBy !== 'short') continue;
    for (const l of c.lines || []) notComing.set(String(l.lineId), r3((notComing.get(String(l.lineId)) || 0) + Math.max(0, (l.qty || 0) - (l.replaced || 0))));
  }
  return notComing;
}

/** What is still to come on an order line: ordered less received, less what is not coming (never below 0). */
export function stillToCome(line, notComing) {
  const left = Math.max(0, r3(r2(line.qty || 0) - r2(line.received || 0)));
  return Math.max(0, r3(left - Math.min(left, notComing.get(String(line._id)) || 0)));
}

/**
 * How far an order's goods have come, line by line, with its quantities rounded as they are kept (an
 * order's to 2 places, a claim's to 3): received; expected, which is what was ordered less a shortage
 * closed as not coming with the vendor (claims.js closeShort; only what is still missing counts, so
 * goods that came after it was closed are not counted twice); not coming; billed (its bills that are
 * not cancelled, as service.js billedOf counts them). `allIn`: nothing more to come; `billedAll`:
 * everything received is billed.
 */
export function progressOf(po, claims = [], bills = []) {
  const notComing = notComingOf(claims);
  const billedBy = new Map();
  for (const b of bills) {
    if (b.status === 'Cancelled') continue;
    for (const l of b.orderLines || []) billedBy.set(String(l.lineId), r2((billedBy.get(String(l.lineId)) || 0) + (l.qty || 0)));
  }
  const out = { ordered: 0, received: 0, expected: 0, short: 0, billed: 0, allIn: true, billedAll: true };
  for (const i of po.items || []) {
    const k = String(i._id);
    const qty = r2(i.qty || 0);
    const got = r2(i.received || 0);
    const short = Math.min(Math.max(0, r3(qty - got)), notComing.get(k) || 0);
    const expected = Math.max(got, r3(qty - short));
    const billed = billedBy.get(k) || 0;
    out.ordered += qty;
    out.received += got;
    out.expected += expected;
    out.short += short;
    out.billed += billed;
    if (got + EPS < expected) out.allIn = false;
    if (billed + EPS < got) out.billedAll = false;
  }
  for (const k of ['ordered', 'received', 'expected', 'short', 'billed']) out[k] = r3(out[k]);
  out.allIn = out.allIn && out.received > 0;
  return out;
}

/**
 * Money on a purchase order (modules/procure), for the company's Buying page and the vendor's
 * portal alike. Read from the documents: the order's bills (Billing → Purchases) with what is paid
 * on them, and payments made against the order that no bill has taken yet (its advance).
 *
 * The terms say when the money is due:
 *  - credit: within the order's credit days of the vendor's bill (the bill's due date);
 *  - advance: in full before the vendor dispatches (due from the day it was ordered);
 *  - on delivery: in full when the goods arrive (due on the day the first goods came in).
 */
export const TERMS = ['credit', 'advance', 'on_delivery'];
const ymdOf = (d) => (d ? localDate('Asia/Kolkata', new Date(d)) : null);
const payable = (b) => b.status !== 'Cancelled' && (b.amountPaid || 0) < (b.totals?.grandTotal || 0);
/** A bill someone held to the branch `home` may pay: one filed under it, or under no branch. */
const payableBy = (b, home) => !b.branchId || String(b.branchId) === home;

/**
 * Per order id: { terms, creditDays, total, billed, paid, advance, balance, dueOn, state, unbilled }.
 * What is owed is the order's total until it is all in and billed (or cancelled), then its bills. An
 * order whose shortage was closed as not coming with the vendor (claims.js closeShort) is received once
 * nothing else is to come, and billed once that is billed (service.js statusOf); until then, once the
 * rest has come and is billed it owes its bills too, for every reader of it (the order sheet and list,
 * its journey, payments against it, the vendor's portal, credit exposure).
 * `unbilled`: what it will still owe once billed (0 once its bills are what it owes): credit exposure.
 * `payable`: what this reader may pay against it: for someone held to a branch, what is owed less what is
 * open on its bills filed under another branch (those are paid there: payAgainstOrder); else all of it.
 * `all`: its records read in every branch (orderReads), for the checks before paying it.
 */
export async function orderMoney(tenantId, orders, { session, all = false } = {}) {
  const ids = orders.map((o) => o._id);
  const out = new Map();
  if (!ids.length) return out;
  const reads = orderReads({ all });
  // Only a partly received order can have goods not coming (all received is received or billed already).
  const partly = orders.filter((o) => o.status === 'partly_received').map((o) => o._id);
  const [bills, held, firstIn, shortClaims] = await Promise.all([
    // The bills of these orders, whichever branch is being viewed (the orders were read already).
    Purchase.find({ tenantId, orderId: { $in: ids }, status: { $ne: 'Cancelled' } }).setOptions(reads).select('orderId totals amountPaid dueDate status orderLines branchId').session(session || null).lean(),
    VendorPayment.aggregate([{ $match: { tenantId, orderId: { $in: ids }, purchaseId: null, deletedAt: null } }, { $group: { _id: '$orderId', amount: { $sum: '$amount' } } }]).session(session || null),
    GoodsReceipt.aggregate([{ $match: { tenantId, orderId: { $in: ids } } }, { $group: { _id: '$orderId', at: { $min: '$receivedAt' } } }]).session(session || null),
    partly.length ? VendorClaim.find({ tenantId, orderId: { $in: partly }, kind: 'shortage', state: 'settled', settledBy: 'short' }).setOptions(reads).select('orderId kind state settledBy lines.lineId lines.qty lines.replaced').session(session || null).lean() : [],
  ]);
  const heldBy = new Map(held.map((r) => [String(r._id), r.amount]));
  const inBy = new Map(firstIn.map((r) => [String(r._id), r.at]));
  // The orders with goods not coming: all in and billed owes the bills. Their lines, when not read with them.
  const claimsOf = new Map();
  for (const c of shortClaims) claimsOf.set(String(c.orderId), [...(claimsOf.get(String(c.orderId)) || []), c]);
  const bare = orders.filter((o) => claimsOf.has(String(o._id)) && !o.items).map((o) => o._id);
  const itemsOf = new Map(bare.length ? (await PurchaseOrder.find({ tenantId, _id: { $in: bare } }).setOptions(reads).select('items').session(session || null).lean()).map((o) => [String(o._id), o.items]) : []);
  const whole = new Set(orders.filter((o) => claimsOf.has(String(o._id))).filter((o) => {
    const k = String(o._id);
    const pr = progressOf({ items: o.items || itemsOf.get(k) || [] }, claimsOf.get(k), bills.filter((b) => String(b.orderId) === k));
    return pr.allIn && pr.billedAll;
  }).map((o) => String(o._id)));
  const today = localDate('Asia/Kolkata');
  const home = branchLocked() ? String(currentBranchId() || '') : null;
  for (const o of orders) {
    const k = String(o._id);
    const mine = bills.filter((b) => String(b.orderId) === k);
    const elsewhere = home ? mine.filter((b) => !payableBy(b, home)).reduce((a, b) => a + Math.max(0, (b.totals?.grandTotal || 0) - (b.amountPaid || 0)), 0) : 0;
    const total = o.totals?.grandTotal || 0;
    const billed = mine.reduce((a, b) => a + (b.totals?.grandTotal || 0), 0);
    const advance = heldBy.get(k) || 0;
    const paid = mine.reduce((a, b) => a + (b.amountPaid || 0), 0) + advance;
    // What the company owes for it: the order, or what was billed once it is all in (or cancelled).
    const base = o.status === 'cancelled' || o.status === 'billed' || whole.has(k) ? billed : Math.max(total, billed);
    const balance = base - paid;
    const terms = o.terms || 'credit';
    let dueOn;
    if (terms === 'advance') dueOn = ymdOf(o.date);
    else if (terms === 'on_delivery') dueOn = ymdOf(inBy.get(k));
    else dueOn = mine.filter(payable).map((b) => ymdOf(b.dueDate)).filter(Boolean).sort()[0] || null;
    const state = base <= 0 && paid <= 0 ? 'none'
      : balance <= 0 ? 'paid'
        : dueOn && dueOn < today && terms !== 'advance' ? 'overdue'
          : dueOn ? 'due'
            : 'not_due';
    out.set(k, { terms, creditDays: o.creditDays || 0, total, billed, paid, advance, balance, dueOn, state, unbilled: Math.max(0, base - billed), payable: Math.max(0, balance - elsewhere) });
  }
  return out;
}

export const moneyOf = async (tenantId, order, opts) => (await orderMoney(tenantId, [order], opts)).get(String(order._id));

const billStatus = (p) => (p.amountPaid <= 0 ? 'Unpaid' : p.amountPaid >= p.totals.grandTotal ? 'Paid' : 'Partially Paid');

/**
 * Puts an amount onto bills, oldest first: `rows` are the payments to make or move. Each payment
 * that fits a bill is linked to it; one bigger than what is left on a bill is split in two (the
 * total paid, and each account's total, stay the same). Returns how much was put on bills.
 */
export async function onBills(bills, take, session) {
  let used = 0;
  for (const b of bills) {
    while (take.left() > 0 && b.totals.grandTotal - b.amountPaid > 0) {
      const room = b.totals.grandTotal - b.amountPaid;
      const n = await take.next(b, room, session);
      if (!n) break;
      b.amountPaid += n;
      b.status = billStatus(b);
      used += n;
    }
    if (b.isModified()) await b.save({ session });
  }
  return used;
}

/** The order's advance (payments against it that no bill has taken) goes onto its bill. */
export async function applyAdvance(ctx, po, billId, session) {
  const bill = await Purchase.findOne({ tenantId: ctx.tenantId, _id: billId }).session(session);
  if (!bill || bill.status === 'Cancelled') return 0;
  // The whole advance, as orderMoney counts it (in every branch: it is never left behind unseen).
  const rows = await VendorPayment.find({ tenantId: ctx.tenantId, orderId: po._id, purchaseId: null }).setOptions(orderReads({ all: true })).sort({ paidAt: 1, _id: 1 }).session(session);
  let i = 0;
  return onBills([bill], {
    left: () => rows.slice(i).reduce((a, r) => a + r.amount, 0),
    async next(b, room) {
      const r = rows[i];
      if (!r) return 0;
      if (r.amount <= room) {
        r.purchaseId = b._id;
        if (b.branchId) r.branchId = b.branchId;
        await r.save({ session });
        i += 1;
        return r.amount;
      }
      // Part of this payment pays the bill; the rest stays the order's advance.
      r.amount -= room;
      await r.save({ session });
      const { _id, createdAt: _c, updatedAt: _u, __v, ...rest } = r.toObject();
      const [part] = await VendorPayment.create([{ ...rest, amount: room, purchaseId: b._id, ...(b.branchId ? { branchId: b.branchId } : {}) }], { session });
      await paymentSplit(ctx, 'vendor', r._id, part._id, session);
      return room;
    },
  }, session);
}

/**
 * What the company has with the vendor on account (money paid ahead with no bill and no order, and
 * the rest of a debit or credit note larger than its bill) goes onto open bills: the ones given, or
 * every open bill oldest first. A row bigger than what is left on a bill is split. Returns the amount moved.
 */
export async function applyOnAccount(ctx, vendorId, billIds, session) {
  const bills = await Purchase.find({ tenantId: ctx.tenantId, vendorId, status: { $in: ['Unpaid', 'Partially Paid'] }, ...(billIds?.length ? { _id: { $in: billIds } } : {}) }).sort({ dueDate: 1, date: 1, _id: 1 }).session(session);
  const rows = await VendorPayment.find({ tenantId: ctx.tenantId, vendorId, purchaseId: null, orderId: null }).sort({ paidAt: 1, _id: 1 }).session(session);
  let i = 0;
  return onBills(bills, {
    left: () => rows.slice(i).reduce((a, r) => a + r.amount, 0),
    async next(b, room) {
      const r = rows[i];
      if (!r) return 0;
      if (r.amount <= room) {
        r.purchaseId = b._id;
        if (b.branchId) r.branchId = b.branchId;
        await r.save({ session });
        i += 1;
        return r.amount;
      }
      r.amount -= room;
      await r.save({ session });
      const { _id, createdAt: _c, updatedAt: _u, __v, ...rest } = r.toObject();
      const [part] = await VendorPayment.create([{ ...rest, amount: room, purchaseId: b._id, ...(b.branchId ? { branchId: b.branchId } : {}) }], { session });
      await paymentSplit(ctx, 'vendor', r._id, part._id, session);
      return room;
    },
  }, session);
}

/**
 * A payment against an order: onto its open bills first (oldest first), the rest held as its
 * advance. `base` fields are those of every payment row made (vendor, mode, account…).
 */
export async function payAgainstOrder(ctx, po, amount, base, session) {
  // Its open bills read as orderMoney read them for the check before (in every branch), so a payment for
  // a billed order pays its bill and is never held as an advance. Someone held to a branch pays only the
  // bills filed under it (or no branch): the check before (payOrder) keeps the amount to what those, and
  // what is not billed yet, leave owed; another branch's bill is paid there (models/plugins.js tagBranch).
  const home = branchLocked() ? String(currentBranchId() || '') : null;
  const open = await Purchase.find({ tenantId: ctx.tenantId, orderId: po._id, status: { $in: ['Unpaid', 'Partially Paid'] } }).setOptions(orderReads({ all: true })).sort({ date: 1, _id: 1 }).session(session);
  const bills = home ? open.filter((b) => payableBy(b, home)) : open;
  const made = [];
  let left = amount;
  await onBills(bills, {
    left: () => left,
    async next(b, room) {
      const n = Math.min(room, left);
      const [row] = await VendorPayment.create([{ ...base, orderId: po._id, purchaseId: b._id, amount: n, ...(b.branchId ? { branchId: b.branchId } : {}) }], { session });
      made.push(row);
      left -= n;
      return n;
    },
  }, session);
  if (left > 0) {
    const [row] = await VendorPayment.create([{ ...base, orderId: po._id, amount: left, ...(po.branchId ? { branchId: po.branchId } : {}) }], { session });
    made.push(row);
  }
  return made;
}
