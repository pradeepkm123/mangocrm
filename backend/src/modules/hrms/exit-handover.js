import { Lead, Customer, Task, User } from '../../models/index.js';
import { OPEN_LEAD_STAGES } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { parsePaging, pageMeta } from '../../utils/query.js';
import { branchLocked } from '../../utils/tenantContext.js';
import { notify } from '../../services/notification.service.js';
import { userHasPermission } from '../../services/access.service.js';
import { unprocessable } from './refuse.js';
import { OPEN_STATUSES, LIMITS, statusLabel } from './exit-catalog.js';
import { findCase, auditFirst, recordEvent, refreshHr, sid } from './exit-common.js';
import { holdings } from './exit-clearance.js';

/**
 * The work handover of a leaver (docs/HRMS_PLAN.md H4, brief 6.2): what they still hold in the CRM and the to-do
 * list, and a REAL action that gives it to a colleague. HR and the Super Admin run it (hrms.manage) although HR does not
 * hold the CRM permissions: the handover is an HR process, and every step is audited by ids and counts only.
 *  - What counts: the open leads assigned to the person, the customers they own, their open to-dos.
 *  - The target must be an active employee of the company: never a partner login, never the leaver, never a person
 *    of another company, never a disabled account. Someone held to their own branch (a branch-scoped HR role) gives work only to an
 *    active colleague of that branch; and the new holder must be able to HOLD the thing: a lead needs a colleague who can see leads,
 *    a customer one who can see customers, a to-do any active employee (422 otherwise, saying which).
 *  - One atomic update filtered on the company AND the current holder, so an id that has moved on since the page
 *    was opened cannot pull someone else's record along.
 *  - The new holder gets ONE notification per kind ("12 leads were assigned to you") that does not say why. The
 *    leaver and everyone else are told nothing.
 */

const KINDS = {
  leads: {
    Model: Lead, holder: 'assigneeId', open: { stage: { $in: OPEN_LEAD_STAGES } }, sort: { followUp: 1, _id: 1 },
    type: 'lead.assigned', link: '/leads', noun: (n) => `${n} lead${n === 1 ? '' : 's'}`,
    row: (x) => ({
      id: sid(x), name: `#${x.leadNo} ${[x.firstName, x.lastName].filter(Boolean).join(' ')}`.trim(), detail: x.company || null, status: x.stage, dueDate: x.followUp || null,
    }),
  },
  customers: {
    Model: Customer, holder: 'ownerId', open: {}, sort: { name: 1, _id: 1 },
    type: 'customer.assigned', link: '/customers', noun: (n) => `${n} customer${n === 1 ? '' : 's'}`,
    row: (x) => ({ id: sid(x), name: x.name, detail: x.company || x.city || null, status: null, dueDate: null }),
  },
  tasks: {
    Model: Task, holder: 'assigneeId', open: { done: false }, sort: { date: 1, _id: 1 },
    type: 'task.assigned', link: '/todo', noun: (n) => `${n} to-do${n === 1 ? '' : 's'}`,
    row: (x) => ({ id: sid(x), name: x.title, detail: x.type || null, status: x.priority || null, dueDate: x.date || null }),
  },
};

/** Someone held to their own branch may hand over only what their branch shows; everyone else works across branches (a handover must not depend on the branch being viewed). */
const scope = () => ({ allBranches: !branchLocked() });

/** What the person holds (counts over the whole company) and a page of rows of one kind. */
export async function handover(ctx, id, { kind = 'leads', page, limit } = {}) {
  const r = await findCase(ctx, id);
  await auditFirst(ctx, 'hrms.exit.view', { entityId: r._id, summary: `Handover of ${r.caseNo} was opened` });
  const def = KINDS[kind];
  const counts = await countsOf(ctx, r);
  const filter = { tenantId: ctx.tenantId, [def.holder]: r.userId, ...def.open };
  const paging = parsePaging({ page, limit }, { maxLimit: LIMITS.handoverPage, defaultLimit: LIMITS.handoverPage });
  const [rows, visible] = await Promise.all([
    def.Model.find(filter).setOptions(scope()).sort(def.sort).skip(paging.skip).limit(paging.limit).lean(),
    def.Model.countDocuments(filter).setOptions(scope()),
  ]);
  return {
    data: {
      case: { id: sid(r), caseNo: r.caseNo, status: r.status },
      kind, counts,
      // A person held to their branch sees only their branch's share of the rows; the counts above are always the whole company's.
      visible, rows: rows.map(def.row),
      canReassign: r.status === 'approved',
    },
    meta: pageMeta(visible, paging),
  };
}

/** What the person still holds, as the page shows it. */
async function countsOf(ctx, r) {
  const counts = (await holdings(ctx, [r.userId])).get(String(r.userId));
  return { ...counts, total: counts.leads + counts.customers + counts.tasks };
}

/** The CRM permission a colleague needs to hold a record of each kind (a to-do needs none: any active employee has a to-do list). */
const HOLD_PERMISSION = { leads: 'leads.view', customers: 'customers.view' };

/**
 * The colleague who takes over: an active employee of this company, never a partner login and never the leaver; for someone held to their
 * own branch, of that branch; and able to hold the kind of record (the CRM permission of leads or customers).
 */
async function assertTarget(ctx, r, toUserId, kind) {
  if (String(toUserId) === String(r.userId)) throw ApiError.badRequest('Choose a colleague: the work cannot be given back to the person who is leaving');
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: toUserId, tradePartnerId: null, status: 'active' }).select('name branchId').lean();
  if (!u) throw ApiError.badRequest('Choose an active employee of your company to take over');
  if (ctx.branchLocked && String(u.branchId || '') !== String(ctx.homeBranchId || '')) {
    throw unprocessable('toUserId', 'You work within your own branch: choose an active colleague of your branch to take over.');
  }
  const need = HOLD_PERMISSION[kind];
  if (need && !(await userHasPermission(ctx.tenantId, u._id, need))) {
    throw unprocessable('toUserId', `${u.name} cannot see ${kind}, so they cannot take them over. Choose a colleague who works with ${kind}.`);
  }
  return u;
}

/**
 * Gives leads, customers or to-dos of the leaver to a colleague: chosen ids (up to 200) or all of that kind.
 * Returns how many moved.
 */
export async function reassign(ctx, id, { kind, ids, all, toUserId }) {
  const r = await findCase(ctx, id);
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: the handover can no longer be changed.`);
  // Records are moved only for a resignation the Super Admin has approved: a case that one person recorded (or two agreed) must not be a way to strip someone of their leads, customers and to-dos.
  if (r.status !== 'approved') throw ApiError.conflict('Work is handed over once the Super Admin has approved the resignation. Until then the list shows what the person holds.');
  const def = KINDS[kind];
  const target = await assertTarget(ctx, r, toUserId, kind);
  // The holder in the filter is the leaver: an id that has since been given to someone else matches nothing.
  const filter = { tenantId: ctx.tenantId, [def.holder]: r.userId, ...def.open, ...(all === true ? {} : { _id: { $in: [...new Set(ids)] } }) };
  const found = await def.Model.find(filter).setOptions(scope()).select('_id').limit(LIMITS.reassignIds).lean();
  const update = kind === 'tasks'
    ? { $set: { [def.holder]: target._id }, $push: { history: { at: new Date(), by: ctx.userId, byName: ctx.userName, what: 'Given to someone else' } } }
    : { $set: { [def.holder]: target._id } };
  const res = await def.Model.updateMany(filter, update).setOptions(scope());
  const moved = res.modifiedCount || 0;
  const asked = all === true ? null : new Set(ids).size;
  // A request that moved nothing (every id was stale) changes nothing, so it writes nothing and tells nobody.
  if (!moved) return { case: { id: sid(r), caseNo: r.caseNo }, kind, moved: 0, asked, counts: await countsOf(ctx, r) };
  await notify(ctx.tenantId, target._id, { type: def.type, title: `${def.noun(moved)} ${moved === 1 ? 'was' : 'were'} assigned to you`, link: def.link });
  await recordEvent(ctx, r, 'handover_reassigned', {
    summary: `${def.noun(moved)} given to a colleague${asked !== null && asked !== moved ? ` (${asked} asked for)` : ''}`,
    details: { kind, moved, toUserId: sid(target) },
    // Ids and counts only: never a name, a company or a note.
    changes: { kind, moved, asked, toUserId: sid(target), ids: found.slice(0, LIMITS.reassignIds).map(sid) },
  });
  await refreshHr(ctx, { leaver: r.userId });
  return { case: { id: sid(r), caseNo: r.caseNo }, kind, moved, asked, counts: await countsOf(ctx, r) };
}
