import { z } from 'zod';
import { validate } from '../../middleware/common.js';
import { requirePerm } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { champions, PERIODS } from './service.js';

const query = z.object({ period: z.enum(PERIODS).optional().default('yesterday') });

/**
 * Champions: a leaderboard of who collected the most money, finished the most jobs, added the most
 * leads, made the most calls and lead follow-ups and completed the most site visits — yesterday,
 * this month or last month (India time). Needs champions.view (the Super Admin and Admin staff by
 * default); an Admin staff sees the people of their branch. Categories follow the organization's
 * plan features and money amounts need payments.view. See service.js for how each figure is counted.
 */
export default {
  key: 'champions',
  paths: ['/champions'],
  routes(r) {
    r.get('/champions', requirePerm('champions.view'), validate({ query }), async (req, res) => ok(res, await champions(req.ctx, req.valid.query)));
  },
};
