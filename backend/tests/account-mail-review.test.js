import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import MailComposer from 'nodemailer/lib/mail-composer';
import { simpleParser } from 'mailparser';
import { useTestApp, api, newOrg, setOrgPlan, addMember } from './helpers.js';
import env from '../src/config/env.js';
import { User, Tenant, OneTimeToken } from '../src/models/index.js';
import { sendAccountMail, MAIL_TIMEOUT_MS } from '../src/services/account-mail.js';
import { INVITE_MAIL_GAP_MS } from '../src/services/account-mail.js';

/**
 * Review of account email (services/account-mail.js): what an attacker or a broken mail server can do to it.
 * The platform's mail is the real mailer over a fake transport; the company's relay is the real relay code over a fake SMTP
 * connection. Nothing reaches a mail server.
 */
const platform = vi.hoisted(() => ({ configured: false, send: null, sent: [] }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  const transport = { sendMail: async (m) => { platform.sent.push(m); return platform.send ? platform.send(m) : { accepted: [m.to], rejected: [] }; } };
  const live = real.createMailer(transport);
  return { ...real, mailConfigured: () => platform.configured, sendMail: (m) => live.sendMail(m) };
});

useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withPartners: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let n = 0;
const mailbox = (name) => `${name}.${++n}.${Date.now()}@example.com`;
const tokenOf = (text) => new URL(/https?:\/\/\S+\/(?:accept-invite|reset-password|verify-email)\?token=\S+/.exec(text)[0]).searchParams.get('token');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const relay = { mails: [], delay: 0, hang: false };
let original;
beforeEach(async () => {
  relay.mails = []; relay.delay = 0; relay.hang = false;
  Object.assign(platform, { configured: false, send: null, sent: [] });
  const { factories } = await import('../src/modules/mail/transport.js');
  original = { ...factories };
  factories.smtp = async () => ({
    verify: async () => true,
    sendMail: async (mail) => {
      if (relay.hang) await new Promise(() => {});
      if (relay.delay) await sleep(relay.delay);
      relay.mails.push(mail);
      return { messageId: `<m${relay.mails.length}@relay.test>`, accepted: [mail.to], rejected: [] };
    },
    close() {},
  });
});
afterEach(async () => {
  const { factories } = await import('../src/modules/mail/transport.js');
  Object.assign(factories, original);
  env.isProd = false;
  vi.restoreAllMocks();
});

async function withRelay(org, { fromName = 'Demo Services' } = {}) {
  const { setSetting, setSecret } = await import('../src/services/settings.service.js');
  const ctx = { tenantId: org.user.tenantId };
  await setSetting(ctx, 'mail.relay', { enabled: true, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay-user', fromEmail: 'crm@demo.example', fromName });
  await setSecret(ctx, 'mail.relay', { password: 'relay-pass' });
}
const roleId = async (org, key) => ok(await api.get(`${V}/roles`).set(org.auth)).roles.find((r) => r.key === key).id;
const sample = { subject: 'Hello', text: 'Open https://crm.example/accept-invite?token=TOKEN-TEXT', html: '<p>Open <a href="https://crm.example/accept-invite?token=TOKEN-HTML">here</a></p>' };

describe('a mail server that never answers must not hold the request', () => {
  it('sendAccountMail answers within the time it is given, by a reason, when the platform mail hangs', async () => {
    const org = await newOrg('Hung platform');
    platform.configured = true;
    platform.send = () => new Promise(() => {});
    const t0 = Date.now();
    const r = await sendAccountMail(org.user.tenantId, { to: mailbox('ana'), ...sample }, { timeoutMs: 200 });
    expect(r).toEqual({ delivered: false, via: null, reason: 'SEND_FAILED' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('a hung platform mail falls through to the company relay, which still delivers', async () => {
    const org = await newOrg('Hung then relay');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    platform.configured = true;
    platform.send = () => new Promise(() => {});
    const r = await sendAccountMail(org.user.tenantId, { to: mailbox('ana'), ...sample }, { timeoutMs: 200 });
    expect(r).toEqual({ delivered: true, via: 'company', reason: null });
  });

  it('a hung company relay is cut off too, and nothing is claimed as sent', async () => {
    const org = await newOrg('Hung relay');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    relay.hang = true;
    const t0 = Date.now();
    const r = await sendAccountMail(org.user.tenantId, { to: mailbox('ana'), ...sample }, { timeoutMs: 200 });
    expect(r).toEqual({ delivered: false, via: null, reason: 'SEND_FAILED' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('the bound the app uses is short enough for a person waiting at a screen', () => {
    expect(MAIL_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);
    expect(MAIL_TIMEOUT_MS * 2).toBeLessThanOrEqual(40_000);
  });
});

describe('the reply to "forgot password" does not tell whether an account exists', () => {
  it('in production an existing and an unknown address take the same time, also when the company relay takes 300 ms', async () => {
    const org = await newOrg('Enumeration');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    relay.delay = 300;
    env.isProd = true;
    const known = org.email;
    const ask = async (email) => {
      const t0 = performance.now();
      const r = await api.post(`${V}/auth/forgot-password`).send({ email });
      return { ms: performance.now() - t0, status: r.status, body: r.body };
    };
    const a = await ask(known);
    const b = await ask(`nobody.${Date.now()}@example.com`);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body).toEqual(b.body); // same words, same fields, in production
    expect(Math.abs(a.ms - b.ms)).toBeLessThan(150);
    // The mail still goes (a moment later), through the company's relay, to the right address, with the link only in it.
    await vi.waitFor(() => expect(relay.mails).toHaveLength(1), { timeout: 3000 });
    expect(relay.mails[0].to).toBe(known);
    expect(relay.mails[0].subject).toMatch(/^Reset your password for /);
    expect(JSON.stringify(a.body)).not.toMatch(/reset-password|token=/);
  });

  it('in production with no channel at all the two also answer alike', async () => {
    const org = await newOrg('Enumeration off');
    env.isProd = true;
    const ask = async (email) => { const t0 = performance.now(); const r = await api.post(`${V}/auth/forgot-password`).send({ email }); return { ms: performance.now() - t0, body: r.body }; };
    await ask(org.email); await ask('nobody@example.com'); // warm up
    const a = await ask(org.email);
    const b = await ask(`nobody.${Date.now()}@example.com`);
    expect(a.body).toEqual(b.body);
    expect(Math.abs(a.ms - b.ms)).toBeLessThan(150);
  });

  it('outside production the reset link is still handed back when nothing was delivered (as before), for the screens and the tests', async () => {
    const org = await newOrg('Dev link');
    const r = ok(await api.post(`${V}/auth/forgot-password`).send({ email: org.email }));
    expect(r.devResetLink).toContain('/reset-password?token=');
  });
});

describe('what goes into the message and to whom', () => {
  it('a name or company with line breaks and header text cannot add a header or a recipient (platform and relay)', async () => {
    const org = await newOrg('Inject');
    await setOrgPlan(org, 'enterprise');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { name: 'Evil\r\nBcc: spy@evil.example\r\nSubject: pwned' } });
    await withRelay(org, { fromName: '' });
    platform.configured = true;
    platform.send = () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); }; // the relay carries it, with the company's name as the sender's name
    const to = mailbox('victim');
    const role = await roleId(org, 'sales_executive');
    const made = await api.post(`${V}/users`).set(org.auth).send({ name: 'Ana\r\nBcc: spy2@evil.example', email: to, roleId: role });
    if (made.status === 201) {
      expect(relay.mails).toHaveLength(1);
      const raw = await new MailComposer(relay.mails[0]).compile().build();
      const parsed = await simpleParser(raw);
      expect(parsed.to.value.map((x) => x.address)).toEqual([to]);
      expect(parsed.bcc).toBeUndefined();
      expect(parsed.cc).toBeUndefined();
      expect(parsed.from.value).toHaveLength(1);
      expect(parsed.from.value[0].address).toBe('crm@demo.example');
      expect(parsed.subject).not.toMatch(/[\r\n]/);
      const headers = raw.toString().split(/\r?\n\r?\n/)[0];
      expect([...headers.matchAll(/^([A-Za-z-]+):/gm)].map((m) => m[1].toLowerCase()).filter((h) => ['bcc', 'cc'].includes(h))).toEqual([]);
      expect(headers.match(/^Subject:/gim)).toHaveLength(1);
    } else {
      expect(made.status).toBe(422); // refused by validation: also fine
    }
  });

  it('an address with a display name, several addresses, or other tricks is refused before anything is sent; upper case and unicode are one plain address', async () => {
    const org = await newOrg('Addresses');
    platform.configured = true;
    const bad = ['a@b.com>, c@d.com', 'a@b.com, c@d.com', 'a@b.com;c@d.com', '"Ana" <a@b.com>', '<a@b.com>', 'a@b.com c@d.com', 'Ana <a@b.com>', 'a@b.com\u2028Bcc: x@y.com', ['a@b.com', 'c@d.com']];
    for (const to of bad) {
      expect(await sendAccountMail(org.user.tenantId, { to, ...sample })).toEqual({ delivered: false, via: null, reason: 'RECIPIENT_REJECTED' });
    }
    expect(platform.sent).toHaveLength(0);
    for (const to of ['Ana.Bee@Example.COM', 'ünï@exämple.com']) {
      expect(await sendAccountMail(org.user.tenantId, { to, ...sample })).toMatchObject({ delivered: true, via: 'platform' });
    }
    expect(platform.sent.map((m) => m.to)).toEqual(['Ana.Bee@Example.COM', 'ünï@exämple.com']);
    const raw = await new MailComposer(platform.sent[1]).compile().build();
    expect((await simpleParser(raw)).to.value).toHaveLength(1);
  });
});

describe('who may send an invitation, and to whom', () => {
  it('a partner login, a staff login without the permission, and another company cannot resend staff or partner invitations', async () => {
    const a = await newOrg('Perm A');
    const b = await newOrg('Perm B');
    await setOrgPlan(a, 'enterprise');
    await withRelay(a);
    const invited = ok(await api.post(`${V}/users`).set(a.auth).send({ name: 'Pending', email: mailbox('pending'), roleId: await roleId(a, 'sales_executive') }), 201).user;
    const seller = await addMember(a, 'sales_executive');
    const before = relay.mails.length;
    await User.updateOne({ _id: invited.id }, { $unset: { inviteMailTimes: 1, lastInviteMail: 1 } }).setOptions(X); // no minute wait in the way
    // A salesperson (no team.create): no.
    expect((await api.post(`${V}/users/${invited.id}/resend-invite`).set(seller.auth)).status).toBe(403);
    // Another company's Super Admin: the login is not found there.
    expect((await api.post(`${V}/users/${invited.id}/resend-invite`).set(b.auth)).status).toBe(404);
    // A partner login (vendor owner) of A: no.
    const v = ok(await api.post(`${V}/billing/vendors`).set(a.auth).send({ name: 'Acme', phone: `98400${String(++n).padStart(5, '0')}` }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(a.auth).send({ name: 'Ravi', email: mailbox('ravi') }), 201);
    const owner = { Authorization: `Bearer ${ok(await api.post(`${V}/auth/accept-invite`).send({ token: tokenOf(relay.mails.at(-1).text), password: 'Passw0rd!' })).accessToken}` };
    const mid = relay.mails.length;
    expect((await api.post(`${V}/users/${invited.id}/resend-invite`).set(owner)).status).toBe(403);
    expect((await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(owner)).status).toBe(403);
    expect((await api.get(`${V}/account-mail/status`).set(owner)).status).toBe(403);
    expect((await api.get(`${V}/portal/account-mail/status`).set(a.auth)).status).toBe(403);
    // Another company cannot resend A's vendor login either.
    expect((await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(b.auth)).status).toBe(404);
    expect(relay.mails).toHaveLength(mid);
    expect(before).toBeLessThan(mid);
    // An anonymous caller: no.
    expect((await api.post(`${V}/users/${invited.id}/resend-invite`)).status).toBe(401);
    expect((await api.get(`${V}/account-mail/status`)).status).toBe(401);
  });
});

describe('five presses at the same moment send one email', () => {
  it('a staff login and a vendor login: exactly one 200, the rest 429, one mail, one link', async () => {
    const org = await newOrg('Five at once');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const u = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Race', email: mailbox('race'), roleId: await roleId(org, 'sales_executive') }), 201).user;
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme', phone: `98400${String(++n).padStart(5, '0')}` }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vee', email: mailbox('vee') }), 201);
    for (const id of [u.id, add.login.id]) {
      const { inviteMailTimes = [] } = await User.findOne({ _id: id }).select('+inviteMailTimes').setOptions(X).lean();
      await User.updateOne({ _id: id }, { $set: { inviteMailTimes: inviteMailTimes.map((t) => new Date(new Date(t).getTime() - INVITE_MAIL_GAP_MS - 1000)) } }).setOptions(X);
    }
    const mails = relay.mails.length;
    const tokens = (id) => OneTimeToken.countDocuments({ userId: id, purpose: 'invite' }).setOptions(X);
    const t1 = await tokens(u.id);
    const t2 = await tokens(add.login.id);
    const staff = await Promise.all(Array.from({ length: 5 }, () => api.post(`${V}/users/${u.id}/resend-invite`).set(org.auth)));
    const vendor = await Promise.all(Array.from({ length: 5 }, () => api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(org.auth)));
    expect(staff.map((r) => r.status).sort()).toEqual([200, 429, 429, 429, 429]);
    expect(vendor.map((r) => r.status).sort()).toEqual([200, 429, 429, 429, 429]);
    expect(relay.mails).toHaveLength(mails + 2);
    expect(await tokens(u.id)).toBe(t1 + 1);
    expect(await tokens(add.login.id)).toBe(t2 + 1);
  });
});

describe('no mail channel: nothing was sent, so nothing is counted', () => {
  it('any number of presses with no channel do not use up the five a day or the minute; once the company connects its mail the next press sends', async () => {
    const org = await newOrg('No channel');
    await setOrgPlan(org, 'enterprise');
    const u = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Wait', email: mailbox('wait'), roleId: await roleId(org, 'sales_executive') }), 201);
    expect(u).toMatchObject({ emailDelivered: false, emailReason: 'NO_MAIL_CHANNEL' });
    for (let i = 0; i < 7; i += 1) {
      const r = ok(await api.post(`${V}/users/${u.user.id}/resend-invite`).set(org.auth)); // no 429, no wait
      expect(r.emailReason).toBe('NO_MAIL_CHANNEL');
    }
    expect((await User.findOne({ _id: u.user.id }).select('+inviteMailTimes').setOptions(X).lean()).inviteMailTimes || []).toHaveLength(0);
    await withRelay(org);
    const sent = ok(await api.post(`${V}/users/${u.user.id}/resend-invite`).set(org.auth));
    expect(sent).toMatchObject({ emailDelivered: true, emailVia: 'company' });
    expect(relay.mails).toHaveLength(1);
    // An email that did go out counts: the next press, at once, waits.
    const again = await api.post(`${V}/users/${u.user.id}/resend-invite`).set(org.auth);
    expect(again.status).toBe(429);
  });
});

describe('a partner that is switched off', () => {
  it('is not sent a new invitation, by the company or by anyone else', async () => {
    const org = await newOrg('Switched off');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme', phone: `98400${String(++n).padStart(5, '0')}` }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vee', email: mailbox('vee') }), 201);
    ok(await api.patch(`${V}/partners/vendor/${v.id}`).set(org.auth).send({ status: 'disabled' }));
    await User.updateOne({ _id: add.login.id }, { $unset: { inviteMailTimes: 1 } }).setOptions(X);
    const mails = relay.mails.length;
    const r = await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(org.auth);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/switched off/i);
    expect(relay.mails).toHaveLength(mails);
  });

  it('a login that is switched off is told so, not that it "already set its password"', async () => {
    const org = await newOrg('Login off');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme', phone: `98400${String(++n).padStart(5, '0')}` }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vee', email: mailbox('vee') }), 201);
    const u = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Off', email: mailbox('off'), roleId: await roleId(org, 'sales_executive') }), 201);
    ok(await api.patch(`${V}/partners/vendor/${v.id}/logins/${add.login.id}`).set(org.auth).send({ status: 'disabled' }));
    ok(await api.patch(`${V}/users/${u.user.id}`).set(org.auth).send({ status: 'disabled' }));
    await User.updateMany({ _id: { $in: [add.login.id, u.user.id] } }, { $unset: { inviteMailTimes: 1 } }).setOptions(X);
    const mails = relay.mails.length;
    const a = await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(org.auth);
    const b = await api.post(`${V}/users/${u.user.id}/resend-invite`).set(org.auth);
    expect([a.status, b.status]).toEqual([409, 409]);
    expect(a.body.error.message).toMatch(/switched off/);
    expect(b.body.error.message).toMatch(/switched off/);
    expect(relay.mails).toHaveLength(mails);
  });
});
