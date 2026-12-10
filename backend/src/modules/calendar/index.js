import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import env from '../../config/env.js';
import { User, Task, Lead } from '../../models/index.js';
import { OPEN_LEAD_STAGES } from '../../config/permissions.js';
import { contextForUser, can, hasFeature, requirePerm as P } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import * as tasks from '../../services/task.service.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { sign, sha256, randomToken } from '../../utils/crypto.js';
import { ApiError, ok } from '../../utils/errors.js';
import { parseReminder } from '../notes/reminder-parser.js';
import { buildCalendar } from './ics.js';

/**
 * Personal links for Google Calendar and Siri / Google Assistant (Profile → Google Calendar · Siri).
 * - GET /hook/:token/calendar.ics  the person's to-dos, reminders and lead follow-ups as an iCalendar feed.
 * - GET /hook/:token/remind?text=  "tomorrow 10 am call Kumar" → a reminder, answered in plain text
 *   for Siri to read out.
 * The token is HMAC(ENCRYPTION_KEY, user id + nonce). Only the nonce and the token's SHA-256 are
 * stored; "Reset my links" changes the nonce, so both old links stop working at once. A link acts
 * as its owner with the owner's current permissions (tasks.view for the feed, tasks.create for the
 * hook), and stops when the account is disabled or the organization is suspended.
 */
export const HOOK_LIMIT = 10; // reminders a minute per link
export const FEED_LIMIT = 30; // feed downloads a minute per link

const tokenOf = (userId, nonce) => sign(`links:${userId}:${nonce}`);

async function links(ctx, { rotate = false } = {}) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).select('+feedNonce +feedTokenHash');
  let nonce = u.feedNonce;
  if (!nonce || rotate) nonce = randomToken(18);
  const token = tokenOf(u._id, nonce);
  // Also repairs the stored hash if the server key changed since the link was made.
  if (nonce !== u.feedNonce || u.feedTokenHash !== sha256(token)) {
    await User.updateOne({ tenantId: ctx.tenantId, _id: u._id }, { $set: { feedNonce: nonce, feedTokenHash: sha256(token) } });
  }
  if (rotate) await audit(ctx, 'user.links_reset', { entity: 'User', entityId: u._id, summary: `${ctx.userName} reset their calendar and Siri links` });
  return {
    calendarPath: `/api/v1/hook/${token}/calendar.ics`,
    remindPath: `/api/v1/hook/${token}/remind?text=`,
    sayUrl: `${env.APP_URL.replace(/\/+$/, '')}/?say=1`,
    canRemind: can(ctx, 'tasks.create'),
  };
}

const text = (res, status, msg) => res.status(status).type('text/plain; charset=utf-8').send(msg);

/** Finds the link's owner and runs the request as them, inside their tenant. Answers in plain text. */
async function linkAuth(req, res, next) {
  try {
    const token = String(req.params.token || '');
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return text(res, 401, 'This link is not valid. Open your profile in the CRM to get your link.');
    const user = await User.findOne({ feedTokenHash: sha256(token) }).setOptions({ crossTenant: true });
    if (!user) return text(res, 401, 'This link no longer works. Open your profile in the CRM to get the new link.');
    const ctx = await contextForUser(user);
    req.ctx = { ...ctx, ip: req.ip, link: true, branchId: ctx.branchLocked ? ctx.homeBranchId : null };
    tenantStore.run({ tenantId: ctx.tenantId, branchId: req.ctx.branchId, createBranchId: ctx.homeBranchId, branchLocked: Boolean(ctx.branchLocked) }, () => next());
  } catch (e) {
    text(res, e.status || 401, e.status ? e.message : 'This link cannot be used right now.');
  }
}

const limiter = (limit, what) => rateLimit({
  windowMs: 60_000,
  limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `link:${sha256(String(req.params.token || '')).slice(0, 24)}`,
  handler: (_req, res) => text(res, 429, `Too many ${what} in a minute. Wait a moment and try again.`),
});
// Per address as well, so random tokens cannot be tried quickly.
const perIp = rateLimit({ windowMs: 60_000, limit: env.isTest ? 10000 : 120, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => ipKeyGenerator(req.ip), handler: (_req, res) => text(res, 429, 'Too many requests. Wait a minute.') });

const spoken = (date, time) => {
  const today = localDate();
  const d = new Date(`${date}T12:00:00Z`);
  const day = date === today ? 'today' : date === new Date(Date.parse(`${today}T00:00:00Z`) + 864e5).toISOString().slice(0, 10) ? 'tomorrow'
    : d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  if (!time) return day;
  const [h, m] = time.split(':').map(Number);
  return `${day} at ${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

async function remind(req, res) {
  const ctx = req.ctx;
  if (!can(ctx, 'tasks.create')) return text(res, 403, 'Your account cannot add reminders. Ask your administrator.');
  const said = String(req.query.text || '').trim().slice(0, 500);
  if (!said) return text(res, 400, 'Say the reminder after the link, for example: tomorrow 10 am call Kumar.');
  const parsed = parseReminder(said);
  if (parsed.error) return text(res, 400, parsed.error);
  const t = await tasks.create(ctx, { title: parsed.title.slice(0, 300), date: parsed.date, time: parsed.time || undefined, type: 'Task', priority: 'Normal' });
  return text(res, 201, `Reminder set: ${t.title}, ${spoken(t.date, t.time)}.`);
}

async function feed(req, res) {
  const ctx = req.ctx;
  if (!can(ctx, 'tasks.view')) return text(res, 403, 'Your account has no to-do list. Ask your administrator.');
  const today = localDate();
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 864e5).toISOString().slice(0, 10);
  const to = new Date(Date.parse(`${today}T00:00:00Z`) + 366 * 864e5).toISOString().slice(0, 10);
  const app = env.APP_URL.replace(/\/+$/, '');
  const [items, leads] = await Promise.all([
    Task.find({ tenantId: ctx.tenantId, assigneeId: ctx.userId, date: { $gte: from, $lte: to } }).sort({ date: 1, time: 1 }).limit(1500),
    can(ctx, 'leads.view') && hasFeature(ctx, 'leads')
      ? Lead.find({ tenantId: ctx.tenantId, assigneeId: ctx.userId, stage: { $in: OPEN_LEAD_STAGES }, followUp: { $gte: from, $lte: to } }).setOptions({ allBranches: true }).sort({ followUp: 1 }).limit(500).select('leadNo firstName lastName company phone stage followUp')
      : [],
  ]);
  const events = [
    ...items.map((t) => ({
      uid: `task-${t._id}@crm`, title: t.voiceFileId ? `🎙 ${t.title}` : t.title, date: t.date, time: t.time, done: t.done,
      description: [t.description, t.voiceFileId ? 'Voice message — play it in the to-do list.' : null, t.related?.label].filter(Boolean).join('\n'),
      url: `${app}/todo?date=${t.date}`,
    })),
    ...leads.map((l) => ({
      uid: `lead-${l._id}-${l.followUp}@crm`, title: `Follow up: ${[l.firstName, l.lastName].filter(Boolean).join(' ')}${l.company ? ` (${l.company})` : ''}`, date: l.followUp,
      description: [`Lead #${l.leadNo} · ${l.stage}`, l.phone].filter(Boolean).join('\n'), url: `${app}/leads/${l._id}`,
    })),
  ];
  res.set('Cache-Control', 'private, max-age=300');
  res.set('Content-Disposition', 'inline; filename="reminders.ics"');
  return res.status(200).type('text/calendar; charset=utf-8').send(buildCalendar({ name: `${ctx.userName} · ${ctx.tenantName}`, events }));
}

const safe = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { text(res, e instanceof ApiError ? e.status : 500, e instanceof ApiError ? e.message : 'Something went wrong. Try again.'); }
};

export default {
  key: 'calendar',
  publicRoutes(r) {
    r.get('/hook/:token/remind', perIp, limiter(HOOK_LIMIT, 'reminders'), linkAuth, safe(remind));
    r.get('/hook/:token/calendar.ics', perIp, limiter(FEED_LIMIT, 'calendar downloads'), linkAuth, safe(feed));
  },
  routes(r) {
    r.get('/calendar/links', P('tasks.view'), async (req, res) => ok(res, await links(req.ctx)));
    r.post('/calendar/links/reset', P('tasks.view'), async (req, res) => ok(res, await links(req.ctx, { rotate: true })));
  },
};
