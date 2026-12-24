import { validate } from '../../middleware/common.js';
import { requirePerm } from '../../middleware/auth.js';
import { ApiError, ok } from '../../utils/errors.js';
import { onEvent } from '../../jobs/events.js';
import { S, askCorrection, clearBlocker, decideCorrection, myProfile, onPayment, people, saveProfile, setBlocker, suggest, verifyTask } from './service.js';

const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};
const HR = anyOf('attendance.manage', 'users.manage');

// A to-do waiting for a payment is done when the payment is recorded.
onEvent('payment.recorded', onPayment, 'work:payment-proof');

/**
 * Work structure on top of the to-dos: proof checked by the giver, blockers, departments and
 * skills (each person sees their own and can ask HR for a correction), and ranked suggestions of
 * who could take a to-do. Sub-tasks, "waits for" and the proof rules themselves live in the to-do
 * service (services/task.service.js with ./proof.js).
 */
export default {
  key: 'work',
  paths: ['/work'],
  routes(r) {
    r.get('/tasks/suggest', requirePerm('tasks.assign'), validate({ query: S.suggest }), async (req, res) => ok(res, await suggest(req.ctx, req.valid.query)));
    r.post('/tasks/:id/verify', requirePerm('tasks.view'), validate({ params: S.idParam, body: S.verify }), async (req, res) => ok(res, await verifyTask(req.ctx, req.params.id, req.body)));
    r.put('/tasks/:id/blocker', requirePerm('tasks.view'), validate({ params: S.idParam, body: S.blocker }), async (req, res) => ok(res, await setBlocker(req.ctx, req.params.id, req.body)));
    r.delete('/tasks/:id/blocker', requirePerm('tasks.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await clearBlocker(req.ctx, req.params.id)));

    r.get('/work/me', async (req, res) => ok(res, await myProfile(req.ctx)));
    r.post('/work/me/corrections', validate({ body: S.correction }), async (req, res) => ok(res, await askCorrection(req.ctx, req.body), undefined, 201));
    r.get('/work/people', HR, async (req, res) => ok(res, await people(req.ctx)));
    r.put('/work/people/:userId', HR, validate({ params: S.userParam, body: S.profile }), async (req, res) => ok(res, await saveProfile(req.ctx, req.params.userId, req.body)));
    r.post('/work/corrections/:id/decide', HR, validate({ params: S.idParam, body: S.decide }), async (req, res) => ok(res, await decideCorrection(req.ctx, req.params.id, req.body)));
  },
};
