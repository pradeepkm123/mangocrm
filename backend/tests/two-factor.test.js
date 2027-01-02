import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { User, LoginEvent, AuditLog, OneTimeToken } from '../src/models/index.js';
import { base32Encode, hotp, stepAt, totp, verifyTotp } from '../src/utils/totp.js';
import { clearAll } from '../src/services/sign-in-lock.js';

useTestApp();

/** Phase I2: two-factor sign-in with an authenticator app (brief 20.3). */
const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const keyOf = (setup) => setup.secret.replace(/\s/g, '');
/** A code for the next time step: always fresh, whichever code was used a moment ago. */
const nextCode = (secret, steps = 1) => totp(secret, Date.now() + steps * 30_000);
const password = 'Passw0rd!';

/** Sets two-factor up for a signed-in person and returns its key and recovery codes. */
async function turnOn(auth) {
  const setup = ok(await api.post(`${V}/auth/two-factor/setup`).set(auth));
  const secret = keyOf(setup);
  const on = ok(await api.post(`${V}/auth/two-factor/enable`).set(auth).send({ code: totp(secret) }));
  return { secret, recoveryCodes: on.recoveryCodes };
}
const signIn = (email) => api.post(`${V}/auth/login`).send({ email, password });

describe('one-time codes (RFC 6238)', () => {
  it('match the RFC test values and are used once', () => {
    const key = Buffer.from('12345678901234567890');
    expect(base32Encode(key)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(hotp(key, stepAt(59_000), 8)).toBe('94287082');
    expect(hotp(key, stepAt(1_111_111_109_000), 8)).toBe('07081804');
    expect(hotp(key, stepAt(1_234_567_890_000), 8)).toBe('89005924');
    expect(hotp(key, 0)).toBe('755224'); // RFC 4226 appendix D
    const secret = base32Encode(key);
    const ms = 1_700_000_000_000;
    const step = verifyTotp(secret, totp(secret, ms), { ms });
    expect(step).toBe(stepAt(ms));
    expect(verifyTotp(secret, totp(secret, ms - 30_000), { ms })).toBe(step - 1); // a clock a little behind
    expect(verifyTotp(secret, totp(secret, ms - 90_000), { ms })).toBeNull();
    expect(verifyTotp(secret, totp(secret, ms), { ms, after: step })).toBeNull(); // already used
    expect(verifyTotp(secret, 'abcdef', { ms })).toBeNull();
  });
});

describe('two-factor sign-in', () => {
  let org, tenantId, sales, hr, own;
  /**
   * A code once the clock has moved on: a code at or before the last one used is refused, and the
   * steps around now are used up within seconds here, so the last one is forgotten first.
   */
  const later = async (id, secret) => {
    await User.updateOne({ tenantId, _id: id }, { $unset: { 'twoFactor.lastStep': 1 } });
    return totp(secret);
  };

  beforeAll(async () => {
    org = await newOrg('Two factor');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    sales = await addMember(org, 'sales_executive');
    hr = await addMember(org, 'hr'); // edits team members, but is not the Super Admin
  });

  it('is set up with a QR code and a code from the app, and the key never leaves the server', async () => {
    expect(ok(await api.get(`${V}/auth/two-factor`).set(org.auth))).toEqual({ enabled: false, enabledAt: null, recoveryLeft: 0, required: false, policy: 'off' });
    const setup = ok(await api.post(`${V}/auth/two-factor/setup`).set(org.auth));
    expect(setup.secret).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
    expect(setup.otpauthUrl).toMatch(/^otpauth:\/\/totp\/MangoFlo%3A.+\?secret=[A-Z2-7]{32}&issuer=MangoFlo&algorithm=SHA1&digits=6&period=30$/);
    expect(setup.qr).toMatch(/^data:image\/png;base64,/);
    const secret = keyOf(setup);
    // Nothing is on until a code from the new key is entered.
    expect(ok(await api.get(`${V}/auth/two-factor`).set(org.auth)).enabled).toBe(false);
    expect((await api.post(`${V}/auth/two-factor/enable`).set(org.auth).send({ code: '000000' })).status).toBe(400);
    const on = ok(await api.post(`${V}/auth/two-factor/enable`).set(org.auth).send({ code: totp(secret) }));
    expect(on.recoveryCodes).toHaveLength(10);
    expect(new Set(on.recoveryCodes).size).toBe(10);
    for (const c of on.recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    own = { secret, recoveryCodes: on.recoveryCodes };

    const stored = await User.findOne({ tenantId, _id: org.user.id }).select('+twoFactor.secret +twoFactor.recovery +twoFactor.lastStep').lean();
    expect(stored.twoFactor.enabled).toBe(true);
    expect(Math.abs(stored.twoFactor.lastStep - stepAt())).toBeLessThanOrEqual(1); // the code just entered is used
    expect(stored.twoFactor.secret).not.toContain(secret);
    expect(stored.twoFactor.recovery).toHaveLength(10);
    expect(stored.twoFactor.recovery.join()).not.toContain(on.recoveryCodes[0].replace('-', ''));
    const me = await api.get(`${V}/auth/me`).set(org.auth);
    expect(ok(me).user.twoFactor).toEqual({ enabled: true, enabledAt: expect.any(String) });
    expect(JSON.stringify(me.body)).not.toMatch(/recovery|lastStep|pending/);
    expect(await AuditLog.exists({ tenantId, action: 'auth.2fa_on' })).toBeTruthy();
    expect((await api.post(`${V}/auth/two-factor/setup`).set(org.auth)).status).toBe(409);
    expect(ok(await api.get(`${V}/auth/two-factor`).set(org.auth))).toMatchObject({ enabled: true, recoveryLeft: 10 });
  });

  it('asks for the code after the password; a session comes only with it', async () => {
    const first = await signIn(org.email);
    const step1 = ok(first);
    expect(step1).toEqual({ twoFactor: true, challenge: expect.any(String) });
    expect(first.headers['set-cookie']).toBeUndefined();
    expect(await LoginEvent.exists({ tenantId, email: org.email, success: false, reason: 'code_needed' })).toBeTruthy();
    // The code that switched it on is used already.
    const last = (await User.findOne({ tenantId, _id: org.user.id }).select('+twoFactor.lastStep').lean()).twoFactor.lastStep;
    expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge: step1.challenge, code: totp(own.secret, last * 30_000) })).status).toBe(401);
    expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge: 'not-a-real-challenge', code: nextCode(own.secret) })).status).toBe(401);
    const done = await api.post(`${V}/auth/login/two-factor`).send({ challenge: step1.challenge, code: nextCode(own.secret) });
    expect(ok(done)).toMatchObject({ accessToken: expect.any(String), method: 'authenticator', user: { email: org.email } });
    expect(done.headers['set-cookie'].join()).toMatch(/rt=/);
    expect(ok(await api.get(`${V}/auth/me`).set(bearer(done.body.data.accessToken))).user.email).toBe(org.email);
    expect(await LoginEvent.exists({ tenantId, email: org.email, success: true, method: 'authenticator' })).toBeTruthy();
    // A challenge is used once.
    expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge: step1.challenge, code: nextCode(own.secret, -1) })).status).toBe(401);
  });

  it('takes a recovery code once in place of the phone', async () => {
    const { challenge } = ok(await signIn(org.email));
    const used = own.recoveryCodes[0].toLowerCase();
    const done = ok(await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: used }));
    expect(done).toMatchObject({ method: 'recovery_code', recoveryLeft: 9 });
    const again = ok(await signIn(org.email));
    expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge: again.challenge, code: used })).status).toBe(401);
    expect(await LoginEvent.exists({ tenantId, email: org.email, success: false, reason: 'bad_code' })).toBeTruthy();
  });

  it('counts wrong codes towards the account lock, which ends the sign-in', async () => {
    await clearAll(org.email); // the lock is per email and address (services/sign-in-lock.js)
    const { challenge } = ok(await signIn(org.email));
    for (let i = 0; i < 4; i += 1) expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: '123456' })).status).toBe(401);
    const fifth = await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: '123456' });
    expect(fifth.status).toBe(423);
    expect(fifth.body.error.code).toBe('LOCKED');
    expect((await OneTimeToken.findOne({ tenantId, userId: org.user.id, purpose: 'two_factor' }).sort({ createdAt: -1 }).lean()).usedAt).toBeTruthy();
    // Locked: the right code does not help, nor does the password.
    expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: nextCode(own.secret) })).status).toBe(401);
    expect((await signIn(org.email)).status).toBe(423);
    await clearAll(org.email); // the lock is per email and address (services/sign-in-lock.js)
  });

  it('only the Super Admin requires it, and only once it is on for them', async () => {
    expect((await api.put(`${V}/settings/security`).set(sales.auth).send({ twoFactor: 'staff' })).status).toBe(403);
    expect((await api.put(`${V}/settings/security`).set(org.auth).send({ twoFactor: 'sometimes' })).status).toBe(422);
    const other = await newOrg('Two factor policy');
    expect((await api.put(`${V}/settings/security`).set(other.auth).send({ twoFactor: 'admins' })).body.error.message).toMatch(/for yourself first/);
    expect(ok(await api.put(`${V}/settings/security`).set(other.auth).send({ twoFactor: 'off' }))).toEqual({ twoFactor: 'off' });

    expect(ok(await api.put(`${V}/settings/security`).set(org.auth).send({ twoFactor: 'staff' }))).toEqual({ twoFactor: 'staff' });
    expect(await AuditLog.findOne({ tenantId, action: 'settings.two_factor' }).lean()).toMatchObject({ summary: 'Two-factor sign-in required of all staff' });
    expect(ok(await api.get(`${V}/settings/security`).set(org.auth))).toMatchObject({ policy: 'staff', staff: { total: 3, on: 1 }, partners: { total: 0, on: 0 } });
    // While it is required, one's own cannot be turned off.
    expect((await api.post(`${V}/auth/two-factor/disable`).set(org.auth).send({ password, code: nextCode(own.secret) })).status).toBe(409);
  });

  it('someone required who has not set it up reaches only the set-up until they do', async () => {
    const login = ok(await signIn(sales.email)); // no code yet: a session, held to the set-up
    const auth = bearer(login.accessToken);
    expect(ok(await api.get(`${V}/auth/me`).set(auth))).toMatchObject({ twoFactorSetup: true });
    const blocked = await api.get(`${V}/notifications`).set(auth);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_SETUP');
    expect((await api.get(`${V}/auth/sessions`).set(auth)).status).toBe(403);
    expect(ok(await api.get(`${V}/auth/two-factor`).set(auth))).toMatchObject({ enabled: false, required: true, policy: 'staff' });
    const mine = await turnOn(auth);
    expect(ok(await api.get(`${V}/auth/me`).set(auth)).twoFactorSetup).toBe(false);
    expect((await api.get(`${V}/notifications`).set(auth)).status).toBe(200);
    sales.secret = mine.secret;
    // From now on the password alone does not sign them in.
    expect(ok(await signIn(sales.email))).toMatchObject({ twoFactor: true });
  });

  it('the Super Admin resets a lost phone: it is off and the person is signed out', async () => {
    expect((await api.post(`${V}/users/${sales.id}/two-factor/reset`).set(hr.auth)).status).toBe(403);
    expect((await api.post(`${V}/users/${org.user.id}/two-factor/reset`).set(org.auth)).status).toBe(400);
    expect(ok(await api.post(`${V}/users/${sales.id}/two-factor/reset`).set(org.auth))).toEqual({ reset: true });
    expect(await AuditLog.findOne({ tenantId, action: 'auth.2fa_reset' }).lean()).toMatchObject({ summary: expect.stringContaining(sales.email) });
    const u = await User.findOne({ tenantId, _id: sales.id }).select('+twoFactor.secret').lean();
    expect(u.twoFactor).toEqual({ enabled: false });
    // Still required by the company: the next sign-in is held to the set-up again.
    const login = ok(await signIn(sales.email));
    expect(login.accessToken).toBeTruthy();
    expect(ok(await api.get(`${V}/auth/me`).set(bearer(login.accessToken))).twoFactorSetup).toBe(true);
    const people = ok(await api.get(`${V}/users`).set(org.auth));
    expect(people.find((p) => p.id === org.user.id).twoFactor).toMatchObject({ enabled: true });
    expect(people.find((p) => p.id === sales.id).twoFactor).toMatchObject({ enabled: false });
  });

  it('new recovery codes replace the old; off again with the password and a code once not required', async () => {
    const fresh = ok(await api.post(`${V}/auth/two-factor/recovery-codes`).set(org.auth).send({ code: await later(org.user.id, own.secret) }));
    expect(fresh.recoveryCodes).toHaveLength(10);
    expect((await api.post(`${V}/auth/two-factor/recovery-codes`).set(org.auth).send({ code: fresh.recoveryCodes[0] })).status).toBe(400); // an app code only
    const { challenge } = ok(await signIn(org.email));
    expect((await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: own.recoveryCodes[1] })).status).toBe(401);
    expect(ok(await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: fresh.recoveryCodes[1] }))).toMatchObject({ recoveryLeft: 9 });

    ok(await api.put(`${V}/settings/security`).set(org.auth).send({ twoFactor: 'off' }));
    expect((await api.post(`${V}/auth/two-factor/disable`).set(org.auth).send({ password: 'wrong-one', code: fresh.recoveryCodes[2] })).status).toBe(400);
    expect((await api.post(`${V}/auth/two-factor/disable`).set(org.auth).send({ password, code: '000000' })).status).toBe(400);
    expect(ok(await api.post(`${V}/auth/two-factor/disable`).set(org.auth).send({ password, code: fresh.recoveryCodes[2] }))).toEqual({ enabled: false });
    expect(await AuditLog.exists({ tenantId, action: 'auth.2fa_off' })).toBeTruthy();
    expect(ok(await signIn(org.email))).toMatchObject({ accessToken: expect.any(String) });
  });
});

describe('two-factor sign-in for partner portal logins', () => {
  it('is required of them only when the company chooses everyone, and they set it up in the portal', async () => {
    const org = await newOrg('Two factor partners');
    await setOrgPlan(org, 'enterprise');
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'TF Dealer', phone: '9840092001', company: 'TF Dealer' }), 201);
    const dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    const email = `tf.dealer.${Date.now()}@example.com`;
    const add = ok(await api.post(`${V}/partners/network/${dealer.id}/logins`).set(org.auth).send({ name: 'TF Person', email }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    const auth = bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password })).accessToken);

    await turnOn(org.auth);
    ok(await api.put(`${V}/settings/security`).set(org.auth).send({ twoFactor: 'staff' }));
    expect((await api.get(`${V}/portal/trade/summary`).set(auth)).status).toBe(200);
    ok(await api.put(`${V}/settings/security`).set(org.auth).send({ twoFactor: 'everyone' }));
    const blocked = await api.get(`${V}/portal/trade/summary`).set(auth);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_SETUP');
    const mine = await turnOn(auth);
    expect((await api.get(`${V}/portal/trade/summary`).set(auth)).status).toBe(200);
    expect(ok(await api.get(`${V}/settings/security`).set(org.auth))).toMatchObject({ policy: 'everyone', partners: { total: 1, on: 1 } });
    // Its sign-in asks for the code too.
    const { challenge } = ok(await api.post(`${V}/auth/login`).send({ email, password }));
    expect(ok(await api.post(`${V}/auth/login/two-factor`).send({ challenge, code: nextCode(mine.secret) }))).toMatchObject({ method: 'authenticator' });
    // The Super Admin resets a portal login's too.
    expect(ok(await api.post(`${V}/users/${add.login.id}/two-factor/reset`).set(org.auth))).toEqual({ reset: true });
  });
});
