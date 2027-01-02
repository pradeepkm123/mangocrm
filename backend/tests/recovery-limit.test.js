import { describe, it, expect, afterEach } from 'vitest';
import { ipKeyGenerator } from 'express-rate-limit';
import { useTestApp, api, newOrg } from './helpers.js';
import { OneTimeToken } from '../src/models/index.js';
import { recoveryLimits, recoveryLimiters, RECOVERY_LIMITS, RECOVERY_WINDOW_MS } from '../src/middleware/recoveryLimit.js';
import { signInLimits, signInLimiters } from '../src/middleware/signInLimit.js';

useTestApp();

/**
 * Asking for a password-reset mail (POST /auth/forgot-password) has its own limits, per address and per email, counted apart from
 * signing in (middleware/recoveryLimit.js). Someone who knows only an email address cannot fill that person's mailbox with reset
 * mails, cannot use the route to lock the person out of signing in, and cannot tell from the answers whether the email has an account.
 */
const V = '/api/v1';
const HOME = '198.51.100.20';
const forgot = (email, ip = HOME) => api.post(`${V}/auth/forgot-password`).set('X-Forwarded-For', ip).send({ email });
const login = (email, password, ip = HOME) => api.post(`${V}/auth/login`).set('X-Forwarded-For', ip).send({ email, password });
const mailsFor = async (org) => OneTimeToken.countDocuments({ tenantId: org.user.tenantId, userId: org.user.id, purpose: 'reset_password' });

describe('the limits of the reset mail', () => {
  it('20 requests an hour per address and 3 per email, and the tests run above them', () => {
    expect(RECOVERY_LIMITS).toEqual({ address: 20, email: 3 });
    expect(RECOVERY_WINDOW_MS).toBe(60 * 60 * 1000);
    expect(Object.isFrozen(RECOVERY_LIMITS)).toBe(true);
    expect(recoveryLimits.email).toBeGreaterThan(RECOVERY_LIMITS.email);
    expect(recoveryLimits.address).toBeGreaterThan(RECOVERY_LIMITS.address);
  });
});

describe('POST /auth/forgot-password', () => {
  const restore = { ...recoveryLimits };
  const signRestore = { ...signInLimits };
  const addresses = [];
  const emails = [];
  afterEach(() => {
    Object.assign(recoveryLimits, restore);
    Object.assign(signInLimits, signRestore);
    for (const ip of addresses.splice(0)) recoveryLimiters.byAddress.resetKey(ipKeyGenerator(ip));
    for (const e of emails.splice(0)) recoveryLimiters.byEmail.resetKey(`email:${e}`);
    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) recoveryLimiters.byAddress.resetKey(ipKeyGenerator(ip));
  });
  const track = (email, ips) => { emails.push(email); addresses.push(...ips); };

  it('sends no more than three reset mails for one email an hour, from one address or from many', async () => {
    const org = await newOrg('RecoveryMailBomb');
    recoveryLimits.email = 3;
    const ips = Array.from({ length: 10 }, (_, i) => `203.0.113.${i + 1}`);
    track(org.email, ips);
    const answers = [];
    for (const ip of ips) answers.push(await forgot(org.email, ip));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 429, 429, 429, 429, 429, 429, 429]);
    expect(await mailsFor(org)).toBe(3); // the others never reached the mailer
    const refused = answers[3];
    expect(refused.body.error.code).toBe('RATE_LIMITED');
    expect(refused.body.error.message).toMatch(/check your inbox/i);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // The header that does come with it is the address's own count (standard headers), never how many mails the email has been asked for.
    expect(refused.headers['ratelimit']).not.toMatch(/limit=3\b/);
  });

  it('the email is counted as it will be read: case and spaces do not make another email', async () => {
    const org = await newOrg('RecoveryCase');
    recoveryLimits.email = 2;
    track(org.email.toLowerCase(), [HOME]);
    expect((await forgot(org.email.toUpperCase())).status).toBe(200);
    expect((await forgot(` ${org.email} `)).status).toBe(200);
    expect((await forgot(org.email)).status).toBe(429);
    expect(await mailsFor(org)).toBe(2);
  });

  it('does not tell whether an email has an account: the same answers for an email that has none', async () => {
    const org = await newOrg('RecoveryNoOracle');
    recoveryLimits.email = 2;
    const ghost = 'nobody-at-all@example.com';
    track(org.email, ['203.0.113.60']);
    track(ghost, ['203.0.113.61']);
    const shape = (r) => ({ status: r.status, body: r.body.error ? r.body.error : { message: r.body.data.message }, retryAfter: r.headers['retry-after'] !== undefined });
    const real = [];
    const none = [];
    for (let i = 0; i < 4; i += 1) { real.push(shape(await forgot(org.email, '203.0.113.60'))); none.push(shape(await forgot(ghost, '203.0.113.61'))); }
    expect(none).toEqual(real);
    expect(real.map((r) => r.status)).toEqual([200, 200, 429, 429]);
  });

  it('is limited per address too, whatever the emails, and the refusal is plain', async () => {
    recoveryLimits.address = 4;
    const ip = '203.0.113.70';
    track('x', [ip]);
    for (let i = 0; i < 4; i += 1) { emails.push(`person${i}@example.com`); expect((await forgot(`person${i}@example.com`, ip)).status).toBe(200); }
    const refused = await forgot('another@example.com', ip);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toEqual({ code: 'RATE_LIMITED', message: 'Too many requests to reset a password from here. Please wait a while and try again.' });
    expect((await forgot('another@example.com', '203.0.113.71')).status).toBe(200); // another address is another count
    emails.push('another@example.com');
    addresses.push('203.0.113.71');
  });

  it('a request the address limit turned away does not use up the email’s allowance', async () => {
    const org = await newOrg('RecoveryOrder');
    recoveryLimits.address = 1;
    recoveryLimits.email = 3;
    const ip = '203.0.113.80';
    track(org.email, [ip, '203.0.113.81']);
    expect((await forgot('first@example.com', ip)).status).toBe(200);
    emails.push('first@example.com');
    for (let i = 0; i < 5; i += 1) expect((await forgot(org.email, ip)).status).toBe(429); // turned away at the address
    // Three mails are still there to be asked for, from anywhere else.
    recoveryLimits.address = 1000;
    for (let i = 0; i < 3; i += 1) expect((await forgot(org.email, '203.0.113.81')).status).toBe(200);
    expect((await forgot(org.email, '203.0.113.81')).status).toBe(429);
  });

  it('is counted apart from signing in: asking for mails never locks the person out, and failed sign-ins never use up the mails', async () => {
    const org = await newOrg('RecoverySeparate');
    recoveryLimits.email = 2;
    signInLimits.pair = 3;
    track(org.email, [HOME, '203.0.113.90']);
    // A stranger uses up the reset mails of the email, from several addresses...
    for (const ip of ['203.0.113.90', '203.0.113.91', '203.0.113.92', '203.0.113.93']) await forgot(org.email, ip);
    addresses.push('203.0.113.91', '203.0.113.92', '203.0.113.93');
    expect((await forgot(org.email, HOME)).status).toBe(429);
    // ...and the person signs in without a hitch, more than once, and with a mistake of their own in between.
    expect((await login(org.email, 'Passw0rd!')).status).toBe(200);
    expect((await login(org.email, 'wrong-pass1')).status).toBe(401);
    expect((await login(org.email, 'Passw0rd!')).status).toBe(200);
    // The other way round: failed sign-ins of another email and address do not take the reset mails of this one.
    const other = await newOrg('RecoverySeparate2');
    track(other.email, ['203.0.113.95']);
    for (let i = 0; i < 3; i += 1) await login(other.email, 'wrong-pass1', '203.0.113.95');
    expect((await login(other.email, 'Passw0rd!', '203.0.113.95')).status).toBe(429);
    expect((await forgot(other.email, '203.0.113.96')).status).toBe(200);
    addresses.push('203.0.113.96');
    signInLimiters.ceiling.reset();
  });

  it('a request that is not an email fails validation and counts only against the address', async () => {
    recoveryLimits.email = 1;
    recoveryLimits.address = 1000;
    const ip = '203.0.113.100';
    track('', [ip]);
    for (const body of [{}, { email: 42 }, { email: 'not-an-email' }, { email: { $gt: '' } }]) {
      const r = await api.post(`${V}/auth/forgot-password`).set('X-Forwarded-For', ip).send(body);
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
  });
});
