import { User, Notification } from '../../models/index.js';
import { contextForUser, can } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';
import { notify } from '../../services/notification.service.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import { levelFor, mangoSettings } from './mango.js';
import { followUpJob } from './agents/tasks.js';
import { summary } from './agents/exec.js';

/** Runs `fn` as that person would see it: their branch when they are held to one, else all branches. */
const asPerson = (ctx, fn) => tenantStore.run({
  tenantId: ctx.tenantId,
  branchId: ctx.branchLocked ? ctx.homeBranchId : null,
  createBranchId: ctx.homeBranchId,
  branchLocked: Boolean(ctx.branchLocked),
}, fn);

/**
 * The morning briefing (Settings → Mango AI): once a day, at the time set, everyone who manages
 * settings gets a notification with their business summary (what they themselves may see); opening
 * it shows the whole summary in Mango. Sent once per person per day.
 */
export const briefingJob = {
  name: 'mango.briefing',
  everyMs: 5 * 60_000,
  async run({ tenantId, now }) {
    const s = await mangoSettings({ tenantId });
    if (s.paused || !s.briefing.on || levelFor(s, { agent: 'exec' }) < 1) return;
    const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
    if (hhmm < s.briefing.time) return;
    const today = localDate('Asia/Kolkata', now);
    const dayStart = new Date(Date.parse(`${today}T00:00:00+05:30`));
    const users = await User.find({ tenantId, status: 'active' }).limit(500);
    for (const u of users) {
      let ctx;
      try {
        ctx = await contextForUser(u);
      } catch {
        continue;
      }
      if (!can(ctx, 'settings.manage')) continue;
      if (await Notification.exists({ tenantId, userId: u._id, type: 'mango.briefing', createdAt: { $gte: dayStart } })) continue;
      try {
        const r = await asPerson(ctx, () => summary(ctx, u.prefs?.language === 'ta' || u.prefs?.language === 'hi' ? u.prefs.language : 'en'));
        await notify(tenantId, u._id, { type: 'mango.briefing', title: 'Your morning briefing', body: r.say.slice(0, 600), link: '/?mango=briefing' });
      } catch (err) {
        logger.error({ err, tenantId: String(tenantId) }, 'mango briefing failed');
      }
    }
  },
};

/** Level 5: delegated to-dos are followed up only while the company (and its tasks agent) still allows level 5, and Mango is not paused. */
export const delegationJob = {
  name: followUpJob.name,
  everyMs: followUpJob.everyMs,
  async run(args) {
    const s = await mangoSettings({ tenantId: args.tenantId });
    if (levelFor(s, { agent: 'tasks', id: 'tasks.delegate' }) < 5) return;
    await followUpJob.run(args);
  },
};
