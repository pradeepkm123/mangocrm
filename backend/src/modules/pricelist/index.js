import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';
import * as S from './service.js';

const body = z.object({ fileId: fields.id });

/**
 * Price List page: the company price list (PDF, Excel, CSV, Word, a picture or text). Everyone sees it
 * (price_list.view); only the Super Admin puts up a new one or takes it down (price_list.manage).
 * Not plan-gated.
 */
export default {
  key: 'pricelist',
  paths: ['/price-list'],
  routes(r) {
    const view = P('price_list.view');
    const manage = P('price_list.manage');
    r.get('/price-list', view, async (req, res) => ok(res, await S.current(req.ctx)));
    r.get('/price-list/file', view, async (req, res) => S.sendFile(req.ctx, res));
    r.put('/price-list', manage, validate({ body }), async (req, res) => ok(res, await S.replace(req.ctx, req.body)));
    r.delete('/price-list', manage, async (req, res) => {
      await S.remove(req.ctx);
      res.status(204).end();
    });
  },
  seed: async ({ tenant, users, ctxFor }) => {
    const { seedPriceList } = await import('./seed.js');
    await seedPriceList({ tenant, ctx: await ctxFor(users.admin) });
  },
};
