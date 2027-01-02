import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { requirePartner } from '../partners/service.js';
import './scopes.js';
import './model.js';
import * as S from './service.js';
import * as G from './gifts.js';
import * as C from './coupons.js';
import * as CF from './coupon-funding.js';
import * as T from './targets.js';
import * as Sale from './sale.js';
import * as O from './overview.js';
import * as X from './transactions.js';
import * as A from './accounts.js';
import * as N from './announce.js';
import { V as PV } from '../partners/validators.js';
import * as V from './validators.js';
import { settle } from './engine.js';
import { runExpiry } from './expiry.js';
import { syncTiers, tiersView } from './tier-watch.js';

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const VIEW = P('rewards.view');
const MANAGE = P('rewards.manage');
const APPROVE = P('rewards.approve');
const TRADE = requirePartner('distributor', 'dealer');
const DIST = requirePartner('distributor');

/**
 * Partner Rewards (docs/CHANNEL_NETWORK_PLAN.md phase F; the brief's section 13): points distributors
 * and dealers earn on what they buy in the network, campaigns, the points ledger and membership
 * tiers; gifts, coupons and sales targets. The points are given at a sale's dispatch (partners/trade.js), taken back on returns
 * (partners/orders.js) and counted when the sale is paid (the job below, and on reading the points).
 */
export default {
  key: 'rewards',
  feature: 'billing',
  paths: ['/rewards', '/portal/rewards'],
  routes(r) {
    // ---------------------------------------------------------------- staff
    r.get('/rewards/overview', VIEW, validate({ query: V.range }), async (req, res) => ok(res, await S.overview(req.ctx, q(req))));
    // The Membership tiers tab: each tier for distributors and dealers, the members in it, and who is close to the next (tier-watch.js).
    r.get('/rewards/tiers', VIEW, async (req, res) => ok(res, await tiersView(req.ctx)));
    r.get('/rewards/settings', VIEW, async (req, res) => ok(res, await S.getSettings(req.ctx)));
    r.put('/rewards/settings', MANAGE, validate({ body: V.settings }), async (req, res) => ok(res, await S.putSettings(req.ctx, req.body)));
    r.get('/rewards/rules', VIEW, async (req, res) => ok(res, await S.listRules(req.ctx)));
    r.post('/rewards/rules', MANAGE, validate({ body: V.rule }), async (req, res) => created(res, await S.createRule(req.ctx, req.body)));
    r.patch('/rewards/rules/:id', MANAGE, validate({ params: V.idParam, body: V.ruleUpdate }), async (req, res) => ok(res, await S.updateRule(req.ctx, req.params.id, req.body)));
    r.get('/rewards/campaigns', VIEW, validate({ query: V.campaigns }), async (req, res) => ok(res, await S.listCampaigns(req.ctx, q(req))));
    r.post('/rewards/campaigns', MANAGE, validate({ body: V.campaign }), async (req, res) => created(res, await S.createCampaign(req.ctx, req.body)));
    r.patch('/rewards/campaigns/:id', MANAGE, validate({ params: V.idParam, body: V.campaignUpdate }), async (req, res) => ok(res, await S.updateCampaign(req.ctx, req.params.id, req.body)));
    r.post('/rewards/campaigns/:id/stop', MANAGE, validate({ params: V.idParam }), async (req, res) => ok(res, await S.stopCampaign(req.ctx, req.params.id)));
    // Who a campaign reaches (audience.js) and what its partners were told and sent (announce.js).
    r.post('/rewards/campaigns/audience', MANAGE, validate({ body: V.audience }), async (req, res) => ok(res, await N.preview(req.ctx, req.body)));
    r.get('/rewards/campaigns/audience/options', MANAGE, async (req, res) => ok(res, await N.audienceOptions(req.ctx)));
    r.get('/rewards/campaigns/:id/recipients', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await N.campaignRecipients(req.ctx, req.params.id)));
    r.get('/rewards/members', VIEW, validate({ query: V.members }), async (req, res) => ok(res, await S.listMembers(req.ctx, q(req))));
    r.get('/rewards/members/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await S.getMember(req.ctx, req.params.id)));
    r.post('/rewards/members/:id/adjust', APPROVE, validate({ params: V.idParam, body: V.adjust }), async (req, res) => created(res, await S.adjustPoints(req.ctx, req.params.id, req.body)));
    // The company's hand on a partner's rewards (accounts.js): freeze, points for many at once, reverse a hand line, and the second
    // person that points above the company's limit need.
    r.post('/rewards/members/:id/freeze', APPROVE, validate({ params: V.idParam, body: V.reason }), async (req, res) => ok(res, await A.setFrozen(req.ctx, req.params.id, true, req.body)));
    r.post('/rewards/members/:id/unfreeze', APPROVE, validate({ params: V.idParam, body: V.reason }), async (req, res) => ok(res, await A.setFrozen(req.ctx, req.params.id, false, req.body)));
    r.post('/rewards/points/bulk', APPROVE, validate({ body: V.bulk }), async (req, res) => created(res, await A.bulkAdjust(req.ctx, req.body)));
    r.post('/rewards/entries/:id/reverse', APPROVE, validate({ params: V.idParam, body: V.reason }), async (req, res) => created(res, await A.reverseEntry(req.ctx, req.params.id, req.body)));
    r.get('/rewards/adjustments', VIEW, validate({ query: V.adjustments }), async (req, res) => ok(res, await A.listAdjustments(req.ctx, q(req))));
    r.post('/rewards/adjustments/:id/approve', APPROVE, validate({ params: V.idParam }), async (req, res) => ok(res, await A.approveAdjustment(req.ctx, req.params.id)));
    r.post('/rewards/adjustments/:id/reject', APPROVE, validate({ params: V.idParam, body: V.reason }), async (req, res) => ok(res, await A.rejectAdjustment(req.ctx, req.params.id, req.body)));
    r.post('/rewards/adjustments/:id/withdraw', APPROVE, validate({ params: V.idParam }), async (req, res) => ok(res, await A.withdrawAdjustment(req.ctx, req.params.id)));
    r.get('/rewards/ledger', VIEW, validate({ query: V.ledger }), async (req, res) => ok(res, await S.listLedger(req.ctx, q(req))));
    // Transaction history as a file: the same filter as the list, at most 5,000 lines (transactions.js); a file needs reports.export too.
    r.get('/rewards/ledger/export', P('rewards.view', 'reports.export'), validate({ query: V.ledgerFile }), async (req, res) => {
      const f = await X.ledgerCsv(req.ctx, q(req));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${f.name}.csv"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(`\uFEFF${f.csv}`);
    });
    // Points issued and redeemed for each of the last 6 or 12 months (the Overview's chart).
    r.get('/rewards/overview/series', VIEW, validate({ query: V.series }), async (req, res) => ok(res, await O.series(req.ctx, q(req).months)));

    // Gifts (F2): the catalogue and its stock, gift orders (redemptions and direct gifts) and their steps.
    r.get('/rewards/gifts', VIEW, validate({ query: V.gifts }), async (req, res) => ok(res, await G.listGifts(req.ctx, q(req))));
    r.post('/rewards/gifts', MANAGE, validate({ body: V.gift }), async (req, res) => created(res, await G.createGift(req.ctx, req.body)));
    r.patch('/rewards/gifts/:id', MANAGE, validate({ params: V.idParam, body: V.giftUpdate }), async (req, res) => ok(res, await G.updateGift(req.ctx, req.params.id, req.body)));
    r.post('/rewards/gifts/:id/stock', MANAGE, validate({ params: V.idParam, body: V.stockChange }), async (req, res) => ok(res, await G.changeStock(req.ctx, req.params.id, req.body)));
    r.get('/rewards/gifts/:id/stock', VIEW, validate({ params: V.idParam, query: V.portalLedger }), async (req, res) => ok(res, await G.stockLog(req.ctx, req.params.id, q(req))));
    r.get('/rewards/orders', VIEW, validate({ query: V.orders }), async (req, res) => ok(res, await G.listOrders(req.ctx, q(req))));
    r.get('/rewards/orders/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await G.getOrder(req.ctx, req.params.id)));
    r.post('/rewards/orders/:id/approve', APPROVE, validate({ params: V.idParam, body: V.note }), async (req, res) => ok(res, await G.approveOrder(req.ctx, req.params.id, req.body)));
    r.post('/rewards/orders/:id/reject', APPROVE, validate({ params: V.idParam, body: V.reason }), async (req, res) => ok(res, await G.rejectOrder(req.ctx, req.params.id, req.body)));
    r.post('/rewards/orders/:id/cancel', APPROVE, validate({ params: V.idParam, body: V.reason }), async (req, res) => ok(res, await G.cancelOrder(req.ctx, req.params.id, req.body)));
    r.post('/rewards/orders/:id/pack', MANAGE, validate({ params: V.idParam, body: V.note }), async (req, res) => ok(res, await G.packOrder(req.ctx, req.params.id, req.body)));
    r.post('/rewards/orders/:id/dispatch', MANAGE, validate({ params: V.idParam, body: V.dispatch }), async (req, res) => ok(res, await G.dispatchOrder(req.ctx, req.params.id, req.body)));
    r.post('/rewards/orders/:id/deliver', MANAGE, validate({ params: V.idParam, body: V.note }), async (req, res) => ok(res, await G.deliverOrder(req.ctx, req.params.id, req.body)));
    // Coupons (F3): made by the company, used on sales in the network; the check gives a sale's discount.
    r.get('/rewards/coupons', VIEW, validate({ query: V.coupons }), async (req, res) => ok(res, await C.listCoupons(req.ctx, q(req))));
    r.post('/rewards/coupons', MANAGE, validate({ body: V.coupon }), async (req, res) => created(res, await C.createCoupon(req.ctx, req.body)));
    r.post('/rewards/coupons/check', P('billing.create'), validate({ body: PV.couponCheck }), async (req, res) => ok(res, await C.checkCompanySale(req.ctx, req.body)));
    // What a sale of the company's gives its buyer: the points it earns, the coupons the buyer may use, and the gifts in stock (sale.js).
    r.post('/rewards/sale-options', P('billing.create'), validate({ body: PV.saleOptions }), async (req, res) => ok(res, await Sale.saleOptions(req.ctx, req.body)));
    r.patch('/rewards/coupons/:id', MANAGE, validate({ params: V.idParam, body: V.couponUpdate }), async (req, res) => ok(res, await C.updateCoupon(req.ctx, req.params.id, req.body)));
    r.post('/rewards/coupons/:id/stop', MANAGE, validate({ params: V.idParam }), async (req, res) => ok(res, await C.stopCoupon(req.ctx, req.params.id)));
    r.get('/rewards/coupons/:id/uses', VIEW, validate({ params: V.idParam, query: V.couponUses }), async (req, res) => ok(res, await C.couponUses(req.ctx, req.params.id, q(req))));
    // What the company owes distributors for the coupons it funds, and marking one settled (coupon-funding.js).
    r.get('/rewards/coupon-reimbursements', VIEW, validate({ query: V.reimbursements }), async (req, res) => ok(res, await CF.listReimbursements(req.ctx, q(req))));
    r.post('/rewards/coupon-reimbursements/:id/settle', APPROVE, validate({ params: V.idParam, body: V.settleReimbursement }), async (req, res) => ok(res, await CF.settleReimbursement(req.ctx, req.params.id, req.body)));
    // Sales targets (F4): one each for the partners chosen; closed when the period ends, the bonus given once.
    r.get('/rewards/targets', VIEW, validate({ query: V.targets }), async (req, res) => ok(res, await T.listTargets(req.ctx, q(req))));
    r.post('/rewards/targets', MANAGE, validate({ body: V.target }), async (req, res) => created(res, await T.createTargets(req.ctx, req.body)));
    r.patch('/rewards/targets/:id', MANAGE, validate({ params: V.idParam, body: V.targetUpdate }), async (req, res) => ok(res, await T.updateTarget(req.ctx, req.params.id, req.body)));
    r.post('/rewards/targets/:id/cancel', MANAGE, validate({ params: V.idParam, body: V.reason }), async (req, res) => ok(res, await T.cancelTarget(req.ctx, req.params.id, req.body)));
    // A reward still owed on a reached target: its gift order made now (it was out of stock, or rejected), or a benefit marked as given by hand.
    r.post('/rewards/targets/:id/gift', MANAGE, validate({ params: V.idParam }), async (req, res) => created(res, await T.giveTargetGift(req.ctx, req.params.id)));
    r.post('/rewards/targets/:id/fulfil', APPROVE, validate({ params: V.idParam, body: V.targetNote }), async (req, res) => ok(res, await T.fulfilTargetReward(req.ctx, req.params.id, req.body)));
    r.post('/rewards/direct-gifts', MANAGE, validate({ body: V.direct }), async (req, res) => created(res, await G.createDirect(req.ctx, req.body)));

    // ---------------------------------------------------------------- the partner's portal
    r.get('/portal/rewards', TRADE, async (req, res) => ok(res, await S.portalRewards(req.ctx)));
    r.get('/portal/rewards/ledger', TRADE, validate({ query: V.portalLedger }), async (req, res) => ok(res, await S.portalLedger(req.ctx, q(req))));
    r.get('/portal/rewards/gifts', TRADE, async (req, res) => ok(res, await G.portalGifts(req.ctx)));
    r.post('/portal/rewards/gifts/:id/redeem', TRADE, validate({ params: V.idParam, body: V.redeem }), async (req, res) => created(res, await G.redeem(req.ctx, req.params.id, req.body)));
    r.get('/portal/rewards/orders', TRADE, validate({ query: V.portalOrders }), async (req, res) => ok(res, await G.portalOrders(req.ctx, q(req))));
    r.post('/portal/rewards/orders/:id/cancel', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await G.portalCancel(req.ctx, req.params.id)));
    r.get('/portal/rewards/targets', TRADE, async (req, res) => ok(res, await T.portalTargets(req.ctx)));
    r.get('/portal/rewards/coupons', TRADE, async (req, res) => ok(res, await C.portalCoupons(req.ctx)));
    r.post('/portal/rewards/coupons/check', DIST, validate({ body: PV.couponCheck }), async (req, res) => ok(res, await C.checkDealerSale(req.ctx, req.body)));
    r.post('/portal/rewards/coupons/:id/agree', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await C.agreeCoupon(req.ctx, req.params.id, true)));
    r.post('/portal/rewards/coupons/:id/withdraw', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await C.agreeCoupon(req.ctx, req.params.id, false)));
    r.post('/portal/rewards/coupons/:id/claim', TRADE, validate({ params: V.idParam }), async (req, res) => created(res, await C.claimCoupon(req.ctx, req.params.id)));
    r.post('/portal/rewards/orders/:id/delivered', TRADE, validate({ params: V.idParam, body: V.note }), async (req, res) => ok(res, await G.portalDelivered(req.ctx, req.params.id, req.body)));
  },
  // Points waiting for payment count within minutes of it, wherever the payment was recorded.
  jobs: [
    { name: 'rewards.settle', everyMs: 10 * 60_000, run: ({ tenantId, now }) => settle({ tenantId, userName: 'MangoFlo' }, { now }) },
    // Targets whose period ended are reached (their bonus given) or missed.
    { name: 'rewards.targets', everyMs: 30 * 60_000, run: ({ tenantId, now }) => T.closeTargets({ tenantId, userName: 'MangoFlo' }, { now }) },
    // Purchases of the last 12 months on each account (tiers reached on purchases), and a partner whose tier changed is told once.
    { name: 'rewards.tiers', everyMs: 15 * 60_000, run: ({ tenantId, now }) => syncTiers({ tenantId, userName: 'MangoFlo' }, { now }) },
    // Points past their day expire, and reminders 60, 30 and 7 days before (expiry.js). Daily is enough; running again changes nothing.
    { name: 'rewards.expiry', everyMs: 6 * 60 * 60_000, run: ({ tenantId, now }) => runExpiry({ tenantId, userName: 'MangoFlo' }, { now }) },
    // Partners are told of a campaign the day it starts, and of a new coupon or gift once it is theirs (announce.js).
    { name: 'rewards.announce', everyMs: 60_000, run: ({ tenantId, now }) => N.announceDue({ tenantId }, { now }) },
  ],
  // Points, gifts, coupons and targets go with the partner network (the billing data) when the Super Admin deletes it;
  // the programme's settings stay. Gift photos go with their gifts.
  wipe: [{ key: 'billing', models: ['RewardRule', 'RewardCampaign', 'RewardAward', 'RewardEntry', 'RewardAccount', 'RewardGift', 'RewardGiftMove', 'RewardOrder', 'RewardCoupon', 'RewardCouponCount', 'RewardCouponUse', 'RewardTarget', 'RewardAdjustment', 'RewardNotice'] }],
};
