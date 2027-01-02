import * as V from './assets-validators.js';
import * as R from './assets.js';
import * as Assign from './assets-assign.js';
import * as Repair from './assets-repair.js';
import * as Audits from './assets-audits.js';
import * as Reports from './assets-reports.js';
import { assetSettingsView, saveAssetSettings } from './assets-settings.js';
import { sendConfidential } from './confidential.js';

/**
 * Company assets (docs/HRMS_PLAN.md H6, docs/modules/hrms.md). Registered from index.js. HR and the Super Admin only
 * (hrms.manage, the `manage` guard index.js built): an employee has no asset page, so there is no hrms.self route here.
 * Fixed paths come before `/hrms/assets/:id`, and the path parameters are only ever `:id` and `:fileId`.
 */
export function registerAssetRoutes(r, { manage, validate, ok, page }) {
  // ---------- Reports and settings (fixed paths) ----------
  r.get('/hrms/assets/dashboard', manage, validate({ query: V.dashboardQuery }), async (req, res) => ok(res, await Reports.dashboard(req.ctx, req.valid.query)));
  r.get('/hrms/assets/condition-report', manage, validate({ query: V.conditionQuery }), async (req, res) => ok(res, await Reports.conditionReport(req.ctx, req.valid.query)));
  r.get('/hrms/assets/warranty', manage, validate({ query: V.warrantyQuery }), async (req, res) => page(res, await Reports.warrantyReport(req.ctx, req.valid.query)));
  r.get('/hrms/assets/replacement-plan', manage, validate({ query: V.planQuery }), async (req, res) => page(res, await Reports.replacementPlan(req.ctx, req.valid.query)));
  r.get('/hrms/assets/book-value', manage, validate({ query: V.bookValueQuery }), async (req, res) => page(res, await Reports.bookValueReport(req.ctx, req.valid.query)));
  r.get('/hrms/assets/settings', manage, async (req, res) => ok(res, await assetSettingsView(req.ctx)));
  r.put('/hrms/assets/settings', manage, validate({ body: V.settingsBody }), async (req, res) => ok(res, await saveAssetSettings(req.ctx, req.body)));
  r.get('/hrms/assets/reconcile', manage, validate({ query: V.reconcileQuery }), async (req, res) => ok(res, (await Audits.reconcile(req.ctx, req.valid.query.userId)).data));

  // ---------- Physical verification ----------
  r.get('/hrms/assets/audits', manage, validate({ query: V.auditList }), async (req, res) => page(res, await Audits.list(req.ctx, req.valid.query)));
  r.post('/hrms/assets/audits', manage, validate({ body: V.createAudit }), async (req, res) => { const out = await Audits.create(req.ctx, req.body); ok(res, out.data, out.meta, 201); });
  r.get('/hrms/assets/audits/:id', manage, validate({ query: V.auditQuery }), async (req, res) => page(res, await Audits.get(req.ctx, req.params.id, req.valid.query)));
  r.put('/hrms/assets/audits/:id/lines', manage, validate({ body: V.marksBody }), async (req, res) => page(res, await Audits.mark(req.ctx, req.params.id, req.body)));
  r.post('/hrms/assets/audits/:id/close', manage, validate({ body: V.closeAuditBody }), async (req, res) => page(res, await Audits.close(req.ctx, req.params.id, req.body)));

  // ---------- Assignments: handover, acknowledgment, return ----------
  r.get('/hrms/assets/assignments', manage, validate({ query: V.assignmentList }), async (req, res) => page(res, await Assign.listAssignments(req.ctx, req.valid.query)));
  r.get('/hrms/assets/assignments/:id', manage, async (req, res) => ok(res, await Assign.getAssignment(req.ctx, req.params.id)));
  r.post('/hrms/assets/assignments/:id/acknowledge', manage, validate({ body: V.ackBody }), async (req, res) => ok(res, await Assign.acknowledge(req.ctx, req.params.id, req.body)));
  r.post('/hrms/assets/assignments/:id/handover', manage, validate({ query: V.formQuery }), async (req, res) => ok(res, await Assign.makeForm(req.ctx, req.params.id, req.valid.query), undefined, 201));
  r.get('/hrms/assets/assignments/:id/handover', manage, validate({ query: V.formQuery }), async (req, res) => sendConfidential(res, await Assign.openForm(req.ctx, req.params.id, req.valid.query)));
  r.post('/hrms/assets/assignments/:id/return', manage, validate({ body: V.returnBody }), async (req, res) => ok(res, await Assign.recordReturn(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/assets/assignments/:id/approve-return', manage, validate({ body: V.approveBody }), async (req, res) => ok(res, await Assign.approveReturn(req.ctx, req.params.id, req.body)));
  r.post('/hrms/assets/assignments/:id/reject-return', manage, validate({ body: V.rejectBody }), async (req, res) => ok(res, await Assign.rejectReturn(req.ctx, req.params.id, req.body)));

  // ---------- Repairs ----------
  r.get('/hrms/assets/repairs', manage, validate({ query: V.repairList }), async (req, res) => page(res, await Repair.list(req.ctx, req.valid.query)));
  r.get('/hrms/assets/repairs/:id', manage, async (req, res) => ok(res, await Repair.get(req.ctx, req.params.id)));
  r.post('/hrms/assets/repairs/:id/start', manage, validate({ body: V.startRepairBody }), async (req, res) => ok(res, await Repair.start(req.ctx, req.params.id, req.body)));
  r.post('/hrms/assets/repairs/:id/replacement', manage, validate({ body: V.replacementBody }), async (req, res) => ok(res, await Assign.issueReplacement(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/assets/repairs/:id/complete', manage, validate({ body: V.completeRepairBody }), async (req, res) => ok(res, await Repair.complete(req.ctx, req.params.id, req.body)));
  r.post('/hrms/assets/repairs/:id/cancel', manage, validate({ body: V.cancelRepairBody }), async (req, res) => ok(res, await Repair.cancel(req.ctx, req.params.id, req.body)));

  // ---------- The register ----------
  r.get('/hrms/assets', manage, validate({ query: V.listQuery }), async (req, res) => page(res, await R.list(req.ctx, req.valid.query)));
  r.post('/hrms/assets', manage, validate({ body: V.registerBody }), async (req, res) => ok(res, await R.register(req.ctx, req.body), undefined, 201));
  r.get('/hrms/assets/:id', manage, async (req, res) => ok(res, await R.get(req.ctx, req.params.id)));
  r.patch('/hrms/assets/:id', manage, validate({ body: V.patchBody }), async (req, res) => ok(res, await R.update(req.ctx, req.params.id, req.body)));
  r.get('/hrms/assets/:id/history', manage, validate({ query: V.historyQuery }), async (req, res) => page(res, await R.history(req.ctx, req.params.id, req.valid.query)));
  r.post('/hrms/assets/:id/assign', manage, validate({ body: V.assignBody }), async (req, res) => ok(res, await Assign.assign(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/assets/:id/repairs', manage, validate({ body: V.raiseRepairBody }), async (req, res) => ok(res, await Repair.raise(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/assets/:id/status', manage, validate({ body: V.statusBody }), async (req, res) => ok(res, await R.setStatus(req.ctx, req.params.id, req.body)));
  r.post('/hrms/assets/:id/photos', manage, validate({ body: V.photosBody }), async (req, res) => ok(res, await R.addPhotos(req.ctx, req.params.id, req.body.fileIds), undefined, 201));
  r.delete('/hrms/assets/:id/photos/:fileId', manage, async (req, res) => ok(res, await R.removePhoto(req.ctx, req.params.id, req.params.fileId)));
  r.get('/hrms/assets/:id/files/:fileId', manage, async (req, res) => sendConfidential(res, await R.openFile(req.ctx, req.params.id, req.params.fileId)));

  // ---------- One employee's assets (a fixed prefix of its own: /hrms/employees is the directory of phase H3) ----------
  r.get('/hrms/employees/:id/assets', manage, validate({ query: V.employeeAssetsQuery }), async (req, res) => page(res, await R.employeeAssets(req.ctx, req.params.id, req.valid.query)));
}
