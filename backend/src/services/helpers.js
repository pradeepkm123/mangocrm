import { ApiError } from '../utils/errors.js';
import { assertId, scopeFilter, scopeIds } from '../middleware/auth.js';
import { User, BillingDoc, Service, Customer } from '../models/index.js';
import { branchValue } from '../models/plugins.js';
import { currentBranchId, branchLocked } from '../utils/tenantContext.js';

/**
 * Payments carry no branch of their own: while one branch is viewed, a payment is that branch's when
 * its invoice is, else (no invoice) when its service ticket is, else when its customer is. {} = all.
 */
export async function paymentBranchFilter(ctx) {
  const v = branchValue();
  if (!v) return {};
  const t = { tenantId: ctx.tenantId, branchId: v };
  const [docs, tickets, customers] = await Promise.all([
    BillingDoc.distinct('_id', { ...t, type: 'invoice' }),
    Service.distinct('_id', t),
    Customer.distinct('_id', t),
  ]);
  return { $or: [{ docId: { $in: docs } }, { docId: null, serviceId: { $in: tickets } }, { docId: null, serviceId: null, customerId: { $in: customers } }] };
}

/**
 * Lists about people rather than branch-tagged records (to-dos, attendance, leave, payroll, field
 * visits, calls) while the Super Admin views one branch in the topbar switcher: the ids of the people
 * whose home branch it is, former members included. null = no narrowing: all branches, or someone
 * held to their branch, whose role scope already keeps them to their branch's people.
 */
export async function branchPeopleIds(ctx) {
  const b = currentBranchId();
  if (!b || branchLocked()) return null;
  const rows = await User.find({ tenantId: ctx.tenantId, branchId: b }).select('_id').setOptions({ withDeleted: true }).lean();
  return rows.map((r) => r._id);
}

/** The people a people-based list shows: the role scope's ids (null = everyone), kept to the viewed branch. */
export async function peopleInView(ctx, ids = scopeIds(ctx)) {
  const people = await branchPeopleIds(ctx);
  if (!people) return ids;
  if (!ids) return people;
  const keep = new Set(people.map(String));
  return ids.filter((x) => keep.has(String(x)));
}

/** Find one record by id within the caller's tenant and record scope, or 404. */
export async function findScoped(Model, ctx, id, scopeFields = []) {
  const _id = assertId(id);
  const filter = { tenantId: ctx.tenantId, _id, ...(scopeFields.length ? scopeFilter(ctx, scopeFields) : {}) };
  const doc = await Model.findOne(filter);
  if (!doc) throw ApiError.notFound(`${Model.modelName} not found`);
  return doc;
}

/**
 * A customer or vendor whose account is read: an archived one too, because what was billed and paid stays on the books.
 * The tenant and branch narrowing is the usual one.
 */
export async function findParty(Model, ctx, id) {
  const doc = await Model.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).setOptions({ withDeleted: true });
  if (!doc) throw ApiError.notFound(`${Model.modelName} not found`);
  return doc;
}

/** Ensure a referenced user exists, is active and belongs to the same tenant. */
export async function assertTenantUser(ctx, userId, label = 'User', { anyBranch = false } = {}) {
  if (!userId) return null;
  // Someone held to their branch (Admin staff, Sales admin) picks people of that branch only; a direct
  // message (`anyBranch`) can still reach anyone in the organization.
  const held = Boolean(ctx.branchLocked && ctx.homeBranchId && !anyBranch);
  const u = await User.findOne({ _id: assertId(userId), tenantId: ctx.tenantId, status: 'active', ...(held ? { branchId: ctx.homeBranchId } : {}) }).select('_id name');
  if (!u) throw ApiError.badRequest(`${label} is not an active member of your ${held ? 'branch' : 'organization'}`);
  return u;
}

/** Ensure a referenced record exists in the same tenant (relationship validation). */
export async function assertTenantRef(Model, ctx, id, label) {
  if (!id) return null;
  const d = await Model.findOne({ _id: assertId(id), tenantId: ctx.tenantId });
  if (!d) throw ApiError.badRequest(`${label || Model.modelName} not found`);
  return d;
}

export function localDate(tz = 'Asia/Kolkata', d = new Date()) {
  return d.toLocaleDateString('en-CA', { timeZone: tz });
}

/** Resolve a dashboard/report range to [from, to) Date bounds in Asia/Kolkata (UTC+5:30). */
export function resolveRange({ range = 'month', from, to } = {}, tz = 'Asia/Kolkata') {
  const OFFSET = tz === 'Asia/Kolkata' ? 330 : 0; // minutes; IST has no DST
  const today = localDate(tz);
  const atLocalMidnight = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - OFFSET * 6e4);
  const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  const [y, m] = today.split('-').map(Number);
  let a, b;
  switch (range) {
    case 'today': a = today; b = addDays(today, 1); break;
    case 'yesterday': a = addDays(today, -1); b = today; break;
    case 'week': {
      const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
      a = addDays(today, -dow); b = addDays(a, 7); break;
    }
    case 'quarter': {
      const qm = Math.floor((m - 1) / 3) * 3 + 1;
      a = `${y}-${String(qm).padStart(2, '0')}-01`;
      b = qm + 3 > 12 ? `${y + 1}-01-01` : `${y}-${String(qm + 3).padStart(2, '0')}-01`; break;
    }
    case 'year': a = `${y}-01-01`; b = `${y + 1}-01-01`; break;
    case 'custom':
      if (!from || !to) throw ApiError.badRequest('Custom range needs from and to');
      a = from; b = addDays(to, 1); break;
    case 'month':
    default:
      a = `${y}-${String(m).padStart(2, '0')}-01`;
      b = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  }
  return { from: atLocalMidnight(a), to: atLocalMidnight(b), fromYmd: a, toYmd: addDays(b, -1), today };
}

/** The last n calendar months (IST) as 'YYYY-MM' keys, oldest first, plus the instant the first one starts. */
export function lastMonths(n = 12, tz = 'Asia/Kolkata') {
  const [y, m] = localDate(tz).split('-').map(Number);
  const keys = Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - n + i, 1)).toISOString().slice(0, 7));
  return { keys, from: resolveRange({ range: 'custom', from: `${keys[0]}-01`, to: `${keys[0]}-01` }, tz).from };
}

/** Minimal RFC 4180 CSV helpers. */
export function toCsv(rows, columns) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    // Neutralise spreadsheet formula injection in text; a number (−2) is never a formula.
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map((c) => cell(c.label)).join(','), ...rows.map((r) => columns.map((c) => cell(c.get(r))).join(','))].join('\r\n');
}

export function parseCsv(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) return [];
  const head = rows[0].map(csvKey);
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** A heading as parseCsv keys it: lower case, letters and digits only ("Selling Price (₹)" → "sellingprice"). */
export const csvKey = (h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]/g, '');

/** CSV text → rows of cells (the first row is the headings); blank lines are dropped. */
export function parseCsvRows(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const raw = String(text);
  const s = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // strip UTF-8 BOM (Excel exports)
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
