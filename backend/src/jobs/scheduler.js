import { Task, Lead, User } from '../models/index.js';
import { OPEN_LEAD_STAGES } from '../config/permissions.js';
import { notify } from '../services/notification.service.js';
import { localDate } from '../services/helpers.js';
import { logger } from '../utils/logger.js';
import { runWithTenant } from '../utils/tenantContext.js';
import { modules } from '../modules/index.js';
import { withLease, leaseFor } from './lease.js';
import { emitEvent, dispatchJob } from './events.js';

/** Jobs of the platform itself (not of a module). */
const CORE_JOBS = [dispatchJob];

/**
 * Periodic jobs, run in-process on an interval. Each run of a job for one company holds a lease
 * (`jobs/lease.js`), so with several servers, or a run slower than its interval, a job never runs
 * twice at once for the same company. Redis + BullMQ can take over when MangoFlo runs on several
 * servers (docs/MANGOFLO_INTELLIGENCE_PLAN.md, phase 9).
 *
 * Each pass iterates per tenant so every query stays tenant-scoped.
 */
export async function runReminders(now = new Date()) {
  const today = localDate('Asia/Kolkata', now);
  const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const tenants = await User.distinct('tenantId', { status: 'active' }).setOptions({ crossTenant: true });
  let sent = 0;
  for (const tenantId of tenants) {
    const r = await withLease(`core.reminders:${tenantId}`, leaseFor(60_000), () => runWithTenant(tenantId, () => remindTenant(tenantId, now, today, hhmm)));
    sent += r.ran ? r.result : 0;
  }
  return sent;
}

async function remindTenant(tenantId, now, today, hhmm) {
  let sent = 0;
  // Tasks due now (time reached today) or overdue, not yet reminded.
  const tasks = await Task.find({
    tenantId,
    done: false,
    remindedAt: null,
    $or: [{ date: { $lt: today } }, { date: today, time: { $lte: hhmm } }, { date: today, time: null }],
  }).limit(500).populate({ path: 'createdBy', select: 'name' });
  for (const t of tasks) {
    // Claimed before the reminder goes out: a to-do is reminded once, even if two runs overlap.
    const claimed = await Task.updateOne({ tenantId, _id: t._id, remindedAt: null }, { $set: { remindedAt: now } });
    if (!claimed.modifiedCount) continue;
    // A voice message (Record & schedule) is delivered now; it plays from the to-do list.
    const voice = t.voiceFileId && String(t.createdBy?._id || t.createdBy) !== String(t.assigneeId) ? `Voice message from ${t.createdBy?.name || 'a colleague'}` : t.voiceFileId ? 'Your voice reminder' : null;
    await notify(tenantId, t.assigneeId, {
      type: t.voiceFileId ? 'task.voice' : 'task.due',
      title: voice || (t.date < today ? 'Overdue task' : 'Task due'),
      body: t.title,
      link: `/todo?date=${t.date}`,
    });
    emitEvent(t.date < today ? 'task.overdue' : 'task.due', { tenantId }, { taskId: String(t._id), assigneeId: String(t.assigneeId), key: `task.reminded:${t._id}:${t.date}` });
    sent++;
  }
  // Lead follow-ups due today: one digest per assignee per day.
  const due = await Lead.aggregate([
    { $match: { tenantId, deletedAt: null, stage: { $in: OPEN_LEAD_STAGES }, followUp: today, assigneeId: { $ne: null } } },
    { $group: { _id: '$assigneeId', n: { $sum: 1 } } },
  ]);
  for (const d of due) {
    const key = `fu:${today}`;
    const u = await User.findOneAndUpdate({ tenantId, _id: d._id, 'prefs.lastDigest': { $ne: key } }, { $set: { 'prefs.lastDigest': key } });
    if (u) {
      await notify(tenantId, d._id, { type: 'lead.followup', title: `${d.n} lead follow-up${d.n === 1 ? '' : 's'} today`, link: '/leads?due=today' });
      sent++;
    }
  }
  return sent;
}

/**
 * Run one module job for every tenant with active users, each inside that tenant's context and
 * under that job's lease for the tenant. A job with `global: true` runs once, not per tenant.
 */
export async function runModuleJob(job, now = new Date()) {
  if (job.global) {
    try {
      await withLease(`${job.name}:global`, leaseFor(job.everyMs), () => job.run({ now }));
    } catch (err) {
      logger.error({ err, job: job.name }, 'global job failed');
    }
    return;
  }
  const tenants = await User.distinct('tenantId', { status: 'active' }).setOptions({ crossTenant: true });
  for (const tenantId of tenants) {
    try {
      await withLease(`${job.name}:${tenantId}`, leaseFor(job.everyMs), () => runWithTenant(tenantId, () => job.run({ tenantId, now })));
    } catch (err) {
      logger.error({ err, job: job.name, tenantId: String(tenantId) }, 'module job failed');
    }
  }
}

let timers = [];
export function startScheduler(intervalMs = 60_000) {
  if (timers.length) return;
  timers.push(setInterval(() => runReminders().catch((err) => logger.error({ err }, 'reminder run failed')), intervalMs));
  for (const job of [...CORE_JOBS, ...modules.flatMap((m) => m.jobs || [])]) {
    timers.push(setInterval(() => runModuleJob(job), job.everyMs || intervalMs));
  }
  timers.forEach((t) => t.unref());
}
export function stopScheduler() {
  timers.forEach(clearInterval);
  timers = [];
}
