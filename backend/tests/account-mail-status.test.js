import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import env from '../src/config/env.js';
import { accountMailStatus } from '../src/services/account-mail.js';

/**
 * GET /account-mail/status (and /portal/account-mail/status): "can this company email an invitation now?" It answers
 * { canEmail, via } and nothing else, for whoever may give a login, and always for the caller's own company.
 */
const platform = vi.hoisted(() => ({ configured: false }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  return { ...real, mailConfigured: () => platform.configured };
});

useTestApp();

const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
let n = 0;
const mailbox = (name) => `${name}.${++n}.${Date.now()}@example.com`;
const tokenOf = (text) => new URL(/https?:\/\/\S+\/(?:accept-invite|reset-password|verify-email)\?token=\S+/.exec(text)[0]).searchParams.get('token');

beforeEach(() => { platform.configured = false; });
afterEach(() => { env.isProd = false; });

async function withRelay(org, { enabled = true, password = 'relay-pass' } = {}) {
  const { setSetting, setSecret } = await import('../src/services/settings.service.js');
  const ctx = { tenantId: org.user.tenantId };
  await setSetting(ctx, 'mail.relay', { enabled, host: 'smtp-relay.internal.example', port: 587, security: 'starttls', username: 'relay-user', fromEmail: 'crm@demo.example', fromName: 'Demo Services' });
  if (password) await setSecret(ctx, 'mail.relay', { password });
}

describe('GET /account-mail/status', () => {
  it('no channel: canEmail is false; the company relay switched on: true by the company; the platform mail: true by the platform', async () => {
    const org = await newOrg('Status one');
    await setOrgPlan(org, 'enterprise');
    expect(ok(await api.get(`${V}/account-mail/status`).set(org.auth))).toEqual({ canEmail: false, via: null });
    await withRelay(org);
    expect(ok(await api.get(`${V}/account-mail/status`).set(org.auth))).toEqual({ canEmail: true, via: 'company' });
    platform.configured = true;
    expect(ok(await api.get(`${V}/account-mail/status`).set(org.auth))).toEqual({ canEmail: true, via: 'platform' });
  });

  it('a relay that is off, without its password, or whose plan has no Mail is not a channel', async () => {
    const off = await newOrg('Status off');
    await setOrgPlan(off, 'enterprise');
    await withRelay(off, { enabled: false });
    expect(ok(await api.get(`${V}/account-mail/status`).set(off.auth))).toEqual({ canEmail: false, via: null });
    const bare = await newOrg('Status bare');
    await setOrgPlan(bare, 'enterprise');
    await withRelay(bare, { password: null });
    expect(ok(await api.get(`${V}/account-mail/status`).set(bare.auth))).toEqual({ canEmail: false, via: null });
    const free = await newOrg('Status free');
    await withRelay(free);
    expect(ok(await api.get(`${V}/account-mail/status`).set(free.auth)).canEmail).toBe(true); // the trial includes Mail
    await setOrgPlan(free, 'free');
    expect(ok(await api.get(`${V}/account-mail/status`).set(free.auth))).toEqual({ canEmail: false, via: null });
  });

  it('never shows a host, a user name, an address, a password or a token; in production too', async () => {
    const org = await newOrg('Status secrets');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    for (const prod of [false, true]) {
      env.isProd = prod;
      const r = await api.get(`${V}/account-mail/status`).set(org.auth);
      expect(r.status).toBe(200);
      expect(Object.keys(r.body.data).sort()).toEqual(['canEmail', 'via']);
      expect(JSON.stringify(r.body)).not.toMatch(/relay-pass|relay-user|smtp-relay|demo\.example|token/i);
    }
  });

  it('needs a sign-in, and a permission to give a login', async () => {
    expect((await api.get(`${V}/account-mail/status`)).status).toBe(401);
    const org = await newOrg('Status perms');
    await setOrgPlan(org, 'enterprise');
    const roles = ok(await api.get(`${V}/roles`).set(org.auth)).roles;
    const role = (key) => roles.find((r) => r.key === key)?.id;
    // A role with none of team.create, vendors.edit, customers.view is refused; the route of a login-giver is open.
    const mk = async (roleKey) => {
      const email = mailbox(roleKey);
      const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name: roleKey, email, roleId: role(roleKey), password: 'Passw0rd!Aa1' }), 201);
      const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!Aa1' }));
      return { made, auth: bearer(login.accessToken) };
    };
    const { buildContext } = await import('../src/middleware/auth.js');
    const perms = async (auth) => (await buildContext(auth.Authorization.slice(7))).permissions;
    const candidates = ['sales_executive', 'technician', 'staff', 'hr', 'finance'].filter((k) => role(k));
    let refused = 0;
    let allowed = 0;
    for (const key of candidates) {
      const { auth } = await mk(key);
      const p = await perms(auth);
      const may = ['team.create', 'vendors.edit', 'customers.view'].some((x) => p.has(x));
      const r = await api.get(`${V}/account-mail/status`).set(auth);
      expect(r.status, key).toBe(may ? 200 : 403);
      if (may) allowed += 1; else refused += 1;
    }
    expect(allowed).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  it('asks about the caller\'s own company: another company\'s relay never shows', async () => {
    const a = await newOrg('Status A');
    const b = await newOrg('Status B');
    await setOrgPlan(a, 'enterprise'); await setOrgPlan(b, 'enterprise');
    await withRelay(a);
    expect(ok(await api.get(`${V}/account-mail/status`).set(a.auth))).toEqual({ canEmail: true, via: 'company' });
    expect(ok(await api.get(`${V}/account-mail/status`).set(b.auth))).toEqual({ canEmail: false, via: null });
    expect(await accountMailStatus(b.user.tenantId)).toEqual({ canEmail: false, via: null });
  });
});

describe('GET /portal/account-mail/status', () => {
  it('a partner login that may add people gets the answer for its company; a staff login and a partner without the permission do not', async () => {
    const org = await newOrg('Status portal');
    await setOrgPlan(org, 'enterprise');
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme Supplies', phone: `98400${String(++n).padStart(5, '0')}` }), 201);
    const login = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: 'Vee', email: mailbox('vee') }), 201);
    // Outside production the invitation link comes back in the reply (nothing is emailed here).
    const token = new URL(login.devInviteLink).searchParams.get('token');
    const owner = bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
    expect(ok(await api.get(`${V}/portal/account-mail/status`).set(owner))).toEqual({ canEmail: false, via: null });
    await withRelay(org);
    expect(ok(await api.get(`${V}/portal/account-mail/status`).set(owner))).toEqual({ canEmail: true, via: 'company' });
    // A staff login is refused on the portal route; the portal login is refused on the staff route.
    expect((await api.get(`${V}/portal/account-mail/status`).set(org.auth)).status).toBe(403);
    expect((await api.get(`${V}/account-mail/status`).set(owner)).status).toBeGreaterThanOrEqual(403);
    // A portal person whose role may not add people is refused (a vendor's salesman has no users.manage or selling.manage).
    const team = ok(await api.get(`${V}/portal/team`).set(owner));
    const sales = team.roles.find((r) => r.key === 'sales');
    const hireEmail = mailbox('sales');
    const hire = ok(await api.post(`${V}/portal/team`).set(owner).send({ name: 'Sal', email: hireEmail, roleId: sales.id }), 201);
    const t2 = new URL(hire.devInviteLink || (() => { throw new Error('no dev link'); })()).searchParams.get('token');
    const salesAuth = bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: t2, password: 'Passw0rd!' })).accessToken);
    expect((await api.get(`${V}/portal/account-mail/status`).set(salesAuth)).status).toBe(403);
    expect(tokenOf).toBeTypeOf('function');
  });
});
