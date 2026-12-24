import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import env from '../../config/env.js';
import { validate } from '../../middleware/common.js';
import { requirePerm } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { chat, chatBody } from './chat.js';
import { aiSettings, aiSettingsBody, aiUsage, saveAiSettings, testAi, usageQuery } from './gateway.js';
import { summary } from './service.js';
import { checkField, forms } from './forms.js';
import { AGENTS, levelFor, mangoSettings, needLevel, saveSettings, settingsBody, stepUp } from './mango.js';
import { SKILLS, askSkills, declineBody, declineSkill, mySkills, runBody, runSkill } from './skills.js';
import { actionsQuery, listActions } from './governance.js';
import { approvalsQuery, approve, askApproval, askBody, decideBody, idParam, listApprovals, reject } from './approvals.js';
import { checkBody, checkVoice, enroll, enrollBody, lockBody, removeVoice, setLock, voiceProfiles, voiceStatus } from './voice.js';
import { briefingJob, delegationJob } from './jobs.js';

/** The summary reads business data (level 1); a form creates a record after yes (level 3, its agent's). */
const FORM_AGENT = { customer: 'crm', lead: 'crm', service: 'service' };
const level = (need, skill) => async (req, _res, next) => {
  try {
    needLevel(await mangoSettings(req.ctx), need, typeof skill === 'function' ? skill(req) : skill);
    next();
  } catch (err) {
    next(err);
  }
};

const summaryQuery = z.object({ period: z.enum(['today', 'month']).default('today') });
const formKey = z.object({ key: z.enum(['customer', 'lead', 'service']) });
const fieldCheck = z.object({ field: z.string().trim().min(1).max(40), value: z.string().max(600) });
const stepUpBody = z.object({ password: z.string().min(1).max(200) }).strict();
const userParam = z.object({ userId: z.string().regex(/^[a-f0-9]{24}$/i) });

// Chat questions go to an outside AI provider: a few a minute and a day's allowance per person
// (in memory; a restart resets the count). The company's daily budget is checked as well.
const perPerson = (windowMs, limit, message) => rateLimit({
  windowMs, limit: env.isTest ? 10000 : limit, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => `chat:${req.ctx.tenantId}:${req.ctx.userId}`,
  message: { error: { code: 'RATE_LIMITED', message } },
});
const chatMinute = perPerson(60_000, 8, 'You asked Mango a lot just now. Wait a minute and ask again.');
const chatDay = perPerson(24 * 3600_000, Number(process.env.AI_DAILY_LIMIT) || 100, 'You have used today’s AI questions. Mango still answers from your data with its own skills.');

/**
 * Help assistant (Mango): the built-in how-to guide (articles live in the web app), its "Today
 * summary" / "This month summary", the forms it fills in by conversation, its business skills and
 * the owner's voice profile. No plan feature of its own and no permission of its own: each summary
 * part, form and skill is gated by the permission, plan feature and record scope of the page it
 * comes from (see service.js, forms.js, skills.js), so a person only ever sees and does their own
 * share. The company's highest autonomy level (Settings → Mango AI) limits the skills further.
 */
export default {
  key: 'assist',
  paths: ['/assist'],
  jobs: [briefingJob, delegationJob],
  routes(r) {
    r.get('/assist/summary', level(1, { agent: 'exec' }), validate({ query: summaryQuery }), async (req, res) => ok(res, await summary(req.ctx, req.valid.query)));
    // Mango fills in a form by conversation: the forms this person may use, and one answer checked
    // with that form's own rules. Saving goes through the form's usual create endpoint.
    r.get('/assist/forms', async (req, res) => {
      const st = await mangoSettings(req.ctx);
      ok(res, { forms: forms(req.ctx).filter((f) => levelFor(st, { agent: FORM_AGENT[f.key] }) >= 3) });
    });
    r.post('/assist/forms/:key/check', validate({ params: formKey, body: fieldCheck }), level(3, (req) => ({ agent: FORM_AGENT[req.params.key] })), async (req, res) => ok(res, await checkField(req.ctx, req.params.key, req.body)));

    // What Mango may do for this person, the company's Mango settings and their voice profile.
    // `ask`: actions they may do on the page that Mango may do only with an approval.
    r.get('/assist/mango', async (req, res) => {
      const st = await mangoSettings(req.ctx);
      const [skills, ask, voice] = await Promise.all([mySkills(req.ctx, st), askSkills(req.ctx, st), voiceStatus(req.ctx)]);
      ok(res, { settings: st, skills, ask, voice });
    });
    // Every agent and action, for the levels in Settings → Mango AI.
    r.get('/assist/mango/catalog', requirePerm('settings.manage'), (req, res) => ok(res, {
      agents: AGENTS.map((key) => ({ key, skills: SKILLS.filter((s) => s.agent === key).map((s) => ({ id: s.id, level: s.level, action: Boolean(s.act) })) })).filter((a) => a.skills.length),
    }));
    r.put('/assist/mango/settings', requirePerm('settings.manage'), validate({ body: settingsBody }), async (req, res) => ok(res, await saveSettings(req.ctx, req.body)));
    // One skill: a read, or (levels 3–4) a proposal; with confirm (and at level 4 a step-up token) it is done.
    r.post('/assist/run', validate({ body: runBody }), async (req, res) => ok(res, await runSkill(req.ctx, req.body)));
    // "No" to a proposal: kept in the action log.
    r.post('/assist/decline', validate({ body: declineBody }), async (req, res) => ok(res, await declineSkill(req.ctx, req.body)));
    // The person's password again, for level-4 actions: a token good for 5 minutes.
    r.post('/assist/step-up', validate({ body: stepUpBody }), async (req, res) => ok(res, await stepUp(req.ctx, req.body)));

    // Mango's action log: the company's for people who manage settings, else the person's own.
    r.get('/assist/actions', validate({ query: actionsQuery }), async (req, res) => ok(res, await listActions(req.ctx, req.valid.query)));
    // The approval queue: ask for an action Mango may not do by itself; approve (once, by someone
    // else, with the password for money) or reject; the person who asked may withdraw it.
    r.get('/assist/approvals', validate({ query: approvalsQuery }), async (req, res) => ok(res, await listApprovals(req.ctx, req.valid.query)));
    r.post('/assist/approvals', validate({ body: askBody }), async (req, res) => ok(res, await askApproval(req.ctx, req.body), undefined, 201));
    r.post('/assist/approvals/:id/approve', validate({ params: idParam, body: decideBody }), async (req, res) => ok(res, await approve(req.ctx, req.params.id, req.body)));
    r.post('/assist/approvals/:id/reject', validate({ params: idParam, body: decideBody }), async (req, res) => ok(res, await reject(req.ctx, req.params.id, req.body)));

    // AI chat: the company's AI model answers with Mango's skills as its tools (streamed).
    r.post('/assist/chat', chatMinute, chatDay, validate({ body: chatBody }), async (req, res) => chat(req.ctx, req.body, res));
    // The company's AI provider, fallback, budget and prices (Super Admin); AI use and cost.
    r.get('/assist/ai/settings', requirePerm('settings.manage'), async (req, res) => ok(res, await aiSettings(req.ctx)));
    r.put('/assist/ai/settings', requirePerm('settings.manage'), validate({ body: aiSettingsBody }), async (req, res) => ok(res, await saveAiSettings(req.ctx, req.body)));
    r.post('/assist/ai/test', requirePerm('settings.manage'), async (req, res) => ok(res, await testAi(req.ctx)));
    r.get('/assist/usage', requirePerm('settings.manage'), validate({ query: usageQuery }), async (req, res) => ok(res, await aiUsage(req.ctx, req.valid.query)));

    // Voice profile (voice mode answers only the owner's voice). Not a sign-in method.
    r.get('/assist/voice', async (req, res) => ok(res, await voiceStatus(req.ctx)));
    r.post('/assist/voice', validate({ body: enrollBody }), async (req, res) => ok(res, await enroll(req.ctx, req.body)));
    r.post('/assist/voice/check', validate({ body: checkBody }), async (req, res) => ok(res, await checkVoice(req.ctx, req.body)));
    r.patch('/assist/voice', validate({ body: lockBody }), async (req, res) => ok(res, await setLock(req.ctx, req.body)));
    r.delete('/assist/voice', async (req, res) => ok(res, await removeVoice(req.ctx)));
    r.get('/assist/voice/profiles', requirePerm('settings.manage'), async (req, res) => ok(res, { profiles: await voiceProfiles(req.ctx) }));
    r.delete('/assist/voice/profiles/:userId', requirePerm('settings.manage'), validate({ params: userParam }), async (req, res) => ok(res, await removeVoice(req.ctx, req.params.userId)));
  },
};
