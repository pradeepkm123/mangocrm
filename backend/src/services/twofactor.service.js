import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import { Tenant, User, Session } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { encrypt, decrypt, sha256 } from '../utils/crypto.js';
import { newSecret, verifyTotp, otpauthUrl, base32Encode } from '../utils/totp.js';
import { audit } from './audit.service.js';
import { POLICIES, requiredFor } from './twofactor.policy.js';

export { POLICIES, requiredFor };

/**
 * Two-factor sign-in (brief 20.3): after the password, a 6-digit code from an authenticator app
 * (a time-based code, RFC 6238), so it needs no SMS or email provider. Ten one-time recovery codes
 * stand in for the phone. The company chooses who must use it (Tenant.settings.twoFactor); someone
 * who must and has not set it up can only set it up once signed in (routes/index.js).
 */
export const SECRET_FIELDS = '+twoFactor.secret +twoFactor.pending +twoFactor.pendingAt +twoFactor.recovery +twoFactor.lastStep';
const ISSUER = 'MangoFlo';
const RECOVERY_CODES = 10;
const SETUP_MINUTES = 30;

const normRecovery = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isTotp = (s) => /^\d{6}$/.test(String(s || '').replace(/\s/g, ''));

function newRecoveryCodes() {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const c = base32Encode(crypto.randomBytes(5)); // 8 characters
    return `${c.slice(0, 4)}-${c.slice(4, 8)}`;
  });
  return { codes, hashes: codes.map((c) => sha256(normRecovery(c))) };
}

/**
 * Checks a code for a user read with SECRET_FIELDS: an authenticator code (each used once), or a
 * recovery code (struck off when used). Changes the user; the caller saves it. Returns the method or null.
 */
export function checkCode(user, code) {
  const w = user.twoFactor || {};
  if (!w.enabled || !w.secret) return null;
  if (isTotp(code)) {
    const step = verifyTotp(decrypt(w.secret), code, { after: w.lastStep ?? -1 });
    if (step == null) return null;
    user.set('twoFactor.lastStep', step);
    return 'authenticator';
  }
  const h = sha256(normRecovery(code));
  const list = w.recovery || [];
  if (!normRecovery(code) || !list.includes(h)) return null;
  user.set('twoFactor.recovery', list.filter((x) => x !== h));
  return 'recovery_code';
}

const me = (ctx) => User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId }).select(SECRET_FIELDS);
const policyOf = async (tenantId) => (await Tenant.findById(tenantId).select('settings.twoFactor').lean())?.settings?.twoFactor || 'off';

/** The signed-in person's two-factor sign-in, and whether the company requires it of them. */
export async function status(ctx) {
  const [u, policy] = await Promise.all([me(ctx), policyOf(ctx.tenantId)]);
  const w = u.twoFactor || {};
  return {
    enabled: Boolean(w.enabled), enabledAt: w.enabledAt || null,
    recoveryLeft: w.enabled ? (w.recovery || []).length : 0,
    required: requiredFor(policy, ctx), policy,
  };
}

/** Step 1: a new key, as a QR code and as text for typing in. Nothing changes until a code from it is entered. */
export async function startSetup(ctx) {
  const u = await me(ctx);
  if (u.twoFactor?.enabled) throw ApiError.conflict('Two-factor sign-in is already on. Turn it off first to use another phone.');
  const secret = newSecret();
  u.set('twoFactor.pending', encrypt(secret));
  u.set('twoFactor.pendingAt', new Date());
  await u.save();
  const url = otpauthUrl({ secret, account: u.email, issuer: ISSUER });
  return { secret: secret.replace(/(.{4})/g, '$1 ').trim(), otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}

/** Step 2: a code from the app proves it has the key; two-factor goes on and the recovery codes are shown once. */
export async function enable(ctx, { code }) {
  const u = await me(ctx);
  const w = u.twoFactor || {};
  if (w.enabled) throw ApiError.conflict('Two-factor sign-in is already on');
  if (!w.pending || !w.pendingAt || Date.now() - new Date(w.pendingAt) > SETUP_MINUTES * 6e4) throw ApiError.badRequest('Start the set-up again: the key was not confirmed in time');
  const step = verifyTotp(decrypt(w.pending), code);
  if (step == null) throw ApiError.badRequest('That code is not right. Check that the phone’s time is set automatically, and enter the code now shown.');
  const { codes, hashes } = newRecoveryCodes();
  u.set('twoFactor', { enabled: true, enabledAt: new Date(), secret: w.pending, pending: undefined, pendingAt: undefined, recovery: hashes, lastStep: step });
  await u.save();
  await audit(ctx, 'auth.2fa_on', { entity: 'User', entityId: u._id, summary: `${u.name} turned on two-factor sign-in` });
  return { enabled: true, recoveryCodes: codes };
}

/** Off again: the password and a code (or a recovery code); refused while the company requires it. */
export async function disable(ctx, { password, code }) {
  const u = await me(ctx);
  if (!u.twoFactor?.enabled) return { enabled: false };
  if (requiredFor(await policyOf(ctx.tenantId), ctx)) throw ApiError.conflict('Your company requires two-factor sign-in, so it cannot be turned off');
  if (!(await bcrypt.compare(String(password || ''), u.passwordHash || ''))) throw ApiError.badRequest('Your password is not right');
  if (!checkCode(u, code)) throw ApiError.badRequest('That code is not right');
  u.set('twoFactor', { enabled: false });
  await u.save();
  await audit(ctx, 'auth.2fa_off', { entity: 'User', entityId: u._id, summary: `${u.name} turned off two-factor sign-in` });
  return { enabled: false };
}

/** New recovery codes for a code from the app; the old ones stop working. */
export async function newRecovery(ctx, { code }) {
  const u = await me(ctx);
  if (!u.twoFactor?.enabled) throw ApiError.conflict('Two-factor sign-in is not on');
  if (checkCode(u, code) !== 'authenticator') throw ApiError.badRequest('Enter a code from your authenticator app');
  const { codes, hashes } = newRecoveryCodes();
  u.set('twoFactor.recovery', hashes);
  await u.save();
  await audit(ctx, 'auth.2fa_recovery', { entity: 'User', entityId: u._id, summary: `${u.name} made new two-factor recovery codes` });
  return { recoveryCodes: codes };
}

/**
 * The Super Admin resets someone's two-factor (a lost phone): it is off, their sessions end, and if the
 * company requires it they set it up again at their next sign-in. A person cannot reset their own here.
 */
export async function resetFor(ctx, userId) {
  if (ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin resets two-factor sign-in');
  if (String(userId) === String(ctx.userId)) throw ApiError.badRequest('Turn your own two-factor sign-in off in your profile');
  const u = await User.findOne({ _id: userId, tenantId: ctx.tenantId }).select(SECRET_FIELDS);
  if (!u) throw ApiError.notFound('Person not found');
  if (!u.twoFactor?.enabled && !u.twoFactor?.pending) return { reset: false };
  u.set('twoFactor', { enabled: false });
  await u.save();
  await Session.updateMany({ tenantId: ctx.tenantId, userId: u._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(ctx, 'auth.2fa_reset', { entity: 'User', entityId: u._id, summary: `Reset the two-factor sign-in of ${u.name} (${u.email})` });
  return { reset: true };
}

/** The company's setting, by the Super Admin, who must have it on already if it covers them. */
export async function setPolicy(ctx, { twoFactor }) {
  if (ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin sets who must use two-factor sign-in');
  if (requiredFor(twoFactor, ctx) && !(await me(ctx)).twoFactor?.enabled) throw ApiError.conflict('Turn on two-factor sign-in for yourself first, in your profile');
  const t = await Tenant.findByIdAndUpdate(ctx.tenantId, { $set: { 'settings.twoFactor': twoFactor } }, { returnDocument: 'after' }).select('settings.twoFactor');
  const label = { off: 'no one', admins: 'Super Admins', staff: 'all staff', everyone: 'everyone, partner logins included' }[twoFactor];
  await audit(ctx, 'settings.two_factor', { entity: 'Tenant', entityId: ctx.tenantId, summary: `Two-factor sign-in required of ${label}` });
  return { twoFactor: t.settings.twoFactor };
}

/** Who has it on, for the Super Admin's settings page (staff and portal logins). */
export async function coverage(ctx) {
  const rows = await User.find({ tenantId: ctx.tenantId, status: 'active' }).setOptions({ withPartners: true }).select('tradePartnerId twoFactor.enabled').lean();
  const staff = rows.filter((r) => !r.tradePartnerId);
  const partners = rows.filter((r) => r.tradePartnerId);
  return {
    policy: await policyOf(ctx.tenantId),
    staff: { total: staff.length, on: staff.filter((r) => r.twoFactor?.enabled).length },
    partners: { total: partners.length, on: partners.filter((r) => r.twoFactor?.enabled).length },
  };
}
