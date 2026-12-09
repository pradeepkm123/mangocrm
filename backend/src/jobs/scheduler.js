import { Task, Lead, User } from '../models/index.js';
import { OPEN_LEAD_STAGES } from '../config/permissions.js';
import { notify } from '../services/notification.service.js';
import { localDate } from '../services/helpers.js';
import { logger } from '../utils/logger.js';
import { runWithTenant } from '../utils/tenantContext.js';
import { modules } from '../modules/index.js';

/**
 * Periodic reminder jobs. Runs in-process on an interval. For multi-instance deployments,
 * set REDIS_URL and move these to a BullMQ repeatable job so only one worker runs them
 * (see docs/DEVELOPMENT_ROADMAP.md, Phase 7).
 *
 * Each pass iterates per tenant so every query stays tenant-scoped.
 */
export async function runReminders(now = new Date()) {
  const today = localDate('Asia/Kolkata', now);
  const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const tenants = await User.distinct('tenantId', { status: 'active' }).setOptions({ crossTenant: true });
  let sent = 0;
  for (const tenantId of tenants) {
    sent += await runWithTenant(tenantId, () => remindTenant(tenantId, now, today, hhmm));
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
    // A voice message (Record & schedule) is delivered now; it plays from the to-do list.
    const voice = t.voiceFileId && String(t.createdBy?._id || t.createdBy) !== String(t.assigneeId) ? `Voice message from ${t.createdBy?.name || 'a colleague'}` : t.voiceFileId ? 'Your voice reminder' : null;
    await notify(tenantId, t.assigneeId, {
      type: t.voiceFileId ? 'task.voice' : 'task.due',
      title: voice || (t.date < today ? 'Overdue task' : 'Task due'),
      body: t.title,
      link: `/todo?date=${t.date}`,
    });
    t.remindedAt = now;
    await t.save();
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

/** Run one module job for every tenant with active users, each inside that tenant's context. */
export async function runModuleJob(job, now = new Date()) {
  const tenants = await User.distinct('tenantId', { status: 'active' }).setOptions({ crossTenant: true });
  for (const tenantId of tenants) {
    try {
      await runWithTenant(tenantId, () => job.run({ tenantId, now }));
    } catch (err) {
      logger.error({ err, job: job.name, tenantId: String(tenantId) }, 'module job failed');
    }
  }
}

let timers = [];
export function startScheduler(intervalMs = 60_000) {
  if (timers.length) return;
  timers.push(setInterval(() => runReminders().catch((err) => logger.error({ err }, 'reminder run failed')), intervalMs));
  for (const m of modules) {
    for (const job of m.jobs || []) timers.push(setInterval(() => runModuleJob(job), job.everyMs || intervalMs));
  }
  timers.forEach((t) => t.unref());
}
export function stopScheduler() {
  timers.forEach(clearInterval);
  timers = [];
}
