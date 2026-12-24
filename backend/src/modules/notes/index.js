import { z } from 'zod';
import { Note } from './model.js';
import { parseReminder } from './reminder-parser.js';
import { seed, seedPeople } from './seed.js';
import { can, assertId, inScope } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { assertTenantUser, localDate } from '../../services/helpers.js';
import { notify } from '../../services/notification.service.js';
import { emitToUser } from '../../realtime/socket.js';
import { ApiError, ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';

/**
 * Personal notes (per day, pinned, searchable, checklists, optional reminder time) shown on the
 * To-do page, plus the reminder parser behind "Speak a reminder".
 * - Everyone has their own notes.
 * - Users who can assign to-dos (tasks.assign: "send voice messages, notes & to-dos to other staff")
 *   can write notes for people they manage and read those people's notes, limited by role scope
 *   (team leaders: their team; managers: everyone). The author of a note can hand it to someone
 *   else under the same rule.
 */
const { str, ymd, optId } = fields;
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM');
const noteBody = z.object({
  title: str(200).optional().default(''),
  body: z.string().max(20000).optional().default(''),
  day: ymd.optional(),
  time: hhmm.nullish(),
  pinned: z.boolean().optional(),
  userId: optId.optional(),
});
const noteUpdate = z.object({ title: str(200).optional(), body: z.string().max(20000).optional(), day: ymd.optional(), time: hhmm.nullish(), pinned: z.boolean().optional(), userId: fields.id.optional() });
const listQuery = z.object({ day: ymd.optional(), q: str(100).optional(), user: z.string().max(30).optional() });

/** May ctx manage (read / write notes for) this user? */
function canManage(ctx, userId) {
  if (String(userId) === String(ctx.userId)) return true;
  if (!can(ctx, 'tasks.assign')) return false;
  if (ctx.scope === 'own') return false;
  return inScope(ctx, userId);
}

/** A note is visible to its owner, its author, and managers of its owner. */
async function findNote(ctx, id) {
  const n = await Note.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).populate({ path: 'userId', select: 'name' }).populate({ path: 'createdBy', select: 'name' });
  if (!n) throw ApiError.notFound('Note not found');
  const owner = n.userId?._id || n.userId;
  const author = n.createdBy?._id || n.createdBy;
  if (!(String(author) === String(ctx.userId) || canManage(ctx, owner))) throw ApiError.notFound('Note not found');
  return n;
}

async function list(ctx, { day, q, user = 'me' }) {
  const filter = { tenantId: ctx.tenantId };
  if (user === 'me') filter.userId = ctx.userId;
  else if (user === 'sent') { filter.createdBy = ctx.userId; filter.userId = { $ne: ctx.userId }; }
  else {
    const target = assertId(user);
    if (!canManage(ctx, target)) throw ApiError.forbidden('You can only see notes of people you manage');
    filter.userId = target;
  }
  if (day) filter.day = day;
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: rx }, { body: rx }];
  }
  const items = await Note.find(filter).sort({ pinned: -1, day: -1, updatedAt: -1 }).limit(300).populate({ path: 'userId', select: 'name' }).populate({ path: 'createdBy', select: 'name' });
  return { items, today: localDate() };
}

const tellOwner = (ctx, userId, n) => notify(ctx.tenantId, userId, { type: 'note.new', title: `New note from ${ctx.userName}`, body: n.title || n.body.slice(0, 80), link: `/todo?date=${n.day}` });

async function create(ctx, input) {
  const userId = input.userId || ctx.userId;
  if (!canManage(ctx, userId)) throw ApiError.forbidden('You can only write notes for yourself or people you manage');
  if (String(userId) !== String(ctx.userId)) await assertTenantUser(ctx, userId, 'Person');
  if (!input.title?.trim() && !input.body?.trim()) throw ApiError.badRequest('Write something first');
  const n = await Note.create({ tenantId: ctx.tenantId, userId, createdBy: ctx.userId, day: input.day || localDate(), time: input.time || null, title: input.title || '', body: input.body || '', pinned: Boolean(input.pinned) });
  if (String(userId) !== String(ctx.userId)) await tellOwner(ctx, userId, n);
  emitToUser(userId, 'changed', { entity: 'notes' });
  return findNote(ctx, n._id);
}

async function update(ctx, id, data) {
  const n = await findNote(ctx, id);
  const owner = String(n.userId?._id || n.userId);
  const author = String(n.createdBy?._id || n.createdBy);
  const { userId, ...rest } = data;
  let moved = null;
  if (userId && String(userId) !== owner) {
    // Handing a note to someone else: only its author, and only to people they may write notes for.
    if (author !== String(ctx.userId)) throw ApiError.forbidden('Only the person who wrote this note can give it to someone else');
    if (!canManage(ctx, userId)) throw ApiError.forbidden('You can only give notes to yourself or people you manage');
    await assertTenantUser(ctx, userId, 'Person');
    moved = assertId(userId);
  }
  // Editors send the whole note on every autosave: re-arm the reminder only when its day or time really moved.
  const when = (('day' in rest) && rest.day !== n.day) || (('time' in rest) && (rest.time || null) !== (n.time || null));
  Object.assign(n, rest);
  if (when) n.remindedAt = null;
  if (moved) n.userId = moved;
  await n.save();
  if (moved && String(moved) !== String(ctx.userId)) await tellOwner(ctx, moved, n);
  emitToUser(owner, 'changed', { entity: 'notes' });
  if (moved) emitToUser(moved, 'changed', { entity: 'notes' });
  return findNote(ctx, n._id);
}

async function remove(ctx, id) {
  const n = await findNote(ctx, id);
  n.deletedAt = new Date(); n.deletedBy = ctx.userId;
  await n.save();
  emitToUser(n.userId?._id || n.userId, 'changed', { entity: 'notes' });
}

/** Notes with a reminder time: notify the owner once the day and time are reached (IST). */
export async function remindNotes({ tenantId, now = new Date() }) {
  const today = localDate('Asia/Kolkata', now);
  const at = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const due = await Note.find({ tenantId, remindedAt: null, time: { $ne: null }, $or: [{ day: { $lt: today } }, { day: today, time: { $lte: at } }] }).limit(500);
  let sent = 0;
  for (const n of due) {
    // Claimed first: a note is reminded once, even if two runs overlap.
    const claimed = await Note.updateOne({ tenantId, _id: n._id, remindedAt: null }, { $set: { remindedAt: now } });
    if (!claimed.modifiedCount) continue;
    await notify(tenantId, n.userId, { type: 'note.reminder', title: n.title || 'Note reminder', body: (n.body || '').split('\n')[0].slice(0, 120), link: `/todo?date=${n.day}` });
    sent++;
  }
  return sent;
}

export default {
  key: 'notes',
  routes(r) {
    r.get('/notes', validate({ query: listQuery }), async (req, res) => ok(res, await list(req.ctx, req.valid.query)));
    r.post('/notes', validate({ body: noteBody }), async (req, res) => ok(res, await create(req.ctx, req.body), undefined, 201));
    r.get('/notes/:id', async (req, res) => ok(res, await findNote(req.ctx, req.params.id)));
    r.patch('/notes/:id', validate({ body: noteUpdate }), async (req, res) => ok(res, await update(req.ctx, req.params.id, req.body)));
    r.delete('/notes/:id', async (req, res) => { await remove(req.ctx, req.params.id); res.status(204).end(); });
    r.post('/reminders/parse', validate({ body: z.object({ text: z.string().min(1).max(500) }) }), (req, res) => {
      const parsed = parseReminder(req.body.text);
      if (parsed.error) throw ApiError.badRequest(parsed.error);
      return ok(res, parsed);
    });
  },
  jobs: [{ name: 'note-reminders', everyMs: 60_000, run: remindNotes }],
  seedPeople,
  seed,
};
