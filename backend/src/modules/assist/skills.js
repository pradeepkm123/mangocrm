import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { AGENTS, levelFor, mangoSettings, needLevel, stepUpValid } from './mango.js';
import { logAction, recordsOf } from './governance.js';
import { pendingLeads } from './agents/crm.js';
import { compareSales } from './agents/sales.js';
import { outstanding, newInvoice, newPurchase, recordPaymentSkill, approveCredit } from './agents/finance.js';
import { absentToday } from './agents/hr.js';
import { outOfStock } from './agents/inventory.js';
import { assignTicket } from './agents/service.js';
import { delegate, delegations, followup, handback } from './agents/tasks.js';
import { purchaseRequest } from '../procure/skill.js';
import { objectivePlan, objectivesProgress, knowledgeAnswer } from '../objectives/skill.js';
import { forecastStock, forecastPayments } from '../forecast/skill.js';
import { attention, briefing } from './agents/exec.js';
import { remember, recallSkill, forget } from './agents/memory.js';

/**
 * Everything Mango can do with business data, one "skill" each, grouped by agent (CRM, sales,
 * finance, HR, inventory, service, tasks, executive, memory). A skill has:
 *
 *   level    its autonomy level (see mango.js); the company's highest level must allow it
 *   allowed  the person's own permission and plan feature for it, the same as its page
 *   args     what it takes (zod)
 *   run      levels 1–2: reads, or opens a page
 *   propose / act   levels 3–4: `propose` says what would be done and changes nothing; `act` does it,
 *            only after the person said yes (and, at level 4, typed their password again)
 *   internal  used by Mango's workflow rules (and their approvals), not offered to the AI chat
 *
 * Every action goes through the same services as its page, with the person's own permissions and
 * record scope, so Mango can never do more than the person could do themselves.
 */
export const SKILLS = [
  pendingLeads, compareSales, outstanding, newInvoice, newPurchase, recordPaymentSkill, approveCredit,
  absentToday, outOfStock, assignTicket, delegate, delegations, followup, handback, attention, briefing, remember, recallSkill, forget,
  purchaseRequest, objectivePlan, objectivesProgress, knowledgeAnswer, forecastStock, forecastPayments,
];
const byId = new Map(SKILLS.map((s) => [s.id, s]));
for (const s of SKILLS) if (!AGENTS.includes(s.agent)) throw new Error(`Skill ${s.id}: unknown agent ${s.agent}`);

export const skillById = (id) => byId.get(id);

export const runBody = z.object({
  skill: z.string().trim().min(1).max(40),
  args: z.record(z.string(), z.unknown()).default({}),
  confirm: z.boolean().optional(),
  stepUp: z.string().max(2000).optional(),
  lang: z.enum(['en', 'ta', 'hi']).default('en'),
  // What the person said or typed that asked for it: the reason in Mango's action log.
  said: z.string().max(600).optional(),
}).strict();

/** The skills this person may use now: allowed for them, and within the level the company allows for that agent and action. */
export async function mySkills(ctx, st) {
  st ||= await mangoSettings(ctx);
  return SKILLS.filter((s) => s.allowed(ctx) && s.level <= levelFor(st, s)).map((s) => ({ id: s.id, agent: s.agent, level: s.level }));
}

/** Actions the person may do on their page but Mango may not do for them here: they can ask for approval. */
export async function askSkills(ctx, st) {
  st ||= await mangoSettings(ctx);
  if (st.paused) return [];
  return SKILLS.filter((s) => s.act && !s.internal && s.allowed(ctx) && s.level > levelFor(st, s)).map((s) => ({ id: s.id, agent: s.agent, level: s.level }));
}

export async function runSkill(ctx, { skill, args, confirm, stepUp, lang, said }) {
  const s = byId.get(skill);
  // Internal skills (a plan's to-dos, a rule's follow-ups, purchase requests) run only through an
  // approval or a rule: never straight from a request, which would skip the approval.
  if (!s || s.internal) throw ApiError.notFound('Mango cannot do that');
  const base = { agent: s.agent, skill: s.id, level: s.level, reason: said };
  if (!s.allowed(ctx)) {
    await logAction(ctx, { ...base, kind: 'refused', title: s.id, error: 'no permission' });
    throw ApiError.forbidden('You do not have access to this');
  }
  const st = await mangoSettings(ctx);
  try {
    needLevel(st, s.level, s);
  } catch (err) {
    await logAction(ctx, { ...base, kind: 'refused', title: s.id, error: err.message });
    // An action above the level can still be done through an approval, unless Mango is paused.
    if (err.code === 'MANGO_LEVEL' && s.act) err.details = { canAsk: true };
    throw err;
  }
  const a = s.args.parse(args);
  const started = Date.now();
  let out;
  let kind;
  try {
    if (s.run) {
      out = await s.run(ctx, a, lang);
      kind = out.open ? 'open' : 'read';
    } else if (!confirm) {
      out = await s.propose(ctx, a, lang);
      kind = out.proposal ? 'proposal' : 'read';
    } else {
      if (s.level >= 4 && !stepUpValid(ctx, stepUp)) throw new ApiError(403, 'STEP_UP_REQUIRED', 'Type your password to confirm this.');
      out = await s.act(ctx, a, lang);
      kind = 'action';
      if (out.audit) await audit(ctx, `mango.${s.id}`, out.audit);
    }
  } catch (err) {
    // Only a failed action (or a read that broke) is worth keeping; a password still to type is not.
    if (err.code !== 'STEP_UP_REQUIRED' && !(err instanceof z.ZodError)) {
      await logAction(ctx, { ...base, kind: 'failed', title: s.id, error: err.message, ms: Date.now() - started });
    }
    throw err;
  }
  await logAction(ctx, { ...base, kind, title: out.title, records: recordsOf(out), ms: Date.now() - started });
  const { audit: _done, ...answer } = out;
  return { skill: s.id, agent: s.agent, level: s.level, ...answer };
}

export const declineBody = z.object({
  skill: z.string().trim().min(1).max(40),
  title: z.string().max(200).optional(),
  said: z.string().max(600).optional(),
}).strict();

/** The person said no to a proposal: kept in the log, nothing else happens. */
export async function declineSkill(ctx, { skill, title, said }) {
  const s = byId.get(skill);
  if (!s) throw ApiError.notFound('Mango cannot do that');
  await logAction(ctx, { agent: s.agent, skill: s.id, level: s.level, kind: 'declined', title: title || s.id, reason: said });
  return { ok: true };
}
