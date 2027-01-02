import { BillingDoc, Customer, Lead, Service } from '../models/index.js';
import { Purchase } from '../modules/billing-plus/model.js';
import { WarrantyCase } from '../modules/serviceops/model.js';
import { Project, PROJECT_SCOPE } from '../modules/projects/model.js';
import { can, hasFeature, scopeFilter } from '../middleware/auth.js';

/**
 * What each record's own page asks of a login: a permission, a plan feature and the role's record scope (the same
 * three the page's route and service apply). A screen often names a record its reader may not open (another
 * person's lead, another crew's ticket, another branch's bill); the server says so, and the screen shows the name
 * without a link that only leads to an error.
 */
const PAGES = {
  lead: { model: Lead, perm: 'leads.view', feature: 'leads', scope: ['assigneeId', 'ownerId'] },
  customer: { model: Customer, perm: 'customers.view' },
  service: { model: Service, perm: 'services.view', feature: 'service', scope: ['technicianId', 'helperId', 'createdBy'] },
  warranty: { model: WarrantyCase, perm: 'warranty.view', feature: 'service', scope: ['engineerId', 'createdBy'] },
  doc: { model: BillingDoc, perm: 'billing.view', feature: 'billing' },
  purchase: { model: Purchase, perm: 'purchases.view', feature: 'billing' },
  project: { model: Project, perm: 'projects.view', feature: 'leads', scope: PROJECT_SCOPE },
};

/** The ids, of those given, whose own page this login can open. The tenant and branch narrowing is the usual one. */
export async function openableIds(ctx, kind, ids) {
  const rule = PAGES[kind];
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (!rule || !wanted.length || !can(ctx, rule.perm) || (rule.feature && !hasFeature(ctx, rule.feature))) return new Set();
  const rows = await rule.model
    .find({ tenantId: ctx.tenantId, _id: { $in: wanted }, ...(rule.scope ? scopeFilter(ctx, rule.scope) : {}) })
    .select('_id')
    .lean();
  return new Set(rows.map((r) => String(r._id)));
}
