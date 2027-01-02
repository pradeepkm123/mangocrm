import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { ipKeyGenerator } from 'express-rate-limit';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { createSignInLimiters, signInLimiters, signInLimits, SIGN_IN_LIMITS, SLOW_DOWN, WINDOW_MS, emailKey } from '../src/middleware/signInLimit.js';
import { rememberDevice, isKnownDevice, deviceCookieName, KNOWN_DEVICE_DAYS } from '../src/middleware/known-device.js';

useTestApp();

/**
 * The sign-in limits (middleware/signInLimit.js): failed attempts counted per address, and per email AND address, so that an
 * office behind one address is not locked out by one person's mistakes, and a stranger who only knows an email address cannot
 * keep that person out: the strangers' guesses are counted against the strangers' address, and the person, on their own address
 * or on a device they have signed in from before, is not touched. A password guessed at one account from many addresses is
 * slowed by a ceiling that never refuses. Successful sign-ins count against no one. The tests run the app with the limits far above
 * the real ones (a test suite signs in all day from one address), so the limiter module is tested on its own, in a small app with low
 * limits, and then through the real routes with the limits tightened.
 */
const PASSWORD = 'right-password';

/** A login-shaped route behind the limits, in the order the app uses; addresses are told apart by X-Forwarded-For. */
function miniApp(over = {}) {
  const limits = { address: 1000, pair: 1000, ceiling: 1_000_000, stepMs: SLOW_DOWN.stepMs, maxMs: SLOW_DOWN.maxMs, ...over };
  const waits = [];
  const { byPair, byAddress, ceiling } = createSignInLimiters(limits, async (ms) => { waits.push(ms); });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(cookieParser());
  app.post('/login', byPair, byAddress, ceiling, (req, res) => {
    if (req.body.password !== PASSWORD) return res.status(401).json({ error: { code: 'UNAUTHORIZED' } });
    rememberDevice(res, emailKey(req), { path: '/' });
    return res.json({ ok: true });
  });
  const http = request(app);
  /** One sign-in attempt from address `ip`, from a device that carries `cookie` (a Set-Cookie list from an earlier sign-in). */
  const login = (email, password, ip = '203.0.113.1', cookie = []) => {
    const req = http.post('/login').set('X-Forwarded-For', ip);
    if (cookie.length) req.set('Cookie', cookie.map((c) => c.split(';')[0]).join('; '));
    return req.send({ email, password });
  };
  return { login, waits, ceiling, wrong: (email, ip, cookie) => login(email, 'wrong', ip, cookie), right: (email, ip, cookie) => login(email, PASSWORD, ip, cookie) };
}
const statuses = async (calls) => (await Promise.all(calls)).map((r) => r.status);

describe('the limits of the app', () => {
  it('30 failed attempts per address, 10 per email and address, and a ceiling of 100 per email, in 15 minutes', () => {
    expect(SIGN_IN_LIMITS).toEqual({ address: 30, pair: 10, ceiling: 100 });
    expect(WINDOW_MS).toBe(15 * 60 * 1000);
    expect(Object.isFrozen(SIGN_IN_LIMITS)).toBe(true);
    expect(SLOW_DOWN).toEqual({ stepMs: 1000, maxMs: 10_000 });
    // The tests run with limits far above these: that is the only thing this suite relaxes.
    expect(signInLimits.address).toBeGreaterThan(SIGN_IN_LIMITS.address);
    expect(signInLimits.pair).toBeGreaterThan(SIGN_IN_LIMITS.pair);
    expect(signInLimits.ceiling).toBeGreaterThan(SIGN_IN_LIMITS.ceiling);
  });

  it('the email a request names is counted as the sign-in will read it', () => {
    expect(emailKey({ body: { email: '  Ana@Example.COM ' } })).toBe('ana@example.com');
    expect(emailKey({ body: { email: 'x'.repeat(161) } })).toBeNull();
    for (const email of [undefined, null, '', '   ', 42, { $gt: '' }, ['a@b.com']]) expect(emailKey({ body: { email } }), String(email)).toBeNull();
    expect(emailKey({})).toBeNull();
  });
});

describe('failed attempts per email and address', () => {
  it('ten wrong passwords for one email from one address in a row, and the eleventh is turned away, even with the right password', async () => {
    const { wrong, right } = miniApp({ pair: 10 });
    for (let i = 0; i < 10; i += 1) expect((await wrong('ana@example.com')).status).toBe(401);
    const blocked = await right('ana@example.com');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait a few minutes.' } });
    expect(blocked.headers['retry-after']).toBeTruthy();
  });

  it('one person’s mistakes do not lock a colleague out: the same address, another email, is not slowed', async () => {
    const { wrong, right } = miniApp({ pair: 3 });
    for (let i = 0; i < 3; i += 1) await wrong('ana@example.com');
    expect((await wrong('ana@example.com')).status).toBe(429);
    expect((await right('ben@example.com')).status).toBe(200);
    expect((await wrong('ben@example.com')).status).toBe(401);
  });

  it('a stranger’s guesses at an account from many addresses do not lock the person out: each address has its own count', async () => {
    const { wrong, right } = miniApp({ pair: 3 });
    // The stranger uses up three guesses on each of three addresses, and is stopped on each of them.
    for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
      for (let i = 0; i < 3; i += 1) expect((await wrong('ana@example.com', ip)).status).toBe(401);
      expect((await wrong('ana@example.com', ip)).status).toBe(429);
    }
    // Ana, from her own address, is not held back by any of it, with the right password or a mistake of her own.
    expect((await wrong('ana@example.com', '198.51.100.99')).status).toBe(401);
    expect((await right('ana@example.com', '198.51.100.99')).status).toBe(200);
  });

  it('the letters’ case and the spaces around an email do not make it another email', async () => {
    const { wrong } = miniApp({ pair: 3 });
    for (const e of ['Ana@Example.com', ' ana@example.com', 'ANA@EXAMPLE.COM ']) expect((await wrong(e)).status).toBe(401);
    expect((await wrong('ana@example.com')).status).toBe(429);
  });

  it('an email that has no account is counted like any other (the answer does not say whether one exists)', async () => {
    const { wrong } = miniApp({ pair: 2 });
    for (let i = 0; i < 2; i += 1) await wrong('nobody@example.com');
    expect((await wrong('nobody@example.com')).status).toBe(429);
  });
});

describe('the ceiling on one email from every address only slows', () => {
  it('past the ceiling each further attempt waits a step longer, up to the most, and none is refused', async () => {
    const { wrong, right, waits } = miniApp({ ceiling: 3, stepMs: 1000, maxMs: 4000 });
    // Twelve different addresses, one guess each: none of them is near its own limit.
    for (let i = 0; i < 12; i += 1) expect((await wrong('ana@example.com', `198.51.100.${i + 1}`)).status).toBe(401);
    expect(waits).toEqual([1000, 2000, 3000, 4000, 4000, 4000, 4000, 4000, 4000]);
    // And the right password, from a new address, is not refused either: it waits its turn and signs in.
    expect((await right('ana@example.com', '198.51.100.200')).status).toBe(200);
    expect(waits.at(-1)).toBe(4000);
  });

  it('does not slow anything below it, or another email', async () => {
    const { wrong, right, waits } = miniApp({ ceiling: 5 });
    for (let i = 0; i < 5; i += 1) await wrong('ana@example.com', `198.51.100.${i + 1}`);
    expect((await right('ben@example.com', '198.51.100.77')).status).toBe(200);
    expect(waits).toEqual([]);
  });

  it('a request a limit turned away never reaches the ceiling, and a success is given back', async () => {
    const { wrong, right, ceiling } = miniApp({ pair: 2, ceiling: 100 });
    for (let i = 0; i < 2; i += 1) await wrong('ana@example.com');
    for (let i = 0; i < 6; i += 1) expect((await wrong('ana@example.com')).status).toBe(429);
    expect(ceiling.count('ana@example.com')).toBe(2); // the six turned away were not guesses
    for (let i = 0; i < 4; i += 1) expect((await right('ana@example.com', `198.51.100.${i + 1}`)).status).toBe(200);
    expect(ceiling.count('ana@example.com')).toBe(2); // and four successes cost nothing
  });

  it('a device the person has signed in from is never slowed or counted, however many guesses are being made at the account', async () => {
    const { wrong, right, waits, ceiling } = miniApp({ pair: 2, ceiling: 2 });
    const first = await right('ana@example.com', '198.51.100.50');
    const device = first.headers['set-cookie'];
    expect(device.join()).toMatch(new RegExp(`${deviceCookieName('ana@example.com')}=`));
    // A stranger, from many addresses and from Ana's own, has used up every count there is.
    for (let i = 0; i < 12; i += 1) await wrong('ana@example.com', `198.51.100.${i + 1}`);
    for (let i = 0; i < 3; i += 1) await wrong('ana@example.com', '198.51.100.50');
    const slowed = waits.length;
    expect(slowed).toBeGreaterThan(0);
    expect((await wrong('ana@example.com', '198.51.100.50')).status).toBe(429); // the stranger on Ana's address is stopped
    // Ana's own device is answered: no refusal, no wait, and it is not counted.
    const before = ceiling.count('ana@example.com');
    for (let i = 0; i < 5; i += 1) expect((await wrong('ana@example.com', '198.51.100.50', device)).status).toBe(401);
    expect((await right('ana@example.com', '198.51.100.50', device)).status).toBe(200);
    expect(waits.length).toBe(slowed);
    expect(ceiling.count('ana@example.com')).toBe(before);
    // The cookie is for Ana's email only.
    expect((await wrong('ben@example.com', '198.51.100.50', device)).status).toBe(401);
    expect((await wrong('ben@example.com', '198.51.100.50', device)).status).toBe(401);
    expect((await wrong('ben@example.com', '198.51.100.50', device)).status).toBe(429);
  });
});

describe('a known device', () => {
  const sign = (email, cookies = {}) => {
    const res = { cookies: {}, cookie(name, value, opts) { this.cookies[name] = { value, opts }; } };
    rememberDevice(res, email, { path: '/api/v1/auth', sameSite: 'lax' });
    return { res, req: { cookies: { ...cookies, ...Object.fromEntries(Object.entries(res.cookies).map(([k, v]) => [k, v.value])) } } };
  };

  it('is the signed cookie a sign-in leaves, for that email only, HttpOnly, for about six months', () => {
    const { res, req } = sign('ana@example.com');
    const [[name, { opts }]] = Object.entries(res.cookies);
    expect(name).toBe(deviceCookieName('ana@example.com'));
    expect(opts).toMatchObject({ httpOnly: true, path: '/api/v1/auth', sameSite: 'lax', maxAge: KNOWN_DEVICE_DAYS * 864e5 });
    expect(isKnownDevice(req, 'ana@example.com')).toBe(true);
    expect(isKnownDevice(req, 'ben@example.com')).toBe(false);
    expect(isKnownDevice({}, 'ana@example.com')).toBe(false);
    expect(isKnownDevice(req, '')).toBe(false);
  });

  it('cannot be made up, moved to another email, or extended', () => {
    const { req } = sign('ana@example.com');
    const name = deviceCookieName('ana@example.com');
    const [expires, signature] = req.cookies[name].split('.');
    const forged = (value) => isKnownDevice({ cookies: { [name]: value } }, 'ana@example.com');
    expect(forged(`${expires}.${signature}`)).toBe(true);
    expect(forged(`${Number(expires) + 86400}.${signature}`)).toBe(false); // a later date with the old signature
    expect(forged(`${expires}.${signature.slice(0, -2)}xx`)).toBe(false);
    expect(forged(`${expires}.`)).toBe(false);
    expect(forged('garbage')).toBe(false);
    expect(forged(`${Math.floor(Date.now() / 1000) - 5}.${signature}`)).toBe(false); // run out
    // Ben's cookie under Ana's name is no good for Ana: it is signed for Ben.
    const ben = sign('ben@example.com').req.cookies[deviceCookieName('ben@example.com')];
    expect(forged(ben)).toBe(false);
  });
});

describe('successful sign-ins lock nobody', () => {
  it('any number of successes from one address, or for one email, is never turned away', async () => {
    const { right } = miniApp({ address: 5, pair: 3 });
    for (let i = 0; i < 20; i += 1) expect((await right('ana@example.com')).status).toBe(200);
    for (let i = 0; i < 20; i += 1) expect((await right(`staff${i}@example.com`)).status).toBe(200);
  });

  it('and they do not use up the allowance for failures either: the failures still get their full count after them', async () => {
    const { wrong, right } = miniApp({ address: 5, pair: 3 });
    for (let i = 0; i < 10; i += 1) await right('ana@example.com');
    for (let i = 0; i < 3; i += 1) expect((await wrong('ana@example.com')).status).toBe(401);
    expect((await wrong('ana@example.com')).status).toBe(429);
  });

  it('a whole office signing in at once (more people than the limit) is not locked out', async () => {
    const { right } = miniApp({ address: 5, pair: 3 });
    const all = await statuses(Array.from({ length: 40 }, (_, i) => right(`staff${i}@example.com`)));
    expect(all.every((s) => s === 200)).toBe(true);
  });
});

describe('failed attempts per address', () => {
  it('guessing at many accounts from one address is stopped at the address’s limit; another address is not affected', async () => {
    const { wrong, right } = miniApp({ address: 5 });
    for (let i = 0; i < 5; i += 1) expect((await wrong(`target${i}@example.com`)).status).toBe(401);
    expect((await wrong('target9@example.com')).status).toBe(429);
    expect((await right('ana@example.com')).status).toBe(429); // a person of that address who did nothing wrong waits too: the limit is the address's
    expect((await right('ana@example.com', '198.51.100.7')).status).toBe(200);
  });

  it('a request with no email at all (it fails validation) still counts against the address', async () => {
    const { login } = miniApp({ address: 3 });
    const out = [];
    for (const body of [undefined, null, 42, { $gt: '' }, '', ' ']) out.push((await login(body, 'x')).status);
    expect(out.slice(0, 3)).toEqual([401, 401, 401]);
    expect(out.slice(3).every((s) => s === 429)).toBe(true);
  });
});

describe('a request one limit turned away is not counted by the other', () => {
  it('a stranger who has used up their own address cannot use up a colleague’s allowance by naming them', async () => {
    const { wrong, right } = miniApp({ address: 4, pair: 3 });
    for (let i = 0; i < 4; i += 1) await wrong(`probe${i}@example.com`, '192.0.2.66');
    for (let i = 0; i < 10; i += 1) expect((await wrong('colleague@example.com', '192.0.2.66')).status).toBe(429);
    expect((await right('colleague@example.com', '198.51.100.20')).status).toBe(200);
    for (let i = 0; i < 3; i += 1) expect((await wrong('colleague@example.com', '198.51.100.20')).status).toBe(401); // their own three failures are all they have used
  });

  it('a request the email-and-address limit turned away does not use up the address’s allowance', async () => {
    const { wrong, right } = miniApp({ address: 5, pair: 2 });
    for (let i = 0; i < 2; i += 1) await wrong('ana@example.com');
    for (let i = 0; i < 20; i += 1) expect((await wrong('ana@example.com')).status).toBe(429);
    expect((await right('ben@example.com')).status).toBe(200);
    expect((await wrong('ben@example.com')).status).toBe(401); // the address has used 3 of its 5 failures, not 22
  });
});

// ======================================================================================================
// The real routes, with the limits tightened for the test
// ======================================================================================================

describe('/auth/login and /auth/login/two-factor', () => {
  const restore = { ...signInLimits };
  const addressKeys = ['::ffff:127.0.0.1', '127.0.0.1', '::1'].map((ip) => ipKeyGenerator(ip));
  afterEach(() => {
    Object.assign(signInLimits, restore);
    for (const k of addressKeys) signInLimiters.byAddress.resetKey(k);
    signInLimiters.ceiling.reset();
  });
  const login = (email, password, headers = {}) => api.post('/api/v1/auth/login').set(headers).send({ email, password });

  it('failed sign-ins for one account stop that account from that address, and not a colleague’s, nor the same account from another address', async () => {
    const org = await newOrg('SignInLimit');
    const ben = await addMember(org, 'staff');
    signInLimits.pair = 3; // the account locks after five, so the limit is tightened below that to watch it
    for (let i = 0; i < 3; i += 1) expect((await login(org.email, 'wrong-pass1')).status).toBe(401);
    const blocked = await login(org.email, 'Passw0rd!');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    const fine = await login(ben.email, 'Passw0rd!');
    expect(fine.status).toBe(200);
    expect(fine.body.data.accessToken).toBeTruthy();
    // The person on another address is not held by it.
    expect((await login(org.email, 'Passw0rd!', { 'X-Forwarded-For': '198.51.100.44' })).status).toBe(200);
    // Successes are not counted however many there are.
    for (let i = 0; i < 6; i += 1) expect((await login(ben.email, 'Passw0rd!')).status).toBe(200);
  });

  it('a success leaves a device cookie that the limits know, and only a success does', async () => {
    const org = await newOrg('SignInDevice');
    const bad = await login(org.email, 'wrong-pass1');
    expect(bad.headers['set-cookie']).toBeUndefined();
    const good = await login(org.email, 'Passw0rd!');
    const cookies = good.headers['set-cookie'];
    expect(cookies.join()).toMatch(new RegExp(`${deviceCookieName(org.email)}=`));
    const device = cookies.find((c) => c.startsWith(deviceCookieName(org.email)));
    expect(device).toMatch(/HttpOnly/i);
    expect(device).toMatch(/Path=\/api\/v1\/auth/);
    signInLimits.pair = 2;
    signInLimits.ceiling = 1;
    signInLimits.stepMs = 1;
    signInLimits.maxMs = 1;
    for (let i = 0; i < 2; i += 1) expect((await login(org.email, 'wrong-pass1', { 'X-Forwarded-For': '198.51.100.60' })).status).toBe(401);
    expect((await login(org.email, 'Passw0rd!', { 'X-Forwarded-For': '198.51.100.60' })).status).toBe(429);
    // Carrying the cookie, that same address signs the person in.
    expect((await login(org.email, 'Passw0rd!', { 'X-Forwarded-For': '198.51.100.60', Cookie: device.split(';')[0] })).status).toBe(200);
  });

  it('failed sign-ins are limited per address too, across different emails, and the code step shares that limit', async () => {
    signInLimits.address = 4;
    for (let i = 0; i < 4; i += 1) expect((await login(`nobody${i}@example.com`, 'wrong-pass1')).status).toBe(401);
    expect((await login('nobody9@example.com', 'wrong-pass1')).status).toBe(429);
    // The code step (a one-time challenge and a code) answers from the same count of this address.
    expect((await api.post('/api/v1/auth/login/two-factor').send({ challenge: 'not-a-real-challenge', code: '123456' })).status).toBe(429);
    for (const k of addressKeys) signInLimiters.byAddress.resetKey(k);
    expect((await api.post('/api/v1/auth/login/two-factor').send({ challenge: 'not-a-real-challenge', code: '123456' })).status).toBe(401);
  });

  it('a success of a real account is not held against the address', async () => {
    const org = await newOrg('SignInSuccess');
    signInLimits.address = 2;
    for (let i = 0; i < 8; i += 1) expect((await login(org.email, 'Passw0rd!')).status).toBe(200);
    expect((await login('nobody@example.com', 'wrong-pass1')).status).toBe(401);
  });

  it('past the ceiling a guess is slowed and answered, never refused, and the right password still signs in', async () => {
    const org = await newOrg('SignInCeiling');
    signInLimits.ceiling = 2;
    signInLimits.stepMs = 40;
    signInLimits.maxMs = 120;
    const started = Date.now();
    for (let i = 0; i < 2; i += 1) expect((await login(org.email, 'wrong-pass1', { 'X-Forwarded-For': `198.51.100.${70 + i}` })).status).toBe(401);
    const quick = Date.now() - started;
    const slow = [];
    for (let i = 2; i < 5; i += 1) {
      const t = Date.now();
      expect((await login(org.email, 'wrong-pass1', { 'X-Forwarded-For': `198.51.100.${70 + i}` })).status).toBe(401);
      slow.push(Date.now() - t);
    }
    // Each wait is at least its step (40, 80, 120 ms) on top of the password check.
    expect(slow[0]).toBeGreaterThanOrEqual(35);
    expect(slow[1]).toBeGreaterThanOrEqual(75);
    expect(slow[2]).toBeGreaterThanOrEqual(115);
    expect(quick).toBeLessThan(4000);
    const done = await login(org.email, 'Passw0rd!', { 'X-Forwarded-For': '198.51.100.99' });
    expect(done.status).toBe(200);
  });
});
