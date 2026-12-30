import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import env from '../config/env.js';
import { User, Role, Tenant } from '../models/index.js';
import { FEATURES } from '../config/permissions.js';
import { entitlement, platformConfig } from '../services/plan.service.js';
import { effectivePermissions } from '../services/access.service.js';
import { ApiError } from '../utils/errors.js';
import { tenantStore } from '../utils/tenantContext.js';
import { requiredFor } from '../services/twofactor.policy.js';

/**
 * Verifies the bearer access token and builds req.ctx from the database — never from
 * client-supplied tenant ids. Permissions are re-read per request, so role changes and
 * disabled accounts take effect immediately.
 */
export async function buildContext(token) {
  let payload;
  try {
    payload = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
  } catch {
    throw ApiError.unauthorized('Session expired, please sign in again');
  }
  const user = await User.findOne({ _id: payload.sub, tenantId: payload.tid });
  return contextForUser(user);
}

/**
 * Request context for an identified user: a session (buildContext) or a personal link token
 * (calendar feed, Siri hook). Permissions are the role's plus the person's own grants minus their
 * revokes (Roles & features), computed here on every request.
 */
export async function contextForUser(user) {
  if (!user || user.status !== 'active') throw ApiError.unauthorized('Account is not active');
  const [role, tenant, cfg] = await Promise.all([
    Role.findOne({ _id: user.roleId, tenantId: user.tenantId }),
    Tenant.findById(user.tenantId),
    platformConfig(),
  ]);
  if (!tenant) throw ApiError.unauthorized();
  if (tenant.status !== 'active' && user.platformRole !== 'superadmin') throw ApiError.forbidden(tenant.status === 'deletion_requested' ? 'This organization has been deleted' : 'Your organization is suspended');
  // The company requires two-factor sign-in of this person and it is not on yet: until it is, the
  // session reaches only its set-up (routes/index.js).
  const twoFactorSetup = !user.twoFactor?.enabled && requiredFor(tenant.settings?.twoFactor || 'off', { partner: user.tradePartnerId, roleKey: role?.key });
  if (user.tradePartnerId) return { ...(await partnerContext(user, tenant, cfg)), twoFactorSetup };

  // Scope 'branch' (Admin staff, Sales admin): everyone whose home branch is mine, and only that branch.
  // Without a home branch there is no branch to hold, so the role falls back to the person's own records.
  const homeBranchId = user.branchId || null;
  let scope = role?.scope || 'own';
  if (scope === 'branch' && !homeBranchId) scope = 'own';
  let teamIds = [];
  if (scope === 'team') {
    const reports = await User.find({ tenantId: user.tenantId, managerId: user._id }).select('_id');
    teamIds = reports.map((r) => r._id);
  } else if (scope === 'branch') {
    const mates = await User.find({ tenantId: user.tenantId, branchId: homeBranchId, _id: { $ne: user._id } }).select('_id');
    teamIds = mates.map((r) => r._id);
  }
  return {
    userId: user._id,
    userName: user.name,
    tenantId: user.tenantId,
    tenantName: tenant.name,
    plan: tenant.plan,
    // Plan features (leads, service, billing, attendance, field, whatsapp…) that are on today; an ended
    // trial or paid period leaves only the free plan. The platform owner has everything.
    features: new Set(user.platformRole === 'superadmin' ? FEATURES : entitlement(tenant, cfg).modules),
    roleId: role?._id,
    roleName: role?.name,
    roleKey: role?.key,
    roleWorksLike: role?.worksLike || null,
    scope,
    permissions: effectivePermissions(role, user),
    platformRole: user.platformRole,
    teamIds,
    homeBranchId,
    // Held to the home branch: the topbar switcher cannot widen what they see.
    branchLocked: scope === 'branch',
    twoFactorSetup,
  };
}

/**
 * A vendor's, distributor's or dealer's portal login: no staff permission at all (the role is not
 * read), no branch, their own records only. The partner must still be active; switching it off
 * signs every one of its logins out at the next request.
 */
async function partnerContext(user, tenant, cfg) {
  const TradePartner = mongoose.models.TradePartner;
  const tp = TradePartner && await TradePartner.findOne({ _id: user.tradePartnerId, tenantId: user.tenantId, status: 'active' }).lean();
  if (!tp) throw ApiError.unauthorized('This portal account is not active');
  // Its role inside the partner (modules/partners/staff.js): none is the business administrator, who may
  // do everything; a role that is gone gives nothing until another is chosen.
  const role = user.partnerRoleId ? await mongoose.models.PartnerRole?.findOne({ tenantId: user.tenantId, _id: user.partnerRoleId, partnerId: tp._id }).lean() : null;
  const admin = !user.partnerRoleId || role?.key === 'admin';
  return {
    userId: user._id,
    userName: user.name,
    tenantId: user.tenantId,
    tenantName: tenant.name,
    plan: tenant.plan,
    features: new Set(entitlement(tenant, cfg).modules),
    roleId: user.roleId,
    roleName: 'Partner portal',
    roleKey: 'trade_partner',
    roleWorksLike: null,
    scope: 'own',
    permissions: new Set(),
    platformRole: null,
    teamIds: [],
    homeBranchId: null,
    branchLocked: false,
    tradePartnerId: tp._id,
    partner: {
      id: tp._id, kind: tp.kind, name: tp.name, vendorId: tp.vendorId || null, customerId: tp.customerId || null, userId: user._id,
      admin, roleId: role?._id || null, roleName: admin ? 'Business administrator' : role?.name || 'No role',
      perms: new Set(admin ? [] : role?.permissions || []),
    },
  };
}

/**
 * The branch picked in the topbar switcher arrives as the X-Branch header. It is honoured only for
 * the Super Admin, and only if it is an active branch of their own tenant; anything else means "all branches".
 */
async function viewedBranch(req, tenantId) {
  const id = req.get('x-branch');
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const Branch = mongoose.models.Branch;
  if (!Branch) return null;
  const b = await Branch.findOne({ _id: id, tenantId, active: true }).select('_id').lean();
  return b?._id || null;
}

export async function requireAuth(req, _res, next) {
  try {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) throw ApiError.unauthorized();
    req.ctx = await buildContext(token);
    req.ctx.ip = req.ip;
    // A branch-held user always works in their home branch, whatever X-Branch says. Only the Super
    // Admin switches branches (the topbar switcher is theirs alone); everyone else sees what their
    // role's scope allows and adds records to their own branch.
    req.ctx.branchId = req.ctx.branchLocked ? req.ctx.homeBranchId : req.ctx.roleKey === 'tenant_admin' ? await viewedBranch(req, req.ctx.tenantId) : null;
    const store = {
      tenantId: req.ctx.tenantId, branchId: req.ctx.branchId,
      createBranchId: req.ctx.branchId || req.ctx.homeBranchId, branchLocked: Boolean(req.ctx.branchLocked),
      // A portal login: the partner guard holds every query to the partner's own records.
      partner: req.ctx.partner || null,
    };
    tenantStore.run(store, () => next());
  } catch (e) { next(e); }
}

export const can = (ctx, perm) => ctx.permissions.has(perm);

export const requirePerm = (...perms) => {
  const mw = (req, _res, next) => {
    if (!req.ctx) return next(ApiError.unauthorized());
    const missing = perms.filter((p) => !req.ctx.permissions.has(p));
    return missing.length ? next(ApiError.forbidden(`Missing permission: ${missing.join(', ')}`)) : next();
  };
  mw.permissions = perms; // read by the OpenAPI generator
  return mw;
};

/** Plan gate: the organization's plan must include the feature (see PLANS in config/permissions.js). */
export const requireFeature = (feature) => {
  const mw = (req, _res, next) => (req.ctx?.features?.has(feature) ? next() : next(new ApiError(402, 'PLAN_UPGRADE_REQUIRED', `Your plan does not include ${feature}. Upgrade to use it.`)));
  mw.feature = feature;
  return mw;
};

export const hasFeature = (ctx, feature) => Boolean(ctx.features?.has(feature));

export const requireSuperAdmin = (req, _res, next) =>
  req.ctx?.platformRole === 'superadmin' ? next() : next(ApiError.forbidden('Platform super admin only'));

/**
 * The people whose records the caller sees: null for everyone (scope all); otherwise the caller plus
 * their reports (team) or everyone of their home branch (branch); the caller alone (own).
 */
export function scopeIds(ctx) {
  if (ctx.scope === 'all') return null;
  return ctx.scope === 'team' || ctx.scope === 'branch' ? [ctx.userId, ...(ctx.teamIds || [])] : [ctx.userId];
}

/** True when the caller may see records of this person (assignee, owner, technician…). */
export function inScope(ctx, userId) {
  const ids = scopeIds(ctx);
  return !ids || ids.some((x) => String(x) === String(userId?._id || userId));
}

/**
 * Record-level visibility filter derived from the role's scope.
 * `fields` lists the user-reference fields that grant visibility (e.g. assigneeId, ownerId).
 * Branch-held callers are also narrowed to their branch on branch-tagged models (branchPlugin).
 */
export function scopeFilter(ctx, fields) {
  const ids = scopeIds(ctx);
  if (!ids) return {};
  return { $or: fields.map((f) => ({ [f]: { $in: ids } })) };
}

/** Base filter for every tenant-owned query. */
export const tenantFilter = (ctx, extra = {}) => ({ tenantId: ctx.tenantId, ...extra });

export const isObjectId = (v) => mongoose.isValidObjectId(v) && String(new mongoose.Types.ObjectId(v)) === String(v);

export function assertId(id) {
  if (!isObjectId(id)) throw ApiError.notFound();
  return new mongoose.Types.ObjectId(id);
}
