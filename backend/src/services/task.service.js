import { Task, Lead, Customer, Service } from '../models/index.js';
import { OPEN_LEAD_STAGES } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { can, scopeFilter, assertId } from '../middleware/auth.js';
import { findScoped, assertTenantUser, localDate } from './helpers.js';
import { audit } from './audit.service.js';
import { notify } from './notification.service.js';
import { emitToTenant } from '../realtime/socket.js';
import { emitEvent } from '../jobs/events.js';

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

/** Day view: tasks for the date + lead follow-ups due that date (and overdue when viewing today). */
export async function day(ctx, { date, userId }) {
  const today = localDate();
  const d = date || today;
  let who = scopeFilter(ctx, SCOPE);
  if (userId && can(ctx, 'tasks.assign')) who = { assigneeId: assertId(userId) };
  const dateFilter = d === today ? { $or: [{ date: d }, { date: { $lt: d }, done: false }] } : { date: d };
  const [items, leads] = await Promise.all([
    Task.find({ tenantId: ctx.tenantId, ...who, ...dateFilter }).sort({ done: 1, time: 1, createdAt: 1 }).populate({ path: 'assigneeId', select: 'name' }),
    can(ctx, 'leads.view')
      ? Lead.find({ tenantId: ctx.tenantId, ...scopeFilter(ctx, ['assigneeId', 'ownerId']), stage: { $in: OPEN_LEAD_STAGES }, followUp: d === today ? { $lte: d } : d })
        .sort({ followUp: 1 }).limit(100).select('leadNo firstName lastName phone stage followUp priority company')
      : [],
  ]);
  return { date: d, today, items, leads };
}

/** Per-day counts for the date strip. */
export async function days(ctx, { from, to }) {
  const match = { tenantId: ctx.tenantId, deletedAt: null, ...scopeFilter(ctx, SCOPE), date: { $gte: from, $lte: to } };
  const rows = await Task.aggregate([{ $match: match }, { $group: { _id: '$date', n: { $sum: 1 }, open: { $sum: { $cond: ['$done', 0, 1] } } } }]);
  return Object.fromEntries(rows.map((r) => [r._id, { n: r.n, open: r.open }]));
}

export async function create(ctx, input) {
  const assigneeId = input.assigneeId || ctx.userId;
  if (String(assigneeId) !== String(ctx.userId)) {
    if (!can(ctx, 'tasks.assign')) throw ApiError.forbidden('You can only create tasks for yourself');
    await assertTenantUser(ctx, assigneeId, 'Assignee');
  }
  const t = await Task.create({ ...input, related: await resolveRelated(ctx, input.related), assigneeId, createdBy: ctx.userId, tenantId: ctx.tenantId });
  if (String(assigneeId) !== String(ctx.userId)) await notify(ctx.tenantId, assigneeId, { type: 'task.assigned', title: 'New task for you', body: t.title, link: `/todo?date=${t.date}` });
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
