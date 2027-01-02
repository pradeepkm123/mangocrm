import { BillingDoc } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';

/**
 * A monthly credit limit: the most a customer (a distributor or dealer the company sells to) may buy ON CREDIT in a
 * calendar month. The month is the Indian one (IST) and the count starts again on the 1st.
 *  - An invoice is bought on credit when it falls due AFTER the day it is dated. Due the same day, or with no due
 *    date, it is paid in full at once and does not count ("Full payment" on the Send stock screen dates the due day
 *    the same as the sale).
 *  - What counts is what was bought, not what is still owed: paying an invoice early does not free the limit, and
 *    a credit note (goods sent back) takes its value off the month the invoice was in.
 *  - Draft and cancelled invoices do not count.
 * The limit itself is the customer's credit limit with creditPeriod 'monthly' (billing profile).
 */

const IST = 'Asia/Kolkata';

/** 'YYYY-MM' of a date, in India. */
export const monthOf = (d = new Date()) => localDate(IST, new Date(d)).slice(0, 7);

/** [from, to) of a month 'YYYY-MM', in India. */
export function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { from: new Date(`${ym}-01T00:00:00+05:30`), to: new Date(`${next}-01T00:00:00+05:30`) };
}

/** The last moment of the India-time day of `d`. */
export const endOfDay = (d = new Date()) => new Date(`${localDate(IST, new Date(d))}T23:59:59.999+05:30`);

/** Whether an invoice dated `date` and due `dueDate` is bought on credit (due after the day it is dated). */
export const onCredit = (date, dueDate) => Boolean(dueDate) && localDate(IST, new Date(dueDate)) > localDate(IST, new Date(date || Date.now()));

/** What the customer bought on credit in the month of `at`: { month, used (paise), invoices }. */
export async function creditBought(ctx, customerId, at = new Date()) {
  const month = monthOf(at);
  const { from, to } = monthBounds(month);
  const docs = await BillingDoc.find({
    tenantId: ctx.tenantId, customerId, type: 'invoice', deletedAt: null, status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from, $lt: to },
  }).setOptions({ allBranches: true }).select('date dueDate totals.grandTotal amountCredited').lean();
  // allBranches: the limit is the whole company's, so what was bought on credit is counted in every branch, whoever looks (someone held
  // to one branch, or the Super Admin viewing one) and whoever raises the next invoice: a branch's own count would let a partner over it.
  const credit = docs.filter((d) => onCredit(d.date, d.dueDate));
  return { month, used: credit.reduce((a, d) => a + Math.max(0, (d.totals?.grandTotal || 0) - (d.amountCredited || 0)), 0), invoices: credit.length };
}
