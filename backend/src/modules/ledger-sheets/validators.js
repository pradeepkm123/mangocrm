import { z } from 'zod';
import { fields } from '../../validators/index.js';

/**
 * The query of the ledger sheet and PDF routes (design B.9): the period is chosen in ONE of four ways, and by default it is the
 * current financial year up to today:
 *   month=2026-12   one calendar month
 *   fy=2026         the financial year that starts on 1 April 2026 (to 31 March 2027, a future end day included)
 *   from= / to=     two days (`to` alone = up to that day, from the start of this financial year)
 *   all=1           from the beginning (the profile's opening balance), optionally up to `to`
 */
const flag = z.enum(['1', 'true', '0', 'false']).transform((v) => v === '1' || v === 'true');

const period = {
  from: fields.ymd.optional(),
  to: fields.ymd.optional(),
  fy: z.coerce.number().int().min(2000).max(2100).optional(),
  month: fields.month.optional(),
  all: flag.optional(),
};

const ONE_WAY = 'Choose one way to pick the period: a month, a financial year, From and To dates, or all';

/** Two ways at once are refused with a plain message (nothing is guessed). */
function onlyOneWay(q, ctx) {
  const ways = [q.month ? 'month' : null, q.fy != null ? 'fy' : null, q.all ? 'all' : null, q.from ? 'from' : null].filter(Boolean);
  const mixed = ways.length > 1 || ((q.month || q.fy != null) && q.to);
  if (mixed) ctx.addIssue({ code: 'custom', path: [ways[1] || ways[0] || 'to'], message: ONE_WAY });
}

/** Staff: the style is chosen (`tally` is the default for a customer, `account` for a vendor); a vendor's book is the company's unless asked for. */
export const customerSheetQuery = z.object({ ...period, style: z.enum(['tally', 'account']).optional() }).superRefine(onlyOneWay);
export const vendorSheetQuery = z.object({ ...period, style: z.enum(['tally', 'account']).optional(), books: z.enum(['company', 'vendor']).optional() }).superRefine(onlyOneWay);
/** A vendor's own login: the period only (the style and the books are fixed by the route; anything else in the query is ignored). */
export const portalSheetQuery = z.object(period).superRefine(onlyOneWay);

/** The PDF routes take the same query plus `download` (as an attachment instead of inline). */
const download = { download: flag.optional() };
export const customerPdfQuery = z.object({ ...period, ...download, style: z.enum(['tally', 'account']).optional() }).superRefine(onlyOneWay);
export const vendorPdfQuery = z.object({ ...period, ...download, style: z.enum(['tally', 'account']).optional(), books: z.enum(['company', 'vendor']).optional() }).superRefine(onlyOneWay);
export const portalPdfQuery = z.object({ ...period, ...download }).superRefine(onlyOneWay);

export const idParam = z.object({ id: fields.id });
