// Granular permission catalogue. Keys are `<module>.<action>`.
import env from './env.js';

export const MODULES = {
  dashboard: ['view'],
  leads: ['view', 'create', 'edit', 'delete', 'assign', 'import', 'export'],
  customers: ['view', 'create', 'edit', 'delete', 'export'],
  services: ['view', 'create', 'edit', 'delete', 'assign'],
  billing: ['view', 'create', 'edit', 'delete', 'approve', 'export'],
  products: ['view', 'create', 'edit', 'delete'],
  // payments.verify: the Payment checks queue (proof, transaction references, bank statements, reports from partners).
  payments: ['view', 'create', 'delete', 'verify'],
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
  // AI calls: upload a customer list and let the AI assistant phone them one by one (Super Admin by default).
  ai_calls: ['manage'],
  mail: ['use', 'manage'],
  chat: ['use'],
  whatsapp: ['view', 'send', 'bulk', 'templates', 'manage'],
  // Customer CRM (CHANNEL_NETWORK_PLAN phase C): the network-wide customer list, campaigns on WhatsApp / SMS / email, follow-ups.
  outreach: ['view', 'send', 'followup', 'manage'],
  // Partner Rewards (phase F): see points, gifts, coupons and targets; set them up; approve redemptions and points by hand.
  rewards: ['view', 'manage', 'approve'],
  // Partner prices (phase H1): the company's price lists for distributors, dealers and single partners, with slabs and campaigns.
  pricing: ['view', 'manage'],
  projects: ['view', 'create', 'edit', 'delete'],
  warranty: ['view', 'create', 'edit', 'delete'],
  materials: ['use', 'approve'],
  purchases: ['view', 'create', 'edit', 'delete'],
  expenses: ['view', 'create', 'edit', 'delete'],
  inventory: ['view', 'adjust', 'approve'],
  vendors: ['view', 'create', 'edit', 'delete'],
  accounts: ['view', 'manage'],
  // The Champions leaderboard on the To-do page: the Super Admin and Admin staff by default.
  champions: ['view'],
  // Birthday Automation: wishes on WhatsApp and email, settings and delivery history (Super Admin by default).
  birthdays: ['manage'],
  // Price List: the company price list file (PDF, Excel, Word, picture…). Everyone sees it; only the Super Admin changes it (SUPER_ADMIN_ONLY).
  price_list: ['view', 'manage'],
  // Inventory: the company's own inventory software, read from its database and never changed (Super
  // Admin by default). warehouse.manage connects or disconnects that database (SUPER_ADMIN_ONLY).
  // Not the CRM's own stock (inventory.*, in Billing).
  warehouse: ['view', 'manage'],
  // Job Vacancies: the company's open jobs. Everyone sees them; only HR and the Super Admin post, edit
  // and delete them (vacancies.manage, kept to HR by ROLE_ONLY).
  vacancies: ['view', 'manage'],
  // Advanced HRMS (docs/HRMS_PLAN.md). hrms.manage runs every HR administrative process (announcements,
  // events and, in later phases, grievances, documents, exit and assets): HR and the Super Admin only
  // (ROLE_ONLY). hrms.self is the four things every employee does: read company news, answer event
  // invitations, send feedback and send confidential complaints. Never held by a partner login.
  hrms: ['manage', 'self'],
  // Old Data (docs/modules/olddata.md): olddata.upload lets any staff login send in old papers (payment receipts, invoices,
  // customer and vendor details, ledgers) and see what they themselves sent; olddata.manage receives, files and imports
  // them: Finance and the Super Admin only (ROLE_ONLY). Never held by a partner or customer login.
  olddata: ['upload', 'manage'],
};

export const ALL_PERMISSIONS = Object.entries(MODULES).flatMap(([m, acts]) => acts.map((a) => `${m}.${a}`));

const pick = (...prefixes) => ALL_PERMISSIONS.filter((p) => prefixes.some((x) => p === x || p.startsWith(x + '.')));
const without = (list, ...remove) => list.filter((p) => !remove.includes(p));

/**
 * Permissions introduced after the first release, granted to each system role by default.
 * Keyed by catalogue version so existing organizations can be upgraded once at boot
 * (see services/migrations.service.js). Super Admin always gets every permission, so it is not listed.
 */
const SELF_SERVICE = ['attendance.mark', 'leave.apply', 'holidays.view', 'payroll.self', 'chat.use'];
export const PERM_VERSION = 19;
/**
 * The hidden role every partner portal login has (modules/partners): no permission, never listed in
 * Roles & features, never given to staff. A portal login's access comes from the partner guard, not
 * from a role.
 */
export const PARTNER_ROLE = 'trade_partner';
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
  // settings.lists (Settings → Lead sources, interests & call reasons): Super Admin only by default.
  // The upgrade gives the Super Admin every permission, so no other system role is listed here.
  4: {},
  // Branch hierarchy: the Admin staff and Sales admin roles are new system roles (created by the
  // upgrade with their full set below); nothing is added to the existing ones.
  5: {},
  // Champions leaderboard: Admin staff (the Super Admin gets every permission). The four retired
  // built-in roles leave (see RETIRED_ROLES).
  6: {
    branch_admin: ['champions.view'],
  },
  // Birthday Automation: the Super Admin only (the upgrade gives the Super Admin every permission).
  7: {},
  // AI calls: the Super Admin only; calls cost money, so other roles get it only when given in Roles & features.
  8: {},
  // HR and Finance are new system roles (created by the upgrade with their full set below). Leave,
  // permission, week-off and attendance requests are decided by HR and the Super Admin only: the
  // upgrade takes leave.approve away from every other role and person (see ROLE_ONLY).
  9: {},
  // Price List: every role sees it (EVERY_ROLE_ADDITIONS); only the Super Admin changes it (SUPER_ADMIN_ONLY).
  10: {},
  // Inventory (the company's inventory software, read only): the Super Admin only (the upgrade gives the
  // Super Admin every permission); other roles get it only when given in Roles & features.
  11: {},
  // Job Vacancies: every role sees them (EVERY_ROLE_ADDITIONS); HR posts, edits and deletes them (and
  // the Super Admin, who gets every permission). No other role can hold vacancies.manage (ROLE_ONLY).
  12: {
    hr: ['vacancies.manage'],
  },
  // Payment checks (docs/CHANNEL_NETWORK_PLAN.md phase B): Finance (and the Super Admin, who gets every
  // permission) verifies payments; other roles get it only when given in Roles & features.
  13: {
    finance: ['payments.verify'],
  },
  // Customer CRM (phase C): the list and campaigns stay with the Super Admin (it has every
  // permission) until given in Roles & features; branch heads work on the follow-ups given to them.
  14: {
    branch_admin: ['outreach.followup'],
    sales_admin: ['outreach.followup'],
  },
  // Partner Rewards (phase F): the Super Admin only (the upgrade gives it every permission) until
  // given in Roles & features.
  15: {},
  // Partner prices (phase H1): the Super Admin only (the upgrade gives it every permission) until given
  // in Roles & features. Sales to partners take the listed price whoever makes them.
  16: {},
  // Warehouses (phase H3): approving transfers, write-offs and audit adjustments, and setting up
  // warehouses, stay with the Super Admin until given in Roles & features.
  17: {},
  // Advanced HRMS (docs/HRMS_PLAN.md): HR runs it (the Super Admin gets every permission); every role gets
  // hrms.self (EVERY_ROLE_ADDITIONS). No other role can hold hrms.manage (ROLE_ONLY). Not payroll.manage:
  // Finance holds that.
  18: {
    hr: ['hrms.manage'],
  },
  // Old Data (docs/modules/olddata.md): Finance handles it (the Super Admin gets every permission); every role
  // gets olddata.upload (EVERY_ROLE_ADDITIONS). No other role can hold olddata.manage (ROLE_ONLY).
  19: {
    finance: ['olddata.manage'],
  },
};

/**
 * Permissions every role gets from that version on: the built-in roles and the company's own roles
 * (the upgrade adds them to each role once; an administrator can take them away in Roles & features).
 */
export const EVERY_ROLE_ADDITIONS = {
  10: ['price_list.view'],
  12: ['vacancies.view'],
  18: ['hrms.self'],
  19: ['olddata.upload'],
};

/**
 * Built-in roles that were dropped: the built-ins are Admin staff, Sales admin, Sales staff,
 * Technician staff and Support staff (plus the Super Admin); anything else is a role the company adds
 * itself (Roles & features → Add role). The upgrade deletes these from a company where nobody has
 * them, and turns them into the company's own roles where people do, so nobody loses access.
 */
export const RETIRED_ROLES = ['sales_manager', 'team_leader', 'support_executive', 'read_only'];

/**
 * Default names that changed with the branch hierarchy. The upgrade renames a system role only while
 * it still carries the old default name, so a name an administrator chose is kept.
 */
export const RENAMED_ROLES = {
  tenant_admin: 'Tenant Admin',
  sales_executive: 'Sales Executive',
  technician: 'Technician',
  staff: 'Staff',
};
const additions = (key) => [...Object.values(ROLE_ADDITIONS).flatMap((v) => v[key] || []), ...Object.values(EVERY_ROLE_ADDITIONS).flat()];

/**
 * System roles created for every tenant. `scope` controls record visibility:
 *   all    → every record in the tenant, in every branch
 *   branch → records of everyone whose home branch is the user's, held to that branch (the topbar
 *            switcher cannot widen it; other branches' records are not found even by id)
 *   team   → own records + records of users who report to this user
 *   own    → only records the user owns / is assigned to
 *
 * Hierarchy: the Super Admin (tenant_admin) runs the whole company and is the only one who creates
 * user accounts (see SUPER_ADMIN_ONLY) or changes and removes admins; an Admin staff runs one branch
 * and looks after that branch's staff. HR and Finance work across every branch: HR looks after
 * attendance, leave and pay (and alone with the Super Admin decides requests, see ROLE_ONLY);
 * Finance looks after billing, payments, purchases, expenses, cash & bank and the money reports.
 * Branch admins and Sales admins see their branch's requests (attendance.view_team) but do not decide them.
 */
const BRANCH_DESK = ['attendance.view_team', 'field.use', 'field.view_team', 'calls.view', 'calls.view_team', 'lead_lists.manage', 'mail.use', 'whatsapp.view', 'whatsapp.send', 'whatsapp.bulk'];
const BASE_ROLES = [
  { key: 'tenant_admin', name: 'Super Admin', scope: 'all', permissions: ALL_PERMISSIONS },
  {
    // Runs one branch: its people, leads, customers, services, billing and reports.
    key: 'branch_admin', name: 'Admin staff', scope: 'branch',
    permissions: [
      ...without(pick('dashboard', 'leads', 'customers', 'services', 'billing', 'payments', 'tasks', 'reports', 'projects', 'warranty'), 'billing.delete', 'payments.verify'),
      'team.view', 'team.edit',
      ...SELF_SERVICE, ...BRANCH_DESK, 'whatsapp.templates',
      'products.view', 'materials.use', 'materials.approve', 'purchases.view', 'purchases.create', 'expenses.view', 'expenses.create', 'expenses.edit',
      'inventory.view', 'vendors.view', 'accounts.view',
    ],
  },
  {
    // Runs one branch's sales: its leads, follow-ups, quotations and sales staff.
    key: 'sales_admin', name: 'Sales admin', scope: 'branch',
    permissions: [
      ...without(pick('dashboard', 'leads', 'tasks'), 'leads.delete'),
      'customers.view', 'customers.create', 'customers.edit', 'customers.export',
      'billing.view', 'billing.create', 'billing.edit', 'products.view', 'payments.view', 'payments.create',
      'reports.view', 'team.view', 'projects.view', 'projects.create', 'projects.edit',
      ...SELF_SERVICE, ...BRANCH_DESK, 'inventory.view',
    ],
  },
  {
    key: 'sales_executive', name: 'Sales staff', scope: 'own',
    permissions: ['dashboard.view', 'leads.view', 'leads.create', 'leads.edit', 'customers.view', 'customers.create', 'customers.edit', 'tasks.view', 'tasks.create', 'tasks.edit', 'billing.view', 'billing.create', 'products.view'],
  },
  {
    key: 'technician', name: 'Technician staff', scope: 'own',
    permissions: ['services.view', 'services.edit', 'tasks.view', 'tasks.create', 'tasks.edit', 'customers.view'],
  },
  // Support staff (drivers, cleaners, office assistants…): attendance, leave, own salary, holidays, chat.
  { key: 'staff', name: 'Support staff', scope: 'own', permissions: [] },
  {
    // People across every branch: attendance, leave and permission approvals, holidays, payroll and advances.
    key: 'hr', name: 'HR', scope: 'all',
    permissions: [
      'dashboard.view', 'team.view', 'team.edit',
      ...SELF_SERVICE, 'attendance.view_team', 'attendance.manage', 'leave.approve',
      'holidays.manage', 'payroll.manage', 'advances.manage', 'birthdays.manage', 'vacancies.manage', 'hrms.manage',
      'tasks.view', 'tasks.create', 'tasks.edit', 'tasks.assign', 'mail.use',
    ],
  },
  {
    // Money across every branch: bills and payments, purchases and vendors, expenses, cash & bank, reports.
    key: 'finance', name: 'Finance', scope: 'all',
    permissions: [
      'dashboard.view', 'customers.view', 'customers.export',
      ...without(pick('billing', 'payments', 'purchases', 'vendors', 'expenses', 'accounts', 'reports'), 'billing.delete', 'payments.delete', 'purchases.delete', 'vendors.delete', 'expenses.delete'),
      'products.view', 'inventory.view', 'payroll.manage', 'advances.manage',
      ...SELF_SERVICE, 'tasks.view', 'tasks.create', 'tasks.edit', 'mail.use',
    ],
  },
];

export const SYSTEM_ROLES = BASE_ROLES.map((r) => (
  r.key === 'tenant_admin' ? r : { ...r, permissions: [...new Set([...r.permissions, ...additions(r.key)])] }
));

/** Shipped defaults per system role ("Reset to standard" in Roles & features). */
export const STANDARD_PERMISSIONS = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, r.permissions]));
export const SYSTEM_ROLE_SCOPE = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, r.scope]));

/**
 * Powers only the Super Admin holds: creating user accounts (adding a member, resending an invite),
 * changing the Price List and connecting the inventory software's database. No other role, custom role
 * or one-person grant can carry them (access.service drops them), and the Roles & features checklist
 * does not offer them.
 */
export const SUPER_ADMIN_ONLY = ['team.create', 'price_list.manage', 'warehouse.manage'];

/**
 * Powers kept to certain roles: whatever a role's checklist or a personal grant says, only the Super
 * Admin, these roles and the company's own roles that work like them hold them (access.service drops
 * them for anyone else, and Roles & features shows them locked). Leave, permission, week-off and
 * attendance requests are decided by HR and the Super Admin only, job vacancies are posted,
 * edited and deleted by them only, and so is every administrative HR process (hrms.manage). Receiving, filing and importing
 * old data (olddata.manage) is Finance's and the Super Admin's alone.
 */
export const ROLE_ONLY = { 'leave.approve': ['hr'], 'vacancies.manage': ['hr'], 'hrms.manage': ['hr'], 'olddata.manage': ['finance'] };
export const ROLE_ONLY_LABEL = { 'leave.approve': 'HR and Super Admin only', 'vacancies.manage': 'HR and Super Admin only', 'hrms.manage': 'HR and Super Admin only', 'olddata.manage': 'Finance and Super Admin only' };
export const roleMayHold = (role, perm) => !ROLE_ONLY[perm] || role?.key === 'tenant_admin' || ROLE_ONLY[perm].includes(role?.key) || ROLE_ONLY[perm].includes(role?.worksLike);

/** Company-wide office roles that, like the branch admins, only the Super Admin assigns or manages. */
export const OFFICE_ROLES = ['hr', 'finance'];
/**
 * Admin-level roles: the Super Admin, anyone who runs a branch, HR and Finance, and a company's own
 * roles that work like HR or Finance. Only a Super Admin assigns or manages them.
 */
export const isAdminRole = (role) => Boolean(role) && (role.key === 'tenant_admin' || role.scope === 'branch' || OFFICE_ROLES.includes(role.key) || OFFICE_ROLES.includes(role.worksLike));

/**
 * Roles & features checklist. Each permission key gets a plain label and a group; the dialog shows
 * every key of ALL_PERMISSIONS that has an entry here, in this order, grouped like the reference.
 * `feature` names the plan feature the key needs, so the checklist can say "not in your plan".
 * A key added to MODULES without an entry still shows, under "Other", so nothing is hidden; an entry
 * whose key is not in MODULES yet (nothing enforces it) is not shown.
 */
export const PERMISSION_GROUPS = ['Menus', 'Actions', 'Billing', 'Settings lists', 'Attendance & pay', 'Features', 'Administration'];
export const PERMISSION_META = {
  // ---- Menus ----
  'dashboard.view': { group: 'Menus', label: 'Dashboard' },
  'services.view': { group: 'Menus', label: 'Services & jobs', feature: 'service' },
  'customers.view': { group: 'Menus', label: 'Customers' },
  'team.view': { group: 'Menus', label: 'Team' },
  'leads.view': { group: 'Menus', label: 'Leads', feature: 'leads' },
  'payments.view': { group: 'Menus', label: 'Payments — customer payments received and their totals' },
  'tasks.view': { group: 'Menus', label: 'To-do list, reminders & calendar link' },
  'reports.view': { group: 'Menus', label: 'Reports — sales, GST, payments and staff performance' },
  'price_list.view': { group: 'Menus', label: 'Price List — see the company price list (only the Super Admin changes it)' },
  'warehouse.view': { group: 'Menus', label: 'Inventory — warehouse stock, products, dispatches, reports and warranty from the inventory software (read only)' },
  'vacancies.view': { group: 'Menus', label: 'Job Vacancies — see the company’s open jobs' },
  // ---- Actions ----
  'services.create': { group: 'Actions', label: 'Create services & jobs', feature: 'service' },
  'services.assign': { group: 'Actions', label: 'Assign technician, decide discount requests', feature: 'service' },
  'services.edit': { group: 'Actions', label: 'Edit job status & details (start, photos, done, pending)', feature: 'service' },
  'services.delete': { group: 'Actions', label: 'Delete services & jobs', feature: 'service' },
  'payments.create': { group: 'Actions', label: 'Add payments & settle job bills' },
  'payments.delete': { group: 'Actions', label: 'Delete payments' },
  'payments.verify': { group: 'Actions', label: 'Verify payments — check proofs and transaction references, match bank statements, accept or reject' },
  'customers.create': { group: 'Actions', label: 'Add customers' },
  'customers.edit': { group: 'Actions', label: 'Edit customer name, company & phone' },
  'customers.delete': { group: 'Actions', label: 'Delete customers' },
  'customers.export': { group: 'Actions', label: 'Export customers to CSV' },
  'leads.create': { group: 'Actions', label: 'Add leads', feature: 'leads' },
  'leads.edit': { group: 'Actions', label: 'Edit leads, move stages & add notes', feature: 'leads' },
  'leads.assign': { group: 'Actions', label: 'Give leads to other staff', feature: 'leads' },
  'leads.delete': { group: 'Actions', label: 'Delete leads', feature: 'leads' },
  'leads.import': { group: 'Actions', label: 'Import leads from CSV', feature: 'leads' },
  'leads.export': { group: 'Actions', label: 'Export leads to CSV', feature: 'leads' },
  'tasks.create': { group: 'Actions', label: 'Add to-dos & reminders (also by Siri)' },
  'tasks.edit': { group: 'Actions', label: 'Edit & tick off to-dos' },
  'tasks.delete': { group: 'Actions', label: 'Delete to-dos' },
  'warranty.view': { group: 'Actions', label: 'Warranty & service — see material cases, W&S vendors and charges', feature: 'service' },
  'warranty.create': { group: 'Actions', label: 'Warranty & service — open a case', feature: 'service' },
  'warranty.edit': { group: 'Actions', label: 'Warranty & service — update cases and status', feature: 'service' },
  'warranty.delete': { group: 'Actions', label: 'Warranty & service — delete cases', feature: 'service' },
  'materials.use': { group: 'Actions', label: 'Ask for materials on a job', feature: 'service' },
  'materials.approve': { group: 'Actions', label: 'Issue, approve & take back job materials', feature: 'service' },
  'reports.export': { group: 'Actions', label: 'Download reports as CSV' },
  // ---- Billing ----
  'billing.view': { group: 'Billing', label: 'Billing menu — open Billing, see customers & bills', feature: 'billing' },
  'billing.create': { group: 'Billing', label: 'Quotations, tax invoices, proformas, challans & credit notes — make', feature: 'billing' },
  'billing.edit': { group: 'Billing', label: 'Billing documents — edit & change status', feature: 'billing' },
  'billing.delete': { group: 'Billing', label: 'Billing documents — delete', feature: 'billing' },
  'billing.approve': { group: 'Billing', label: 'Approve quotations and credit for customers', feature: 'billing' },
  'billing.export': { group: 'Billing', label: 'Export billing documents', feature: 'billing' },
  'products.view': { group: 'Billing', label: 'See products and prices' },
  'products.create': { group: 'Billing', label: 'Add products and prices' },
  'products.edit': { group: 'Billing', label: 'Edit products and prices' },
  'products.delete': { group: 'Billing', label: 'Delete products' },
  'inventory.view': { group: 'Billing', label: 'See stock', feature: 'billing' },
  'inventory.adjust': { group: 'Billing', label: 'Edit stock by hand — stock in, stock out, set stock; ask for warehouse transfers, receive them and count stock audits', feature: 'billing' },
  'inventory.approve': { group: 'Billing', label: 'Warehouses — set them up, approve transfers and write-offs, and approve stock audit adjustments', feature: 'billing' },
  'purchases.view': { group: 'Billing', label: 'Purchases — see', feature: 'billing' },
  'purchases.create': { group: 'Billing', label: 'Purchases — record', feature: 'billing' },
  'purchases.edit': { group: 'Billing', label: 'Purchases — edit & pay vendors', feature: 'billing' },
  'purchases.delete': { group: 'Billing', label: 'Purchases — delete', feature: 'billing' },
  'vendors.view': { group: 'Billing', label: 'Vendors — see', feature: 'billing' },
  'vendors.create': { group: 'Billing', label: 'Vendors — add', feature: 'billing' },
  'vendors.edit': { group: 'Billing', label: 'Vendors — edit', feature: 'billing' },
  'vendors.delete': { group: 'Billing', label: 'Vendors — delete', feature: 'billing' },
  'expenses.view': { group: 'Billing', label: 'Expenses — see', feature: 'billing' },
  'expenses.create': { group: 'Billing', label: 'Expenses — add', feature: 'billing' },
  'expenses.edit': { group: 'Billing', label: 'Expenses — edit, and the expense category list', feature: 'billing' },
  'expenses.delete': { group: 'Billing', label: 'Expenses — delete', feature: 'billing' },
  'accounts.view': { group: 'Billing', label: 'Cash & bank balances and statements', feature: 'billing' },
  'accounts.manage': { group: 'Billing', label: 'Cash & bank accounts — add, edit and enter transfers', feature: 'billing' },
  // ---- Settings lists ----
  'settings.lists': { group: 'Settings lists', label: 'Lead sources, interests & call-reason lists' },
  'lead_lists.manage': { group: 'Settings lists', label: 'Calling lists — make lists of leads and hand them out', feature: 'leads' },
  // ---- Attendance & pay ----
  'attendance.mark': { group: 'Attendance & pay', label: 'Mark own attendance (check in / out)', feature: 'attendance' },
  'attendance.view_team': { group: 'Attendance & pay', label: 'See team attendance — who came, leave, absent, late', feature: 'attendance' },
  'attendance.manage': { group: 'Attendance & pay', label: 'Mark attendance for staff (present, absent, half day, times)', feature: 'attendance' },
  'leave.apply': { group: 'Attendance & pay', label: 'Apply for leave & permission', feature: 'attendance' },
  'leave.approve': { group: 'Attendance & pay', label: 'Approve leave / permission / attendance requests', feature: 'attendance' },
  'holidays.view': { group: 'Attendance & pay', label: 'See the holiday calendar', feature: 'attendance' },
  'holidays.manage': { group: 'Attendance & pay', label: 'Edit the holiday calendar', feature: 'attendance' },
  'birthdays.manage': { group: 'Attendance & pay', label: 'Birthday Automation — wishes on WhatsApp and email, settings and delivery history' },
  'vacancies.manage': { group: 'Attendance & pay', label: 'Job Vacancies — post, edit and delete the company’s open jobs' },
  'payroll.self': { group: 'Attendance & pay', label: 'See own salary slips', feature: 'attendance' },
  'payroll.manage': { group: 'Attendance & pay', label: 'Payroll — staff salaries & salary download', feature: 'attendance' },
  'advances.manage': { group: 'Attendance & pay', label: 'Give salary advances', feature: 'attendance' },
  'field.view_team': { group: 'Attendance & pay', label: 'See everyone’s field visits, routes & kilometres', feature: 'field' },
  // ---- Features ----
  'chat.use': { group: 'Features', label: 'Team chat' },
  'projects.view': { group: 'Features', label: 'Projects', feature: 'leads' },
  'projects.create': { group: 'Features', label: 'Projects — create', feature: 'leads' },
  'projects.edit': { group: 'Features', label: 'Projects — edit and update tasks', feature: 'leads' },
  'projects.delete': { group: 'Features', label: 'Projects — delete', feature: 'leads' },
  'tasks.assign': { group: 'Features', label: 'Send voice messages, notes & to-dos to other staff' },
  'whatsapp.view': { group: 'Features', label: 'WhatsApp — see conversations on the company numbers', feature: 'whatsapp' },
  'whatsapp.send': { group: 'Features', label: 'WhatsApp — reply and send messages', feature: 'whatsapp' },
  'whatsapp.bulk': { group: 'Features', label: 'Bulk WhatsApp — send one message to many leads / customers', feature: 'whatsapp' },
  'whatsapp.templates': { group: 'Features', label: 'WhatsApp — message templates', feature: 'whatsapp' },
  'outreach.view': { group: 'Features', label: 'Customer CRM — see the customer list across the network (dealers’ customers too), campaigns and their results', feature: 'whatsapp' },
  'outreach.send': { group: 'Features', label: 'Customer CRM — send campaigns on WhatsApp, SMS and email; templates, groups and recording consent', feature: 'whatsapp' },
  'outreach.followup': { group: 'Features', label: 'Customer CRM — work on follow-ups (the ones given to me; with the list, all of them)', feature: 'whatsapp' },
  'outreach.manage': { group: 'Features', label: 'Customer CRM — channels (the SMS gateway), the consent rule, monthly limits and follow-up automations', feature: 'whatsapp' },
  'rewards.view': { group: 'Features', label: 'Partner Rewards — see distributors’ and dealers’ points, tiers, campaigns, gifts, coupons and targets', feature: 'billing' },
  'rewards.manage': { group: 'Features', label: 'Partner Rewards — set up point rules, campaigns, tiers, gifts, coupons and targets', feature: 'billing' },
  'rewards.approve': { group: 'Features', label: 'Partner Rewards — approve gift redemptions and direct gifts, add or take points by hand', feature: 'billing' },
  'pricing.view': { group: 'Features', label: 'Partner prices — see the price lists for distributors, dealers and single partners, and the distributors’ own dealer prices', feature: 'billing' },
  'pricing.manage': { group: 'Features', label: 'Partner prices — add and change the company’s price lists, slabs and campaigns', feature: 'billing' },
  'field.use': { group: 'Features', label: 'Field visits — check in / out at customer sites with GPS, photos & km travelled', feature: 'field' },
  'calls.view': { group: 'Features', label: 'Call leads — phone calls from the Android app come in as leads', feature: 'leads' },
  'calls.view_team': { group: 'Features', label: 'Call leads — see the team’s calls', feature: 'leads' },
  'ai_calls.manage': { group: 'Features', label: 'AI calls — upload a customer list and let the AI assistant phone them (uses the company’s calling credit)', feature: 'leads' },
  'mail.use': { group: 'Features', label: 'My email — send quotations and messages from my own mailbox', feature: 'whatsapp' },
  'champions.view': { group: 'Features', label: 'Champions — the leaderboard of who did the most (on the To-do list)' },
  'hrms.self': { group: 'Features', label: 'Company updates & events — read news and announcements, answer event invitations, send feedback and complaints to HR', feature: 'attendance' },
  'olddata.upload': { group: 'Features', label: 'Old Data — send in old papers (payment receipts, invoices, customer and vendor details, ledgers) and see your own uploads; Finance and the Super Admin handle them', feature: 'billing' },
  // ---- Administration ----
  'team.create': { group: 'Administration', label: 'Add team members' },
  'team.edit': { group: 'Administration', label: 'Edit team members and reset passwords' },
  'team.delete': { group: 'Administration', label: 'Remove team members' },
  'roles.manage': { group: 'Administration', label: 'Roles & features — change roles and each person’s features' },
  'settings.manage': { group: 'Administration', label: 'Organization settings (company, GST, issue & job types)' },
  'audit.view': { group: 'Administration', label: 'Audit log' },
  'calls.manage': { group: 'Administration', label: 'Call leads — phones, SIMs and approving ignored calls', feature: 'leads' },
  'field.manage': { group: 'Administration', label: 'Field visit settings', feature: 'field' },
  'whatsapp.manage': { group: 'Administration', label: 'WhatsApp numbers, limits & settings', feature: 'whatsapp' },
  'mail.manage': { group: 'Administration', label: 'Company email settings', feature: 'whatsapp' },
  'hrms.manage': { group: 'Administration', label: 'Human Resources — post announcements and events, see who read them, and run every other HR process', feature: 'attendance' },
  'olddata.manage': { group: 'Administration', label: 'Old Data — receive everyone’s uploads, open the files, file papers in the archive, import spreadsheets and the old records register', feature: 'billing' },
};

/** The checklist: every enforced key, grouped and ordered. Keys without metadata go under "Other". */
export function permissionCatalog() {
  const order = Object.keys(PERMISSION_META);
  // AI calls switched off for the platform: nothing to give, so it is not on the checklist.
  const off = env.aiCallsEnabled ? [] : ['ai_calls.manage'];
  const offered = ALL_PERMISSIONS.filter((k) => !SUPER_ADMIN_ONLY.includes(k) && !off.includes(k));
  const known = offered.filter((k) => PERMISSION_META[k]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const other = offered.filter((k) => !PERMISSION_META[k]);
  const items = [
    ...known.map((key) => ({ key, ...PERMISSION_META[key], ...(ROLE_ONLY[key] ? { only: ROLE_ONLY[key], onlyLabel: ROLE_ONLY_LABEL[key] } : {}) })),
    ...other.map((key) => ({ key, group: 'Other', label: key })),
  ];
  const groups = [...PERMISSION_GROUPS, 'Other'].filter((g) => items.some((i) => i.group === g));
  return { groups, items };
}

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
