import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';
import * as S from './service.js';
import { runBirthdayAutomation } from './jobs.js';

const settings = z.object({
  enabled: z.boolean(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick a sending time'),
  timezone: z.string().trim().min(1, 'Pick a time zone').max(64).refine(S.isTimeZone, 'Pick a valid time zone'),
  channels: z.object({ whatsapp: z.boolean(), email: z.boolean() }),
  subject: fields.str(150).min(1, 'Write the email subject'),
  message: fields.str(2000).min(1, 'Write the birthday message'),
  whatsapp: z.object({ numberId: fields.optId, templateId: fields.optId }).optional(),
});
const historyQuery = z.object({
  page: z.coerce.number().int().min(1).optional(),
  status: z.enum(['sending', 'sent', 'failed']).optional(),
  channel: z.enum(S.CHANNELS).optional(),
  q: fields.optStr(100),
});

/**
 * Birthday Automation (HR menu): settings, today's and upcoming birthdays, and the delivery
 * history of the wishes sent on WhatsApp and by email. Not plan-gated. The job sends the wishes.
 */
export default {
  key: 'birthdays',
  paths: ['/birthday-automation'],
  routes(r) {
    const M = P('birthdays.manage');
    r.get('/birthday-automation', M, async (req, res) => ok(res, await S.overview(req.ctx)));
    r.put('/birthday-automation/settings', M, validate({ body: settings }), async (req, res) => ok(res, await S.saveSettings(req.ctx, req.body)));
    r.get('/birthday-automation/history', M, validate({ query: historyQuery }), async (req, res) => res.json(await S.history(req.ctx, req.valid.query)));
    r.post('/birthday-automation/history/:id/retry', M, async (req, res) => ok(res, await S.retry(req.ctx, req.params.id)));
  },
  jobs: [{ name: 'birthdays.automation', everyMs: 60_000, run: runBirthdayAutomation }],
  seed: async ({ users, ctxFor }) => {
    const { seedBirthdays } = await import('./seed.js');
    await seedBirthdays({ ctx: await ctxFor(users.admin), users });
  },
};
