import { createHash } from 'node:crypto';
import { User, Role, FileObject } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { filePublic } from '../../services/files.service.js';
import { permissionFilter } from '../../services/access.service.js';
import { emitToTenant, emitToUser } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';

/** Small pieces the announcements, the events and the HR-only areas share. */

export const today = () => localDate('Asia/Kolkata');
export const ymdIST = (d) => localDate('Asia/Kolkata', d);
/**
 * Tells EVERY connected person of the company's open pages (query keys starting with "hrms") to refresh. Only for what
 * every employee reads: the company news and the events. Whatever only HR works with tells HR alone (`refreshHr`).
 */
export const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'hrms' });
export const sid = (x) => String(x?._id || x);

/**
 * The most records a COUNT or a TOTAL of the HR pages is worked out from, where reading more would make the page slow. Past one of these
 * the answer carries `truncated: true` and the `cap` it was counted from, and the page says so in words (closing round A4); a cap is never
 * silent. An object, not constants, so that a test can lower one and prove the flag without planting thousands of people.
 */
export const COUNT_LIMITS = {
  /** Employees whose required papers are counted for the landing tile and the missing-documents report. */
  documentPeople: 10_000,
  /** Live announcements asking for acknowledgement, and upcoming events, that the landing tiles count the missing answers of. */
  landingPosts: 50,
};

/** Everyone who holds hrms.manage (HR and the Super Admin) and is an active employee: the only people an HR-only change is told to. */
export async function managerIds(tenantId) {
  const rows = await User.find({ tenantId, status: 'active', tradePartnerId: null, $and: [await permissionFilter(tenantId, 'hrms.manage')] }).select('_id').limit(1000).lean();
  return rows.map((u) => String(u._id));
}

/** The active Super Admins of the company. */
export async function superAdminIds(tenantId) {
  const roles = await Role.find({ tenantId, key: 'tenant_admin' }).select('_id').lean();
  const rows = await User.find({ tenantId, status: 'active', tradePartnerId: null, roleId: { $in: roles.map((x) => x._id) } }).select('_id').lean();
  return rows.map((u) => String(u._id));
}

/**
 * Tells the open pages of the people who hold hrms.manage to load again. Never the whole company: a company-wide
 * "something changed" would tell every connected employee, at that second, that a resignation was recorded, a letter
 * made or the payslips run. `leaver` is the person whose case was touched: an HR person who is leaving is not told
 * (their pages reloading the moment someone works their case would tell them it is being worked); the Super Admin may
 * read their own case. Never throws: a page that was not told reloads on its next look.
 */
export async function refreshHr(ctx, { also = [], leaver } = {}) {
  try {
    const ids = new Set([...(await managerIds(ctx.tenantId)), ...also.filter(Boolean).map(String)]);
    if (leaver && !(await superAdminIds(ctx.tenantId)).includes(String(leaver))) ids.delete(String(leaver));
    for (const id of ids) emitToUser(id, 'changed', { entity: 'hrms' });
  } catch (err) {
    logger.warn({ err }, 'the open pages were not told to refresh');
  }
}

/**
 * A short fingerprint of some text, for the audit trail: "a rewording of the same length" and "one branch for
 * another" must show as changes, and a character count or a head count alone cannot tell them from no change.
 */
export const digest = (value) => createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 8);

/** The end of the IST day a moment falls in. */
export const endOfDayIST = (d) => new Date(Date.parse(`${ymdIST(d)}T00:00:00Z`) - 330 * 60_000 + 864e5 - 1);

/** "5 Jan, 10:30 am" in India time, for notification text. */
export const fmtWhen = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/** Names (and job titles) of people by id, kept for people who have since left. */
export async function peopleNamed(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await User.find({ tenantId, _id: { $in: list } }).select('name title').setOptions({ withDeleted: true }).lean();
  return new Map(rows.map((u) => [String(u._id), { id: String(u._id), name: u.name, title: u.title || null }]));
}

/** Files by id as clients see them (a signed link each), for the ones that still exist. */
export async function filesById(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await FileObject.find({ tenantId, _id: { $in: list } });
  return new Map(rows.map((f) => [String(f._id), filePublic(f)]));
}
