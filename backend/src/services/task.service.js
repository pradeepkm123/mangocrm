import { Task, Lead, Customer, Service } from '../models/index.js';
import { OPEN_LEAD_STAGES } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { can, hasFeature, scopeFilter, assertId } from '../middleware/auth.js';
import { findScoped, assertTenantUser, localDate, branchPeopleIds } from './helpers.js';
import { currentBranchId } from '../utils/tenantContext.js';
import { audit } from './audit.service.js';
import { notify } from './notification.service.js';
import { emitToTenant } from '../realtime/socket.js';
import { emitEvent } from '../jobs/events.js';
import { assertFiles, linkFiles } from './files.service.js';

const SCOPE = ['assigneeId', 'createdBy'];
const REL = { lead: Lead, customer: Customer, service: Service };

async function resolveRelated(ctx, related) {
  if (!related) return null;
  const M = REL[related.kind];
  const d = await M.findOne({ tenantId: ctx.tenantId, _id: assertId(related.id) });
  if (!d) throw ApiError.badRequest('Linked record not found');
  const label = related.kind === 'lead' ? `Lead #${d.leadNo} ${d.firstName}` : related.kind === 'service' ? `Ticket #${d.ticketNo}` : d.name;
  return { kind: related.kind, id: d._id, label };
}

/**
 * Whose list: `userId` 'me' = the caller's own to-dos (assigned to them); a person's id = that
 * person's (needs tasks.assign, otherwise ignored); nothing = every to-do the caller's role scope
 * shows (assigned to or created by them, their team, or everyone).
 */
function listOwner(ctx, userId) {
  if (userId === 'me') return ctx.userId;
  return userId && can(ctx, 'tasks.assign') ? assertId(userId) : null;
}

/**
 * While the Super Admin views one branch: the to-dos of that branch, i.e. assigned to one of its
 * people or linked to one of its leads, customers or service tickets. {} otherwise. `match` is the
 * list's own filter, used to look up only the records its to-dos are linked to.
 */
export async function branchTaskFilter(ctx, match) {
  const people = await branchPeopleIds(ctx);
  if (!people) return {};
  const b = currentBranchId();
  const linked = await Task.distinct('related.id', { ...match, tenantId: ctx.tenantId, deletedAt: null, 'related.id': { $ne: null } });
  const ofBranch = linked.length
    ? (await Promise.all(Object.values(REL).map((M) => M.find({ tenantId: ctx.tenantId, _id: { $in: linked }, branchId: b }).select('_id').lean()))).flat().map((d) => d._id)
    : [];
  return { $or: [{ assigneeId: { $in: people } }, { 'related.id': { $in: ofBranch } }] };
}

/**
 * Day view: tasks for the date + lead follow-ups due that date. Viewing today, both also carry what
 * is overdue: open tasks from earlier days (the To-do page lists them under "Overdue") and leads
 * whose follow-up date has passed. Leads come with their interest and the assignee's name, only
 * with leads.view and the plan's leads feature, and within the caller's lead scope; on one
 * person's list (see listOwner) they are the leads assigned to that person.
 */
export async function day(ctx, { date, userId }) {
  const today = localDate();
  const d = date || today;
  const owner = listOwner(ctx, userId);
  const who = owner ? { assigneeId: owner } : scopeFilter(ctx, SCOPE);
  const dateFilter = d === today ? { $or: [{ date: d }, { date: { $lt: d }, done: false }] } : { date: d };
  const leadScope = scopeFilter(ctx, ['assigneeId', 'ownerId']);
  const ofBranch = await branchTaskFilter(ctx, { $and: [who, dateFilter] });
  const [items, leads] = await Promise.all([
    // $and: the scope, the date filter and the branch are $or clauses; spreading them would drop one.
    Task.find({ tenantId: ctx.tenantId, $and: [who, dateFilter, ofBranch] }).sort({ done: 1, time: 1, createdAt: 1 }).populate([{ path: 'assigneeId', select: 'name' }, { path: 'createdBy', select: 'name' }]),
    can(ctx, 'leads.view') && hasFeature(ctx, 'leads')
      ? Lead.find({ tenantId: ctx.tenantId, $and: [leadScope, owner ? { assigneeId: owner } : {}], stage: { $in: OPEN_LEAD_STAGES }, followUp: d === today ? { $lte: d } : d })
        .sort({ followUp: 1 }).limit(100).select('leadNo title firstName lastName phone stage followUp priority company interest assigneeId')
        .populate({ path: 'assigneeId', select: 'name' })
      : [],
  ]);
  return { date: d, today, items, leads };
}

/** Per-day counts for the date strip (same `userId` rule as the day view). */
export async function days(ctx, { from, to, userId }) {
  const owner = listOwner(ctx, userId);
  const base = { tenantId: ctx.tenantId, deletedAt: null, ...(owner ? { assigneeId: owner } : scopeFilter(ctx, SCOPE)), date: { $gte: from, $lte: to } };
  const ofBranch = await branchTaskFilter(ctx, base);
  const match = ofBranch.$or ? { ...base, $and: [ofBranch] } : base;
  const rows = await Task.aggregate([{ $match: match }, { $group: { _id: '$date', n: { $sum: 1 }, open: { $sum: { $cond: ['$done', 0, 1] } } } }]);
  return Object.fromEntries(rows.map((r) => [r._id, { n: r.n, open: r.open }]));
}

/** A voice message must be a recording the caller uploaded for a to-do (purpose task.voice). */
async function voiceFile(ctx, id) {
  if (!id) return null;
  const [f] = await assertFiles(ctx, [id], { purpose: 'task.voice' });
  if (!f.mime.startsWith('audio/')) throw ApiError.badRequest('A voice message must be an audio recording');
  return f._id;
}

/** Is date + time still ahead (IST)? A voice message for later is delivered by the reminder job, not at once. */
const isLater = (date, time) => {
  const now = new Date();
  const today = localDate('Asia/Kolkata', now);
  const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  return date > today || (date === today && !!time && time > hhmm);
};

export async function create(ctx, input) {
  const assigneeId = input.assigneeId || ctx.userId;
  if (String(assigneeId) !== String(ctx.userId)) {
    if (!can(ctx, 'tasks.assign')) throw ApiError.forbidden('You can only create tasks for yourself');
    await assertTenantUser(ctx, assigneeId, 'Assignee');
  }
  const voiceFileId = await voiceFile(ctx, input.voiceFileId);
  const t = await Task.create({ ...input, voiceFileId, voiceSeconds: voiceFileId ? input.voiceSeconds : undefined, related: await resolveRelated(ctx, input.related), assigneeId, createdBy: ctx.userId, tenantId: ctx.tenantId });
  if (voiceFileId) await linkFiles(ctx, [voiceFileId], { kind: 'task', id: t._id });
  const forOther = String(assigneeId) !== String(ctx.userId);
  if (forOther && !(voiceFileId && isLater(t.date, t.time))) {
    await notify(ctx.tenantId, assigneeId, { type: voiceFileId ? 'task.voice' : 'task.assigned', title: voiceFileId ? `Voice message from ${ctx.userName}` : 'New task for you', body: t.title, link: `/todo?date=${t.date}` });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'task' });
  return t;
}

const addInterval = (ymd, rec) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (rec === 'daily') d.setUTCDate(d.getUTCDate() + 1);
  if (rec === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  if (rec === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
};

export async function update(ctx, id, data) {
  const t = await findScoped(Task, ctx, id, SCOPE);
  if (data.assigneeId && String(data.assigneeId) !== String(t.assigneeId)) {
    if (!can(ctx, 'tasks.assign')) throw ApiError.forbidden();
    await assertTenantUser(ctx, data.assigneeId, 'Assignee');
  }
  if ('related' in data) data.related = await resolveRelated(ctx, data.related);
  // The recording of a voice message is fixed once sent; it can only be removed.
  if (data.voiceFileId) delete data.voiceFileId;
  if (data.voiceFileId === null) data.voiceSeconds = undefined;
  if (data.date && data.date !== t.date) data.remindedAt = null;
  const completing = data.done === true && !t.done;
  if (data.done !== undefined) data.doneAt = data.done ? new Date() : null;
  // Recurring tasks: completing one schedules the next occurrence (created first, so a failure
  // cannot leave the task marked done with no follow-up).
  if (completing && t.recurrence !== 'none') {
    await Task.create({
      tenantId: ctx.tenantId, title: t.title, description: t.description, date: addInterval(t.date, t.recurrence), time: t.time,
      priority: t.priority, type: t.type, assigneeId: t.assigneeId, createdBy: t.createdBy, recurrence: t.recurrence,
      ...(t.related?.kind ? { related: { kind: t.related.kind, id: t.related.id, label: t.related.label } } : {}),
    });
  }
  Object.assign(t, data);
  await t.save();
  if (completing) {
    await audit(ctx, 'task.complete', { entity: 'Task', entityId: t._id, summary: `Completed task "${t.title}"` });
    emitEvent('task.completed', ctx, { taskId: String(t._id) });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'task' });
  return t;
}

export async function remove(ctx, id) {
  const t = await findScoped(Task, ctx, id, SCOPE);
  t.deletedAt = new Date(); t.deletedBy = ctx.userId;
  await t.save();
  emitToTenant(ctx.tenantId, 'changed', { entity: 'task' });
}
