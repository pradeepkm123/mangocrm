import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { isRealDay } from '../../validators/index.js';
import { HrProfile } from '../hr/models.js';
import { Branch } from '../branches/index.js';
import { sid } from './common.js';
import { REPORT_LIMITS, MAX_WITHIN_DAYS } from './reports-catalog.js';
import { parseWhole } from './numbers.js';

/**
 * What every report shares: reading the filters a caller sent, the branch lock, the names of people, the time limit of
 * a query, and the small pieces of arithmetic. Nothing here reads a record a phase's own list would hide: each report
 * builds its scope from the phase's filter (the leaver rule, the ticket visibility rule) before it counts anything.
 */

/** 422 in the shape the rest of the API uses, so a page can show the message under the field. */
export const unprocessable = (field, message) => new ApiError(422, 'VALIDATION_ERROR', message, { formErrors: [], fieldErrors: { [field]: [message] } });

// =====================================================================================================
// Filters
// =====================================================================================================

const ID = /^[a-f0-9]{24}$/i;

/**
 * The filters of one report, read from what the caller sent. A report names the filters it takes (`def.filters`); any
 * other is ignored, and a value that is not allowed is a 422 naming the filter. Returns only what was given.
 */
export function parseFilters(def, query = {}) {
  const out = {};
  for (const f of def.filters) {
    const raw = query[f.key];
    if (raw === undefined || raw === null || raw === '') continue;
    const v = String(raw);
    if (f.type === 'date') {
      if (!isRealDay(v)) throw unprocessable(f.key, 'Enter a real date as YYYY-MM-DD');
      out[f.key] = v;
    } else if (f.type === 'id') {
      if (!ID.test(v)) throw unprocessable(f.key, 'Invalid id');
      out[f.key] = v.toLowerCase();
    } else if (f.type === 'bool') {
      if (v !== 'true' && v !== 'false') throw unprocessable(f.key, 'Use true or false');
      out[f.key] = v === 'true';
    } else if (f.type === 'int') {
      // The strict reader of numbers.js, as typed: '0x10', '1e2', ' 5', '-1', '1.5', 'Infinity' and a list are refused, never read as a number.
      const n = parseWhole(v, { exact: true });
      const min = f.min ?? 1;
      const max = f.max ?? MAX_WITHIN_DAYS;
      if (n === null || n < min || n > max) throw unprocessable(f.key, `Use a whole number from ${min} to ${max}, in plain digits`);
      out[f.key] = n;
    } else if (f.type === 'enum') {
      if (!f.options.some((o) => o.key === v)) throw unprocessable(f.key, `Choose one of: ${f.options.map((o) => o.key).join(', ')}`);
      out[f.key] = v;
    }
  }
  if (out.from && out.to && out.from > out.to) throw unprocessable('to', 'The end date is before the start date');
  return out;
}

/** The filters as the catalogue tells a page about them. */
export const describeFilters = (def) => def.filters.map((f) => ({
  key: f.key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}), ...(f.type === 'int' ? { min: f.min ?? 1, max: f.max ?? MAX_WITHIN_DAYS } : {}),
}));

/**
 * The branch a report is held to. A person held to their home branch (a role with scope "branch") sees their own branch
 * only, whatever they ask for: stricter than the phase lists, which is allowed. Anyone else may choose a branch.
 */
export const effectiveBranch = (ctx, filters) => (ctx.branchLocked && ctx.homeBranchId ? String(ctx.homeBranchId) : filters.branchId || null);

/** The filters as applied: a branch-locked caller's branch is the one they are held to. */
export function appliedFilters(ctx, filters) {
  const out = { ...filters };
  if (ctx.branchLocked && ctx.homeBranchId) out.branchId = String(ctx.homeBranchId);
  return out;
}

// =====================================================================================================
// Days and moments (India time)
// =====================================================================================================

/** The first moment of an IST day, and the last. */
export const istStart = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - 330 * 60_000);
export const istEnd = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - 330 * 60_000 + 864e5 - 1);

/** A filter on a Date field from the `from` and `to` days, or null. */
export function momentRange(filters) {
  if (!filters.from && !filters.to) return null;
  return { ...(filters.from ? { $gte: istStart(filters.from) } : {}), ...(filters.to ? { $lte: istEnd(filters.to) } : {}) };
}

/** A filter on a `YYYY-MM-DD` text field from the `from` and `to` days, or null. */
export function dayRange(filters) {
  if (!filters.from && !filters.to) return null;
  return { ...(filters.from ? { $gte: filters.from } : {}), ...(filters.to ? { $lte: filters.to } : {}) };
}

/** Whole hours, to one decimal, between two moments; null when either is missing. */
export const hoursBetween = (a, b) => (a && b ? Math.round(((new Date(b) - new Date(a)) / 36e5) * 10) / 10 : null);
export const average = (list) => (list.length ? Math.round((list.reduce((x, y) => x + y, 0) / list.length) * 10) / 10 : null);
export const countBy = (list, key) => {
  const out = {};
  for (const r of list) { const k = typeof key === 'function' ? key(r) : r[key]; out[k] = (out[k] || 0) + 1; }
  return out;
};

// =====================================================================================================
// Reading
// =====================================================================================================

/** A query with the report's time limit. A report that runs too long is stopped, not left to hold the database. */
export const limited = (query) => query.maxTimeMS(REPORT_LIMITS.maxTimeMs);

/** Reads at most `readRows` records of a query, and says whether there were more. */
export async function readCapped(query) {
  const rows = await limited(query.limit(REPORT_LIMITS.readRows + 1)).lean();
  const truncated = rows.length > REPORT_LIMITS.readRows;
  return { rows: truncated ? rows.slice(0, REPORT_LIMITS.readRows) : rows, truncated };
}

/** The database took too long: the answer is a 503 that asks for narrower filters (never a hang, never a 500). */
export const isTimeout = (err) => err?.code === 50 || /operation exceeded time limit|MaxTimeMSExpired/i.test(String(err?.message || ''));

/** Runs a report's work and turns a database time-out into the 503 the caller can act on. */
export async function timeSafe(fn) {
  try { return await fn(); } catch (err) {
    if (isTimeout(err)) throw new ApiError(503, 'REPORT_TOO_BIG', 'This report took too long. Narrow it with a date range, a branch or another filter and try again.');
    throw err;
  }
}

/** The people (active or not) of a branch, as ids. */
export const branchUserIds = (ctx, branchId) => limited(User.distinct('_id', { tenantId: ctx.tenantId, tradePartnerId: null, branchId }));

/**
 * Names, employee codes, departments and branches of some people, for report rows. Kept for people who have since left.
 * Only what the employee directory already shows: no contact details, no date of birth.
 */
export async function peopleRows(ctx, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  const out = new Map();
  if (!list.length) return out;
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name title status branchId').setOptions({ withDeleted: true }).lean();
  const branchIds = [...new Set(users.map((u) => u.branchId).filter(Boolean).map(String))];
  const [profiles, branches] = await Promise.all([
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) } }).select('userId employeeCode department').lean(),
    branchIds.length ? Branch.find({ tenantId: ctx.tenantId, _id: { $in: branchIds } }).select('name').setOptions({ withDeleted: true }).lean() : [],
  ]);
  const prof = new Map(profiles.map((p) => [String(p.userId), p]));
  const br = new Map(branches.map((b) => [String(b._id), b.name]));
  for (const u of users) {
    const p = prof.get(String(u._id));
    out.set(sid(u), {
      id: sid(u), name: u.name, title: u.title || '', status: u.status, employeeCode: p?.employeeCode || '', department: p?.department || '',
      branchId: u.branchId ? String(u.branchId) : null, branch: u.branchId ? br.get(String(u.branchId)) || '' : '',
    });
  }
  return out;
}

/** The part of the person a row shows. A person who is gone from the company shows as "Former employee". */
export function personCells(people, id) {
  const p = id ? people.get(String(id)) : null;
  return p
    ? { employee: p.name, employeeCode: p.employeeCode, title: p.title, department: p.department, branch: p.branch }
    : { employee: id ? 'Former employee' : '', employeeCode: '', title: '', department: '', branch: '' };
}

/** `rows` cut to one page. */
export const slicePage = (rows, { skip, limit }) => rows.slice(skip, skip + limit);

/** Paise as rupees for a row (a number, so that a negative amount is never taken for a formula). */
export const rupees = (paise) => (paise === null || paise === undefined ? null : Math.round(paise) / 100);
