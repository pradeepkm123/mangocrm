import { Setting } from '../../models/index.js';
import { getSetting, setSetting, getSecret, setSecret } from '../../services/settings.service.js';
import { randomToken, sha256 } from '../../utils/crypto.js';
import { ApiError } from '../../utils/errors.js';
import { publicBaseUrl } from '../whatsapp/config.js';
import { aiConfig } from '../guide/ai.js';

/**
 * AI calls settings, one set per company. The calling service is Bolna (bolna.ai): the company's own
 * account places the calls with its voice agent and its phone number (Exotel, Plivo…). The API key
 * and the private report link are kept encrypted (settings secrets) and never sent back to a browser
 * except the report link, which the administrator pastes into Bolna.
 */
export const KEY = 'aicalls.settings';
const SECRET = 'aicalls.secret';
export const PROVIDER = 'Bolna';

export const DEFAULTS = {
  agentId: '',
  fromNumber: '',
  agentName: 'Anu',
  callStart: '10:00',
  callEnd: '19:00',
  days: [1, 2, 3, 4, 5, 6], // Monday … Saturday (0 = Sunday)
  maxAttempts: 3,
  retryGapMin: 120,
  transferNumber: '',
  officeStart: '10:00',
  officeEnd: '18:00',
  hookHash: '',
};

/** The report link Bolna posts each call's status to. */
export const hookUrl = (token) => (token ? `${publicBaseUrl()}/api/v1/ai-calls/hook/${token}` : null);

export async function loadConfig(ctx) {
  const [settings, secret] = await Promise.all([getSetting(ctx, KEY, DEFAULTS), getSecret(ctx, SECRET)]);
  const apiKey = secret?.apiKey || '';
  const missing = [];
  if (!apiKey) missing.push('Bolna API key');
  if (!settings.agentId) missing.push('Bolna agent ID');
  return { settings, apiKey, hookToken: secret?.hookToken || '', configured: missing.length === 0, missing };
}

/** Settings as the AI calls page shows them: no API key, only whether one is saved. */
export async function publicSettings(ctx) {
  const c = await loadConfig(ctx);
  const { hookHash: _h, ...settings } = c.settings;
  const ai = aiConfig();
  return {
    provider: PROVIDER,
    ...settings,
    hasApiKey: Boolean(c.apiKey),
    apiKeyHint: c.apiKey ? `••••${c.apiKey.slice(-4)}` : null,
    webhookUrl: hookUrl(c.hookToken),
    configured: c.configured,
    missing: c.missing,
    // Reading transcripts into CRM fields needs the server's AI provider (AI_PROVIDER).
    aiReady: ai.enabled,
  };
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export async function updateSettings(ctx, data) {
  const { apiKey, ...rest } = data;
  const next = { ...(await getSetting(ctx, KEY, DEFAULTS)), ...rest };
  if (minutes(next.callStart) >= minutes(next.callEnd)) throw ApiError.badRequest('Calling hours: the start must be before the end');
  if (minutes(next.callStart) < 9 * 60 || minutes(next.callEnd) > 21 * 60) throw ApiError.badRequest('Calling hours must stay between 09:00 and 21:00');
  if (minutes(next.officeStart) >= minutes(next.officeEnd)) throw ApiError.badRequest('Office hours: the start must be before the end');
  const secret = (await getSecret(ctx, SECRET)) || {};
  if (apiKey !== undefined) secret.apiKey = apiKey || undefined;
  if (!secret.hookToken) secret.hookToken = randomToken(24);
  await setSecret(ctx, SECRET, secret);
  await setSetting(ctx, KEY, { ...rest, hookHash: sha256(secret.hookToken) });
  return publicSettings(ctx);
}

/** A new report link; the old one stops working at once (paste the new one into Bolna). */
export async function newHook(ctx) {
  const secret = (await getSecret(ctx, SECRET)) || {};
  secret.hookToken = randomToken(24);
  await setSecret(ctx, SECRET, secret);
  await setSetting(ctx, KEY, { hookHash: sha256(secret.hookToken) });
  return publicSettings(ctx);
}

/** The company whose report link this is, or null. */
export async function tenantForHook(token) {
  if (!token || token.length < 20 || token.length > 64) return null;
  const s = await Setting.findOne({ key: KEY, userId: null, 'value.hookHash': sha256(token) }).select('tenantId').setOptions({ crossTenant: true });
  return s?.tenantId || null;
}

/** Local time in India: date (YYYY-MM-DD), minutes since midnight and weekday (0 = Sunday). */
export function indiaClock(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, min: Number(p.hour) * 60 + Number(p.minute), day };
}

/** Is it inside the calling hours and days now? */
export function inCallingHours(s, now = new Date()) {
  const c = indiaClock(now);
  return s.days.includes(c.day) && c.min >= minutes(s.callStart) && c.min < minutes(s.callEnd);
}

/** May the assistant put the caller through to the office right now? */
export function inOfficeHours(s, now = new Date()) {
  const c = indiaClock(now);
  return Boolean(s.transferNumber) && s.days.includes(c.day) && c.min >= minutes(s.officeStart) && c.min < minutes(s.officeEnd);
}
