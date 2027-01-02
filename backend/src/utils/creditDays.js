import { z } from 'zod';
import { ApiError } from './errors.js';

/**
 * The longest anyone is given to pay (the owner's rule): a number of credit days is a whole number from 0 to 30, and the due date a
 * person types on a sales invoice is at most 30 days after its date. Everything that types, stores, defaults or works out a due date
 * from a credit period uses this file, so the figure and its words are said once.
 */
export const MAX_CREDIT_DAYS = 30;

/** The field message for 31 days or more (the screens say "Up to 30 days" beside the field). */
export const CREDIT_DAYS_MAX_MESSAGE = `Credit days can be ${MAX_CREDIT_DAYS} at most.`;
/** The field message for what is not a whole number of days (-1, 2.5, text). */
export const CREDIT_DAYS_SHAPE_MESSAGE = `Credit days must be a whole number from 0 to ${MAX_CREDIT_DAYS}.`;
/** A typed due date too far after its document's date. */
export const DUE_DATE_MAX_MESSAGE = `The due date can be at most ${MAX_CREDIT_DAYS} days after the invoice date.`;
/** Why the terms stored above the limit were brought down (the Credit history entry's note). */
export const CREDIT_DAYS_LIMITED_REASON = `Credit days are limited to ${MAX_CREDIT_DAYS} days`;
/** What a distributor's dealer is told when its own terms were brought down (no staff name). */
export const CREDIT_DAYS_LIMITED_NOTICE = `The company now allows at most ${MAX_CREDIT_DAYS} days to pay. Your credit period is now ${MAX_CREDIT_DAYS} days.`;

/**
 * A credit period in a request: a whole number of days, 0 to 30 ('' and null count as 0, as every z.coerce.number() field does).
 * Built from int / min / max checks (not a refine) so the generated API description (config/openapi.js) says `maximum: 30`. The first
 * two stop the check, so one reason is given: 30.5 and -1 are "a whole number from 0 to 30", 31 and more is "30 at most".
 */
export const creditDaysField = z.coerce.number({ error: CREDIT_DAYS_SHAPE_MESSAGE })
  .int({ error: CREDIT_DAYS_SHAPE_MESSAGE, abort: true })
  .min(0, { error: CREDIT_DAYS_SHAPE_MESSAGE, abort: true })
  .max(MAX_CREDIT_DAYS, CREDIT_DAYS_MAX_MESSAGE);

/**
 * The check of a credit-days path in a Mongoose schema: `validate: creditDaysSchemaCheck`. A value written now is a whole number of
 * days from 0 to 30 (a save, a create, an insertMany). A value stored above that earlier, and not touched by this save, stays as it is:
 * the server start brings the terms down (services/migrations.service.js limitCreditDays), and the documents already issued (a
 * purchase order, a vendor's quote) are never rewritten, so they must still be savable for everything else (receiving, cancelling).
 */
export const creditDaysSchemaCheck = {
  // Without this flag Mongoose calls the validator with the value only, and `props` is undefined.
  propsParameter: true,
  validator(value, props) {
    if (value == null) return true;
    if (Number.isInteger(value) && value >= 0 && value <= MAX_CREDIT_DAYS) return true;
    return typeof this?.isModified === 'function' && this.isNew === false && !this.isModified(props.path);
  },
  message: (props) => (Number.isInteger(props.value) && props.value > MAX_CREDIT_DAYS ? CREDIT_DAYS_MAX_MESSAGE : CREDIT_DAYS_SHAPE_MESSAGE),
};

/** Days as a whole number from 0 to 30: more than 30 is 30; nothing usable (missing, negative, not a number) is 0. */
export function clampCreditDays(days) {
  const n = Math.trunc(Number(days));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_CREDIT_DAYS) : 0;
}

const DAY_MS = 864e5;
const IST_MS = 330 * 6e4;
/** The India-time calendar day of a moment, as a day number: two moments on one India day have the same number. */
const istDay = (d) => Math.floor((new Date(d).getTime() + IST_MS) / DAY_MS);

/** Whole calendar days (India time) from the day of `from` to the day of `to`: negative when `to` is the earlier day. NaN for a date that is not one. */
export const daysBetweenIst = (from, to) => istDay(to) - istDay(from);

/** Whether two moments fall on the same India-time day (a missing one never does). */
export const sameIstDay = (a, b) => Boolean(a) && Boolean(b) && daysBetweenIst(a, b) === 0;

/** Whether `dueDate` is at most 30 calendar days (India time) after `docDate`. A date that cannot be read is not judged here. */
export function dueWithinLimit(docDate, dueDate) {
  const gap = daysBetweenIst(docDate, dueDate);
  return Number.isNaN(gap) || gap <= MAX_CREDIT_DAYS;
}

/** The refusal of a due date typed too far out: shaped like a request-validation failure (422, details.fieldErrors.dueDate). */
export const dueDateRefusal = () => new ApiError(422, 'VALIDATION_ERROR', DUE_DATE_MAX_MESSAGE, { formErrors: [], fieldErrors: { dueDate: [DUE_DATE_MAX_MESSAGE] } });
