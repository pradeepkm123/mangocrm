import env from '../../config/env.js';
import { getSetting, setSetting, getSecret } from '../../services/settings.service.js';
import { randomToken } from '../../utils/crypto.js';
import { ApiError } from '../../utils/errors.js';

/**
 * Per-tenant WhatsApp Cloud API connection.
 *   setting `whatsapp.cloud`  → { hookKey, verifyToken, graphVersion, defaultCountryCode, chatVisibility, wabaId (main account), lastEventAt, … }
 *   secret  `whatsapp.cloud`  → { accessToken, appSecret } (AES-256-GCM, never returned to clients)
 *
 * The Graph API base URL comes from the server environment only (WHATSAPP_GRAPH_BASE), so a tenant
 * administrator cannot point the server at an arbitrary host with the access token attached.
 */
export const KEY = 'whatsapp.cloud';

/**
 * The address Meta calls for webhooks: PUBLIC_API_URL when the API has its own public address, else
 * the Render service's address (RENDER_EXTERNAL_URL, which Render sets, e.g. https://mangocrmbackend.onrender.com),
 * else APP_URL (the app and the API on one origin, or /api proxied to the API).
 */
export const publicBaseUrl = () => String(process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || env.APP_URL || '').trim().replace(/\/+$/, '');
export const GRAPH_BASE = (process.env.WHATSAPP_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/+$/, '');
export const DEFAULT_GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v21.0';
export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const VISIBILITY = ['mine_new', 'mine', 'all'];

/** CRM safety limits for paid messages per calendar month (IST); administrators can change them. */
export const DEFAULT_MONTHLY_LIMIT = 1000;

const DEFAULTS = {
  graphVersion: DEFAULT_GRAPH_VERSION, defaultCountryCode: '91', chatVisibility: 'mine_new',
  bulkMonthlyLimit: DEFAULT_MONTHLY_LIMIT, templateMonthlyLimit: DEFAULT_MONTHLY_LIMIT,
};

/** Settings with defaults; creates the webhook key and verify token on first use. */
export async function loadSettings(ctx) {
  let s = await getSetting(ctx, KEY, DEFAULTS);
  if (!s.hookKey || !s.verifyToken) s = await setSetting(ctx, KEY, { hookKey: s.hookKey || randomToken(18), verifyToken: s.verifyToken || randomToken(18) });
  return { ...DEFAULTS, ...s };
}

/** Settings + decrypted credentials, as used for Graph API calls. `ready` = an access token is stored. */
export async function loadConfig(ctx) {
  const [settings, secret] = await Promise.all([loadSettings(ctx), getSecret(ctx, KEY)]);
  return {
    settings,
    token: secret?.accessToken || null,
    appSecret: secret?.appSecret || null,
    version: settings.graphVersion || DEFAULT_GRAPH_VERSION,
    ready: Boolean(secret?.accessToken),
  };
}

export function notConfigured(message = 'WhatsApp is not connected yet. An administrator must add the access token in WhatsApp → Setup.') {
  return new ApiError(409, 'WHATSAPP_NOT_CONFIGURED', message);
}

/** Config that can call the Graph API, or a clear 409. */
export async function requireReady(ctx) {
  const cfg = await loadConfig(ctx);
  if (!cfg.ready) throw notConfigured();
  return cfg;
}

/** A context for work not started by a user (webhooks, jobs). It has no permissions. */
export const systemCtx = (tenantId, name = 'WhatsApp') => ({ tenantId, userId: null, userName: name, permissions: new Set(), scope: 'all', teamIds: [], system: true });

/**
 * Normalise a phone number to E.164 digits without "+". Ten-digit local numbers (and 0-prefixed
 * eleven-digit ones) get the tenant's default country code. Returns null when it cannot be a phone number.
 */
export function normalizePhone(raw, cc = '91') {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const plus = s.startsWith('+');
  let d = s.replace(/\D/g, '');
  if (!d) return null;
  if (!plus) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.length === 11 && d.startsWith('0')) d = cc + d.slice(1);
    else if (d.length === 10) d = cc + d;
  }
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** Regex matching a stored phone field (any spacing/dashes, optional prefix) that ends with the same national number. */
export function phoneRegex(e164) {
  const tail = String(e164).slice(-10);
  return new RegExp(`${tail.split('').join('[\\s-]*')}$`);
}

/** Phone for CRM records: the national number when it uses the default country code, otherwise +digits. */
export function crmPhone(e164, cc = '91') {
  return e164.startsWith(cc) && e164.length - cc.length === 10 ? e164.slice(cc.length) : `+${e164}`;
}

/** First name for greetings: drops a title such as "Mr." and keeps the first word. */
export const firstName = (name) => String(name || '').trim().replace(/^(mr|ms|mrs|miss|dr|m\/s)\.?\s+/i, '').split(/\s+/)[0] || '';

/** Replace {name} with the person's first name; without a name the placeholder is dropped cleanly. */
export const withName = (text, name) => {
  const first = firstName(name);
  const out = String(text || '').replace(/\{name\}/gi, first);
  return first ? out : out.replace(/[ \t]+([,.!?])/g, '$1').replace(/[ \t]{2,}/g, ' ');
};

/** {{1}}, {{2}} … used in a text. */
export const paramCount = (text) => {
  const nums = [...String(text || '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
};

export const fillParams = (text, params = []) => String(text || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => params[Number(n) - 1] ?? m);
