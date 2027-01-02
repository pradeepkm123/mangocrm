import fs from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import env from '../src/config/env.js';
import { logger } from '../src/utils/logger.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { User, Tenant, AuditLog, OneTimeToken } from '../src/models/index.js';
import { sendAccountMail, maskEmail, validAddress, claimInviteSlot, INVITE_MAIL_GAP_MS, INVITE_MAIL_PER_DAY } from '../src/services/account-mail.js';
import { inviteMail, resetMail, verifyMail, emailChangedNotice } from '../src/services/account-mail-text.js';

/**
 * Account email: an invitation, a password reset, an email check and a changed-address notice go to the person's OWN address
 * by the best channel that is really set up (the platform's SMTP, else the company's own mail relay), say the truth about it,
 * keep the last send on the login, limit the resends, and never put a link, a token or an address into a log or an audit row.
 *
 * The platform's mail is the real mailer over nodemailer's JSON transport (a message is written out and kept here); the
 * company's relay is the real relay code over a fake SMTP connection. Nothing reaches a mail server.
 */
const platform = vi.hoisted(() => ({ configured: false, fail: null, reject: false, sent: [] }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  const { default: nodemailer } = await import('nodemailer');
  const json = nodemailer.createTransport({ jsonTransport: true });
  const transport = {
    sendMail: async (m) => {
      if (platform.fail) throw platform.fail;
      const info = await json.sendMail(m);
      platform.sent.push({ raw: m, json: JSON.parse(info.message) });
      return { ...info, rejected: platform.reject ? [m.to] : [] };
    },
  };
  const live = real.createMailer(transport);
  const none = real.createMailer(null);
  return { ...real, mailConfigured: () => platform.configured, sendMail: (m) => (platform.configured ? live : none).sendMail(m) };
});

useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withPartners: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
let n = 0;
const mailbox = (name) => `${name}.${++n}.${Date.now()}@example.com`;
const tokenOf = (text) => new URL(/https?:\/\/\S+\/(?:accept-invite|reset-password|verify-email)\?token=\S+/.exec(text)[0]).searchParams.get('token');

// The company's relay: a fake SMTP connection that records what it is given. relay.mode: 'ok', 'reject' (the server refuses the address
// in its answer), 'envelope' (it refuses the address with an error, as nodemailer reports a refused RCPT TO) or 'down' (it cannot be reached).
const relay = { mails: [], mode: 'ok' };
let original;
beforeEach(async () => {
  relay.mails = []; relay.mode = 'ok';
  Object.assign(platform, { configured: false, fail: null, reject: false, sent: [] });
  const { factories } = await import('../src/modules/mail/transport.js');
  original = { ...factories };
  factories.smtp = async () => ({
    verify: async () => true,
    sendMail: async (mail) => {
      if (relay.mode === 'down') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      if (relay.mode === 'envelope') throw Object.assign(new Error('Can\'t send mail - all recipients were rejected'), { code: 'EENVELOPE', command: 'RCPT TO' });
      relay.mails.push(mail);
      return { messageId: `<m${relay.mails.length}@relay.test>`, accepted: relay.mode === 'reject' ? [] : [mail.to], rejected: relay.mode === 'reject' ? [mail.to] : [] };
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

async function withRelay(org, { from = 'crm@demo.example', enabled = true, password = 'relay-pass' } = {}) {
  const { setSetting, setSecret } = await import('../src/services/settings.service.js');
  const ctx = { tenantId: org.user.tenantId };
  await setSetting(ctx, 'mail.relay', { enabled, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay-user', fromEmail: from, fromName: 'Demo Services' });
  if (password) await setSecret(ctx, 'mail.relay', { password });
}
const sample = { subject: 'Hello', text: 'Open https://crm.example/accept-invite?token=TOKEN-TEXT', html: '<p>Open <a href="https://crm.example/accept-invite?token=TOKEN-HTML">here</a></p>' };

describe('the sender: which channel carries the message', () => {
  it('the platform only: delivered by the platform, to the right address, with the text and the html', async () => {
    const org = await newOrg('Platform only');
    platform.configured = true;
    const to = mailbox('ana');
    const r = await sendAccountMail(org.user.tenantId, { to, ...sample });
    expect(r).toEqual({ delivered: true, via: 'platform', reason: null });
    expect(platform.sent).toHaveLength(1);
    expect(platform.sent[0].json.to).toEqual([{ address: to, name: '' }]);
    expect(platform.sent[0].json.text).toContain('TOKEN-TEXT');
    expect(platform.sent[0].json.html).toContain('TOKEN-HTML');
    expect(relay.mails).toHaveLength(0);
  });

  it('the company relay only: delivered through the company, from its address, to the right address, with the text and the html', async () => {
    const org = await newOrg('Relay only');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const to = mailbox('ana');
    const r = await sendAccountMail(org.user.tenantId, { to, ...sample });
    expect(r).toEqual({ delivered: true, via: 'company', reason: null });
    expect(relay.mails).toHaveLength(1);
    expect(relay.mails[0].to).toBe(to);
    expect(relay.mails[0].from).toContain('crm@demo.example');
    expect(relay.mails[0].replyTo).toBe('crm@demo.example');
    expect(relay.mails[0].text).toContain('TOKEN-TEXT');
    expect(relay.mails[0].html).toContain('TOKEN-HTML');
    expect(platform.sent).toHaveLength(0);
  });

  it('both: the platform goes first and the relay is not used', async () => {
    const org = await newOrg('Both');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    platform.configured = true;
    const r = await sendAccountMail(org.user.tenantId, { to: mailbox('ana'), ...sample });
    expect(r).toMatchObject({ delivered: true, via: 'platform' });
    expect(platform.sent).toHaveLength(1);
    expect(relay.mails).toHaveLength(0);
  });

  it('the platform fails (it cannot be reached, or it refuses the address) and the relay delivers', async () => {
    const org = await newOrg('Fall through');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    platform.configured = true;
    platform.fail = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(await sendAccountMail(org.user.tenantId, { to: mailbox('ana'), ...sample })).toEqual({ delivered: true, via: 'company', reason: null });
    platform.fail = null; platform.reject = true;
    expect(await sendAccountMail(org.user.tenantId, { to: mailbox('bob'), ...sample })).toEqual({ delivered: true, via: 'company', reason: null });
    expect(relay.mails).toHaveLength(2);
  });

  it('neither is set up: not delivered, NO_MAIL_CHANNEL, and nothing is sent', async () => {
    const org = await newOrg('Neither');
    expect(await sendAccountMail(org.user.tenantId, { to: mailbox('ana'), ...sample })).toEqual({ delivered: false, via: null, reason: 'NO_MAIL_CHANNEL' });
    expect(platform.sent).toHaveLength(0);
    expect(relay.mails).toHaveLength(0);
  });

  it('the address is refused, or cannot be reached: RECIPIENT_REJECTED or SEND_FAILED, never delivered', async () => {
    const org = await newOrg('Refused');
    await setOrgPlan(org, 'enterprise');
    const t = org.user.tenantId;
    // The platform refuses the address.
    platform.configured = true; platform.reject = true;
    expect(await sendAccountMail(t, { to: mailbox('ana'), ...sample })).toEqual({ delivered: false, via: null, reason: 'RECIPIENT_REJECTED' });
    // The platform cannot be reached.
    platform.reject = false; platform.fail = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(await sendAccountMail(t, { to: mailbox('ana'), ...sample })).toEqual({ delivered: false, via: null, reason: 'SEND_FAILED' });
    // The platform is down and the relay refuses the address (in its answer, or as a refused RCPT TO).
    await withRelay(org);
    relay.mode = 'reject';
    expect(await sendAccountMail(t, { to: mailbox('ana'), ...sample })).toMatchObject({ delivered: false, reason: 'RECIPIENT_REJECTED' });
    relay.mode = 'envelope';
    expect(await sendAccountMail(t, { to: mailbox('ana'), ...sample })).toMatchObject({ delivered: false, reason: 'RECIPIENT_REJECTED' });
    // Everything is down.
    relay.mode = 'down';
    expect(await sendAccountMail(t, { to: mailbox('ana'), ...sample })).toEqual({ delivered: false, via: null, reason: 'SEND_FAILED' });
  });

  it('an address that is not an address is refused before anything is sent', async () => {
    const org = await newOrg('Bad address');
    platform.configured = true;
    for (const to of ['', 'no-at-sign', 'a@b', 'a b@example.com', 'a@example.com\r\nBcc: x@example.com', 'a@@example.com', undefined, null, 42]) {
      expect(await sendAccountMail(org.user.tenantId, { to, ...sample })).toEqual({ delivered: false, via: null, reason: 'RECIPIENT_REJECTED' });
    }
    expect(platform.sent).toHaveLength(0);
    expect(validAddress('ana@example.com')).toBe(true);
    expect(validAddress('ana.b+tag@mail.example.co.in')).toBe(true);
  });

  it('the relay of ANOTHER company is never used', async () => {
    const a = await newOrg('Company A');
    const b = await newOrg('Company B');
    await setOrgPlan(a, 'enterprise'); await setOrgPlan(b, 'enterprise');
    await withRelay(a, { from: 'a-relay@demo.example' });
    // B has no relay: its mail is not carried by A's, also when the call is made while A's request is the one running.
    expect(await sendAccountMail(b.user.tenantId, { to: mailbox('ana'), ...sample })).toMatchObject({ delivered: false, reason: 'NO_MAIL_CHANNEL' });
    const inA = await tenantStore.run({ tenantId: a.user.tenantId }, () => sendAccountMail(b.user.tenantId, { to: mailbox('ana'), ...sample }));
    expect(inA).toMatchObject({ delivered: false, reason: 'NO_MAIL_CHANNEL' });
    expect(relay.mails).toHaveLength(0);
    // A user of B invited through the API does not use A's relay either.
    const inv = ok(await api.post(`${V}/users`).set(b.auth).send({ name: 'Bee', email: mailbox('bee'), roleId: await roleId(b, 'sales_executive') }), 201);
    expect(inv.emailReason).toBe('NO_MAIL_CHANNEL');
    expect(relay.mails).toHaveLength(0);
    // And A's own mail still goes through A's relay, from A's address.
    expect(await sendAccountMail(a.user.tenantId, { to: mailbox('ana'), ...sample })).toMatchObject({ delivered: true, via: 'company' });
    expect(relay.mails[0].from).toContain('a-relay@demo.example');
  });

  it('a relay that is off, has no password, or whose plan has no Mail is not ready', async () => {
    const off = await newOrg('Relay off');
    await setOrgPlan(off, 'enterprise');
    await withRelay(off, { enabled: false });
    expect(await sendAccountMail(off.user.tenantId, { to: mailbox('ana'), ...sample })).toMatchObject({ reason: 'NO_MAIL_CHANNEL' });
    const bare = await newOrg('Relay no password');
    await setOrgPlan(bare, 'enterprise');
    await withRelay(bare, { password: null });
    expect(await sendAccountMail(bare.user.tenantId, { to: mailbox('ana'), ...sample })).toMatchObject({ reason: 'NO_MAIL_CHANNEL' });
    const free = await newOrg('Relay free plan');
    await withRelay(free);
    expect(await sendAccountMail(free.user.tenantId, { to: mailbox('ana'), ...sample })).toMatchObject({ delivered: true, via: 'company' }); // the trial includes Mail
    await setOrgPlan(free, 'free'); // the free plan does not: there is no Mail page, so the relay is not used
    expect(await sendAccountMail(free.user.tenantId, { to: mailbox('ana'), ...sample })).toMatchObject({ delivered: false, reason: 'NO_MAIL_CHANNEL' });
    expect(relay.mails).toHaveLength(1);
  });
});

const roleId = async (org, key) => ok(await api.get(`${V}/roles`).set(org.auth)).roles.find((r) => r.key === key).id;
const vendorOf = async (org, name = 'Acme Supplies') => ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: `98400${String(++n).padStart(5, '0')}` }), 201);
const stored = (id) => User.findOne({ _id: id }).select('+inviteMailTimes').setOptions(X).lean();
/** Moves the moments of a login's invitation emails back in time, as if they had been sent that much earlier. */
const backdate = async (id, ms) => {
  const { inviteMailTimes = [] } = await stored(id);
  await User.updateOne({ _id: id }, { $set: { inviteMailTimes: inviteMailTimes.map((t) => new Date(new Date(t).getTime() - ms)) } }).setOptions(X);
};

describe('the invitation email', () => {
  it('a portal login gets a proper message: company in the subject, one button, the link in plain text, how long, once, ignore-if-unexpected', async () => {
    const org = await newOrg('Bright Traders');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const v = await vendorOf(org);
    const to = mailbox('ravi');
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Ravi Shankar', email: to }), 201);
    expect(add).toMatchObject({ emailDelivered: true, emailVia: 'company', emailReason: null });
    expect(add.devInviteLink).toBeUndefined();
    expect(relay.mails).toHaveLength(1);
    const m = relay.mails[0];
    expect(m.to).toBe(to);
    expect(m.subject).toMatch(/^Set your password for Bright Traders \d* ?partner portal$/);
    expect(m.attachments).toBeUndefined();
    const token = tokenOf(m.text);
    // The plain text: greeting, who it is for, what they can see, the link on a line of its own, how long, once, ignore.
    expect(m.text).toContain('Hello Ravi Shankar,');
    expect(m.text).toContain('orders, bills, payments and statement');
    expect(m.text).toContain('This login is for Ravi Shankar');
    expect(m.text).toMatch(new RegExp(`^${env.APP_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/accept-invite\\?token=${token}$`, 'm'));
    expect(m.text).toMatch(/works once and for 72 hours/);
    expect(m.text).toMatch(/If you were not expecting this, ignore this email/);
    // The html: one button that carries the link, the link again as text, nothing that loads from elsewhere, no password.
    expect(m.html).toContain(`href="${env.APP_URL}/accept-invite?token=${token}"`);
    expect(m.html.match(/<a /g)).toHaveLength(1);
    expect(m.html).not.toMatch(/<img|<script|<iframe|<link|url\(|tracking|pixel/i);
    expect(m.html).toContain('72 hours');
    expect(m.text + m.html).not.toMatch(/Passw0rd|temporary password|your password is/i);
    // The link works once.
    expect((await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).status).toBe(200);
    expect((await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).status).toBe(400);
  });

  it('a staff login gets the staff wording, and a reset says 1 hour', async () => {
    const org = await newOrg('Staff Works');
    platform.configured = true;
    const to = mailbox('ivy');
    const inv = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Ivy Invite', email: to, roleId: await roleId(org, 'sales_executive') }), 201);
    expect(inv).toMatchObject({ emailDelivered: true, emailVia: 'platform', emailReason: null });
    const { json } = platform.sent[0];
    expect(json.subject).toMatch(/^Set your password for Staff Works \d+$/);
    expect(json.text).not.toContain('partner portal');
    expect(json.text).toContain('72 hours');
    expect((await api.post(`${V}/auth/forgot-password`).send({ email: to })).status).toBe(200);
    const reset = platform.sent[1].json;
    expect(reset.subject).toMatch(/^Reset your password for Staff Works/);
    expect(reset.text).toMatch(/works once and for 1 hour\./);
    expect(reset.text).toContain('/reset-password?token=');
    expect(reset.html).toContain('1 hour');
    expect(reset.html).toContain('href="');
  });

  it('every inserted value is escaped in the html (a company named with a script tag)', async () => {
    const org = await newOrg('Evil');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { name: '<script>alert(1)</script> & "Sons"' } });
    platform.configured = true;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: '<img src=x onerror=alert(2)>', email: mailbox('evil'), roleId: await roleId(org, 'sales_executive') }), 201);
    const { json } = platform.sent[0];
    expect(json.html).not.toContain('<script>');
    expect(json.html).not.toContain('<img');
    expect(json.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Sons&quot;');
    expect(json.html).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(json.subject).not.toMatch(/[\r\n]/);
    // The templates alone: the same.
    const m = inviteMail({ company: 'A<b>', name: '"x"', email: 'a@b.co', link: 'https://x.example/a?t=1&u="2"', portal: true, partnerName: '<i>P</i>' });
    expect(m.html).not.toMatch(/<b>|<i>|"2"/);
    for (const f of [resetMail, verifyMail]) expect(f({ company: '<x>', name: '<y>', email: '<z>@b.co', link: 'https://x.example/?a=1&b=2' }).html).not.toMatch(/<x>|<y>|<z>/);
    expect(emailChangedNotice({ company: '<x>', name: '<y>', newEmail: '<z>@b.co' }).html).not.toMatch(/<x>|<y>|<z>/);
  });

  it('the reply says what happened, with the address masked and never the link in production', async () => {
    const org = await newOrg('Reply');
    const roles = await roleId(org, 'sales_executive');
    const to = mailbox('reply');
    // Outside production, a send that did not deliver hands back the link (as before), with the reason.
    const dev = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Dev One', email: to, roleId: roles }), 201);
    expect(dev).toMatchObject({ emailDelivered: false, emailVia: null, emailReason: 'NO_MAIL_CHANNEL', emailTo: maskEmail(to) });
    expect(dev.emailTo).toMatch(/^r\*\*\*@example\.com$/);
    expect(dev.devInviteLink).toContain('/accept-invite?token=');
    // In production the link is never in the reply.
    env.isProd = true;
    const prod = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Prod One', email: mailbox('prod'), roleId: roles }), 201);
    expect(prod).toMatchObject({ emailDelivered: false, emailVia: null, emailReason: 'NO_MAIL_CHANNEL' });
    expect(prod.devInviteLink).toBeUndefined();
    expect(JSON.stringify(prod)).not.toMatch(/accept-invite|token=/);
    // Delivered in production: no link either (it is in the email only).
    platform.configured = true;
    const sent = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Prod Two', email: mailbox('prod'), roleId: roles }), 201);
    expect(sent).toMatchObject({ emailDelivered: true, emailVia: 'platform' });
    expect(JSON.stringify(sent)).not.toMatch(/accept-invite|token=/);
    expect(maskEmail('a@x.com')).toBe('a***@x.com');
    expect(maskEmail('nobody')).toBeNull();
  });

  it('the reply fields are on the partner routes too: the vendor sheet, the network sheet, and the portal team', async () => {
    const org = await newOrg('Fields');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const v = await vendorOf(org);
    const a = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vee', email: mailbox('vee') }), 201);
    expect(a).toMatchObject({ emailDelivered: true, emailVia: 'company', emailReason: null });
    expect(a.emailTo).toMatch(/^v\*\*\*@example\.com$/);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Ravi Stores', phone: '9840088111', company: 'Ravi Stores' }), 201);
    const d = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    const b = ok(await api.post(`${V}/partners/network/${d.id}/logins`).set(org.auth).send({ name: 'Dee', email: mailbox('dee') }), 201);
    expect(b).toMatchObject({ emailDelivered: true, emailVia: 'company' });
    // A relay that cannot be reached: the reply says so, with the same fields.
    relay.mode = 'down';
    const e = mailbox('boss');
    const boss = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Boss', email: e }), 201);
    expect(boss).toMatchObject({ emailDelivered: false, emailReason: 'SEND_FAILED' });
  });
});

describe('the last send is kept and shown', () => {
  it('is set after each attempt, returned on the staff list, the partner sheets and the portal team, and cleared when the password is set', async () => {
    const org = await newOrg('Last send');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const v = await vendorOf(org);
    const staffEmail = mailbox('staff');
    const staff = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Staffer', email: staffEmail, roleId: await roleId(org, 'sales_executive') }), 201);
    expect(staff.user.lastInviteMail).toMatchObject({ delivered: true, via: 'company' });
    const list = ok(await api.get(`${V}/users`).set(org.auth));
    const mine = list.find((u) => u.id === staff.user.id);
    expect(mine.lastInviteMail).toMatchObject({ delivered: true, via: 'company' });
    expect(mine.lastInviteMail.at).toBeTruthy();
    expect(JSON.stringify(list)).not.toMatch(/inviteMailTimes/);

    const vendorLogin = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vee', email: mailbox('vee') }), 201);
    expect(vendorLogin.login.lastInviteMail).toMatchObject({ delivered: true, via: 'company', reason: null });
    const sheet = ok(await api.get(`${V}/partners/vendor/${v.id}`).set(org.auth));
    expect(sheet.logins.find((l) => l.id === vendorLogin.login.id).lastInviteMail).toMatchObject({ delivered: true, via: 'company' });

    // A send that did not go out is kept as such, with its reason.
    relay.mode = 'down';
    const bad = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Bad', email: mailbox('bad') }), 201);
    expect(bad.login.lastInviteMail).toMatchObject({ delivered: false, via: null, reason: 'SEND_FAILED' });
    const sheet2 = ok(await api.get(`${V}/partners/vendor/${v.id}`).set(org.auth));
    expect(sheet2.logins.find((l) => l.id === bad.login.id).lastInviteMail).toMatchObject({ delivered: false, reason: 'SEND_FAILED' });
    expect(JSON.stringify(sheet2)).not.toMatch(/token=|accept-invite/);
    relay.mode = 'ok';

    // The network sheet and the portal team.
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Ravi Stores', phone: '9840088222', company: 'Ravi Stores' }), 201);
    const d = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    const dl = ok(await api.post(`${V}/partners/network/${d.id}/logins`).set(org.auth).send({ name: 'Dee', email: mailbox('dee') }), 201);
    expect(ok(await api.get(`${V}/partners/network/${d.id}`).set(org.auth)).logins.find((l) => l.id === dl.login.id).lastInviteMail).toMatchObject({ delivered: true, via: 'company' });
    const tokenV = tokenOf(relay.mails.find((m) => m.to === vendorLogin.login.email).text);
    const owner = bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: tokenV, password: 'Passw0rd!' })).accessToken);
    const team = ok(await api.get(`${V}/portal/team`).set(owner));
    const adminRole = team.roles.find((r) => r.admin);
    const hire = ok(await api.post(`${V}/portal/team`).set(owner).send({ name: 'Hire', email: mailbox('hire'), roleId: adminRole.id }), 201);
    expect(hire).toMatchObject({ emailDelivered: true, emailVia: 'company' });
    const team2 = ok(await api.get(`${V}/portal/team`).set(owner));
    expect(team2.members.find((m) => m.email === hire.login.email).lastInviteMail).toMatchObject({ delivered: true, via: 'company' });
    expect(team2.members.find((m) => m.you).lastInviteMail).toBeNull(); // accepted: cleared

    // Accepting clears it everywhere, and the resend count with it.
    const token = tokenOf(relay.mails.find((m) => m.to === staffEmail).text);
    expect((await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).status).toBe(200);
    const after = ok(await api.get(`${V}/users`).set(org.auth)).find((u) => u.id === staff.user.id);
    expect(after.lastInviteMail?.at).toBeUndefined();
    const row = await stored(staff.user.id);
    expect(row.lastInviteMail).toBeUndefined();
    expect(row.inviteMailTimes).toBeUndefined();
    // Usernames & passwords (Super Admin): the same record, and null once accepted.
    expect(ok(await api.get(`${V}/users/logins`).set(org.auth)).find((u) => u.id === staff.user.id).lastInviteMail).toBeNull();
  });
});

describe('resending is limited', () => {
  it('one invitation email a minute: a second press answers 429 in plain words, makes no link and sends nothing', async () => {
    const org = await newOrg('Throttle minute');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const v = await vendorOf(org);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Ravi', email: mailbox('ravi') }), 201);
    const tokens = () => OneTimeToken.countDocuments({ userId: add.login.id, purpose: 'invite' }).setOptions(X);
    expect(await tokens()).toBe(1);
    const fast = await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(org.auth);
    expect(fast.status).toBe(429);
    expect(fast.body.error.message).toBe('An invitation was sent a moment ago. Wait a minute and try again');
    expect(relay.mails).toHaveLength(1);
    expect(await tokens()).toBe(1);
    // A minute later it goes.
    await backdate(add.login.id, INVITE_MAIL_GAP_MS + 1000);
    const again = ok(await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(org.auth));
    expect(again).toMatchObject({ emailDelivered: true, emailVia: 'company' });
    expect(relay.mails).toHaveLength(2);
    expect(tokenOf(relay.mails[1].text)).not.toBe(tokenOf(relay.mails[0].text));
  });

  it('five in 24 hours: the sixth answers 429, and a day later it goes again', async () => {
    const org = await newOrg('Throttle day');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org); // the limit counts emails that went to a mail server: with no mail channel nothing is sent and nothing is counted
    const id = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Day One', email: mailbox('day'), roleId: await roleId(org, 'sales_executive') }), 201).user.id; // email 1
    for (let i = 2; i <= INVITE_MAIL_PER_DAY; i += 1) {
      await backdate(id, INVITE_MAIL_GAP_MS + 1000);
      ok(await api.post(`${V}/users/${id}/resend-invite`).set(org.auth)); // emails 2 to 5
    }
    await backdate(id, INVITE_MAIL_GAP_MS + 1000);
    const sixth = await api.post(`${V}/users/${id}/resend-invite`).set(org.auth);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.message).toMatch(/5 invitation emails have already been sent to this person in the last 24 hours/);
    expect((await stored(id)).inviteMailTimes).toHaveLength(INVITE_MAIL_PER_DAY);
    await backdate(id, 24 * 3600_000);
    ok(await api.post(`${V}/users/${id}/resend-invite`).set(org.auth));
  });

  it('two presses at the same moment send one email', async () => {
    const org = await newOrg('Throttle race');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const id = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Race', email: mailbox('race'), roleId: await roleId(org, 'sales_executive') }), 201).user.id;
    await backdate(id, INVITE_MAIL_GAP_MS + 1000);
    const [x, y] = await Promise.all([api.post(`${V}/users/${id}/resend-invite`).set(org.auth), api.post(`${V}/users/${id}/resend-invite`).set(org.auth)]);
    expect([x.status, y.status].sort()).toEqual([200, 429]);
    expect((await stored(id)).inviteMailTimes).toHaveLength(2);
  });

  it('someone who already set their password answers a plain 409', async () => {
    const org = await newOrg('Throttle joined');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const inv = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Joined', email: mailbox('joined'), roleId: await roleId(org, 'sales_executive') }), 201);
    expect((await api.post(`${V}/auth/accept-invite`).send({ token: tokenOf(relay.mails[0].text), password: 'Passw0rd!' })).status).toBe(200);
    const r = await api.post(`${V}/users/${inv.user.id}/resend-invite`).set(org.auth);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe('This person has already set their password');
    const v = await vendorOf(org);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Ravi', email: mailbox('ravi') }), 201);
    expect((await api.post(`${V}/auth/accept-invite`).send({ token: tokenOf(relay.mails.at(-1).text), password: 'Passw0rd!' })).status).toBe(200);
    expect((await api.post(`${V}/partners/vendor/${v.id}/logins/${add.login.id}/invite`).set(org.auth)).status).toBe(409);
  });

  it('claimInviteSlot alone: a minute and a day, as named constants', async () => {
    expect(INVITE_MAIL_GAP_MS).toBe(60_000);
    expect(INVITE_MAIL_PER_DAY).toBe(5);
    const org = await newOrg('Slot');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const id = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Slot', email: mailbox('slot'), roleId: await roleId(org, 'sales_executive') }), 201).user.id;
    const user = await User.findOne({ _id: id }).setOptions(X);
    await expect(claimInviteSlot(user)).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });
});

describe('the other account emails go through the same sender', () => {
  it('password reset, email check and a changed address reach the right addresses, by the channel that is set up', async () => {
    const org = await newOrg('Other mails');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const email = mailbox('owner');
    const { User: U } = await import('../src/models/index.js');
    await U.updateOne({ _id: org.user.id }, { $set: { email } }).setOptions(X);

    // Reset: the company's relay carries it; the reply is the same for a known and an unknown address.
    const known = ok(await api.post(`${V}/auth/forgot-password`).send({ email }));
    const unknown = ok(await api.post(`${V}/auth/forgot-password`).send({ email: mailbox('nobody') }));
    expect(known.message).toBe(unknown.message);
    expect(Object.keys(unknown).sort()).toEqual(['message']);
    expect(Object.keys(known).sort()).toEqual(['message']);
    expect(relay.mails).toHaveLength(1);
    expect(relay.mails[0].to).toBe(email);
    expect(relay.mails[0].subject).toMatch(/^Reset your password for Other mails/);
    expect(relay.mails[0].text).toContain('/reset-password?token=');

    // Without any channel it still answers the same, and outside production hands back the dev link as before.
    const lone = await newOrg('Lone');
    const loneMail = mailbox('lone');
    await U.updateOne({ _id: lone.user.id }, { $set: { email: loneMail } }).setOptions(X);
    const devForgot = ok(await api.post(`${V}/auth/forgot-password`).send({ email: loneMail }));
    expect(devForgot.devResetLink).toContain('/reset-password?token=');
    env.isProd = true;
    const prodForgot = ok(await api.post(`${V}/auth/forgot-password`).send({ email: loneMail }));
    expect(Object.keys(prodForgot)).toEqual(['message']);
    env.isProd = false;

    // Resend the email check.
    const rv = ok(await api.post(`${V}/auth/resend-verification`).set(org.auth));
    expect(rv).toMatchObject({ emailDelivered: true, emailVia: 'company' });
    expect(rv.emailTo).toBe(maskEmail(email));
    expect(relay.mails.at(-1).subject).toMatch(/^Verify your email for Other mails/);
    expect(relay.mails.at(-1).text).toContain('/verify-email?token=');

    // A changed login email: the new address gets the link, the old address gets a notice with no link.
    const next = mailbox('changed');
    const ch = ok(await api.patch(`${V}/users/me`).set(org.auth).send({ email: next, currentPassword: 'Passw0rd!' }));
    expect(ch.emailChange).toMatchObject({ emailDelivered: true, emailVia: 'company', emailReason: null, emailTo: maskEmail(next) });
    const toNew = relay.mails.find((m) => m.to === next);
    const toOld = relay.mails.filter((m) => m.to === email).at(-1);
    expect(toNew.subject).toMatch(/^Verify your new email for Other mails/);
    expect(toNew.text).toContain('/verify-email?token=');
    expect(toOld.subject).toMatch(/^Your login email for Other mails \d+ was changed/);
    expect(toOld.text).not.toMatch(/token=|https?:\/\//);
    expect(toOld.text).toContain(next);
  });

  it('a new organization gets its email check through the same sender', async () => {
    platform.configured = true;
    const email = mailbox('founder');
    const res = await api.post(`${V}/auth/register`).send({ organization: 'Fresh Co', name: 'Founder', email, password: 'Passw0rd!' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ emailDelivered: true, emailVia: 'platform', emailReason: null });
    expect(res.body.data.devVerifyLink).toBeUndefined();
    expect(platform.sent[0].json.subject).toBe('Verify your email for Fresh Co');
  });

  it('no account email is sent any other way: the flows import the sender, not the mailer', () => {
    const read = (p) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
    for (const f of ['services/auth.service.js', 'services/team.service.js', 'modules/partners/service.js', 'modules/partners/staff.js', 'modules/partners/dealers.js', 'modules/partners/network.js', 'controllers/auth.controller.js']) {
      const src = read(f);
      expect(src, `${f} must not import the mailer`).not.toMatch(/utils\/mailer/);
      expect(src, `${f} must not call sendMail`).not.toMatch(/\bsendMail\s*\(/);
    }
    expect(read('services/auth.service.js')).toMatch(/sendAccountMail/);
  });
});

describe('what is never logged or audited', () => {
  it('no link, token or address in a log line or an audit row, whichever way the send went', async () => {
    const spies = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((l) => vi.spyOn(logger, l));
    const seen = () => JSON.stringify(spies.flatMap((s) => s.mock.calls), (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack, code: v.code } : v));
    const org = await newOrg('Quiet logs');
    await setOrgPlan(org, 'enterprise');
    const roles = await roleId(org, 'sales_executive');
    const tokens = [];
    const emails = [];
    const invite = async (name) => {
      const email = mailbox(name);
      emails.push(email);
      return ok(await api.post(`${V}/users`).set(org.auth).send({ name: `Quiet ${name}`, email, roleId: roles }), 201);
    };
    // 1. No channel at all (the dev link comes back; keep it to look for it).
    tokens.push(new URL((await invite('none')).devInviteLink).searchParams.get('token'));
    // 2. The platform fails with an error that carries the message text.
    platform.configured = true;
    platform.fail = Object.assign(new Error('550 5.7.1 refused: https://crm.example/accept-invite?token=LEAKY-TOKEN'), { code: 'EAUTH' });
    tokens.push(new URL((await invite('failed')).devInviteLink).searchParams.get('token'));
    // 3. Refused address on the platform.
    platform.fail = null; platform.reject = true;
    tokens.push(new URL((await invite('refused')).devInviteLink).searchParams.get('token'));
    // 4. Delivered: the token is only in the mail.
    platform.reject = false;
    await invite('delivered');
    tokens.push(tokenOf(platform.sent.at(-1).json.text));
    // 5. A relay that cannot be reached.
    platform.configured = false;
    await withRelay(org); relay.mode = 'down';
    tokens.push(new URL((await invite('relaydown')).devInviteLink).searchParams.get('token'));
    // 6. Production, no channel.
    relay.mode = 'ok';
    await withRelay(org, { enabled: false });
    env.isProd = true;
    await invite('prod');

    const logged = seen();
    const rows = JSON.stringify(await AuditLog.find({ tenantId: org.user.tenantId }).lean());
    for (const t of [...tokens, 'LEAKY-TOKEN']) {
      expect(logged).not.toContain(t);
      expect(rows).not.toContain(t);
    }
    for (const text of [logged, rows]) {
      expect(text).not.toMatch(/accept-invite/);
      expect(text).not.toMatch(/reset-password|verify-email/);
    }
    // Not the invited addresses in the mail log lines or the invitation audit rows either (the logs hold the domain only).
    const inviteRows = JSON.stringify((await AuditLog.find({ tenantId: org.user.tenantId, action: 'auth.invite_mail' }).lean()));
    for (const e of emails) {
      expect(logged).not.toContain(e);
      expect(inviteRows).not.toContain(e);
    }
    expect(logged).toMatch(/NO_MAIL_CHANNEL/);
    expect(logged).toContain('example.com');
  });

  it('each invitation attempt writes an audit row: who pressed, which login, delivered or not, by what, why not', async () => {
    const org = await newOrg('Audited');
    await setOrgPlan(org, 'enterprise');
    await withRelay(org);
    const inv = ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Audit Me', email: mailbox('audit'), roleId: await roleId(org, 'sales_executive') }), 201);
    relay.mode = 'down';
    await backdate(inv.user.id, INVITE_MAIL_GAP_MS + 1000);
    ok(await api.post(`${V}/users/${inv.user.id}/resend-invite`).set(org.auth));
    const rows = await AuditLog.find({ tenantId: org.user.tenantId, action: 'auth.invite_mail', entityId: inv.user.id }).sort({ createdAt: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ entity: 'User', userName: org.user.name, changes: { delivered: true, via: 'company', reason: null } });
    expect(String(rows[0].userId)).toBe(org.user.id);
    expect(rows[1].changes).toEqual({ delivered: false, via: null, reason: 'SEND_FAILED' });
    expect(rows[1].summary).toBe('Invitation email for Audit Me: not delivered (SEND_FAILED)');
    expect(JSON.stringify(rows)).not.toMatch(/@example\.com|token=|https?:/);
  });
});

describe('the words', () => {
  it('every message has a plain text and an html, one button, the link as text, and no picture or attachment', () => {
    const link = 'https://crm.example/x?token=abc';
    for (const m of [
      inviteMail({ company: 'Co', name: 'Ana', email: 'ana@example.com', link }),
      inviteMail({ company: 'Co', name: 'Ana', email: 'ana@example.com', link, portal: true, partnerName: 'Ravi Stores' }),
      resetMail({ company: 'Co', name: 'Ana', email: 'ana@example.com', link }),
      verifyMail({ company: 'Co', name: 'Ana', email: 'ana@example.com', link }),
      verifyMail({ company: 'Co', name: 'Ana', email: 'ana@example.com', link, changed: true }),
    ]) {
      expect(m.subject).toContain('Co');
      expect(m.text).toContain(link);
      expect(m.html).toContain(`href="${link}"`);
      expect(m.html.match(/<a /g)).toHaveLength(1);
      expect(m.html.split(link).length - 1).toBe(2); // the button and the plain link under it
      expect(m.html).not.toMatch(/<img|<script/i);
      expect(m.text).toMatch(/works once/);
      expect(Object.keys(m).sort()).toEqual(['html', 'subject', 'text']);
    }
    expect(inviteMail({ company: 'Co', name: 'Ana', link, portal: true, partnerName: 'Ravi Stores' }).text).toContain('for Ravi Stores');
    expect(emailChangedNotice({ company: 'Co', name: 'Ana', newEmail: 'new@example.com' }).text).not.toMatch(/https?:/);
  });
});
