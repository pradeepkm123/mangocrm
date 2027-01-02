import { requirePerm as P } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { layoutValidation } from './rules.js';
import * as S from './service.js';

/**
 * Dashboard layout: the Super Admin arranges their own dashboard (which widgets show, in what order, how
 * wide). Saved per person on the server, so it follows them to any device. It only hides, orders and sizes:
 * the backend keeps no list of widgets and the layout gives access to nothing. A personal preference, so
 * no audit row. See docs/modules/dashboard-layout.md.
 */

/** Super Admin only, checked before anything else so the refusal says why (and before the body is read). */
const superAdminOnly = (req, _res, next) => {
  try { S.assertSuperAdmin(req.ctx); next(); } catch (e) { next(e); }
};
superAdminOnly.note = 'Super Admin only (role tenant_admin); any other account gets 403'; // read by the OpenAPI generator

export default {
  key: 'dashlayout',
  paths: ['/dashboard/layout'],
  routes(r) {
    r.get('/dashboard/layout', P('dashboard.view'), async (req, res) => ok(res, await S.read(req.ctx)));
    r.put('/dashboard/layout', superAdminOnly, P('dashboard.view'), layoutValidation, async (req, res) => ok(res, await S.save(req.ctx, req.body)));
    r.delete('/dashboard/layout', superAdminOnly, P('dashboard.view'), async (req, res) => ok(res, await S.reset(req.ctx)));
  },
  // A layout is one person's preference: a backup holds the layouts only for the Super Admin who downloads it.
  backupFilters: { DashboardLayout: async (ctx) => (S.isSuperAdmin(ctx) ? { tenantId: ctx.tenantId } : { userId: ctx.userId }) },
};
