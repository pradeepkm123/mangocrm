/**
 * Who a notification may reach: the registry behind services/notification.service.js.
 *
 * Every notification type the code sends has one entry here:
 *   audience      the kinds of login it is for: 'staff' (a member of the company), 'partner' (a vendor's, distributor's or dealer's portal
 *                 login: a User with tradePartnerId), 'customer' (an end customer; they are not Users and are told through their own
 *                 notices, mypages/service.js, so nothing sent through notify() ever reaches one). A list means either kind, and the
 *                 text is then only ever sent to the kind its link belongs to.
 *   needs         for a staff login: the permission (any one of the list) it must hold AT THE MOMENT OF DELIVERY, read from its role
 *                 and its own grants exactly as a request would (access.service.js), so a role changed a minute ago counts. A caller
 *                 that picked its recipients by a permission passes that permission in the notice (`needs`), which replaces this one.
 *   partnerNeeds  for a portal login: the portal permission (any one) of its role in the partner (partners/staff.js). The business
 *                 administrator holds them all.
 *   strict        the text is only for people who may open the page the link names, so when the login may not, nothing is sent
 *                 (otherwise only the link is taken off and the text stays).
 *   hr            the HR module's own rule, for the reader: 'admin' = HR and the Super Admin only (hrms.manage); 'employee' = every
 *                 employee (hrms.self): company news, event invitations and updates of the person's own feedback or complaint.
 *
 * A type that is not here FAILS SAFE: it is delivered only to a staff login that is the named recipient, and a warning is logged.
 * tests/notification-rules.test.js reads the source and fails on any type literal that is missing, so a new type cannot be added
 * without deciding who may receive it.
 */

const STAFF = ['staff'];
const PARTNER = ['partner'];

/** A notification for staff. `needs` is the permission (or any of a list) the reader must hold; none = only the named person. */
const s = (needs, more = {}) => ({ audience: STAFF, ...(needs ? { needs: [].concat(needs) } : {}), ...more });
/** A notification for a partner's portal login: what its link opens must be open to its role in the partner. */
const p = (more = {}) => ({ audience: PARTNER, strict: true, ...more });
/**
 * The same type goes to the company's staff (a link into the CRM) and to a partner's own logins (a link into the portal).
 * `partnerNeeds`: the portal permission (any one) of the page its portal link opens.
 */
const both = (needs, partnerNeeds) => ({ audience: ['staff', 'partner'], needs: [].concat(needs), strict: true, ...(partnerNeeds ? { partnerNeeds: [].concat(partnerNeeds) } : {}) });
/** The HR module: administrators (hrms.manage) or employees (hrms.self). */
const hrAdmin = () => s('hrms.manage', { hr: 'admin', strict: true });
const hrEmployee = () => s('hrms.self', { hr: 'employee', strict: true });

const SEE_ACTIONS = ['purchases.view', 'billing.view', 'customers.view', 'rewards.view', 'payments.verify', 'warranty.view'];
const READ_CONVERSATIONS = ['purchases.view', 'billing.view', 'warranty.view', 'services.view'];
const PAYROLL = ['payroll.self', 'payroll.manage', 'advances.manage'];
const MATERIALS = ['materials.use', 'materials.approve'];

export const RULES = {
  // ---- leads, customers, calls, field ----
  'lead.assigned': s('leads.view'),
  'lead.new': s('leads.view'),
  'lead.followup': s('leads.view'),
  'customer.assigned': s('customers.view'),
  'customer.request': s('services.view'),
  'lead_list.assigned': s('calls.view'),
  'calls.track': s('calls.view'),
  'calls.new': s('calls.view'),
  'calls.missed': s('calls.view'),
  // A request to ignore a call goes to the people who decide it (calls.manage) and can see that person's calls (calls/service.js).
  'calls.ignore_request': s('calls.manage'),
  'calls.ignore_approved': s('calls.view'),
  'calls.ignore_rejected': s('calls.view'),
  'field.plan': s(['field.use', 'field.view_team']),
  'aicalls.done': s('ai_calls.manage'),
  'aicalls.paused': s('ai_calls.manage'),
  // A campaign's result and a customer's reply: read on the campaign's page (outreach.view). A follow-up: its own list (outreach.followup, or view).
  'outreach.campaign': s('outreach.view'),
  'outreach.followup': s(['outreach.view', 'outreach.followup']),
  'outreach.reply': s('outreach.view'),
  'whatsapp.assigned': s('whatsapp.view'),
  'whatsapp.message': s('whatsapp.view'),
  'whatsapp.campaign': s('whatsapp.bulk'),
  'whatsapp.template': s(['whatsapp.templates', 'whatsapp.view']),

  // ---- work: to-dos, notes, projects, chat, Mango ----
  'task.assigned': s('tasks.view'),
  'task.voice': s('tasks.view'),
  'task.due': s('tasks.view'),
  'task.proof': s('tasks.view'),
  'task.blocked': s('tasks.view'),
  'work.correction': s('tasks.view'),
  'note.new': s(),
  'note.reminder': s(),
  'project.member': s('projects.view'),
  'project.task': s('projects.view'),
  'project.completed': s('projects.view'),
  'chat.message': s('chat.use'),
  'chat.mention': s('chat.use'),
  'mango.approval_request': s('settings.manage'),
  'mango.approval': s(),
  'mango.briefing': s(),
  'mango.delegation': s('tasks.view'),
  'mango.rule': s(),

  // ---- service, warranty, materials, stores ----
  'service.assigned': s('services.view'),
  'service.status': s('services.view'),
  'service.extra': s('services.view'),
  'service.discount': s('services.assign'),
  'service.discount_decided': s('services.view'),
  // The bill is made on the ticket's own page: a login that may not open tickets (a sales admin or an accountant with billing.create) is not told.
  'service.billing': s('billing.create', { strict: true }),
  'service.billed': s('services.view'),
  'service.collection': s(['services.view', 'payments.create', 'payments.view']),
  'service.voice': s('services.view'),
  'service.started': s('services.view'),
  'service.paused': s('services.view'),
  'service.done': s('services.view'),
  'warranty.assigned': s('warranty.view'),
  'warranty.status': s('warranty.view'),
  'warranty.overdue': s('warranty.view'),
  'materials.request': s('materials.approve'),
  'materials.issue': s(MATERIALS),
  'materials.issued': s(MATERIALS),
  'materials.approved': s(MATERIALS),
  'materials.rejected': s(MATERIALS),
  'materials.decided': s(MATERIALS),
  'stores.transfer': s('inventory.view'),

  // ---- money, purchases, partners as the company sees them ----
  'actions.assigned': s(SEE_ACTIONS),
  'billing.credit_request': s('billing.approve'),
  'billing.credit_decision': s('billing.view'),
  'finance.credit': s('billing.approve'),
  // The person who recorded a payment the checks desk rejected: a customer's receipt (payments) or a vendor payment (purchases.edit); payproof/service.js narrows it by kind.
  'payment.check': s(['payments.view', 'payments.create', 'payments.verify', 'purchases.edit', 'purchases.view']),
  'payment.report': s('payments.verify'),
  'purchase.request': s(['purchases.view', 'purchases.edit']), // a new request goes to those who approve (purchases.edit)
  // What became of a purchase request, told to the person who asked: anyone who may raise one (a technician asks for material with materials.use alone).
  'purchase.decided': s(['purchases.view', 'purchases.create', 'materials.use', 'inventory.adjust']),
  'purchase.order': s('purchases.view'),
  'purchase.quote': s('purchases.view'),
  'purchase.courier': s('purchases.view'),
  'vendor.bank': s(['vendors.view', 'purchases.edit']),
  'vendor.document': s(['vendors.view', 'vendors.edit']),
  'vendor.profile': s(['vendors.view', 'vendors.edit']), // a vendor changed the details printed on its invoices (modules/vendor-identity)
  'vendor.claim': s(['vendors.view', 'purchases.view', 'purchases.edit']), // the vendor's answer goes to those who decide claims (purchases.edit)
  'vendor.credit': s(['vendors.view', 'purchases.view', 'purchases.edit']), // a limit crossing goes to those who order and pay (purchases.edit)
  'vendor.note': s(['vendors.view', 'settings.manage']),
  'rewards.gift': s('rewards.approve'),
  // Points added or taken by hand above the company's limit wait for a second approver; the asker hears the answer (rewards/accounts.js).
  'rewards.points': s('rewards.approve'),
  'conversation.message': s(READ_CONVERSATIONS),
  'partner.shipment_report': s(READ_CONVERSATIONS),
  // A dealer's order, return, shortage or claim goes to its distributor's portal logins, or to the company's staff when it buys from the company.
  'partner.order': both(['billing.create', 'billing.view'], 'selling.view'),
  'partner.return': both(['billing.edit', 'billing.view'], 'selling.view'),
  'partner.received': s('billing.view'),
  // The courier's steps on a shipment between the two sides of the network, and the month-end ledger (partners/track.js, monthly-ledger.js).
  'partner.courier': s('billing.view'),
  'partner.ledger': s('billing.view'),
  'partner.shortage': both(['billing.edit', 'billing.view'], 'selling.view'),
  'partner.claim': both(['warranty.edit', 'warranty.view'], 'warranty.view'),
  'partner.retail': s('reports.view'),
  // A distributor's product ran out or low (partners/stock-levels.js), to those who send it stock.
  'partner.stock_level': s('billing.view'),
  // The same type goes to the company (a link into the CRM) and to a partner's own logins (a link into the portal).
  partner: both(['customers.view', 'vendors.view', 'billing.view', 'warranty.view'], ['selling.view', 'buying.view']),

  // ---- people: attendance, leave, pay, holidays, birthdays ----
  'attendance.rules': s('attendance.mark'),
  'attendance.corrected': s('attendance.mark'),
  'attendance.outside': s('leave.approve'),
  'leave.request': s('leave.approve'),
  'leave.applied_for_you': s(['leave.apply', 'attendance.mark']),
  'leave.approved': s(['leave.apply', 'attendance.mark']),
  'leave.rejected': s(['leave.apply', 'attendance.mark']),
  'leave.cancel_decided': s(['leave.apply', 'attendance.mark']),
  'leave.deleted': s(['leave.apply', 'attendance.mark']),
  'leave.company': s(['leave.apply', 'attendance.mark']),
  'leave.company_cancelled': s(['leave.apply', 'attendance.mark']),
  // Salary text is for the person it is about (payroll.self) or those who run pay (payroll.manage), never a login that holds neither.
  'advance.given': s(['payroll.self', 'payroll.manage']),
  'advance.updated': s(['payroll.self', 'advances.manage']),
  'payroll.slip': s(['payroll.self', 'payroll.manage']),
  'holiday.wish': s(),
  'holiday.reminder': s(),
  'holiday.upcoming': s(),
  'birthday.wish': s(),
  'birthday.today': s(),

  // ---- the company itself ----
  'backup.reminder': s('settings.manage'),
  team: s('team.view'),
  plan: s('settings.manage'),
  platform: s('settings.manage'),
  'olddata.received': s('olddata.manage'),
  'olddata.handled': s('olddata.upload'),

  // ---- the HR module (docs/HRMS_PLAN.md): HR and the Super Admin get the administrative notices; an employee gets company news,
  // event invitations, a document HR has ready for them and the updates of their own feedback or complaint ----
  'hrms.announcement': hrEmployee(),
  'hrms.announcement.reminder': hrEmployee(),
  'hrms.event.invite': hrEmployee(),
  'hrms.event.update': hrEmployee(),
  'hrms.event.cancel': hrEmployee(),
  'hrms.event.reminder': hrEmployee(),
  'hrms.document.ready': hrEmployee(),
  'hrms.grievance.status': hrEmployee(),
  'hrms.grievance.reply': hrEmployee(),
  'hrms.grievance.resolved': hrEmployee(),
  'hrms.grievance.closed': hrEmployee(),
  'hrms.grievance.reopen': hrEmployee(),
  'hrms.grievance.new': hrAdmin(),
  'hrms.grievance.assigned': hrAdmin(),
  'hrms.grievance.activity': hrAdmin(),
  'hrms.exit.new': hrAdmin(),
  'hrms.exit.review': hrAdmin(),
  'hrms.exit.approved': hrAdmin(),
  'hrms.exit.waived': hrAdmin(),
  'hrms.exit.withdrawn': hrAdmin(),
  'hrms.exit.completed': hrAdmin(),
  'hrms.exit.interview': hrAdmin(),
  'hrms.exit.reminder': hrAdmin(),
  'hrms.settlement.approval': hrAdmin(),
  'hrms.settlement.approved': hrAdmin(),
  'hrms.settlement.cancelled': hrAdmin(),
  'hrms.settlement.paid': hrAdmin(),
  'hrms.asset.return': hrAdmin(),
  'hrms.asset.warranty': hrAdmin(),

  // ---- a partner's portal logins ----
  // partnerNeeds: the portal permissions (any one) of the pages the type's links open (a vendor's orders, claims and bills; a distributor's or
  // dealer's buying, selling, stock, money, warranty and rewards). A login whose role in its partner lacks them is sent no new notice of the
  // type, and the bell hides the old ones (notification-guard hiddenTypesFor), so the amounts and names in them are only for those who may read them.
  'portal.order': p({ partnerNeeds: ['orders.view', 'buying.view'] }),
  'portal.quote': p({ partnerNeeds: ['orders.view'] }),
  'portal.sale': p({ partnerNeeds: ['buying.view', 'selling.view', 'stock.view'] }),
  'portal.dispatch': p({ partnerNeeds: ['buying.view', 'selling.view', 'stock.view'] }),
  'portal.courier': p({ partnerNeeds: ['orders.view', 'buying.view', 'selling.view', 'stock.view'] }),
  'portal.ledger': p({ partnerNeeds: ['money.view'] }),
  // Out of stock or low: a distributor's or dealer's own, or the company's stock of a vendor's products (partners/stock-levels.js), and a dealer's told to its distributor.
  'portal.stock_level': p({ partnerNeeds: ['stock.view', 'orders.view'] }),
  'portal.dealer_stock': p({ partnerNeeds: ['selling.view'] }),
  'portal.received': p({ partnerNeeds: ['buying.view', 'selling.view', 'stock.view'] }),
  'portal.return': p({ partnerNeeds: ['buying.view'] }),
  'portal.shortage': p({ partnerNeeds: ['buying.view'] }),
  'portal.payment': p({ partnerNeeds: ['money.view'] }),
  'portal.payment_due': p({ partnerNeeds: ['money.view'] }),
  'portal.credit': p({ partnerNeeds: ['money.view'] }),
  'portal.claim': p({ partnerNeeds: ['warranty.view'] }),
  'portal.warranty': p({ partnerNeeds: ['warranty.view'] }),
  'portal.rewards': p({ partnerNeeds: ['rewards.view'] }),
  'portal.message': p({ partnerNeeds: ['messages.view'] }),
  'portal.shipment_report': p({ partnerNeeds: ['messages.view'] }),
  'portal.customer_request': p({ partnerNeeds: ['warranty.view'] }),
  // The rules engine names the permission of each notice's own page when it sends one (modules/rules/engine.js), as the page's text differs.
  'portal.rule': p({ strict: false }),
};

/**
 * Types built from a fixed start and a computed end (`leave.${status}`): the start, and the endings the code uses. The test
 * reads the source for these too; every ending must be an entry of RULES above.
 */
export const COMPUTED = [{ prefix: 'leave.', endings: ['approved', 'rejected'] }];

/** What an unregistered type gets: only a staff login that is the named recipient. An unknown HR type is HR-only. */
export const FAIL_SAFE = { audience: STAFF, failSafe: true };
export const FAIL_SAFE_HR = { audience: STAFF, needs: ['hrms.manage'], hr: 'admin', strict: true, failSafe: true };

/** The rule for a type, and whether the registry knows it. */
export function ruleFor(type) {
  const rule = Object.hasOwn(RULES, type) ? RULES[type] : null;
  if (rule) return { rule, known: true };
  return { rule: /^hrms\./.test(String(type || '')) ? FAIL_SAFE_HR : FAIL_SAFE, known: false };
}

export const audiencesOf = (rule) => [].concat(rule.audience || STAFF);

// ---------------------------------------------------------------- the pages a link opens

/**
 * Pages of the CRM by the permission (any one) that opens them: the route gates of the app (frontend modules' routes). The longest
 * matching start wins; a path that is not listed is open to every staff login (the profile, the helper, Mango).
 */
const STAFF_PAGES = [
  ['/dashboard', ['dashboard.view']],
  ['/todo', ['tasks.view']],
  ['/leads', ['leads.view']],
  ['/customers', ['customers.view']],
  ['/customer-requests', ['services.view']],
  ['/services/crew', ['services.assign']],
  ['/services/settings', ['settings.manage']],
  ['/services', ['services.view']],
  ['/jobs', ['services.view']],
  ['/billing', ['billing.view']],
  ['/finance', ['billing.view']],
  ['/payments', ['payments.view']],
  ['/team', ['team.view']],
  ['/reports', ['reports.view']],
  ['/network-reports', ['reports.view']],
  ['/settings', ['settings.manage']],
  ['/plan', ['settings.manage']],
  ['/audit', ['audit.view']],
  ['/actions', SEE_ACTIONS],
  ['/ai-calls', ['ai_calls.manage']],
  ['/attendance', ['attendance.mark']],
  ['/birthday-automation', ['birthdays.manage']],
  ['/calls', ['calls.view']],
  ['/chat', ['chat.use']],
  ['/field-visits', ['field.use', 'field.view_team']],
  ['/holidays', ['holidays.view']],
  ['/issues', MATERIALS],
  ['/mail', ['mail.use']],
  ['/messages', READ_CONVERSATIONS],
  ['/old-data', ['olddata.upload']],
  ['/outreach', ['outreach.view', 'outreach.followup']],
  ['/partners', ['customers.view', 'vendors.view', 'billing.view', 'warranty.view']],
  ['/payroll', PAYROLL],
  ['/price-list', ['price_list.view']],
  ['/pricing', ['pricing.view']],
  ['/projects', ['projects.view']],
  ['/rewards', ['rewards.view']],
  ['/vacancies', ['vacancies.view']],
  ['/warehouse', ['warehouse.view']],
  ['/warehouses', ['inventory.view']],
  ['/warranty', ['warranty.view']],
  ['/whatsapp/bulk', ['whatsapp.bulk']],
  ['/whatsapp/templates', ['whatsapp.templates', 'whatsapp.view']],
  ['/whatsapp', ['whatsapp.view']],
  ['/hrms/updates', ['hrms.self']],
  ['/hrms/events', ['hrms.self']],
  ['/hrms/feedback', ['hrms.self']],
  ['/hrms', ['hrms.manage']],
];

const TRANSFER = ['buying.view', 'selling.view', 'stock.view'];
/** The portal: what a login's role inside its partner must allow (partners/staff.js); the business administrator may open all. */
const PORTAL_PAGES = [
  ['/portal/requests', ['orders.view']],
  ['/portal/orders', ['orders.view']],
  ['/portal/claims', ['warranty.view']],
  ['/portal/sales-through', ['reports.view']],
  ['/portal/bills', ['money.view']],
  ['/portal/payments', ['money.view']],
  ['/portal/credit', ['money.view']],
  ['/portal/statement', ['money.view']],
  ['/portal/money', ['money.view']],
  ['/portal/messages', ['messages.view']],
  ['/portal/team', ['users.manage']],
  ['/portal/buying/', TRANSFER],
  ['/portal/selling/', TRANSFER],
  ['/portal/buying', ['buying.view']],
  ['/portal/selling', ['selling.view']],
  ['/portal/stock', ['stock.view']],
  ['/portal/warranty', ['warranty.view']],
  ['/portal/rewards', ['rewards.view']],
  ['/portal/reports', ['reports.view']],
];

/**
 * The path of an in-app link, or null when it is not one (an address elsewhere, a scheme, a protocol-relative address, or a path that
 * climbs out of the page it names: `/portal/../leads` is not a portal page to a browser).
 */
export function pathOf(link) {
  const text = String(link ?? '').trim();
  if (!text || !text.startsWith('/') || text.startsWith('//') || text.includes('\\')) return null;
  // A browser drops a tab or a line break wherever it stands in an address ("/portal/.<tab>./leads" is "/portal/../leads"): no control character is a link.
  if (/\p{Cc}/u.test(text)) return null;
  const path = text.split(/[?#]/)[0];
  if (/(^|\/)(\.|%2e){1,2}(\/|$)/i.test(path) || /%(2f|5c)/i.test(path)) return null;
  return path;
}

const longest = (table, path) => {
  let hit = null;
  for (const row of table) {
    const start = row[0];
    const match = start.endsWith('/') ? path.startsWith(start) : path === start || path.startsWith(`${start}/`);
    if (match && (!hit || start.length > hit[0].length)) hit = row;
  }
  return hit;
};

/** 'portal' (a page of the partner portal), 'staff' (a page of the CRM) or 'none' (no link, or one that is not an in-app path). */
export function linkKind(link) {
  const path = pathOf(link);
  if (path === null) return 'none';
  return path === '/portal' || path.startsWith('/portal/') ? 'portal' : 'staff';
}

/** The staff permissions (any one) that open the page a link names, or null when every staff login may open it. */
export const staffPageNeeds = (link) => {
  const path = pathOf(link);
  return path ? longest(STAFF_PAGES, path)?.[1] ?? null : null;
};

/** The portal permissions (any one) that open the page a link names, or null when every portal login may open it. */
export const partnerPageNeeds = (link) => {
  const path = pathOf(link);
  return path ? longest(PORTAL_PAGES, path)?.[1] ?? null : null;
};

/**
 * A pattern for the stored links of the pages a login may NOT open any more (its role lost the permission after the notice was stored),
 * or null when it may open them all. The bell leaves those rows out, so a notice whose amounts and names sit behind a page the login
 * can no longer open is not read either. The same tables and the same "longest start wins" as staffPageNeeds and partnerPageNeeds;
 * `may(needs)` says whether the login holds any one of those permissions. `kind` is 'staff' or 'portal'.
 */
export function closedLinks(kind, may) {
  const table = kind === 'portal' ? PORTAL_PAGES : STAFF_PAGES;
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const end = '(?:[/?#]|$)';
  const parts = [];
  for (const [start, needs] of table) {
    if (may(needs)) continue;
    // A longer page inside this one that the login may still open (/services/crew inside /services) is not closed along with it.
    const inside = table.filter(([s, n]) => s.length > start.length && s.startsWith(start) && may(n)).map(([s]) => `${escape(s.slice(start.length))}${s.endsWith('/') ? '' : end}`);
    parts.push(`^${escape(start)}${inside.length ? `(?!${inside.join('|')})` : ''}${start.endsWith('/') ? '' : end}`);
  }
  return parts.length ? new RegExp(parts.map((p) => `(?:${p})`).join('|')) : null;
}
