import { Lead, User } from '../../models/index.js';
import { LEAD_STAGES } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { can, assertId } from '../../middleware/auth.js';
import { findScoped, assertTenantUser } from '../../services/helpers.js';
import { loadFiles, saveFile } from '../../services/files.service.js';
import * as leads from '../../services/lead.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { setSetting } from '../../services/settings.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { openableIds } from '../../services/openable.js';
import { WaThread, WaMessage, WaLabel, WaQuickReply, WaOptOut } from './model.js';
import { KEY, loadSettings, loadConfig, normalizePhone, phoneRegex, crmPhone, notConfigured } from './config.js';
import { visibleNumbers, threadScope, loadThread, threadJson, THREAD_POP, findOrCreateThread, userCanSeeNumber, previewOf, matchRecords } from './common.js';
import * as graph from './graph.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'whatsapp' });

const TABS = {
  // Open chats the customer wrote in that nobody has answered yet: the last message is theirs, or
  // an auto-reply (which is not an answer). A person's reply or a campaign message takes it out.
  new: { status: 'open', lastInboundAt: { $ne: null }, repliedAt: null },
  open: { status: 'open' },
  mine: (ctx) => ({ status: 'open', $or: [{ assigneeId: ctx.userId }, { helperIds: ctx.userId }] }),
  unassigned: { status: 'open', assigneeId: null },
  closed: { status: 'closed' },
  all: {},
};

/**
 * `repliedAt` is new: fill it once per organisation from the messages already stored, so chats
 * answered before it existed do not show as New.
 */
async function backfillReplied(ctx, settings) {
  if (settings.repliedBackfill) return;
  const rows = await WaMessage.aggregate([
    { $match: { tenantId: ctx.tenantId, direction: 'out', auto: { $ne: true }, status: { $in: ['sent', 'delivered', 'read'] } } },
    { $group: { _id: '$threadId', at: { $min: '$createdAt' } } },
  ]);
  for (const r of rows) await WaThread.updateOne({ tenantId: ctx.tenantId, _id: r._id, repliedAt: null }, { $set: { repliedAt: r.at } });
  await setSetting(ctx, KEY, { repliedBackfill: true });
}

/** Unread messages across the chats this person can see (main-menu badge). */
export async function unreadTotal(ctx) {
  const settings = await loadSettings(ctx);
  const numbers = await visibleNumbers(ctx);
  if (!numbers.length) return { unread: 0 };
  const scope = threadScope(ctx, numbers, settings.chatVisibility);
  const [row] = await WaThread.aggregate([
    { $match: { ...scope, tenantId: ctx.tenantId, deletedAt: null, status: { $ne: 'closed' }, unread: { $gt: 0 } } },
    { $group: { _id: null, n: { $sum: '$unread' } } },
  ]);
  return { unread: row?.n || 0 };
}

/** Chat list with tab counts and unread counts per number (chats and messages). */
export async function listThreads(ctx, q) {
  const settings = await loadSettings(ctx);
  await backfillReplied(ctx, settings);
  const numbers = await visibleNumbers(ctx);
  const scope = threadScope(ctx, numbers, settings.chatVisibility);
  const base = { ...scope };
  if (q.numberId) base.numberId = numbers.some((n) => String(n._id) === q.numberId) ? assertId(q.numberId) : assertId('0'.repeat(24));
  const filters = { ...base };
  if (q.labelId) filters.labelIds = assertId(q.labelId);
  if (q.assigneeId) filters.assigneeId = q.assigneeId === 'none' ? null : assertId(q.assigneeId);
  if (q.unread) filters.unread = { $gt: 0 };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const digits = q.q.replace(/\D/g, '');
    filters.$and = [{ $or: [{ name: rx }, ...(digits.length >= 3 ? [{ phone: new RegExp(escapeRegex(digits)) }] : [])] }];
  }
  // A lead's chats (lead panel): linked to the lead, or with its number. Visibility still applies.
  if (q.leadId || q.phone) {
    const e164 = q.phone ? normalizePhone(q.phone, settings.defaultCountryCode) : null;
    const either = [...(q.leadId ? [{ leadId: assertId(q.leadId) }] : []), ...(e164 ? [{ phone: e164 }] : [])];
    filters.$and = [...(filters.$and || []), { $or: either.length ? either : [{ _id: null }] }];
  }
  // The tab condition goes into $and, so its own $or (Mine) cannot replace the visibility $or.
  const tabOf = (k) => ({ ...filters, $and: [...(filters.$and || []), typeof TABS[k] === 'function' ? TABS[k](ctx) : TABS[k]] });
  const tab = TABS[q.tab] ? q.tab : 'open';
  const paging = parsePaging(q, { defaultLimit: 40, maxLimit: 100 });
  const listFilter = tabOf(tab);
  const [items, total, counts, unread] = await Promise.all([
    WaThread.find(listFilter).sort({ lastMessageAt: -1 }).skip(paging.skip).limit(paging.limit).populate(THREAD_POP),
    WaThread.countDocuments(listFilter),
    Promise.all(Object.keys(TABS).map(async (k) => [k, await WaThread.countDocuments(tabOf(k))])),
    WaThread.aggregate([{ $match: { ...scope, deletedAt: null, unread: { $gt: 0 } } }, { $group: { _id: '$numberId', n: { $sum: '$unread' }, chats: { $sum: 1 } } }]),
  ]);
  return {
    data: items.map((t) => threadJson(t, numbers)),
    meta: {
      ...pageMeta(total, paging),
      tabs: Object.fromEntries(counts),
      unread: Object.fromEntries(unread.map((u) => [String(u._id), u.chats])),
      unreadMessages: Object.fromEntries(unread.map((u) => [String(u._id), u.n])),
    },
  };
}

async function messagesJson(ctx, msgs) {
  const files = await loadFiles(ctx, msgs.filter((m) => m.fileId).map((m) => m.fileId));
  const byFile = new Map(files.map((f) => [f.id, f]));
  const quotedIds = [...new Set(msgs.map((m) => m.replyToWaId).filter(Boolean))];
  const quoted = quotedIds.length ? await WaMessage.find({ tenantId: ctx.tenantId, waMessageId: { $in: quotedIds } }).select('waMessageId body type direction media') : [];
  const byWa = new Map(quoted.map((q) => [q.waMessageId, q]));
  return msgs.map((m) => {
    const j = m.toJSON();
    j.file = m.fileId ? byFile.get(String(m.fileId)) || null : null;
    const qm = m.replyToWaId && byWa.get(m.replyToWaId);
    j.replyTo = qm ? { id: String(qm._id), direction: qm.direction, preview: previewOf(qm) } : null;
    return j;
  });
}

/** A chat can be linked to another person's lead or another branch's customer: marked, so no link is drawn to it. */
async function markOpen(ctx, json) {
  const [leads, customers] = await Promise.all([openableIds(ctx, 'lead', [json.lead?.id]), openableIds(ctx, 'customer', [json.customer?.id])]);
  return {
    ...json,
    lead: json.lead && !leads.has(json.lead.id) ? { ...json.lead, open: false } : json.lead,
    customer: json.customer && !customers.has(json.customer.id) ? { ...json.customer, open: false } : json.customer,
  };
}

/** One chat with a page of messages (newest last). `before` pages back; `after` returns only newer ones. */
export async function getThread(ctx, id, { before, after, limit = 40 } = {}) {
  const settings = await loadSettings(ctx);
  const { thread, numbers } = await loadThread(ctx, id, settings);
  const leadId = thread.leadId;
  await thread.populate(THREAD_POP);
  const f = { tenantId: ctx.tenantId, threadId: thread._id };
  if (before) f._id = { $lt: assertId(before) };
  if (after) f._id = { $gt: assertId(after) };
  const n = Math.min(100, Math.max(1, Number(limit) || 40));
  const rows = await WaMessage.find(f).sort({ _id: -1 }).limit(n + 1);
  const more = !after && rows.length > n;
  const msgs = rows.slice(0, n).reverse();
  const optedOut = Boolean(await WaOptOut.exists({ tenantId: ctx.tenantId, phone: thread.phone }));
  const json = await markOpen(ctx, threadJson(thread, numbers));
  // Linked to a lead this login cannot even read (another branch's): the screen offers no second lead for it.
  const elsewhere = leadId && !json.lead && await Lead.exists({ tenantId: ctx.tenantId, _id: leadId }).setOptions({ allBranches: true });
  return { thread: { ...json, optedOut, ...(elsewhere ? { leadElsewhere: true } : {}) }, messages: await messagesJson(ctx, msgs), more };
}

export async function markRead(ctx, id) {
  const settings = await loadSettings(ctx);
  const { thread } = await loadThread(ctx, id, settings);
  if (thread.unread) {
    thread.unread = 0;
    await thread.save();
    changed(ctx);
  }
  return { unread: 0 };
}

/** Mark a chat unread again (at least one unread message), e.g. to come back to it later. */
export async function markUnread(ctx, id) {
  const settings = await loadSettings(ctx);
  const { thread } = await loadThread(ctx, id, settings);
  if (!thread.unread) {
    thread.unread = 1;
    await thread.save();
    changed(ctx);
  }
  return { unread: thread.unread };
}

async function systemNote(ctx, thread, body) {
  const m = await WaMessage.create({ tenantId: ctx.tenantId, threadId: thread._id, numberId: thread.numberId, direction: 'note', type: 'system', body, status: 'note', sentBy: ctx.userId, sentByName: ctx.userName });
  return m;
}

/** Close/reopen, labels, assignment and lead link. */
export async function updateThread(ctx, id, data) {
  const settings = await loadSettings(ctx);
  const { thread, number } = await loadThread(ctx, id, settings);
  const notes = [];
  if (data.status && data.status !== thread.status) {
    thread.status = data.status;
    thread.closedAt = data.status === 'closed' ? new Date() : null;
    notes.push(data.status === 'closed' ? `${ctx.userName} closed the chat` : `${ctx.userName} reopened the chat`);
  }
  if (data.labelIds) {
    const ids = [...new Set(data.labelIds)];
    const found = await WaLabel.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) } });
    if (found !== ids.length) throw ApiError.badRequest('One or more labels were not found');
    thread.labelIds = ids;
  }
  if ('assigneeId' in data && String(data.assigneeId || '') !== String(thread.assigneeId || '')) {
    const toSelf = data.assigneeId && String(data.assigneeId) === String(ctx.userId);
    const unassignSelf = !data.assigneeId && String(thread.assigneeId) === String(ctx.userId);
    if (!can(ctx, 'whatsapp.manage') && !toSelf && !unassignSelf) throw ApiError.forbidden('Only WhatsApp managers can assign chats to other people');
    if (data.assigneeId) {
      const u = await assertTenantUser(ctx, data.assigneeId, 'Assignee');
      if (!(await userCanSeeNumber(ctx, number, u._id))) throw ApiError.badRequest(`${u.name} cannot see chats of the ${number.label} number`);
      thread.assigneeId = u._id;
      notes.push(toSelf ? `${ctx.userName} took this chat` : `${ctx.userName} assigned the chat to ${u.name}`);
      if (!toSelf) await notify(ctx.tenantId, u._id, { type: 'whatsapp.assigned', title: 'WhatsApp chat assigned to you', body: thread.name || `+${thread.phone}`, link: `/whatsapp?t=${thread._id}` });
    } else {
      thread.assigneeId = null;
      notes.push(`${ctx.userName} unassigned the chat`);
    }
    thread.helperIds = (thread.helperIds || []).filter((h) => String(h) !== String(thread.assigneeId || ''));
  }
  if (data.handlerIds) notes.push(...(await setHandlers(ctx, thread, number, data.handlerIds)));
  if ('leadId' in data) {
    if (data.leadId) {
      if (!can(ctx, 'leads.view')) throw ApiError.forbidden('You cannot link leads');
      const lead = await findScoped(Lead, ctx, data.leadId, ['assigneeId', 'ownerId']);
      thread.leadId = lead._id;
      notes.push(`${ctx.userName} linked lead #${lead.leadNo}`);
    } else thread.leadId = null;
  }
  await thread.save();
  for (const n of notes) await systemNote(ctx, thread, n);
  changed(ctx);
  // Someone who just left a chat (or handed it on) may not see it any more: say so instead of a 404.
  if (!(await WaThread.exists({ ...threadScope(ctx, [number], settings.chatVisibility), _id: thread._id }))) {
    await thread.populate(THREAD_POP);
    return { ...threadJson(thread, [number]), hidden: true };
  }
  return getThread(ctx, id, { limit: 1 }).then((r) => r.thread);
}

const names = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0] || '');

/**
 * Everyone handling a chat, main person first: the main person is the chat's assignee, the others
 * are helpers who see the chat and get it under Mine. WhatsApp managers set anyone who can see the
 * number; other staff can only add or remove themselves (and cannot take the main place from someone).
 * Returns the chat notes describing the change.
 */
async function setHandlers(ctx, thread, number, ids) {
  const me = String(ctx.userId);
  const before = [thread.assigneeId, ...(thread.helperIds || [])].filter(Boolean).map(String);
  const after = ids.map(String);
  const oldMain = before[0] || null;
  const newMain = after[0] || null;
  const added = after.filter((x) => !before.includes(x));
  const removed = before.filter((x) => !after.includes(x));
  if (!added.length && !removed.length && oldMain === newMain) return [];
  if (!can(ctx, 'whatsapp.manage')) {
    const othersChanged = [...added, ...removed].some((x) => x !== me);
    if (othersChanged || (oldMain && oldMain !== me && newMain !== oldMain)) throw ApiError.forbidden('Only WhatsApp managers can change who else handles a chat');
  }
  const users = new Map();
  for (const uid of added) {
    const u = await assertTenantUser(ctx, uid, 'Person');
    const role = await User.findOne({ tenantId: ctx.tenantId, _id: u._id, status: 'active' }).populate({ path: 'roleId', select: 'permissions' }).select('roleId');
    if (!role?.roleId?.permissions?.includes('whatsapp.view')) throw ApiError.badRequest(`${u.name} cannot use WhatsApp`);
    if (!(await userCanSeeNumber(ctx, number, u._id))) throw ApiError.badRequest(`${u.name} cannot see chats of the ${number.label} number`);
    users.set(uid, u);
  }
  const named = await User.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set([...before, ...after])].map(assertId) } }).select('name');
  const nameOf = (uid) => users.get(uid)?.name || named.find((u) => String(u._id) === uid)?.name || 'Someone';
  thread.assigneeId = newMain ? assertId(newMain) : null;
  thread.helperIds = after.slice(1).map(assertId);

  const notes = [];
  const selfOnly = added.concat(removed).every((x) => x === me);
  if (selfOnly && added.length) notes.push(`${ctx.userName} joined the chat${newMain === me ? ' as the main person' : ''}`);
  else if (selfOnly && removed.length) notes.push(`${ctx.userName} left the chat`);
  else {
    if (added.length) notes.push(`${ctx.userName} added ${names(added.map(nameOf))} to the chat`);
    if (removed.length) notes.push(`${ctx.userName} removed ${names(removed.map(nameOf))} from the chat`);
  }
  if (newMain !== oldMain && !(selfOnly && newMain === me && added.includes(me))) notes.push(newMain ? `${nameOf(newMain)} is now the main person` : 'Nobody handles this chat now');
  const title = thread.name || `+${thread.phone}`;
  for (const uid of added.filter((x) => x !== me)) {
    await notify(ctx.tenantId, assertId(uid), uid === newMain
      ? { type: 'whatsapp.assigned', title: 'WhatsApp chat assigned to you', body: title, link: `/whatsapp?t=${thread._id}` }
      : { type: 'whatsapp.assigned', title: `${ctx.userName} added you to a WhatsApp chat`, body: title, link: `/whatsapp?t=${thread._id}` });
  }
  return notes;
}

export async function addNote(ctx, id, text) {
  const settings = await loadSettings(ctx);
  const { thread } = await loadThread(ctx, id, settings);
  const m = await WaMessage.create({ tenantId: ctx.tenantId, threadId: thread._id, numberId: thread.numberId, direction: 'note', type: 'text', body: text, status: 'note', sentBy: ctx.userId, sentByName: ctx.userName });
  changed(ctx);
  return m;
}

/**
 * Start (or reopen) a chat with a number. The customer has not written, so only a template can be sent.
 * `leadId` (started from a lead) links the chat to that lead; an existing chat already linked to another lead keeps its link.
 */
export async function startThread(ctx, { numberId, phone, name, leadId }) {
  const settings = await loadSettings(ctx);
  const numbers = await visibleNumbers(ctx);
  const number = numbers.find((n) => String(n._id) === String(numberId));
  if (!number) throw ApiError.notFound('WhatsApp number not found');
  const e164 = normalizePhone(phone, settings.defaultCountryCode);
  if (!e164) throw ApiError.badRequest('Enter a valid mobile number with country code');
  let lead = null;
  if (leadId) {
    if (!can(ctx, 'leads.view')) throw ApiError.forbidden('You cannot link leads');
    lead = await findScoped(Lead, ctx, leadId, ['assigneeId', 'ownerId']);
  }
  const { thread, created } = await findOrCreateThread(ctx, number, e164, { name: name || undefined });
  if (!created && thread.status === 'closed') {
    thread.status = 'open';
    await thread.save();
  }
  if (lead && String(thread.leadId || '') !== String(lead._id) && (created || !thread.leadId)) {
    thread.leadId = lead._id;
    await thread.save();
    await systemNote(ctx, thread, `${ctx.userName} linked lead #${lead.leadNo}`);
  }
  if (created && !thread.assigneeId && !can(ctx, 'whatsapp.manage')) {
    thread.assigneeId = ctx.userId;
    await thread.save();
  }
  changed(ctx);
  return (await getThread(ctx, thread._id, { limit: 1 })).thread;
}

/**
 * Create a lead from a chat with the existing lead service. Leads whose phone matches (in any
 * formatting) are reported as duplicates (409) unless allowDuplicate is set; the client can link
 * one of them instead.
 */
export async function createLead(ctx, id, input) {
  const settings = await loadSettings(ctx);
  const { thread } = await loadThread(ctx, id, settings);
  // The link counts even when the lead is another branch's: a second lead must not take over the chat.
  if (thread.leadId && await Lead.exists({ tenantId: ctx.tenantId, _id: thread.leadId }).setOptions({ allBranches: true })) throw ApiError.conflict('This chat is already linked to a lead');
  const { allowDuplicate, ...rest } = input;
  if (!allowDuplicate) {
    const rx = phoneRegex(thread.phone);
    const dups = await Lead.find({ tenantId: ctx.tenantId, $or: [{ phone: rx }, { whatsapp: rx }] }).limit(5).select('leadNo firstName lastName phone email stage');
    if (dups.length) {
      // Another person's lead may be named, but neither opened nor linked by this login.
      const open = await openableIds(ctx, 'lead', dups.map((d) => d._id));
      throw ApiError.conflict('A lead with this phone number already exists', { duplicates: dups.map((d) => ({ ...d.toJSON(), open: open.has(String(d._id)) })) });
    }
  }
  const phone = crmPhone(thread.phone, settings.defaultCountryCode);
  const lead = await leads.create(ctx, { ...rest, phone, whatsapp: phone, source: rest.source || 'WhatsApp' }, { skipDuplicateCheck: true });
  thread.leadId = lead._id;
  if (!thread.name) thread.name = [lead.firstName, lead.lastName].filter(Boolean).join(' ');
  await thread.save();
  await systemNote(ctx, thread, `${ctx.userName} created lead #${lead.leadNo}`);
  await audit(ctx, 'whatsapp.lead', { entity: 'Lead', entityId: lead._id, summary: `Created lead #${lead.leadNo} from a WhatsApp chat with +${thread.phone}` });
  changed(ctx);
  return lead;
}

/** Runs `fn` after any earlier call with the same key has finished (one auto-lead per phone at a time). */
const queues = new Map();
function serial(key, fn) {
  const run = (queues.get(key) || Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => queues.get(key) === tail && queues.delete(key));
  return run;
}

/**
 * Auto-lead for a chat from a number the CRM does not know (per-number setting, on by default):
 * when the phone matches no lead or customer, create a lead in the first pipeline stage with
 * source "WhatsApp", named after the WhatsApp profile (or the number), assigned to the number's
 * default person if any, and link it to the chat. Deduplicated by normalised phone: a lead or
 * customer that appears meanwhile is linked instead.
 */
export async function autoLead(ctx, number, thread, profileName) {
  if (number.sample || number.autoLead === false || thread.leadId || thread.customerId) return null;
  return serial(`${ctx.tenantId}:${thread.phone}`, async () => {
    const fresh = await WaThread.findOne({ tenantId: ctx.tenantId, _id: thread._id });
    if (!fresh || fresh.leadId || fresh.customerId) return null;
    const { lead: found, customer } = await matchRecords(ctx, fresh.phone);
    if (found || customer) {
      await WaThread.updateOne({ tenantId: ctx.tenantId, _id: fresh._id }, { $set: { leadId: found?._id || null, customerId: customer?._id || null } });
      Object.assign(thread, { leadId: found?._id || null, customerId: customer?._id || null });
      return null;
    }
    const settings = await loadSettings(ctx);
    const name = String(profileName || fresh.name || '').trim();
    const [first, ...rest] = name ? name.split(/\s+/) : [`+${fresh.phone}`];
    const phone = crmPhone(fresh.phone, settings.defaultCountryCode);
    let assigneeId;
    if (number.defaultAssigneeId && await User.exists({ tenantId: ctx.tenantId, _id: number.defaultAssigneeId, status: 'active' })) assigneeId = number.defaultAssigneeId;
    // System context that may hand the lead to the number's default person.
    const lctx = { ...ctx, permissions: new Set(['leads.assign']) };
    const lead = await leads.create(lctx, {
      firstName: first.slice(0, 80), lastName: rest.join(' ').slice(0, 80) || undefined,
      phone, whatsapp: phone, source: 'WhatsApp', stage: LEAD_STAGES[0], ...(assigneeId ? { assigneeId } : {}),
      // A number that serves exactly one branch tags its leads with that branch.
      ...(number.branchIds?.length === 1 ? { branchId: number.branchIds[0] } : {}),
    }, { skipDuplicateCheck: true });
    const set = { leadId: lead._id };
    if (!fresh.assigneeId && lead.assigneeId && await userCanSeeNumber(ctx, number, lead.assigneeId)) set.assigneeId = lead.assigneeId;
    await WaThread.updateOne({ tenantId: ctx.tenantId, _id: fresh._id }, { $set: set });
    Object.assign(thread, set);
    await WaMessage.create({ tenantId: ctx.tenantId, threadId: fresh._id, numberId: fresh.numberId, direction: 'note', type: 'system', status: 'note', body: `Lead #${lead.leadNo} was created automatically for this new number`, sentByName: 'WhatsApp' });
    await audit(ctx, 'whatsapp.lead_auto', { entity: 'Lead', entityId: lead._id, summary: `Created lead #${lead.leadNo} automatically from a new WhatsApp chat with +${fresh.phone} (${number.label})` });
    return lead;
  });
}

/** Re-download inbound media that could not be fetched when the webhook arrived. */
export async function fetchMedia(ctx, messageId) {
  const m = await WaMessage.findOne({ tenantId: ctx.tenantId, _id: assertId(messageId), direction: 'in' });
  if (!m) throw ApiError.notFound('Message not found');
  const settings = await loadSettings(ctx);
  await loadThread(ctx, m.threadId, settings); // visibility
  if (m.fileId) return m;
  if (!m.media?.waMediaId) throw ApiError.badRequest('This message has no media');
  const cfg = await loadConfig(ctx);
  if (!cfg.ready) throw notConfigured();
  await storeInboundMedia(ctx, cfg, m);
  if (!m.fileId) throw new ApiError(502, 'PROVIDER_ERROR', m.media.error || 'Media download failed');
  changed(ctx);
  return m;
}

/** Download an inbound attachment through the Graph API into file storage; failures are kept on the message. */
export async function storeInboundMedia(ctx, cfg, m) {
  try {
    const { buffer, mime } = await graph.downloadMedia(cfg, m.media.waMediaId);
    const ext = (mime.split('/')[1] || 'bin').split(';')[0];
    const f = await saveFile(ctx, { buffer, mime, name: m.media.name || `whatsapp-${m.type}.${ext}`, purpose: 'whatsapp.inbound', ref: { kind: 'WaMessage', id: m._id } });
    m.fileId = f._id;
    m.media.size = f.size;
    m.media.mime = f.mime;
    m.media.error = undefined;
  } catch (e) {
    m.media.error = String(e.message || 'Download failed').slice(0, 300);
  }
  await m.save();
}

// ---------- Labels ----------
export const listLabels = (ctx) => WaLabel.find({ tenantId: ctx.tenantId }).sort({ name: 1 });
export async function createLabel(ctx, data) {
  const l = await WaLabel.create({ ...data, tenantId: ctx.tenantId });
  changed(ctx);
  return l;
}
export async function updateLabel(ctx, id, data) {
  const l = await findScoped(WaLabel, ctx, id);
  Object.assign(l, data);
  await l.save();
  changed(ctx);
  return l;
}
export async function removeLabel(ctx, id) {
  const l = await findScoped(WaLabel, ctx, id);
  l.deletedAt = new Date();
  l.deletedBy = ctx.userId;
  await l.save();
  await WaThread.updateMany({ tenantId: ctx.tenantId, labelIds: l._id }, { $pull: { labelIds: l._id } });
  changed(ctx);
}

// ---------- Quick replies ----------
export const listQuickReplies = (ctx) => WaQuickReply.find({ tenantId: ctx.tenantId }).sort({ title: 1 });
export async function createQuickReply(ctx, data) {
  const q = await WaQuickReply.create({ ...data, tenantId: ctx.tenantId });
  changed(ctx);
  return q;
}
export async function updateQuickReply(ctx, id, data) {
  const q = await findScoped(WaQuickReply, ctx, id);
  Object.assign(q, data);
  await q.save();
  changed(ctx);
  return q;
}
export async function removeQuickReply(ctx, id) {
  const q = await findScoped(WaQuickReply, ctx, id);
  q.deletedAt = new Date();
  q.deletedBy = ctx.userId;
  await q.save();
  changed(ctx);
}

/** People who can be given a chat of this number (for the assign picker). */
export async function assignablePeople(ctx, numberId) {
  const numbers = await visibleNumbers(ctx);
  const number = numbers.find((n) => String(n._id) === String(numberId));
  if (!number) throw ApiError.notFound('WhatsApp number not found');
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active' }).populate({ path: 'roleId', select: 'permissions name scope' }).select('name roleId title managerId').sort({ name: 1 });
  // manages / scope / managerId let the inbox show who can see a chat under the chat visibility setting.
  return users
    .filter((u) => u.roleId?.permissions?.includes('whatsapp.view'))
    .filter((u) => number.access === 'everyone' || u.roleId.permissions.includes('whatsapp.manage') || number.memberIds.some((m) => String(m) === String(u._id)))
    .map((u) => ({
      id: String(u._id), name: u.name, role: u.roleId?.name,
      manages: u.roleId.permissions.includes('whatsapp.manage'), scope: u.roleId?.scope || 'own', managerId: u.managerId ? String(u.managerId) : null,
    }));
}

