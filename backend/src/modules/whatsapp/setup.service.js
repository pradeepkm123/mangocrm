import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { findScoped, assertTenantUser, resolveRange, lastMonths } from '../../services/helpers.js';
import { setSetting, getSecret, setSecret } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { randomToken } from '../../utils/crypto.js';
import mongoose from 'mongoose';
import { WaNumber, WaMessage, WaThread } from './model.js';
import { KEY, loadSettings, loadConfig, requireReady, publicBaseUrl } from './config.js';
import { visibleNumbers } from './common.js';
import * as graph from './graph.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'whatsapp' });
const webhookPath = (hookKey) => `/api/v1/whatsapp/webhook/${hookKey}`;

/** A saved secret as shown in the UI: dots and, for long values, the last 4 characters. Never the value. */
export const maskSecret = (s) => (s ? `••••${String(s).length >= 12 ? String(s).slice(-4) : ''}` : null);

const numberJson = (n, { full = false, mainWabaId = null, chats } = {}) => ({
  id: String(n._id), label: n.label, displayNumber: n.displayNumber, enabled: n.enabled, sample: n.sample,
  ready: Boolean(!n.sample && n.enabled && n.phoneNumberId),
  ...(full ? {
    phoneNumberId: n.phoneNumberId, wabaId: n.wabaId, access: n.access, memberIds: (n.memberIds || []).map(String),
    autoLead: n.autoLead !== false, defaultAssigneeId: n.defaultAssigneeId ? String(n.defaultAssigneeId) : null,
    auto: n.auto, verifiedName: n.verifiedName, qualityRating: n.qualityRating, lastTest: n.lastTest,
    branchIds: (n.branchIds || []).map(String),
    // A WhatsApp Business Account of its own, other than the main one in settings.
    ownAccount: Boolean(n.wabaId && n.wabaId !== mainWabaId),
    ...(chats !== undefined ? { chats } : {}),
  } : {}),
});

/** What every WhatsApp page needs: is it connected, which numbers can I use, what may I do. */
export async function status(ctx) {
  const [cfg, numbers] = await Promise.all([loadConfig(ctx), visibleNumbers(ctx)]);
  return {
    configured: cfg.ready,
    canReceive: Boolean(cfg.appSecret),
    numbers: numbers.map((n) => numberJson(n)),
    chatVisibility: cfg.settings.chatVisibility,
    defaultCountryCode: cfg.settings.defaultCountryCode,
    can: { send: can(ctx, 'whatsapp.send'), bulk: can(ctx, 'whatsapp.bulk'), templates: can(ctx, 'whatsapp.templates'), manage: can(ctx, 'whatsapp.manage'), leads: can(ctx, 'leads.create') },
  };
}

/** Chats per number (open and closed, not deleted). */
async function chatCounts(ctx) {
  const rows = await WaThread.aggregate([{ $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), deletedAt: null } }, { $group: { _id: '$numberId', n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/**
 * Setup screen data. Secrets are never returned: only whether they are saved and a masked hint
 * ("••••ZDZD"). The callback URL is built from the server's public address (PUBLIC_API_URL, else
 * Render's RENDER_EXTERNAL_URL, else APP_URL) — Meta must be able to reach it over HTTPS.
 */
export async function getSettings(ctx) {
  const s = await loadSettings(ctx);
  const secret = await getSecret(ctx, KEY);
  const [numbers, chats] = await Promise.all([WaNumber.find({ tenantId: ctx.tenantId }).sort({ createdAt: 1 }), chatCounts(ctx)]);
  const mainWabaId = s.wabaId || null;
  const base = publicBaseUrl();
  return {
    hasAccessToken: Boolean(secret?.accessToken),
    hasAppSecret: Boolean(secret?.appSecret),
    accessTokenHint: maskSecret(secret?.accessToken),
    appSecretHint: maskSecret(secret?.appSecret),
    wabaId: mainWabaId,
    graphVersion: s.graphVersion,
    defaultCountryCode: s.defaultCountryCode,
    chatVisibility: s.chatVisibility,
    bulkMonthlyLimit: s.bulkMonthlyLimit,
    templateMonthlyLimit: s.templateMonthlyLimit,
    verifyToken: s.verifyToken,
    webhookPath: webhookPath(s.hookKey),
    webhookUrl: base ? `${base}${webhookPath(s.hookKey)}` : null,
    lastEventAt: s.lastEventAt || null,
    lastSignatureFailAt: s.lastSignatureFailAt || null,
    lastSignatureFailReason: s.lastSignatureFailReason || null,
    numbers: numbers.map((n) => numberJson(n, { full: true, mainWabaId, chats: chats.get(String(n._id)) || 0 })),
  };
}

/**
 * The main WhatsApp Business Account changed: numbers that used the previous main account (or had
 * none) move to the new one. Numbers with an account of their own keep it.
 */
async function moveToMainAccount(ctx, prev, next) {
  if (!next || prev === next) return 0;
  const r = await WaNumber.updateMany(
    { tenantId: ctx.tenantId, sample: { $ne: true }, $or: [{ wabaId: { $in: [null, ''] } }, { wabaId: { $exists: false } }, ...(prev ? [{ wabaId: prev }] : [])] },
    { $set: { wabaId: next } },
  );
  return r.modifiedCount;
}

/** Save connection settings. Secrets are replaced only when a new value is given; empty means "keep". */
export async function updateSettings(ctx, input) {
  const { accessToken, appSecret, ...plain } = input;
  if (plain.wabaId !== undefined) {
    const prev = (await loadSettings(ctx)).wabaId || null;
    plain.wabaId = plain.wabaId || null;
    await moveToMainAccount(ctx, prev, plain.wabaId);
  }
  if (Object.keys(plain).length) await setSetting(ctx, KEY, plain);
  if (accessToken || appSecret) {
    const prev = (await getSecret(ctx, KEY)) || {};
    await setSecret(ctx, KEY, { ...prev, ...(accessToken ? { accessToken } : {}), ...(appSecret ? { appSecret } : {}) });
  }
  const changedKeys = [...Object.keys(plain), ...(accessToken ? ['accessToken'] : []), ...(appSecret ? ['appSecret'] : [])];
  await audit(ctx, 'whatsapp.settings', { entity: 'Setting', summary: `Updated WhatsApp settings (${changedKeys.join(', ') || 'no changes'})` });
  changed(ctx);
  return getSettings(ctx);
}

export async function clearCredentials(ctx) {
  await setSecret(ctx, KEY, null);
  await audit(ctx, 'whatsapp.disconnect', { entity: 'Setting', summary: 'Removed the WhatsApp access token and app secret' });
  changed(ctx);
  return getSettings(ctx);
}

/** New webhook URL key and verify token (the old URL stops working at once). */
export async function rotateWebhook(ctx) {
  await setSetting(ctx, KEY, { hookKey: randomToken(18), verifyToken: randomToken(18) });
  await audit(ctx, 'whatsapp.webhook_rotate', { entity: 'Setting', summary: 'Generated a new WhatsApp webhook URL and verify token' });
  return getSettings(ctx);
}

/** Ask Meta about every number and account. Reports Meta's real answers; nothing is assumed. */
export async function testConnection(ctx) {
  const cfg = await requireReady(ctx);
  const numbers = await WaNumber.find({ tenantId: ctx.tenantId, sample: { $ne: true } }).sort({ createdAt: 1 });
  const out = { numbers: [], accounts: [], appSecret: Boolean(cfg.appSecret) };
  for (const n of numbers) {
    if (!n.phoneNumberId) {
      out.numbers.push({ id: String(n._id), label: n.label, ok: false, error: 'No phone number ID saved' });
      continue;
    }
    try {
      const r = await graph.getPhoneNumber(cfg, n.phoneNumberId);
      Object.assign(n, { verifiedName: r.verified_name, qualityRating: r.quality_rating, lastTest: { at: new Date(), ok: true, error: null } });
      if (!n.displayNumber && r.display_phone_number) n.displayNumber = r.display_phone_number;
      out.numbers.push({ id: String(n._id), label: n.label, ok: true, displayNumber: r.display_phone_number, verifiedName: r.verified_name, qualityRating: r.quality_rating, nameStatus: r.name_status });
    } catch (e) {
      n.lastTest = { at: new Date(), ok: false, error: e.message };
      out.numbers.push({ id: String(n._id), label: n.label, ok: false, error: e.message });
    }
    await n.save();
  }
  for (const wabaId of [...new Set([cfg.settings.wabaId, ...numbers.map((n) => n.wabaId)].filter(Boolean))]) {
    try {
      const r = await graph.getSubscribedApps(cfg, wabaId);
      const apps = r.data || [];
      out.accounts.push({ wabaId, ok: apps.length > 0, subscribedApps: apps.length, ...(apps.length ? {} : { error: 'No app is subscribed to this account’s webhooks. Subscribe your app in the Meta app dashboard.' }) });
    } catch (e) {
      out.accounts.push({ wabaId, ok: false, error: e.message });
    }
  }
  out.ok = out.numbers.length > 0 && out.numbers.every((x) => x.ok) && out.accounts.every((x) => x.ok);
  await audit(ctx, 'whatsapp.test', { entity: 'Setting', summary: `Tested the WhatsApp connection: ${out.ok ? 'OK' : 'problems found'}` });
  return out;
}

async function cleanNumber(ctx, data) {
  const d = { ...data };
  if (d.defaultAssigneeId) await assertTenantUser(ctx, d.defaultAssigneeId, 'Default person');
  if (d.memberIds) {
    for (const uid of d.memberIds) await assertTenantUser(ctx, uid, 'Member');
    d.memberIds = [...new Set(d.memberIds)];
  }
  if (d.branchIds) {
    d.branchIds = [...new Set(d.branchIds.map(String))];
    const Branch = mongoose.models.Branch;
    const found = Branch && d.branchIds.length ? await Branch.countDocuments({ tenantId: ctx.tenantId, _id: { $in: d.branchIds }, active: true }) : 0;
    if (d.branchIds.length && found !== d.branchIds.length) throw ApiError.badRequest('Branch not found');
  }
  return d;
}

/** Numbers without an account of their own use the main WhatsApp Business Account from settings. */
async function withMainAccount(ctx, n) {
  if (n.sample || n.wabaId) return n.wabaId || null;
  const main = (await loadSettings(ctx)).wabaId || null;
  if (main) n.wabaId = main;
  return main;
}

export async function createNumber(ctx, data) {
  const n = new WaNumber({ ...(await cleanNumber(ctx, data)), tenantId: ctx.tenantId });
  await withMainAccount(ctx, n);
  await n.save();
  await audit(ctx, 'whatsapp.number_add', { entity: 'WaNumber', entityId: n._id, summary: `Added WhatsApp number ${n.label}` });
  changed(ctx);
  return numberJson(n, { full: true, mainWabaId: (await loadSettings(ctx)).wabaId || null, chats: 0 });
}

export async function updateNumber(ctx, id, data) {
  const n = await findScoped(WaNumber, ctx, id);
  if (n.sample && (data.phoneNumberId || data.wabaId)) throw ApiError.badRequest('The sample number holds demo chats only. Add a new number for your real WhatsApp account.');
  const d = await cleanNumber(ctx, data);
  if (d.auto) d.auto = { ...(n.toObject().auto || {}), ...d.auto };
  Object.assign(n, d);
  await withMainAccount(ctx, n);
  await n.save();
  await audit(ctx, 'whatsapp.number_edit', { entity: 'WaNumber', entityId: n._id, summary: `Updated WhatsApp number ${n.label}` });
  changed(ctx);
  return numberJson(n, { full: true, mainWabaId: (await loadSettings(ctx)).wabaId || null, chats: (await chatCounts(ctx)).get(String(n._id)) || 0 });
}

export async function removeNumber(ctx, id) {
  const n = await findScoped(WaNumber, ctx, id);
  n.deletedAt = new Date();
  n.deletedBy = ctx.userId;
  await n.save();
  await audit(ctx, 'whatsapp.number_remove', { entity: 'WaNumber', entityId: n._id, summary: `Removed WhatsApp number ${n.label}` });
  changed(ctx);
}

/**
 * Usage per number for a month, from stored messages: messages received and sent, template and
 * bulk messages, failures, and Meta conversations (ids and pricing categories from status webhooks).
 */
export async function usage(ctx, { month } = {}) {
  const numbers = await visibleNumbers(ctx);
  const ids = numbers.map((n) => n._id);
  const { keys } = lastMonths(6);
  const m = month || keys[keys.length - 1];
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const { from, to } = resolveRange({ range: 'custom', from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` });
  const base = { tenantId: ctx.tenantId, numberId: { $in: ids }, direction: { $in: ['in', 'out'] } };
  const sentOk = { $in: ['$status', ['sent', 'delivered', 'read']] };
  const [byNumber, convs, series] = await Promise.all([
    WaMessage.aggregate([
      { $match: { ...base, createdAt: { $gte: from, $lt: to } } },
      {
        $group: {
          _id: '$numberId',
          received: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, 1, 0] } },
          sent: { $sum: { $cond: [{ $and: [{ $eq: ['$direction', 'out'] }, sentOk] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
          templates: { $sum: { $cond: [{ $and: [{ $eq: ['$type', 'template'] }, sentOk] }, 1, 0] } },
          bulk: { $sum: { $cond: [{ $and: [{ $ne: [{ $ifNull: ['$campaignId', null] }, null] }, sentOk] }, 1, 0] } },
          // Free replies: anything but a template, sent inside the 24-hour window (auto-replies included).
          free: { $sum: { $cond: [{ $and: [{ $eq: ['$direction', 'out'] }, { $ne: ['$type', 'template'] }, sentOk] }, 1, 0] } },
          // Paid templates sent from chats and tests (bulk campaign messages are counted under bulk).
          chatTemplates: { $sum: { $cond: [{ $and: [{ $eq: ['$type', 'template'] }, { $eq: [{ $ifNull: ['$campaignId', null] }, null] }, sentOk] }, 1, 0] } },
          chats: { $addToSet: '$threadId' },
        },
      },
    ]),
    WaMessage.aggregate([
      { $match: { ...base, direction: 'out', createdAt: { $gte: from, $lt: to }, 'conversation.id': { $type: 'string' } } },
      { $group: { _id: { n: '$numberId', c: '$conversation.id' }, category: { $first: '$conversation.category' }, billable: { $max: '$conversation.billable' } } },
      { $group: { _id: { n: '$_id.n', category: '$category' }, conversations: { $sum: 1 }, billable: { $sum: { $cond: ['$billable', 1, 0] } } } },
    ]),
    WaMessage.aggregate([
      { $match: { ...base, createdAt: { $gte: lastMonths(6).from } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'Asia/Kolkata' } }, received: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, 1, 0] } }, sent: { $sum: { $cond: [{ $and: [{ $eq: ['$direction', 'out'] }, sentOk] }, 1, 0] } } } },
    ]),
  ]);
  const rows = numbers.map((n) => {
    const r = byNumber.find((x) => String(x._id) === String(n._id)) || {};
    const c = convs.filter((x) => String(x._id.n) === String(n._id));
    return {
      number: numberJson(n),
      received: r.received || 0, sent: r.sent || 0, failed: r.failed || 0, templates: r.templates || 0, bulk: r.bulk || 0, chats: r.chats?.length || 0,
      free: r.free || 0, chatTemplates: r.chatTemplates || 0,
      conversations: c.reduce((a, x) => a + x.conversations, 0),
      billable: c.reduce((a, x) => a + x.billable, 0),
      byCategory: Object.fromEntries(c.map((x) => [x._id.category || 'unknown', x.conversations])),
    };
  });
  return {
    month: m,
    months: keys,
    numbers: rows,
    series: keys.map((k) => ({ month: k, received: series.find((s) => s._id === k)?.received || 0, sent: series.find((s) => s._id === k)?.sent || 0 })),
  };
}

