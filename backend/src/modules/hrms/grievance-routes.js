import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import * as V from './grievance-validators.js';
import * as G from './grievance.js';
import { getSettings, putSettings } from './grievance-settings.js';
import { sendConfidential } from './confidential.js';

/**
 * Feedback, complaints and grievances (docs/HRMS_PLAN.md H2, docs/modules/hrms.md). Registered from index.js.
 *  - /hrms/my/feedback: every employee (hrms.self), their own tickets only;
 *  - /hrms/grievances: HR and the Super Admin (hrms.manage), the tickets the visibility rule lets them see.
 * `h` carries what index.js already built: the two permission guards and the paging reply.
 */
export function registerGrievanceRoutes(r, { manage, self, page }) {
  // ---------- Employees: send and follow their own tickets (hrms.self) ----------
  r.get('/hrms/my/feedback', self, validate({ query: V.myList }), async (req, res) => page(res, await G.myList(req.ctx, req.valid.query)));
  r.post('/hrms/my/feedback', self, validate({ body: V.submitBody }), async (req, res) => ok(res, await G.submit(req.ctx, req.body), undefined, 201));
  r.get('/hrms/my/feedback/:id', self, async (req, res) => ok(res, await G.myGet(req.ctx, req.params.id)));
  r.post('/hrms/my/feedback/:id/reply', self, validate({ body: V.replyBody }), async (req, res) => ok(res, await G.myReply(req.ctx, req.params.id, req.body)));
  r.post('/hrms/my/feedback/:id/acknowledge', self, async (req, res) => ok(res, await G.myAcknowledge(req.ctx, req.params.id)));
  r.post('/hrms/my/feedback/:id/reopen-request', self, validate({ body: V.reopenRequestBody }), async (req, res) => ok(res, await G.myReopenRequest(req.ctx, req.params.id, req.body)));
  r.get('/hrms/my/feedback/:id/files/:fileId', self, async (req, res) => sendConfidential(res, await G.myOpenFile(req.ctx, req.params.id, req.params.fileId)));

  // ---------- HR and the Super Admin: the grievance inbox (hrms.manage). Fixed paths come before :id ----------
  r.get('/hrms/grievances', manage, validate({ query: V.listQuery }), async (req, res) => page(res, await G.list(req.ctx, req.valid.query)));
  r.get('/hrms/grievances/export', manage, validate({ query: V.exportQuery }), async (req, res) => {
    const file = await G.exportCsv(req.ctx, req.valid.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Row-Count', String(file.rows));
    res.setHeader('X-Truncated', String(file.truncated));
    res.status(200).send(file.body);
  });
  r.get('/hrms/grievances/settings', manage, async (req, res) => ok(res, await getSettings(req.ctx)));
  r.put('/hrms/grievances/settings', manage, validate({ body: V.settingsBody }), async (req, res) => ok(res, await putSettings(req.ctx, req.body)));
  r.get('/hrms/grievances/:id', manage, async (req, res) => ok(res, await G.get(req.ctx, req.params.id)));
  r.patch('/hrms/grievances/:id', manage, validate({ body: V.triageBody }), async (req, res) => ok(res, await G.triage(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/assign', manage, validate({ body: V.assignBody }), async (req, res) => ok(res, await G.assign(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/status', manage, validate({ body: V.statusBody }), async (req, res) => ok(res, await G.setStatus(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/reply', manage, validate({ body: V.officerReply }), async (req, res) => ok(res, await G.reply(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/note', manage, validate({ body: V.noteBody }), async (req, res) => ok(res, await G.note(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/resolve', manage, validate({ body: V.resolveBody }), async (req, res) => ok(res, await G.resolve(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/close', manage, validate({ body: V.closeBody }), async (req, res) => ok(res, await G.close(req.ctx, req.params.id, req.body)));
  r.post('/hrms/grievances/:id/reopen/decide', manage, validate({ body: V.decideBody }), async (req, res) => ok(res, await G.decideReopen(req.ctx, req.params.id, req.body)));
  r.get('/hrms/grievances/:id/files/:fileId', manage, async (req, res) => sendConfidential(res, await G.openFile(req.ctx, req.params.id, req.params.fileId)));
}
