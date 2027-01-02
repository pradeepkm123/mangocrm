import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { strictRupees, strictInt, orNull } from './numbers.js';
import { STATUS_KEYS, VERIFY_KEYS, MODE_KEYS, SIDES, LIMITS } from './settlement-catalog.js';

/**
 * Request shapes of the settlement area of the HRMS (docs/HRMS_PLAN.md H5). Every route is hrms.manage. Money comes in RUPEES
 * (`strictRupees` in numbers.js turns it into integer paise: a number, or digits with up to two decimals, nothing else). Every body is STRICT: a total, a net or any figure the server works out
 * itself is refused (422), never ignored, so a client can not believe it saved one.
 */

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
/** Search words go into a regular expression, which the database refuses when it holds a null character (it would be a 500). */
const noNul = (v) => !v || !String(v).includes('\u0000');
const q = fields.optStr(100).refine(noNul, 'Remove the null character');
/** A value, or null / '' to clear it. */
const clearable = (schema) => schema.nullish().or(z.literal('').transform(() => null));
/** A line of text: line breaks and runs of spaces become single spaces (nothing typed into a one-line field may start a line on a printed form). */
const oneLine = (max) => fields.str(max).transform((v) => v.replace(/\s+/g, ' ').trim());
/** The version of the settlement the page looked at: a whole number in plain digits ("0x10" is not version 16). */
const version = strictInt({ min: 1, max: 1_000_000, what: 'the version number you were shown' });
/**
 * Rupees of a line: a number, or digits with up to two decimals, never more than the typo guard. An empty box, null, a list, a flag, a hex
 * string ("0x10") and an exponent ("1e3") are not amounts: the number parser would have read them as 0, 0, 0, 1, 16 and 1000.
 */
const money = strictRupees({ max: LIMITS.maxRupees, what: 'the amount' });

// ---------- Lists ----------

export const listQuery = z.object({ status: z.enum(STATUS_KEYS).optional(), q, ...paging });

// ---------- Lines ----------

const text = (max, what) => oneLine(max).refine((v) => v.length > 0, `Write ${what}`);
const opAdd = z.strictObject({
  op: z.literal('add'),
  side: z.enum(SIDES, { message: 'Choose earning or deduction' }),
  topic: fields.str(30).min(1, 'Choose what the line is for'),
  label: text(LIMITS.label, 'the name of the line'),
  amount: money,
  reason: oneLine(LIMITS.reason),
  note: clearable(oneLine(LIMITS.note)).optional(),
});
const opChange = z.strictObject({
  op: z.literal('change'),
  key: fields.str(80).min(1),
  label: text(LIMITS.label, 'the name of the line').optional(),
  amount: money.optional(),
  reason: oneLine(LIMITS.reason).optional(),
  note: clearable(oneLine(LIMITS.note)).optional(),
});
const opRemove = z.strictObject({ op: z.literal('remove'), key: fields.str(80).min(1) });
const opOverride = z.strictObject({ op: z.literal('override'), key: fields.str(80).min(1), amount: money, reason: oneLine(LIMITS.reason) });
const opRestore = z.strictObject({ op: z.literal('restore'), key: fields.str(80).min(1) });

export const linesBody = z.strictObject({
  version,
  ops: z.array(z.discriminatedUnion('op', [opAdd, opChange, opRemove, opOverride, opRestore])).min(1, 'Send at least one change').max(LIMITS.ops, `Up to ${LIMITS.ops} changes at a time`),
});

// ---------- The flow ----------

/** A body that takes nothing: the route acts on the settlement it names. */
export const emptyBody = z.strictObject({});
export const recalcBody = z.strictObject({ version: version.optional() });
export const verifyBody = z.strictObject({
  step: z.enum(VERIFY_KEYS, { message: 'Choose which confirmation this is' }),
  note: clearable(oneLine(LIMITS.verifyNote)).optional(),
  version,
});
export const approveBody = z.strictObject({ version });
export const paymentBody = z.strictObject({
  reference: text(LIMITS.reference, 'the payment reference'),
  date: fields.ymd,
  mode: z.enum(MODE_KEYS, { message: 'Choose how it was paid: bank, cash, UPI, cheque or other' }),
  note: clearable(oneLine(LIMITS.note)).optional(),
  version,
});
export const statementBody = z.strictObject({ version: version.optional() });
export const cancelBody = z.strictObject({ reason: oneLine(LIMITS.cancelReason).refine((v) => v.length >= LIMITS.minReason, `Say why the settlement is cancelled (at least ${LIMITS.minReason} letters)`), version: version.optional() });
export const openQuery = z.object({ mode: z.enum(['view', 'download']).optional() });

// ---------- Settings ----------

export const settingsBody = z.strictObject({
  encashableLeaveTypes: z.array(fields.str(60).min(1)).max(LIMITS.leaveTypes, `Up to ${LIMITS.leaveTypes} leave types`).optional(),
  dailyRateDays: orNull(strictInt({ min: LIMITS.dailyRateMin, max: LIMITS.dailyRateMax, what: 'whole days' })).optional(),
  encashCapDays: orNull(strictInt({ min: 0, max: LIMITS.encashCapDays, what: 'whole days' })).optional(),
  recoverShortNotice: z.boolean().nullable().optional(),
});
