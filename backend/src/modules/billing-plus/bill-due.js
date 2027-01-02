import { localDate } from '../../services/helpers.js';
import { addDaysYmd, istStart, ymdOf } from './util.js';

/**
 * When a vendor's bill is late: one rule for every page that says so (the vendor's overview, Bills, Credit and summary, the company's Partners >
 * Vendors, Buying list, Billing overview and partner dashboard, and the Payables aging, finance/aging.js, whose rule this is).
 *
 * A bill is due on an India day: the day of its pay-by date, and for a bill with no pay-by date the day of the bill itself. It is not late on
 * that day, at any hour of it; it is one day late on the next day, two on the one after, and so on. The clock instant plays no part: a pay-by
 * date the screen stores as noon, or as the moment a bill was made from an order paid on delivery, is not late until the day is over.
 * A bill is "open" (counted late, or coming due) only while it is Unpaid or Partially Paid: the callers read open bills.
 */

const TZ = 'Asia/Kolkata';
const DAY = 864e5;

/** Whole days from one YYYY-MM-DD day to another (negative when the second is earlier). */
export const dayGap = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** The India day a bill falls due, YYYY-MM-DD: its pay-by day, else its own day. */
export function dueDayOf(b) {
  const d = b.dueDate || b.date;
  return d ? ymdOf(d) : null;
}

/** How many whole India days the bill is past its due day at `now`: 0 on the due day itself and before it. */
export function lateDaysOf(b, now = new Date()) {
  const due = dueDayOf(b);
  return due ? Math.max(0, dayGap(due, localDate(TZ, now))) : 0;
}

/** Late at `now`: the due day is over. */
export const isLate = (b, now = new Date()) => lateDaysOf(b, now) >= 1;

/** The same in an aggregation (a stage's expression): whole India days past the due day, 0 when it is not over; as finance/aging.js counts them. */
export const lateDaysExpr = (now = new Date()) => ({
  $max: [0, { $dateDiff: { startDate: { $ifNull: ['$dueDate', '$date'] }, endDate: now, unit: 'day', timezone: TZ } }],
});

/** The same as a query filter: the bills whose due day is over at `now` (a pay-by date, else the bill's own date, before the start of today). */
export function lateFilter(now = new Date()) {
  const start = istStart(localDate(TZ, now));
  return { $or: [{ dueDate: { $lt: start } }, { dueDate: null, date: { $lt: start } }] };
}

/** `[from, to)` of the due days from today to `days` days after it, whole days (India time), for a match on `{ $ifNull: ['$dueDate', '$date'] }`. */
export function dueWindow(now = new Date(), days = 14) {
  const today = localDate(TZ, now);
  return { from: istStart(today), to: istStart(addDaysYmd(today, days + 1)) };
}
