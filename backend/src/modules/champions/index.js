import { z } from 'zod';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { champions, PERIODS } from './service.js';

const query = z.object({ period: z.enum(PERIODS).optional().default('yesterday') });

/**
 * Champions: a leaderboard of who collected the most money, finished the most jobs, added the most
 * leads, made the most calls and lead follow-ups and completed the most site visits — yesterday,
 * this month or last month (India time). Open to every signed-in member (the To-do page shows it to
 * everyone); categories follow the organization's plan features and money amounts need
 * payments.view. See service.js for how each figure is counted.
 */
export default {
  key: 'champions',
  paths: ['/champions'],
  routes(r) {
    r.get('/champions', validate({ query }), async (req, res) => ok(res, await champions(req.ctx, req.valid.query)));
  },
};
