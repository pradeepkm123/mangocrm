import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { KIND_KEYS, STATUSES, REGISTER_KINDS, LIMITS } from './catalog.js';
import { parseMoney, isYmd } from './parse.js';

/**
 * Request shapes of Old Data. Bodies are STRICT (an unknown field is a 422, never ignored). Money in a request comes in RUPEES, as a
 * number or as digits with at most two decimals ("1500", 1500.5, "1,50,000.50"); the server turns it into integer paise exactly.
 * A comma used as the decimal point ("12,50"), an exponent ("1e3"), a third decimal and a negative are refused. Responses always carry paise.
 */

/** One line of text: control characters and runs of spaces become one space. */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const oneLine = (max) => z.string().transform((v) => v.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim()).pipe(z.string().max(max, `At most ${max} characters`));
/** Text with line breaks kept; other control characters go. */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const multiLine = (max) => z.string().transform((v) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '').trim()).pipe(z.string().max(max, `At most ${max} characters`));
const optional = (schema) => schema.nullish().transform((v) => (v === '' || v === null ? undefined : v));
/** A search word goes into a regular expression, which the database refuses when it holds a null character. */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const search = z.string().max(100).transform((v) => v.replace(/[\u0000-\u001f]/g, ' ').trim());

const id = fields.id;
const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageMax).optional(),
};
const day = z.string().refine(isYmd, 'Use a real date, year-month-day (2019-04-05)');

/** Rupees → integer paise. `null` or '' clears. */
export const moneyField = (what = 'the amount') => z.union([z.number(), z.string().max(40), z.null()]).transform((v, ctx) => {
  if (v === null || v === '') return null;
  const r = parseMoney(v);
  if (!r.ok || r.paise === null) {
    ctx.addIssue({ code: 'custom', message: r.error || `Enter ${what} in rupees, for example 1500 or 1500.50` });
    return z.NEVER;
  }
  return r.paise;
});

export const createUpload = z.strictObject({
  kind: z.enum(KIND_KEYS, { message: 'Choose what you are sending' }),
  fileIds: z.array(id).min(1, 'Choose at least one file').max(LIMITS.files, `At most ${LIMITS.files} files in one upload`),
  partyName: optional(oneLine(LIMITS.partyName)),
  period: optional(oneLine(LIMITS.period)),
  note: optional(multiLine(LIMITS.note)),
});

export const mineQuery = z.object({ status: z.enum(STATUSES).optional(), ...paging });

export const inboxQuery = z.object({
  status: z.enum(STATUSES).optional(),
  kind: z.enum(KIND_KEYS).optional(),
  uploaderId: id.optional(),
  from: day.optional(),
  to: day.optional(),
  q: search.optional(),
  ...paging,
});

export const statusBody = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('in_review') }),
  z.strictObject({ status: z.literal('returned'), reason: oneLine(LIMITS.reason).refine((v) => v.length >= 3, 'Say why it is returned, so the sender knows what to send instead') }),
]);

/** The details of a filed paper. At least one of the date, the party, the amount or the reference. */
export const fileBody = z.strictObject({
  docDate: optional(day),
  partyName: optional(oneLine(LIMITS.partyName)),
  customerId: optional(id),
  vendorId: optional(id),
  amount: moneyField().optional(),
  reference: optional(oneLine(LIMITS.reference)),
  note: optional(multiLine(LIMITS.note)),
}).superRefine((b, ctx) => {
  if (b.customerId && b.vendorId) ctx.addIssue({ code: 'custom', path: ['vendorId'], message: 'Link it to a customer or to a vendor, not both' });
  if (!b.docDate && !b.partyName && !b.customerId && !b.vendorId && (b.amount === undefined || b.amount === null) && !b.reference) {
    ctx.addIssue({ code: 'custom', path: ['docDate'], message: 'Fill in at least the date, the party, the amount or the reference, so the paper can be found again' });
  }
});

export const archiveQuery = z.object({
  q: search.optional(),
  kind: z.enum(KIND_KEYS).optional(),
  party: search.optional(),
  reference: search.optional(),
  from: day.optional(),
  to: day.optional(),
  amount: moneyField().optional(),
  ...paging,
});

const mapping = z.record(z.string().regex(/^[a-zA-Z]{1,40}$/), z.string().max(120)).optional();
/** The sheet (its number, from 0) and the row of headings (the sheet's own row number) to read, and how the columns are matched. */
export const importBody = z.strictObject({
  sheet: z.number().int().min(0).max(9).optional(),
  headerRow: z.number().int().min(1).max(10_000).optional(),
  mapping,
  /** Customers and vendors: update a record that already exists instead of skipping it. */
  update: z.boolean().optional(),
  /** Ledgers: negative debits and credits are taken (a reversal), where the mapping says so. */
  negatives: z.boolean().optional(),
});
export const sheetsQuery = z.object({});

export const recordsQuery = z.object({
  kind: z.enum(REGISTER_KINDS).optional(),
  q: search.optional(),
  party: search.optional(),
  number: search.optional(),
  from: day.optional(),
  to: day.optional(),
  uploadId: id.optional(),
  batchId: id.optional(),
  sort: z.enum(['date', '-date']).optional(),
  ...paging,
});
export const exportQuery = recordsQuery.omit({ page: true, limit: true, sort: true });
