import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { readFileBuffer } from '../../services/files.service.js';
import { csvKey } from '../../services/helpers.js';
import * as billingCsv from '../billing-plus/csv.js';
import { OldUpload, OldImport, LegacyRecord } from './models.js';
import { LIMITS, kindOf, kindLabel } from './catalog.js';
import { SheetError, readWorkbook, readCsv, splitSheet, toCsvText } from './xlsx.js';
import { sid, findUpload, fileOf, positionOf, describe, namesOf, startOn, REF_KIND } from './common.js';
import { settle, tellSender, handlerView } from './service.js';
import { planRegister, fieldList, MATCHED_BY } from './register.js';
import { totalsOf } from './records.js';

/**
 * Reading a spreadsheet of an upload (.xlsx, .xlsm, .csv) into the system. Three steps, and the first two store nothing:
 *   sheets   what is in the workbook (sheets, a few rows of each),
 *   preview  every row, read with the chosen columns: what would be added, what is a repeat, what is wrong and why,
 *   commit   stores it, once per upload, file and choice of columns (a second press or a second window gets the first result).
 * Customer and vendor sheets go through the billing import engine (billing-plus/csv.js: the same rules as the Customers and
 * Vendors forms). Invoice, receipt and ledger sheets go into the READ-ONLY register of old records (LegacyRecord), which never
 * touches the live invoices, payments, stock, GST filings, balances or accounts.
 */

const LIVE = { customer: 'customers', vendor: 'vendors' };
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];
const MAX_ERRORS = 500;

/** What a kind is read into: 'register', 'customers', 'vendors', or null (a kind that is only ever filed). */
export function targetOf(kind) {
  const k = kindOf(kind);
  if (!k) return null;
  return k.register ? 'register' : LIVE[kind] || null;
}

const notImportable = (kind) => new ApiError(422, 'OLDDATA_NOT_IMPORTABLE', `A spreadsheet of "${kindLabel(kind)}" is not read into the system. File it as a document instead.`);
const ended = (up) => {
  if (up.status === 'returned') throw new ApiError(409, 'OLDDATA_RETURNED', 'This upload was returned to its sender, so nothing more can be done with it.');
};

// ---------- Reading the file ----------

/** Remembers on the file that it could not be read, so the screens stop offering to read it. */
async function markUnreadable(ctx, up, entry, message) {
  await OldUpload.updateOne({ tenantId: ctx.tenantId, _id: up._id, 'files.fileId': entry.fileId }, { $set: { 'files.$.readable': false, 'files.$.readError': message.slice(0, 400) } });
}

/** The sheets of a file: `peek` rows of each, or one sheet in full (`only`). Says plainly when it cannot be read. */
async function readFile(ctx, up, entry, { peek, only } = {}) {
  if (!entry.readable) {
    throw new ApiError(422, 'OLDDATA_NOT_READABLE', entry.readError || 'The server does not read this kind of file. Open it and save it as .xlsx or .csv to import it. It can still be filed as a document.');
  }
  const { buffer } = await readFileBuffer(ctx, entry.fileId);
  try {
    if (entry.mime === 'text/csv') return readCsv(buffer, { peek });
    if (OLE_MAGIC.every((b, i) => buffer[i] === b)) throw new SheetError('encrypted', 'This workbook is password-protected and cannot be read. Open it, remove the password, save it as .xlsx or .csv and send that one. It can still be filed as a document.');
    return readWorkbook(buffer, { peek, only });
  } catch (raw) {
    // A crafted file can break the reader in a way it did not foresee (an engine error, not a SheetError). That is the file's fault:
    // it is said plainly and remembered like any other unreadable file, never a "something went wrong" 500. Only the kind of error is logged (an error message can quote the file).
    if (!(raw instanceof SheetError)) logger.warn({ error: raw?.name, code: raw?.code, fileId: sid(entry.fileId) }, 'an old-data spreadsheet broke the reader');
    const err = raw instanceof SheetError ? raw : new SheetError('corrupt', 'This file could not be read. Open it, save it again as .xlsx or .csv, and send that one. It can still be filed as a document.');
    if (err.code !== 'no_sheet') await markUnreadable(ctx, up, entry, err.message);
    throw new ApiError(422, err.code === 'no_sheet' ? 'OLDDATA_NO_SHEET' : 'OLDDATA_UNREADABLE', err.message);
  }
}

/** The row of headings a sheet most likely has: the first row with two or more filled cells (else the first row). */
function guessHeaderRow(sheet) {
  const at = sheet.rows.findIndex((r) => r.filter((c) => String(c).trim() !== '').length >= 2);
  return sheet.rowNumbers[at < 0 ? 0 : at] ?? null;
}

/**
 * What a screen is sent of a text read from a sheet: its start. A cell holds up to 32,767 characters and a sheet has many, so a
 * look at a sheet that carried them whole came back a thousand times the size of the file. Only what is shown is cut: the text the
 * import reads, checks and stores is the whole of it.
 */
function glance(text) {
  if (typeof text !== 'string' || text.length <= LIMITS.glanceChars) return text;
  const start = text.slice(0, LIMITS.glanceChars);
  return `${/[\uD800-\uDBFF]$/.test(start) ? start.slice(0, -1) : start}…`; // never half of a two-part character
}
const glanceAll = (list) => (Array.isArray(list) ? list.map(glance) : list);
const glanceHeading = (h) => ({ ...h, key: glance(h.key), label: glance(h.label) });
const glanceData = (data) => (data && typeof data === 'object' ? Object.fromEntries(Object.entries(data).map(([k, v]) => [k, glance(v)])) : data);

const showRows = (sheet, limit) => sheet.rows.slice(0, limit).map((cells, i) => ({ row: sheet.rowNumbers[i], cells: glanceAll(cells) }));

/** What is in the file: its sheets, a few rows of each, and where the headings probably are. */
export async function sheets(ctx, id, fileId) {
  const up = await findUpload(ctx, id);
  ended(up);
  const entry = fileOf(up, fileId);
  const target = targetOf(up.kind);
  const wb = await readFile(ctx, up, entry, { peek: LIMITS.peekRows });
  return {
    uploadId: sid(up),
    fileId: sid(entry.fileId),
    name: entry.name,
    kind: up.kind,
    kindLabel: kindLabel(up.kind),
    target,
    canImport: Boolean(target),
    fields: target === 'register' ? fieldList(up.kind) : null,
    sheets: wb.sheets.map((s) => ({
      index: s.index, name: s.name, hidden: s.hidden, rowCount: s.rowCount, columnCount: s.columnCount, more: s.more,
      suggestedHeaderRow: guessHeaderRow(s), rows: showRows(s, LIMITS.peekRows),
    })),
    defaultSheet: wb.sheets.find((s) => !s.hidden && s.rowCount > 0)?.index ?? wb.sheets[0]?.index ?? 0,
  };
}

// ---------- One reading: the plan ----------

const hashOf = (parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * Reads the chosen sheet in full and works out the rows (no writes). Returns what both steps need:
 * { up, entry, target, kind, sheet: {index,name}, headerRow, hash, split, date1904, body }.
 */
async function load(ctx, id, fileId, body) {
  const up = await findUpload(ctx, id);
  ended(up);
  const entry = fileOf(up, fileId);
  const target = targetOf(up.kind);
  if (!target) throw notImportable(up.kind);
  // Which sheet: the one asked for, else the first one that is not hidden and has rows (a first look at every sheet decides).
  let index = body.sheet;
  if (index === undefined) {
    const look = await readFile(ctx, up, entry, { peek: 1 });
    index = look.sheets.find((s) => !s.hidden && s.rowCount > 0)?.index ?? look.sheets[0]?.index ?? 0;
  }
  const wb = await readFile(ctx, up, entry, { only: index });
  const sheet = wb.sheets[index];
  if (!sheet?.read) throw new ApiError(422, 'OLDDATA_NO_SHEET', 'That sheet is not in this workbook.');
  if (!sheet.rows.length) throw new ApiError(422, 'OLDDATA_EMPTY_SHEET', 'This sheet has nothing in it. Choose another sheet.');
  const headerRow = body.headerRow ?? guessHeaderRow(sheet);
  const split = splitSheet(sheet, headerRow);
  if (split.headerRow === null) throw ApiError.badRequest(`Row ${headerRow} of this sheet has nothing in it. Choose the row that holds the column headings.`);
  if (!split.body.length) throw new ApiError(422, 'OLDDATA_NO_ROWS', 'There are no rows under the headings. Choose the row that holds the column headings, or another sheet.');
  const mapping = body.mapping || {};
  const hash = hashOf({
    kind: up.kind, target, sheet: sheet.index, headerRow: split.headerRow, update: Boolean(body.update), negatives: Boolean(body.negatives),
    mapping: Object.keys(mapping).sort().map((k) => [k, csvKey(mapping[k] || '')]),
  });
  return { up, entry, target, kind: up.kind, sheet: { index: sheet.index, name: sheet.name }, headerRow: split.headerRow, hash, split, date1904: wb.date1904, body };
}

const asMessage = (row, list) => ({ row, message: list.join('; ') });

/** The rows to hand the billing engine: filled rows only, and where each one sits in the sheet. */
function liveText(split) {
  const rows = [];
  const rowMap = [];
  split.body.forEach((cells, i) => {
    if (cells.every((c) => String(c).trim() === '')) return;
    rows.push(cells);
    rowMap.push(split.bodyRowNumbers[i]);
  });
  return { text: toCsvText([split.headers, ...rows]), rowMap };
}

/** A register import, row by row: a row's action is create, skip (the register has it), repeat (an earlier row of the file has it) or error. */
async function registerPlan(ctx, p, batchId = null) {
  const plan = planRegister(p.kind, { headers: p.split.headers, body: p.split.body, rowNumbers: p.split.bodyRowNumbers }, { mapping: p.body.mapping, negatives: Boolean(p.body.negatives), date1904: p.date1904, now: new Date() });
  const keys = plan.rows.filter((r) => r.key).map((r) => r.key);
  const known = new Map();
  for (let i = 0; i < keys.length; i += 1000) {
    const rows = await LegacyRecord.find({ tenantId: ctx.tenantId, dedupeKey: { $in: keys.slice(i, i + 1000) } }).select('dedupeKey batchId').lean();
    for (const r of rows) known.set(r.dedupeKey, sid(r.batchId));
  }
  const seen = new Set();
  const rows = plan.rows.map((r) => {
    if (!r.key) return { ...r, action: 'error', duplicate: false };
    if (known.has(r.key)) return { ...r, action: batchId && known.get(r.key) === sid(batchId) ? 'own' : 'skip', duplicate: true };
    if (seen.has(r.key)) return { ...r, action: 'repeat', duplicate: true };
    seen.add(r.key);
    return { ...r, action: 'create', duplicate: false };
  });
  return { ...plan, rows };
}

const count = (rows, ...actions) => rows.filter((r) => actions.includes(r.action)).length;

/** The rows a preview shows: every row with a problem first (up to 100), then the rest, in the order of the sheet, 200 in all. */
function showSample(rows) {
  const bad = rows.filter((r) => r.action === 'error').slice(0, 100);
  const rest = rows.filter((r) => r.action !== 'error').slice(0, 200 - bad.length);
  return [...bad, ...rest].sort((a, b) => a.row - b.row).map((r) => ({ row: r.row, data: r.data, errors: r.errors, notes: r.notes, duplicate: r.duplicate, action: r.action === 'own' ? 'skip' : r.action }));
}

/** What the sums of the rows about to be added are, exact (integer paise, added as big integers). */
function sumRows(rows) {
  const add = { amount: 0n, debit: 0n, credit: 0n };
  let made = 0;
  for (const r of rows) {
    if (r.action !== 'create') continue;
    made += 1;
    for (const f of ['amount', 'debit', 'credit']) if (r.record[f] !== undefined) add[f] += BigInt(r.record[f]);
  }
  return { count: made, ...Object.fromEntries(Object.entries(add).map(([k, v]) => [k, Number(v)])), exact: true };
}

const common = (p) => ({ uploadId: sid(p.up), fileId: sid(p.entry.fileId), kind: p.kind, target: p.target, sheet: p.sheet, headerRow: p.headerRow });

/**
 * Preview: every row read with the chosen columns, nothing stored. The shape is the billing engine's own preview, plus where it was
 * read from (`sheet`, `headerRow`) and, for the register, the sums of what would be added (`totals`, integer paise).
 */
export async function preview(ctx, id, fileId, body) {
  const p = await load(ctx, id, fileId, body);
  let out;
  if (p.target === 'register') {
    const plan = await registerPlan(ctx, p);
    const rows = plan.rows;
    const used = plan.used;
    out = {
      ...common(p),
      total: rows.length, valid: count(rows, 'create'), creates: count(rows, 'create'), updates: 0, invalid: count(rows, 'error'), duplicates: count(rows, 'skip', 'repeat'),
      columns: Object.keys(used).filter((f) => used[f]), headers: plan.list.map(({ key, label }) => glanceHeading({ key, label })), matched: used, fields: fieldList(p.kind), matchedBy: MATCHED_BY,
      unmatched: plan.list.filter((h) => !Object.values(used).includes(h.key)).map((h) => glance(h.label)), rows: showSample(rows), totals: sumRows(rows),
    };
  } else {
    const { text, rowMap } = liveText(p.split);
    const r = await billingCsv.preview(ctx, p.target, text, { mapping: p.body.mapping, update: Boolean(p.body.update) });
    // The rows of the sheet are numbered the way the sheet numbers them.
    out = {
      ...r, ...common(p),
      headers: Array.isArray(r.headers) ? r.headers.map(glanceHeading) : r.headers, unmatched: glanceAll(r.unmatched),
      rows: r.rows.map((x) => ({ ...x, row: rowMap[x.row - 2] ?? x.row, data: glanceData(x.data) })),
    };
  }
  await audit(ctx, 'olddata.import.preview', {
    entity: REF_KIND, entityId: p.up._id,
    summary: `Previewed file ${positionOf(p.up, p.entry)} of ${p.up.files.length} of old data (${describe(p.up)}): ${out.total} rows, ${out.valid} to add, ${out.duplicates} repeated, ${out.invalid} with problems`,
  });
  return out;
}

// ---------- Commit ----------

/**
 * Takes the claim that makes a commit happen once per upload, file and choice of columns. Returns { batch, repeated } where
 * `repeated` means it was already done (the recorded result is returned instead). A run that was cut off long ago is taken over.
 */
async function claim(ctx, p) {
  const key = { tenantId: ctx.tenantId, uploadId: p.up._id, fileId: p.entry.fileId, mappingHash: p.hash };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const batch = await OldImport.create({ ...key, target: p.target, kind: p.kind, by: ctx.userId, status: 'running', active: true });
      return { batch, repeated: false };
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
    const found = await OldImport.findOne({ ...key, active: true });
    if (!found) continue; // it ended between the two looks: try to take the claim again
    if (found.status === 'done') return { batch: found, repeated: true };
    if (Date.now() - new Date(found.updatedAt).getTime() < LIMITS.staleImportMs) {
      throw new ApiError(409, 'OLDDATA_IMPORT_RUNNING', 'This spreadsheet is being read into the system right now, possibly from another window. Wait a moment, then look at the upload again.');
    }
    const took = await OldImport.findOneAndUpdate({ tenantId: ctx.tenantId, _id: found._id, status: 'running', updatedAt: found.updatedAt }, { $set: { by: ctx.userId } }, { returnDocument: 'after' });
    if (took) return { batch: took, repeated: false };
  }
  throw new ApiError(409, 'OLDDATA_IMPORT_RUNNING', 'This spreadsheet is being read into the system right now. Wait a moment, then look at the upload again.');
}

const isDuplicate = (e) => e?.code === 11000 || (Array.isArray(e?.writeErrors) && e.writeErrors.length > 0 && e.writeErrors.every((w) => (w.err?.code ?? w.code) === 11000));

/** Stores the rows of a register import, in chunks. A row a parallel import stored first is skipped, not an error. */
async function storeRows(ctx, p, batch, rows) {
  const docs = rows.map((r) => ({ ...r.record, tenantId: ctx.tenantId, uploadId: p.up._id, fileId: p.entry.fileId, batchId: batch._id, row: r.row, dedupeKey: r.key }));
  for (let i = 0; i < docs.length; i += 1000) {
    try {
      await LegacyRecord.insertMany(docs.slice(i, i + 1000), { ordered: false });
    } catch (err) {
      if (!isDuplicate(err)) throw err;
    }
  }
}

/** Records the result on the upload (fresh read, a few tries: Finance may be filing another file of it at the same moment). */
async function settleImport(ctx, p, batch, counts) {
  for (let attempt = 0; ; attempt += 1) {
    const up = await findUpload(ctx, p.up._id);
    const entry = fileOf(up, p.entry.fileId);
    if (!entry.imports.some((i) => sid(i.batchId) === sid(batch._id))) {
      entry.imports.push({ batchId: batch._id, mappingHash: p.hash, target: p.target, counts, at: new Date(), by: ctx.userId });
    }
    if (counts.created + counts.updated > 0) entry.state = 'imported';
    const now = settle(ctx, up);
    try {
      await up.save();
      if (now) await tellSender(ctx, up, now);
      return up;
    } catch (err) {
      if (err instanceof mongoose.Error.VersionError && attempt < 2) continue;
      if (err instanceof mongoose.Error.VersionError) throw ApiError.conflict('Someone else changed this upload a moment ago. Open it again: the spreadsheet was read in.');
      throw err;
    }
  }
}

const resultOf = (batch, up, names, { repeated = false } = {}) => ({
  batchId: sid(batch), uploadId: sid(up), fileId: sid(batch.fileId), kind: batch.kind, target: batch.target, repeated,
  counts: batch.counts, errors: batch.problems || [], notes: batch.notes || [], totals: batch.totals || null,
  upload: handlerView(up, names),
});

export async function commit(ctx, id, fileId, body) {
  const p = await load(ctx, id, fileId, body);
  const { batch, repeated } = await claim(ctx, p);
  if (repeated) {
    const up = await findUpload(ctx, p.up._id);
    return resultOf(batch, up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy]), { repeated: true });
  }
  let counts;
  let errors;
  let notes;
  let totals = null;
  try {
    await startOn(ctx, p.up); // before anything is stored: the sender can no longer take the upload back
    if (p.target === 'register') {
      const plan = await registerPlan(ctx, p, batch._id);
      await storeRows(ctx, p, batch, plan.rows.filter((r) => r.action === 'create'));
      const created = await LegacyRecord.countDocuments({ tenantId: ctx.tenantId, batchId: batch._id });
      const invalid = count(plan.rows, 'error');
      counts = { total: plan.rows.length, created, updated: 0, skipped: plan.rows.length - invalid - created, invalid };
      errors = plan.rows.filter((r) => r.action === 'error').slice(0, MAX_ERRORS).map((r) => asMessage(r.row, r.errors));
      notes = plan.rows.filter((r) => r.action !== 'error' && r.notes.length).slice(0, MAX_ERRORS).map((r) => asMessage(r.row, r.notes));
      totals = await totalsOf({ tenantId: ctx.tenantId, batchId: batch._id, deletedAt: null });
    } else {
      const { text, rowMap } = liveText(p.split);
      const r = await billingCsv.commit(ctx, p.target, text, { mapping: p.body.mapping, update: Boolean(p.body.update) });
      const place = (x) => ({ row: rowMap[x.row - 2] ?? x.row, message: x.message });
      errors = r.errors.map(place);
      notes = r.notes.map(place);
      counts = { total: r.created + r.updated + r.skipped + r.invalid, created: r.created, updated: r.updated, skipped: r.skipped, invalid: r.invalid };
    }
  } catch (err) {
    // Nothing is left half-done: the rows this run stored are removed and the claim is freed, so the same import can be tried again.
    if (p.target === 'register') await LegacyRecord.deleteMany({ tenantId: ctx.tenantId, batchId: batch._id });
    await OldImport.updateOne({ tenantId: ctx.tenantId, _id: batch._id }, { $set: { status: 'failed', active: false } });
    throw err;
  }
  const done = await OldImport.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: batch._id },
    { $set: { status: 'done', counts, problems: errors.slice(0, 100), notes: notes.slice(0, 100), totals, doneAt: new Date() } },
    { returnDocument: 'after' },
  );
  const up = await settleImport(ctx, p, done, counts);
  await audit(ctx, 'olddata.import.commit', {
    entity: REF_KIND, entityId: up._id,
    summary: `Read file ${positionOf(up, fileOf(up, p.entry.fileId))} of ${up.files.length} of old data (${describe(up)}) into ${p.target === 'register' ? 'the register' : p.target}: ${counts.created} added, ${counts.updated} updated, ${counts.skipped} skipped, ${counts.invalid} with problems`,
  });
  return { ...resultOf(done, up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy])), errors, notes, totals };
}

// ---------- Undo ----------

/**
 * Takes a whole register import back: every row it stored leaves the register (soft delete), and the same rows may be read in again.
 * Customers and vendors read into the live books are not undone from here: they are changed on their own pages.
 */
export async function undo(ctx, id, batchId) {
  const up = await findUpload(ctx, id);
  const batch = await OldImport.findOne({ tenantId: ctx.tenantId, _id: assertId(batchId), uploadId: up._id });
  if (!batch) throw ApiError.notFound('Import not found');
  if (batch.target !== 'register') throw new ApiError(409, 'OLDDATA_NOT_UNDOABLE', 'Customers and vendors that were read into the system are changed or removed on the Customers and Vendors pages, not here.');
  if (batch.status === 'running') throw new ApiError(409, 'OLDDATA_IMPORT_RUNNING', 'This spreadsheet is still being read into the system.');
  if (batch.status !== 'done') throw new ApiError(409, 'OLDDATA_NOTHING_TO_UNDO', 'This import was already undone.');
  const now = new Date();
  // The rows first (repeating it is harmless), then the mark: a cut-off undo can be pressed again.
  const res = await LegacyRecord.updateMany(
    { tenantId: ctx.tenantId, batchId: batch._id, deletedAt: null },
    { $set: { deletedAt: now, deletedBy: ctx.userId }, $unset: { dedupeKey: 1 } },
  );
  const marked = await OldImport.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: batch._id, status: 'done' },
    { $set: { status: 'undone', active: false, undoneAt: now, undoneBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!marked) throw new ApiError(409, 'OLDDATA_NOTHING_TO_UNDO', 'This import was already undone.');
  let fresh;
  for (let attempt = 0; ; attempt += 1) {
    fresh = await findUpload(ctx, up._id);
    const entry = fileOf(fresh, batch.fileId);
    const mine = entry.imports.find((i) => sid(i.batchId) === sid(batch._id));
    if (mine) mine.undoneAt = now;
    // The file is no longer "read in" when nothing of it stands.
    if (entry.state === 'imported' && !entry.imports.some((i) => !i.undoneAt && (i.counts?.created || 0) + (i.counts?.updated || 0) > 0)) entry.state = entry.filed ? 'filed' : 'pending';
    settle(ctx, fresh);
    try {
      await fresh.save();
      break;
    } catch (err) {
      if (err instanceof mongoose.Error.VersionError && attempt < 2) continue;
      throw err instanceof mongoose.Error.VersionError ? ApiError.conflict('Someone else changed this upload a moment ago. Open it again: the import was undone.') : err;
    }
  }
  await audit(ctx, 'olddata.import.undo', { entity: REF_KIND, entityId: up._id, summary: `Undid a register import of old data (${describe(up)}): ${res.modifiedCount} rows taken out of the register` });
  return { batchId: sid(batch), undone: true, removed: res.modifiedCount, upload: handlerView(fresh, await namesOf(ctx.tenantId, [fresh.uploaderId, fresh.handledBy])) };
}
