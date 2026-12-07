import { Notification } from '../models/index.js';
import { emitToUser } from '../realtime/socket.js';
import { logger } from '../utils/logger.js';

export async function notify(tenantId, userId, { type, title, body, link }) {
  if (!userId) return null;
  try {
    const n = await Notification.create({ tenantId, userId, type, title, body, link });
    emitToUser(userId, 'notification', n.toJSON());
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
