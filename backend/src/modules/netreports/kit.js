import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { asCompany } from '../../utils/tenantContext.js';
import { toCsv } from '../../services/helpers.js';
import { buildXlsx } from '../backup/xlsx.js';
import { ymdOf } from '../billing-plus/util.js';

/**
 * What every network report is made of (docs/CHANNEL_NETWORK_PLAN.md H4). A report is the same
 * shape as a billing report, so one screen shows, prints and exports any of them:
 *   { key, title, from, to, columns: [{ key, label, type }], rows, totals, notes, cards }
 * type: text | money (paise) | num | pct | date (YYYY-MM-DD). A row may be a `section` heading (its
 * first column only), `bold` (a subtotal), `indent`ed under the row above, or `muted`. `cards` are
 * the few headline figures shown above the table: [{ label, value, type }].
 */

export const oid = (id) => new mongoose.Types.ObjectId(String(id));
/** A sale in the network counts once it has left the seller: packed is only reserved, cancelled never happened. */
export const SOLD = ['dispatched', 'received'];

export const T = (key, label) => ({ key, label, type: 'text' });
export const M = (key, label) => ({ key, label, type: 'money' });
export const N = (key, label) => ({ key, label, type: 'num' });
export const P = (key, label) => ({ key, label, type: 'pct' });
export const D = (key, label) => ({ key, label, type: 'date' });

export const section = (columns, label) => ({ [columns[0].key]: label, section: true });
export const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
export const totalsOf = (rows, keys) => Object.fromEntries(keys.map((k) => [k, sum(rows, k)]));
export const ymd = (d) => (d ? ymdOf(d) : '');
export const pct = (part, whole) => (whole ? Math.round((part * 1000) / whole) / 10 : null);
export const byId = (rows, k = '_id') => new Map(rows.map((r) => [String(r[k]), r]));

/** Whole days from an instant to now. */
export const daysSince = (d, now = Date.now()) => Math.max(0, Math.floor((now - new Date(d).getTime()) / 864e5));

/**
 * The products a report is held to: one, a brand's, a category's, or every product (null). Read as
 * the company, so a partner's portal can filter by brand too; only the ids leave this function.
 */
export async function productScope(ctx, q = {}) {
  if (q.productId) return [assertId(q.productId)];
  if (!q.brand && !q.category) return null;
  const f = { tenantId: ctx.tenantId };
  if (q.brand) f.brand = { $regex: `^${escapeRegex(q.brand)}$`, $options: 'i' };
  if (q.category) f.category = { $regex: `^${escapeRegex(q.category)}$`, $options: 'i' };
  const rows = await asCompany(() => Product.find(f).setOptions({ withDeleted: true }).select('_id').lean());
  return rows.map((r) => r._id);
}
/**
 * The return and shortage notes that took goods off their sale: in a $match, then creditedLines before
 * $unwind of the lines (a shortage said delivered counts only its units found in the company's stock,
 * which were credited).
 */
export { CREDITED, creditedLines } from '../partners/downstream.js';

/** In an aggregate after $unwind of `field`: keep only the lines of the products in scope. */
export const linesIn = (ids, field = 'lines') => (ids ? [{ $match: { [`${field}.productId`]: { $in: ids } } }] : []);
/** In a find: documents with at least one line of the products in scope. */
export const hasLine = (ids, field = 'lines') => (ids ? { [`${field}.productId`]: { $in: ids } } : {});
export const lineOk = (ids) => (ids ? ((l) => l.productId && ids.some((x) => String(x) === String(l.productId))) : () => true);

/** The brand and category of products, read as the company. */
export async function productInfo(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await asCompany(() => Product.find({ tenantId: ctx.tenantId, _id: { $in: list.map(oid) } }).setOptions({ withDeleted: true }).select('name brand category purchasePrice unit').lean());
  return byId(rows);
}

/** What was asked for, said in words under the title (the period is shown on its own). */
export function filterLine(parts) {
  const s = parts.filter(Boolean).join(' · ');
  return s || '';
}

// ------------------------------------------------------------------------------------------------
// Export

// Money leaves as a number of rupees, so a spreadsheet can add it up (and −2.50 is not taken for a formula).
const out = (c, v) => {
  if (v === null || v === undefined || v === '') return '';
  if (c.type === 'money') return Math.round(Number(v) || 0) / 100;
  if (c.type === 'num' || c.type === 'pct') return Number(v);
  return v;
};
const labelOf = (c) => (c.type === 'money' ? `${c.label} (Rs)` : c.type === 'pct' ? `${c.label} (%)` : c.label);

/** Every row of a table, then its totals, as cells (a section heading keeps its first cell only). */
function cells(table) {
  const lines = table.rows.map((r) => table.columns.map((c, i) => (r.section && i > 0 ? '' : out(c, r[c.key]))));
  if (table.totals) lines.push(table.columns.map((c, i) => (i === 0 ? 'Total' : table.totals[c.key] === undefined ? '' : out(c, table.totals[c.key]))));
  return lines;
}
const tablesOf = (report) => [{ title: report.title, columns: report.columns, rows: report.rows, totals: report.totals }, ...(report.more || [])];
const csvOf = (head, lines) => toCsv(lines.map((line) => Object.fromEntries(line.map((v, i) => [i, v]))), head.map((label, i) => ({ label, get: (r) => r[i] })));

/**
 * The report as a file: an Excel workbook (a sheet for each of its tables) or CSV (UTF-8 with a BOM,
 * so Excel reads it; a second table follows the first after an empty line and its title).
 */
export function reportFile(report, format = 'csv') {
  const base = `${report.key}-${report.from || 'as-of'}-to-${report.to}`.replace(/[^A-Za-z0-9_-]+/g, '-');
  const tables = tablesOf(report);
  if (format === 'xlsx') {
    const sheets = tables.map((x) => ({ name: x.title.slice(0, 31), columns: x.columns.map(labelOf), rows: cells(x) }));
    return { name: `${base}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from(buildXlsx(sheets)) };
  }
  const parts = tables.map((x, i) => (i === 0 ? '' : `\r\n${csvOf([x.title], [])}\r\n`) + csvOf(x.columns.map(labelOf), cells(x)));
  return { name: `${base}.csv`, type: 'text/csv; charset=utf-8', body: `\uFEFF${parts.join('\r\n')}` };
}

export function sendFile(res, f) {
  res.setHeader('Content-Type', f.type);
  res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f.body);
}
