import { AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { LegacyRecord } from './models.js';
import { LIMITS, KINDS, kindLabel } from './catalog.js';
import { paiseText } from './parse.js';
import { sid } from './common.js';

/**
 * The register of old records: invoices, payment receipts and ledger lines read from a spreadsheet. Read only. It is not the
 * live books: no invoice, payment, stock, GST filing, customer balance or account changes because of it (importer.js).
 * Every total here is added up by the server from integer paise; the page never adds up what it shows.
 */

/** The filter of a list or an export (the company's live rows only). */
export function recordFilter(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId, deletedAt: null };
  if (q.kind) f.kind = q.kind;
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.uploadId) f.uploadId = assertId(q.uploadId);
  if (q.batchId) f.batchId = assertId(q.batchId);
  const rx = (t) => new RegExp(escapeRegex(t), 'i');
  const and = [];
  if (q.party) and.push({ partyName: rx(q.party) });
  if (q.number) and.push({ number: rx(q.number) });
  if (q.q) and.push({ $or: [{ partyName: rx(q.q) }, { number: rx(q.q) }, { description: rx(q.q) }] });
  if (and.length) f.$and = and;
  return f;
}

const sumOf = (field) => ({ $sum: { $toLong: { $ifNull: [`$${field}`, 0] } } });
const asNumber = (v) => Number(v ?? 0);
const shape = (r) => {
  const out = { count: r?.count || 0, amount: asNumber(r?.amount), debit: asNumber(r?.debit), credit: asNumber(r?.credit) };
  return { ...out, exact: [out.amount, out.debit, out.credit].every(Number.isSafeInteger) };
};

/** Count and sums (integer paise) of the rows a filter matches. `match` must hold the tenant. */
export async function totalsOf(match) {
  const [r] = await LegacyRecord.aggregate([{ $match: match }, { $group: { _id: null, count: { $sum: 1 }, amount: sumOf('amount'), debit: sumOf('debit'), credit: sumOf('credit') } }]);
  return shape(r);
}

const view = (r) => ({
  id: sid(r), kind: r.kind, kindLabel: kindLabel(r.kind), date: r.date, number: r.number || null, partyName: r.partyName || null, description: r.description || null,
  amount: r.amount ?? null, debit: r.debit ?? null, credit: r.credit ?? null, status: r.status || null,
  uploadId: sid(r.uploadId), batchId: sid(r.batchId), row: r.row ?? null, createdAt: r.createdAt,
});

/** One page of the register, with the totals of everything the filter matches (not just the page) and of each kind. */
export async function list(ctx, q) {
  const filter = recordFilter(ctx, q);
  const paging = parsePaging(q);
  const dir = q.sort === 'date' ? 1 : -1;
  const [rows, all, byKind] = await Promise.all([
    LegacyRecord.find(filter).sort({ date: dir, _id: dir }).skip(paging.skip).limit(paging.limit).lean(),
    totalsOf(filter),
    LegacyRecord.aggregate([{ $match: filter }, { $group: { _id: '$kind', count: { $sum: 1 }, amount: sumOf('amount'), debit: sumOf('debit'), credit: sumOf('credit') } }]),
  ]);
  const kinds = Object.fromEntries(KINDS.filter((k) => k.register).map((k) => [k.key, shape(null)]));
  for (const k of byKind) kinds[k._id] = shape(k);
  return { data: rows.map(view), meta: { ...pageMeta(all.count, paging), totals: all, byKind: kinds } };
}

// ---------- Export ----------

/** A text cell safe to open in a spreadsheet: one that would start a formula (= + - @, a tab or a carriage return) gets a quote in front. */
const textCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Money from integer paise as plain decimal text ("-1234.50"): only digits, a sign and a point, so never a formula. */
const moneyCell = (p) => (p === null || p === undefined ? '' : paiseText(p));

const COLUMNS = ['Kind', 'Date', 'Number', 'Party', 'Description', 'Amount', 'Debit', 'Credit', 'Status'];

/**
 * The register as CSV text. The look is written to the audit trail FIRST (if it cannot be, nothing is sent). At most
 * LIMITS.exportRows rows: a larger result is refused, narrow the filter.
 */
export async function exportCsv(ctx, q) {
  const filter = recordFilter(ctx, q);
  const n = await LegacyRecord.countDocuments(filter);
  if (n > LIMITS.exportRows) {
    throw new ApiError(400, 'OLDDATA_EXPORT_TOO_BIG', `That is ${n.toLocaleString('en-IN')} rows; a download holds at most ${LIMITS.exportRows.toLocaleString('en-IN')}. Narrow it by kind or dates and download again.`);
  }
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action: 'olddata.register.export', entity: 'LegacyRecord', summary: `Downloaded ${n} rows of the register of old records`, ip: ctx.ip });
  } catch (err) {
    logger.error({ err }, 'old data register not exported: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'The download was not made because it could not be recorded. Try again.');
  }
  const rows = await LegacyRecord.find(filter).sort({ date: -1, _id: -1 }).limit(LIMITS.exportRows).lean();
  const lines = [COLUMNS.join(',')];
  for (const r of rows) {
    lines.push([kindLabel(r.kind), r.date, r.number, r.partyName, r.description].map(textCell).concat([moneyCell(r.amount), moneyCell(r.debit), moneyCell(r.credit)], [textCell(r.status)]).join(','));
  }
  return { count: rows.length, text: `\uFEFF${lines.join('\r\n')}\r\n`, filename: `old-records-${new Date().toISOString().slice(0, 10)}.csv` };
}
