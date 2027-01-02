import { logger } from '../../utils/logger.js';
import { publishDue as publishPosts } from './announcements.js';
import { publishDue as publishEvents, sendReminders } from './events.js';

/** One step of the run: a failure is logged and reported (`failed: true`), and the steps after it still run. */
async function step(name, tenantId, fn) {
  try {
    return await fn();
  } catch (err) {
    logger.error({ err, step: name, tenantId: String(tenantId) }, 'HR engagement step failed');
    return { failed: true };
  }
}

/**
 * Once a minute for each company (the job scheduler holds a lease per company, and every step below claims
 * what it sends with one atomic update, so two servers never send anything twice): scheduled announcements
 * and the invitations of scheduled events go out when their time has come, and event reminders are sent.
 * The three steps do not depend on each other: one that fails does not hold back the others.
 */
export async function runEngagement({ tenantId, now = new Date() }) {
  const posts = await step('posts', tenantId, () => publishPosts(tenantId, now));
  const events = await step('events', tenantId, () => publishEvents(tenantId, now));
  const reminders = await step('reminders', tenantId, () => sendReminders(tenantId, now));
  return { posts, events, reminders };
}
