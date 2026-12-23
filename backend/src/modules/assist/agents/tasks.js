import { z } from 'zod';
import { Task, User } from '../../../models/index.js';
import { can } from '../../../middleware/auth.js';
import { ApiError } from '../../../utils/errors.js';
import { localDate, branchPeopleIds } from '../../../services/helpers.js';
import { create as createTask } from '../../../services/task.service.js';
import { notify } from '../../../services/notification.service.js';
import { MangoDelegation } from '../models.js';
import { mangoSettings } from '../mango.js';
import { t, names, plural, shortDate } from './common.js';

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const FILLER = new Set(['the', 'my', 'our', 'all', 'to', 'team', 'teams', 'staff', 'people', 'members', 'member', 'guys', 'everyone', 'in', 'of', 'department', 'dept', 'whole', 'entire', 'each', 'every', 'and']);
const singular = (w) => w.replace(/(ies)$/, 'y').replace(/([^s])s$/, '$1');

/** Active people the person may hand to-dos to (the viewed branch's people while one is open), without themselves. */
async function people(ctx) {
  const inBranch = await branchPeopleIds(ctx);
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', ...(inBranch ? { _id: { $in: inBranch } } : {}) })
    .populate({ path: 'roleId', select: 'key name' })
    .select('name roleId')
    .lean();
  return users.filter((u) => String(u._id) !== String(ctx.userId)).map((u) => ({ id: String(u._id), name: u.name, role: u.roleId?.name || '', roleKey: u.roleId?.key || '' }));
}

/**
 * Who "the sales team", "technicians", "Ravi and Priya" or "everyone" is: a role (its name or key holds
 * every word said), else people whose names were said. Returns { people, by }.
 */
export async function resolvePeople(ctx, said) {
  const all = await people(ctx);
  const text = String(said).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const words = text.split(/\s+/).filter(Boolean);
  if (words.some((w) => ['everyone', 'everybody'].includes(w)) || /\b(all|whole|entire) (staff|team|company|people)\b/.test(text)) return { people: all, by: 'everyone' };
  const core = words.filter((w) => !FILLER.has(w)).map(singular);
  if (core.length) {
    const roleText = (p) => `${p.role} ${p.roleKey.replace(/_/g, ' ')}`.toLowerCase();
    const byRole = all.filter((p) => core.every((w) => roleText(p).split(/\s+/).some((r) => singular(r).startsWith(w))));
    if (byRole.length) return { people: byRole, by: [...new Set(byRole.map((p) => p.role))].join(' and ') };
  }
  const byName = all.filter((p) => {
    const parts = p.name.toLowerCase().split(/\s+/);
    return words.some((w) => w.length >= 3 && parts.some((n) => n === w || (w.length >= 4 && n.startsWith(w))));
  });
  return { people: byName, by: byName.length ? 'name' : null };
}

/** Tasks agent: one to-do for each person in a team (level 3), followed up when the company allows level 5. */
export const delegate = {
  id: 'tasks.delegate',
  agent: 'tasks',
  level: 3,
  allowed: (ctx) => can(ctx, 'tasks.create') && can(ctx, 'tasks.assign'),
  args: z.object({
    title: z.string().trim().min(2).max(300),
    to: z.string().trim().max(120).optional(),
    userIds: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).min(1).max(100).optional(),
    date: ymd.optional(),
    time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  }).strict().refine((a) => a.to || a.userIds, { message: 'Say who should do it', path: ['to'] }),
  async propose(ctx, a, lang) {
    const today = localDate();
    const date = a.date || today;
    if (date < today) throw ApiError.badRequest('Pick today or a later day');
    let list;
    let by;
    if (a.userIds) {
      const all = await people(ctx);
      list = all.filter((p) => a.userIds.includes(p.id));
      by = 'name';
    } else ({ people: list, by } = await resolvePeople(ctx, a.to));
    if (!list.length) {
      return { title: 'Delegate a to-do', empty: true, say: t(lang, { en: () => `I couldn't tell who "${a.to}" is. Say a role, like sales staff or technicians, or people's names.`, ta: () => `"${a.to}" யார் என்று புரியவில்லை. பங்கு அல்லது பெயர்களைச் சொல்லுங்கள்.`, hi: () => `"${a.to}" कौन हैं, समझ नहीं आया। कोई भूमिका या नाम बताइए।` }) };
    }
    const settings = await mangoSettings(ctx);
    const followUp = settings.maxLevel >= 5;
    const when = date === today ? 'today' : shortDate(date);
    return {
      title: 'Delegate a to-do',
      say: t(lang, {
        en: () => `Give "${a.title}" to ${plural(list.length, 'person', 'people')}${by && by !== 'name' ? ` (${by})` : ''}: ${names(list.map((p) => p.name))}, due ${when}?${followUp ? " I'll tell you when they're all done, or which are late." : ''}`,
        ta: () => `"${a.title}" என்பதை ${list.length} பேருக்கு கொடுக்கவா: ${names(list.map((p) => p.name))}?`,
        hi: () => `"${a.title}" ${list.length} लोगों को दूँ: ${names(list.map((p) => p.name))}?`,
      }),
      stats: [
        { label: 'To-do', value: a.title },
        { label: 'For', value: plural(list.length, 'person', 'people'), note: by && by !== 'name' ? by : undefined },
        { label: 'Due', value: when === 'today' ? 'Today' : when, note: a.time || undefined },
        { label: 'Follow-up', value: followUp ? 'Mango tells you' : 'Off', note: followUp ? undefined : 'Needs level 5 in Settings → Mango AI' },
      ],
      rows: list.slice(0, 12).map((p) => ({ title: p.name, sub: p.role || undefined })),
      proposal: { action: 'Create the to-dos', needs: 'confirm', args: { title: a.title, userIds: list.map((p) => p.id), date, ...(a.time ? { time: a.time } : {}) } },
    };
  },
  async act(ctx, a, lang) {
    if (!a.userIds) throw ApiError.badRequest('Say who should do it');
    const all = await people(ctx);
    const list = all.filter((p) => a.userIds.includes(p.id));
    if (list.length !== a.userIds.length) throw ApiError.badRequest('Someone in the list can no longer be given to-dos');
    const date = a.date || localDate();
    const type = /follow/i.test(a.title) ? 'Follow-up' : /\bcall\b/i.test(a.title) ? 'Call' : /meet/i.test(a.title) ? 'Meeting' : 'Task';
    const tasks = [];
    for (const p of list) tasks.push(await createTask(ctx, { title: a.title, date, time: a.time, type, priority: 'Normal', assigneeId: p.id, description: `Given by ${ctx.userName} with Mango` }));
    const { maxLevel } = await mangoSettings(ctx);
    const d = await MangoDelegation.create({
      tenantId: ctx.tenantId, title: a.title, date, time: a.time, createdBy: ctx.userId,
      taskIds: tasks.map((x) => x._id), people: list.map((p) => ({ id: p.id, name: p.name })), followUp: maxLevel >= 5,
    });
    return {
      title: 'To-dos created',
      done: true,
      say: t(lang, { en: () => `Done. ${plural(list.length, 'person has', 'people have')} the to-do "${a.title}", and each was told.`, ta: () => `முடிந்தது. ${list.length} பேருக்கு "${a.title}" கொடுக்கப்பட்டது.`, hi: () => `हो गया। ${list.length} लोगों को "${a.title}" दे दिया गया।` }),
      stats: [{ label: 'To-do', value: a.title }, { label: 'People', value: String(list.length) }, { label: 'Due', value: shortDate(date) }],
      more: { label: 'Open To-do', to: `/todo?date=${date}` },
      audit: { entity: 'MangoDelegation', entityId: d._id, summary: `Mango gave "${a.title}" to ${list.length} people` },
    };
  },
};

/** How the to-dos the person handed out with Mango are going (level 1). */
export const delegations = {
  id: 'tasks.delegations',
  agent: 'tasks',
  level: 1,
  allowed: (ctx) => can(ctx, 'tasks.view'),
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    const list = await MangoDelegation.find({ tenantId: ctx.tenantId, createdBy: ctx.userId }).sort({ createdAt: -1 }).limit(10).lean();
    if (!list.length) return { title: 'Delegated to-dos', empty: true, say: t(lang, { en: () => "You haven't handed out any to-dos with me yet.", ta: () => 'நீங்கள் இன்னும் என் மூலம் எந்த வேலையும் கொடுக்கவில்லை.', hi: () => 'आपने अभी तक मेरे ज़रिए कोई काम नहीं दिया है।' }) };
    const tasks = await Task.find({ tenantId: ctx.tenantId, _id: { $in: list.flatMap((d) => d.taskIds) } }).setOptions({ withDeleted: true }).select('done deletedAt assigneeId').lean();
    const byId = new Map(tasks.map((x) => [String(x._id), x]));
    const today = localDate();
    const rows = list.map((d) => {
      const mine = d.taskIds.map((id) => byId.get(String(id))).filter(Boolean);
      const done = mine.filter((x) => x.done || x.deletedAt).length;
      const late = d.date < today && done < mine.length;
      return { title: d.title, sub: `${done} of ${mine.length} done · due ${shortDate(d.date)}`, right: done === mine.length ? 'Done' : late ? 'Late' : 'Open', tone: done === mine.length ? 'ok' : late ? 'bad' : undefined, to: `/todo?date=${d.date}`, done, total: mine.length, late };
    });
    const open = rows.filter((r) => r.done < r.total);
    const late = rows.filter((r) => r.late);
    return {
      title: 'Delegated to-dos',
      say: t(lang, {
        en: () => (open.length ? `${plural(open.length, 'delegated to-do is', 'delegated to-dos are')} still open${late.length ? `, ${late.length} past the due date` : ''}.` : 'Everything you delegated is done.'),
        ta: () => (open.length ? `${open.length} வேலைகள் இன்னும் முடியவில்லை.` : 'நீங்கள் கொடுத்த எல்லா வேலைகளும் முடிந்தன.'),
        hi: () => (open.length ? `${open.length} दिए गए काम अभी बाकी हैं।` : 'आपके दिए सभी काम पूरे हो गए।'),
      }),
      rows: rows.map(({ done: _d, total: _t, late: _l, ...r }) => r),
    };
  },
};

/**
 * Level 5, every 15 minutes: delegations with follow-up on. When every to-do is done (or removed), the
 * person who handed them out is told and the delegation closes; the day after the due date, they are
 * told once which are still open. After 30 days a delegation closes quietly.
 */
export const followUpJob = {
  name: 'mango.delegations',
  everyMs: 15 * 60_000,
  async run({ tenantId, now }) {
    const today = localDate('Asia/Kolkata', now);
    const list = await MangoDelegation.find({ tenantId, closedAt: null, followUp: true }).limit(200);
    for (const d of list) {
      const tasks = await Task.find({ tenantId, _id: { $in: d.taskIds } }).setOptions({ withDeleted: true }).select('done deletedAt assigneeId').lean();
      const open = tasks.filter((x) => !x.done && !x.deletedAt);
      const nameOf = new Map(d.people.map((p) => [String(p.id), p.name]));
      if (!open.length) {
        await notify(tenantId, d.createdBy, { type: 'mango.delegation', title: `All done: ${d.title}`, body: `${plural(tasks.length, 'person', 'people')} finished it.`, link: `/todo?date=${d.date}` });
        d.closedAt = now;
      } else if (d.date < today && !d.escalatedAt) {
        await notify(tenantId, d.createdBy, { type: 'mango.delegation', title: `Not done yet: ${d.title}`, body: `${open.length} of ${tasks.length} still open: ${names(open.map((x) => nameOf.get(String(x.assigneeId)) || 'someone'))}.`, link: `/todo?date=${d.date}` });
        d.escalatedAt = now;
      } else if (now - d.createdAt > 30 * 864e5) d.closedAt = now;
      if (d.isModified()) await d.save();
    }
  },
};
