import { Purchase, VendorPayment } from '../billing-plus/model.js';
import { GoodsReceipt } from './models.js';
import { localDate } from '../../services/helpers.js';
import { paymentSplit } from '../payproof/checks.js';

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

/** Per order id: { terms, creditDays, total, billed, paid, advance, balance, dueOn, state }. */
export async function orderMoney(tenantId, orders, { session } = {}) {
  const ids = orders.map((o) => o._id);
  const out = new Map();
  if (!ids.length) return out;
  const [bills, held, firstIn] = await Promise.all([
    Purchase.find({ tenantId, orderId: { $in: ids }, status: { $ne: 'Cancelled' } }).select('orderId totals amountPaid dueDate status').session(session || null).lean(),
    VendorPayment.aggregate([{ $match: { tenantId, orderId: { $in: ids }, purchaseId: null, deletedAt: null } }, { $group: { _id: '$orderId', amount: { $sum: '$amount' } } }]).session(session || null),
    GoodsReceipt.aggregate([{ $match: { tenantId, orderId: { $in: ids } } }, { $group: { _id: '$orderId', at: { $min: '$receivedAt' } } }]).session(session || null),
  ]);
  const heldBy = new Map(held.map((r) => [String(r._id), r.amount]));
  const inBy = new Map(firstIn.map((r) => [String(r._id), r.at]));
  const today = localDate('Asia/Kolkata');
  for (const o of orders) {
    const k = String(o._id);
    const mine = bills.filter((b) => String(b.orderId) === k);
    const total = o.totals?.grandTotal || 0;
    const billed = mine.reduce((a, b) => a + (b.totals?.grandTotal || 0), 0);
    const advance = heldBy.get(k) || 0;
    const paid = mine.reduce((a, b) => a + (b.amountPaid || 0), 0) + advance;
    // What the company owes for it: the order, or what was billed once it is all in (or cancelled).
    const base = o.status === 'cancelled' || o.status === 'billed' ? billed : Math.max(total, billed);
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
    out.set(k, { terms, creditDays: o.creditDays || 0, total, billed, paid, advance, balance, dueOn, state });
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
  const rows = await VendorPayment.find({ tenantId: ctx.tenantId, orderId: po._id, purchaseId: null }).sort({ paidAt: 1, _id: 1 }).session(session);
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
  const bills = await Purchase.find({ tenantId: ctx.tenantId, orderId: po._id, status: { $in: ['Unpaid', 'Partially Paid'] } }).sort({ date: 1, _id: 1 }).session(session);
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
