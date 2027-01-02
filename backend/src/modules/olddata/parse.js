import { LIMITS } from './catalog.js';

/**
 * How old data is read: amounts and dates, EXACTLY. No floating point is ever used for money, and a cell that could mean
 * two things is a row error, never a guess.
 *
 *  - An amount is plain digits, optionally grouped the Indian (1,50,000) or the western (150,000) way, with a point and at
 *    most two decimals. "12,50", "1e3", "1.005", "0x10", "١٢" and anything else are refused. A ₹, Rs. or INR in front is
 *    dropped. A minus sign or brackets make it negative, and a negative is taken only where the caller says so.
 *  - A date is written year-month-day (ISO), day/month/year or day-month-year (the Indian order, never month first; a
 *    two-digit year is read as 20yy up to the current year, 19yy after it), day-MonthName-year, or it is an Excel serial.
 */

const DASHES = /^[-\u2013\u2014]$/;
const WHITE = /[\u00a0\u2007\u202f]/g;

/** Comma grouping that is a real grouping: 1,50,000 (Indian) or 150,000 (western). Anything else is not. */
const INDIAN = /^\d{1,2}(,\d{2})*,\d{3}$/;
const WESTERN = /^\d{1,3}(,\d{3})+$/;

const plain = (v) => ({ ok: true, paise: v });
const fail = (error) => ({ ok: false, error });

/**
 * Integer paise of an amount written in rupees (a string, or a number taken through its own text: 0.1+0.2 is not money).
 * `{ ok: true, paise: null }` for nothing at all (empty, or a lone dash); `{ ok: false, error }` for anything else that is not
 * an amount. Exact: the digits are added up as integers.
 */
export function parseMoney(raw, { allowNegative = false } = {}) {
  if (raw === null || raw === undefined) return plain(null);
  if (typeof raw === 'number' && !Number.isFinite(raw)) return fail('This is not an amount');
  let s = String(raw).replace(WHITE, ' ').trim();
  if (s === '' || DASHES.test(s)) return plain(null);
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) { negative = true; s = s.slice(1, -1).trim(); }
  else if (s.startsWith('-')) { negative = true; s = s.slice(1).trim(); }
  s = s.replace(/^(?:₹|rs\.?|inr)\s*/i, '').trim();
  if (s === '' || /^[-(+]/.test(s)) return fail(`"${shown(raw)}" is not an amount`);
  if (/^\d+,\d{1,2}$/.test(s)) return fail(`"${shown(raw)}" uses a comma as the decimal point. Write it with a point, for example 12.50`);
  const parts = s.split('.');
  if (parts.length > 2) return fail(`"${shown(raw)}" is not an amount`);
  const [whole, frac = ''] = parts;
  if (!/^\d+$/.test(whole) && !INDIAN.test(whole) && !WESTERN.test(whole)) return fail(`"${shown(raw)}" is not a plain amount (digits, with a point and at most two decimals)`);
  if (parts.length === 2 && !/^\d{1,2}$/.test(frac)) {
    return fail(/^\d+$/.test(frac) ? `"${shown(raw)}" has more than two decimals` : `"${shown(raw)}" is not a plain amount (digits, with a point and at most two decimals)`);
  }
  const digits = whole.replace(/,/g, '');
  if (digits.length > 13) return fail(`"${shown(raw)}" is too large to be an amount`);
  const paise = Number(BigInt(digits) * 100n + BigInt(frac.padEnd(2, '0')));
  if (paise > LIMITS.maxPaise) return fail(`"${shown(raw)}" is larger than the most this page accepts`);
  if (negative && paise !== 0 && !allowNegative) return fail(`"${shown(raw)}" is negative, and this column takes only amounts of zero or more`);
  return plain(negative && paise !== 0 ? -paise : paise);
}

/** What a cell said, short, for a message (the value is the sender's own text; it is cut and stripped of control characters). */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const shown = (v) => String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 40);

/** Integer paise → "1234.50" (no grouping, for files that a spreadsheet reads back as numbers). Exact, from the integer. */
export function paiseText(paise) {
  const n = Math.abs(Math.trunc(paise));
  return `${paise < 0 ? '-' : ''}${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;
}

// ---------- Dates ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const YEARS = { min: 1950, max: 2100 };

const two = (n) => String(n).padStart(2, '0');
function real(y, m, d) {
  if (y < YEARS.min || y > YEARS.max || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${two(m)}-${two(d)}` : null;
}

/** A serial day number of Excel to a date. The 1900 system counts the non-existent 29 February 1900 (Lotus's mistake) as day 60. */
export function serialToDate(serial, { date1904 = false } = {}) {
  if (!Number.isFinite(serial)) return null;
  const days = Math.floor(serial);
  let t;
  if (date1904) t = Date.UTC(1904, 0, 1 + days);
  else if (days === 60) return null;
  else t = days < 60 ? Date.UTC(1899, 11, 31 + days) : Date.UTC(1899, 11, 30 + days);
  const d = new Date(t);
  return real(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** A two-digit year: 20yy up to this year's, 19yy after it. */
const fullYear = (yy, now) => (yy <= now.getUTCFullYear() % 100 ? 2000 + yy : 1900 + yy);

/**
 * `{ ok: true, date: 'YYYY-MM-DD' }`, `{ ok: true, date: null }` for an empty cell, or `{ ok: false, error }`.
 * A plain number is an Excel serial day (`date1904` for the workbooks of the 1904 system); only a serial that lands between
 * the years 1950 and 2100 is one, so "2019" or "20190405" is refused rather than guessed.
 */
export function parseDate(raw, { date1904 = false, now = new Date() } = {}) {
  if (raw === null || raw === undefined) return { ok: true, date: null };
  const s = String(raw).replace(WHITE, ' ').trim();
  if (s === '') return { ok: true, date: null };
  const bad = (why = 'is not a date') => ({ ok: false, error: `"${shown(raw)}" ${why}. Use day/month/year, for example 25/12/2019` });
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(s))) {
    const d = real(Number(m[1]), Number(m[2]), Number(m[3]));
    return d ? { ok: true, date: d } : bad('is not a real date');
  }
  if ((m = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s))) {
    const year = m[4].length === 2 ? fullYear(Number(m[4]), now) : Number(m[4]);
    const d = real(year, Number(m[3]), Number(m[1]));
    return d ? { ok: true, date: d } : bad('is not a real date');
  }
  if ((m = /^(\d{1,2})[ /.-]([A-Za-z]{3,9})[ /.,-]+(\d{4}|\d{2})$/.exec(s))) {
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    if (!month || !/^[a-z]+$/i.test(m[2])) return bad();
    const year = m[3].length === 2 ? fullYear(Number(m[3]), now) : Number(m[3]);
    const d = real(year, month, Number(m[1]));
    return d ? { ok: true, date: d } : bad('is not a real date');
  }
  if (/^\d{1,7}(\.\d+)?$/.test(s)) {
    const d = serialToDate(Number(s), { date1904 });
    return d ? { ok: true, date: d } : bad('is not a date (a number that is not a day of 1950 to 2100)');
  }
  return bad();
}

/** "2019-04-05" → the same, only when it is a real date of the years 1950 to 2100 (the filter boxes of the lists). */
export const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && real(Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))) === s;
