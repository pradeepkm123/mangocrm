import env from '../config/env.js';
import * as auth from '../services/auth.service.js';
import * as TF from '../services/twofactor.service.js';
import { assertId } from '../middleware/auth.js';
import { ok } from '../utils/errors.js';
import { disconnectUserSockets } from '../realtime/socket.js';
import { loginEnded } from '../services/notification.service.js';
import { isKnownDevice, rememberDevice } from '../middleware/known-device.js';

const COOKIE = 'rt';
const cookieOpts = () => ({
  httpOnly: true,
  // Secure by default in production; COOKIE_SECURE=false only for plain-http local container runs.
  secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : env.isProd,
  // Cross-site deployments (frontend and API on different sites) need SameSite=None; Secure.
  // Same-origin deployments (STATIC_DIR) use lax; a separately hosted SPA needs none (HTTPS only).
  sameSite: process.env.COOKIE_SAMESITE || (env.isProd && !env.STATIC_DIR ? 'none' : 'lax'),
  path: '/api/v1/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 864e5,
});
// knownDevice(email): this browser has signed in as that email before (middleware/known-device.js), so the locks against strangers do not hold it.
const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent'), knownDevice: (email) => isKnownDevice(req, email) });

function sendSession(res, { user, accessToken, refreshToken }, extra = {}, status = 200, { remember = false } = {}) {
  res.cookie(COOKIE, refreshToken, cookieOpts());
  // A sign-in that the person completed (password, and the code when asked) leaves this device known for that email; a refresh does not need to.
  if (remember) rememberDevice(res, user.email, cookieOpts());
  return ok(res, { accessToken, user: user.toJSON(), ...extra }, undefined, status);
}

/** What the sign-in page may offer before anyone signs in. */
export async function options(_req, res) { return ok(res, { selfSignup: await auth.signupOpen() }); }
/** Closed sign-up is refused before the form is even read. */
export async function signupGate(_req, _res, next) {
  try { return (await auth.signupOpen()) ? next() : next(auth.signupClosed()); } catch (e) { return next(e); }
}
export async function register(req, res) {
  const r = await auth.registerOrganization(req.body, meta(req));
  return sendSession(res, r, { emailDelivered: r.emailDelivered, emailVia: r.emailVia, emailReason: r.emailReason, emailTo: r.emailTo, devVerifyLink: r.devVerifyLink }, 201, { remember: true });
}
export async function login(req, res) {
  const r = await auth.login(req.body, meta(req));
  // Two-factor on: the password was right, and the code is asked for next (no session yet).
  if (r.twoFactor) return ok(res, { twoFactor: true, challenge: r.challenge });
  return sendSession(res, r, {}, 200, { remember: true });
}
export async function loginCode(req, res) {
  const r = await auth.loginCode(req.body, meta(req));
  return sendSession(res, r, { method: r.method, recoveryLeft: r.recoveryLeft }, 200, { remember: true });
}
export async function refresh(req, res) {
  try {
    return sendSession(res, await auth.refresh(req.cookies?.[COOKIE], meta(req)));
  } catch (e) {
    res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
    throw e;
  }
}
export async function logout(req, res) {
  await auth.logout(req.cookies?.[COOKIE]);
  res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
  return ok(res, { loggedOut: true });
}
export async function logoutAll(req, res) {
  await auth.logoutAll(req.ctx);
  await disconnectUserSockets(req.ctx.userId); // every session of theirs ended: no open socket outlives it
  loginEnded(req.ctx.tenantId, req.ctx.userId); // nor any phone or browser: a lost phone stops being told once the person signs out everywhere
  res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
  return ok(res, { loggedOut: true });
}
export async function me(req, res) { return ok(res, await auth.profile(req.ctx)); }
export async function verifyEmail(req, res) { await auth.verifyEmail(req.body.token); return ok(res, { verified: true }); }
export async function resendVerification(req, res) { return ok(res, await auth.resendVerification(req.ctx)); }
export async function forgot(req, res) {
  const r = await auth.forgotPassword(req.body.email);
  return ok(res, { message: 'If an account exists for this email, a reset link has been sent.', ...r });
}
export async function reset(req, res) { await auth.resetPassword(req.body.token, req.body.password); return ok(res, { reset: true }); }
export async function acceptInvite(req, res) { return sendSession(res, await auth.acceptInvite(req.body.token, req.body.password, meta(req)), {}, 200, { remember: true }); }
export async function changePassword(req, res) { await auth.changePassword(req.ctx, req.body.current, req.body.next); return ok(res, { changed: true }); }
export async function sessions(req, res) { return ok(res, await auth.sessions(req.ctx)); }
export async function loginHistory(req, res) {
  const all = req.query.all === '1' && req.ctx.permissions.has('team.view');
  return ok(res, await auth.loginHistory(req.ctx, { all }));
}

// ---------- Two-factor sign-in (services/twofactor.service.js) ----------
export async function twoFactor(req, res) { return ok(res, await TF.status(req.ctx)); }
export async function twoFactorSetup(req, res) { return ok(res, await TF.startSetup(req.ctx)); }
export async function twoFactorEnable(req, res) { return ok(res, await TF.enable(req.ctx, req.body)); }
export async function twoFactorDisable(req, res) { return ok(res, await TF.disable(req.ctx, req.body)); }
export async function twoFactorRecovery(req, res) { return ok(res, await TF.newRecovery(req.ctx, req.body)); }
export async function twoFactorReset(req, res) { return ok(res, await TF.resetFor(req.ctx, assertId(req.params.id))); }
export async function security(req, res) { return ok(res, await TF.coverage(req.ctx)); }
export async function setSecurity(req, res) { return ok(res, await TF.setPolicy(req.ctx, req.body)); }
