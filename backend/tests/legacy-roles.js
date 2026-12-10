/**
 * The four built-in roles that were retired (Sales Manager, Team Leader, Support Executive, Read-only
 * User), exactly as they were. A company that still wants one adds it as its own role (Roles &
 * features → Add role); tests that need those reaches (all records, a team, view-only) add them the
 * same way through the API — see addMember in helpers.js.
 */
export const LEGACY_ROLES = {
  sales_manager: {
    name: 'Sales Manager', scope: 'all',
    permissions: [
      'accounts.view', 'attendance.mark', 'attendance.view_team', 'billing.approve', 'billing.create',
      'billing.edit', 'billing.export', 'billing.view', 'calls.view', 'calls.view_team', 'chat.use',
      'customers.create', 'customers.delete', 'customers.edit', 'customers.export', 'customers.view',
      'dashboard.view', 'expenses.create', 'expenses.view', 'field.use', 'field.view_team', 'holidays.view',
      'inventory.view', 'lead_lists.manage', 'leads.assign', 'leads.create', 'leads.delete', 'leads.edit',
      'leads.export', 'leads.import', 'leads.view', 'leave.apply', 'leave.approve', 'mail.use',
      'materials.use', 'payments.create', 'payments.delete', 'payments.view', 'payroll.self',
      'products.create', 'products.delete', 'products.edit', 'products.view', 'projects.create',
      'projects.delete', 'projects.edit', 'projects.view', 'purchases.view', 'reports.export', 'reports.view',
      'services.assign', 'services.create', 'services.delete', 'services.edit', 'services.view',
      'tasks.assign', 'tasks.create', 'tasks.delete', 'tasks.edit', 'tasks.view', 'team.view', 'vendors.view',
      'warranty.view', 'whatsapp.bulk', 'whatsapp.send', 'whatsapp.templates', 'whatsapp.view',
    ],
  },
  team_leader: {
    name: 'Team Leader', scope: 'team',
    permissions: [
      'attendance.mark', 'attendance.view_team', 'billing.view', 'calls.view', 'calls.view_team', 'chat.use',
      'customers.create', 'customers.edit', 'customers.export', 'customers.view', 'dashboard.view',
      'field.use', 'field.view_team', 'holidays.view', 'inventory.view', 'leads.assign', 'leads.create',
      'leads.edit', 'leads.export', 'leads.import', 'leads.view', 'leave.apply', 'leave.approve', 'mail.use',
      'payroll.self', 'products.view', 'projects.create', 'projects.edit', 'projects.view', 'reports.view',
      'services.assign', 'services.create', 'services.edit', 'services.view', 'tasks.assign', 'tasks.create',
      'tasks.delete', 'tasks.edit', 'tasks.view', 'team.view', 'whatsapp.send', 'whatsapp.view',
    ],
  },
  support_executive: {
    name: 'Support Executive', scope: 'all',
    permissions: [
      'attendance.mark', 'calls.view', 'chat.use', 'customers.create', 'customers.edit', 'customers.view',
      'dashboard.view', 'holidays.view', 'inventory.view', 'leave.apply', 'mail.use', 'materials.use',
      'payments.view', 'payroll.self', 'services.assign', 'services.create', 'services.edit', 'services.view',
      'tasks.create', 'tasks.edit', 'tasks.view', 'warranty.create', 'warranty.edit', 'warranty.view',
      'whatsapp.send', 'whatsapp.view',
    ],
  },
  read_only: {
    name: 'Read-only User', scope: 'all',
    permissions: [
      'accounts.view', 'audit.view', 'billing.view', 'calls.view', 'customers.view', 'dashboard.view',
      'expenses.view', 'holidays.view', 'inventory.view', 'leads.view', 'payments.view', 'products.view',
      'projects.view', 'purchases.view', 'reports.view', 'services.view', 'tasks.view', 'team.view',
      'vendors.view', 'warranty.view', 'whatsapp.view',
    ],
  },
};
