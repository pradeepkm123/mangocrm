import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { requirePartner } from '../partners/service.js';
import './scopes.js';
import './model.js';
import * as S from './service.js';
import * as V from './validators.js';
import { settle } from './engine.js';

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const VIEW = P('rewards.view');
const MANAGE = P('rewards.manage');
const APPROVE = P('rewards.approve');
const TRADE = requirePartner('distributor', 'dealer');

/**
 * Partner Rewards (docs/CHANNEL_NETWORK_PLAN.md phase F; the brief's section 13): points distributors
 * and dealers earn on what they buy in the network, campaigns, the points ledger and membership
 * tiers. The points are given at a sale's dispatch (partners/trade.js), taken back on returns
 * (partners/orders.js) and counted when the sale is paid (the job below, and on reading the points).
 */
export default {
  key: 'rewards',
  feature: 'billing',
  paths: ['/rewards', '/portal/rewards'],
  routes(r) {
    // ---------------------------------------------------------------- staff
    r.get('/rewards/overview', VIEW, validate({ query: V.range }), async (req, res) => ok(res, await S.overview(req.ctx, q(req))));
    r.get('/rewards/settings', VIEW, async (req, res) => ok(res, await S.getSettings(req.ctx)));
    r.put('/rewards/settings', MANAGE, validate({ body: V.settings }), async (req, res) => ok(res, await S.putSettings(req.ctx, req.body)));
    r.get('/rewards/rules', VIEW, async (req, res) => ok(res, await S.listRules(req.ctx)));
    r.post('/rewards/rules', MANAGE, validate({ body: V.rule }), async (req, res) => created(res, await S.createRule(req.ctx, req.body)));
    r.patch('/rewards/rules/:id', MANAGE, validate({ params: V.idParam, body: V.ruleUpdate }), async (req, res) => ok(res, await S.updateRule(req.ctx, req.params.id, req.body)));
    r.get('/rewards/campaigns', VIEW, validate({ query: V.campaigns }), async (req, res) => ok(res, await S.listCampaigns(req.ctx, q(req))));
    r.post('/rewards/campaigns', MANAGE, validate({ body: V.campaign }), async (req, res) => created(res, await S.createCampaign(req.ctx, req.body)));
    r.patch('/rewards/campaigns/:id', MANAGE, validate({ params: V.idParam, body: V.campaignUpdate }), async (req, res) => ok(res, await S.updateCampaign(req.ctx, req.params.id, req.body)));
    r.post('/rewards/campaigns/:id/stop', MANAGE, validate({ params: V.idParam }), async (req, res) => ok(res, await S.stopCampaign(req.ctx, req.params.id)));
    r.get('/rewards/members', VIEW, validate({ query: V.members }), async (req, res) => ok(res, await S.listMembers(req.ctx, q(req))));
    r.get('/rewards/members/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await S.getMember(req.ctx, req.params.id)));
    r.post('/rewards/members/:id/adjust', APPROVE, validate({ params: V.idParam, body: V.adjust }), async (req, res) => created(res, await S.adjustPoints(req.ctx, req.params.id, req.body)));
    r.get('/rewards/ledger', VIEW, validate({ query: V.ledger }), async (req, res) => ok(res, await S.listLedger(req.ctx, q(req))));

    // ---------------------------------------------------------------- the partner's portal
    r.get('/portal/rewards', TRADE, async (req, res) => ok(res, await S.portalRewards(req.ctx)));
    r.get('/portal/rewards/ledger', TRADE, validate({ query: V.portalLedger }), async (req, res) => ok(res, await S.portalLedger(req.ctx, q(req))));
  },
  // Points waiting for payment count within minutes of it, wherever the payment was recorded.
  jobs: [{ name: 'rewards.settle', everyMs: 10 * 60_000, run: ({ tenantId, now }) => settle({ tenantId, userName: 'MangoFlo' }, { now }) }],
};
