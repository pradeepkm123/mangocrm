import { z } from 'zod';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { summary } from './service.js';

const summaryQuery = z.object({ period: z.enum(['today', 'month']).default('today') });

/**
 * Help assistant: the built-in how-to guide (articles live in the web app) and its
 * "Today summary" / "This month summary". No plan feature of its own and no permission of its
 * own: every part of the summary is gated by the permission, plan feature and record scope of
 * the page it comes from (see service.js), so a person only ever sees their own share.
 */
export default {
  key: 'assist',
  paths: ['/assist'],
  routes(r) {
    r.get('/assist/summary', validate({ query: summaryQuery }), async (req, res) => ok(res, await summary(req.ctx, req.valid.query)));
  },
};
