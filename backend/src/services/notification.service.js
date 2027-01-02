import { Notification } from '../models/index.js';
import { emitToUser } from '../realtime/socket.js';
import { logger } from '../utils/logger.js';
import { judge, logRefusals, hiddenTypesFor, hiddenLinksFor, recipientsWithPerm } from './notification-guard.js';
import { openableIds } from './openable.js';
import { can, hasFeature } from '../middleware/auth.js';
import { loadSettings } from '../modules/whatsapp/config.js';
import { threadScope, visibleNumbers } from '../modules/whatsapp/common.js';
import { WaThread } from '../modules/whatsapp/model.js';

export { recipientsWithPerm } from './notification-guard.js';

/**
 * Delivery hooks run after a notification is stored (e.g. web push to the user's devices and phones). They are only
 * ever called for a notification the guard let through, with the stored notification (tenantId, userId, type, title,
 * body, link). A hook failure never affects the in-app notification.
 */
const hooks = [];
export const onNotify = (fn) => hooks.push(fn);

/**
 * Hooks for the end of a login's right to be told (its account switched off or removed): they forget that login's
 * devices. Called as fn(tenantId, userId). The sign-out of one browser is the browser's own call (/push/unsubscribe).
 */
const endedHooks = [];
export const onLoginEnded = (fn) => endedHooks.push(fn);
export function loginEnded(tenantId, userId) {
  for (const h of endedHooks) Promise.resolve().then(() => h(tenantId, userId)).catch((err) => logger.warn({ err }, 'login-ended hook failed'));
}

/** How many rows of one notice are written at the same time. */
const WRITE_BATCH = 25;

/**
 * Sends one notice to each of `userIds` that it may reach (services/notification-guard.js decides, once, from the database, at this
 * moment), and returns the stored notifications. A login that may not be told gets no row, no live event, no web push, no phone push.
 *
 * The notice is { type, title, body?, link?, priority? } and, to narrow who it may reach further than its type does:
 *   needs        a permission (or a list, any one) the login must hold now. Use the one you picked the people by. It replaces the type's
 *                own list (an empty one means "the type's own"), and the HR module's rule (notification-rules.js `hr`) always holds as well.
 *   branchId     the branch of the record (a list when it touches several, such as both ends of a stock transfer): a login whose role is
 *                held to another branch is not told.
 *   ownerId      whose record it is (a person, or a list of people such as a ticket's technician, helper and creator): a login whose role
 *                covers only its own or its team's records is told only if it covers one of them.
 * `type` must be an entry of services/notification-rules.js (which says which kind of login it is for, and what it needs).
 */
export async function notifyMany(tenantId, userIds, notice) {
  try {
    const { type, title, body, priority } = notice || {};
    const decisions = await judge(tenantId, userIds, notice);
    logRefusals(type, decisions);
    const people = [...decisions].filter(([, d]) => d.ok);
    const stored = [];
    // A few rows at a time: a company-wide notice is one round trip per row otherwise, and the database may be far away.
    for (let i = 0; i < people.length; i += WRITE_BATCH) {
      const rows = await Promise.all(people.slice(i, i + WRITE_BATCH).map(async ([id, d]) => {
        try {
          const n = await Notification.create({ tenantId, userId: id, type, title, body, link: d.link, ...(priority ? { priority } : {}) });
          emitToUser(id, 'notification', n.toJSON());
          for (const h of hooks) Promise.resolve().then(() => h(n)).catch((err) => logger.warn({ err }, 'notification hook failed'));
          return n;
        } catch (err) {
          logger.error({ err }, 'notify failed');
          return null;
        }
      }));
      stored.push(...rows.filter(Boolean));
    }
    return stored;
  } catch (err) {
    logger.error({ err }, 'notify failed');
    return [];
  }
}

/** One notice to one login: the stored notification, or null when the guard refused it (or nothing could be stored). */
export async function notify(tenantId, userId, notice) {
  if (!userId) return null;
  return (await notifyMany(tenantId, [userId], notice))[0] || null;
}

/** A notice to everyone who holds `perm` right now (in the record's branch, when `branchId` is given), except `exclude`. */
export async function notifyPerm(ctx, perm, notice, { exclude = [], branchId = null, limit = 0 } = {}) {
  const people = await recipientsWithPerm(ctx, perm, { exclude, branchId, limit });
  return notifyMany(ctx.tenantId, people.map((u) => u._id), { ...notice, needs: notice.needs ?? perm, ...(branchId ? { branchId } : {}) });
}

/** The links of a notice that are one record's own page. */
const RECORD_PAGES = [
  ['service', /^\/services\/([a-f0-9]{24})(?=$|[?#])/],
  ['lead', /^\/leads\/([a-f0-9]{24})(?=$|[?#])/],
  ['customer', /^\/customers\/([a-f0-9]{24})(?=$|[?#])/],
  ['warranty', /^\/warranty\/([a-f0-9]{24})(?=$|[?#])/],
  ['doc', /^\/billing\/([a-f0-9]{24})(?=$|[?#])/],
  ['purchase', /^\/billing\/purchases\/([a-f0-9]{24})(?=$|[?#])/],
  ['project', /^\/projects\/([a-f0-9]{24})(?=$|[?#])/],
  ['chat', /^\/whatsapp\?t=([a-f0-9]{24})(?=$|&|#)/],
];

/** The chats this login can open now: one given to someone else since, or on a number closed to them, is not. */
async function openChats(ctx, ids) {
  if (!can(ctx, 'whatsapp.view') || !hasFeature(ctx, 'whatsapp')) return new Set();
  const [settings, numbers] = await Promise.all([loadSettings(ctx), visibleNumbers(ctx)]);
  const rows = await WaThread.find({ ...threadScope(ctx, numbers, settings.chatVisibility), _id: { $in: ids } }).select('_id').lean();
  return new Set(rows.map((r) => String(r._id)));
}

/**
 * A stored notice can point at a record that has since moved out of this login's reach (a ticket given to another
 * crew): its text stays and the link goes, as when a notice is sent.
 */
async function dropClosedLinks(ctx, items) {
  const closed = new Set();
  for (const [kind, page] of RECORD_PAGES) {
    const linked = items.map((n) => [n, page.exec(n.link || '')?.[1]]).filter(([, id]) => id);
    if (!linked.length) continue;
    const ids = linked.map(([, id]) => id);
    const open = kind === 'chat' ? await openChats(ctx, ids) : await openableIds(ctx, kind, ids);
    for (const [n, id] of linked) if (!open.has(id)) closed.add(n);
  }
  return items.map((n) => (closed.has(n) ? { ...n.toJSON(), link: undefined } : n));
}

/** The bell list and its count for the signed-in login alone; what its role no longer lets it read is left out of both. */
export async function list(ctx, { unreadOnly } = {}) {
  const hidden = hiddenTypesFor(ctx);
  const closed = hiddenLinksFor(ctx);
  const filter = { tenantId: ctx.tenantId, userId: ctx.userId, ...(hidden.length ? { type: { $nin: hidden } } : {}), ...(closed ? { link: { $not: closed } } : {}) };
  const [items, unread] = await Promise.all([
    Notification.find(unreadOnly ? { ...filter, readAt: null } : filter).sort({ createdAt: -1 }).limit(50),
    Notification.countDocuments({ ...filter, readAt: null }),
  ]);
  return { items: await dropClosedLinks(ctx, items), unread };
}

export async function markRead(ctx, id) {
  const filter = { tenantId: ctx.tenantId, userId: ctx.userId, readAt: null };
  if (id) filter._id = id;
  await Notification.updateMany(filter, { $set: { readAt: new Date() } });
}
