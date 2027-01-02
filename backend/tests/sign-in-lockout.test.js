import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { SignInLock, LOCK_AFTER, LOCK_MINUTES, recordFailure, lockedUntil, clearAll, lockedAmong } from '../src/services/sign-in-lock.js';
import { deviceCookieName } from '../src/middleware/known-device.js';
import { OneTimeToken } from '../src/models/index.js';
import { totp } from '../src/utils/totp.js';

useTestApp();

/**
 * The lock after wrong passwords is per email AND address (services/sign-in-lock.js). It used to lock the account, so a stranger
 * who knew only an email address could keep the person out with five guesses every 15 minutes, from anywhere. These tests are the
 * proof that this no longer works, and that the lock still stops the guessing address. Addresses are told apart by X-Forwarded-For.
 */
const V = '/api/v1';
const PASSWORD = 'Passw0rd!';
const STRANGER = '198.51.100.10';
const HOME = '198.51.100.20';
const login = (email, password, ip = HOME, cookie) => {
  const req = api.post(`${V}/auth/login`).set('X-Forwarded-For', ip);
  if (cookie) req.set('Cookie', cookie);
  return req.send({ email, password });
};
const wrong = (email, ip, cookie) => login(email, 'wrong-pass1', ip, cookie);
const deviceOf = (res, email) => res.headers['set-cookie'].find((c) => c.startsWith(deviceCookieName(email))).split(';')[0];
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

describe('a stranger cannot lock the person out', () => {
  it('five wrong passwords lock the address that made them, not the person on another address', async () => {
    const org = await newOrg('LockPerAddress');
    for (let i = 0; i < LOCK_AFTER; i += 1) expect((await wrong(org.email, STRANGER)).status).toBe(401);
    // The guessing address is locked out of this email, whatever it sends now, the right password included.
    const locked = await login(org.email, PASSWORD, STRANGER);
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('LOCKED');
    expect((await wrong(org.email, STRANGER)).status).toBe(423);
    // The person, from their own address, signs in, and a mistake of their own is just a mistake.
    expect((await wrong(org.email, HOME)).status).toBe(401);
    const home = await login(org.email, PASSWORD, HOME);
    expect(home.status).toBe(200);
    expect(home.body.data.accessToken).toBeTruthy();
    // The stranger's address is still locked out of this one email only.
    const other = await addMember(org, 'staff');
    expect((await login(other.email, PASSWORD, STRANGER)).status).toBe(200);
  });

  it('many strangers from many addresses, each with five guesses, still cannot stop the person signing in', async () => {
    const org = await newOrg('LockManyAddresses');
    for (let n = 1; n <= 6; n += 1) for (let i = 0; i < LOCK_AFTER; i += 1) await wrong(org.email, `192.0.2.${n}`);
    expect((await login(org.email, PASSWORD, HOME)).status).toBe(200);
  });

  it('a device the person has signed in from is not held by the lock, even on the address the stranger guesses from', async () => {
    const org = await newOrg('LockKnownDevice');
    const first = await login(org.email, PASSWORD, HOME);
    expect(first.status).toBe(200);
    const device = deviceOf(first, org.email);
    // The stranger shares the person's address (an office) and locks it out of the email.
    for (let i = 0; i < LOCK_AFTER; i += 1) await wrong(org.email, HOME);
    expect((await login(org.email, PASSWORD, HOME)).status).toBe(423); // an unknown device on that address is held
    const again = await login(org.email, PASSWORD, HOME, device);
    expect(again.status).toBe(200); // the person's own is not
    expect((await wrong(org.email, HOME, device)).status).toBe(401); // and their mistakes there are only mistakes
  });

  it('a device that belongs to another email does not help', async () => {
    const org = await newOrg('LockOtherDevice');
    const mine = await login(org.email, PASSWORD, HOME);
    const device = deviceOf(mine, org.email);
    const victim = await addMember(org, 'staff');
    for (let i = 0; i < LOCK_AFTER; i += 1) await wrong(victim.email, HOME);
    expect((await login(victim.email, PASSWORD, HOME, device)).status).toBe(423);
  });

  it('is shown on the Team page as locked for a while, for the email that some address is locked out of', async () => {
    const org = await newOrg('LockTeamPage');
    const victim = await addMember(org, 'staff');
    const list = async () => ok(await api.get(`${V}/users/logins`).set(org.auth));
    const row = (rows) => (rows.items || rows.logins || rows).find((r) => r.username === victim.email);
    expect(row(await list()).locked).toBe(false);
    for (let i = 0; i < LOCK_AFTER; i += 1) await wrong(victim.email, STRANGER);
    expect(row(await list()).locked).toBe(true);
    expect(await lockedAmong([victim.email, org.email])).toEqual(new Set([victim.email]));
  });
});

describe('the answers never tell whether an email has an account', () => {
  it('an email with an account and one without get the same statuses, codes and messages, attempt for attempt', async () => {
    const org = await newOrg('LockNoOracle');
    const run = async (email, ip) => {
      const out = [];
      for (let i = 0; i < LOCK_AFTER + 2; i += 1) { const r = await wrong(email, ip); out.push([r.status, r.body.error.code, r.body.error.message.replace(/after .*$/, 'after T')]); }
      return out;
    };
    const real = await run(org.email, '203.0.113.31');
    const ghost = await run('nobody-at-all@example.com', '203.0.113.32');
    expect(ghost).toEqual(real);
    expect(real.map((r) => r[0])).toEqual([401, 401, 401, 401, 401, 423, 423]);
  });

  it('an invited person with no password yet is counted and locked like anyone', async () => {
    const org = await newOrg('LockInvited');
    const roles = ok(await api.get(`${V}/roles`).set(org.auth));
    const staff = roles.roles.find((r) => r.key === 'staff');
    const email = `invited-${Date.now()}@example.com`;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Ivy Invited', email, roleId: staff.id }), 201);
    const out = [];
    for (let i = 0; i < LOCK_AFTER + 1; i += 1) out.push((await wrong(email, '203.0.113.33')).status);
    expect(out).toEqual([401, 401, 401, 401, 401, 423]);
  });
});

describe('the lock itself', () => {
  it('a success clears what the address had against the email, so mistakes do not add up across successes', async () => {
    const org = await newOrg('LockClears');
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < LOCK_AFTER - 1; i += 1) expect((await wrong(org.email, HOME)).status).toBe(401);
      expect((await login(org.email, PASSWORD, HOME)).status).toBe(200);
    }
  });

  it('ends after the lock time, and the count starts again after a quiet window', async () => {
    const org = await newOrg('LockEnds');
    for (let i = 0; i < LOCK_AFTER; i += 1) await wrong(org.email, STRANGER);
    expect((await login(org.email, PASSWORD, STRANGER)).status).toBe(423);
    await SignInLock.updateMany({}, { $set: { lockedUntil: new Date(Date.now() - 1000), expireAt: new Date(Date.now() - 1000) } });
    expect((await login(org.email, PASSWORD, STRANGER)).status).toBe(200);
    // Counting: four failures, then a quiet window longer than the lock, then one more is the first again.
    const email = 'windowed@example.com';
    const t0 = new Date();
    for (let i = 0; i < LOCK_AFTER - 1; i += 1) expect(await recordFailure(email, STRANGER, t0)).toBeNull();
    const later = new Date(t0.getTime() + (LOCK_MINUTES + 1) * 60_000);
    expect(await recordFailure(email, STRANGER, later)).toBeNull();
    expect((await SignInLock.findOne({ emailHash: { $exists: true } }).sort({ expireAt: -1 }).lean()).failed).toBe(1);
    expect(await lockedUntil(email, STRANGER)).toBeNull();
  });

  it('counts guesses that arrive at the same moment, so a burst cannot get past the lock', async () => {
    const email = 'burst@example.com';
    const ends = await Promise.all(Array.from({ length: 12 }, () => recordFailure(email, '203.0.113.40')));
    expect(ends.filter(Boolean).length).toBeGreaterThanOrEqual(1);
    expect(await lockedUntil(email, '203.0.113.40')).toBeInstanceOf(Date);
    expect(await lockedUntil(email, '203.0.113.41')).toBeNull(); // another address is another count
    expect(await lockedUntil('someone-else@example.com', '203.0.113.40')).toBeNull();
  });

  it('keeps no email address and no network address in the database, only codes of them', async () => {
    await recordFailure('private-person@example.com', '203.0.113.50');
    const rows = await SignInLock.find().lean();
    const text = JSON.stringify(rows);
    expect(text).not.toContain('private-person');
    expect(text).not.toContain('203.0.113.50');
    expect(rows.every((r) => r.expireAt instanceof Date)).toBe(true); // every row ends on its own (TTL index)
    expect(SignInLock.schema.indexes().some(([k, o]) => k.expireAt === 1 && o.expireAfterSeconds === 0)).toBe(true);
  });

  it('is cleared, for every address, when the person resets their password from their mailbox', async () => {
    const org = await newOrg('LockReset');
    for (let i = 0; i < LOCK_AFTER; i += 1) await wrong(org.email, STRANGER);
    expect((await login(org.email, PASSWORD, STRANGER)).status).toBe(423);
    const forgot = ok(await api.post(`${V}/auth/forgot-password`).send({ email: org.email }));
    const token = new URL(forgot.devResetLink).searchParams.get('token');
    ok(await api.post(`${V}/auth/reset-password`).send({ token, password: 'N3wPassword!' }));
    expect((await login(org.email, 'N3wPassword!', STRANGER)).status).toBe(200);
    await clearAll(org.email);
  });
});

describe('the second step of a sign-in with two-factor on', () => {
  it('wrong codes lock the address that sent them, not the person on another address', async () => {
    const org = await newOrg('LockTwoFactor');
    await setOrgPlan(org, 'enterprise');
    const setup = ok(await api.post(`${V}/auth/two-factor/setup`).set(org.auth));
    const secret = setup.secret.replace(/\s/g, '');
    ok(await api.post(`${V}/auth/two-factor/enable`).set(org.auth).send({ code: totp(secret) }));
    const step = (ip, challenge, code) => api.post(`${V}/auth/login/two-factor`).set('X-Forwarded-For', ip).send({ challenge, code });
    const { challenge } = ok(await login(org.email, PASSWORD, STRANGER));
    for (let i = 0; i < LOCK_AFTER - 1; i += 1) expect((await step(STRANGER, challenge, '123456')).status).toBe(401);
    const fifth = await step(STRANGER, challenge, '123456');
    expect(fifth.status).toBe(423);
    expect((await OneTimeToken.findOne({ tenantId: org.user.tenantId, userId: org.user.id, purpose: 'two_factor' }).sort({ createdAt: -1 }).lean()).usedAt).toBeTruthy();
    // The stranger's address cannot even start again...
    expect((await login(org.email, PASSWORD, STRANGER)).status).toBe(423);
    // ...and the person, elsewhere, signs in with the password and a code.
    const mine = ok(await login(org.email, PASSWORD, HOME));
    expect(mine.twoFactor).toBe(true);
    const done = await step(HOME, mine.challenge, totp(secret, Date.now() + 30_000));
    expect(done.status).toBe(200);
    expect(done.headers['set-cookie'].join()).toContain(deviceCookieName(org.email));
  });
});
