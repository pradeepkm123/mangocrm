/**
 * Which logins hear that something changed (the `changed` events: { entity }, which make open pages load their lists again).
 *
 * A gated entity belongs to a module that needs a permission to read: only logins that hold one of its permissions hear it (the
 * `p:<company>:<permission>` rooms, realtime/socket.js), so a login without the right to a module does not even learn WHEN something
 * in it changed. An open entity is a plain list every staff login of the company reads (profile photos, the pick-lists of forms, the
 * Mango objectives); it goes to the whole company. A partner's portal login hears none of them, only what is sent to it.
 *
 * Every entity name the code emits is listed here: tests/notification-rules.test.js reads the source and fails on one that is not. An
 * entity that is not listed still goes to the whole company and a warning is logged, so a new one cannot silently lose its live refresh.
 */

const SEE_ACTIONS = ['purchases.view', 'billing.view', 'customers.view', 'rewards.view', 'payments.verify', 'warranty.view'];
const READ_CONVERSATIONS = ['purchases.view', 'billing.view', 'warranty.view', 'services.view'];
const PARTNER_PAGES = ['customers.view', 'vendors.view', 'billing.view', 'warranty.view'];

export const GATED_ENTITIES = {
  // money
  billing: ['billing.view', 'payments.view', 'accounts.view', 'purchases.view', 'expenses.view', 'vendors.view', 'inventory.view', 'reports.view', 'customers.view', 'services.view', 'warranty.view'],
  products: ['products.view', 'billing.view', 'inventory.view', 'purchases.view'],
  vendors: ['vendors.view', 'purchases.view', 'billing.view', 'accounts.view'],
  'payment-checks': ['payments.verify', 'payments.view', 'billing.view'],
  collections: ['payments.view', 'payments.create', 'services.view'],
  actions: SEE_ACTIONS,
  // people and pay
  // Not payroll.self: every employee holds it (their own slips), and hearing WHEN pay changed is for the people who run pay. The employee a
  // change is about is told on their own room (modules/hr/live.js).
  payroll: ['payroll.manage', 'advances.manage'],
  attendance: ['attendance.mark', 'attendance.view_team', 'attendance.manage'],
  holidays: ['holidays.view', 'holidays.manage'],
  birthdays: ['birthdays.manage', 'holidays.view'],
  vacancies: ['vacancies.view', 'vacancies.manage'],
  hrms: ['hrms.self', 'hrms.manage'],
  // sales and the customer
  lead: ['leads.view'],
  customer: ['customers.view', 'leads.view', 'billing.view', 'services.view', 'payments.view'],
  'customer-requests': ['services.view'],
  leadlists: ['lead_lists.manage', 'calls.view'],
  calls: ['calls.view', 'calls.view_team', 'calls.manage'],
  aicalls: ['ai_calls.manage'],
  field: ['field.use', 'field.view_team', 'field.manage'],
  outreach: ['outreach.view', 'outreach.followup', 'outreach.send', 'outreach.manage'],
  whatsapp: ['whatsapp.view', 'whatsapp.send', 'whatsapp.bulk', 'whatsapp.templates', 'whatsapp.manage'],
  mail: ['mail.use', 'mail.manage'],
  conversations: READ_CONVERSATIONS,
  partners: PARTNER_PAGES,
  pricing: ['pricing.view', 'pricing.manage'],
  pricelist: ['price_list.view', 'price_list.manage'],
  // service, stock, work
  service: ['services.view'],
  'service-config': ['services.view', 'settings.manage'],
  materials: ['materials.use', 'materials.approve'],
  warranty: ['warranty.view'],
  warehouses: ['inventory.view'],
  project: ['projects.view'],
  task: ['tasks.view'],
};

/** Plain lists every staff login of the company reads. */
export const OPEN_ENTITIES = ['people', 'org', 'objectives'];

/** Every permission a socket joins a room for: the union of the gated entities'. */
export const GATED_PERMISSIONS = [...new Set(Object.values(GATED_ENTITIES).flat())];

/** The permissions (any one) that hear an entity, or null when it is open to the whole company. */
export const gateOf = (entity) => (Object.hasOwn(GATED_ENTITIES, entity) ? GATED_ENTITIES[entity] : null);

export const isClassified = (entity) => Object.hasOwn(GATED_ENTITIES, entity) || OPEN_ENTITIES.includes(entity);
