import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ApiError, ok } from '../../utils/errors.js';
import { S, stockForecast, paymentRisk, delays, listImprovements, suggest, approveImprovement, rejectImprovement, measureNow, measureJob } from './service.js';

const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};

/**
 * Forecasts and improvements (Mango → Forecasts, Mango → Improvements).
 *
 * Forecasts are worked out from the records each time and show the history they used: when stock
 * runs out at its recent sales speed (MangoFlo's own stock moves, and the inventory software's
 * dispatches when it is connected, read-only), which customers are likely to pay late and why, and
 * where work waits longest.
 *
 * Improvements: Mango proposes switching on one of its rules where the figure it watches is above
 * zero; a person approves it, and the figure is measured before and after for two weeks.
 */
export default {
  key: 'forecast',
  paths: ['/forecast', '/improvements'],
  routes(r) {
    r.get('/forecast/stock', anyOf('inventory.view', 'purchases.view'), validate({ query: S.stock }), async (req, res) => ok(res, await stockForecast(req.ctx, req.valid.query)));
    r.get('/forecast/payments', P('billing.view'), async (req, res) => ok(res, await paymentRisk(req.ctx)));
    r.get('/forecast/delays', async (req, res) => ok(res, await delays(req.ctx)));

    r.get('/improvements', anyOf('settings.manage', 'reports.view'), async (req, res) => ok(res, await listImprovements(req.ctx)));
    r.post('/improvements/suggest', P('settings.manage'), async (req, res) => ok(res, await suggest(req.ctx)));
    r.post('/improvements/:id/approve', P('settings.manage'), validate({ params: S.idParam, body: S.decide }), async (req, res) => ok(res, await approveImprovement(req.ctx, req.params.id, req.body)));
    r.post('/improvements/:id/reject', P('settings.manage'), validate({ params: S.idParam, body: S.decide }), async (req, res) => ok(res, await rejectImprovement(req.ctx, req.params.id, req.body)));
    r.post('/improvements/:id/measure', P('settings.manage'), validate({ params: S.idParam }), async (req, res) => ok(res, await measureNow(req.ctx, req.params.id)));
  },
  jobs: [measureJob],
};
