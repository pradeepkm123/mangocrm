import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { User } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { create as createTask } from '../../services/task.service.js';
import { localDate } from '../../services/helpers.js';
import { t, plural, inr, shortDate } from '../assist/agents/common.js';
import { Objective } from './models.js';
import { askKnowledge } from './knowledge.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const todo = z.object({
  title: z.string().trim().min(2).max(300),
  date: fields.ymd,
  assigneeId: objectId,
  type: z.enum(['Task', 'Call', 'Meeting', 'Follow-up']).default('Task'),
  related: z.object({ kind: z.enum(['lead', 'customer', 'service']), id: objectId }).nullable().optional(),
  why: z.string().trim().max(200).optional(),
}).strict();

async function namesOf(ctx, items) {
  const ids = [...new Set(items.flatMap((i) => i.todos.map((x) => x.assigneeId)))];
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

/**
 * A plan for an objective: its to-dos, created only when a person approves (never offered in chat;
 * filed by "Plan it" on an objective and by the Target at risk rule). Approving creates exactly the
 * listed to-dos, as the approver, through the usual to-do rules (who may give to whom).
 */
export const objectivePlan = {
  id: 'objective.plan',
  agent: 'tasks',
  level: 3,
  internal: true,
  allowed: (ctx) => can(ctx, 'tasks.create') && can(ctx, 'tasks.assign'),
  args: z.object({ items: z.array(z.object({ objectiveId: objectId, todos: z.array(todo).min(1).max(8) }).strict()).min(1).max(5) }).strict(),
  async propose(ctx, a, lang) {
    const objs = await Objective.find({ tenantId: ctx.tenantId, _id: { $in: a.items.map((i) => i.objectiveId) } }).select('title').lean();
    const title = new Map(objs.map((o) => [String(o._id), o.title]));
    const who = await namesOf(ctx, a.items);
    const all = a.items.flatMap((i) => i.todos.map((x) => ({ ...x, objective: title.get(i.objectiveId) || 'the objective' })));
    const lines = all.map((x) => `• ${x.title} — ${who.get(x.assigneeId) || 'someone'}, by ${shortDate(x.date)}`);
    const name = a.items.length === 1 ? `“${title.get(a.items[0].objectiveId) || 'the objective'}”` : `${a.items.length} objectives`;
    return {
      title: `Plan for ${name}: ${plural(all.length, 'to-do')}`,
      say: t(lang, {
        en: () => `Give these to-dos?\n${lines.join('\n')}`.slice(0, 1000),
        ta: () => `${all.length} பணிகளை வழங்கவா?\n${lines.join('\n')}`.slice(0, 1000),
        hi: () => `ये ${all.length} काम सौंप दूँ?\n${lines.join('\n')}`.slice(0, 1000),
      }),
      stats: [{ label: 'To-dos', value: String(all.length) }, { label: 'People', value: String(new Set(all.map((x) => x.assigneeId)).size) }],
      rows: all.map((x) => ({ title: x.title, sub: `${who.get(x.assigneeId) || 'Someone'} · by ${shortDate(x.date)}${x.why ? ` · ${x.why}` : ''}` })),
      records: a.items.map((i) => ({ entity: 'Objective', id: i.objectiveId, label: title.get(i.objectiveId) || 'Objective' })),
      proposal: { action: 'Give the to-dos', needs: 'confirm', args: a },
    };
  },
  async act(ctx, a, lang) {
    const objs = await Objective.find({ tenantId: ctx.tenantId, _id: { $in: a.items.map((i) => i.objectiveId) }, status: 'active' }).select('title to').lean();
    const live = new Map(objs.map((o) => [String(o._id), o]));
    const today = localDate();
    const made = [];
    for (const i of a.items) {
      const o = live.get(i.objectiveId);
      if (!o) continue; // closed or removed since: its to-dos are not given
      for (const x of i.todos) {
        const task = await createTask(ctx, {
          title: x.title, date: x.date < today ? today : x.date, type: x.type, priority: 'Normal', assigneeId: x.assigneeId,
          related: x.related || null, description: `Plan for “${o.title}” (Mango drafted it; ${ctx.userName} approved).${x.why ? ` ${x.why}.` : ''}`,
        });
        made.push(task);
      }
    }
    if (!made.length) throw ApiError.conflict('The objective was closed or removed, so no to-dos were given');
    return {
      title: 'Plan given out',
      done: true,
      taskIds: made.map((x) => x._id),
      say: t(lang, { en: () => `Done. ${plural(made.length, 'to-do')} given out.`, ta: () => `முடிந்தது. ${made.length} பணிகள் வழங்கப்பட்டன.`, hi: () => `हो गया। ${made.length} काम सौंपे गए।` }),
      stats: [{ label: 'To-dos', value: String(made.length) }],
      more: { label: 'Open to-dos', to: '/todo' },
      audit: { entity: 'Objective', entityId: a.items[0].objectiveId, summary: `Gave out ${plural(made.length, 'to-do')} for the plan` },
    };
  },
};

const STATE = { reached: 'Reached', missed: 'Missed', at_risk: 'At risk', on_track: 'On track', not_started: 'Not started' };
const fig = (p, v) => (p.money ? inr(v) : String(v));

/** "How are we doing on our targets?": the objectives the person may see, with live progress. */
export const objectivesProgress = {
  id: 'objectives.progress',
  agent: 'exec',
  level: 1,
  allowed: () => true,
  args: z.object({}).strict(),
  async run(ctx, _a, lang) {
    const { list } = await import('./service.js');
    const objs = await list(ctx, { status: 'active' });
    if (!objs.length) return { title: 'Objectives', empty: true, say: t(lang, { en: () => 'No objectives are set right now.', ta: () => 'இப்போது இலக்குகள் எதுவும் இல்லை.', hi: () => 'अभी कोई लक्ष्य तय नहीं है।' }) };
    const risk = objs.filter((o) => o.progress.state === 'at_risk');
    return {
      title: 'Objectives',
      say: t(lang, {
        en: () => `${plural(objs.length, 'objective')}${risk.length ? `; ${risk.length} at risk: ${risk.map((o) => o.title).join(', ')}` : '; none at risk'}. ${objs.map((o) => `${o.title}: ${fig(o.progress, o.progress.actual)} of ${fig(o.progress, o.target)} (${o.progress.pct}%), ${o.progress.daysLeft} days left.`).join(' ')}`,
        ta: () => `${objs.length} இலக்குகள்; ${risk.length} ஆபத்தில்.`,
        hi: () => `${objs.length} लक्ष्य; ${risk.length} जोखिम में।`,
      }),
      stats: [{ label: 'Objectives', value: String(objs.length) }, { label: 'At risk', value: String(risk.length), tone: risk.length ? 'bad' : 'ok' }],
      rows: objs.map((o) => ({ title: o.title, sub: `${fig(o.progress, o.progress.actual)} of ${fig(o.progress, o.target)} · ${o.progress.pct}% with ${o.progress.timePct}% of the time gone · ${STATE[o.progress.state]}`, tone: o.progress.state === 'at_risk' || o.progress.state === 'missed' ? 'bad' : o.progress.state === 'reached' ? 'ok' : undefined, to: `/mango?tab=targets&id=${o.id}` })),
      more: { label: 'Open objectives', to: '/mango?tab=targets' },
    };
  },
};

/** Answers from the company's own documents; every answer names its document and version. */
export const knowledgeAnswer = {
  id: 'knowledge.answer',
  agent: 'memory',
  level: 1,
  allowed: () => true,
  args: z.object({ question: z.string().trim().min(2).max(300) }).strict(),
  async run(ctx, a, lang) {
    const r = await askKnowledge(ctx, a.question);
    if (!r.answer) {
      return { title: 'Company documents', empty: true, say: t(lang, { en: () => 'None of the company’s documents answers that. Ask your administrator, or add a document in Mango → Knowledge.', ta: () => 'நிறுவன ஆவணங்களில் இதற்குப் பதில் இல்லை.', hi: () => 'कंपनी के किसी दस्तावेज़ में इसका जवाब नहीं है।' }) };
    }
    const src = r.answer.source;
    return {
      title: `From “${src.title}”`,
      say: t(lang, { en: () => `${r.answer.text} (Source: “${src.title}”, version ${src.version}.)`, ta: () => `${r.answer.text} (ஆதாரம்: “${src.title}”, பதிப்பு ${src.version}.)`, hi: () => `${r.answer.text} (स्रोत: “${src.title}”, संस्करण ${src.version}.)` }),
      rows: [r.answer, ...r.more].map((x) => ({ title: x.source.title, sub: `${x.text.slice(0, 160)}${x.text.length > 160 ? '…' : ''} · version ${x.source.version}`, to: `/mango?tab=knowledge&id=${x.source.id}` })),
      sources: [r.answer, ...r.more].map((x) => ({ id: x.source.id, title: x.source.title, version: x.source.version })),
      more: { label: 'Open the document', to: `/mango?tab=knowledge&id=${src.id}` },
    };
  },
};

