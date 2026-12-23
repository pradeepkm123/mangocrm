import { z } from 'zod';
import { validate } from '../../middleware/common.js';
import { requirePerm } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { summary } from './service.js';
import { checkField, forms } from './forms.js';
import { mangoSettings, saveSettings, settingsBody, stepUp } from './mango.js';
import { mySkills, runBody, runSkill } from './skills.js';
import { checkBody, checkVoice, enroll, enrollBody, lockBody, removeVoice, setLock, voiceProfiles, voiceStatus } from './voice.js';
import { briefingJob, delegationJob } from './jobs.js';

const summaryQuery = z.object({ period: z.enum(['today', 'month']).default('today') });
const formKey = z.object({ key: z.enum(['customer', 'lead', 'service']) });
const fieldCheck = z.object({ field: z.string().trim().min(1).max(40), value: z.string().max(600) });
const stepUpBody = z.object({ password: z.string().min(1).max(200) }).strict();
const userParam = z.object({ userId: z.string().regex(/^[a-f0-9]{24}$/i) });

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
    r.get('/assist/summary', validate({ query: summaryQuery }), async (req, res) => ok(res, await summary(req.ctx, req.valid.query)));
    // Mango fills in a form by conversation: the forms this person may use, and one answer checked
    // with that form's own rules. Saving goes through the form's usual create endpoint.
    r.get('/assist/forms', async (req, res) => ok(res, { forms: forms(req.ctx) }));
    r.post('/assist/forms/:key/check', validate({ params: formKey, body: fieldCheck }), async (req, res) => ok(res, await checkField(req.ctx, req.params.key, req.body)));

    // What Mango may do for this person, the company's Mango settings and their voice profile.
    r.get('/assist/mango', async (req, res) => ok(res, { settings: await mangoSettings(req.ctx), skills: await mySkills(req.ctx), voice: await voiceStatus(req.ctx) }));
    r.put('/assist/mango/settings', requirePerm('settings.manage'), validate({ body: settingsBody }), async (req, res) => ok(res, await saveSettings(req.ctx, req.body)));
    // One skill: a read, or (levels 3–4) a proposal; with confirm (and at level 4 a step-up token) it is done.
    r.post('/assist/run', validate({ body: runBody }), async (req, res) => ok(res, await runSkill(req.ctx, req.body)));
    // The person's password again, for level-4 actions: a token good for 5 minutes.
    r.post('/assist/step-up', validate({ body: stepUpBody }), async (req, res) => ok(res, await stepUp(req.ctx, req.body)));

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
