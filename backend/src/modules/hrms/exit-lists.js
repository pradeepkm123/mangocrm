import { parsePaging, pageMeta } from '../../utils/query.js';
import { peopleNamed, ymdIST } from './common.js';
import { Resignation, ExitInterview } from './exit-models.js';
import { STATUSES, INTERVIEW_STATUSES } from './exit-catalog.js';
import { selfFilter, today, addDays, sid } from './exit-common.js';
import { narrowByPerson, clearanceFor } from './exit-clearance.js';
import { employeesOf, listItem } from './exit.js';

/**
 * The lists across cases that are not the case list: the notice tracking (who is serving notice, whose last day is
 * today, whose has passed) and the exit interviews. Both are computed when read, for HR and the Super Admin only,
 * and never hold the case of the person asking (selfFilter). Nothing typed about a case is in a row.
 */

/** The cases of the company the caller may see, narrowed by a search word and a branch. */
async function scopeOf(ctx, { q, branchId }) {
  const base = { tenantId: ctx.tenantId, ...selfFilter(ctx) };
  const narrowed = await narrowByPerson(ctx, { q, branchId });
  return narrowed ? { ...base, $and: [narrowed] } : base;
}

/**
 * Notice tracking: one row per case with its dates, the notice days, how many are left and the state
 * (serving, last day today, overdue; or completed or withdrawn when asked for). By default only the open cases.
 * Overdue is a last working day that has passed on a case that is not completed. The counts are of the same cases.
 */
export async function noticeList(ctx, { state, q, branchId, endingWithin, page, limit }) {
  const t = today();
  const scoped = await scopeOf(ctx, { q, branchId });
  const byState = {
    serving: { open: true, lastDay: { $gt: t } },
    last_day: { open: true, lastDay: t },
    overdue: { open: true, lastDay: { $lt: t } },
    completed: { status: 'completed' },
    withdrawn: { status: 'withdrawn' },
  };
  const filter = { ...scoped, ...(state ? byState[state] : { open: true }) };
  if (endingWithin !== undefined) filter.lastDay = { ...(typeof filter.lastDay === 'object' ? filter.lastDay : {}), $gte: t, $lte: addDays(t, endingWithin) };
  const paging = parsePaging({ page, limit });
  const [cases, total, serving, lastDay, overdue] = await Promise.all([
    Resignation.find(filter).sort({ lastDay: 1, createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    Resignation.countDocuments(filter),
    Resignation.countDocuments({ ...scoped, ...byState.serving }),
    Resignation.countDocuments({ ...scoped, ...byState.last_day }),
    Resignation.countDocuments({ ...scoped, ...byState.overdue }),
  ]);
  const [emps, clearance, names] = await Promise.all([
    employeesOf(ctx, cases), clearanceFor(ctx, cases), peopleNamed(ctx.tenantId, cases.map((c) => c.recordedBy)),
  ]);
  return {
    data: {
      items: cases.map((c) => listItem(c, emps.get(String(c.userId)), clearance.get(String(c._id)), t, (id) => names.get(String(id)) || null)),
      counts: { serving, lastDay, overdue, open: serving + lastDay + overdue },
      today: t,
    },
    meta: pageMeta(total, paging),
  };
}

/** The exit interviews: who, when it is (or was) held and by whom, and the status. The words are not in the list. */
export async function interviewList(ctx, { status, q, page, limit }) {
  const t = today();
  const scoped = await scopeOf(ctx, { q });
  const cases = await Resignation.find(scoped).select('_id caseNo userId status lastDay').lean();
  const byCase = new Map(cases.map((c) => [String(c._id), c]));
  const filter = { tenantId: ctx.tenantId, resignationId: { $in: cases.map((c) => c._id) }, ...(status ? { status } : {}) };
  const paging = parsePaging({ page, limit });
  const [rows, total, counts] = await Promise.all([
    ExitInterview.find(filter).sort({ scheduledFor: 1, createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    ExitInterview.countDocuments(filter),
    ExitInterview.aggregate([{ $match: { tenantId: ctx.tenantId, resignationId: { $in: cases.map((c) => c._id) } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const emps = await employeesOf(ctx, rows.map((iv) => byCase.get(String(iv.resignationId))).filter(Boolean));
  const who = await peopleNamed(ctx.tenantId, rows.map((iv) => iv.conductedBy));
  return {
    data: {
      items: rows.map((iv) => {
        const c = byCase.get(String(iv.resignationId));
        return {
          id: sid(iv), caseId: sid(c), caseNo: c.caseNo, caseStatus: c.status, lastWorkingDay: c.lastDay, employee: emps.get(String(c.userId)) || null,
          status: iv.status, scheduledFor: iv.scheduledFor || null, conductedOn: iv.conductedOn || null, conductedBy: iv.conductedBy ? who.get(String(iv.conductedBy)) || null : null,
          dueToday: iv.status === 'scheduled' && iv.scheduledFor ? ymdIST(iv.scheduledFor) === t : false,
        };
      }),
      counts: Object.fromEntries(INTERVIEW_STATUSES.map((s) => [s, counts.find((x) => x._id === s)?.n || 0])),
      statuses: INTERVIEW_STATUSES,
      caseStatuses: STATUSES.map((s) => s.key),
    },
    meta: pageMeta(total, paging),
  };
}
