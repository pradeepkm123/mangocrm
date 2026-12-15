import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ApiError } from '../../utils/errors.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { autoEnd } from './service.js';
import { seed } from './seed.js';

/** Any one of the permissions grants access (the page is open to field staff and to their managers). */
const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`)));
  mw.permissions = perms;
  return mw;
};

/**
 * Field visits: a person's field day (start, live GPS track, km noted by hand, check-ins at
 * customers / leads, check-outs with outcomes, end), distance and travel claim (allowance + petrol),
 * manager visit plans (also from a lead), a dashboard, a scope-aware team view and reports.
 * Plan feature `field`.
 */
export default {
  key: 'field',
  wipe: [{ key: 'field', label: 'Field visits, day tracks and visit plans', models: ['FieldDay', 'FieldPoint', 'FieldVisit', 'FieldPlan'] }],
  feature: 'field',
  paths: ['/field'],
  routes(r) {
    const USE = P('field.use');
    const TEAM = P('field.view_team');
    const SEE = anyOf('field.use', 'field.view_team');
    r.get('/field/meta', SEE, C.meta);
    r.get('/field/settings', SEE, C.settings);
    r.put('/field/settings', P('field.manage'), validate({ body: V.settings }), C.updateSettings);

    r.get('/field/day', SEE, validate({ query: V.q.day }), C.day);
    r.post('/field/day/start', USE, validate({ body: V.start }), C.start);
    r.post('/field/day/end', USE, validate({ body: V.end }), C.end);
    r.post('/field/track', USE, validate({ body: V.track }), C.track);
    r.post('/field/days/:id/manual-km', USE, validate({ body: V.manualKm }), C.manualKm);
    r.post('/field/day/km', USE, validate({ body: V.addKm }), C.addKm);

    // Also for managers: the visit plan dialog picks from it (customer and lead permissions still apply).
    r.get('/field/targets', SEE, validate({ query: V.q.targets }), C.targets);
    r.post('/field/visits', USE, validate({ body: V.checkIn }), C.checkIn);
    r.post('/field/visits/:id/checkout', USE, validate({ body: V.checkOut }), C.checkOut);

    r.get('/field/dashboard', SEE, validate({ query: V.q.dashboard }), C.dashboard);
    r.get('/field/month', SEE, validate({ query: V.q.month }), C.month);
    r.get('/field/team', TEAM, validate({ query: V.q.team }), C.team);
    r.get('/field/report', TEAM, validate({ query: V.q.report }), C.report);
    r.get('/field/report/export', TEAM, validate({ query: V.q.report }), C.exportReport);

    r.get('/field/plans', SEE, validate({ query: V.q.plans }), C.plans);
    r.get('/field/for/:kind/:id', SEE, validate({ params: V.forTarget }), C.forTarget);
    r.post('/field/plans', TEAM, validate({ body: V.planCreate }), C.createPlan);
    r.patch('/field/plans/:id', TEAM, validate({ body: V.planUpdate }), C.updatePlan);
    r.delete('/field/plans/:id', TEAM, C.removePlan);
  },
  jobs: [{ name: 'field.autoEnd', everyMs: 30 * 60_000, run: autoEnd }],
  seed,
};
