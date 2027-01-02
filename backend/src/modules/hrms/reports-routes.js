import * as V from './reports-validators.js';
import { catalogue, runReport, exportReport } from './reports.js';

/**
 * HR reports (docs/HRMS_PLAN.md H7, docs/modules/hrms.md). Registered from index.js. HR and the Super Admin only
 * (hrms.manage, the `manage` guard index.js built): managers, Finance and every employee get 403, partners nothing.
 * `/hrms/reports/:key/export` is a different depth from `/hrms/reports/:key`, so neither shadows the other.
 */
export function registerReportRoutes(r, { manage, validate, ok, page }) {
  r.get('/hrms/reports', manage, async (req, res) => ok(res, catalogue()));
  r.get('/hrms/reports/:key', manage, validate({ query: V.runQuery }), async (req, res) => page(res, await runReport(req.ctx, req.params.key, req.valid.query)));
  r.get('/hrms/reports/:key/export', manage, validate({ query: V.exportQuery }), async (req, res) => {
    const file = await exportReport(req.ctx, req.params.key, req.valid.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Row-Count', String(file.rows));
    res.setHeader('X-Truncated', String(file.truncated));
    res.status(200).send(file.body);
  });
}
