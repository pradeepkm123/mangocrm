import { unzipSync, strFromU8 } from 'fflate';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { parsePaging, pageMeta } from '../../utils/query.js';
import { parseCsvRows } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { BankStatement, PaymentCheck } from './model.js';
import { describeCheck } from './checks.js';

/**
 * Bank statements (Billing › Payment checks › Statements): the company's statement, downloaded from
 * its bank as CSV or Excel (.xlsx), is read line by line and each line is matched to the payments
 * recorded: by the transaction reference (in the reference or narration column) with the same amount,
 * else by the amount within ₹1 and the date within 3 days when exactly one payment fits. Finance then
 * verifies the matched payments in one go. A recorded payment the statement does not have, for days
 * the statement covers, is the thing to look at: the money may never have come in.
 */

const DAY = 864e5;
const MAX_ROWS = 10000;
const MAX_CELL = 300;
const NEAR_DAYS = 3;
const NEAR_PAISE = 100;

// ------------------------------------------------------------------------------------------------
// Reading the file

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return XML_ENT[e.toLowerCase()] ?? m;
});
const texts = (xml) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unxml(m[1])).join('');
const colIndex = (ref) => {
  const letters = String(ref).match(/^[A-Z]+/i)?.[0].toUpperCase() || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/**
 * The first sheet of an .xlsx workbook as rows of text. Only the parts needed are unzipped, each
 * at most 40 MB, so a crafted file cannot blow up memory. Dates stay Excel serial numbers here.
 */
export function readXlsx(buffer) {
  let files;
  try {
    files = unzipSync(new Uint8Array(buffer), { filter: (f) => f.originalSize <= 40 * 1024 * 1024 && /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(f.name) });
  } catch {
    throw ApiError.badRequest('This file could not be read as an Excel workbook. Save it as .xlsx or CSV and upload it again.');
  }
  const str = (n) => (files[n] ? strFromU8(files[n]) : '');
  // The first sheet of the workbook, through its relationship id.
  let sheet = 'xl/worksheets/sheet1.xml';
  const wb = str('xl/workbook.xml');
  const rid = wb.match(/<(?:\w+:)?sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  if (rid) {
    const rel = [...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${rid}"`));
    const target = rel?.match(/Target="([^"]+)"/)?.[1];
    if (target) sheet = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const xml = str(sheet) || str('xl/worksheets/sheet1.xml');
  if (!xml) throw ApiError.badRequest('This workbook has no sheet to read');
  const shared = [...str('xl/sharedStrings.xml').matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1]));
  const out = [];
  for (const rm of xml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cm[1];
      const body = cm[2] || '';
      const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1];
      const type = attrs.match(/\bt="(\w+)"/)?.[1];
      const v = body.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
      let val = '';
      if (type === 's') val = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') val = texts(body);
      else if (v !== undefined) val = unxml(v);
      const i = ref ? colIndex(ref) : row.length;
      row[i] = String(val).slice(0, MAX_CELL);
    }
    out.push(Array.from(row, (x) => x ?? ''));
    if (out.length > MAX_ROWS + 50) break;
  }
  return out;
}

/** The rows of an uploaded statement: CSV (any of , ; tab) or .xlsx. */
export function readRows(file) {
  const name = String(file.originalname || '').toLowerCase();
  const buf = file.buffer;
  if (!buf?.length) throw ApiError.badRequest('The file is empty');
  if (buf[0] === 0x50 && buf[1] === 0x4b) return readXlsx(buf);
  if (/\.xls$/.test(name) || (buf[0] === 0xd0 && buf[1] === 0xcf)) throw ApiError.badRequest('Old Excel files (.xls) cannot be read. Open it in Excel and save it as .xlsx or CSV.');
  if (/\.pdf$/.test(name) || buf.slice(0, 4).toString() === '%PDF') throw ApiError.badRequest('A PDF statement cannot be read line by line. Download the statement from your bank as Excel or CSV.');
  let text = buf.toString('utf8').replace(/^\uFEFF/, '');
  // Semicolon or tab separated (some banks): read as comma separated.
  const first = text.split(/\r?\n/, 1)[0] || '';
  if (!first.includes(',') && (first.includes('\t') || first.includes(';'))) text = text.replace(first.includes('\t') ? /\t/g : /;/g, ',');
  return parseCsvRows(text).map((r) => r.map((c) => String(c ?? '').trim().slice(0, MAX_CELL)));
}

// ------------------------------------------------------------------------------------------------
// Columns

const HEAD = {
  date: /^(txn|tran|transaction|trans|posting|post|value)?\.?\s*(date|dt)$|^date$/,
  narration: /narration|description|particulars|remarks|details|transaction details/,
  reference: /ref|utr|chq|cheque|instrument/,
  debit: /debit|withdrawal|^dr\.?$|withdrawals|paid out|money out/,
  credit: /credit|deposit|^cr\.?$|deposits|paid in|money in/,
  amount: /^(transaction\s*)?amount(\s*\(.*\))?$|^amt$/,
  type: /^(dr\s*\/\s*cr|cr\s*\/\s*dr|type|txn type|transaction type)$/,
};
const norm = (h) => String(h || '').toLowerCase().replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The header row (the first 30 rows are looked at) and which column is which. */
export function guessColumns(rows) {
  let best = { row: 0, score: -1, columns: {} };
  for (let r = 0; r < Math.min(30, rows.length); r++) {
    const heads = rows[r].map(norm);
    const columns = {};
    for (const [key, re] of Object.entries(HEAD)) {
      // "Value Date" only when there is no transaction date; "Balance" is never an amount.
      const hits = heads.map((h, i) => (h && re.test(h) && !/balance/.test(h) ? i : -1)).filter((i) => i >= 0);
      if (!hits.length) continue;
      columns[key] = key === 'date' ? (hits.find((i) => !/value/.test(heads[i])) ?? hits[0]) : hits[0];
    }
    // A reference column is not the narration column.
    if (columns.reference !== undefined && columns.reference === columns.narration) delete columns.reference;
    const score = Object.keys(columns).length + (columns.date !== undefined ? 2 : 0) + (columns.credit !== undefined || columns.amount !== undefined ? 2 : 0);
    if (score > best.score) best = { row: r, score, columns };
  }
  return { headerRow: best.row, columns: best.columns };
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** Midnight in India of that day. */
const ist = (y, m, d) => {
  if (y < 100) y += 2000;
  const t = Date.UTC(y, m, d) - 5.5 * 36e5;
  const x = new Date(t + 5.5 * 36e5);
  return x.getUTCFullYear() === y && x.getUTCMonth() === m && x.getUTCDate() === d ? new Date(t) : null;
};

/** A statement date: 05/12/2026, 05-12-26, 05-Dec-2026, 5 Dec 2026, 2026-12-05, or an Excel serial number. */
export function parseDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) { const d = new Date(Math.round((n - 25569) * DAY)); return ist(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
  }
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return ist(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})/);
  if (m) return ist(+m[3], +m[2] - 1, +m[1]);
  m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*\.?[-/ ,]+(\d{2,4})/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) return ist(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  return null;
}

/** An amount in paise: "1,23,456.50", "₹ 500", "500.00 Cr", "(250.00)". Negative when shown so. */
export function parseAmount(v) {
  let s = String(v ?? '').trim();
  if (!s || s === '-') return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /\bdr\.?$/i.test(s);
  s = s.replace(/[₹,\s()]|INR|Rs\.?|cr\.?$|dr\.?$/gi, '').replace(/^-/, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const p = Math.round(Number(s) * 100);
  return neg ? -p : p;
}

/** The lines of a statement with the chosen columns: each has a date and money in or out. */
export function readLines(rows, headerRow, c) {
  const lines = [];
  let skipped = 0;
  const cell = (r, k) => (c[k] === undefined || c[k] === null ? '' : r[c[k]] ?? '');
  for (let i = headerRow + 1; i < rows.length && lines.length < MAX_ROWS; i++) {
    const r = rows[i];
    if (!r.some((x) => String(x).trim())) continue;
    const date = parseDate(cell(r, 'date'));
    let credit = 0;
    let debit = 0;
    if (c.credit !== undefined || c.debit !== undefined) {
      credit = Math.abs(parseAmount(cell(r, 'credit')) || 0);
      debit = Math.abs(parseAmount(cell(r, 'debit')) || 0);
    } else if (c.amount !== undefined) {
      const a = parseAmount(cell(r, 'amount'));
      const t = String(cell(r, 'type')).toLowerCase();
      if (a !== null) {
        if (/^c/.test(t) || (!t && a > 0)) credit = Math.abs(a);
        else debit = Math.abs(a);
      }
    }
    if (!date || (!credit && !debit)) { skipped++; continue; }
    lines.push({ n: i + 1, date, narration: String(cell(r, 'narration')).slice(0, MAX_CELL), reference: String(cell(r, 'reference')).slice(0, 120), credit, debit, checkId: null });
  }
  return { lines, skipped };
}

// ------------------------------------------------------------------------------------------------
// Matching

const alnum = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Each line with the payment it matches (each payment at most once): first by reference and amount,
 * then by amount and date where only one payment fits. Returns the lines and the recorded payments in
 * the statement's days that no line matched.
 */
export async function matchLines(ctx, st) {
  if (!st.lines.length) return { lines: [], missing: [] };
  const from = new Date(new Date(st.from).getTime() - NEAR_DAYS * DAY);
  const to = new Date(new Date(st.to).getTime() + (NEAR_DAYS + 1) * DAY);
  const checks = await asCompany(() => PaymentCheck.find({
    tenantId: ctx.tenantId, removedAt: null, direction: { $in: ['in', 'out'] }, state: { $ne: 'rejected' }, paidAt: { $gte: from, $lt: to },
  }).sort({ paidAt: 1 }).lean());
  const taken = new Set();
  const out = st.lines.map((l) => ({ ...(typeof l.toObject === 'function' ? l.toObject() : l), match: null }));
  // Lines linked before keep their payment.
  for (const l of out) if (l.checkId) { taken.add(String(l.checkId)); l.match = { checkId: String(l.checkId), how: 'linked' }; }
  const dir = (l) => (l.credit ? 'in' : 'out');
  const amt = (l) => l.credit || l.debit;
  const near = (l, c) => Math.abs(new Date(c.paidAt) - new Date(l.date)) <= (NEAR_DAYS + 1) * DAY;
  // 1. The reference: in the line's reference or narration, the same direction.
  for (const l of out) {
    if (l.match) continue;
    const hay = alnum(`${l.reference} ${l.narration}`);
    const hit = checks.find((c) => !taken.has(String(c._id)) && c.direction === dir(l) && c.refKey && c.refKey.length >= 6 && hay.includes(alnum(c.refKey)));
    if (!hit) continue;
    taken.add(String(hit._id));
    l.match = { checkId: String(hit._id), how: Math.abs(hit.amount - amt(l)) <= NEAR_PAISE ? 'reference' : 'reference_amount_differs' };
  }
  // 2. The amount and the date, when only one payment fits.
  for (const l of out) {
    if (l.match) continue;
    const fit = checks.filter((c) => !taken.has(String(c._id)) && c.direction === dir(l) && Math.abs(c.amount - amt(l)) <= NEAR_PAISE && near(l, c));
    if (fit.length !== 1) continue;
    taken.add(String(fit[0]._id));
    l.match = { checkId: String(fit[0]._id), how: 'amount_date' };
  }
  const byId = new Map(checks.map((c) => [String(c._id), c]));
  // Linked checks outside the window (or decided since) are still shown by id.
  const extra = out.filter((l) => l.match && !byId.has(l.match.checkId)).map((l) => l.match.checkId);
  if (extra.length) for (const c of await asCompany(() => PaymentCheck.find({ tenantId: ctx.tenantId, _id: { $in: extra.map(assertId) } }).lean())) byId.set(String(c._id), c);
  const brief = (c) => (c ? { id: String(c._id), kind: c.kind, state: c.state, applied: c.applied, partyName: c.partyName, amount: c.amount, mode: c.mode, reference: c.reference || '', paidAt: c.paidAt, what: describeCheck(c) } : null);
  for (const l of out) if (l.match) l.match.check = brief(byId.get(l.match.checkId));
  // Recorded in the statement's own days (not the margin) and not found in it.
  const inDays = (c) => new Date(c.paidAt) >= new Date(st.from) && new Date(c.paidAt) < new Date(new Date(st.to).getTime() + DAY);
  const missing = checks.filter((c) => !taken.has(String(c._id)) && inDays(c) && c.mode !== 'Cash').map(brief);
  return { lines: out, missing };
}

// ------------------------------------------------------------------------------------------------
// The service

function statementRow(s) {
  return {
    id: String(s._id), name: s.name || '', accountId: s.accountId ? String(s.accountId) : null, from: s.from || null, to: s.to || null,
    lines: s.lines.length, linked: s.lines.filter((l) => l.checkId).length, credit: s.lines.reduce((a, l) => a + (l.credit || 0), 0), debit: s.lines.reduce((a, l) => a + (l.debit || 0), 0),
    skipped: s.skipped || 0, createdAt: s.createdAt,
  };
}

async function statementDetail(ctx, s) {
  const m = await matchLines(ctx, s);
  const counts = { reference: 0, reference_amount_differs: 0, amount_date: 0, linked: 0, none: 0 };
  for (const l of m.lines) counts[l.match ? l.match.how : 'none']++;
  return {
    ...statementRow(s), headerRow: s.headerRow, headers: s.headers, columns: s.columns,
    preview: s.rows.slice(0, Math.max(s.headerRow + 6, 8)),
    lines: m.lines.map((l) => ({ n: l.n, date: l.date, narration: l.narration, reference: l.reference, credit: l.credit, debit: l.debit, match: l.match })),
    missing: m.missing, counts,
  };
}

function build(rows, headerRow, columns) {
  if (columns.date === undefined) throw ApiError.badRequest('No date column was found. Choose the columns of the statement.');
  if (columns.credit === undefined && columns.debit === undefined && columns.amount === undefined) throw ApiError.badRequest('No amount column was found. Choose the columns of the statement.');
  const { lines, skipped } = readLines(rows, headerRow, columns);
  const times = lines.map((l) => new Date(l.date).getTime());
  return { lines, skipped, from: times.length ? new Date(Math.min(...times)) : null, to: times.length ? new Date(Math.max(...times)) : null };
}

export async function uploadStatement(ctx, file, body = {}) {
  if (!file) throw ApiError.badRequest('Attach the statement in the "file" field');
  const rows = readRows(file);
  if (rows.length > MAX_ROWS + 50) throw ApiError.badRequest(`A statement of at most ${MAX_ROWS} lines can be read. Download a shorter period.`);
  if (!rows.length) throw ApiError.badRequest('Nothing could be read from this file');
  const { headerRow, columns } = guessColumns(rows);
  let built = { lines: [], skipped: 0, from: null, to: null };
  try { built = build(rows, headerRow, columns); } catch { /* the columns are chosen next */ }
  const s = await asCompany(() => BankStatement.create({
    tenantId: ctx.tenantId, name: String(body.name || file.originalname || 'Statement').slice(0, 200), accountId: body.accountId ? assertId(body.accountId) : null, uploadedBy: ctx.userId,
    headerRow, headers: (rows[headerRow] || []).map((h) => String(h).slice(0, 80)), rows: rows.slice(0, MAX_ROWS + 50), columns, ...built,
  }));
  await audit(ctx, 'payment.statement.upload', { entity: 'BankStatement', entityId: s._id, summary: `Uploaded the bank statement ${s.name} (${built.lines.length} lines)` });
  return statementDetail(ctx, s);
}

async function findStatement(ctx, id) {
  const s = await asCompany(() => BankStatement.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }));
  if (!s) throw ApiError.notFound('Statement not found');
  return s;
}

export async function listStatements(ctx, q) {
  const paging = parsePaging(q);
  const f = { tenantId: ctx.tenantId };
  const [list, total] = await Promise.all([
    asCompany(() => BankStatement.find(f).select('-rows').sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean()),
    asCompany(() => BankStatement.countDocuments(f)),
  ]);
  return { data: list.map(statementRow), meta: pageMeta(total, paging) };
}

export async function getStatement(ctx, id) {
  return statementDetail(ctx, await findStatement(ctx, id));
}

/** Other columns chosen (or another header row): the lines are read again. Links already made stay where the line is the same. */
export async function setColumns(ctx, id, { headerRow, columns }) {
  const s = await findStatement(ctx, id);
  const hr = headerRow ?? s.headerRow;
  if (hr < 0 || hr >= s.rows.length) throw ApiError.badRequest('That row is not in the statement');
  const width = Math.max(...s.rows.map((r) => r.length));
  const cols = Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== null && v !== undefined && v >= 0 && v < width));
  const built = build(s.rows, hr, cols);
  const kept = new Map(s.lines.filter((l) => l.checkId).map((l) => [l.n, l.checkId]));
  for (const l of built.lines) if (kept.has(l.n)) l.checkId = kept.get(l.n);
  await asCompany(() => BankStatement.updateOne({ tenantId: ctx.tenantId, _id: s._id }, { $set: { headerRow: hr, headers: (s.rows[hr] || []).map((h) => String(h).slice(0, 80)), columns: cols, ...built } }));
  return getStatement(ctx, id);
}

export async function removeStatement(ctx, id) {
  const s = await findStatement(ctx, id);
  await asCompany(() => BankStatement.deleteOne({ tenantId: ctx.tenantId, _id: s._id }));
  await asCompany(() => PaymentCheck.updateMany({ tenantId: ctx.tenantId, 'statement.statementId': s._id }, { $unset: { statement: 1 } }));
  await audit(ctx, 'payment.statement.delete', { entity: 'BankStatement', entityId: s._id, summary: `Deleted the bank statement ${s.name}` });
}

/**
 * Verifies the payments of these lines (as matched now, or as chosen: { n, checkId }). Each payment
 * is verified on its own (a partner's report is recorded then); one that cannot be is reported back.
 */
export async function verifyFromStatement(ctx, id, { lines }, verifyCheck) {
  const s = await findStatement(ctx, id);
  const m = await matchLines(ctx, s);
  const byN = new Map(m.lines.map((l) => [l.n, l]));
  const results = [];
  for (const want of lines) {
    const l = byN.get(want.n);
    const checkId = want.checkId || l?.match?.checkId;
    if (!l || !checkId) { results.push({ n: want.n, ok: false, error: 'No payment matches this line' }); continue; }
    const c = await asCompany(() => PaymentCheck.findOne({ tenantId: ctx.tenantId, _id: assertId(checkId), removedAt: null }).lean());
    if (!c) { results.push({ n: want.n, ok: false, error: 'Payment not found' }); continue; }
    if ((l.credit ? 'in' : 'out') !== c.direction) { results.push({ n: want.n, ok: false, error: 'The line and the payment go in opposite directions' }); continue; }
    try {
      if (c.state !== 'verified') await verifyCheck(ctx, checkId, { note: `In the bank statement ${s.name}, line ${l.n}` });
      const at = new Date();
      await asCompany(async () => {
        await PaymentCheck.updateOne({ tenantId: ctx.tenantId, _id: c._id }, {
          $set: { statement: { statementId: s._id, line: l.n, at } },
          $push: { flags: { code: 'in_statement', level: 'info', message: `In the bank statement ${s.name} (line ${l.n}${l.reference ? `, ${l.reference}` : ''}).` } },
        });
        await BankStatement.updateOne({ tenantId: ctx.tenantId, _id: s._id, 'lines.n': l.n }, { $set: { 'lines.$.checkId': c._id } });
      });
      results.push({ n: want.n, ok: true, checkId: String(c._id) });
    } catch (err) {
      results.push({ n: want.n, ok: false, error: err.message || 'Could not verify' });
    }
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'payment-checks' });
  return { results, statement: await getStatement(ctx, id) };
}
