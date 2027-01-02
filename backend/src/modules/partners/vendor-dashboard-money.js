import { Purchase, VendorPayment } from '../billing-plus/model.js';
import { vendorBalances } from '../billing-plus/balances.js';
import { dayGap, dueWindow, isLate, lateDaysExpr } from '../billing-plus/bill-due.js';
import { ymdOf } from '../billing-plus/util.js';
import { creditOf } from '../procure/credit.js';
import { DAY } from './common.js';
import { billView } from './service.js';

/**
 * The money blocks of a vendor's overview (vendor-dashboard.js): what the company owes it, what it billed and was paid each month,
 * its bills by age, the bills that fall due next, its latest payments and the credit it gives. Read with "Money: see" only.
 *
 * Every number comes from the same records, and is counted the same way, as the page it links to:
 *  - owed, billed, paid, credited: vendorBalances, as the overview and the statement count them (whatever a row's date: a bill or payment
 *    dated ahead is recorded and already counts, so the pages agree). Owed is what the bills still open come to, plus what it brought forward,
 *    less what was paid before a bill (`reconcile` says each part, so the figures add up on the screen);
 *  - late: an unpaid or part-paid bill whose due day is over, by the India day (billing-plus/bill-due.js: the same rule as every other page and
 *    as the Payables aging; a bill with no pay-by date counts from its own date), and its balance;
 *  - the credit figures: procure/credit.js creditOf, the Credit page's own account.
 * "This month", the six-month chart and the latest payments read only what is dated by now; what is dated ahead is counted in `ahead` and said.
 * A payment is counted as a person counts it: the rows one transfer made on several bills are one payment (`reference` is what ties them).
 * Money is integer paise, a day is India time, a month is `YYYY-MM` in India time.
 */

const IST = '+05:30';
const OPEN_BILL = ['Unpaid', 'Partially Paid'];
export const SOON_DAYS = 14;
const MONTHS = 6;
const SOON_LIST = 10;
const PAYMENTS_LIST = 8;
const BILLS_LIST = 6;
/** The payment pace is averaged over the latest this many bills paid in full, found among the last this many that were paid on. */
const PACE_BILLS = 200;
const PACE_LOOK = 1000;
/** The latest this many payment rows are put together into payments for the list (a transfer is a few rows: one on each bill it paid). */
const PAYMENT_ROWS = 400;

/** How old an unpaid bill's lateness is, from "not due yet" to "over 60 days late": the order the screen draws them. */
export const AGE_KEYS = ['not_due', 'late_1_30', 'late_31_60', 'late_over_60'];

/** The last `n` months of India time, oldest first, ending with the month of `today` (YYYY-MM-DD). */
export function lastMonths(today, n = MONTHS) {
  let [y, m] = today.split('-').map(Number);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}
/** Midnight at the start of a month, India time. */
const monthStart = (ym) => new Date(`${ym}-01T00:00:00${IST}`);

const lateBill = (b, now) => OPEN_BILL.includes(b.status) && isLate(b, now);

/**
 * One payment as a person counts it, for a group stage: the rows of one transfer (one on each bill it paid) keep its day and moment, its way and its
 * reference, so they share a key; a row with no reference is a payment of its own.
 */
const TRANSFER = {
  $cond: [
    { $gt: [{ $strLenCP: { $trim: { input: { $ifNull: ['$reference', ''] } } } }, 0] },
    { $concat: [{ $dateToString: { format: '%Y-%m-%dT%H:%M:%S.%LZ', date: '$paidAt' } }, '|', { $ifNull: ['$mode', ''] }, '|', { $toLower: { $trim: { input: { $ifNull: ['$reference', ''] } } } }] },
    { $toString: '$_id' },
  ],
};

/**
 * How many days the company takes to pay: for the bills it paid in full in the last 12 months (by the day of the bill's last payment; money only, a
 * credit or debit note is not a payment), the days from the bill's date to that payment, averaged over the latest 200. A payment made before the bill's
 * date counts as paid on it. Null when no bill qualifies: nothing is guessed. `capped` says there were more than it looked through.
 */
async function payPace(t, now) {
  const since = new Date(now.getTime() - 365 * DAY);
  const last = await VendorPayment.aggregate([
    { $match: { ...t, deletedAt: null, kind: { $ne: 'note' }, purchaseId: { $ne: null }, paidAt: { $gte: since, $lte: now } } },
    { $group: { _id: '$purchaseId', at: { $max: '$paidAt' } } },
    { $sort: { at: -1 } },
    { $limit: PACE_LOOK },
  ]);
  if (!last.length) return null;
  const paid = await Purchase.find({ ...t, _id: { $in: last.map((r) => r._id) }, status: 'Paid' }).select('date').lean();
  const dated = new Map(paid.map((b) => [String(b._id), b.date]));
  const counted = last.filter((r) => dated.has(String(r._id)));
  const used = counted.slice(0, PACE_BILLS);
  if (!used.length) return null;
  const days = used.map((r) => Math.max(0, dayGap(ymdOf(dated.get(String(r._id))), ymdOf(r.at))));
  return { days: Math.round((days.reduce((a, d) => a + d, 0) / days.length) * 10) / 10, bills: days.length, capped: counted.length > PACE_BILLS || last.length >= PACE_LOOK };
}

/**
 * The latest payments, each one a transfer as a person counts it (the Payments page lists the rows): its amount, way and reference, and the one bill it paid
 * (`bill`) or how many (`bills`); `onAccount` says some of it is held with no bill. Money paid to it only (a note shows on its bill, the statement and the
 * Credit page), dated by now. `more` says there are older ones than the list.
 */
async function paymentsOf(t, now) {
  const groups = await VendorPayment.aggregate([
    { $match: { ...t, deletedAt: null, kind: { $ne: 'note' }, paidAt: { $lte: now } } },
    { $sort: { paidAt: -1 } },
    { $limit: PAYMENT_ROWS },
    { $group: { _id: TRANSFER, id: { $first: '$_id' }, amount: { $sum: '$amount' }, mode: { $first: '$mode' }, reference: { $first: '$reference' }, paidAt: { $first: '$paidAt' }, bills: { $addToSet: '$purchaseId' } } },
    { $sort: { paidAt: -1, id: -1 } },
    { $limit: PAYMENTS_LIST + 1 },
  ]);
  const shown = groups.slice(0, PAYMENTS_LIST);
  const single = shown.map((g) => g.bills.filter(Boolean)).filter((l) => l.length === 1).map((l) => l[0]);
  const named = single.length ? new Map((await Purchase.find({ ...t, _id: { $in: single } }).select('number billNo').lean()).map((b) => [String(b._id), b])) : new Map();
  return {
    more: groups.length > PAYMENTS_LIST,
    items: shown.map((g) => {
      const ids = g.bills.filter(Boolean);
      const b = ids.length === 1 ? named.get(String(ids[0])) : null;
      return {
        id: String(g.id), amount: g.amount, mode: g.mode, reference: g.reference || '', paidAt: g.paidAt,
        bill: b?.number ? { id: String(b._id), number: b.number, billNo: b.billNo || '' } : null, bills: ids.length, onAccount: ids.length < g.bills.length,
      };
    }),
  };
}

export async function moneyBlock(ctx, vid, now, today) {
  const t = { tenantId: ctx.tenantId, vendorId: vid };
  const months = lastMonths(today);
  const from = monthStart(months[0]);
  const soon = dueWindow(now, SOON_DAYS);
  const month = (f) => ({ $dateToString: { format: '%Y-%m', date: f, timezone: 'Asia/Kolkata' } });
  const coming = { left: { $gt: 0 }, dueAt: { $gte: soon.from, $lt: soon.to } };
  const moneyRows = { ...t, deletedAt: null, kind: { $ne: 'note' } };
  const [bal, openBills, billedBy, paidBy, pays, latest, pace, credit, billsAhead, paysAhead] = await Promise.all([
    vendorBalances(ctx, [vid]),
    Purchase.aggregate([
      { $match: { ...t, deletedAt: null, status: { $in: OPEN_BILL } } },
      {
        $addFields: {
          left: { $max: [0, { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $ifNull: ['$amountPaid', 0] }] }] },
          // Whole India days past the due day (the pay-by day, else the bill's own day): 0 on the due day itself, at any hour of it.
          lateDays: lateDaysExpr(now),
          dueAt: { $ifNull: ['$dueDate', '$date'] },
        },
      },
      {
        $facet: {
          age: [{
            $group: {
              _id: { $switch: { branches: [{ case: { $lte: ['$lateDays', 0] }, then: AGE_KEYS[0] }, { case: { $lte: ['$lateDays', 30] }, then: AGE_KEYS[1] }, { case: { $lte: ['$lateDays', 60] }, then: AGE_KEYS[2] }], default: AGE_KEYS[3] } },
              count: { $sum: 1 },
              amount: { $sum: '$left' },
            },
          }],
          oldest: [{ $match: { left: { $gt: 0 } } }, { $sort: { date: 1, _id: 1 } }, { $limit: 1 }, { $project: { number: 1, billNo: 1, date: 1, dueDate: 1, left: 1 } }],
          soon: [{ $match: coming }, { $sort: { dueAt: 1, _id: 1 } }, { $limit: SOON_LIST }, { $project: { number: 1, billNo: 1, date: 1, dueDate: 1, dueAt: 1, left: 1 } }],
          soonTotal: [{ $match: coming }, { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$left' } } }],
        },
      },
    ]),
    Purchase.aggregate([
      { $match: { ...t, deletedAt: null, status: { $ne: 'Cancelled' }, date: { $gte: from, $lte: now } } },
      { $group: { _id: month('$date'), amount: { $sum: { $ifNull: ['$totals.grandTotal', 0] } }, count: { $sum: 1 } } },
    ]),
    // Money paid to it only, as its Payments page: debit and credit notes show on their bill, the statement and the Credit page. A transfer is one payment.
    VendorPayment.aggregate([
      { $match: { ...moneyRows, paidAt: { $gte: from, $lte: now } } },
      { $group: { _id: { m: month('$paidAt'), k: TRANSFER }, amount: { $sum: '$amount' } } },
      { $group: { _id: '$_id.m', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
    paymentsOf(t, now),
    Purchase.find(t).sort({ date: -1 }).limit(BILLS_LIST).select('number billNo date dueDate status totals amountPaid orderId').lean(),
    payPace(t, now),
    creditOf(ctx, vid),
    // What is dated after now is recorded (so it is owed, or paid) but is not this month's yet.
    Purchase.aggregate([
      { $match: { ...t, deletedAt: null, status: { $ne: 'Cancelled' }, date: { $gt: now } } },
      { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$totals.grandTotal', 0] } }, from: { $min: '$date' } } },
    ]),
    VendorPayment.aggregate([
      { $match: { ...moneyRows, paidAt: { $gt: now } } },
      { $group: { _id: TRANSFER, amount: { $sum: '$amount' }, at: { $min: '$paidAt' } } },
      { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$amount' }, from: { $min: '$at' } } },
    ]),
  ]);

  const b = bal.get(String(vid)) || { purchased: 0, paid: 0, balance: 0, bills: 0, opening: 0, noteTotal: 0 };
  const facet = openBills[0] || { age: [], oldest: [], soon: [], soonTotal: [] };
  const ageBy = new Map(facet.age.map((r) => [r._id, r]));
  const age = AGE_KEYS.map((key) => ({ key, count: ageBy.get(key)?.count || 0, amount: ageBy.get(key)?.amount || 0 }));
  const late = age.slice(1);
  const billed = new Map(billedBy.map((r) => [r._id, r]));
  const paid = new Map(paidBy.map((r) => [r._id, r]));
  const thisMonth = months[months.length - 1];
  const oldest = facet.oldest[0];
  const total = facet.soonTotal[0];
  // What is due to you, by its parts: the bills still open (`age`), what it brought forward, less the money paid before a bill (on account or on an
  // order not billed yet), and whatever else there is, so the screen can add them up to the figure above.
  const paidBefore = (credit.advance?.onAccount || 0) + (credit.advance?.onOrders || 0);
  const openTotal = age.reduce((a, x) => a + x.amount, 0);
  const ahead = (r) => ({ count: r?.count || 0, amount: r?.amount || 0, from: r?.from || null });
  return {
    // As the overview has always counted them (credited: the credit notes, which are not money and are taken off what is owed).
    purchased: b.purchased, paid: b.paid, credited: b.noteTotal || 0, outstanding: b.balance, bills: b.bills,
    reconcile: { opening: b.opening || 0, paidBefore, other: b.balance - openTotal - (b.opening || 0) + paidBefore },
    overdue: { count: late.reduce((a, x) => a + x.count, 0), amount: late.reduce((a, x) => a + x.amount, 0) },
    billedThisMonth: { amount: billed.get(thisMonth)?.amount || 0, count: billed.get(thisMonth)?.count || 0 },
    paidThisMonth: { amount: paid.get(thisMonth)?.amount || 0, count: paid.get(thisMonth)?.count || 0 },
    oldestUnpaid: oldest ? { id: String(oldest._id), number: oldest.number, billNo: oldest.billNo || '', date: oldest.date, balance: oldest.left, days: Math.max(0, dayGap(ymdOf(oldest.date), today)) } : null,
    payPace: pace,
    months: months.map((m) => ({ month: m, billed: billed.get(m)?.amount || 0, paid: paid.get(m)?.amount || 0 })),
    age,
    dueSoon: {
      days: SOON_DAYS, count: total?.count || 0, amount: total?.amount || 0,
      // `dueDate` is the day it falls due: its pay-by date, else (`noDueDate`) its own date.
      items: facet.soon.map((x) => ({ id: String(x._id), number: x.number, billNo: x.billNo || '', dueDate: x.dueAt, noDueDate: !x.dueDate, balance: x.left })),
    },
    payments: pays.items,
    paymentsMore: pays.more,
    ahead: { bills: ahead(billsAhead[0]), payments: ahead(paysAhead[0]) },
    recentBills: latest.map((x) => ({ ...billView(x), overdue: lateBill(x, now) })),
    // What the Credit page says: the limit, what is owed and ordered on credit against it, and whether the company has asked for more.
    credit: {
      days: credit.days || 0, limit: credit.limit, isDefault: credit.isDefault, available: credit.available, used: credit.used, committed: credit.committed, after: credit.after,
      usedPct: credit.usedPct, over: credit.over, near: credit.near, requestWaiting: Boolean(credit.pendingRequest),
    },
  };
}
