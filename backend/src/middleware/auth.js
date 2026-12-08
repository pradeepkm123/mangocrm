import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import env from '../config/env.js';
import { User, Role, Tenant } from '../models/index.js';
import { FEATURES } from '../config/permissions.js';
import { entitlement, platformConfig } from '../services/plan.service.js';
import { effectivePermissions } from '../services/access.service.js';
import { ApiError } from '../utils/errors.js';
import { tenantStore } from '../utils/tenantContext.js';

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

  let teamIds = [];
  if (role?.scope === 'team') {
    const reports = await User.find({ tenantId: user.tenantId, managerId: user._id }).select('_id');
    teamIds = reports.map((r) => r._id);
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
    scope: role?.scope || 'own',
    permissions: effectivePermissions(role, user),
    platformRole: user.platformRole,
    teamIds,
    homeBranchId: user.branchId || null,
  };
}

/**
 * The branch picked in the topbar switcher arrives as the X-Branch header. It is honoured only if it
 * is an active branch of the caller's own tenant; anything else means "all branches".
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
    req.ctx.branchId = await viewedBranch(req, req.ctx.tenantId);
    const store = { tenantId: req.ctx.tenantId, branchId: req.ctx.branchId, createBranchId: req.ctx.branchId || req.ctx.homeBranchId };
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
 * Record-level visibility filter derived from the role's scope.
 * `fields` lists the user-reference fields that grant visibility (e.g. assigneeId, ownerId).
 */
export function scopeFilter(ctx, fields) {
  if (ctx.scope === 'all') return {};
  const ids = ctx.scope === 'team' ? [ctx.userId, ...ctx.teamIds] : [ctx.userId];
  return { $or: fields.map((f) => ({ [f]: { $in: ids } })) };
}

/** Base filter for every tenant-owned query. */
export const tenantFilter = (ctx, extra = {}) => ({ tenantId: ctx.tenantId, ...extra });

export const isObjectId = (v) => mongoose.isValidObjectId(v) && String(new mongoose.Types.ObjectId(v)) === String(v);

export function assertId(id) {
  if (!isObjectId(id)) throw ApiError.notFound();
  return new mongoose.Types.ObjectId(id);
}
