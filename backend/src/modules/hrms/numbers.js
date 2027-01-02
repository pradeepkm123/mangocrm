import { z } from 'zod';

/**
 * How the HRMS reads a figure a person typed (an amount, a number of days, a percent): STRICTLY. The number parser the rest of the
 * product leans on (`z.coerce.number()`, `Number(text)`) reads "0x10" as 16, "1e3" as 1000, " 5 " as 5 and "" or " " as 0, so a
 * hex string, an exponent or an empty box became a real figure in somebody's record. Here a figure is
 *   - a finite number, or
 *   - a string of plain digits: optional minus sign, digits, and for money (or a percent) up to two decimals: /^-?\d+(\.\d{1,2})?$/
 * and nothing else: no hex, no exponent, no "Infinity", no thousands commas, no list, no flag, no empty string.
 * A number is held to the same rule through its own text (`String(12.34)` is "12.34", `String(0.1 + 0.2)` is not money).
 * Money comes in RUPEES and is stored as integer paise, worked out from the digits (never a float multiplication).
 */

const DECIMAL = /^-?\d+(\.\d{1,2})?$/;
const WHOLE = /^-?\d+$/;

/**
 * The plain text of a figure that may be one (a number, or a string that is trimmed), else null. With `exact` (a value read from an
 * address or a query: nobody types there, so a space or a line break is never a typing slip) a string is taken as it is: ' 5' is not 5.
 */
const textOf = (v, exact = false) => {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
  if (typeof v === 'string') return exact ? v : v.trim();
  return null;
};

/** Integer paise of a money figure written in rupees, or null when it is not written as one. Exact: no float multiplication. */
export function parsePaise(v, { exact = false } = {}) {
  const text = textOf(v, exact);
  if (text === null || !DECIMAL.test(text)) return null;
  const negative = text.startsWith('-');
  const [whole, frac = ''] = text.replace('-', '').split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? (negative && paise ? -paise : paise) : null;
}

/** A whole number written in plain digits, or null. `exact`: no space around it (see textOf). */
export function parseWhole(v, { exact = false } = {}) {
  const text = textOf(v, exact);
  if (text === null || !WHOLE.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
}

/** A number with up to two decimals written in plain digits, or null (a percent). `exact`: no space around it (see textOf). */
export function parseDecimal(v, { exact = false } = {}) {
  const text = textOf(v, exact);
  if (text === null || !DECIMAL.test(text)) return null;
  return Number(text);
}

const fail = (ctx, message, input) => {
  ctx.addIssue({ code: 'custom', message, input });
  return z.NEVER;
};

/**
 * Rupees typed by a person -> integer paise. A number or a string of digits with up to two decimals; `min` and `max` are in rupees.
 * `what` names the figure in the messages ("the purchase value").
 */
export const strictRupees = ({ min = 0, max = 1e10, what = 'the amount' } = {}) => z
  .union([z.number(), z.string()], { message: `Enter ${what} in rupees, as digits (for example 1500 or 1500.50)` })
  .transform((v, ctx) => {
    const paise = parsePaise(v);
    if (paise === null) return fail(ctx, `Enter ${what} in rupees, as digits with at most two decimals (for example 1500 or 1500.50)`, v);
    if (paise < min * 100) return fail(ctx, min === 0 ? `${what[0].toUpperCase()}${what.slice(1)} can not be negative` : `${what[0].toUpperCase()}${what.slice(1)} can not be less than ${min} rupees`, v);
    if (paise > max * 100) return fail(ctx, `${what[0].toUpperCase()}${what.slice(1)} can not be more than ${max.toLocaleString('en-IN')} rupees`, v);
    return paise;
  });

/** A whole number (days, years, a version) typed by a person: plain digits or an integer, between `min` and `max`. */
export const strictInt = ({ min = 0, max = 1_000_000, what = 'a whole number' } = {}) => z
  .union([z.number(), z.string()], { message: `Use ${what}, as digits` })
  .transform((v, ctx) => {
    const n = parseWhole(v);
    if (n === null) return fail(ctx, `Use ${what}, as digits only`, v);
    if (n < min) return fail(ctx, `Use ${min} or more`, v);
    if (n > max) return fail(ctx, `No more than ${max}`, v);
    return n;
  });

/** A percent (or any figure with up to two decimals) typed by a person: plain digits, between `min` and `max`. */
export const strictDecimal = ({ min = 0, max = 100, what = 'a number' } = {}) => z
  .union([z.number(), z.string()], { message: `Use ${what}, as digits` })
  .transform((v, ctx) => {
    const n = parseDecimal(v);
    if (n === null) return fail(ctx, `Use ${what}, as digits with at most two decimals`, v);
    if (n < min) return fail(ctx, `Use ${min} or more`, v);
    if (n > max) return fail(ctx, `No more than ${max}`, v);
    return n;
  });

/**
 * The figure, or null / '' (what a cleared box sends) for "nothing recorded": an empty box is never zero. A bad figure says why it
 * is refused (the message of the figure's own rule), not "Invalid input".
 */
export const orNull = (schema) => z.preprocess(
  (v) => (v === '' ? null : v),
  z.union([schema, z.null()], { error: (iss) => (iss.code === 'invalid_union' ? iss.errors?.[0]?.[0]?.message : undefined) }),
);
