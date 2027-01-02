import * as V from './policies-validators.js';
import * as P from './policies.js';
import { settingsOverview } from './policies-settings.js';
import { sendConfidential } from './confidential.js';

/**
 * The HR policy library and the settings overview (docs/HRMS_PLAN.md H7, docs/modules/hrms.md). Registered from index.js. HR and
 * the Super Admin only (hrms.manage, the `manage` guard index.js built): there is NO employee route, and nobody is notified. A policy
 * reaches employees only through a Company News announcement HR writes. Fixed paths come before `/hrms/policies/:id`.
 */
export function registerPolicyRoutes(r, { manage, validate, ok, page }) {
  r.get('/hrms/policies/settings', manage, async (req, res) => ok(res, await settingsOverview(req.ctx)));
  r.get('/hrms/policies', manage, validate({ query: V.listQuery }), async (req, res) => page(res, await P.list(req.ctx, req.valid.query)));
  r.post('/hrms/policies', manage, validate({ body: V.createBody }), async (req, res) => ok(res, await P.create(req.ctx, req.body), undefined, 201));
  r.get('/hrms/policies/:id', manage, async (req, res) => ok(res, await P.get(req.ctx, req.params.id)));
  r.patch('/hrms/policies/:id', manage, validate({ body: V.patchBody }), async (req, res) => ok(res, await P.update(req.ctx, req.params.id, req.body)));
  r.post('/hrms/policies/:id/versions', manage, validate({ body: V.versionBody }), async (req, res) => ok(res, await P.addVersion(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/policies/:id/status', manage, validate({ body: V.statusBody }), async (req, res) => ok(res, await P.setStatus(req.ctx, req.params.id, req.body)));
  r.get('/hrms/policies/:id/versions/:n/file', manage, async (req, res) => sendConfidential(res, await P.openVersion(req.ctx, req.params.id, req.params.n)));
  r.get('/hrms/policies/:id/history', manage, validate({ query: V.historyQuery }), async (req, res) => page(res, await P.history(req.ctx, req.params.id, req.valid.query)));
}
