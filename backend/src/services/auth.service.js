import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import env from '../config/env.js';
import { Tenant, Role, User, Session, OneTimeToken, LoginEvent } from '../models/index.js';
import { SYSTEM_ROLES, DEFAULT_LEAD_SOURCES, PLANS } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.service.js';
import { auditStatus, selfCtx } from './access-audit.js';
import { sendAccountMail, mailFields, claimInviteSlot, releaseInviteSlot, recordInviteMail } from './account-mail.js';
import { inviteMail, resetMail, verifyMail, emailChangedNotice, INVITE_HOURS, RESET_HOURS, VERIFY_HOURS } from './account-mail-text.js';
import { addDays, entitlement, platformConfig, plansOn, todayIst } from './plan.service.js';
import { SECRET_FIELDS, checkCode } from './twofactor.service.js';
import { lockedUntil, recordFailure, clearFailures, clearAll } from './sign-in-lock.js';
import { loginEnded } from './notification.service.js';
import { disconnectUserSockets } from '../realtime/socket.js';

const X = { crossTenant: true }; // lookups by globally-unique keys (email, token hash) before tenant is known
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
let DUMMY;
const dummyHash = () => (DUMMY ??= bcrypt.hashSync('not-a-real-password', 12));

export const hashPassword = (pw) => bcrypt.hash(pw, 12);
const lockedError = (until) => new ApiError(423, 'LOCKED', `Too many failed attempts. Try again after ${until.toLocaleTimeString('en-IN')}`);

export function signAccess(user) {
  return jwt.sign({ sub: String(user._id), tid: String(user.tenantId) }, env.JWT_ACCESS_SECRET, { expiresIn: env.ACCESS_TOKEN_TTL, algorithm: 'HS256' });
}

async function issueSession(user, meta, family = crypto.randomUUID()) {
  const refreshToken = randomToken();
  const session = await Session.create({
    tenantId: user.tenantId, userId: user._id, family,
    tokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 864e5),
    ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300),
  });
  return { accessToken: signAccess(user), refreshToken, session };
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'org';

export async function seedTenantRoles(tenantId) {
  await Role.insertMany(SYSTEM_ROLES.map((r) => ({ ...r, tenantId, system: true })));
  return Role.findOne({ tenantId, key: 'tenant_admin' });
}

async function createOneTimeToken(user, purpose, hours) {
  const token = randomToken();
  await OneTimeToken.create({ tenantId: user.tenantId, userId: user._id, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + hours * 36e5) });
  return token;
}

async function consumeToken(token, purpose) {
  const t = await OneTimeToken.findOne({ tokenHash: sha256(String(token)), purpose }).setOptions(X);
  if (!t || t.usedAt || t.expiresAt < new Date()) throw ApiError.badRequest('This link is invalid or has expired');
  t.usedAt = new Date();
  await t.save();
  const user = await User.findOne({ _id: t.userId, tenantId: t.tenantId });
  if (!user) throw ApiError.badRequest('This link is invalid or has expired');
  return user;
}

/** In non-production, return links so flows can be exercised without SMTP. Never in production. */
const devLink = (path) => (env.isProd ? undefined : `${env.APP_URL}${path}`);

/** The name of the company an account belongs to, for the emails sent to it. */
const companyName = async (tenantId) => (await Tenant.findById(tenantId).select('name').lean().catch(() => null))?.name || '';

/**
 * Creates an organization with the system roles and its first Super Admin, in one transaction.
 * Used by self sign-up and by the platform owner's "New company".
 */
export async function createOrganization({ organization, name, email, password, phone, emailVerified = false }) {
  const exists = await User.findOne({ email }).setOptions(X);
  if (exists) throw ApiError.conflict('An account with this email already exists');

  // The trial runs for the platform's trial length, ending on the last included day.
  const { trialDays } = await platformConfig();
  const subscription = trialDays ? { until: addDays(todayIst(), trialDays - 1) } : {};
  const session = await mongoose.startSession();
  let user;
  try {
    await session.withTransaction(async () => {
      let slug = slugify(organization);
      if (await Tenant.exists({ slug }).session(session)) slug = `${slug}-${crypto.randomBytes(3).toString('hex')}`;
      const [tenant] = await Tenant.create([{ name: organization, slug, plan: 'trial', subscription, settings: { leadSources: DEFAULT_LEAD_SOURCES, issueTypes: ['Installation', 'Repair', 'Maintenance', 'Inspection'] } }], { session });
      const roles = await Role.insertMany(SYSTEM_ROLES.map((r) => ({ ...r, tenantId: tenant._id, system: true })), { session });
      const adminRole = roles.find((r) => r.key === 'tenant_admin');
      [user] = await User.create([{ tenantId: tenant._id, name, email, phone, passwordHash: await hashPassword(password), roleId: adminRole._id, status: 'active', emailVerified }], { session });
    });
  } finally {
    await session.endSession();
  }
  return user;
}

/** Whether anyone may create an organization from the sign-in page (a platform setting, off by default). */
export async function signupOpen() {
  return Boolean((await platformConfig()).selfSignup);
}

export const signupClosed = () => new ApiError(403, 'SIGNUP_CLOSED', 'New organizations cannot sign up here. Ask your Super Admin to create your account.');

export async function registerOrganization({ organization, name, email, password, phone }, meta) {
  if (!(await signupOpen())) throw signupClosed();
  const user = await createOrganization({ organization, name, email, password, phone });

  const token = await createOneTimeToken(user, 'verify_email', VERIFY_HOURS);
  const link = `${env.APP_URL}/verify-email?token=${token}`;
  const mail = await sendAccountMail(user.tenantId, { to: email, ...verifyMail({ company: organization, name: user.name, email, link }) });
  const tokens = await issueSession(user, meta);
  await audit({ tenantId: user.tenantId, userId: user._id, userName: user.name, ip: meta.ip }, 'tenant.register', { entity: 'Tenant', entityId: user.tenantId, summary: `Organization "${organization}" registered` });
  return { user, ...tokens, ...mailFields(mail, email), devVerifyLink: mail.delivered ? undefined : devLink(`/verify-email?token=${token}`) };
}

/**
 * Signing in. Wrong passwords are counted per email AND address (services/sign-in-lock.js), so a stranger guessing at someone's
 * account locks only their own address out of it; a device the person has signed in from before (meta.knownDevice) is not held
 * by the lock at all. An email with no account is counted and locked like any other, so the answers never tell whether one exists.
 */
export async function login({ email, password }, meta) {
  const user = await User.findOne({ email }).setOptions(X);
  const known = Boolean(meta.knownDevice?.(email));
  const record = (success, reason, method) => LoginEvent.create({ tenantId: user?.tenantId ?? new mongoose.Types.ObjectId('000000000000000000000000'), userId: user?._id, email, success, reason, method, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) });

  const lockedFor = known ? null : await lockedUntil(email, meta.ip);
  if (lockedFor) {
    if (user) await record(false, 'locked');
    throw lockedError(lockedFor);
  }
  if (!user || !user.passwordHash) {
    await bcrypt.compare(password, dummyHash()); // equalise timing for unknown accounts
    if (user) await record(false, 'no_password');
    if (!known) await recordFailure(email, meta.ip);
    throw ApiError.unauthorized('Incorrect email or password');
  }
  const okPw = await bcrypt.compare(password, user.passwordHash);
  if (!okPw) {
    if (!known) await recordFailure(email, meta.ip);
    await record(false, 'bad_password');
    throw ApiError.unauthorized('Incorrect email or password');
  }
  if (user.status !== 'active') { await record(false, `status_${user.status}`); throw ApiError.forbidden('Your account is not active. Contact your administrator.'); }
  const tenant = await Tenant.findById(user.tenantId);
  if (tenant?.status !== 'active' && user.platformRole !== 'superadmin') {
    await record(false, `tenant_${tenant?.status}`);
    throw ApiError.forbidden(tenant?.status === 'deletion_requested' ? 'This organization has been deleted' : 'Your organization is suspended');
  }
  // A partner portal login: the company must not have switched the partner's portal access off.
  if (user.tradePartnerId && !(await mongoose.models.TradePartner?.exists({ tenantId: user.tenantId, _id: user.tradePartnerId, status: 'active' }))) {
    await record(false, 'partner_disabled');
    throw ApiError.forbidden('Your portal access is switched off. Contact the company.');
  }

  // The password is right. With two-factor sign-in on, no session yet: the code comes next, within 10
  // minutes, against this one-time challenge (loginCode). The wrong-password count is not cleared until then.
  if (user.twoFactor?.enabled) {
    const challenge = await createOneTimeToken(user, 'two_factor', 1 / 6);
    await record(false, 'code_needed');
    return { twoFactor: true, challenge };
  }
  user.lastLoginAt = new Date();
  await user.save();
  await clearFailures(email, meta.ip);
  await record(true, undefined, 'password');
  return { user, ...(await issueSession(user, meta)) };
}

/**
 * The second step of a sign-in: a code from the authenticator app, or a recovery code. A wrong code
 * counts towards the same lock as a wrong password, and the lock voids the challenge.
 */
export async function loginCode({ challenge, code }, meta) {
  const expired = () => ApiError.unauthorized('This sign-in has expired. Enter your email and password again.');
  const t = await OneTimeToken.findOne({ tokenHash: sha256(String(challenge)), purpose: 'two_factor' }).setOptions(X);
  if (!t || t.usedAt || t.expiresAt < new Date()) throw expired();
  const user = await User.findOne({ _id: t.userId, tenantId: t.tenantId }).select(SECRET_FIELDS);
  if (!user) throw expired();
  const record = (success, reason, method) => LoginEvent.create({ tenantId: user.tenantId, userId: user._id, email: user.email, success, reason, method, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) });
  const known = Boolean(meta.knownDevice?.(user.email));
  const lockedFor = known ? null : await lockedUntil(user.email, meta.ip);
  if (lockedFor) {
    await record(false, 'locked');
    throw lockedError(lockedFor);
  }
  if (user.status !== 'active' || !user.twoFactor?.enabled) throw expired();
  const method = checkCode(user, code);
  if (!method) {
    const lockedNow = known ? null : await recordFailure(user.email, meta.ip);
    if (lockedNow) await OneTimeToken.updateOne({ tenantId: t.tenantId, _id: t._id }, { $set: { usedAt: new Date() } });
    await record(false, 'bad_code');
    throw lockedNow ? lockedError(lockedNow) : ApiError.unauthorized('That code is not right');
  }
  // The challenge is used once, even by two requests at the same moment.
  const claimed = await OneTimeToken.updateOne({ tenantId: t.tenantId, _id: t._id, usedAt: null }, { $set: { usedAt: new Date() } });
  if (!claimed.modifiedCount) throw expired();
  user.lastLoginAt = new Date();
  await user.save();
  await clearFailures(user.email, meta.ip);
  await record(true, undefined, method);
  const recoveryLeft = method === 'recovery_code' ? (user.twoFactor.recovery || []).length : undefined;
  return { user, method, recoveryLeft, ...(await issueSession(user, meta)) };
}

/** Refresh-token rotation with reuse detection: a revoked token being replayed revokes the whole family. */
export async function refresh(refreshToken, meta) {
  if (!refreshToken) throw ApiError.unauthorized();
  const s = await Session.findOne({ tokenHash: sha256(refreshToken) }).setOptions(X);
  if (!s) throw ApiError.unauthorized();
  if (s.revokedAt) {
    await Session.updateMany({ tenantId: s.tenantId, family: s.family, revokedAt: null }, { $set: { revokedAt: new Date() } });
    throw ApiError.unauthorized('Session was revoked. Please sign in again.');
  }
  if (s.expiresAt < new Date()) throw ApiError.unauthorized('Session expired');
  const user = await User.findOne({ _id: s.userId, tenantId: s.tenantId });
  if (!user || user.status !== 'active') throw ApiError.unauthorized();
  const next = await issueSession(user, meta, s.family);
  s.revokedAt = new Date();
  s.replacedBy = String(next.session._id);
  await s.save();
  return { user, ...next };
}

export async function logout(refreshToken) {
  if (!refreshToken) return;
  const s = await Session.findOne({ tokenHash: sha256(refreshToken) }).setOptions(X);
  if (s) await Session.updateMany({ tenantId: s.tenantId, family: s.family, revokedAt: null }, { $set: { revokedAt: new Date() } });
}

export async function logoutAll(ctx) {
  await Session.updateMany({ tenantId: ctx.tenantId, userId: ctx.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
}

export async function verifyEmail(token) {
  const user = await consumeToken(token, 'verify_email');
  user.emailVerified = true;
  await user.save();
  return user;
}

export async function resendVerification(ctx) {
  const user = await User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId });
  if (user.emailVerified) return { alreadyVerified: true };
  const token = await createOneTimeToken(user, 'verify_email', VERIFY_HOURS);
  const link = `${env.APP_URL}/verify-email?token=${token}`;
  const mail = await sendAccountMail(user.tenantId, { to: user.email, ...verifyMail({ company: await companyName(user.tenantId), name: user.name, email: user.email, link }) });
  return { ...mailFields(mail, user.email), devVerifyLink: mail.delivered ? undefined : devLink(`/verify-email?token=${token}`) };
}

/**
 * Always responds the same way so the endpoint cannot be used to discover accounts: in production the reply is sent as soon as the
 * account is looked up, before the link is made or the mail is handed to a mail server, so an address that has an account does not
 * answer later than one that has none (a mail server can take a second, or ten). The mail follows a moment after; a failure is
 * logged by its code only. Outside production the reply waits for it, because it carries the dev link when nothing was delivered.
 */
export async function forgotPassword(email) {
  const user = await User.findOne({ email }).setOptions(X);
  if (!user || user.status === 'disabled') return {};
  const send = async () => {
    const token = await createOneTimeToken(user, 'reset_password', RESET_HOURS);
    const link = `${env.APP_URL}/reset-password?token=${token}`;
    // The reply must not tell whether the account exists, so it carries no delivery fields (only the non-production dev link, as before).
    const mail = await sendAccountMail(user.tenantId, { to: user.email, ...resetMail({ company: await companyName(user.tenantId), name: user.name, email: user.email, link }) });
    return { devResetLink: mail.delivered ? undefined : devLink(`/reset-password?token=${token}`) };
  };
  if (!env.isProd) return send();
  send().catch((err) => logger.error({ tenantId: String(user.tenantId), errCode: typeof err?.code === 'string' ? err.code.slice(0, 30) : undefined }, 'Password reset email could not be made'));
  return {};
}

export async function resetPassword(token, password) {
  const user = await consumeToken(token, 'reset_password');
  user.passwordHash = await hashPassword(password);
  await user.save();
  await clearAll(user.email); // whoever reaches the mailbox starts clean: no address stays locked out of the account
  await Session.updateMany({ tenantId: user.tenantId, userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  // Every session of theirs ended: no open connection outlives it, and no phone or browser they had is told anything more (they are handed one again at their next sign-in).
  await disconnectUserSockets(user._id);
  loginEnded(user.tenantId, user._id);
  await audit({ tenantId: user.tenantId, userId: user._id, userName: user.name }, 'auth.password_reset', { entity: 'User', entityId: user._id });
}

export async function changePassword(ctx, current, next) {
  const user = await User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId });
  if (!(await bcrypt.compare(current, user.passwordHash || ''))) throw ApiError.badRequest('Current password is incorrect');
  user.passwordHash = await hashPassword(next);
  await user.save();
  await audit(ctx, 'auth.password_change', { entity: 'User', entityId: user._id });
}

/**
 * Changes the signed-in user's login email. The current password is required (the email is the
 * sign-in name), the address must be free across all organizations, and the new address starts
 * unverified with a fresh verification link — the same flow as sign-up. The old address gets a
 * notice so an unwanted change is noticed. Earlier verification links stop working.
 */
export async function changeEmail(ctx, user, { email, currentPassword }) {
  const next = String(email).trim().toLowerCase();
  if (next === user.email) return null;
  if (!currentPassword || !(await bcrypt.compare(currentPassword, user.passwordHash || ''))) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Enter your current password to change your email', { fieldErrors: { currentPassword: 'Your current password is needed to change your email' } });
  }
  if (await User.exists({ email: next, _id: { $ne: user._id } }).setOptions(X)) {
    throw ApiError.conflict('An account with this email already exists', { fieldErrors: { email: 'An account with this email already exists' } });
  }
  const previous = user.email;
  user.email = next;
  user.emailVerified = false;
  return {
    previous,
    // Call once the user is saved: retires older links, then mails the new and the old address.
    send: async () => {
      await OneTimeToken.updateMany({ tenantId: user.tenantId, userId: user._id, purpose: 'verify_email', usedAt: null }, { $set: { usedAt: new Date() } });
      const token = await createOneTimeToken(user, 'verify_email', VERIFY_HOURS);
      const link = `${env.APP_URL}/verify-email?token=${token}`;
      const company = await companyName(user.tenantId);
      // The notice to the old address carries no link; whether it arrived is not reported (nothing depends on it). Both go at once, so
      // the person waits for one mail server's answer, not two.
      const [mail] = await Promise.all([
        sendAccountMail(user.tenantId, { to: next, ...verifyMail({ company, name: user.name, email: next, link, changed: true }) }),
        sendAccountMail(user.tenantId, { to: previous, ...emailChangedNotice({ company, name: user.name, newEmail: next }) }),
      ]);
      await audit(ctx, 'auth.email_change', { entity: 'User', entityId: user._id, summary: `Changed login email from ${previous} to ${next}` });
      return { ...mailFields(mail, next), devVerifyLink: mail.delivered ? undefined : devLink(`/verify-email?token=${token}`) };
    },
  };
}

/**
 * Emails a login its invitation (the link to set a password, good once for 72 hours) to the login's own address, by the best
 * channel that is really set up (services/account-mail.js: the platform's SMTP, else the company's own mail relay), and
 * says what happened: emailDelivered is true only when a mail server took it; emailVia names the channel ('platform' or
 * 'company'); emailReason says why not (NO_MAIL_CHANNEL, RECIPIENT_REJECTED, SEND_FAILED); emailTo is the address masked.
 * The link is never in the reply in production; outside it, a send that did not deliver returns devInviteLink.
 * `portalOf` is the company's name for a partner portal login (its wording says what the partner sees); `partnerName` is the
 * partner; `ctx` is who pressed (for the audit row). At most one email a minute and five in 24 hours go to one login: a
 * faster resend answers 429, before any link is made. The last send is kept on the login (lastInviteMail).
 */
export async function createInvite(user, { portalOf, partnerName, ctx } = {}) {
  const slot = await claimInviteSlot(user);
  const token = await createOneTimeToken(user, 'invite', INVITE_HOURS);
  const path = `/accept-invite?token=${token}`;
  const company = portalOf || (await companyName(user.tenantId));
  const message = inviteMail({ company, name: user.name, email: user.email, link: `${env.APP_URL}${path}`, portal: Boolean(portalOf || user.tradePartnerId), partnerName });
  const mail = await sendAccountMail(user.tenantId, { to: user.email, ...message });
  // Nothing left the server (no mail channel): it does not count among the invitation emails, so it cannot lock a login out of the
  // one that works once the company's mail is connected.
  if (mail.reason === 'NO_MAIL_CHANNEL') await releaseInviteSlot(user, slot);
  await recordInviteMail(user, mail);
  // Who pressed, for which login, and what came of it: no link and no address.
  await audit({ userName: 'System', ...ctx, tenantId: user.tenantId }, 'auth.invite_mail', {
    entity: 'User', entityId: user._id,
    summary: `Invitation email for ${user.name}: ${mail.delivered ? `delivered (${mail.via})` : `not delivered (${mail.reason})`}`,
    changes: { delivered: mail.delivered, via: mail.via, reason: mail.reason },
  });
  return { ...mailFields(mail, user.email), devInviteLink: mail.delivered ? undefined : devLink(path) };
}

export async function acceptInvite(token, password, meta) {
  const user = await consumeToken(token, 'invite');
  // An account an administrator switched off after inviting is not switched on again by the old link.
  if (user.status === 'disabled') throw ApiError.badRequest('This link is invalid or has expired');
  user.passwordHash = await hashPassword(password);
  user.status = 'active';
  user.emailVerified = true;
  // The invitation is answered: its last send and its resend count are no longer kept.
  user.set({ lastInviteMail: undefined, inviteMailTimes: undefined });
  await user.save();
  // A person who holds the HR rights starts to hold them now, not when they were invited: the private record, the same one as for every change to who holds them (access-audit.js).
  await auditStatus(selfCtx(user, meta), user, 'active', { via: 'invite' });
  return { user, ...(await issueSession(user, meta)) };
}

export async function profile(ctx) {
  // A portal login sees its own account, the company's name and the partner it signs in for; nothing
  // of the company's settings, plan or roles.
  if (ctx.partner) {
    const user = await User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId });
    const p = ctx.partner;
    return {
      user: user.toJSON(),
      tenant: { id: String(ctx.tenantId), name: ctx.tenantName },
      // Its role inside the partner (modules/partners/staff.js): the portal shows only what it allows.
      // can: null for the business administrator, who may do everything.
      partner: { id: String(p.id), kind: p.kind, name: p.name, role: { name: p.roleName, admin: Boolean(p.admin), can: p.admin ? null : [...(p.perms || [])] } },
      plans: false,
      subscription: null,
      role: { id: String(ctx.roleId), name: ctx.roleName, key: ctx.roleKey, scope: 'own', worksLike: null },
      permissions: [],
      features: [],
      platformRole: null,
      branchLocked: false,
      aiCalls: false,
      twoFactorSetup: Boolean(ctx.twoFactorSetup),
    };
  }
  const [user, tenant, cfg] = await Promise.all([
    User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId }),
    Tenant.findById(ctx.tenantId),
    platformConfig(),
  ]);
  const ent = entitlement(tenant, cfg);
  return {
    user: user.toJSON(),
    tenant: { id: String(tenant._id), name: tenant.name, slug: tenant.slug, plan: tenant.plan, planInfo: PLANS[tenant.plan], settings: tenant.settings },
    // Plan period for the banner and Plan page (kind, until, daysLeft, expired, seats).
    // Plans & billing switched on for the platform; off = no Plan & billing page, banners or limits.
    plans: plansOn(cfg),
    subscription: ctx.platformRole === 'superadmin' ? null : { kind: ent.kind, was: ent.was, plan: ent.plan, until: ent.until, daysLeft: ent.daysLeft, expired: ent.expired, seats: ent.seats, all: ent.all },
    role: { id: String(ctx.roleId), name: ctx.roleName, key: ctx.roleKey, scope: ctx.scope, worksLike: ctx.roleWorksLike || null },
    permissions: [...ctx.permissions],
    features: [...(ctx.features || [])],
    platformRole: ctx.platformRole,
    // Held to the home branch (role scope 'branch'): the branch switcher shows that branch only.
    branchLocked: Boolean(ctx.branchLocked),
    // AI calls switched on for the platform (AI_CALLS_ENABLED); off = no AI calls page.
    aiCalls: env.aiCallsEnabled,
    // The company requires two-factor sign-in and it is not set up: the app shows only its set-up.
    twoFactorSetup: Boolean(ctx.twoFactorSetup),
  };
}

export async function sessions(ctx) {
  return Session.find({ tenantId: ctx.tenantId, userId: ctx.userId, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ createdAt: -1 }).select('ip userAgent createdAt expiresAt');
}

export async function loginHistory(ctx, { all } = {}) {
  const filter = { tenantId: ctx.tenantId };
  if (!all) filter.userId = ctx.userId;
  // Someone held to a branch sees the sign-ins of their own branch's people only.
  else if (ctx.branchLocked) filter.userId = { $in: [ctx.userId, ...(ctx.teamIds || [])] };
  return LoginEvent.find(filter).sort({ createdAt: -1 }).limit(100);
}
