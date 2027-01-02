import { accessOverview } from './access.js';

/**
 * Who holds the HR lock (docs/HRMS_PLAN.md H7, docs/modules/hrms.md "Phase H7"): one read-only route, for HR and the Super Admin
 * (hrms.manage, the `manage` guard index.js built). The roles and permissions themselves are changed where they always were
 * (Roles & features, Team) by the Super Admin; nothing is written from here.
 */
export function registerAccessRoutes(r, { manage, ok }) {
  r.get('/hrms/access', manage, async (req, res) => ok(res, await accessOverview(req.ctx)));
}
