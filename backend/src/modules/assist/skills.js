import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { mangoSettings, stepUpValid } from './mango.js';
import { pendingLeads } from './agents/crm.js';
import { compareSales } from './agents/sales.js';
import { outstanding, newInvoice, newPurchase, recordPaymentSkill, approveCredit } from './agents/finance.js';
import { absentToday } from './agents/hr.js';
import { outOfStock } from './agents/inventory.js';
import { assignTicket } from './agents/service.js';
import { delegate, delegations } from './agents/tasks.js';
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
 *
 * Every action goes through the same services as its page, with the person's own permissions and
 * record scope, so Mango can never do more than the person could do themselves.
 */
export const SKILLS = [
  pendingLeads, compareSales, outstanding, newInvoice, newPurchase, recordPaymentSkill, approveCredit,
  absentToday, outOfStock, assignTicket, delegate, delegations, attention, briefing, remember, recallSkill, forget,
];
const byId = new Map(SKILLS.map((s) => [s.id, s]));

export const runBody = z.object({
  skill: z.string().trim().min(1).max(40),
  args: z.record(z.string(), z.unknown()).default({}),
  confirm: z.boolean().optional(),
  stepUp: z.string().max(2000).optional(),
  lang: z.enum(['en', 'ta', 'hi']).default('en'),
}).strict();

/** The skills this person may use now: allowed for them, and within the company's level. */
export async function mySkills(ctx) {
  const { maxLevel } = await mangoSettings(ctx);
  return SKILLS.filter((s) => s.level <= maxLevel && s.allowed(ctx)).map((s) => ({ id: s.id, agent: s.agent, level: s.level }));
}

export async function runSkill(ctx, { skill, args, confirm, stepUp, lang }) {
  const s = byId.get(skill);
  if (!s) throw ApiError.notFound('Mango cannot do that');
  if (!s.allowed(ctx)) throw ApiError.forbidden('You do not have access to this');
  const { maxLevel } = await mangoSettings(ctx);
  if (s.level > maxLevel) {
    throw new ApiError(403, 'MANGO_LEVEL', maxLevel === 0
      ? 'Mango’s business actions are switched off for this company (Settings → Mango AI).'
      : `Your company lets Mango go up to level ${maxLevel}, and this needs level ${s.level} (Settings → Mango AI).`);
  }
  const a = s.args.parse(args);
  let out;
  if (s.run) out = await s.run(ctx, a, lang);
  else if (!confirm) out = await s.propose(ctx, a, lang);
  else {
    if (s.level >= 4 && !stepUpValid(ctx, stepUp)) throw new ApiError(403, 'STEP_UP_REQUIRED', 'Type your password to confirm this.');
    out = await s.act(ctx, a, lang);
    if (out.audit) await audit(ctx, `mango.${s.id}`, out.audit);
  }
  const { audit: _done, ...answer } = out;
  return { skill: s.id, agent: s.agent, level: s.level, ...answer };
}
