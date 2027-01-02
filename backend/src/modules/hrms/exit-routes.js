import * as V from './exit-validators.js';
import * as X from './exit.js';
import * as Lists from './exit-lists.js';
import * as Handover from './exit-handover.js';
import * as Interview from './exit-interview.js';
import { setItem, pendingList } from './exit-clearance.js';
import { makeLetter } from './exit-letters.js';
import { complete } from './exit-complete.js';
import { exitSettingsView, saveExitSettings } from './exit-settings.js';
import { sendConfidential } from './confidential.js';

/**
 * Resignation, notice, exit clearance, handover, exit interview, letters and closing (docs/HRMS_PLAN.md H4,
 * docs/modules/hrms.md). Registered from index.js. HR and the Super Admin only (hrms.manage, the `manage` guard
 * index.js built): the employee whose exit it is has no page and no route. Fixed paths come before
 * `/hrms/exits/:id`, and the path parameters are only ever `:id`, `:key` and `:fileId`. Steps that only the Super Admin
 * may take (approve, waive the notice, close before everything is done) look the case up first (a missing one is a 404)
 * and then refuse anyone else.
 */
export function registerExitRoutes(r, { manage, validate, ok, page }) {
  // ---------- Lists and settings (fixed paths) ----------
  r.get('/hrms/exits/notice', manage, validate({ query: V.noticeQuery }), async (req, res) => page(res, await Lists.noticeList(req.ctx, req.valid.query)));
  r.get('/hrms/exits/clearance', manage, validate({ query: V.clearanceQuery }), async (req, res) => page(res, await pendingList(req.ctx, req.valid.query)));
  r.get('/hrms/exits/interviews', manage, validate({ query: V.interviewsQuery }), async (req, res) => page(res, await Lists.interviewList(req.ctx, req.valid.query)));
  r.get('/hrms/exits/settings', manage, async (req, res) => ok(res, await exitSettingsView(req.ctx)));
  r.put('/hrms/exits/settings', manage, validate({ body: V.settingsBody }), async (req, res) => ok(res, await saveExitSettings(req.ctx, req.body)));

  // ---------- Cases ----------
  r.get('/hrms/exits', manage, validate({ query: V.listQuery }), async (req, res) => page(res, await X.list(req.ctx, req.valid.query)));
  r.post('/hrms/exits', manage, validate({ body: V.recordBody }), async (req, res) => ok(res, await X.create(req.ctx, req.body), undefined, 201));
  r.get('/hrms/exits/:id', manage, async (req, res) => ok(res, await X.get(req.ctx, req.params.id)));
  r.patch('/hrms/exits/:id', manage, validate({ body: V.patchBody }), async (req, res) => ok(res, await X.update(req.ctx, req.params.id, req.body)));
  r.post('/hrms/exits/:id/review', manage, validate({ body: V.reviewBody }), async (req, res) => ok(res, await X.review(req.ctx, req.params.id, req.body)));
  r.post('/hrms/exits/:id/approve', manage, validate({ body: V.approveBody }), async (req, res) => ok(res, await X.approve(req.ctx, req.params.id, req.body)));
  r.post('/hrms/exits/:id/notes', manage, validate({ body: V.noteBody }), async (req, res) => ok(res, await X.addNote(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/exits/:id/waive-notice', manage, validate({ body: V.waiveBody }), async (req, res) => ok(res, await X.waiveNotice(req.ctx, req.params.id, req.body)));
  r.post('/hrms/exits/:id/withdraw', manage, validate({ body: V.withdrawBody }), async (req, res) => ok(res, await X.withdraw(req.ctx, req.params.id, req.body)));

  // ---------- Clearance and handover ----------
  r.put('/hrms/exits/:id/clearance/:key', manage, validate({ body: V.itemBody }), async (req, res) => ok(res, await setItem(req.ctx, req.params.id, req.params.key, req.body)));
  r.get('/hrms/exits/:id/handover', manage, validate({ query: V.handoverQuery }), async (req, res) => page(res, await Handover.handover(req.ctx, req.params.id, req.valid.query)));
  r.post('/hrms/exits/:id/handover/reassign', manage, validate({ body: V.reassignBody }), async (req, res) => ok(res, await Handover.reassign(req.ctx, req.params.id, req.body)));

  // ---------- Exit interview ----------
  r.get('/hrms/exits/:id/interview', manage, validate({ query: V.interviewReadQuery }), async (req, res) => sendConfidential(res, await Interview.getInterview(req.ctx, req.params.id, req.valid.query)));
  r.put('/hrms/exits/:id/interview', manage, validate({ body: V.interviewBody }), async (req, res) => ok(res, await Interview.saveInterview(req.ctx, req.params.id, req.body)));
  r.post('/hrms/exits/:id/interview/schedule', manage, validate({ body: V.scheduleBody }), async (req, res) => ok(res, await Interview.scheduleInterview(req.ctx, req.params.id, req.body)));

  // ---------- Letters, closing, papers ----------
  r.post('/hrms/exits/:id/letters', manage, validate({ body: V.lettersBody }), async (req, res) => ok(res, await makeLetter(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/exits/:id/complete', manage, validate({ body: V.completeBody }), async (req, res) => ok(res, await complete(req.ctx, req.params.id, req.body)));
  r.post('/hrms/exits/:id/files', manage, validate({ body: V.filesBody }), async (req, res) => ok(res, await X.addFiles(req.ctx, req.params.id, req.body), undefined, 201));
  r.get('/hrms/exits/:id/files/:fileId', manage, async (req, res) => sendConfidential(res, await X.openFile(req.ctx, req.params.id, req.params.fileId)));
}
