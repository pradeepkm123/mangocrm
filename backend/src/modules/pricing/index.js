import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ApiError, ok } from '../../utils/errors.js';
import { requirePartner } from '../partners/service.js';
import './scopes.js';
import './model.js';
import * as S from './service.js';
import * as V from './validators.js';

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const VIEW = P('pricing.view');
const MANAGE = P('pricing.manage');
const DIST = requirePartner('distributor');
// The sale form asks for the prices: whoever sees the lists, or makes sales.
const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};

/**
 * Partner prices (docs/CHANNEL_NETWORK_PLAN.md H1; the brief's 6.3): the company's price lists for
 * distributors, for dealers buying from it and for single partners, with quantity slabs and
 * campaigns; each distributor's own dealer prices, kept in its portal. Sales take the price from
 * them (partners/trade.js, through pricing/engine.js) where none is typed.
 */
export default {
  key: 'pricing',
  feature: 'billing',
  paths: ['/pricing', '/portal/pricing'],
  routes(r) {
    // ---------------------------------------------------------------- staff
    r.get('/pricing/lists', VIEW, validate({ query: V.lists }), async (req, res) => ok(res, await S.listLists(req.ctx, q(req))));
    r.post('/pricing/lists', MANAGE, validate({ body: V.list }), async (req, res) => created(res, await S.createList(req.ctx, req.body)));
    r.get('/pricing/lists/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await S.getList(req.ctx, req.params.id)));
    r.patch('/pricing/lists/:id', MANAGE, validate({ params: V.idParam, body: V.listUpdate }), async (req, res) => ok(res, await S.updateList(req.ctx, req.params.id, req.body)));
    r.delete('/pricing/lists/:id', MANAGE, validate({ params: V.idParam }), async (req, res) => ok(res, await S.deleteList(req.ctx, req.params.id)));
    r.get('/pricing/partners', VIEW, async (req, res) => ok(res, await S.partnerChoices(req.ctx)));
    r.post('/pricing/quote', anyOf('pricing.view', 'billing.create'), validate({ body: V.quote }), async (req, res) => ok(res, await S.quote(req.ctx, req.body)));

    // ---------------------------------------------------------------- a distributor's own dealer prices
    r.get('/portal/pricing/lists', DIST, validate({ query: V.portalLists }), async (req, res) => ok(res, await S.portalLists(req.ctx, q(req))));
    r.post('/portal/pricing/lists', DIST, validate({ body: V.list }), async (req, res) => created(res, await S.portalCreateList(req.ctx, req.body)));
    r.get('/portal/pricing/lists/:id', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await S.portalGetList(req.ctx, req.params.id)));
    r.patch('/portal/pricing/lists/:id', DIST, validate({ params: V.idParam, body: V.listUpdate }), async (req, res) => ok(res, await S.portalUpdateList(req.ctx, req.params.id, req.body)));
    r.delete('/portal/pricing/lists/:id', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await S.portalDeleteList(req.ctx, req.params.id)));
    r.post('/portal/pricing/quote', DIST, validate({ body: V.portalQuote }), async (req, res) => ok(res, await S.portalQuote(req.ctx, req.body)));
  },
  wipe: [{ key: 'billing', models: ['PriceList'] }],
};
