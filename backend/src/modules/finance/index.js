import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ApiError, ok } from '../../utils/errors.js';
import env from '../../config/env.js';
import { MAX_FILE_BYTES } from '../../services/files.service.js';
import { requirePartner } from '../partners/service.js';
import './scopes.js';
import './model.js';
import * as C from './credit.js';
import * as A from './aging.js';
import { financeDashboard } from './dashboard.js';
import * as X from './actions.js';
import * as V from './validators.js';

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const csvOut = (res, { name, body }) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send('\uFEFF' + body);
};
const VIEW = P('billing.view');
const APPROVE = P('billing.approve');
const TRADE = requirePartner('distributor', 'dealer');
const DIST = requirePartner('distributor');
// The action centre opens for anyone who sees at least one of its sources; each source checks its own.
const ANY_SOURCE = (req, _res, next) => (X.SEE_PERMS.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${X.SEE_PERMS.join(', ')}`)));
ANY_SOURCE.permissions = X.SEE_PERMS;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
const portalUploads = rateLimit({ windowMs: 60_000, limit: env.isTest ? 10000 : 30, standardHeaders: 'draft-7', legacyHeaders: false });

/**
 * Finance and credit (docs/CHANNEL_NETWORK_PLAN.md phase G; the brief's section 10): every credit
 * account on one page, requests for more credit and their decisions, and the history of each
 * account's changes. Staff read with billing.view (vendor accounts also need vendors.view) and decide
 * the requests to the company with billing.approve; a distributor decides its dealers' in its portal.
 * The action centre (/actions) lists what waits on the company from every source the person sees.
 */
export default {
  key: 'finance',
  feature: 'billing',
  paths: ['/finance', '/portal/finance', '/actions'],
  routes(r) {
    // ---------------------------------------------------------------- staff
    // G2: the dashboard and the aging by party (payables also need purchases.view).
    r.get('/finance/dashboard', VIEW, validate({ query: V.dashboard }), async (req, res) => ok(res, await financeDashboard(req.ctx, q(req))));
    r.get('/finance/aging', VIEW, validate({ query: V.aging }), async (req, res) => ok(res, await A.aging(req.ctx, q(req))));
    r.get('/finance/aging/export', VIEW, validate({ query: V.aging }), async (req, res) => csvOut(res, await A.agingCsv(req.ctx, q(req))));
    // G1: credit accounts, requests and their history.
    r.get('/finance/credit-accounts', VIEW, validate({ query: V.accounts }), async (req, res) => ok(res, await C.creditAccounts(req.ctx, q(req))));
    r.get('/finance/credit-history', VIEW, validate({ query: V.history }), async (req, res) => ok(res, await C.creditHistory(req.ctx, q(req))));
    r.get('/finance/credit-requests', VIEW, validate({ query: V.requests }), async (req, res) => ok(res, await C.listRequests(req.ctx, q(req))));
    r.get('/finance/credit-requests/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await C.getRequest(req.ctx, req.params.id)));
    r.post('/finance/credit-requests/:id/decide', APPROVE, validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await C.decideCompanyRequest(req.ctx, req.params.id, req.body)));

    // G3: the action centre, everything waiting on the company from the sources the person sees.
    r.get('/actions', ANY_SOURCE, validate({ query: V.actions }), async (req, res) => ok(res, await X.listActions(req.ctx, q(req))));
    r.get('/actions/mine-count', ANY_SOURCE, async (req, res) => ok(res, await X.myActionCount(req.ctx)));
    r.patch('/actions/:source/:id', ANY_SOURCE, validate({ params: V.actionParam, body: V.actionUpdate }), async (req, res) => ok(res, await X.updateAction(req.ctx, req.params.source, req.params.id, req.body)));
    r.post('/actions/:source/:id/decide', ANY_SOURCE, validate({ params: V.actionParam, body: V.actionDecide }), async (req, res) => ok(res, await X.decideAction(req.ctx, req.params.source, req.params.id, req.body)));

    // ---------------------------------------------------------------- the partner's portal
    r.get('/portal/finance/credit', TRADE, async (req, res) => ok(res, await C.portalCredit(req.ctx)));
    r.post('/portal/finance/files', TRADE, portalUploads, upload.single('file'), async (req, res) => created(res, await C.uploadCreditFile(req.ctx, req.file)));
    r.post('/portal/finance/credit-requests', TRADE, validate({ body: V.request }), async (req, res) => created(res, await C.raiseRequest(req.ctx, req.body)));
    r.post('/portal/finance/credit-requests/:id/withdraw', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await C.withdrawRequest(req.ctx, req.params.id)));
    r.post('/portal/finance/credit-requests/:id/decide', DIST, validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await C.decideDealerRequest(req.ctx, req.params.id, req.body)));
  },
  // The requests and the history of changes go with the billing data.
  wipe: [{ key: 'billing', models: ['PartnerCreditRequest', 'CreditChange', 'ActionItem'] }],
};
