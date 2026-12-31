import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { report, person, history } from './service.js';

const ymd = fields.day('Use a date like 2026-12-01');
const range = z.object({ from: ymd.optional(), to: ymd.optional() });
const params = z.object({ userId: z.string().regex(/^[a-f0-9]{24}$/i, 'Unknown person') });

/**
 * Staff report (Team performance): how much each person did between two days — leads, quotations,
 * invoices, calls, tickets, services, warranty cases, money collected, field visits, travel and
 * attendance — with one person's records and their day-by-day history. Needs reports.view; every
 * figure also needs the permission and plan feature of the screen it comes from (service.js).
 */
export default {
  key: 'staffreport',
  paths: ['/staff-report'],
  routes(r) {
    r.get('/staff-report', P('reports.view'), validate({ query: range }), async (req, res) => ok(res, await report(req.ctx, req.valid.query)));
    r.get('/staff-report/people/:userId', P('reports.view'), validate({ params, query: range }), async (req, res) => ok(res, await person(req.ctx, req.params.userId, req.valid.query)));
    r.get('/staff-report/people/:userId/history', P('reports.view'), validate({ params, query: range }), async (req, res) => ok(res, await history(req.ctx, req.params.userId, req.valid.query)));
  },
};
