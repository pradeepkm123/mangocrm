// Granular permission catalogue. Keys are `<module>.<action>`.
export const MODULES = {
  dashboard: ['view'],
  leads: ['view', 'create', 'edit', 'delete', 'assign', 'import', 'export'],
  customers: ['view', 'create', 'edit', 'delete', 'export'],
  services: ['view', 'create', 'edit', 'delete', 'assign'],
  billing: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  products: ['view', 'create', 'edit', 'delete'],
  payments: ['view', 'create', 'delete'],
  tasks: ['view', 'create', 'edit', 'delete', 'assign'],
  team: ['view', 'create', 'edit', 'delete'],
  roles: ['manage'],
  reports: ['view', 'export'],
  settings: ['manage'],
  audit: ['view'],
};

export const ALL_PERMISSIONS = Object.entries(MODULES).flatMap(([m, acts]) => acts.map((a) => `${m}.${a}`));

const pick = (...prefixes) => ALL_PERMISSIONS.filter((p) => prefixes.some((x) => p === x || p.startsWith(x + '.')));
const without = (list, ...remove) => list.filter((p) => !remove.includes(p));

/**
 * System roles created for every tenant. `scope` controls record visibility:
 *   all  → every record in the tenant
 *   team → own records + records of users who report to this user
 *   own  → only records the user owns / is assigned to
 */
export const SYSTEM_ROLES = [
  { key: 'tenant_admin', name: 'Tenant Admin', scope: 'all', permissions: ALL_PERMISSIONS },
  {
    key: 'sales_manager', name: 'Sales Manager', scope: 'all',
    permissions: without(pick('dashboard', 'leads', 'customers', 'services', 'billing', 'products', 'payments', 'tasks', 'reports', 'team.view'), 'billing.delete'),
  },
  {
    key: 'team_leader', name: 'Team Leader', scope: 'team',
    permissions: without(pick('dashboard', 'leads', 'customers', 'services', 'tasks', 'reports.view', 'billing.view', 'products.view', 'team.view'), 'leads.delete', 'customers.delete', 'services.delete'),
  },
  {
    key: 'sales_executive', name: 'Sales Executive', scope: 'own',
    permissions: ['dashboard.view', 'leads.view', 'leads.create', 'leads.edit', 'customers.view', 'customers.create', 'customers.edit', 'tasks.view', 'tasks.create', 'tasks.edit', 'billing.view', 'billing.create', 'products.view'],
  },
  {
    key: 'support_executive', name: 'Support Executive', scope: 'all',
    permissions: ['dashboard.view', 'customers.view', 'customers.create', 'customers.edit', 'services.view', 'services.create', 'services.edit', 'services.assign', 'tasks.view', 'tasks.create', 'tasks.edit', 'payments.view'],
  },
  {
    key: 'technician', name: 'Technician', scope: 'own',
    permissions: ['services.view', 'services.edit', 'tasks.view', 'tasks.create', 'tasks.edit', 'customers.view'],
  },
  {
    key: 'read_only', name: 'Read-only User', scope: 'all',
    permissions: ALL_PERMISSIONS.filter((p) => p.endsWith('.view')),
  },
];

export const LEAD_STAGES = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost'];
export const OPEN_LEAD_STAGES = LEAD_STAGES.slice(0, 5);
export const LEAD_PRIORITIES = ['Hot', 'Warm', 'Cold'];
export const DEFAULT_LEAD_SOURCES = ['Website', 'Phone call', 'Walk-in', 'Referral', 'WhatsApp', 'Social media', 'Field visit', 'CSV import', 'Other'];

export const SERVICE_STATUSES = ['New', 'Assigned', 'In Progress', 'Work Pending', 'Awaiting Payment', 'Resolved', 'Cancelled'];
export const OPEN_SERVICE_STATUSES = ['New', 'Assigned', 'In Progress', 'Work Pending', 'Awaiting Payment'];

export const DOC_TYPES = ['quotation', 'proforma', 'invoice', 'challan', 'credit_note'];
export const DOC_PREFIX = { quotation: 'QT', proforma: 'PI', invoice: 'INV', challan: 'DC', credit_note: 'CN' };

export const PLANS = {
  trial: { name: 'Trial', maxUsers: 5, modules: ['leads', 'service', 'billing'] },
  starter: { name: 'Starter', maxUsers: 10, modules: ['leads', 'service', 'billing'] },
  growth: { name: 'Growth', maxUsers: 50, modules: ['leads', 'service', 'billing', 'automation'] },
  enterprise: { name: 'Enterprise', maxUsers: 1000, modules: ['leads', 'service', 'billing', 'automation', 'ai'] },
};
