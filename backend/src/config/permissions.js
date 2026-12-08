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
  // settings.lists: edit the lead sources, interests and call-ignore reasons staff pick from.
  settings: ['manage', 'lists'],
  audit: ['view'],
  // ---- Phase 5+ modules (reference parity) ----
  attendance: ['mark', 'view_team', 'manage'],
  leave: ['apply', 'approve'],
  holidays: ['view', 'manage'],
  payroll: ['self', 'manage'],
  advances: ['manage'],
  field: ['use', 'view_team', 'manage'],
  calls: ['view', 'view_team', 'manage'],
  lead_lists: ['manage'],
  mail: ['use', 'manage'],
  chat: ['use'],
  whatsapp: ['view', 'send', 'bulk', 'templates', 'manage'],
  projects: ['view', 'create', 'edit', 'delete'],
  warranty: ['view', 'create', 'edit', 'delete'],
  materials: ['use', 'approve'],
  purchases: ['view', 'create', 'edit', 'delete'],
  expenses: ['view', 'create', 'edit', 'delete'],
  inventory: ['view', 'adjust'],
  vendors: ['view', 'create', 'edit', 'delete'],
  accounts: ['view', 'manage'],
};

export const ALL_PERMISSIONS = Object.entries(MODULES).flatMap(([m, acts]) => acts.map((a) => `${m}.${a}`));

const pick = (...prefixes) => ALL_PERMISSIONS.filter((p) => prefixes.some((x) => p === x || p.startsWith(x + '.')));
const without = (list, ...remove) => list.filter((p) => !remove.includes(p));

/**
 * Permissions introduced after the first release, granted to each system role by default.
 * Keyed by catalogue version so existing organizations can be upgraded once at boot
 * (see services/migrations.service.js). Tenant Admin always gets every permission and
 * Read-only every `.view` permission, so they are not listed.
 */
const SELF_SERVICE = ['attendance.mark', 'leave.apply', 'holidays.view', 'payroll.self', 'chat.use'];
export const PERM_VERSION = 4;
export const ROLE_ADDITIONS = {
  2: {
    sales_manager: [
      ...SELF_SERVICE, 'attendance.view_team', 'leave.approve', 'field.use', 'field.view_team', 'calls.view', 'calls.view_team', 'lead_lists.manage',
      'mail.use', 'whatsapp.view', 'whatsapp.send', 'whatsapp.bulk', 'whatsapp.templates', 'projects.view', 'projects.create', 'projects.edit', 'projects.delete',
      'warranty.view', 'materials.use', 'purchases.view', 'expenses.view', 'expenses.create', 'inventory.view', 'vendors.view', 'accounts.view',
    ],
    team_leader: [
      ...SELF_SERVICE, 'attendance.view_team', 'leave.approve', 'field.use', 'field.view_team', 'calls.view', 'calls.view_team',
      'mail.use', 'whatsapp.view', 'whatsapp.send', 'projects.view', 'projects.create', 'projects.edit', 'inventory.view',
    ],
    sales_executive: [...SELF_SERVICE, 'field.use', 'calls.view', 'mail.use', 'whatsapp.view', 'whatsapp.send', 'projects.view', 'inventory.view'],
    support_executive: [...SELF_SERVICE, 'calls.view', 'mail.use', 'whatsapp.view', 'whatsapp.send', 'warranty.view', 'warranty.create', 'warranty.edit', 'materials.use', 'inventory.view'],
    technician: [...SELF_SERVICE, 'field.use', 'materials.use', 'warranty.view', 'projects.view'],
    staff: [...SELF_SERVICE],
  },
  // Engineers in the field collect customers' products on site and open the warranty & service case themselves.
  3: {
    technician: ['warranty.create'],
  },
  // settings.lists (Settings → Lead sources, interests & call reasons): Tenant Admin only by default.
  // The upgrade gives Tenant Admin every permission, so no other system role is listed here.
  4: {},
};
const additions = (key) => Object.values(ROLE_ADDITIONS).flatMap((v) => v[key] || []);

/**
 * System roles created for every tenant. `scope` controls record visibility:
 *   all  → every record in the tenant
 *   team → own records + records of users who report to this user
 *   own  → only records the user owns / is assigned to
 */
const BASE_ROLES = [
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
  // Support staff (drivers, office assistants…): attendance, leave, own salary, holidays, chat.
  { key: 'staff', name: 'Staff', scope: 'own', permissions: [] },
  {
    key: 'read_only', name: 'Read-only User', scope: 'all',
    permissions: ALL_PERMISSIONS.filter((p) => p.endsWith('.view')),
  },
];

export const SYSTEM_ROLES = BASE_ROLES.map((r) => (
  r.key === 'tenant_admin' || r.key === 'read_only' ? r : { ...r, permissions: [...new Set([...r.permissions, ...additions(r.key)])] }
));

export const LEAD_STAGES = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost'];
export const OPEN_LEAD_STAGES = LEAD_STAGES.slice(0, 5);
export const LEAD_PRIORITIES = ['Hot', 'Warm', 'Cold'];
export const DEFAULT_LEAD_SOURCES = ['Website', 'Phone call', 'Walk-in', 'Referral', 'WhatsApp', 'Social media', 'Field visit', 'CSV import', 'Other'];

export const SERVICE_STATUSES = ['New', 'Assigned', 'In Progress', 'Work Pending', 'Awaiting Payment', 'Resolved', 'Cancelled'];
export const OPEN_SERVICE_STATUSES = ['New', 'Assigned', 'In Progress', 'Work Pending', 'Awaiting Payment'];

export const DOC_TYPES = ['quotation', 'proforma', 'invoice', 'challan', 'credit_note'];
export const DOC_PREFIX = { quotation: 'QT', proforma: 'PI', invoice: 'INV', challan: 'DC', credit_note: 'CN' };

/**
 * Plan features gate whole menus (like the reference's PLAN_MENU):
 *   leads → Leads, Call leads, Projects · service → Services, Payments, Warranty, My Jobs
 *   billing → Billing · attendance → Attendance, Payroll · field → Field visits
 *   whatsapp → WhatsApp, Bulk WhatsApp, Templates, Mail
 */
export const FEATURES = ['leads', 'service', 'billing', 'attendance', 'field', 'whatsapp', 'automation', 'ai'];
export const PLANS = {
  trial: { name: 'Trial', maxUsers: 5, modules: ['leads', 'service', 'billing', 'attendance', 'field', 'whatsapp'] },
  starter: { name: 'Starter', maxUsers: 10, modules: ['leads', 'service', 'billing'] },
  growth: { name: 'Growth', maxUsers: 50, modules: ['leads', 'service', 'billing', 'attendance', 'field', 'automation'] },
  enterprise: { name: 'Enterprise', maxUsers: 1000, modules: FEATURES },
  // What remains after a trial or paid period ends: attendance for a few users (see PlatformConfig.freeUsers).
  free: { name: 'Free', maxUsers: 5, modules: ['attendance'] },
  // Bought module by module: the modules and seats live on tenant.subscription.
  custom: { name: 'Custom', maxUsers: 5, modules: [] },
};

/** Modules an organization can buy one by one on the Plan page (the rest come with "Whole CRM"). */
export const SELLABLE = [
  { key: 'leads', label: 'Leads & sales', detail: 'Leads, call leads, follow-ups and projects' },
  { key: 'service', label: 'Service desk', detail: 'Service tickets, payments, warranty and technician jobs' },
  { key: 'billing', label: 'GST billing', detail: 'Invoices, quotations, purchases and stock' },
  { key: 'attendance', label: 'Attendance & payroll', detail: 'Attendance, leave, holidays and salary' },
  { key: 'field', label: 'Field sales', detail: 'Field visits with location' },
  { key: 'whatsapp', label: 'WhatsApp & mail', detail: 'Team inbox, bulk WhatsApp, templates and mail' },
];
