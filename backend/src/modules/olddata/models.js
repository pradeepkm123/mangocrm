import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { KIND_KEYS, STATUSES, FILE_STATES, REGISTER_KINDS, LIMITS } from './catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What Finance typed about a filed paper: a PDF, a picture, a Word file or an old spreadsheet is never read by the server, so
 * these details are the only thing that makes it searchable. Amounts are integer paise.
 */
const filedSchema = new Schema({
  docDate: { type: String, match: YMD, default: null },
  partyName: { type: String, trim: true, maxlength: LIMITS.partyName },
  customerId: { type: ObjectId, ref: 'Customer', default: null },
  vendorId: { type: ObjectId, ref: 'Vendor', default: null },
  amount: { type: Number, min: 0, max: LIMITS.maxPaise, default: null },
  reference: { type: String, trim: true, maxlength: LIMITS.reference },
  note: { type: String, trim: true, maxlength: LIMITS.note },
  by: { type: ObjectId, ref: 'User' },
  at: { type: Date, default: Date.now },
}, { _id: false });

/** One read of a spreadsheet: which mapping, into what, and how it went. The rows it made are in the register under `batchId`. */
const importSchema = new Schema({
  batchId: { type: ObjectId, ref: 'OldImport', required: true },
  mappingHash: { type: String, maxlength: 64 },
  target: { type: String, enum: ['register', 'customers', 'vendors'] },
  counts: { type: Schema.Types.Mixed, default: {} },
  at: { type: Date, default: Date.now },
  by: { type: ObjectId, ref: 'User' },
  undoneAt: { type: Date, default: null },
}, { _id: false });

/**
 * A file of an upload. The bytes are in the file store (purpose olddata.file; opened only through the audited opener, never by
 * /files/:id); this is what the upload knows about it. `mime` is the type worked out from the file's bytes at upload.
 */
const fileSchema = new Schema({
  fileId: { type: ObjectId, ref: 'FileObject', required: true },
  name: { type: String, required: true, maxlength: 200 },
  ext: { type: String, maxlength: 10 },
  mime: { type: String, maxlength: 100 },
  size: { type: Number, default: 0 },
  sha256: { type: String, maxlength: 64 },
  /** The spreadsheet reader can try this file (xlsx, xlsm, csv). False after it has tried and could not. */
  readable: { type: Boolean, default: false },
  readError: { type: String, maxlength: 400 },
  state: { type: String, enum: FILE_STATES, default: 'pending' },
  filed: { type: filedSchema, default: undefined },
  imports: { type: [importSchema], default: [] },
}, { _id: false });

/**
 * One upload of old data: what a staff login sent in (one kind, up to LIMITS.files files) and what Finance did with it.
 * The uploader sees only their own uploads and never the data they became; Finance and the Super Admin (olddata.manage) see all.
 * A withdrawn or deleted upload is soft-deleted (deletedAt) and its files' bytes are removed.
 */
const uploadSchema = new Schema({
  uploaderId: { type: ObjectId, ref: 'User', required: true },
  /** The sender's name when they sent it. Replaced by "Deleted user" when they delete their account; the upload stays. */
  uploaderName: { type: String, maxlength: 120 },
  kind: { type: String, enum: KIND_KEYS, required: true },
  partyName: { type: String, trim: true, maxlength: LIMITS.partyName },
  period: { type: String, trim: true, maxlength: LIMITS.period },
  note: { type: String, trim: true, maxlength: LIMITS.note },
  status: { type: String, enum: STATUSES, default: 'received' },
  returnReason: { type: String, trim: true, maxlength: LIMITS.reason },
  handledBy: { type: ObjectId, ref: 'User', default: null },
  handledAt: { type: Date, default: null },
  files: { type: [fileSchema], default: [] },
}, { timestamps: true });
applyCommon(uploadSchema);
uploadSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
uploadSchema.index({ tenantId: 1, uploaderId: 1, createdAt: -1 });
uploadSchema.index({ tenantId: 1, kind: 1, createdAt: -1 });
export const OldUpload = model('OldUpload', uploadSchema);

/**
 * A row of the READ-ONLY register of old records (invoices, payment receipts and ledger lines read from a spreadsheet).
 * It is never part of the live books: no invoice, payment, stock, GST filing, customer balance or account changes because of it.
 * Money is integer paise. `dedupeKey` is the same kind, date, number, party and amount; it is unique among the live rows (a row
 * that is undone loses it, so the same row can come in again).
 */
const recordSchema = new Schema({
  kind: { type: String, enum: REGISTER_KINDS, required: true },
  date: { type: String, match: YMD, required: true },
  number: { type: String, trim: true, maxlength: LIMITS.reference },
  partyName: { type: String, trim: true, maxlength: LIMITS.partyName },
  description: { type: String, trim: true, maxlength: 300 },
  /** Invoices and receipts: the amount. */
  amount: { type: Number, default: null },
  /** Ledgers: debit and credit (a negative one only where the import allowed negatives). */
  debit: { type: Number, default: null },
  credit: { type: Number, default: null },
  /** As typed ("Paid", "Cancelled"). */
  status: { type: String, trim: true, maxlength: 40 },
  uploadId: { type: ObjectId, ref: 'OldUpload', required: true },
  fileId: { type: ObjectId, ref: 'FileObject' },
  batchId: { type: ObjectId, ref: 'OldImport', required: true },
  /** The row of the sheet it was read from. */
  row: { type: Number },
  dedupeKey: { type: String, maxlength: 64 },
}, { timestamps: true });
applyCommon(recordSchema);
recordSchema.index({ tenantId: 1, kind: 1, date: -1, _id: -1 });
recordSchema.index({ tenantId: 1, batchId: 1 });
recordSchema.index({ tenantId: 1, uploadId: 1 });
recordSchema.index({ tenantId: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
export const LegacyRecord = model('LegacyRecord', recordSchema);

/**
 * One import of a spreadsheet: the claim that makes a commit happen once per upload, file and mapping (a second press, a second
 * window or a second person finds this and gets its result instead of importing again), and its result. `active` is true while
 * the import stands (running or done); an import that failed or was undone frees the claim.
 */
const importBatchSchema = new Schema({
  uploadId: { type: ObjectId, ref: 'OldUpload', required: true },
  fileId: { type: ObjectId, ref: 'FileObject', required: true },
  mappingHash: { type: String, required: true, maxlength: 64 },
  target: { type: String, enum: ['register', 'customers', 'vendors'], required: true },
  kind: { type: String, enum: KIND_KEYS },
  status: { type: String, enum: ['running', 'done', 'failed', 'undone'], default: 'running' },
  active: { type: Boolean, default: true },
  by: { type: ObjectId, ref: 'User' },
  counts: { type: Schema.Types.Mixed, default: {} },
  /** The first rows that did not go in, with why (the same as the commit answered). */
  problems: { type: Schema.Types.Mixed, default: [] },
  /** What was saved with something to tell (a text cut short), and the sums of the rows of a register import (integer paise). */
  notes: { type: Schema.Types.Mixed, default: [] },
  totals: { type: Schema.Types.Mixed, default: null },
  doneAt: { type: Date, default: null },
  undoneAt: { type: Date, default: null },
  undoneBy: { type: ObjectId, ref: 'User', default: null },
}, { timestamps: true, minimize: false });
applyCommon(importBatchSchema, { soft: false });
importBatchSchema.index({ tenantId: 1, uploadId: 1, fileId: 1, mappingHash: 1 }, { unique: true, partialFilterExpression: { active: true } });
importBatchSchema.index({ tenantId: 1, uploadId: 1, createdAt: -1 });
export const OldImport = model('OldImport', importBatchSchema);
