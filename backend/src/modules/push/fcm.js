import crypto from 'node:crypto';
import env from '../../config/env.js';
import { logger } from '../../utils/logger.js';

/**
 * Firebase Cloud Messaging (HTTP v1) for the Android app's notifications.
 * FCM_SERVICE_ACCOUNT holds the Firebase service-account key (the JSON file as text, or base64 of
 * it). Without it the API reports `configured: false` and nothing is sent.
 * FCM_API_BASE exists only for a test double.
 */
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const fcmBase = () => (process.env.FCM_API_BASE || 'https://fcm.googleapis.com').replace(/\/+$/, '');

let parsed = { raw: undefined, account: null };
let access = null; // { value, exp } — Google access token, cached until shortly before it expires

/** The service account from the environment, checked once per value. */
export function serviceAccount() {
  const raw = env.FCM_SERVICE_ACCOUNT;
  if (raw === parsed.raw) return parsed.account;
  let account = null;
  if (raw && raw.trim()) {
    try {
      const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw.trim(), 'base64').toString('utf8');
      const j = JSON.parse(text);
      if (j.project_id && j.client_email && j.private_key) {
        account = { projectId: j.project_id, email: j.client_email, key: j.private_key, tokenUri: j.token_uri || 'https://oauth2.googleapis.com/token' };
      } else {
        logger.warn('FCM_SERVICE_ACCOUNT needs project_id, client_email and private_key; phone notifications are off');
      }
    } catch {
      logger.warn('FCM_SERVICE_ACCOUNT is not the service-account JSON (or its base64); phone notifications are off');
    }
  }
  parsed = { raw, account };
  access = null;
  return account;
}

export const fcmConfigured = () => Boolean(serviceAccount());

/** OAuth access token for FCM, from a JWT signed with the service account's key. */
async function accessToken(sa) {
  if (access && access.exp - 60_000 > Date.now()) return access.value;
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: sa.email, scope: SCOPE, aud: sa.tokenUri, iat: now, exp: now + 3600 })}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.key).toString('base64url');
  const res = await fetch(sa.tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in for notifications failed (${res.status}${body.error ? `: ${body.error}` : ''})`);
  access = { value: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return access.value;
}

/**
 * Send one notification to one phone. Returns `{ ok: true }`, or `{ ok: false, gone: true }` when
 * Firebase says the token no longer exists (app removed or its data cleared) so it can be forgotten.
 */
export async function sendFcm(deviceToken, { title, body, link, tag }) {
  const sa = serviceAccount();
  if (!sa) return { ok: false, configured: false };
  const bearer = await accessToken(sa);
  const res = await fetch(`${fcmBase()}/v1/projects/${encodeURIComponent(sa.projectId)}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        token: deviceToken,
        notification: { title: String(title || 'MangoFlo').slice(0, 200), body: String(body || '').slice(0, 1000) },
        // The app opens `link` when the notification is tapped.
        data: { link: String(link || '/'), tag: String(tag || '') },
        android: { priority: 'high', ttl: '3600s', notification: { channel_id: 'mangoflo_alerts' } },
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return { ok: true };
  const err = await res.json().catch(() => ({}));
  const code = (err?.error?.details || []).find((d) => d?.errorCode)?.errorCode;
  if (res.status === 401) access = null; // sign in again on the next send
  const gone = res.status === 404 || code === 'UNREGISTERED' || (res.status === 400 && code === 'INVALID_ARGUMENT' && /registration token/i.test(err?.error?.message || ''));
  return { ok: false, gone, status: res.status, code };
}
