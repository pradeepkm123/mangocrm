import { Tenant, Role, User, Setting } from '../models/index.js';
import { ALL_PERMISSIONS, PERM_VERSION, ROLE_ADDITIONS, EVERY_ROLE_ADDITIONS, SYSTEM_ROLES, RENAMED_ROLES, RETIRED_ROLES, ROLE_ONLY, PARTNER_ROLE, roleMayHold } from '../config/permissions.js';
import { Vendor, BillingProfile } from '../modules/billing-plus/model.js';
import { SETTINGS_KEY } from '../modules/billing-plus/settings.js';
import { TradeLink, TradePartner, DealerInvite } from '../modules/partners/model.js';
import { noteCreditChange } from '../modules/finance/history.js';
import { MAX_CREDIT_DAYS, CREDIT_DAYS_LIMITED_REASON, CREDIT_DAYS_LIMITED_NOTICE } from '../utils/creditDays.js';
import { runWithTenant, asCompany } from '../utils/tenantContext.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.service.js';
import { notifyMany } from './notification.service.js';

const X = { crossTenant: true };

/** The built-in role a retired one that people still have is closest to (its starting checklist in Roles & features). */
const RETIRED_WORKS_LIKE = { sales_manager: 'sales_admin', team_leader: 'sales_admin', support_executive: 'branch_admin', read_only: 'staff' };

/**
 * Upgrades organizations created before the current permission catalogue version:
 * - grants each system role the permissions added for it in later versions,
 *   without removing anything an administrator changed;
 * - Super Admin gets every permission;
 * - creates system roles that did not exist yet (e.g. Support staff, Admin staff, Sales admin);
 * - gives renamed system roles their new default name, unless an administrator renamed them;
 * - retires the dropped built-in roles (RETIRED_ROLES): deleted where nobody has them, otherwise kept
 *   as the company's own role (same features and reach) so nobody loses access;
 * - (version 9) takes powers kept to certain roles (ROLE_ONLY: deciding leave is HR's and the Super
 *   Admin's) away from every other role and person, so Roles & features shows what really applies;
 * - gives every role, the company's own roles included, the permissions added for all of them in later
 *   versions (EVERY_ROLE_ADDITIONS, e.g. version 10: seeing the Price List; version 12: Job Vacancies).
 * Idempotent: each tenant records the version it was upgraded to.
 */
/** Removes each ROLE_ONLY power from the roles, and the personal grants, that may not hold it. */
async function dropKeptPowers(tenantId) {
  const roles = await Role.find({ tenantId }).select('_id key worksLike').setOptions(X);
  for (const perm of Object.keys(ROLE_ONLY)) {
    const others = roles.filter((r) => !roleMayHold(r, perm)).map((r) => r._id);
    if (!others.length) continue;
    await Role.updateMany({ tenantId, _id: { $in: others } }, { $pull: { permissions: perm } }).setOptions(X);
    await User.updateMany({ tenantId, roleId: { $in: others } }, { $pull: { permGrants: perm } }).setOptions({ ...X, withDeleted: true });
  }
}

export async function upgradeTenantRoles() {
  const tenants = await Tenant.find({ $or: [{ 'settings.permVersion': { $lt: PERM_VERSION } }, { 'settings.permVersion': { $exists: false } }] }).setOptions(X);
  for (const t of tenants) {
    // Read the stored value: Mongoose would fill in the schema default for a missing field.
    const raw = await Tenant.collection.findOne({ _id: t._id }, { projection: { 'settings.permVersion': 1 } });
    const version = raw?.settings?.permVersion ?? 1;
    const roles = await Role.find({ tenantId: t._id, system: true }).setOptions(X);
    const byKey = new Map(roles.map((r) => [r.key, r]));
    for (const def of SYSTEM_ROLES) {
      const existing = byKey.get(def.key);
      if (!existing) {
        await Role.create({ ...def, tenantId: t._id, system: true });
        continue;
      }
      let add = [];
      if (def.key === 'tenant_admin') add = ALL_PERMISSIONS;
      else for (const [v, byRole] of Object.entries(ROLE_ADDITIONS)) if (Number(v) > version) add.push(...(byRole[def.key] || []));
      if (add.length) await Role.updateOne({ _id: existing._id, tenantId: t._id }, { $addToSet: { permissions: { $each: add } } }).setOptions(X);
      if (RENAMED_ROLES[def.key] && existing.name === RENAMED_ROLES[def.key]) {
        await Role.updateOne({ _id: existing._id, tenantId: t._id }, { $set: { name: def.name } }).setOptions(X);
      }
    }
    for (const r of roles.filter((x) => RETIRED_ROLES.includes(x.key))) {
      if (await User.exists({ tenantId: t._id, roleId: r._id }).setOptions(X)) {
        await Role.updateOne({ _id: r._id, tenantId: t._id }, { $set: { system: false, worksLike: RETIRED_WORKS_LIKE[r.key] } }).setOptions(X);
      } else {
        await Role.deleteOne({ _id: r._id, tenantId: t._id }).setOptions(X);
      }
    }
    if (version < 9) await dropKeptPowers(t._id);
    const forAll = Object.entries(EVERY_ROLE_ADDITIONS).filter(([v]) => Number(v) > version).flatMap(([, perms]) => perms);
    // Not the partner portal's hidden role: it holds no permission.
    if (forAll.length) await Role.updateMany({ tenantId: t._id, key: { $nin: ['tenant_admin', PARTNER_ROLE] } }, { $addToSet: { permissions: { $each: forAll } } }).setOptions(X);
    await Tenant.updateOne({ _id: t._id }, { $set: { 'settings.permVersion': PERM_VERSION } }).setOptions(X);
    logger.info({ tenant: String(t._id), from: version, to: PERM_VERSION }, 'Upgraded system roles');
  }
  return tenants.length;
}

// ---------- The 30-day limit on credit days ----------

const OVER = { creditDays: { $gt: MAX_CREDIT_DAYS } };
const WITH_DELETED = { ...X, withDeleted: true };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Tells the active portal logins of several partners one notice, with two reads for all of them (partners/notices.js tellPartner looks up one
 * partner at a time, which for a company with hundreds of links brought down is hundreds of reads at start). Never fails what it is called from.
 * Returns how many logins were told (the guard refuses a login whose role may not open the page the notice links to).
 */
async function tellDealers(tenantId, partnerIds, notice) {
  try {
    const ids = await asCompany(async () => {
      const partners = await TradePartner.find({ tenantId, status: 'active', _id: { $in: partnerIds } }).select('_id').lean();
      if (!partners.length) return [];
      return (await User.find({ tenantId, tradePartnerId: { $in: partners.map((p) => p._id) }, status: 'active' }).select('_id').lean()).map((u) => u._id);
    });
    return ids.length ? (await asCompany(() => notifyMany(tenantId, ids, notice))).length : 0;
  } catch {
    return 0;
  }
}

/** Brings one company's rows down; `done` counts what was changed and told, also when a step fails part-way. */
async function limitCompany({ id: tenantId, vendors, profiles, links, invites, setting }, done) {
  // Nobody made these changes: the history and the audit log name no person.
  const ctx = { tenantId, userId: null, userName: '' };
  const record = (change) => noteCreditChange(ctx, { ...change, why: 'edit', note: CREDIT_DAYS_LIMITED_REASON });
  // One row at a time, claimed by its own value: a second server starting at once brings down, and records, each row only once.
  const claim = async (Model, row, options = X) => (await Model.updateOne({ tenantId, _id: row._id, ...OVER }, { $set: { creditDays: MAX_CREDIT_DAYS } }).setOptions(options)).modifiedCount > 0;
  const terms = (row) => ({ from: { limit: row.creditLimit, days: row.creditDays }, to: { limit: row.creditLimit, days: MAX_CREDIT_DAYS } });
  const toldLinks = [];
  try {
    for (const v of vendors) {
      if (!(await claim(Vendor, v, WITH_DELETED))) continue;
      done.vendors += 1;
      await record({ kind: 'vendor', vendorId: v._id, ...terms(v) });
    }
    // The partner a customer record belongs to (when it is one), for the history of its company credit.
    const partnerOf = new Map(profiles.length
      ? (await TradePartner.find({ tenantId, customerId: { $in: profiles.map((p) => p.customerId) } }).select('_id customerId').setOptions(X).lean()).map((p) => [String(p.customerId), p._id])
      : []);
    for (const p of profiles) {
      if (!(await claim(BillingProfile, p))) continue;
      done.customers += 1;
      await record({ kind: 'company', customerId: p.customerId, partnerId: partnerOf.get(String(p.customerId)) || null, ...terms(p) });
    }
    for (const l of links) {
      if (!(await claim(TradeLink, l))) continue;
      done.links += 1;
      await record({ kind: 'network', linkId: l._id, partnerId: l.dealerId, providerId: l.distributorId, ...terms(l) });
      if (l.active) toldLinks.push(l);
    }
    if (invites) done.invites = (await DealerInvite.updateMany({ tenantId, state: 'pending', ...OVER }, { $set: { creditDays: MAX_CREDIT_DAYS } }).setOptions(X)).modifiedCount;
    if (setting) {
      const r = await Setting.updateOne({ tenantId, key: SETTINGS_KEY, userId: null, 'value.credit.defaultDays': { $gt: MAX_CREDIT_DAYS } }, { $set: { 'value.credit.defaultDays': MAX_CREDIT_DAYS } }).setOptions(X);
      done.defaults = r.modifiedCount;
    }
    // Each dealer whose own terms were brought down is told once, in its portal (an ended link has no one to tell), all in one go.
    if (toldLinks.length) {
      done.told += await tellDealers(tenantId, toldLinks.map((l) => l.dealerId), { type: 'portal.credit', title: 'Credit period limited to 30 days', body: CREDIT_DAYS_LIMITED_NOTICE, link: '/portal/credit' });
    }
  } finally {
    const parts = [
      done.vendors && plural(done.vendors, 'vendor'), done.customers && plural(done.customers, 'customer'), done.links && plural(done.links, 'dealer link'),
      done.invites && plural(done.invites, 'waiting dealer request'), done.defaults && 'the default credit days',
    ].filter(Boolean);
    if (parts.length) await audit({ tenantId, userName: 'System' }, 'credit.days_limited', { summary: `Credit days were limited to ${MAX_CREDIT_DAYS} days: ${parts.join(', ')}` });
  }
}

/**
 * The owner's limit of 30 credit days (utils/creditDays.js), for what was stored before it: a vendor, a customer's billing terms, a
 * distributor-dealer link (active or ended) and a waiting dealer request with more than 30 days, and the company's default credit
 * days, are brought down to 30. Each vendor, customer and link changed gets an entry in the Credit history (no person, the reason
 * "Credit days are limited to 30 days"), each company one audit-log row, and each dealer of an active link changed is told once in its
 * portal. What was issued (invoices, purchase orders, bills, quotes, transfers) is never rewritten.
 * Idempotent and cheap: the first reads find only what is over 30 (none, once done); a failure is logged and never stops the server, and
 * what is left is brought down by the next start. Returns what it changed, in all companies.
 */
export async function limitCreditDays() {
  const [vendors, profiles, links, invites, settings] = await Promise.all([
    Vendor.find(OVER).select('tenantId creditLimit creditDays').setOptions(WITH_DELETED).lean(),
    BillingProfile.find(OVER).select('tenantId customerId creditLimit creditDays').setOptions(X).lean(),
    TradeLink.find(OVER).select('tenantId distributorId dealerId active creditLimit creditDays').setOptions(X).lean(),
    DealerInvite.find({ ...OVER, state: 'pending' }).select('tenantId').setOptions(X).lean(),
    Setting.find({ key: SETTINGS_KEY, userId: null, 'value.credit.defaultDays': { $gt: MAX_CREDIT_DAYS } }).select('tenantId').setOptions(X).lean(),
  ]);
  const companies = new Map();
  const of = (row) => {
    const k = String(row.tenantId);
    if (!companies.has(k)) companies.set(k, { id: row.tenantId, vendors: [], profiles: [], links: [], invites: false, setting: false });
    return companies.get(k);
  };
  vendors.forEach((r) => of(r).vendors.push(r));
  profiles.forEach((r) => of(r).profiles.push(r));
  links.forEach((r) => of(r).links.push(r));
  invites.forEach((r) => { of(r).invites = true; });
  settings.forEach((r) => { of(r).setting = true; });

  const total = { companies: 0, vendors: 0, customers: 0, links: 0, invites: 0, defaults: 0, told: 0 };
  for (const company of companies.values()) {
    const done = { vendors: 0, customers: 0, links: 0, invites: 0, defaults: 0, told: 0 };
    try {
      await runWithTenant(company.id, () => limitCompany(company, done));
    } catch (err) {
      logger.error({ err, tenant: String(company.id) }, 'Credit days could not be limited for a company');
    }
    for (const k of Object.keys(done)) total[k] += done[k];
    if (done.vendors + done.customers + done.links + done.invites + done.defaults) total.companies += 1;
  }
  if (total.companies) logger.info({ ...total }, `Credit days limited to ${MAX_CREDIT_DAYS} days`);
  return total;
}
