import { ApiError } from '../../utils/errors.js';
import { assertPublicUrl } from '../../utils/outbound.js';
import { getSetting, setSetting, getSecret, setSecret } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { resolveRange } from '../../services/helpers.js';
import { WaNumber } from '../whatsapp/model.js';
import { loadConfig as waConfig, normalizePhone } from '../whatsapp/config.js';
import { sendAutomatedTemplate, automationOptions } from '../whatsapp/bulk.service.js';
import { relayStatus, sendAsOrganisation } from '../mail/service.js';
import { OutreachMessage, OutreachCampaign } from './model.js';
import { companyInfo } from './fields.js';

const KEY = 'outreach.channels';
const SMS_SECRET = 'outreach.sms';
export const DEFAULTS = {
  promoDefault: 'ask', // promotional messages: only to people who said yes ('ask'), or to all who have not said no ('send')
  smsMonthlyLimit: 1000,
  emailMonthlyLimit: 2000,
  ratePerMinute: 30,
  contactPhone: '', // {contact} in messages; the organisation's phone when empty
  sms: { enabled: false, url: '', method: 'GET', format: 'form', params: [], headers: [], senderId: '', entityId: '', successText: '' },
};
const PLACEHOLDERS = ['to', 'to10', 'message', 'sender', 'entity_id', 'template_id', 'api_key'];

export async function loadChannelSettings(ctx) {
  const s = await getSetting(ctx, KEY, DEFAULTS);
  return { ...DEFAULTS, ...s, sms: { ...DEFAULTS.sms, ...(s.sms || {}) } };
}

/**
 * Whether each channel can send now, and why not. WhatsApp: connected, with a real switched-on
 * number. Email: the organisation relay. SMS: a gateway saved and switched on.
 */
export async function channelStatus(ctx, settings = null) {
  const s = settings || (await loadChannelSettings(ctx));
  const [wa, numbers, relay, secret] = await Promise.all([
    waConfig(ctx),
    WaNumber.find({ tenantId: ctx.tenantId, enabled: true, sample: { $ne: true }, phoneNumberId: { $type: 'string' } }).select('label displayNumber').lean(),
    relayStatus(ctx),
    getSecret(ctx, SMS_SECRET),
  ]);
  const usesKey = JSON.stringify([s.sms.params, s.sms.headers]).includes('{api_key}');
  return {
    whatsapp: wa.ready && numbers.length ? { ready: true } : { ready: false, problem: !wa.ready ? 'WhatsApp is not connected. An administrator connects it in WhatsApp › Settings.' : 'No WhatsApp number can send. Add or switch on a number in WhatsApp › Settings.' },
    email: relay.ready ? { ready: true, from: relay.fromEmail } : { ready: false, problem: 'The organisation mail relay is not set up. An administrator sets it up in Mail › Settings.' },
    sms: !s.sms.enabled || !s.sms.url
      ? { ready: false, problem: 'No SMS gateway is set up. The Super Admin adds one in Customer CRM › Settings.' }
      : usesKey && !secret?.apiKey ? { ready: false, problem: 'The SMS gateway needs its API key. Save it in Customer CRM › Settings.' } : { ready: true },
  };
}

/** Messages already sent this month (IST) on email and SMS, plus those waiting in live campaigns. */
export async function monthlyUsage(ctx, settings = null) {
  const s = settings || (await loadChannelSettings(ctx));
  const month = resolveRange({ range: 'month' });
  const live = (await OutreachCampaign.find({ tenantId: ctx.tenantId, status: { $in: ['scheduled', 'sending', 'stopped'] } }).select('_id').lean()).map((c) => c._id);
  const out = {};
  for (const ch of ['sms', 'email']) {
    const [sent, waiting] = await Promise.all([
      OutreachMessage.countDocuments({ tenantId: ctx.tenantId, channel: ch, status: { $in: ['sent', 'sending'] }, sentAt: { $gte: month.from } }),
      OutreachMessage.countDocuments({ tenantId: ctx.tenantId, channel: ch, status: 'queued', $or: [{ campaignId: { $in: live } }, { campaignId: null }] }),
    ]);
    out[ch] = { sent, waiting, limit: s[`${ch}MonthlyLimit`] };
  }
  return { ...out, resetsOn: month.to };
}

// ---------------- Sending, one message ----------------

const mask = (text, secret) => (secret ? String(text).split(secret).join('••••') : String(text));
const fillIn = (s, vals) => String(s ?? '').replace(/\{(to|to10|message|sender|entity_id|template_id|api_key)\}/g, (_, k) => vals[k] ?? '');

/** The gateway call, kept on an object so tests can stand in for the network. */
export const http = { fetch: (...a) => fetch(...a) };

/**
 * One SMS through the company's gateway. "sent" only when the gateway answered 2xx (and, when set,
 * its answer holds the success text). Never throws: { status, ref?, error? }.
 */
async function sendSms(ctx, { to, text, templateId }) {
  try {
    const s = await loadChannelSettings(ctx);
    const secret = await getSecret(ctx, SMS_SECRET);
    const st = (await channelStatus(ctx, s)).sms;
    if (!st.ready) return { status: 'failed', error: st.problem };
    const vals = { to, to10: String(to).slice(-10), message: text, sender: s.sms.senderId, entity_id: s.sms.entityId, template_id: templateId || '', api_key: secret?.apiKey || '' };
    await assertPublicUrl(s.sms.url, 'The SMS gateway address');
    const url = new URL(s.sms.url);
    const params = (s.sms.params || []).map((p) => [p.name, fillIn(p.value, vals)]);
    const headers = Object.fromEntries((s.sms.headers || []).map((h) => [h.name, fillIn(h.value, vals)]));
    let body;
    if (s.sms.method === 'GET') for (const [k, v] of params) url.searchParams.append(k, v);
    else if (s.sms.format === 'json') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(Object.fromEntries(params));
    } else {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(params).toString();
    }
    const res = await http.fetch(url.toString(), { method: s.sms.method, headers, body, signal: AbortSignal.timeout(15_000), redirect: 'error' });
    const answer = mask((await res.text()).slice(0, 600), secret?.apiKey).replace(/\s+/g, ' ').trim();
    if (!res.ok) return { status: 'failed', error: `The SMS gateway answered ${res.status}: ${answer.slice(0, 300) || 'no details'}` };
    if (s.sms.successText && !answer.toLowerCase().includes(String(s.sms.successText).toLowerCase())) return { status: 'failed', error: `The SMS gateway did not confirm it (its answer has no "${s.sms.successText}"): ${answer.slice(0, 300)}` };
    return { status: 'sent', ref: answer.slice(0, 200) || null };
  } catch (e) {
    const msg = e?.name === 'TimeoutError' ? 'The SMS gateway did not answer in 15 seconds' : e?.message || 'The SMS gateway could not be reached';
    return { status: 'failed', error: String(msg).slice(0, 500) };
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>');

/** An email to a customer through the organisation relay, with its unsubscribe link. */
async function sendEmail(ctx, { to, subject, text, prefsUrl, company }) {
  const footer = `\n\n—\nYou get this as a customer of ${company}. To stop these emails: ${prefsUrl}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${linkify(text)}</div><p style="font-family:Arial,sans-serif;font-size:12px;color:#777;margin-top:24px">You get this as a customer of ${esc(company)}. <a href="${prefsUrl}">Stop these emails</a></p>`;
  return sendAsOrganisation(ctx, { to, subject, text: `${text}${footer}`, html, fromName: company, list: { unsubscribe: { url: prefsUrl, comment: 'Unsubscribe' } } });
}

/** Each channel's send, on an object so tests can watch it. Each returns { status, ref?, error?, messageId? } and never throws. */
export const send = {
  whatsapp: (ctx, { numberId, templateId, to, name, vars }) => sendAutomatedTemplate(ctx, { numberId, templateId, phone: to, name, values: vars, anyBlanks: true }),
  sms: sendSms,
  email: sendEmail,
};

// ---------------- Settings ----------------

/** The settings as shown (the API key never leaves the server: only whether one is saved). */
export async function getChannelSettings(ctx) {
  const [s, secret] = await Promise.all([loadChannelSettings(ctx), getSecret(ctx, SMS_SECRET)]);
  const [status, usage, wa] = await Promise.all([channelStatus(ctx, s), monthlyUsage(ctx, s), automationOptions(ctx, { anyBlanks: true })]);
  return { ...s, sms: { ...s.sms, apiKeySet: Boolean(secret?.apiKey) }, status, usage, whatsapp: wa, placeholders: PLACEHOLDERS };
}

export async function updateChannelSettings(ctx, body) {
  const cur = await loadChannelSettings(ctx);
  const next = { ...body };
  if (body.sms) {
    const sms = { ...cur.sms, ...body.sms };
    delete sms.apiKey;
    if (sms.url) await assertPublicUrl(sms.url, 'The SMS gateway address');
    if (sms.enabled && !sms.url) throw ApiError.badRequest('Enter the SMS gateway address to switch SMS on');
    if (sms.enabled && !(sms.params || []).some((p) => p.value.includes('{message}'))) throw ApiError.badRequest('One of the gateway parameters must carry {message}');
    if (sms.enabled && !(sms.params || []).some((p) => /\{to(10)?\}/.test(p.value))) throw ApiError.badRequest('One of the gateway parameters must carry {to} or {to10}');
    next.sms = sms;
    if (typeof body.sms.apiKey === 'string' && body.sms.apiKey.trim()) await setSecret(ctx, SMS_SECRET, { apiKey: body.sms.apiKey.trim() });
    if (body.sms.apiKey === null) await setSecret(ctx, SMS_SECRET, null);
  }
  await setSetting(ctx, KEY, next);
  await audit(ctx, 'outreach.settings', { entity: 'Setting', summary: `Changed the Customer CRM settings (${Object.keys(body).join(', ')})` });
  return getChannelSettings(ctx);
}

/** A real test SMS or email to one number or address, from the Settings page. */
export async function testChannel(ctx, { channel, to }) {
  const s = await loadChannelSettings(ctx);
  const st = (await channelStatus(ctx, s))[channel];
  if (!st.ready) throw new ApiError(409, 'CHANNEL_NOT_READY', st.problem);
  let r;
  const company = await companyInfo(ctx, s);
  if (channel === 'sms') {
    const phone = normalizePhone(to, '91');
    if (!phone) throw ApiError.badRequest('Enter a valid mobile number');
    r = await send.sms(ctx, { to: phone, text: `Test message from ${company.name}: the SMS gateway works.` });
  } else if (channel === 'email') {
    r = await sendAsOrganisation(ctx, { to, subject: `Test from ${company.name}`, text: 'This is a test email from Customer CRM: the organisation mail relay works.', fromName: company.name });
  } else throw ApiError.badRequest('Test WhatsApp from WhatsApp › Templates');
  await audit(ctx, 'outreach.channel_test', { entity: 'Setting', summary: `Sent a test ${channel === 'sms' ? 'SMS' : 'email'} (${r.status})` });
  if (r.status !== 'sent') throw new ApiError(502, 'PROVIDER_REJECTED', r.error);
  return { status: 'sent', ref: r.ref || null };
}
