import crypto from 'node:crypto';
import { Setting, Tenant } from '../../models/index.js';
import { entitlement, platformConfig } from '../../services/plan.service.js';
import { safeEqual } from '../../utils/crypto.js';
import { logger } from '../../utils/logger.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { setSetting } from '../../services/settings.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { WaNumber, WaThread, WaMessage, WaTemplate, WaRecipient, WaOptOut } from './model.js';
import { KEY, loadConfig, normalizePhone, systemCtx } from './config.js';
import { findOrCreateThread, previewOf, mayOpenNumber } from './common.js';
import { storeInboundMedia, autoLead } from './inbox.service.js';
import { autoReply } from './send.service.js';
import { eventsFromPayload, logEvents, logRejected } from './events.service.js';

const STOP_WORDS = ['STOP', 'UNSUBSCRIBE', 'STOP ALL', 'OPT OUT', 'OPTOUT'];
const START_WORDS = ['START', 'SUBSCRIBE', 'UNSTOP'];
const RANK = { sending: 0, sent: 1, delivered: 2, read: 3 };

/** The tenant that owns a webhook URL key, if its plan includes WhatsApp. */
async function tenantForKey(hookKey) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(hookKey || ''))) return { status: 404 };
  const s = await Setting.findOne({ key: KEY, userId: null, 'value.hookKey': hookKey }).setOptions({ crossTenant: true });
  if (!s) return { status: 404 };
  const tenant = await Tenant.findById(s.tenantId);
  if (!tenant || tenant.status !== 'active') return { status: 403 };
  if (!entitlement(tenant, await platformConfig()).modules.includes('whatsapp')) return { status: 403 };
  return { status: 200, tenantId: tenant._id, settings: s.value };
}

/** GET webhook: Meta's subscription check (hub.mode=subscribe, hub.verify_token, hub.challenge). */
export async function verify(hookKey, originalUrl) {
  const t = await tenantForKey(hookKey);
  if (t.status !== 200) return { status: t.status, body: 'Unknown webhook' };
  // Read from the raw URL: the input sanitiser drops query keys that contain a dot (hub.mode…).
  const q = new URL(originalUrl, 'http://local').searchParams;
  const mode = q.get('hub.mode'), token = q.get('hub.verify_token'), challenge = q.get('hub.challenge');
  if (mode === 'subscribe' && token && t.settings.verifyToken && safeEqual(token, t.settings.verifyToken) && challenge) {
    return { status: 200, body: String(challenge).slice(0, 200) };
  }
  return { status: 403, body: 'Verification failed' };
}

export function signatureOk(rawBody, header, appSecret) {
  if (!rawBody?.length || !header || !appSecret) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  return safeEqual(String(header), expected);
}

/**
 * POST webhook: verifies X-Hub-Signature-256 over the raw body with the tenant's app secret, then
 * stores inbound messages, delivery statuses and template status changes.
 */
export async function receive(hookKey, { rawBody, signature }) {
  const t = await tenantForKey(hookKey);
  if (t.status !== 200) return { status: t.status, body: 'Unknown webhook' };
  return runWithTenant(t.tenantId, async () => {
    const ctx = systemCtx(t.tenantId);
    const cfg = await loadConfig(ctx);
    if (!cfg.appSecret || !signatureOk(rawBody, signature, cfg.appSecret)) {
      const reason = !cfg.appSecret ? 'The app secret is not saved, so the signature cannot be checked' : 'Signature did not match the app secret';
      await setSetting(ctx, KEY, { lastSignatureFailAt: new Date(), lastSignatureFailReason: reason });
      await logRejected(ctx, `Refused: ${reason}`);
      logger.warn({ tenantId: String(t.tenantId), reason }, 'WhatsApp webhook rejected');
      return { status: 401, body: 'Invalid signature' };
    }
    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      await logRejected(ctx, 'Refused: the body was not valid JSON');
      return { status: 400, body: 'Bad JSON' };
    }
    await setSetting(ctx, KEY, { lastEventAt: new Date() });
    await logEvents(ctx, eventsFromPayload(payload));
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        try {
          if (change.field === 'messages') await messagesChange(ctx, cfg, change.value || {});
          else if (change.field === 'message_template_status_update') await templateStatus(ctx, entry.id, change.value || {});
        } catch (err) {
          logger.error({ err, tenantId: String(t.tenantId), field: change.field }, 'WhatsApp webhook change failed');
        }
      }
    }
    emitToTenant(t.tenantId, 'changed', { entity: 'whatsapp' });
    return { status: 200, body: 'EVENT_RECEIVED' };
  });
}

async function messagesChange(ctx, cfg, value) {
  const number = await WaNumber.findOne({ tenantId: ctx.tenantId, phoneNumberId: String(value.metadata?.phone_number_id || '') });
  if (!number) {
    logger.warn({ tenantId: String(ctx.tenantId), phoneNumberId: value.metadata?.phone_number_id }, 'WhatsApp webhook for an unknown phone number id');
    return;
  }
  const names = new Map((value.contacts || []).map((c) => [String(c.wa_id), c.profile?.name]));
  for (const m of value.messages || []) await inbound(ctx, cfg, number, m, names.get(String(m.from)));
  for (const s of value.statuses || []) await statusUpdate(ctx, s);
}

function parseInbound(m) {
  const out = { type: 'unsupported', body: undefined, media: undefined, location: undefined };
  const media = (kind) => ({ type: kind, body: m[kind]?.caption, media: { waMediaId: m[kind]?.id, mime: m[kind]?.mime_type, name: m[kind]?.filename } });
  switch (m.type) {
    case 'text': return { ...out, type: 'text', body: m.text?.body };
    case 'image': case 'document': case 'audio': case 'video': case 'sticker': return { ...out, ...media(m.type) };
    case 'location': return { ...out, type: 'location', body: m.location?.name || m.location?.address, location: { lat: m.location?.latitude, lng: m.location?.longitude, name: m.location?.name, address: m.location?.address } };
    case 'button': return { ...out, type: 'button', body: m.button?.text };
    case 'interactive': return { ...out, type: 'button', body: m.interactive?.button_reply?.title || m.interactive?.list_reply?.title };
    case 'reaction': return { ...out, type: 'reaction', body: m.reaction?.emoji ? `Reacted ${m.reaction.emoji}` : 'Removed a reaction' };
    default: return { ...out, body: m.errors?.[0]?.title || `Unsupported message type: ${m.type}` };
  }
}

async function inbound(ctx, cfg, number, m, profileName) {
  if (!m?.id || await WaMessage.exists({ tenantId: ctx.tenantId, waMessageId: m.id })) return; // Meta retries deliveries
  const phone = normalizePhone(`+${m.from}`);
  if (!phone) return;
  const at = m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date();
  const { thread, created } = await findOrCreateThread(ctx, number, phone, { name: profileName });
  const quietMs = thread.lastInboundAt ? at - thread.lastInboundAt : Infinity;
  const p = parseInbound(m);
  let msg;
  try {
    msg = await WaMessage.create({
      tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'in', status: 'received',
      type: p.type, body: p.body ? String(p.body).slice(0, 4096) : undefined, media: p.media, location: p.location,
      waMessageId: m.id, replyToWaId: m.context?.id, at,
    });
  } catch (e) {
    if (e?.code === 11000) return;
    throw e;
  }
  if (msg.media?.waMediaId && cfg.ready) await storeInboundMedia(ctx, cfg, msg);

  const wasUnread = thread.unread;
  const set = { lastMessageAt: new Date(), lastPreview: previewOf(msg), lastDirection: 'in', status: 'open', closedAt: null };
  if (!thread.lastInboundAt || at > thread.lastInboundAt) set.lastInboundAt = at;
  if (profileName && !thread.name) set.name = profileName;
  await WaThread.updateOne({ tenantId: ctx.tenantId, _id: thread._id }, { $set: set, $inc: { unread: 1 } });
  Object.assign(thread, set);

  // STOP / START keywords manage the bulk-message opt-out list.
  const word = String(msg.body || '').trim().toUpperCase();
  if (p.type === 'text' || p.type === 'button') {
    if (STOP_WORDS.includes(word)) {
      await WaOptOut.updateOne({ tenantId: ctx.tenantId, phone, deletedAt: null }, { $setOnInsert: { source: 'keyword', note: `Replied ${word}` } }, { upsert: true });
      await WaMessage.create({ tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'note', type: 'system', status: 'note', body: `The customer replied ${word}: this number will not get bulk messages any more.`, sentByName: 'WhatsApp' });
    } else if (START_WORDS.includes(word)) {
      const r = await WaOptOut.updateMany({ tenantId: ctx.tenantId, phone }, { $set: { deletedAt: new Date() } });
      if (r.modifiedCount) await WaMessage.create({ tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'note', type: 'system', status: 'note', body: `The customer replied ${word}: bulk messages are allowed again.`, sentByName: 'WhatsApp' });
    }
  }

  // Campaign result: the latest campaign message to this number (last 30 days) got a reply.
  const rec = await WaRecipient.findOne({ tenantId: ctx.tenantId, numberId: number._id, phone, status: 'sent', repliedAt: null, sentAt: { $gte: new Date(Date.now() - 30 * 864e5) } }).sort({ sentAt: -1 });
  if (rec) await WaRecipient.updateOne({ tenantId: ctx.tenantId, _id: rec._id }, { $set: { repliedAt: at } });

  // A number the CRM does not know yet becomes a lead (per-number setting); not for a STOP reply.
  if (!STOP_WORDS.includes(word)) {
    try {
      await autoLead(ctx, number, thread, profileName);
    } catch (err) {
      logger.error({ err, tenantId: String(ctx.tenantId) }, 'WhatsApp auto-lead failed');
    }
  }

  // The person the chat is assigned to, and only while they may still open this number: its preview is the customer's own words.
  if (thread.assigneeId && !wasUnread && await mayOpenNumber(ctx.tenantId, number, thread.assigneeId)) {
    await notify(ctx.tenantId, thread.assigneeId, { type: 'whatsapp.message', title: `WhatsApp from ${thread.name || `+${phone}`}`, body: previewOf(msg), link: `/whatsapp?t=${thread._id}` });
  }
  if (!STOP_WORDS.includes(word)) {
    try {
      await autoReply(ctx, { number, thread, inbound: msg, isNew: created, quietMs });
    } catch (err) {
      logger.error({ err }, 'WhatsApp auto-reply failed');
    }
  }
}

async function statusUpdate(ctx, s, retried = false) {
  if (!s?.id) return;
  const msg = await WaMessage.findOne({ tenantId: ctx.tenantId, waMessageId: s.id });
  if (!msg) {
    // The status can arrive a moment before our own save of Meta's message id: look once more.
    if (!retried) {
      await new Promise((r) => setTimeout(r, 1500));
      return statusUpdate(ctx, s, true);
    }
    return;
  }
  const at = s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date();
  const rec = {};
  if (s.status === 'failed') {
    const e = s.errors?.[0] || {};
    msg.status = 'failed';
    msg.failedAt = at;
    msg.error = { code: String(e.code ?? 'FAILED'), message: [e.title || e.message || 'Message failed', e.error_data?.details].filter(Boolean).join(' — ').slice(0, 500) };
    Object.assign(rec, { status: 'failed', msgStatus: 'failed', error: msg.error.message });
  } else if (RANK[s.status] !== undefined && msg.status !== 'failed') {
    if (RANK[s.status] > (RANK[msg.status] ?? -1)) msg.status = s.status;
    if (s.status === 'sent') msg.sentAt ||= at;
    if (s.status === 'delivered' || s.status === 'read') msg.deliveredAt ||= at;
    if (s.status === 'read') msg.readAt ||= at;
    rec.msgStatus = msg.status;
    if (msg.deliveredAt) rec.deliveredAt = msg.deliveredAt;
    if (msg.readAt) rec.readAt = msg.readAt;
  }
  if (s.conversation?.id) msg.conversation = { id: s.conversation.id, category: s.pricing?.category || s.conversation.origin?.type, billable: s.pricing?.billable };
  await msg.save();
  if (msg.campaignId && Object.keys(rec).length) await WaRecipient.updateOne({ tenantId: ctx.tenantId, waMessageId: s.id }, { $set: rec });
}

async function templateStatus(ctx, wabaId, v) {
  const or = [{ metaId: String(v.message_template_id || '') }];
  if (v.message_template_name) or.push({ wabaId: String(wabaId || ''), name: v.message_template_name, language: v.message_template_language });
  const tpl = await WaTemplate.findOne({ tenantId: ctx.tenantId, $or: or });
  if (!tpl || !v.event) return;
  tpl.status = String(v.event).toUpperCase();
  tpl.reason = v.reason && v.reason !== 'NONE' ? String(v.reason) : undefined;
  await tpl.save();
  if (tpl.submittedBy) {
    await notify(ctx.tenantId, tpl.submittedBy, { type: 'whatsapp.template', title: `Template ${tpl.name}: ${tpl.status.toLowerCase()}`, body: tpl.reason || undefined, link: '/whatsapp/templates' });
  }
}
