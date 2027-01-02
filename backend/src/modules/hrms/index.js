import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import * as V from './validators.js';
import * as A from './announcements.js';
import * as E from './events.js';
import { history } from './history.js';
import { overview } from './overview.js';
import { runEngagement } from './jobs.js';
import { registerGrievanceRoutes } from './grievance-routes.js';
import { backupFilters } from './documents-backup.js';
import { registerDocumentRoutes } from './documents-routes.js';
import { registerAssetRoutes, assetJobs, withAssetFilters } from './assets-index.js';
import { registerExitRoutes, exitJobs, withExitFilters } from './exit-index.js';
import { registerSettlementRoutes, withSettlementFilters } from './settlement-index.js';
import { registerReportRoutes } from './reports-routes.js';
import { registerPolicyRoutes } from './policies-routes.js';
import { registerAccessRoutes } from './access-routes.js';
import { withPolicyFilters } from './policies-backup.js';
import { withNewsFilters } from './news-backup.js';
import { noStore } from './no-store.js';

/** Answers a list: the data and its paging. */
const page = (res, r) => ok(res, r.data, r.meta);

/**
 * Advanced HRMS (docs/HRMS_PLAN.md, docs/modules/hrms.md). Plan feature `attendance` (HR is on every plan that
 * has HR). Two permissions and nothing else:
 *  - hrms.manage: HR and the Super Admin only (ROLE_ONLY): every administrative page and endpoint.
 *  - hrms.self: every employee: read company news and events addressed to them, acknowledge, comment, answer
 *    invitations (and, in a later phase, send feedback and confidential complaints). Never a partner login.
 * Phase H0: the audit history, the overview and the confidential-file guard (confidential.js). Phase H1:
 * announcements and events. Employees' own routes live under /hrms/my so that a manage route is never one
 * path-guess away from an employee route.
 */
export default {
  key: 'hrms',
  feature: 'attendance',
  paths: ['/hrms'],
  routes(r) {
    const manage = P('hrms.manage');
    const self = P('hrms.self');

    // Every answer under /hrms (lists, records, errors, whichever area adds a route later) is `private, no-store`: the HR module's JSON
    // holds names, pay and complaints, and a browser must not keep a copy of it on a shared computer. Mounted ONCE, here, before every
    // area's routes, so a new route cannot forget it. A route that sends its own headers (a CSV) sets them afterwards.
    r.use('/hrms', noStore);

    // ---------- HR landing page and audit history ----------
    r.get('/hrms/overview', manage, async (req, res) => ok(res, await overview(req.ctx)));
    r.get('/hrms/audit', manage, validate({ query: V.auditQuery }), async (req, res) => page(res, await history(req.ctx, req.valid.query)));

    // ---------- Announcements: HR ----------
    r.get('/hrms/announcements', manage, validate({ query: V.postList }), async (req, res) => page(res, await A.list(req.ctx, req.valid.query)));
    r.post('/hrms/announcements', manage, validate({ body: V.createPost }), async (req, res) => ok(res, await A.create(req.ctx, req.body), undefined, 201));
    r.get('/hrms/announcements/:id', manage, async (req, res) => ok(res, await A.get(req.ctx, req.params.id)));
    r.patch('/hrms/announcements/:id', manage, validate({ body: V.patchPost }), async (req, res) => ok(res, await A.update(req.ctx, req.params.id, req.body)));
    r.delete('/hrms/announcements/:id', manage, async (req, res) => { await A.remove(req.ctx, req.params.id); res.status(204).end(); });
    r.post('/hrms/announcements/:id/publish', manage, validate({ body: V.publishBody }), async (req, res) => ok(res, await A.publish(req.ctx, req.params.id, { at: req.body.at || null })));
    r.post('/hrms/announcements/:id/unschedule', manage, async (req, res) => ok(res, await A.unschedule(req.ctx, req.params.id)));
    r.post('/hrms/announcements/:id/archive', manage, async (req, res) => ok(res, await A.archive(req.ctx, req.params.id)));
    r.post('/hrms/announcements/:id/restore', manage, async (req, res) => ok(res, await A.restore(req.ctx, req.params.id)));
    r.get('/hrms/announcements/:id/tracking', manage, validate({ query: V.trackingQuery }), async (req, res) => page(res, await A.tracking(req.ctx, req.params.id, req.valid.query)));
    r.post('/hrms/announcements/:id/remind', manage, async (req, res) => ok(res, await A.remind(req.ctx, req.params.id)));
    r.get('/hrms/announcements/:id/comments', manage, validate({ query: V.pageQuery }), async (req, res) => page(res, await A.managerComments(req.ctx, req.params.id, req.valid.query)));
    r.delete('/hrms/announcements/:id/comments/:commentId', manage, async (req, res) => { await A.removeAnyComment(req.ctx, req.params.id, req.params.commentId); res.status(204).end(); });

    // ---------- Events: HR ----------
    r.get('/hrms/events', manage, validate({ query: V.eventList }), async (req, res) => page(res, await E.list(req.ctx, req.valid.query)));
    r.post('/hrms/events', manage, validate({ body: V.createEvent }), async (req, res) => ok(res, await E.create(req.ctx, req.body), undefined, 201));
    r.get('/hrms/events/:id', manage, async (req, res) => ok(res, await E.get(req.ctx, req.params.id)));
    r.patch('/hrms/events/:id', manage, validate({ body: V.patchEvent }), async (req, res) => ok(res, await E.update(req.ctx, req.params.id, req.body)));
    r.delete('/hrms/events/:id', manage, async (req, res) => { await E.remove(req.ctx, req.params.id); res.status(204).end(); });
    r.post('/hrms/events/:id/publish', manage, validate({ body: V.publishBody }), async (req, res) => ok(res, await E.publish(req.ctx, req.params.id, { at: req.body.at || null })));
    r.post('/hrms/events/:id/unschedule', manage, async (req, res) => ok(res, await E.unschedule(req.ctx, req.params.id)));
    r.post('/hrms/events/:id/cancel', manage, validate({ body: V.cancelBody }), async (req, res) => ok(res, await E.cancel(req.ctx, req.params.id, req.body)));
    r.post('/hrms/events/:id/archive', manage, async (req, res) => ok(res, await E.archive(req.ctx, req.params.id)));
    r.post('/hrms/events/:id/restore', manage, async (req, res) => ok(res, await E.restore(req.ctx, req.params.id)));
    r.get('/hrms/events/:id/invitees', manage, validate({ query: V.inviteesQuery }), async (req, res) => page(res, await E.invitees(req.ctx, req.params.id, req.valid.query)));
    r.put('/hrms/events/:id/attendance', manage, validate({ body: V.attendanceBody }), async (req, res) => ok(res, await E.markAttendance(req.ctx, req.params.id, req.body.marks)));
    r.post('/hrms/events/:id/photos', manage, validate({ body: V.photosBody }), async (req, res) => ok(res, await E.addPhotos(req.ctx, req.params.id, req.body.fileIds), undefined, 201));
    r.delete('/hrms/events/:id/photos/:fileId', manage, async (req, res) => ok(res, await E.removePhoto(req.ctx, req.params.id, req.params.fileId)));

    // ---------- Employees: company updates and events (hrms.self) ----------
    r.get('/hrms/my/updates', self, validate({ query: V.feedQuery }), async (req, res) => page(res, await A.feed(req.ctx, req.valid.query)));
    r.get('/hrms/my/updates/:id', self, async (req, res) => ok(res, await A.open(req.ctx, req.params.id)));
    r.post('/hrms/my/updates/:id/acknowledge', self, async (req, res) => ok(res, await A.acknowledge(req.ctx, req.params.id)));
    r.get('/hrms/my/updates/:id/comments', self, validate({ query: V.pageQuery }), async (req, res) => page(res, await A.comments(req.ctx, req.params.id, req.valid.query)));
    r.post('/hrms/my/updates/:id/comments', self, validate({ body: V.commentBody }), async (req, res) => ok(res, await A.addComment(req.ctx, req.params.id, req.body.text), undefined, 201));
    r.delete('/hrms/my/updates/:id/comments/:commentId', self, async (req, res) => { await A.removeOwnComment(req.ctx, req.params.id, req.params.commentId); res.status(204).end(); });
    r.get('/hrms/my/events', self, validate({ query: V.myEventsQuery }), async (req, res) => page(res, await E.myEvents(req.ctx, req.valid.query)));
    r.get('/hrms/my/events/:id', self, async (req, res) => ok(res, await E.myEvent(req.ctx, req.params.id)));
    r.put('/hrms/my/events/:id/rsvp', self, validate({ body: V.rsvpBody }), async (req, res) => ok(res, await E.rsvp(req.ctx, req.params.id, req.body)));

    // ---------- Feedback, complaints and grievances (phase H2): /hrms/my/feedback and /hrms/grievances ----------
    registerGrievanceRoutes(r, { manage, self, page });

    // ---------- Employee documents, templates, payslip files and the directory (phase H3): /hrms/documents, /hrms/templates, /hrms/payslips, /hrms/employees ----------
    registerDocumentRoutes(r, { manage, validate, ok, page });

    // ---------- Company assets (phase H6): /hrms/assets and /hrms/employees/:id/assets ----------
    registerAssetRoutes(r, { manage, validate, ok, page });

    // ---------- Resignation, notice, exit clearance, handover, exit interview and closing (phase H4): /hrms/exits ----------
    registerExitRoutes(r, { manage, validate, ok, page });

    // ---------- Full and final settlement (phase H5): /hrms/settlements and /hrms/exits/:id/settlement ----------
    registerSettlementRoutes(r, { manage, validate, ok, page });

    // ---------- HR reports and their CSV exports (phase H7): /hrms/reports ----------
    registerReportRoutes(r, { manage, validate, ok, page });

    // ---------- HR policy library and the settings overview (phase H7): /hrms/policies ----------
    registerPolicyRoutes(r, { manage, validate, ok, page });

    // ---------- Who holds the HR lock, read only (phase H7): /hrms/access ----------
    registerAccessRoutes(r, { manage, ok });
  },
  jobs: [{ name: 'hrms.engagement', everyMs: 60_000, run: runEngagement }, ...assetJobs, ...exitJobs],
  // A backup holds only the complaint tickets (grievance-backup.js), the employee papers (documents-backup.js) and the news and events (news-backup.js) its downloader may read, with their files and traces.
  backupFilters: withNewsFilters(withPolicyFilters(withSettlementFilters(withExitFilters(withAssetFilters(backupFilters))))),
  seed: async ({ users, ctxFor }) => {
    const { seedHrms } = await import('./seed.js');
    await seedHrms({ users, ctxFor });
    const { seedGrievances } = await import('./grievance-seed.js');
    await seedGrievances({ users, ctxFor });
    const { seedAssets } = await import('./assets-seed.js');
    await seedAssets({ users, ctxFor });
    const { seedExits } = await import('./exit-seed.js');
    await seedExits({ users, ctxFor });
    const { seedSettlements } = await import('./settlement-seed.js');
    await seedSettlements({ users, ctxFor });
  },
};
