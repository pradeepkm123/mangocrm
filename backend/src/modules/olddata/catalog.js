import env from '../../config/env.js';
import { MAX_FILE_BYTES } from '../../services/files.service.js';

/**
 * Old Data (docs/modules/olddata.md): the fixed lists and limits. Nothing here is read from a request.
 */

/**
 * What an upload is about. `register`: a spreadsheet of it can be read into the read-only register of old records
 * (records.js). `live`: a spreadsheet of it goes through the billing import engine (billing-plus/csv.js) into the live
 * customers or vendors. `other` and anything not listed is only ever filed as a document.
 */
export const KINDS = [
  { key: 'receipt', label: 'Payment receipt', register: true },
  { key: 'invoice', label: 'Invoice', register: true },
  { key: 'customer', label: 'Customer details', live: 'customers' },
  { key: 'vendor', label: 'Vendor details', live: 'vendors' },
  { key: 'ledger', label: 'Ledger', register: true },
  { key: 'other', label: 'Other' },
];
export const KIND_KEYS = KINDS.map((k) => k.key);
export const kindOf = (key) => KINDS.find((k) => k.key === key) || null;
export const kindLabel = (key) => kindOf(key)?.label || 'Other';
/** The kinds of the register of old records. */
export const REGISTER_KINDS = KINDS.filter((k) => k.register).map((k) => k.key);

/** received → in_review → filed | imported, or returned to the sender with a reason. */
export const STATUSES = ['received', 'in_review', 'filed', 'imported', 'returned'];
/** A file of an upload: waiting, filed in the archive with its details, or read into the system. */
export const FILE_STATES = ['pending', 'filed', 'imported'];

export const LIMITS = {
  /** Files in one upload. */
  files: 20,
  /**
   * One file. The most is 25 MB, but the app's own upload limit (services/files.service.js MAX_FILE_BYTES, the one every
   * other upload obeys) is lower, so that is the limit; if it is ever raised, this follows it up to 25 MB.
   */
  fileBytes: Math.min(25 * 1024 * 1024, MAX_FILE_BYTES),
  partyName: 120,
  period: 60,
  note: 1000,
  reason: 500,
  reference: 80,
  /** The largest single amount: just under one hundred crore rupees, in paise (keeps every sum of a full import exact in a JSON number). */
  maxPaise: 99_999_999_999,
  /** Rows a register import may hold, and the page sizes of the lists. */
  registerRows: 50_000,
  exportRows: 50_000,
  pageMax: 100,
  /** A "running" import older than this was interrupted: it no longer blocks the same import. */
  staleImportMs: 15 * 60_000,
  /** Sample rows shown for each sheet. */
  sampleRows: 5,
  /** Rows of each sheet shown so the person can pick the row of headings. */
  peekRows: 10,
  /** What a screen is sent of one cell or heading: its start. A cell may hold 32,767 characters, and a sheet many of them; nothing that is stored is cut by this. */
  glanceChars: 200,
};

/**
 * Calls per minute and person, by what the route does (in memory; a restart resets the count). Read on every call, so a test may
 * lower one to see the 429. Far higher under test so that ordinary tests never meet them.
 */
const cap = (n) => (env.isTest ? 10_000 : n);
export const RATE_CAPS = {
  create: cap(30),
  read: cap(120),
  open: cap(30),
  file: cap(60),
  preview: cap(30),
  commit: cap(10),
  export: cap(6),
};

export const NOTICE_TYPES = { received: 'olddata.received', handled: 'olddata.handled' };
