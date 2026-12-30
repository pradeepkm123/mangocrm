import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import env from '../../config/env.js';
import { Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { safeEqual } from '../../utils/crypto.js';
import { sendMail, mailConfigured } from '../../utils/mailer.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { channelStatus, send } from '../outreach/channels.js';
import { relayStatus, sendAsOrganisation } from '../mail/service.js';
import { normalizePhone, loadSettings as waSettings } from '../whatsapp/config.js';
import { EndCustomer, CustomerCode } from './model.js';

/**
 * Signing in to the customer pages: a one-time code to a phone (by the company's SMS gateway) or an
 * email (by the company's mail relay, else the platform's mail), never through a channel that is not
 * set up, and never reported as sent unless the provider took it. The code is kept as a hash, works
 * once, for 10 minutes and 5 tries; a person gets one a minute and 5 an hour. The token it gives is
 * signed with its own key, so it is never taken as a staff or partner session, and the other way round.
 */
const CODE_MS = 10 * 60_000;
const GAP_MS = 60_000;
const PER_HOUR = 5;
const TRIES = 5;
const TOKEN_TTL = '30d';
const AUDIENCE = 'end-customer';
const SETTINGS = 'mypages';
export const DEFAULTS = { enabled: false, smsTemplateId: '' };

const tokenKey = () => crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update('mangoflo:end-customer-pages').digest();
const hashOf = (tenantId, to, code) => crypto.createHmac('sha256', tokenKey()).update(`${tenantId}:${to}:${code}`).digest('hex');

export const loadPageSettings = async (ctx) => ({ ...DEFAULTS, ...(await getSetting(ctx, SETTINGS, DEFAULTS)) });

/** Staff (settings.manage): the pages on or off, and the DLT template of the SMS code. */
export async function savePageSettings(ctx, input) {
  const before = await loadPageSettings(ctx);
  const next = { ...before, ...input };
  await setSetting(ctx, SETTINGS, next, { merge: false });
  if (before.enabled !== next.enabled) await audit(ctx, 'settings.customer_pages', { summary: `Customer pages switched ${next.enabled ? 'on' : 'off'}` });
  return next;
}

/** The company behind /my/:slug, if its pages are open. */
export async function companyOf(slug) {
  const t = await Tenant.findOne({ slug: String(slug || '').toLowerCase().trim() }).select('name slug status settings.phone settings.email').lean();
  if (!t || t.status !== 'active') throw ApiError.notFound('No such company');
  const ctx = { tenantId: t._id };
  const s = await tenantStore.run({ tenantId: t._id }, () => loadPageSettings(ctx));
  if (!s.enabled) throw ApiError.notFound('This company’s customer pages are not open');
  return { tenant: t, settings: s };
}

/** Which ways of getting a code work now: SMS through the gateway, email through a relay or the platform mail. */
export async function codeChannels(ctx) {
  const [status, relay] = await Promise.all([channelStatus(ctx), relayStatus(ctx)]);
  return { sms: Boolean(status.sms.ready), email: Boolean(relay.ready || mailConfigured()) };
}

/** A phone or an email, as the code goes to it and as records are found by it. */
export async function addressOf(ctx, raw) {
  const s = String(raw || '').trim();
  if (s.includes('@')) {
    const email = s.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) throw ApiError.badRequest('Enter a valid email address');
    return { channel: 'email', to: email };
  }
  const cc = (await waSettings(ctx)).defaultCountryCode || '91';
  const phone = normalizePhone(s, cc);
  if (!phone) throw ApiError.badRequest('Enter a valid mobile number or email address');
  return { channel: 'sms', to: phone };
}

const ctxFor = (tenant, req) => ({ tenantId: tenant._id, tenantName: tenant.name, userId: null, userName: 'Customer pages', permissions: new Set(), ip: req?.ip });

/** Sends a sign-in code, if the way asked for is set up. */
export async function requestCode(slug, { to: raw }, req) {
  const { tenant, settings } = await companyOf(slug);
  return tenantStore.run({ tenantId: tenant._id }, async () => {
    const ctx = ctxFor(tenant, req);
    const { channel, to } = await addressOf(ctx, raw);
    const ways = await codeChannels(ctx);
    if (!ways[channel]) {
      throw new ApiError(409, 'CHANNEL_NOT_READY', channel === 'sms'
        ? `${tenant.name} cannot send codes by SMS yet.${ways.email ? ' Use your email address instead.' : ''}`
        : `${tenant.name} cannot send codes by email yet.${ways.sms ? ' Use your mobile number instead.' : ''}`);
    }
    const now = Date.now();
    const recent = await CustomerCode.find({ tenantId: tenant._id, to, createdAt: { $gte: new Date(now - 3600_000) } }).sort({ createdAt: -1 }).select('createdAt').lean();
    if (recent[0] && now - recent[0].createdAt < GAP_MS) throw new ApiError(429, 'RATE_LIMITED', 'A code was just sent. Wait a minute before asking for another.');
    if (recent.length >= PER_HOUR) throw new ApiError(429, 'RATE_LIMITED', 'Too many codes asked for. Try again in an hour.');

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const row = await CustomerCode.create({ tenantId: tenant._id, to, channel, codeHash: hashOf(tenant._id, to, code), expiresAt: new Date(now + CODE_MS), purgeAt: new Date(now + 86_400_000), ip: req?.ip });
    const text = `${code} is your ${tenant.name} sign-in code. It works for 10 minutes. Do not share it with anyone.`;
    let out;
    if (channel === 'sms') out = await send.sms(ctx, { to, text, templateId: settings.smsTemplateId || undefined });
    else if ((await relayStatus(ctx)).ready) out = await sendAsOrganisation(ctx, { to, subject: `${code} is your sign-in code`, text, fromName: tenant.name });
    else {
      const m = await sendMail({ to, subject: `${code} is your ${tenant.name} sign-in code`, text }).catch((e) => ({ delivered: false, reason: e.message }));
      out = m.delivered ? { status: 'sent' } : { status: 'failed', error: m.reason || 'The email could not be sent' };
    }
    if (out?.status !== 'sent') {
      await CustomerCode.deleteOne({ tenantId: tenant._id, _id: row._id });
      throw new ApiError(502, 'NOT_SENT', `The code could not be sent: ${String(out?.error || 'the provider did not take it').slice(0, 200)}`);
    }
    return { sent: true, channel, to: channel === 'sms' ? `••••••${to.slice(-4)}` : to.replace(/^(.).*(@.*)$/, '$1•••$2') };
  });
}

/** The code against the newest one sent to this phone or email: the session, once. */
export async function signIn(slug, { to: raw, code }, req) {
  const { tenant } = await companyOf(slug);
  return tenantStore.run({ tenantId: tenant._id }, async () => {
    const ctx = ctxFor(tenant, req);
    const { channel, to } = await addressOf(ctx, raw);
    const row = await CustomerCode.findOne({ tenantId: tenant._id, to, usedAt: null }).sort({ createdAt: -1 });
    const wrong = () => new ApiError(400, 'WRONG_CODE', 'That code is not right, or it has expired. Ask for a new one.');
    if (!row || row.expiresAt < new Date() || row.tries >= TRIES) throw wrong();
    // Counted before the check: two guesses at once both count.
    const tried = await CustomerCode.findOneAndUpdate({ tenantId: tenant._id, _id: row._id, usedAt: null, tries: { $lt: TRIES } }, { $inc: { tries: 1 } }, { new: true });
    if (!tried) throw wrong();
    if (!safeEqual(tried.codeHash, hashOf(tenant._id, to, String(code).trim()))) throw wrong();
    const used = await CustomerCode.updateOne({ tenantId: tenant._id, _id: row._id, usedAt: null }, { $set: { usedAt: new Date() } });
    if (!used.modifiedCount) throw wrong();

    const by = channel === 'sms' ? { phone: to } : { email: to };
    let c = await EndCustomer.findOne({ tenantId: tenant._id, ...by });
    const first = !c;
    if (!c) c = new EndCustomer({ tenantId: tenant._id, ...by });
    c.lastSignInAt = new Date();
    try {
      await c.save();
    } catch (e) {
      if (e?.code !== 11000) throw e;
      c = await EndCustomer.findOne({ tenantId: tenant._id, ...by }); // made a moment ago by a second sign-in
    }
    if (first) await audit({ ...ctx, userName: `Customer ${channel === 'sms' ? `+${to}` : to}` }, 'customer_pages.first_sign_in', { entity: 'EndCustomer', entityId: c._id, summary: `A customer signed in to the customer pages for the first time (${channel === 'sms' ? 'mobile' : 'email'})` });
    const token = jwt.sign({ sub: String(c._id), tid: String(tenant._id), v: c.tokenVersion || 0 }, tokenKey(), { algorithm: 'HS256', audience: AUDIENCE, expiresIn: TOKEN_TTL });
    return { token, first };
  });
}

/**
 * The customer's request: their token for this company's pages. Puts the tenant in the request store
 * (the tenant guard then holds every query to it) and req.cust = { ctx, customer, tenant }.
 */
export async function requireCustomer(req, _res, next) {
  try {
    const h = req.get('authorization') || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) throw ApiError.unauthorized('Sign in to see your pages');
    let payload;
    try {
      payload = jwt.verify(token, tokenKey(), { algorithms: ['HS256'], audience: AUDIENCE });
    } catch {
      throw ApiError.unauthorized('Your sign-in has ended. Sign in again.');
    }
    const { tenant } = await companyOf(req.params.slug);
    if (String(tenant._id) !== payload.tid) throw ApiError.unauthorized('Sign in to this company’s pages');
    const customer = await tenantStore.run({ tenantId: tenant._id }, () => EndCustomer.findOne({ tenantId: tenant._id, _id: payload.sub }));
    if (!customer || (customer.tokenVersion || 0) !== payload.v) throw ApiError.unauthorized('Your sign-in has ended. Sign in again.');
    const who = customer.name || (customer.phone ? `+${customer.phone}` : customer.email);
    req.cust = { tenant, customer, ctx: { ...ctxFor(tenant, req), userName: `${who} (customer)` } };
    tenantStore.run({ tenantId: tenant._id }, () => next());
  } catch (e) {
    next(e);
  }
}

/** Signs this customer out on every device. */
export async function signOutEverywhere(cust) {
  await EndCustomer.updateOne({ tenantId: cust.tenant._id, _id: cust.customer._id }, { $inc: { tokenVersion: 1 } });
  return { signedOut: true };
}
