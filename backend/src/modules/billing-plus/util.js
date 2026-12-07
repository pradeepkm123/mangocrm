import { ApiError } from '../../utils/errors.js';
import { localDate } from '../../services/helpers.js';

const IST = 330 * 6e4;
/** Start of a local (IST) day as a Date. */
export const istStart = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - IST);
export const addDaysYmd = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** Local (IST) date of an instant, YYYY-MM-DD. */
export const ymdOf = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
export const monthOf = (d) => ymdOf(d).slice(0, 7);

/**
 * Resolve ?from=&to= (YYYY-MM-DD, inclusive, IST) to [from, to) instants.
 * defaultFrom: 'month' (first of this month), 'fy' (1 April), or null (all time).
 */
export function ymdBounds(q = {}, { defaultFrom = 'month' } = {}) {
  const today = localDate();
  let fromYmd = q.from;
  if (!fromYmd && defaultFrom === 'month') fromYmd = `${today.slice(0, 7)}-01`;
  if (!fromYmd && defaultFrom === 'fy') {
    const [y, m] = today.split('-').map(Number);
    fromYmd = `${m >= 4 ? y : y - 1}-04-01`;
  }
  const toYmd = q.to || today;
  if (fromYmd && fromYmd > toYmd) throw ApiError.badRequest('The start date is after the end date');
  return { from: fromYmd ? istStart(fromYmd) : null, to: istStart(addDaysYmd(toYmd, 1)), fromYmd: fromYmd || null, toYmd };
}

/** The n months ending with the month of `toYmd`, oldest first ('YYYY-MM'). */
export function monthKeys(toYmd, n = 12) {
  const [y, m] = toYmd.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - n + i, 1)).toISOString().slice(0, 7));
}

export const rupeesStr = (paise) => ((paise || 0) / 100).toFixed(2);
