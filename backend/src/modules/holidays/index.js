import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';
import * as H from './service.js';
import { runGreetings } from './jobs.js';

const holiday = z.object({
  date: fields.ymd,
  name: fields.str(100).min(2, 'Name the day'),
  kind: z.enum(['government', 'festival', 'special']),
  isHoliday: z.boolean(),
  greeting: fields.optStr(300),
  emoji: fields.optStr(16),
  branchId: fields.optId,
});
const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
const copy = z.object({ from: z.number().int().min(2000).max(2099), to: z.number().int().min(2001).max(2100) });
const lastSaturdays = z.object({ year: z.number().int().min(2000).max(2100), name: fields.str(100).min(2, 'Name the day').optional(), branchId: fields.optId });
const dob = z.object({ dob: fields.ymd.nullable().or(z.literal('').transform(() => null)) });

/**
 * Company holiday calendar and team birthdays. Not plan-gated: every plan has holidays.
 * Office holidays (isHoliday) feed the attendance register in the `hr` module; a day with a
 * branch only applies to that branch's staff. Jobs send the wish on the day and a reminder the
 * evening before an office holiday (in-app notifications). Birthday wishes are sent by the
 * `birthdays` module (Birthday Automation).
 */
export default {
  key: 'holidays',
  paths: ['/holidays', '/birthdays'],
  routes(r) {
    r.get('/holidays', P('holidays.view'), validate({ query: yearQuery }), async (req, res) => ok(res, await H.list(req.ctx, req.valid.query)));
    r.post('/holidays', P('holidays.manage'), validate({ body: holiday }), async (req, res) => ok(res, await H.create(req.ctx, req.body), undefined, 201));
    r.post('/holidays/copy', P('holidays.manage'), validate({ body: copy }), async (req, res) => ok(res, await H.copyYear(req.ctx, req.body)));
    r.post('/holidays/last-saturdays', P('holidays.manage'), validate({ body: lastSaturdays }), async (req, res) => ok(res, await H.addLastSaturdays(req.ctx, req.body)));
    r.patch('/holidays/:id', P('holidays.manage'), validate({ body: holiday }), async (req, res) => ok(res, await H.update(req.ctx, req.params.id, req.body)));
    r.delete('/holidays/:id', P('holidays.manage'), async (req, res) => { await H.remove(req.ctx, req.params.id); res.status(204).end(); });

    r.get('/birthdays', P('holidays.view'), async (req, res) => ok(res, await H.birthdays(req.ctx)));
    r.get('/birthdays/me', async (req, res) => ok(res, await H.myDob(req.ctx)));
    r.put('/birthdays/me', validate({ body: dob }), async (req, res) => ok(res, await H.setDob(req.ctx, req.ctx.userId, req.body.dob)));
    r.put('/birthdays/:userId', P('holidays.manage'), validate({ body: dob }), async (req, res) => ok(res, await H.setDob(req.ctx, req.params.userId, req.body.dob)));
  },
  jobs: [{ name: 'holidays.greetings', everyMs: 15 * 60_000, run: runGreetings }],
  seed: async ({ users, ctxFor }) => {
    const { seedHolidays } = await import('./seed.js');
    await seedHolidays({ ctx: await ctxFor(users.admin), users });
  },
};
