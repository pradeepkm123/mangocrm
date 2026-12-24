import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { S, list, get, create, update, remove, proposePlan } from './service.js';
import { S as K, listDocs, getDoc, createDoc, updateDoc, removeDoc, askKnowledge } from './knowledge.js';

/**
 * Objectives and knowledge (Mango → Targets, Mango → Knowledge).
 *
 * Objectives: targets for a period (sales, collections, won enquiries, new customers, or a custom
 * figure) for the company, a branch or a person, with progress worked out live from the records.
 * "Plan it" drafts to-dos from the open records and files them for approval; they are created only
 * when a person approves. Everyone sees the company's objectives, their branch's and their own (the
 * company's and branch's sales and collections only with billing.view or reports.view); people who
 * manage settings or users set them.
 *
 * Knowledge: the company's documents; answers name their document and version.
 */
export default {
  key: 'objectives',
  paths: ['/objectives', '/knowledge'],
  routes(r) {
    r.get('/objectives', validate({ query: S.list }), async (req, res) => ok(res, await list(req.ctx, req.valid.query)));
    r.post('/objectives', validate({ body: S.create }), async (req, res) => ok(res, await create(req.ctx, req.body), undefined, 201));
    r.get('/objectives/:id', validate({ params: S.idParam }), async (req, res) => ok(res, await get(req.ctx, req.params.id)));
    r.patch('/objectives/:id', validate({ params: S.idParam, body: S.update }), async (req, res) => ok(res, await update(req.ctx, req.params.id, req.body)));
    r.delete('/objectives/:id', validate({ params: S.idParam }), async (req, res) => { await remove(req.ctx, req.params.id); ok(res, { id: req.params.id }); });
    r.post('/objectives/:id/plan', validate({ params: S.idParam }), async (req, res) => ok(res, await proposePlan(req.ctx, req.params.id), undefined, 201));

    r.get('/knowledge', validate({ query: K.list }), async (req, res) => ok(res, await listDocs(req.ctx, req.valid.query)));
    r.get('/knowledge/ask', validate({ query: K.ask }), async (req, res) => ok(res, await askKnowledge(req.ctx, req.valid.query.q)));
    r.post('/knowledge', validate({ body: K.doc }), async (req, res) => ok(res, await createDoc(req.ctx, req.body), undefined, 201));
    r.get('/knowledge/:id', validate({ params: K.idParam }), async (req, res) => ok(res, await getDoc(req.ctx, req.params.id)));
    r.patch('/knowledge/:id', validate({ params: K.idParam, body: K.update }), async (req, res) => ok(res, await updateDoc(req.ctx, req.params.id, req.body)));
    r.delete('/knowledge/:id', validate({ params: K.idParam }), async (req, res) => { await removeDoc(req.ctx, req.params.id); ok(res, { id: req.params.id }); });
  },
  seed: async ({ users, ctxFor }) => {
    const { seedObjectives } = await import('./seed.js');
    const salesPerson = users.team.find((u) => u.email === 'sales@demo.local') || null;
    await seedObjectives({ ctx: await ctxFor(users.admin), salesPerson });
  },
};
