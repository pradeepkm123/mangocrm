import mongoose from 'mongoose';
import { Role, Tenant, User } from '../models/index.js';
import { effectivePermissions, permissionFilter, branchAudience } from './access.service.js';
import { audiencesOf, closedLinks, linkKind, partnerPageNeeds, RULES, ruleFor, staffPageNeeds } from './notification-rules.js';
import { runWithTenant } from '../utils/tenantContext.js';
import { logger } from '../utils/logger.js';

/**
 * The central guard behind notify() (services/notification.service.js): who may be sent a notification, decided once, from the
 * database, at the moment it is sent. Nothing here stores, emits or pushes anything.
 *
 * A login is sent a notification only if, right now:
 *   1. it exists in this company (another company's login, a deleted one, is refused);
 *   2. its account is active (a disabled account, and so a leaver whose exit is closed, and an invitation not yet accepted, are not);
 *   3. it is the right KIND of login for the type (services/notification-rules.js): staff, or a partner's portal login;
 *   4. it holds the permission the type needs right now (its role, plus its own grants, minus its own removals: the same rule as a
 *      request, access.service.js), and, when the notice names a branch or an owner, that is inside the branch or the records its
 *      role covers;
 *   5. the link opens a page that login may open, and the text carries nothing that page would hide from it: a link a login may not
 *      open is taken off and the text stays, unless the type is strict (the text is only for those who may open the page).
 */

export const KIND = { STAFF: 'staff', PARTNER: 'partner' };

/**
 * Runs the guard's reads as the company the notice is for: a fresh tenant context, so it also works inside the request of another
 * company (a company's renewal request tells the platform owners, who live in their own company) and is never narrowed by the
 * requesting partner's or branch's view. Every query here names its tenantId.
 */
const inCompany = (tenantId, fn) => runWithTenant(tenantId, async () => await fn());

const sid = (x) => String(x?._id ?? x ?? '');
const list = (x) => [].concat(x ?? []).filter(Boolean);
const holdsAny = (held, needs) => !needs.length || needs.some((p) => held.has(p));

const warned = new Set();
/** A type the registry does not know is told once in the log; it still reaches the named staff login only. */
function warnUnknown(type) {
  if (warned.has(type)) return;
  warned.add(type);
  logger.warn({ type }, 'notification type is not in services/notification-rules.js: sent to the named staff login only');
}

/** Why a notification was not sent, for the log and the tests: a code, never any text of it. */
export const REASON = {
  NO_TYPE: 'no_type', AUDIENCE: 'audience', NO_USER: 'no_user', INACTIVE: 'inactive', KIND: 'wrong_kind',
  PERMISSION: 'permission', BRANCH: 'branch', OWNER: 'owner', PARTNER: 'partner_inactive', COMPANY: 'company_inactive', LINK: 'link',
};

/** The people (staff and portal logins) with their roles and partners, for one list of ids, in a few queries. */
async function load(tenantId, ids) {
  return inCompany(tenantId, async () => {
    const [users, tenant] = await Promise.all([
      User.find({ tenantId, _id: { $in: ids } }).setOptions({ withPartners: true })
        .select('status platformRole tradePartnerId partnerRoleId roleId branchId permGrants permRevokes managerId').lean(),
      Tenant.findOne({ _id: tenantId }).select('status').lean(),
    ]);
    const byId = new Map(users.map((u) => [sid(u._id), u]));
    const staff = users.filter((u) => !u.tradePartnerId);
    const roleIds = [...new Set(staff.map((u) => sid(u.roleId)))];
    const roles = roleIds.length ? await Role.find({ tenantId, _id: { $in: roleIds } }).select('key scope worksLike permissions').lean() : [];
    const partners = new Map();
    const partnerRoles = new Map();
    const TradePartner = mongoose.models.TradePartner;
    const PartnerRole = mongoose.models.PartnerRole;
    const partnerIds = [...new Set(users.filter((u) => u.tradePartnerId).map((u) => sid(u.tradePartnerId)))];
    if (partnerIds.length && TradePartner) {
      for (const tp of await TradePartner.find({ tenantId, _id: { $in: partnerIds }, status: 'active' }).select('_id kind').lean()) partners.set(sid(tp._id), tp);
      const prIds = [...new Set(users.filter((u) => u.partnerRoleId).map((u) => sid(u.partnerRoleId)))];
      if (prIds.length && PartnerRole) {
        for (const r of await PartnerRole.find({ tenantId, _id: { $in: prIds } }).select('partnerId key permissions').lean()) partnerRoles.set(sid(r._id), r);
      }
    }
    return { byId, roles: new Map(roles.map((r) => [sid(r._id), r])), partners, partnerRoles, tenant };
  });
}

/**
 * A company that is suspended or waiting to be deleted is switched off for every login of it but the platform owners (middleware/auth.js
 * contextForUser): nobody of it can sign in, so nothing is stored for them, shown on a lock screen or pushed to a phone.
 */
const companyOpen = (tenant, user) => (tenant ? (tenant.status ?? 'active') === 'active' : false) || user.platformRole === 'superadmin';

/** What a portal login may do inside its partner: the business administrator everything, a role its own list. */
function partnerHolds(user, data) {
  const role = user.partnerRoleId ? data.partnerRoles.get(sid(user.partnerRoleId)) : null;
  const admin = !user.partnerRoleId || role?.key === 'admin';
  // A role that has been removed gives nothing until another is chosen (middleware/auth.js).
  const perms = new Set(admin ? [] : role && sid(role.partnerId) === sid(user.tradePartnerId) ? role.permissions || [] : []);
  return { admin, has: (needs) => !needs.length || admin || needs.some((p) => perms.has(p)) };
}

/**
 * The people a record belongs to, read once for the whole list of logins being decided (their branch and their manager are what a role
 * that covers a branch or a team looks at). `ownerId` is the person the record belongs to, or the list of people it belongs to (a
 * ticket's technician, helper and creator).
 */
async function loadOwners(tenantId, ownerId) {
  const ids = [...new Set(list(ownerId).map(sid))].filter((x) => mongoose.isValidObjectId(x));
  const rows = ids.length
    ? await inCompany(tenantId, () => User.find({ tenantId, _id: { $in: ids } }).setOptions({ withPartners: true }).select('_id branchId managerId').lean())
    : [];
  return { ids, rows };
}

/** Whether the notice's record is inside the records a staff login's role covers: it is covered when any one of its owners is. */
function ownerInScope(user, role, owners) {
  if (owners.ids.includes(sid(user._id))) return true;
  let scope = role?.scope || 'own';
  if (scope === 'branch' && !user.branchId) scope = 'own'; // no home branch to hold: the person's own records (middleware/auth.js)
  if (scope === 'all') return true;
  if (scope === 'own' || !owners.rows.length) return false;
  if (scope === 'team') return owners.rows.some((o) => o.managerId && sid(o.managerId) === sid(user._id));
  return owners.rows.some((o) => o.branchId && sid(o.branchId) === sid(user.branchId));
}

const refuse = (reason) => ({ ok: false, reason });

/**
 * Decides, for each of `userIds`, whether this notice may be sent to that login and with which link.
 * `notice` is { type, link, needs, partnerNeeds, branchId, ownerId }. Returns Map(id → { ok: true, link } | { ok: false, reason }).
 */
export async function judge(tenantId, userIds, notice) {
  const out = new Map();
  const ids = [...new Set(list(userIds).map(sid))].filter((x) => mongoose.isValidObjectId(x));
  if (!ids.length) return out;
  if (!mongoose.isValidObjectId(sid(tenantId))) {
    for (const id of ids) out.set(id, refuse(REASON.NO_USER)); // no company: no login of it
    return out;
  }
  if (!notice?.type) {
    for (const id of ids) out.set(id, refuse(REASON.NO_TYPE));
    return out;
  }
  const { rule, known } = ruleFor(notice.type);
  if (!known) warnUnknown(notice.type);
  const audiences = audiencesOf(rule);
  if (!audiences.includes(KIND.STAFF) && !audiences.includes(KIND.PARTNER)) {
    for (const id of ids) out.set(id, refuse(REASON.AUDIENCE)); // an end customer is not a login: nothing sent through notify() reaches one
    return out;
  }
  const [data, owners] = await Promise.all([load(tenantId, ids), list(notice.ownerId).length ? loadOwners(tenantId, notice.ownerId) : null]);
  // A notice may name the permission it is narrowed by (`needs`); one that names none (an empty list) is held to the type's own, never to nothing.
  const own = list(notice.needs);
  const staffNeeds = own.length ? own : list(rule.needs);
  // The HR module's rule (HR and the Super Admin for its administrative notices, every employee for news and their own tickets) is a floor
  // that a notice's own `needs` cannot lower: a caller that picked its people by some other permission still cannot reach anyone outside it.
  const floor = rule.hr ? list(rule.needs) : [];
  const portalNeeds = list(notice.partnerNeeds ?? rule.partnerNeeds);
  const shared = audiences.length > 1;
  const branches = list(notice.branchId).map(sid); // one branch, or the several a record touches (both ends of a stock transfer)
  for (const id of ids) {
    const user = data.byId.get(id);
    if (!user) { out.set(id, refuse(REASON.NO_USER)); continue; }
    if (user.status !== 'active') { out.set(id, refuse(REASON.INACTIVE)); continue; }
    if (!companyOpen(data.tenant, user)) { out.set(id, refuse(REASON.COMPANY)); continue; }
    const kind = user.tradePartnerId ? KIND.PARTNER : KIND.STAFF;
    if (!audiences.includes(kind)) { out.set(id, refuse(REASON.KIND)); continue; }

    let may; // whether this login may open the page a link names
    if (kind === KIND.STAFF) {
      const role = data.roles.get(sid(user.roleId));
      const held = effectivePermissions(role, user);
      if (!holdsAny(held, staffNeeds) || !holdsAny(held, floor)) { out.set(id, refuse(REASON.PERMISSION)); continue; }
      if (branches.length && role?.scope !== 'all' && user.branchId && !branches.includes(sid(user.branchId))) { out.set(id, refuse(REASON.BRANCH)); continue; }
      if (owners && !ownerInScope(user, role, owners)) { out.set(id, refuse(REASON.OWNER)); continue; }
      may = (link) => {
        if (linkKind(link) !== 'staff') return false;
        const page = staffPageNeeds(link);
        return !page || holdsAny(held, page);
      };
    } else {
      if (!data.partners.has(sid(user.tradePartnerId))) { out.set(id, refuse(REASON.PARTNER)); continue; }
      const holds = partnerHolds(user, data);
      if (!holds.has(portalNeeds)) { out.set(id, refuse(REASON.PERMISSION)); continue; }
      may = (link) => {
        if (linkKind(link) !== 'portal') return false;
        const page = partnerPageNeeds(link);
        return !page || holds.has(page);
      };
    }

    if (notice.link && !may(notice.link)) {
      // The text of a strict type, or of one sent to both kinds, is only for those who may open the page: nothing is sent.
      if (rule.strict || shared) { out.set(id, refuse(REASON.LINK)); continue; }
      out.set(id, { ok: true, link: undefined, stripped: true });
      continue;
    }
    out.set(id, { ok: true, link: notice.link });
  }
  return out;
}

/** Logs what was refused, by code and count only. */
export function logRefusals(type, decisions) {
  const counts = {};
  for (const d of decisions.values()) if (!d.ok) counts[d.reason] = (counts[d.reason] || 0) + 1;
  if (Object.keys(counts).length) logger.debug({ type, refused: counts }, 'notification not sent');
}

/**
 * Types a login is never shown: those for another kind of login, and those that need a permission it no longer holds (a role changed
 * after they were stored). The bell list and its count leave them out, so an old notice cannot be read by someone who has since lost
 * the right to it. `ctx` is a request context (middleware/auth.js).
 */
export function hiddenTypesFor(ctx) {
  const partner = Boolean(ctx.tradePartnerId);
  const hidden = [];
  for (const [type, rule] of Object.entries(RULES)) {
    if (!audiencesOf(rule).includes(partner ? KIND.PARTNER : KIND.STAFF)) { hidden.push(type); continue; }
    if (partner) {
      const needs = list(rule.partnerNeeds);
      if (needs.length && !ctx.partner?.admin && !needs.some((p) => ctx.partner?.perms?.has(p))) hidden.push(type);
    } else {
      const needs = list(rule.needs);
      if (needs.length && !needs.some((p) => ctx.permissions?.has(p))) hidden.push(type);
    }
  }
  return hidden;
}

/**
 * A pattern for the links of the pages a login may no longer open, or null. A type that spans several families (a Mango rule's "Invoice
 * due soon", "Supplier bill due") cannot be hidden by its name, so the bell also leaves out a stored row whose link goes to a page the
 * login has since lost: its amounts and names were for those who can open that page. A row with no link (taken off when it was sent,
 * because the page was closed to that login) is not touched. `ctx` is a request context (middleware/auth.js).
 */
export function hiddenLinksFor(ctx) {
  if (ctx.tradePartnerId) return ctx.partner?.admin ? null : closedLinks('portal', (needs) => needs.some((p) => ctx.partner?.perms?.has(p)));
  return closedLinks('staff', (needs) => holdsAny(ctx.permissions ?? new Set(), needs));
}

/**
 * Everyone who holds a permission right now, in the company (and the branch): the one way to say "the people this needs". Staff logins
 * by default; with audience 'partner', the active portal logins whose role inside their partner allows `perm` (a portal permission such
 * as money.view), of one partner (`partnerId`) or of all. `who` is a request context or a tenant id.
 * Returns [{ _id, name }]: active, never the ids in `exclude`, at most `limit` (0 for no limit).
 */
export async function recipientsWithPerm(who, perm, { branchId = null, exclude = [], audience = KIND.STAFF, partnerId = null, limit = 1000 } = {}) {
  const tenantId = who?.tenantId ?? who;
  const skip = new Set(list(exclude).flat().map(sid));
  if (audience === KIND.PARTNER) {
    return inCompany(tenantId, async () => {
      const logins = await User.find({ tenantId, status: 'active', tradePartnerId: partnerId || { $ne: null } }).setOptions({ withPartners: true })
        .select('name status tradePartnerId partnerRoleId roleId').lean();
      const data = await load(tenantId, logins.map((u) => u._id));
      const found = logins.filter((u) => data.partners.has(sid(u.tradePartnerId)) && partnerHolds(u, data).has(list(perm)) && !skip.has(sid(u._id)));
      return (limit ? found.slice(0, limit) : found).map((u) => ({ _id: u._id, name: u.name }));
    });
  }
  return inCompany(tenantId, async () => {
    const query = User.find({ tenantId, status: 'active', $and: [await permissionFilter(tenantId, perm), await branchAudience(tenantId, branchId)] }).select('_id name');
    if (limit) query.limit(limit + skip.size);
    const users = await query.lean();
    const kept = users.filter((u) => !skip.has(sid(u._id)));
    return limit ? kept.slice(0, limit) : kept;
  });
}

/** Whether the login still exists in the company and is active: the check every push to a device makes before it sends. */
export async function loginIsLive(tenantId, userId) {
  if (!tenantId || !userId || !mongoose.isValidObjectId(sid(userId))) return false;
  return inCompany(tenantId, async () => Boolean(await User.exists({ tenantId, _id: userId, status: 'active' }).setOptions({ withPartners: true })));
}
