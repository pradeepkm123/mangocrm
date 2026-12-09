import { GRAPH_BASE } from './config.js';

/**
 * Minimal Meta Graph API client for the WhatsApp Business Cloud API (global fetch).
 * Every function takes the config from loadConfig() ({ token, version }) and throws GraphError
 * with Meta's own error text, so callers can store and show the real reason.
 */
export class GraphError extends Error {
  constructor(status, err = {}) {
    const details = err.error_data?.details;
    const text = err.error_user_msg || err.message || `Meta returned HTTP ${status}`;
    super(`${err.code && !text.startsWith('(#') ? `(#${err.code}) ` : ''}${text}${details && !text.includes(details) ? ` — ${details}` : ''}`);
    this.status = status;
    this.code = err.code != null ? String(err.code) : status ? `HTTP_${status}` : 'NETWORK';
    this.fbtrace = err.fbtrace_id;
  }
}

const TIMEOUT_MS = 20_000;

async function call(cfg, method, path, { body, form, query, bytes, headers: extra } = {}) {
  const url = new URL(`${GRAPH_BASE}/${cfg.version}/${String(path).replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const headers = { Authorization: `Bearer ${cfg.token}`, ...extra };
  let payload;
  if (form) payload = form;
  else if (bytes) payload = bytes;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new GraphError(0, { message: `Could not reach Meta (${e.name === 'TimeoutError' ? 'timed out' : e.message})` });
  }
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  if (!res.ok || json.error) throw new GraphError(res.status, json.error || {});
  return json;
}

/** POST /{phone-number-id}/messages → { messages: [{ id }] } */
export function sendMessage(cfg, phoneNumberId, message) {
  return call(cfg, 'POST', `${phoneNumberId}/messages`, { body: { messaging_product: 'whatsapp', recipient_type: 'individual', ...message } });
}

/** Upload media for sending: POST /{phone-number-id}/media (multipart) → { id } */
export function uploadMedia(cfg, phoneNumberId, { buffer, mime, name }) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mime);
  form.append('file', new Blob([buffer], { type: mime }), name || 'file');
  return call(cfg, 'POST', `${phoneNumberId}/media`, { form });
}

/** Download inbound media: GET /{media-id} for the short-lived URL, then the bytes with the same token. */
export async function downloadMedia(cfg, mediaId) {
  const meta = await call(cfg, 'GET', mediaId);
  if (!meta.url || !/^https:\/\//.test(meta.url)) throw new GraphError(0, { message: 'Meta did not return a download link for this media' });
  let res;
  try {
    res = await fetch(meta.url, { headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new GraphError(0, { message: `Could not download the media (${e.message})` });
  }
  if (!res.ok) throw new GraphError(res.status, { message: `Media download failed (HTTP ${res.status})` });
  return { buffer: Buffer.from(await res.arrayBuffer()), mime: meta.mime_type || res.headers.get('content-type') || 'application/octet-stream', size: meta.file_size };
}

export const getPhoneNumber = (cfg, phoneNumberId) =>
  call(cfg, 'GET', phoneNumberId, { query: { fields: 'display_phone_number,verified_name,quality_rating,code_verification_status,name_status' } });

export const getSubscribedApps = (cfg, wabaId) => call(cfg, 'GET', `${wabaId}/subscribed_apps`);

/** All templates of a WhatsApp Business Account (follows paging). */
export async function listTemplates(cfg, wabaId) {
  const out = [];
  let after;
  for (let page = 0; page < 20; page++) {
    const r = await call(cfg, 'GET', `${wabaId}/message_templates`, { query: { limit: 100, after, fields: 'id,name,language,status,category,components,rejected_reason' } });
    out.push(...(r.data || []));
    after = r.paging?.cursors?.after;
    if (!r.paging?.next || !after) break;
  }
  return out;
}

/** The Meta app the access token belongs to: GET /app → { id, name }. */
export const getApp = (cfg) => call(cfg, 'GET', 'app', { query: { fields: 'id,name' } });

/**
 * Upload a sample file for template review with Meta's Resumable Upload API and return its handle
 * (used as example.header_handle of a photo header): POST /{app-id}/uploads opens a session,
 * POST /{session-id} with the bytes returns { h }.
 */
export async function uploadTemplateSample(cfg, appId, { buffer, mime, name }) {
  const session = await call(cfg, 'POST', `${appId}/uploads`, { query: { file_name: name || 'photo', file_length: buffer.length, file_type: mime } });
  if (!session.id) throw new GraphError(200, { message: 'Meta did not open an upload session' });
  const r = await call(cfg, 'POST', session.id, { bytes: buffer, headers: { Authorization: `OAuth ${cfg.token}`, file_offset: '0' } });
  if (!r.h) throw new GraphError(200, { message: 'Meta did not return a handle for the photo' });
  return r.h;
}

export const createTemplate = (cfg, wabaId, body) => call(cfg, 'POST', `${wabaId}/message_templates`, { body });

export const deleteTemplate = (cfg, wabaId, { name, metaId }) => call(cfg, 'DELETE', `${wabaId}/message_templates`, { query: { name, hsm_id: metaId } });
