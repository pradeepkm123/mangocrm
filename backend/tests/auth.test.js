import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, setSignup } from './helpers.js';
import { PlatformConfig } from '../src/models/index.js';

useTestApp();
const cookieVal = (setCookie) => (setCookie || []).find((c) => c.startsWith('rt='))?.split(';')[0];

describe('authentication', () => {
  it('registers an organization and returns a session', async () => {
    const org = await newOrg('Acme');
    expect(org.token).toBeTruthy();
    expect(cookieVal(org.cookie)).toMatch(/^rt=/);
    const me = await api.get('/api/v1/auth/me').set(org.auth);
    expect(me.status).toBe(200);
    expect(me.body.data.role.key).toBe('tenant_admin');
    expect(me.body.data.permissions).toContain('leads.delete');
    expect(me.body.data.user.passwordHash).toBeUndefined();
  });

  it('keeps self sign-up closed unless the platform owner opens it', async () => {
    expect(new PlatformConfig().selfSignup).toBe(false); // a fresh platform starts closed
    await setSignup(false);
    try {
      expect((await api.get('/api/v1/auth/options')).body.data).toEqual({ selfSignup: false });
      const email = `closed${Date.now()}@example.com`;
      const r = await api.post('/api/v1/auth/register').send({ organization: 'Closed Co', name: 'Cee Dee', email, password: 'Passw0rd!' });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('SIGNUP_CLOSED');
      expect((await api.post('/api/v1/auth/login').send({ email, password: 'Passw0rd!' })).status).toBe(401); // nothing was created
      expect((await api.post('/api/v1/auth/register').send({})).body.error.code).toBe('SIGNUP_CLOSED'); // before the form is read
    } finally {
      await setSignup(true);
    }
    expect((await api.get('/api/v1/auth/options')).body.data).toEqual({ selfSignup: true });
  });

  it('rejects duplicate registration and weak passwords', async () => {
    const org = await newOrg();
    const dup = await api.post('/api/v1/auth/register').send({ organization: 'Dup Co', name: 'Y Z', email: org.email, password: 'Passw0rd!' });
    expect(dup.status).toBe(409);
    const weak = await api.post('/api/v1/auth/register').send({ organization: 'Weak Co', name: 'Y Z', email: 'weak@example.com', password: 'short' });
    expect(weak.status).toBe(422);
  });

  it('rejects wrong passwords and locks after repeated failures', async () => {
    const org = await newOrg();
    for (let i = 0; i < 5; i++) {
      const r = await api.post('/api/v1/auth/login').send({ email: org.email, password: 'wrong-pass1' });
      expect(r.status).toBe(401);
    }
    const locked = await api.post('/api/v1/auth/login').send({ email: org.email, password: 'Passw0rd!' });
    expect(locked.status).toBe(423);
  });

  it('blocks NoSQL operator injection in login', async () => {
    const r = await api.post('/api/v1/auth/login').send({ email: { $gt: '' }, password: { $gt: '' } });
    expect(r.status).toBe(422);
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const org = await newOrg();
    const first = cookieVal(org.cookie);
    const noCsrf = await api.post('/api/v1/auth/refresh').set('Cookie', first);
    expect(noCsrf.status).toBe(403);

    const r1 = await api.post('/api/v1/auth/refresh').set('Cookie', first).set('X-Requested-With', 'crm');
    expect(r1.status).toBe(200);
    const second = cookieVal(r1.headers['set-cookie']);
    expect(second).not.toBe(first);

    // Replaying the old token is detected and kills the whole family, including the new token.
    const replay = await api.post('/api/v1/auth/refresh').set('Cookie', first).set('X-Requested-With', 'crm');
    expect(replay.status).toBe(401);
    const afterReuse = await api.post('/api/v1/auth/refresh').set('Cookie', second).set('X-Requested-With', 'crm');
    expect(afterReuse.status).toBe(401);
  });

  it('logout revokes the refresh token', async () => {
    const org = await newOrg();
    const c = cookieVal(org.cookie);
    expect((await api.post('/api/v1/auth/logout').set('Cookie', c).set('X-Requested-With', 'crm')).status).toBe(200);
    expect((await api.post('/api/v1/auth/refresh').set('Cookie', c).set('X-Requested-With', 'crm')).status).toBe(401);
  });

  it('rejects missing, malformed and tampered access tokens', async () => {
    const org = await newOrg();
    expect((await api.get('/api/v1/auth/me')).status).toBe(401);
    expect((await api.get('/api/v1/auth/me').set('Authorization', 'Bearer nope')).status).toBe(401);
    const [h, p] = org.token.split('.');
    expect((await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${h}.${p}.invalidsig`)).status).toBe(401);
  });

  it('verifies email and resets password via one-time links', async () => {
    const res = await api.post('/api/v1/auth/register').send({ organization: 'Verify Co', name: 'Vera', email: 'vera@example.com', password: 'Passw0rd!' });
    const token = new URL(res.body.data.devVerifyLink).searchParams.get('token');
    expect((await api.post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
    expect((await api.post('/api/v1/auth/verify-email').send({ token })).status).toBe(400); // single use

    const forgot = await api.post('/api/v1/auth/forgot-password').send({ email: 'vera@example.com' });
    const unknown = await api.post('/api/v1/auth/forgot-password').send({ email: 'nobody@example.com' });
    expect(forgot.body.data.message).toBe(unknown.body.data.message); // no account enumeration
    const rt = new URL(forgot.body.data.devResetLink).searchParams.get('token');
    expect((await api.post('/api/v1/auth/reset-password').send({ token: rt, password: 'N3wPassword' })).status).toBe(200);
    expect((await api.post('/api/v1/auth/login').send({ email: 'vera@example.com', password: 'Passw0rd!' })).status).toBe(401);
    expect((await api.post('/api/v1/auth/login').send({ email: 'vera@example.com', password: 'N3wPassword' })).status).toBe(200);
  });

  it('invites a user who sets their own password', async () => {
    const org = await newOrg();
    const roles = await api.get('/api/v1/roles').set(org.auth);
    const exec = roles.body.data.roles.find((r) => r.key === 'sales_executive');
    const inv = await api.post('/api/v1/users').set(org.auth).send({ name: 'Ivy Invite', email: 'ivy@example.com', roleId: exec.id });
    expect(inv.status).toBe(201);
    expect(inv.body.data.user.status).toBe('invited');
    expect((await api.post('/api/v1/auth/login').send({ email: 'ivy@example.com', password: 'Passw0rd!' })).status).toBe(401);
    const token = new URL(inv.body.data.devInviteLink).searchParams.get('token');
    const acc = await api.post('/api/v1/auth/accept-invite').send({ token, password: 'Passw0rd!' });
    expect(acc.status).toBe(200);
    expect(acc.body.data.accessToken).toBeTruthy();
  });
});
