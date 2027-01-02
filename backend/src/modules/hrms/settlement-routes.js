import * as V from './settlement-validators.js';
import * as S from './settlement.js';
import { recordPayment } from './settlement-pay.js';
import { makeStatement, openStatement } from './settlement-statement.js';
import { retryFinance } from './settlement-finance.js';
import { settlementSettingsView, saveSettlementSettings } from './settlement-settings.js';
import { sendConfidential } from './confidential.js';

/**
 * The full and final settlement (docs/HRMS_PLAN.md H5, docs/modules/hrms.md). Registered from index.js. HR and the Super Admin only
 * (hrms.manage, the `manage` guard index.js built): the employee whose exit it is has no page and no route. Fixed paths come
 * before `/hrms/settlements/:id`; the path parameter is only ever `:id`. The steps only the Super Admin may take look the settlement
 * up first (a missing one is a 404) and then refuse anyone else. Money is rupees in requests and integer paise in answers.
 */
export function registerSettlementRoutes(r, { manage, validate, ok, page }) {
  // ---------- Settings and the list (fixed paths) ----------
  r.get('/hrms/settlements/settings', manage, async (req, res) => ok(res, await settlementSettingsView(req.ctx)));
  r.put('/hrms/settlements/settings', manage, validate({ body: V.settingsBody }), async (req, res) => ok(res, await saveSettlementSettings(req.ctx, req.body)));
  r.get('/hrms/settlements', manage, validate({ query: V.listQuery }), async (req, res) => page(res, await S.list(req.ctx, req.valid.query)));

  // ---------- Starting ----------
  r.post('/hrms/exits/:id/settlement', manage, validate({ body: V.emptyBody }), async (req, res) => ok(res, await S.create(req.ctx, req.params.id), undefined, 201));

  // ---------- One settlement ----------
  r.get('/hrms/settlements/:id', manage, async (req, res) => ok(res, await S.get(req.ctx, req.params.id)));
  r.put('/hrms/settlements/:id/lines', manage, validate({ body: V.linesBody }), async (req, res) => ok(res, await S.editLines(req.ctx, req.params.id, req.body)));
  r.post('/hrms/settlements/:id/recalculate', manage, validate({ body: V.recalcBody }), async (req, res) => ok(res, await S.recalculate(req.ctx, req.params.id, req.body)));
  r.post('/hrms/settlements/:id/verify', manage, validate({ body: V.verifyBody }), async (req, res) => ok(res, await S.verify(req.ctx, req.params.id, req.body)));
  r.post('/hrms/settlements/:id/hr-approve', manage, validate({ body: V.approveBody }), async (req, res) => ok(res, await S.hrApprove(req.ctx, req.params.id, req.body)));
  r.post('/hrms/settlements/:id/approve', manage, validate({ body: V.approveBody }), async (req, res) => ok(res, await S.saApprove(req.ctx, req.params.id, req.body)));
  r.post('/hrms/settlements/:id/payment', manage, validate({ body: V.paymentBody }), async (req, res) => ok(res, await recordPayment(req.ctx, req.params.id, req.body)));
  r.post('/hrms/settlements/:id/finance', manage, validate({ body: V.emptyBody }), async (req, res) => ok(res, await retryFinance(req.ctx, req.params.id)));
  r.post('/hrms/settlements/:id/statement', manage, validate({ body: V.statementBody }), async (req, res) => ok(res, await makeStatement(req.ctx, req.params.id, req.body), undefined, 201));
  r.get('/hrms/settlements/:id/statement/open', manage, validate({ query: V.openQuery }), async (req, res) => sendConfidential(res, await openStatement(req.ctx, req.params.id, req.valid.query)));
  r.post('/hrms/settlements/:id/cancel', manage, validate({ body: V.cancelBody }), async (req, res) => ok(res, await S.cancel(req.ctx, req.params.id, req.body)));
}
