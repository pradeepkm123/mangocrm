import { AuditLog, User } from '../../models/index.js';
import { assertId } from '../../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { ApiError } from '../../utils/errors.js';
import { auditHidden } from './grievance-access.js';
import { ownExitAuditHidden, mergeHidden } from './audit-scope.js';

/** The IST day's start, as a moment. */
const dayStart = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - 330 * 60_000);
const DAY = 864e5;

/**
 * HR audit history: every audited action of the HR module (names starting `hrms.`), newest first, for HR and
 * the Super Admin. Narrow it by the kind of action (a prefix: `hrms.announcement` takes every announcement
 * action), by the person who did it, by India-time days and by words in the summary.
 */
export async function history(ctx, { action, userId, from, to, q, page, limit }) {
  if (from && to && from > to) throw ApiError.badRequest('The first day must not be after the last day');
  const and = [{ action: { $regex: '^hrms\\.' } }];
  // Rows about tickets this caller may not see are left out (grievance-access.js): they would give the ticket away.
  // ...and rows about the caller's OWN exit when they are an HR person who is leaving (audit-scope.js).
  const hide = mergeHidden(await auditHidden(ctx), await ownExitAuditHidden(ctx));
  if (hide.$nor) and.push(hide);
  if (action) and.push({ action: { $regex: `^${escapeRegex(action)}(\\.|$)` } });
  if (userId) and.push({ userId: assertId(userId) });
  if (from || to) and.push({ createdAt: { ...(from ? { $gte: dayStart(from) } : {}), ...(to ? { $lt: new Date(dayStart(to).getTime() + DAY) } : {}) } });
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    and.push({ $or: [{ summary: rx }, { userName: rx }] });
  }
  const filter = { tenantId: ctx.tenantId, $and: and };
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  const [rows, total, actions, people] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    AuditLog.countDocuments(filter),
    AuditLog.distinct('action', { tenantId: ctx.tenantId, action: { $regex: '^hrms\\.' }, ...hide }),
    AuditLog.distinct('userId', { tenantId: ctx.tenantId, action: { $regex: '^hrms\\.' }, ...hide }),
  ]);
  const names = people.length ? new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: people } }).select('name').setOptions({ withDeleted: true }).lean()).map((u) => [String(u._id), u.name])) : new Map();
  return {
    data: {
      items: rows.map((a) => ({
        id: String(a._id), action: a.action, summary: a.summary || '', userId: a.userId ? String(a.userId) : null, userName: a.userName || null,
        entity: a.entity || null, entityId: a.entityId ? String(a.entityId) : null, changes: a.changes || null, ip: a.ip || null, createdAt: a.createdAt,
      })),
      // What the filters can offer: the kinds of action and the people who have done any.
      actions: actions.sort(),
      people: people.map((id) => ({ id: String(id), name: names.get(String(id)) || 'Former employee' })).sort((a, b) => a.name.localeCompare(b.name)),
    },
    meta: pageMeta(total, paging),
  };
}
