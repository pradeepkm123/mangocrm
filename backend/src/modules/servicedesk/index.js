import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { crewMember, overview, thisMonth } from './service.js';

/** A calendar month, 'YYYY-MM', not after the current month (IST). */
const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM')
  .refine((m) => m >= '2000-01', 'Month is too far back')
  .refine((m) => m <= thisMonth(), 'Month cannot be in the future');
const query = z.object({ month: month.optional() });

/**
 * Dashboard → Service desk: live ticket tiles, the last 14 days, open tickets, issue types,
 * technician workload and the latest tickets for anyone who sees services; money received and
 * service-charge collection with payments.view or billing.view; the "Technicians & helpers" table
 * and each person's open jobs with services.assign. Read only. Gated by the `service` plan feature
 * (the module's path) and by permission per route; tenant, record scope and branch are applied in
 * service.js.
 */
export default {
  key: 'servicedesk',
  feature: 'service',
  paths: ['/dashboard/service-desk'],
  routes(r) {
    r.get('/dashboard/service-desk', P('services.view'), validate({ query }), async (req, res) => ok(res, await overview(req.ctx, req.valid.query)));
    r.get('/dashboard/service-desk/crew/:userId', P('services.view', 'services.assign'), validate({ query }), async (req, res) => ok(res, await crewMember(req.ctx, req.params.userId, req.valid.query)));
  },
};
