import crypto from 'node:crypto';
import { z } from 'zod';
import { User, Session } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { loginEnded } from '../../services/notification.service.js';
import { inviteMailView } from '../../services/account-mail.js';
import { disconnectUserSockets } from '../../realtime/socket.js';
import { keepOnePartnerAdmin } from '../../services/admin-guard.js';
import { fields } from '../../validators/index.js';
import { TradePartner, PartnerRole } from './model.js';
import { me } from './common.js';
import { giveLogin, resendLogin } from './service.js';

/**
 * A partner's own people (brief 20.1, 20.2). Its business administrator adds employees in the portal
 * (Team) and gives each a role: built in (editable, the administrator's excepted) or its own, made of
 * permissions by area. Every portal route needs its area's permission (RULES below, checked by
 * portalGuard for every request of a portal login, before any route runs). A login with no role, as
 * every login made by the company or before roles existed, is a business administrator.
 */

// ------------------------------------------------------------------ the catalogue

/** The areas of each side's portal, and what can be allowed in each. */
export const AREAS = {
  trade: [
    { key: 'buying', label: 'Buying', about: 'Purchases, orders to suppliers, receiving shipments, returns', actions: ['view', 'manage'] },
    { key: 'selling', label: 'Selling', about: 'Sales, retail bills, customers, dealers and dealer prices', actions: ['view', 'manage'] },
    { key: 'stock', label: 'Stock', about: 'Stock, serial numbers, receiving and dispatching goods', actions: ['view', 'manage'] },
    { key: 'money', label: 'Money', about: 'Bills, payments, payment checks, credit and statements', actions: ['view', 'manage', 'approve'] },
    { key: 'warranty', label: 'Warranty', about: 'Warranty claims and serial look-ups', actions: ['view', 'manage'] },
    { key: 'rewards', label: 'Rewards', about: 'Points, gifts, coupons and targets', actions: ['view', 'manage'] },
    { key: 'reports', label: 'Reports', about: 'Business reports', actions: ['view', 'export'] },
    { key: 'messages', label: 'Messages', about: 'Conversations with the company, your distributor or dealers, and your customers', actions: ['view', 'manage'] },
    { key: 'users', label: 'Team', about: 'People and their roles', actions: ['manage'] },
  ],
  vendor: [
    { key: 'orders', label: 'Orders', about: 'Requests for quotation, purchase orders and dispatches', actions: ['view', 'manage'] },
    { key: 'money', label: 'Money', about: 'Bills, payments, credit and the statement', actions: ['view', 'approve'] },
    { key: 'warranty', label: 'Claims', about: 'Shortage, damage and warranty claims', actions: ['view', 'manage'] },
    { key: 'reports', label: 'Reports', about: 'Sales-through', actions: ['view', 'export'] },
    { key: 'messages', label: 'Messages', about: 'Conversations with the company', actions: ['view', 'manage'] },
    { key: 'users', label: 'Team', about: 'People and their roles', actions: ['manage'] },
  ],
};
export const ACTION_LABEL = { view: 'See', manage: 'Create and change', approve: 'Approve', export: 'Print and export' };
const sideOf = (kind) => (kind === 'vendor' ? 'vendor' : 'trade');
export const permissionsOf = (kind) => AREAS[sideOf(kind)].flatMap((a) => a.actions.map((x) => `${a.key}.${x}`));

/** The built-in roles: the administrator's is fixed; the others start with these and can be changed. */
export const BUILT_IN = {
  trade: [
    { key: 'admin', name: 'Business administrator', permissions: null },
    { key: 'sales', name: 'Sales employee', permissions: ['buying.view', 'selling.view', 'selling.manage', 'stock.view', 'warranty.view', 'rewards.view', 'reports.view', 'messages.view', 'messages.manage'] },
    { key: 'accountant', name: 'Accountant', permissions: ['money.view', 'money.manage', 'money.approve', 'buying.view', 'selling.view', 'reports.view', 'reports.export', 'messages.view', 'messages.manage'] },
    { key: 'warehouse', name: 'Warehouse employee', permissions: ['stock.view', 'stock.manage', 'buying.view', 'selling.view', 'messages.view', 'messages.manage'] },
    { key: 'technician', name: 'Service technician', permissions: ['warranty.view', 'warranty.manage', 'stock.view', 'messages.view', 'messages.manage'] },
  ],
  vendor: [
    { key: 'admin', name: 'Business administrator', permissions: null },
    { key: 'sales', name: 'Sales employee', permissions: ['orders.view', 'orders.manage', 'reports.view', 'messages.view', 'messages.manage'] },
    { key: 'accountant', name: 'Accountant', permissions: ['money.view', 'money.approve', 'orders.view', 'reports.view', 'reports.export', 'messages.view', 'messages.manage'] },
    { key: 'warehouse', name: 'Warehouse employee', permissions: ['orders.view', 'orders.manage', 'messages.view', 'messages.manage'] },
    { key: 'technician', name: 'Service technician', permissions: ['warranty.view', 'warranty.manage', 'messages.view', 'messages.manage'] },
  ],
};

/** Whether this portal login may: the business administrator may do everything. */
export const partnerCan = (p, perm) => Boolean(p && (p.admin || p.perms?.has(perm)));
const anyOf = (p, perms) => perms.some((x) => partnerCan(p, x));

// ------------------------------------------------------------------ every portal route, by area

const OPEN = 'open';
const ANY_MANAGE = 'any_manage'; // uploads: whoever may change something somewhere
const R = (method, re, need) => ({ method, re, need });
const ID = '[^/]+';
const p = (s) => new RegExp(`^/portal/${s}$`);

/**
 * First match wins. `need` is OPEN, ANY_MANAGE, or a list of permissions of which one is enough. A
 * portal route with no rule is refused, and a test checks that every registered one has a rule.
 */
export const RULES = [
  R('*', p('me'), OPEN),
  R('GET', p('trade/summary'), OPEN), // trimmed to what the role may see (trimTradeSummary)
  R('GET', p('vendor/summary'), OPEN), // trimmed the same way (trimVendorSummary)
  // The overview's blocks (vendor-dashboard.js): open to every vendor role like the summary, and each block is worked out and sent only with the permission of the page it leads to.
  R('GET', p('vendor/dashboard'), OPEN),
  // The vendor's own record, read only. Open to every vendor role like the overview and the account page;
  // its credit terms and bank details come back null without "Money: see" (vendor-profile.js).
  R('GET', p('vendor/profile'), OPEN),
  R('*', p('team(/.*)?'), ['users.manage']),
  R('GET', p('account-mail/status'), ['users.manage', 'selling.manage']), // "can this company email an invitation now?" (modules/account-mail): for the two screens that give a login

  // Buying
  R('GET', p('trade/(purchases|suppliers|catalog)'), ['buying.view']),
  R('GET', p(`trade/catalog/${ID}`), ['buying.view']),
  R('GET', p('trade/shelves'), ['buying.view']),
  // A favourite is the partner's own bookmark: whoever may look at the catalogue may keep one.
  R('POST', p(`trade/catalog/${ID}/favourite`), ['buying.view']),
  R('DELETE', p(`trade/catalog/${ID}/favourite`), ['buying.view']),
  R('GET', p('trade/orders'), ['buying.view', 'selling.view']),
  R('POST', p('trade/orders'), ['buying.manage']),
  R('POST', p(`trade/orders/${ID}/cancel`), ['buying.manage']),
  R('POST', p(`trade/orders/${ID}/decline`), ['selling.manage']),
  R('GET', p(`trade/transfers/${ID}`), ['buying.view', 'selling.view', 'stock.view']),
  // The company's tax invoice of a sale to this partner, as a sheet and as a PDF (modules/partner-invoices): whoever may read the sale (or the money page).
  R('GET', p(`trade/transfers/${ID}/(invoice|pdf)`), ['buying.view', 'selling.view', 'stock.view', 'money.view']),
  R('POST', p(`trade/transfers/${ID}/receive`), ['buying.manage', 'stock.manage']),
  // The courier's steps on a shipment, by whichever side holds it (partners/track.js checks which side).
  R('POST', p(`trade/transfers/${ID}/track`), ['buying.manage', 'selling.manage', 'stock.manage']),
  R('GET', p('trade/returns'), ['buying.view', 'selling.view']),
  R('POST', p('trade/returns'), ['buying.manage']),
  R('POST', p(`trade/returns/${ID}/decide`), ['selling.manage']),

  // Selling
  R('GET', p(`trade/(sales|retail|customers)(/${ID})?`), ['selling.view']),
  R('POST', p('trade/(sales|retail)'), ['selling.manage']),
  R('POST', p(`trade/sales/${ID}/cancel`), ['selling.manage']),
  R('POST', p(`trade/sales/${ID}/dispatch`), ['selling.manage', 'stock.manage']),
  R('GET', p('trade/(dealers|dealer-invites|dealers/check)'), ['selling.view']),
  R('GET', p(`trade/dealers/${ID}/(logins|stock)`), ['selling.view']),
  R('GET', p(`trade/dealer-retail(/${ID})?`), ['selling.view']), // the bills its dealers make to their customers
  R('*', p('trade/(dealers|dealer-invites)(/.*)?'), ['selling.manage']),
  R('GET', p(`pricing/lists(/${ID})?`), ['selling.view']),
  R('*', p('pricing/lists(/.*)?'), ['selling.manage']),
  R('POST', p('pricing/quote'), ['selling.view', 'buying.view']),
  R('POST', p('rewards/coupons/check'), ['selling.manage', 'buying.manage']),

  // Stock
  R('GET', p('trade/(stock|units)'), ['stock.view']),
  R('PATCH', p(`trade/stock/${ID}`), ['stock.manage']),
  R('GET', p(`trade/serials/${ID}`), ['stock.view', 'warranty.view', 'selling.view']),

  // Money
  R('GET', p(`trade/(bills|payments|statement)(/${ID}/pdf)?`), ['money.view']),
  R('GET', p(`trade/ledger/months(/${ID})?`), ['money.view']),
  // A bill of the partner's own as the company's tax invoice (modules/partner-invoices); the account as a ledger sheet and a PDF (modules/ledger-sheets).
  R('GET', p(`trade/bills/${ID}/invoice`), ['money.view']),
  R('GET', p('trade/ledger/(sheet|pdf)'), ['money.view']),
  R('POST', p('trade/(payments|payment-reports)'), ['money.manage']),
  R('GET', p(`trade/payment-checks(/${ID})?`), ['money.view']),
  R('POST', p(`trade/payment-checks/${ID}/proof`), ['money.manage']),
  R('POST', p(`trade/payment-checks/${ID}/(verify|reject)`), ['money.approve']),
  R('GET', p('finance/credit'), ['money.view']),
  R('POST', p('finance/credit-requests'), ['money.manage']),
  R('POST', p(`finance/credit-requests/${ID}/withdraw`), ['money.manage']),
  R('POST', p(`finance/credit-requests/${ID}/decide`), ['money.approve']),
  R('POST', p('(finance|trade|vendor)/files'), ANY_MANAGE),

  // Warranty
  R('GET', p('trade/claims'), ['warranty.view']),
  R('POST', p(`trade/claims(/${ID}/(forward|reject))?`), ['warranty.manage']),
  // End customers' service requests to the dealer that sold the unit (modules/mypages)
  R('GET', p('trade/customer-requests'), ['warranty.view']),
  R('POST', p(`trade/customer-requests/${ID}/(claim|close)`), ['warranty.manage']),

  // Messages (modules/conversations)
  R('GET', p('messages(/unread|/contacts)?'), ['messages.view']),
  R('GET', p(`messages/${ID}`), ['messages.view']),
  R('POST', p(`messages(/files|/${ID})?`), ['messages.manage']),

  // Rewards
  R('GET', p('rewards(/[a-z]+)?'), ['rewards.view']),
  R('POST', p(`rewards/(coupons|gifts|orders)/${ID}/[a-z]+`), ['rewards.manage']),

  // Reports (a file: reports.export, checked in portalGuard)
  R('GET', p(`trade/(reports|business-reports)(/${ID})?`), ['reports.view']),

  // A vendor's portal
  R('GET', p(`vendor/(orders|quotes)(/${ID})?`), ['orders.view']),
  R('POST', p(`vendor/(orders|quotes)/${ID}/[a-z]+`), ['orders.manage']),
  R('POST', p(`vendor/orders/${ID}/shipments/${ID}/status`), ['orders.manage']),
  // The vendor's own tax invoice for a dispatch (made, changed, printed: modules/vendor-invoices) and the details printed on it (modules/vendor-identity:
  // only the business administrator, users.manage, changes them). Listed before the bills rule below so the ledger sheet and PDF keep their own rule.
  R('PUT', p(`vendor/orders/${ID}/shipments/${ID}/invoice`), ['orders.manage']),
  R('GET', p(`vendor/orders/${ID}/shipments/${ID}/invoice(/pdf)?`), ['orders.view']),
  R('GET', p('vendor/invoice-details'), ['orders.view', 'money.view']),
  R('PATCH', p('vendor/invoice-details'), ['users.manage']),
  R('GET', p('vendor/statement/(sheet|pdf)'), ['money.view']),
  R('GET', p(`vendor/(bills|payments|statement|credit)(/${ID}(/pdf)?)?`), ['money.view']),
  R('GET', p(`vendor/ledger/months(/${ID})?`), ['money.view']),
  R('POST', p(`vendor/credit-requests/${ID}/decide`), ['money.approve']),
  R('GET', p(`vendor/claims(/${ID})?`), ['warranty.view']),
  R('POST', p(`vendor/claims/${ID}/answer`), ['warranty.manage']),
  R('GET', p('vendor/sales-through'), ['reports.view']),
  R('GET', p('vendor/stock'), ['orders.view']), // the company's stock of the products it supplies
];

/** The rule for a request, or null (refused). */
export function ruleFor(method, path) {
  const m = method.toUpperCase();
  return RULES.find((r) => (r.method === '*' || r.method === m) && r.re.test(path)) || null;
}

const refuse = (need) => ApiError.forbidden(`Your role does not allow this. Ask your business administrator for ${need}.`);

/**
 * Every request of a portal login to /portal: allowed only with its area's permission. Mounted in
 * routes/index.js before any route, so no route can be reached without it.
 */
export function portalGuard(req, _res, next) {
  const partner = req.ctx?.partner;
  if (!partner || !/^\/portal(\/|$)/.test(req.path) || partner.admin) return next();
  const rule = ruleFor(req.method, req.path.replace(/\/$/, ''));
  if (!rule) return next(refuse('access to this page'));
  if (rule.need === OPEN) return next();
  if (rule.need === ANY_MANAGE) return [...partner.perms].some((x) => /\.(manage|approve)$/.test(x)) ? next() : next(refuse('a permission to change something'));
  if (!anyOf(partner, rule.need)) return next(refuse(`“${rule.need.map(labelOf).join('” or “')}”`));
  // A report as a file needs its own permission.
  if (/^\/portal\/trade\/business-reports\//.test(req.path) && req.query?.format && !partnerCan(partner, 'reports.export')) return next(refuse(`“${labelOf('reports.export')}”`));
  return next();
}

function labelOf(perm) {
  const [area, action] = perm.split('.');
  const a = [...AREAS.trade, ...AREAS.vendor].find((x) => x.key === area);
  return `${a?.label || area}: ${(ACTION_LABEL[action] || action).toLowerCase()}`;
}

/** The overview, with only what the role may see (null where it may not). */
export function trimTradeSummary(ctx, s) {
  const pp = ctx.partner;
  if (pp.admin) return s;
  const out = { ...s };
  if (!partnerCan(pp, 'money.view')) Object.assign(out, { company: null, suppliers: [], receivables: [], owe: null, owed: null, overdueOwe: null, overdueOwed: null });
  if (!partnerCan(pp, 'stock.view')) out.stock = null;
  if (!anyOf(pp, ['buying.view', 'stock.view'])) out.incoming = null;
  if (!partnerCan(pp, 'buying.view')) out.recentBuys = [];
  if (!partnerCan(pp, 'selling.view')) Object.assign(out, { packed: null, ordersToMe: null, returnsToMe: null, shortagesToMe: null, retail30: null, recentSales: [] });
  if (!partnerCan(pp, 'warranty.view')) Object.assign(out, { openClaims: null, claimsToMe: null });
  return out;
}
export function trimVendorSummary(ctx, s) {
  const pp = ctx.partner;
  if (pp.admin) return s;
  const out = { ...s };
  if (!partnerCan(pp, 'money.view')) Object.assign(out, { purchased: null, paid: null, outstanding: null, bills: null, overdue: null, credit: null, recentBills: [] });
  if (!partnerCan(pp, 'orders.view')) Object.assign(out, { openOrders: null, waiting: null, quotesWaiting: null, recentOrders: [] });
  return out;
}

/**
 * A vendor's order as the role may see it. The order itself (its value, lines and terms) is Orders: see.
 * What was paid and billed on it is Money: see ("Bills, payments, credit and the statement"), the same
 * as the pages the guard refuses without it: so no payment box and no bills of the order without it.
 */
export function trimVendorOrder(ctx, o) {
  const pp = ctx.partner;
  if (pp.admin || partnerCan(pp, 'money.view')) return o;
  const { money: _money, ...rest } = o;
  return { ...rest, ...(o.bills ? { bills: [] } : {}) };
}
export const trimVendorOrders = (ctx, page) => ({ ...page, items: page.items.map((o) => trimVendorOrder(ctx, o)) });

/** What the portal app shows of a login's role (auth/me). */
export const roleOfLogin = (p) => ({ name: p.roleName, admin: Boolean(p.admin), can: p.admin ? permissionsOf(p.kind) : [...p.perms] });

// ------------------------------------------------------------------ Team

const { id, email, optPhone } = fields;
export const TS = {
  member: z.object({ name: z.string().trim().min(2, 'Enter a name').max(100), email, phone: optPhone, roleId: id }),
  memberUpdate: z.object({ roleId: id.optional(), status: z.enum(['active', 'disabled']).optional() }),
  role: z.object({ name: z.string().trim().min(2, 'Name the role').max(60), permissions: z.array(z.string().max(40)).max(40) }),
  roleUpdate: z.object({ name: z.string().trim().min(2).max(60).optional(), permissions: z.array(z.string().max(40)).max(40).optional() }),
  userParam: z.object({ userId: id }),
  idParam: z.object({ id }),
};

/** Its built-in roles, made the first time its team is opened. */
async function ensureRoles(ctx, p) {
  const have = await PartnerRole.find({ tenantId: ctx.tenantId, partnerId: p.id, builtIn: true }).select('key').lean();
  const missing = BUILT_IN[sideOf(p.kind)].filter((b) => !have.some((h) => h.key === b.key));
  // Made as the company: an upsert names the partner, which a partner's own write may not.
  for (const b of missing) {
    await asCompany(() => PartnerRole.updateOne(
      { tenantId: ctx.tenantId, partnerId: p.id, key: b.key },
      { $setOnInsert: { tenantId: ctx.tenantId, partnerId: p.id, key: b.key, name: b.name, builtIn: true, permissions: b.permissions || [] } },
      { upsert: true },
    ));
  }
}

const roleView = (r, kind, members) => ({
  id: String(r._id), key: r.key, name: r.name, builtIn: Boolean(r.builtIn), admin: r.key === 'admin',
  permissions: r.key === 'admin' ? permissionsOf(kind) : r.permissions, members,
});
const memberView = (u, roles, adminRole, ctx) => {
  const r = u.partnerRoleId ? roles.find((x) => String(x._id) === String(u.partnerRoleId)) : adminRole;
  return {
    id: String(u._id), name: u.name, email: u.email, phone: u.phone || '', status: u.status, lastLoginAt: u.lastLoginAt || null, createdAt: u.createdAt,
    twoFactor: Boolean(u.twoFactor?.enabled), you: String(u._id) === String(ctx.userId),
    lastInviteMail: inviteMailView(u), // the last invitation email: { at, delivered, via, reason }, or null (services/account-mail.js)
    role: r ? { id: String(r._id), name: r.name, admin: r.key === 'admin' } : { id: null, name: 'No role', admin: false },
  };
};
// Its own people, read as the company (the partner guard lets a login read only its own user).
const people = (ctx, p, extra = {}) => asCompany(() => User.find({ tenantId: ctx.tenantId, tradePartnerId: p.id, ...extra }).sort({ status: 1, name: 1 }).lean());
const isAdminLogin = (u, adminRole) => !u.partnerRoleId || String(u.partnerRoleId) === String(adminRole?._id);

export async function team(ctx) {
  const p = me(ctx);
  await ensureRoles(ctx, p);
  const [roles, list] = await Promise.all([PartnerRole.find({ tenantId: ctx.tenantId, partnerId: p.id }).sort({ builtIn: -1, name: 1 }).lean(), people(ctx, p)]);
  const adminRole = roles.find((r) => r.key === 'admin');
  const members = list.map((u) => memberView(u, roles, adminRole, ctx));
  return {
    members,
    roles: roles.sort((a, b) => (a.key === 'admin' ? -1 : b.key === 'admin' ? 1 : 0)).map((r) => roleView(r, p.kind, members.filter((m) => m.role.id === String(r._id)).length)),
    areas: AREAS[sideOf(p.kind)].map((a) => ({ ...a, actions: a.actions.map((x) => ({ key: `${a.key}.${x}`, label: ACTION_LABEL[x] })) })),
  };
}

async function roleOf(ctx, p, roleId) {
  const r = await PartnerRole.findOne({ tenantId: ctx.tenantId, partnerId: p.id, _id: assertId(roleId) });
  if (!r) throw ApiError.badRequest('Pick one of your roles');
  return r;
}
const about = (p) => ({ entity: 'TradePartner', entityId: p.id });

/**
 * Someone who may manage users without being a business administrator cannot raise anyone above
 * themselves: no administrator role, no role allowing more than theirs, not their own role, and
 * administrators are left to administrators.
 */
const onlyAdmin = (what) => ApiError.forbidden(`Only a business administrator can ${what}`);
function mayGive(ctx, r) {
  const pp = ctx.partner;
  if (pp.admin) return;
  if (r.key === 'admin') throw onlyAdmin('give the business administrator role');
  const beyond = (r.permissions || []).filter((x) => !pp.perms.has(x));
  if (beyond.length) throw onlyAdmin(`give a role that allows more than yours (${beyond.map(labelOf).join(', ')})`);
}
function mayShape(ctx, r, perms) {
  const pp = ctx.partner;
  if (pp.admin) return;
  if (String(r?._id) === String(pp.roleId)) throw onlyAdmin('change the role you have yourself');
  if (r && (r.permissions || []).some((x) => !pp.perms.has(x))) throw onlyAdmin('change a role that allows more than yours');
  const beyond = perms.filter((x) => !pp.perms.has(x));
  if (beyond.length) throw onlyAdmin(`allow what your own role does not (${beyond.map(labelOf).join(', ')})`);
}

/** Adds an employee: a portal login with an invitation, in the role chosen. */
export async function addMember(ctx, input) {
  const p = me(ctx);
  await ensureRoles(ctx, p);
  const r = await roleOf(ctx, p, input.roleId);
  mayGive(ctx, r);
  const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: p.id });
  const out = await giveLogin(ctx, tp, input, about(p), { delegated: true, partnerRoleId: r.key === 'admin' ? null : r._id });
  await audit(ctx, 'partner.team.add', { ...about(p), summary: `${ctx.userName} added ${input.name} (${input.email}) to ${p.name} as ${r.name}` });
  return out;
}

async function memberOf(ctx, p, userId) {
  const u = await asCompany(() => User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), tradePartnerId: p.id }));
  if (!u) throw ApiError.notFound('Not one of your people');
  return u;
}

/** Changes someone's role, or switches their login off or on. A partner always keeps one active administrator. */
export async function updateMember(ctx, userId, input) {
  const p = me(ctx);
  const u = await memberOf(ctx, p, userId);
  if (String(u._id) === String(ctx.userId)) throw ApiError.badRequest('You cannot change your own role or switch yourself off. Another business administrator can.');
  const adminRole = await PartnerRole.findOne({ tenantId: ctx.tenantId, partnerId: p.id, key: 'admin' }).lean();
  if (!ctx.partner.admin) {
    if (isAdminLogin(u, adminRole)) throw onlyAdmin('change a business administrator');
    const now = await PartnerRole.findOne({ tenantId: ctx.tenantId, partnerId: p.id, _id: u.partnerRoleId }).lean();
    if ((now?.permissions || []).some((x) => !ctx.partner.perms.has(x))) throw onlyAdmin('change someone whose role allows more than yours');
  }
  const changes = [];
  let losesAdmin = false;
  const was = { partnerRoleId: u.partnerRoleId ?? null, status: u.status };
  if (input.roleId) {
    const r = await roleOf(ctx, p, input.roleId);
    const next = r.key === 'admin' ? null : r._id;
    if (String(next) !== String(u.partnerRoleId)) mayGive(ctx, r);
    if (String(next) !== String(u.partnerRoleId)) {
      losesAdmin ||= isAdminLogin(u, adminRole) && next !== null;
      u.partnerRoleId = next;
      changes.push(`role ${r.name}`);
    }
  }
  if (input.status && input.status !== (u.status === 'invited' ? 'active' : u.status)) {
    losesAdmin ||= input.status === 'disabled' && isAdminLogin(u, adminRole);
    u.status = input.status === 'active' && !u.passwordHash ? 'invited' : input.status;
    changes.push(input.status === 'disabled' ? 'switched off' : 'switched on');
  }
  if (!changes.length) return memberView(u.toObject(), [], adminRole, ctx);
  // Taking an administrator out (another role, or switched off) leaves at least one active business administrator, also when two such
  // requests arrive at the same moment: one lock per partner, the count and the write inside it (services/admin-guard.js).
  const write = () => asCompany(() => u.save());
  if (losesAdmin) await keepOnePartnerAdmin(ctx, p.id, u, { apply: write, undo: () => asCompany(() => User.updateOne({ tenantId: ctx.tenantId, _id: u._id }, { $set: was })) });
  else await write();
  // A new role or a login switched off counts from the next request; switched off also signs out.
  if (u.status === 'disabled') {
    await asCompany(() => Session.updateMany({ tenantId: ctx.tenantId, userId: u._id, revokedAt: null }, { $set: { revokedAt: new Date() } }));
    await disconnectUserSockets(u._id);
    loginEnded(ctx.tenantId, u._id);
  }
  await audit(ctx, 'partner.team.update', { ...about(p), summary: `${ctx.userName} changed ${u.name} at ${p.name}: ${changes.join(', ')}` });
  const roles = await PartnerRole.find({ tenantId: ctx.tenantId, partnerId: p.id }).lean();
  return memberView(u.toObject(), roles, adminRole, ctx);
}

export async function reinvite(ctx, userId) {
  const p = me(ctx);
  const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: p.id });
  return resendLogin(ctx, tp, userId, about(p), { delegated: true });
}

const checkPerms = (kind, perms) => {
  const all = new Set(permissionsOf(kind));
  const bad = perms.filter((x) => !all.has(x));
  if (bad.length) throw ApiError.badRequest(`Not a permission of your portal: ${bad.join(', ')}`);
  return [...new Set(perms)];
};

export async function createRole(ctx, input) {
  const p = me(ctx);
  mayShape(ctx, null, input.permissions);
  const r = await PartnerRole.create({
    tenantId: ctx.tenantId, partnerId: p.id, key: `own-${crypto.randomBytes(4).toString('hex')}`, name: input.name,
    builtIn: false, permissions: checkPerms(p.kind, input.permissions), createdBy: ctx.userId,
  });
  await audit(ctx, 'partner.team.role', { ...about(p), summary: `${ctx.userName} made the role ${r.name} at ${p.name}` });
  return roleView(r, p.kind, 0);
}

export async function updateRole(ctx, roleId, input) {
  const p = me(ctx);
  const r = await roleOf(ctx, p, roleId);
  if (r.key === 'admin') throw ApiError.badRequest('The business administrator can always do everything');
  mayShape(ctx, r, input.permissions || []);
  if (input.name !== undefined && !r.builtIn) r.name = input.name;
  if (input.permissions) r.permissions = checkPerms(p.kind, input.permissions);
  await r.save();
  await audit(ctx, 'partner.team.role', { ...about(p), summary: `${ctx.userName} changed the role ${r.name} at ${p.name}: ${r.permissions.join(', ') || 'nothing allowed'}` });
  const n = (await people(ctx, p, { partnerRoleId: r._id })).length;
  return roleView(r, p.kind, n);
}

export async function removeRole(ctx, roleId) {
  const p = me(ctx);
  const r = await roleOf(ctx, p, roleId);
  if (r.builtIn) throw ApiError.badRequest('A built-in role stays; change what it allows instead');
  if ((await people(ctx, p, { partnerRoleId: r._id })).length) throw ApiError.conflict('Give its people another role first');
  await PartnerRole.deleteOne({ tenantId: ctx.tenantId, partnerId: p.id, _id: r._id });
  await audit(ctx, 'partner.team.role', { ...about(p), summary: `${ctx.userName} removed the role ${r.name} at ${p.name}` });
  return { removed: true };
}
