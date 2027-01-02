import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { requirePartner } from '../partners/service.js';
import { ok, ApiError } from '../../utils/errors.js';
import * as R from './reports.js';
import * as PR from './portal.js';
import { reportFile, sendFile } from './kit.js';
import { V } from './validators.js';

const q = (req) => req.valid?.query || req.query;
const VIEW = P('reports.view');
const TRADE = requirePartner('distributor', 'dealer');

/**
 * The reports centre (docs/CHANNEL_NETWORK_PLAN.md H4; the brief's 18 and 15.14): the company's
 * twenty-seven reports on its whole network, and each distributor's and dealer's own reports in its
 * portal. Every report can be printed and exported as CSV or Excel. Staff need reports.view and the
 * permission of the page each report's figures come from (reports.js); a file also needs
 * reports.export. A partner sees only its own records.
 */
export default {
  key: 'netreports',
  feature: 'billing',
  paths: ['/network-reports'],
  routes(r) {
    r.get('/network-reports', VIEW, async (req, res) => ok(res, R.allowedReports(req.ctx)));
    r.get('/network-reports/choices', VIEW, async (req, res) => ok(res, await R.choices(req.ctx)));
    r.get('/network-reports/:key', VIEW, validate({ params: V.keyParam, query: V.report }), async (req, res) => {
      const query = q(req);
      if (query.format && !req.ctx.permissions.has('reports.export')) throw ApiError.forbidden('Missing permission: reports.export');
      const report = await R.runReport(req.ctx, req.params.key, query);
      if (query.format) return sendFile(res, reportFile(report, query.format));
      return ok(res, report);
    });

    // A distributor's or dealer's own reports (its portal; /portal/trade/reports is its dashboard's charts).
    r.get('/portal/trade/business-reports', TRADE, async (req, res) => ok(res, await PR.portalReportList(req.ctx)));
    r.get('/portal/trade/business-reports/:key', TRADE, validate({ params: V.keyParam, query: V.portal }), async (req, res) => {
      const query = q(req);
      const report = await PR.runPortalReport(req.ctx, req.params.key, query);
      if (query.format) return sendFile(res, reportFile(report, query.format));
      return ok(res, report);
    });
  },
};
