import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { assertFiles, readFileBuffer, linkFiles } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { WaMessage, WaThread, WaTemplate } from './model.js';
import { loadConfig, loadSettings, requireReady, fillParams } from './config.js';
import { loadThread, windowOpen, previewOf } from './common.js';
import { assertTemplateAllowance } from './limits.service.js';
import { assertTemplatePhoto } from './template.service.js';
import * as graph from './graph.js';

/** WhatsApp Cloud API media types for a stored file's mime type (null = WhatsApp does not accept it). */
const DOCS = [
  'application/pdf', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
export function waMediaType(mime) {
  if (/^image\/(jpeg|png)$/.test(mime)) return 'image';
  if (/^video\/(mp4|3gpp)$/.test(mime)) return 'video';
  if (/^audio\/(aac|mp4|mpeg|amr|ogg)$/.test(mime)) return 'audio';
  if (DOCS.includes(mime)) return 'document';
  return null;
}

/** The number must be real, switched on and have a phone number ID before anything is sent. */
export function assertSendable(number) {
  if (!number) throw ApiError.notFound('WhatsApp number not found');
  if (number.sample) throw new ApiError(409, 'SAMPLE_NUMBER', 'This is a sample number with demo chats. Connect a real WhatsApp number to send messages.');
  if (!number.enabled) throw new ApiError(409, 'NUMBER_DISABLED', `The ${number.label} number is switched off.`);
  if (!number.phoneNumberId) throw new ApiError(409, 'NUMBER_INCOMPLETE', `The ${number.label} number has no Meta phone number ID yet.`);
}

/** Template message payload (text header or photo header + body parameters). `photoId`: Meta media id of the header photo. */
export function templatePayload(tpl, params = [], headerParams = [], photoId = null) {
  const components = [];
  if (photoId) components.push({ type: 'header', parameters: [{ type: 'image', image: { id: photoId } }] });
  else if (headerParams.length) components.push({ type: 'header', parameters: headerParams.map((text) => ({ type: 'text', text })) });
  if (params.length) components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) });
  return { type: 'template', template: { name: tpl.name, language: { code: tpl.language }, ...(components.length ? { components } : {}) } };
}

/**
 * The photo for a template with a photo header: one the sender picked (their own upload) or the
 * photo stored with the template. Templates synced from Meta have no stored photo, so one must be picked.
 */
export async function templatePhoto(ctx, tpl, pickedId) {
  if (pickedId) return assertTemplatePhoto(ctx, pickedId);
  if (!tpl.header?.fileId) throw ApiError.badRequest(`Pick a photo for the top of ${tpl.name}: this template's photo is not stored in the CRM`);
  return assertTemplatePhoto(ctx, tpl.header.fileId, { ownOnly: false });
}

/**
 * A picture or file sent into a chat goes with the chat (whoever may open the chat may open it: services/file-guards.js), except
 * one that belongs to a template or a campaign: that one is only used here and stays with its owner.
 */
const linkToChat = (ctx, file, thread) => (['WaTemplate', 'WaCampaign'].includes(file.ref?.kind) ? null : linkFiles(ctx, [file._id], { kind: 'WaThread', id: thread._id }));

/** The text the customer sees for a template (stored as the message body). */
export function renderTemplate(tpl, params = [], headerParams = []) {
  const head = tpl.header?.format === 'TEXT' && tpl.header.text ? `*${fillParams(tpl.header.text, headerParams)}*\n` : '';
  return `${head}${fillParams(tpl.body, params)}${tpl.footer ? `\n${tpl.footer}` : ''}`.slice(0, 4096);
}

export function checkTemplateParams(tpl, params = [], headerParams = []) {
  if (!tpl) throw ApiError.badRequest('Choose an approved template of this number’s WhatsApp account');
  if (tpl.header?.format && !['TEXT', 'IMAGE'].includes(tpl.header.format)) throw ApiError.badRequest('Templates with a video, document or location header cannot be sent from the CRM yet');
  if (params.length !== tpl.paramCount || params.some((p) => !String(p).trim())) throw ApiError.badRequest(`Fill in all ${tpl.paramCount} blank(s) of the template`);
  if (headerParams.length !== tpl.headerParamCount || headerParams.some((p) => !String(p).trim())) throw ApiError.badRequest('Fill in the template header blank');
}

/**
 * Send one stored outbound message through the Graph API. The message is saved as "sending"
 * first; it becomes "sent" only when Meta accepts it (and gets Meta's message id), otherwise
 * "failed" with Meta's error text.
 */
export async function dispatch(ctx, { cfg, number, thread, message, payload, upload }) {
  const m = message;
  m.status = 'sending';
  m.error = undefined;
  await m.save();
  try {
    let p = payload;
    if (upload) {
      const { id } = await graph.uploadMedia(cfg, number.phoneNumberId, upload);
      p = upload.build(id);
    }
    const r = await graph.sendMessage(cfg, number.phoneNumberId, { to: thread.phone, ...p, ...(m.replyToWaId ? { context: { message_id: m.replyToWaId } } : {}) });
    const wamid = r.messages?.[0]?.id;
    if (!wamid) throw new graph.GraphError(200, { message: 'Meta did not return a message id' });
    m.waMessageId = wamid;
    m.status = 'sent';
    m.sentAt = new Date();
    m.failedAt = undefined;
  } catch (e) {
    m.status = 'failed';
    m.error = { code: e.code || 'ERROR', message: String(e.message || 'Sending failed').slice(0, 500) };
    m.failedAt = new Date();
  }
  await m.save();
  await WaThread.updateOne({ tenantId: ctx.tenantId, _id: thread._id }, { $set: { lastMessageAt: new Date(), lastPreview: previewOf(m), lastDirection: 'out' } });
  // The first real answer from the business takes the chat out of the New list (auto-replies do not).
  if (m.status === 'sent' && !m.auto) await WaThread.updateOne({ tenantId: ctx.tenantId, _id: thread._id, repliedAt: null }, { $set: { repliedAt: m.sentAt } });
  return m;
}

/** Build the provider payload for a stored outbound message (used for first sends and retries). */
async function prepare(ctx, number, m) {
  if (m.type === 'text') return { payload: { type: 'text', text: { body: m.body, preview_url: /https?:\/\//.test(m.body || '') } } };
  if (m.type === 'template') {
    const tpl = await WaTemplate.findOne({ tenantId: ctx.tenantId, wabaId: number.wabaId, name: m.template.name, language: m.template.language, status: 'APPROVED' });
    if (!tpl) throw ApiError.badRequest(`The template ${m.template.name} is no longer approved for this number`);
    const all = m.template.params || [];
    const params = all.slice(tpl.headerParamCount), head = all.slice(0, tpl.headerParamCount);
    if (tpl.header?.format === 'IMAGE') {
      // The photo stored on the message is uploaded to the number first; its media id goes in the header.
      if (!m.fileId) throw ApiError.badRequest('This template needs a photo at the top');
      const { file, buffer } = await readFileBuffer(ctx, m.fileId);
      return { upload: { buffer, mime: file.mime, name: file.name, build: (id) => templatePayload(tpl, params, head, id) } };
    }
    return { payload: templatePayload(tpl, params, head) };
  }
  if (m.fileId) {
    const { file, buffer } = await readFileBuffer(ctx, m.fileId);
    const kind = waMediaType(file.mime);
    if (!kind) throw ApiError.badRequest(`WhatsApp does not accept ${file.mime} files`);
    return {
      upload: {
        buffer, mime: file.mime, name: file.name,
        build: (id) => ({ type: kind, [kind]: { id, ...(m.body && kind !== 'audio' ? { caption: m.body } : {}), ...(kind === 'document' ? { filename: file.name } : {}) } }),
      },
    };
  }
  throw ApiError.badRequest('Nothing to send');
}

/**
 * Send from the inbox: text, one attachment (with optional caption) or an approved template.
 * Free-form messages are allowed only inside the 24-hour customer-service window; outside it the
 * server refuses with TEMPLATE_REQUIRED.
 */
export async function sendFromThread(ctx, threadId, input) {
  const settings = await loadSettings(ctx);
  const { thread, number } = await loadThread(ctx, threadId, settings);
  assertSendable(number);
  const cfg = await requireReady(ctx);

  let replyToWaId;
  if (input.replyToId) {
    const r = await WaMessage.findOne({ tenantId: ctx.tenantId, threadId: thread._id, _id: assertId(input.replyToId) });
    if (!r?.waMessageId) throw ApiError.badRequest('That message cannot be replied to');
    replyToWaId = r.waMessageId;
  }

  const base = { tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'out', status: 'sending', sentBy: ctx.userId, sentByName: ctx.userName, replyToWaId };
  let m;
  if (input.template) {
    const { templateId, params = [], headerParams = [] } = input.template;
    const tpl = await WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(templateId), wabaId: number.wabaId || '__none__', status: 'APPROVED' });
    checkTemplateParams(tpl, params, headerParams);
    const photo = tpl.header?.format === 'IMAGE' ? await templatePhoto(ctx, tpl, input.template.headerFileId) : null;
    await assertTemplateAllowance(ctx, 1);
    m = new WaMessage({
      ...base, type: 'template', body: renderTemplate(tpl, params, headerParams), template: { name: tpl.name, language: tpl.language, category: tpl.category, params: [...headerParams, ...params] },
      ...(photo ? { fileId: photo._id, media: { mime: photo.mime, name: photo.name, size: photo.size } } : {}),
    });
    if (photo) await linkToChat(ctx, photo, thread);
  } else {
    if (!windowOpen(thread)) {
      throw new ApiError(409, 'TEMPLATE_REQUIRED', thread.lastInboundAt
        ? 'More than 24 hours have passed since the customer last wrote. Only an approved template can be sent now.'
        : 'This customer has not messaged this number yet. Start the conversation with an approved template.');
    }
    if (input.fileId) {
      const [file] = await assertFiles(ctx, [input.fileId], { purpose: 'whatsapp.' });
      const kind = waMediaType(file.mime);
      if (!kind) throw ApiError.badRequest(`WhatsApp does not accept ${file.mime} files. Send a JPG/PNG photo, MP4 video, PDF or Office document.`);
      if (kind === 'audio' && input.text) throw ApiError.badRequest('Audio messages cannot have a caption');
      m = new WaMessage({ ...base, type: kind, body: input.text || undefined, fileId: file._id, media: { mime: file.mime, name: file.name, size: file.size } });
      await linkToChat(ctx, file, thread);
    } else {
      if (!input.text?.trim()) throw ApiError.badRequest('Write a message');
      m = new WaMessage({ ...base, type: 'text', body: input.text });
    }
  }
  const prep = await prepare(ctx, number, m);
  await dispatch(ctx, { cfg, number, thread, message: m, ...prep });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'whatsapp' });
  if (m.status === 'failed') throw new ApiError(502, 'PROVIDER_REJECTED', `WhatsApp did not accept the message: ${m.error.message}`, { message: m.toJSON() });
  return m;
}

/** Retry a failed outbound message in place (the 24-hour rule is checked again for free-form messages). */
export async function retry(ctx, messageId) {
  const m = await WaMessage.findOne({ tenantId: ctx.tenantId, _id: assertId(messageId), direction: 'out' });
  if (!m) throw ApiError.notFound('Message not found');
  const settings = await loadSettings(ctx);
  const { thread, number } = await loadThread(ctx, m.threadId, settings);
  if (m.status !== 'failed') throw ApiError.badRequest('Only failed messages can be retried');
  assertSendable(number);
  const cfg = await requireReady(ctx);
  if (m.type !== 'template' && !windowOpen(thread)) throw new ApiError(409, 'TEMPLATE_REQUIRED', 'The 24-hour window has closed. Send an approved template instead.');
  if (m.type === 'template') await assertTemplateAllowance(ctx, 1);
  const prep = await prepare(ctx, number, m);
  m.sentBy = ctx.userId;
  m.sentByName = ctx.userName;
  await dispatch(ctx, { cfg, number, thread, message: m, ...prep });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'whatsapp' });
  if (m.status === 'failed') throw new ApiError(502, 'PROVIDER_REJECTED', `WhatsApp did not accept the message: ${m.error.message}`, { message: m.toJSON() });
  return m;
}

/** Business hours check in IST: { days: [0-6], from: 'HH:MM', to: 'HH:MM' }. */
export function insideHours(hours, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const hhmm = `${get('hour') === '24' ? '00' : get('hour')}:${get('minute')}`;
  if (!(hours.days || []).includes(day)) return false;
  return hhmm >= (hours.from || '00:00') && hhmm < (hours.to || '23:59');
}

/**
 * Optional auto-replies after an inbound message: a keyword reply, else a welcome message (new chat
 * or first message after 24 hours of quiet), else an away message outside business hours (at most
 * once every 12 hours per chat). Sent through the provider only when it is configured; the window
 * is always open right after the customer's message.
 */
export async function autoReply(ctx, { number, thread, inbound, isNew, quietMs }) {
  const auto = number.auto || {};
  if (number.sample || !number.enabled || !number.phoneNumberId || inbound.direction !== 'in') return null;
  const text = String(inbound.body || '').trim().toLowerCase();
  let reply = null;
  const kw = (auto.keywords || []).find((k) => k.keyword && k.reply && text && (text === k.keyword.toLowerCase() || new RegExp(`\\b${k.keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)));
  if (kw) reply = kw.reply;
  else if (auto.welcome?.enabled && auto.welcome.text && (isNew || quietMs >= 24 * 3600 * 1000)) reply = auto.welcome.text;
  else if (auto.away?.enabled && auto.away.text && !insideHours(auto.away)) {
    const recent = await WaMessage.exists({ tenantId: ctx.tenantId, threadId: thread._id, auto: true, createdAt: { $gte: new Date(Date.now() - 12 * 3600 * 1000) } });
    if (!recent) reply = auto.away.text;
  }
  if (!reply) return null;
  const cfg = await loadConfig(ctx);
  if (!cfg.ready) return null;
  const m = new WaMessage({ tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'out', type: 'text', body: reply, status: 'sending', auto: true, sentByName: 'Auto-reply' });
  return dispatch(ctx, { cfg, number, thread, message: m, payload: { type: 'text', text: { body: reply } } });
}
