import { Notification } from '../models/index.js';
import { emitToUser } from '../realtime/socket.js';
import { logger } from '../utils/logger.js';

/**
 * Delivery hooks run after a notification is stored (e.g. web push to the user's devices).
 * A hook failure never affects the in-app notification.
 */
const hooks = [];
export const onNotify = (fn) => hooks.push(fn);

export async function notify(tenantId, userId, { type, title, body, link }) {
  if (!userId) return null;
  try {
    const n = await Notification.create({ tenantId, userId, type, title, body, link });
    emitToUser(userId, 'notification', n.toJSON());
    for (const h of hooks) Promise.resolve().then(() => h(n)).catch((err) => logger.warn({ err }, 'notification hook failed'));
    return n;
  } catch (err) {
    logger.error({ err }, 'notify failed');
    return null;
  }
}

export async function list(ctx, { unreadOnly } = {}) {
  const filter = { tenantId: ctx.tenantId, userId: ctx.userId };
  if (unreadOnly) filter.readAt = null;
  const [items, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(50),
    Notification.countDocuments({ tenantId: ctx.tenantId, userId: ctx.userId, readAt: null }),
  ]);
  return { items, unread };
}

export async function markRead(ctx, id) {
  const filter = { tenantId: ctx.tenantId, userId: ctx.userId, readAt: null };
  if (id) filter._id = id;
  await Notification.updateMany(filter, { $set: { readAt: new Date() } });
}
