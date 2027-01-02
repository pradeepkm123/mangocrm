import { User, Role, Lead, Service, Customer } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex } from '../../utils/query.js';
import { can, hasFeature, scopeFilter, assertId, contextForUser } from '../../middleware/auth.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { findScoped, assertTenantUser } from '../../services/helpers.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { notify } from '../../services/notification.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToUser } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';
import { Project, PROJECT_SCOPE } from '../projects/model.js';
import { Chat, ChatMessage } from './model.js';

export const MEDIA_PURPOSE = 'chat.media';
const MAX_FILES = 10;
// Direct-message notifications: skip when the recipient read this chat in the last 2 minutes
// (they are looking at it), and send at most one per 10 minutes until they read it.
const ACTIVE_MS = 2 * 60_000;
const QUIET_MS = 10 * 60_000;

/**
 * Records that can carry a discussion thread. Visibility follows each module's own rule:
 * permission + plan feature + role scope. The scope fields mirror lead.service.js,
 * service.service.js and the projects module.
 */
const RECORDS = {
  lead: {
    perm: 'leads.view', feature: 'leads', model: Lead, scope: ['assigneeId', 'ownerId'],
    label: async (l) => `Lead #${l.leadNo} · ${[l.firstName, l.lastName].filter(Boolean).join(' ')}`,
    people: (l) => [l.assigneeId, l.ownerId],
    fields: 'assigneeId ownerId',
    link: (id) => `/leads/${id}`,
  },
  service: {
    perm: 'services.view', feature: 'service', model: Service, scope: ['technicianId', 'helperId', 'createdBy'],
    label: async (s, ctx) => {
      const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: s.customerId }).select('name');
      return `${s.kind === 'Job' ? 'Job' : 'Ticket'} #${s.ticketNo}${c ? ` · ${c.name}` : ''}`;
    },
    people: (s) => [s.technicianId, s.helperId, s.createdBy],
    // The desk is in every ticket's chat from the start: company admins and the ticket branch's admins.
    desk: (ctx, s) => serviceDesk(ctx, s),
    fields: 'technicianId helperId createdBy',
    link: (id) => `/services/${id}`,
  },
  project: {
    perm: 'projects.view', feature: 'leads', model: Project, scope: PROJECT_SCOPE,
    label: async (p) => `Project #${p.projectNo} · ${p.name}`,
    people: (p) => [p.ownerId, ...(p.members || [])],
    fields: 'ownerId members',
    link: (id) => `/projects/${id}`,
  },
};

const sid = (v) => String(v?._id ?? v);
const memberOf = (chat, userId) => chat.members.find((m) => sid(m.userId) === sid(userId));
const canKind = (ctx, kind) => !!RECORDS[kind] && can(ctx, RECORDS[kind].perm) && hasFeature(ctx, RECORDS[kind].feature);

/** The record behind a discussion thread, or 404 when the caller may not see it. */
async function loadRecord(ctx, ref) {
  if (!ref?.kind || !canKind(ctx, ref.kind)) throw ApiError.notFound('Chat not found');
  const def = RECORDS[ref.kind];
  return findScoped(def.model, ctx, sid(ref.id), def.scope);
}

/** The records behind threads that the caller can still see, by `kind:id` (one query per record type, with the people fields). */
async function visibleRecords(ctx, refs) {
  const found = new Map();
  const byKind = {};
  for (const r of refs) if (r?.kind) (byKind[r.kind] ||= []).push(r.id);
  await Promise.all(Object.entries(byKind).map(async ([kind, ids]) => {
    if (!canKind(ctx, kind)) return;
    const def = RECORDS[kind];
    const rows = await def.model.find({ tenantId: ctx.tenantId, _id: { $in: ids }, ...scopeFilter(ctx, def.scope) }).select(def.fields);
    rows.forEach((r) => found.set(`${kind}:${r._id}`, r));
  }));
  return found;
}

/** Whether the user is one of the people working on the record (assignee, technician, project team…). */
const worksOn = (kind, rec, userId) => RECORDS[kind].people(rec).some((u) => u && sid(u) === sid(userId));

async function usersById(ctx, ids) {
  const unique = [...new Set(ids.filter(Boolean).map(sid))];
  if (!unique.length) return new Map();
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: unique } }).select('name title status roleId').populate({ path: 'roleId', select: 'name' });
  return new Map(users.map((u) => [sid(u._id), u]));
}

/**
 * The desk on every service ticket's chat: the company's admins (Super Admin, or a role that works
 * like it, whatever their home branch) and the ticket branch's service desk — people based in that
 * branch (or in no branch) who can assign tickets, by role or by a personal grant.
 */
async function serviceDesk(ctx, s) {
  const roles = await Role.find({ tenantId: ctx.tenantId }).select('key worksLike permissions');
  const admins = roles.filter((r) => r.key === 'tenant_admin' || r.worksLike === 'tenant_admin').map((r) => r._id);
  const assigners = roles.filter((r) => (r.permissions || []).includes('services.assign')).map((r) => r._id);
  const inBranch = s.branchId ? { branchId: { $in: [s.branchId, null] } } : {};
  const rows = await User.find({
    tenantId: ctx.tenantId, status: 'active',
    $or: [
      { roleId: { $in: admins } },
      { ...inBranch, roleId: { $in: assigners }, permRevokes: { $ne: 'services.assign' } },
      { ...inBranch, permGrants: 'services.assign' },
    ],
  }).select('_id').limit(50);
  return rows.map((r) => r._id);
}

/** Add people to a chat quietly (no "added" message): the desk joining a record's chat. */
async function addQuietly(ctx, chat, ids) {
  const left = new Set((chat.leftBy || []).map(sid));
  const missing = [...new Set(ids.map(sid))].filter((u) => !memberOf(chat, u) && !left.has(u));
  if (!missing.length) return chat;
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $push: { members: { $each: missing.map((u) => ({ userId: assertId(u), joinedAt: new Date() })) } } });
  const fresh = await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id });
  emitChat(fresh, 'members');
  return fresh;
}

/** Ids of the given users that are active members of the caller's tenant (unknown ids are dropped). */
async function activeIds(ctx, ids) {
  const unique = [...new Set(ids.filter(Boolean).map(sid))];
  if (!unique.length) return [];
  const rows = await User.find({ tenantId: ctx.tenantId, _id: { $in: unique.map(assertId) }, status: 'active' }).select('_id');
  return rows.map((r) => r._id);
}

/** Like activeIds, but every id must be valid (for explicit picks in the UI). */
async function requireActive(ctx, ids) {
  const unique = [...new Set(ids.map(String))];
  const found = await activeIds(ctx, unique);
  if (found.length !== unique.length) throw ApiError.badRequest('One or more people are not active members of your organization');
  return found;
}

/** Live update for everyone in the chat (plus anyone just removed): their chat queries refetch. */
function emitChat(chat, type, extra = []) {
  const ids = new Set([...chat.members.map((m) => sid(m.userId)), ...extra.map(sid)]);
  for (const uid of ids) emitToUser(uid, 'changed', { entity: 'chat', chatId: sid(chat._id), type });
}

/** Unread messages per chat for the caller (messages from others after their lastReadAt). */
async function unreadCounts(ctx, chats) {
  if (!chats.length) return new Map();
  const or = chats.map((c) => ({ chatId: c._id, createdAt: { $gt: memberOf(c, ctx.userId)?.lastReadAt || new Date(0) } }));
  const rows = await ChatMessage.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, kind: { $ne: 'system' }, userId: { $ne: ctx.userId }, $or: or } },
    { $group: { _id: '$chatId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [sid(r._id), r.n]));
}

/** Load a chat the caller may use, or 404. Record threads check the record; `join` adds the caller as a participant. */
async function access(ctx, id, { join = false } = {}) {
  let chat = await Chat.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!chat) throw ApiError.notFound('Chat not found');
  if (chat.kind === 'record') {
    await loadRecord(ctx, chat.ref);
    if (join && !memberOf(chat, ctx.userId)) chat = await joinChat(ctx, chat);
  } else if (!memberOf(chat, ctx.userId)) throw ApiError.notFound('Chat not found');
  return chat;
}

/** Whether the caller may open this chat (a member, or for a discussion thread whoever may see the record): for the file-by-id guard (services/file-guards.js). */
export async function mayReadChat(ctx, id) {
  if (!can(ctx, 'chat.use')) return false;
  try {
    await access(ctx, id);
    return true;
  } catch (e) {
    if (e instanceof ApiError) return false;
    throw e;
  }
}

async function joinChat(ctx, chat) {
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id, 'members.userId': { $ne: ctx.userId } }, { $push: { members: { userId: ctx.userId, joinedAt: new Date() } }, $pull: { leftBy: ctx.userId } });
  return Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id });
}

/** 14 → "0:14", 75 → "1:15". */
const clock = (sec) => {
  const t = Math.round(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
const voiceLabel = (m) => `🎤 Voice message${m.duration != null ? ` (${clock(m.duration)})` : ''}`;
const previewText = (m) => (m.deletedAt ? 'Message deleted' : m.text || (m.kind === 'voice' ? voiceLabel(m) : m.kind === 'attachment' ? `${m.fileIds.length > 1 ? `${m.fileIds.length} attachments` : 'Attachment'}` : ''));
const names = (users) => users.map((u) => u?.name).filter(Boolean).join(', ');

async function setLast(ctx, chat, msg, byName) {
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, {
    $set: { lastMessageAt: msg.createdAt, lastMessage: { msgId: msg._id, text: previewText(msg).slice(0, 160), kind: msg.kind, by: msg.userId, byName } },
  });
}

async function systemMessage(ctx, chat, text, extraEmit = []) {
  const msg = await ChatMessage.create({ tenantId: ctx.tenantId, chatId: chat._id, userId: ctx.userId, kind: 'system', text });
  await setLast(ctx, chat, msg, ctx.userName);
  emitChat(chat, 'system', extraEmit);
  return msg;
}

function summary(ctx, chat, users, unread) {
  const me = memberOf(chat, ctx.userId);
  const other = chat.kind === 'dm' ? chat.members.find((m) => sid(m.userId) !== sid(ctx.userId)) : null;
  const ou = other ? users.get(sid(other.userId)) : null;
  return {
    id: sid(chat._id),
    kind: chat.kind,
    name: chat.kind === 'dm' ? ou?.name || 'Former member' : chat.name,
    ref: chat.ref?.kind ? { kind: chat.ref.kind, id: sid(chat.ref.id) } : null,
    link: chat.ref?.kind ? RECORDS[chat.ref.kind].link(sid(chat.ref.id)) : null,
    other: ou ? { id: sid(ou._id), name: ou.name, title: ou.title || ou.roleId?.name || '', active: ou.status === 'active' } : null,
    memberCount: chat.members.length,
    unread,
    muted: !!me?.muted,
    lastMessage: chat.lastMessage?.kind ? { text: chat.lastMessage.text, kind: chat.lastMessage.kind, byName: chat.lastMessage.byName, mine: sid(chat.lastMessage.by) === sid(ctx.userId) } : null,
    lastMessageAt: chat.lastMessageAt,
    updatedAt: chat.updatedAt,
  };
}

async function detail(ctx, chat) {
  const users = await usersById(ctx, chat.members.map((m) => m.userId));
  const me = memberOf(chat, ctx.userId);
  const unread = (await unreadCounts(ctx, [chat])).get(sid(chat._id)) || 0;
  return {
    ...summary(ctx, chat, users, unread),
    members: chat.members.map((m) => {
      const u = users.get(sid(m.userId));
      return { id: sid(m.userId), name: u?.name || 'Former member', title: u?.title || u?.roleId?.name || '', role: m.role, lastReadAt: m.lastReadAt, joinedAt: m.joinedAt };
    }),
    me: { role: me?.role || null, muted: !!me?.muted, lastReadAt: me?.lastReadAt || null },
    canManage: chat.kind === 'group' && me?.role === 'admin',
    canLeave: chat.kind === 'group' || chat.kind === 'record',
  };
}

async function serialize(ctx, msgs) {
  const live = msgs.filter((m) => !m.deletedAt);
  const files = new Map((await loadFiles(ctx, live.flatMap((m) => m.fileIds))).map((f) => [f.id, f]));
  const replyIds = msgs.map((m) => m.replyTo).filter(Boolean);
  const replies = replyIds.length
    ? new Map((await ChatMessage.find({ tenantId: ctx.tenantId, _id: { $in: replyIds } }).setOptions({ withDeleted: true })).map((r) => [sid(r._id), r]))
    : new Map();
  const users = await usersById(ctx, [...msgs.map((m) => m.userId), ...[...replies.values()].map((r) => r.userId), ...msgs.flatMap((m) => m.mentions || [])]);
  return msgs.map((m) => {
    const r = m.replyTo ? replies.get(sid(m.replyTo)) : null;
    const deleted = !!m.deletedAt;
    const u = users.get(sid(m.userId));
    return {
      id: sid(m._id),
      chatId: sid(m.chatId),
      kind: m.kind,
      userId: m.userId ? sid(m.userId) : null,
      userName: u?.name || '',
      userRole: u?.roleId?.name || u?.title || '',
      text: deleted ? '' : m.text,
      files: deleted ? [] : m.fileIds.map((i) => files.get(sid(i))).filter(Boolean),
      duration: m.kind === 'voice' && !deleted ? m.duration ?? null : null,
      mentions: deleted ? [] : (m.mentions || []).map((id) => ({ id: sid(id), name: users.get(sid(id))?.name || '' })).filter((x) => x.name),
      replyTo: r ? { id: sid(r._id), userName: users.get(sid(r.userId))?.name || '', text: previewText(r).slice(0, 140), deleted: !!r.deletedAt } : null,
      editedAt: m.editedAt,
      deleted,
      createdAt: m.createdAt,
    };
  });
}

// ---------------------------------------------------------------- Chats

export async function list(ctx, { q } = {}) {
  const chats = await Chat.find({ tenantId: ctx.tenantId, 'members.userId': ctx.userId }).sort({ lastMessageAt: -1, updatedAt: -1 }).limit(300);
  // Record threads show only while the caller can still see the record: for the people working on
  // it from the start (so they can "say hi"), for everyone else who joined once it has messages.
  const visible = await visibleRecords(ctx, chats.filter((c) => c.kind === 'record').map((c) => c.ref));
  const mine = chats.filter((c) => {
    if (c.kind !== 'record') return true;
    const rec = visible.get(`${c.ref.kind}:${c.ref.id}`);
    return !!rec && (!!c.lastMessageAt || worksOn(c.ref.kind, rec, ctx.userId));
  });
  const others = mine.filter((c) => c.kind === 'dm').map((c) => c.members.find((m) => sid(m.userId) !== sid(ctx.userId))?.userId);
  const [users, unread] = await Promise.all([usersById(ctx, others), unreadCounts(ctx, mine)]);
  let items = mine.map((c) => summary(ctx, c, users, unread.get(sid(c._id)) || 0));
  // A DM with no messages yet only shows for the person who started it.
  items = items.filter((c, i) => c.kind !== 'dm' || c.lastMessage || sid(mine[i].createdBy) === sid(ctx.userId));
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    items = items.filter((c) => rx.test(c.name || ''));
  }
  // Latest activity first; a chat nobody has written in yet counts from when it was created or changed.
  const at = (c) => new Date(c.lastMessageAt || c.updatedAt).getTime();
  items.sort((a, b) => at(b) - at(a));
  const total = items.reduce((a, c) => a + (c.muted ? 0 : c.unread), 0);
  return { data: items, meta: { unread: total } };
}

/** Total unread messages across the caller's chats (muted chats excluded), e.g. for a menu badge. */
export async function unreadTotal(ctx) {
  return { unread: (await list(ctx)).meta.unread };
}

export async function get(ctx, id) {
  return detail(ctx, await access(ctx, id, { join: true }));
}

/** Active colleagues the caller can start a chat with. */
export async function people(ctx, { q } = {}) {
  const f = { tenantId: ctx.tenantId, status: 'active', _id: { $ne: ctx.userId } };
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    f.$or = [{ name: rx }, { title: rx }];
  }
  const users = await User.find(f).sort({ name: 1 }).limit(q ? 50 : 500).select('name title roleId').populate({ path: 'roleId', select: 'name' });
  return users.map((u) => ({ id: sid(u._id), name: u.name, title: u.title || '', role: u.roleId?.name || '' }));
}

export async function openDm(ctx, userId) {
  if (sid(userId) === sid(ctx.userId)) throw ApiError.badRequest('Choose someone else to message');
  const other = await assertTenantUser(ctx, userId, 'This person', { anyBranch: true });
  const dmKey = [sid(ctx.userId), sid(other._id)].sort().join(':');
  let chat = await Chat.findOne({ tenantId: ctx.tenantId, dmKey });
  if (!chat) {
    try {
      chat = await Chat.create({ tenantId: ctx.tenantId, kind: 'dm', dmKey, createdBy: ctx.userId, members: [{ userId: ctx.userId }, { userId: other._id }] });
    } catch (e) {
      if (e?.code !== 11000) throw e;
      chat = await Chat.findOne({ tenantId: ctx.tenantId, dmKey });
    }
  }
  return detail(ctx, chat);
}

export async function createGroup(ctx, { name, memberIds }) {
  const ids = await requireActive(ctx, memberIds.filter((u) => u !== sid(ctx.userId)));
  if (!ids.length) throw ApiError.badRequest('Choose at least one person');
  const now = new Date();
  const chat = await Chat.create({
    tenantId: ctx.tenantId, kind: 'group', name, createdBy: ctx.userId,
    members: [{ userId: ctx.userId, role: 'admin', lastReadAt: now }, ...ids.map((userId) => ({ userId }))],
  });
  await systemMessage(ctx, chat, `${ctx.userName} created the group “${name}”`);
  await audit(ctx, 'chat.group_create', { entity: 'Chat', entityId: chat._id, summary: `Created chat group "${name}" with ${ids.length + 1} members` });
  return detail(ctx, await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id }));
}

function requireAdmin(ctx, chat) {
  if (chat.kind !== 'group') throw ApiError.badRequest('Only groups have admins');
  if (memberOf(chat, ctx.userId)?.role !== 'admin') throw ApiError.forbidden('Only group admins can do this');
}

export async function rename(ctx, id, { name }) {
  const chat = await access(ctx, id);
  requireAdmin(ctx, chat);
  if (chat.name === name) return detail(ctx, chat);
  const from = chat.name;
  chat.name = name;
  await chat.save();
  await systemMessage(ctx, chat, `${ctx.userName} renamed the group from “${from}” to “${name}”`);
  return detail(ctx, await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id }));
}

export async function addMembers(ctx, id, { userIds }) {
  const chat = await access(ctx, id);
  requireAdmin(ctx, chat);
  const ids = (await requireActive(ctx, userIds)).filter((u) => !memberOf(chat, u));
  if (!ids.length) throw ApiError.badRequest('Everyone you picked is already in this group');
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $push: { members: { $each: ids.map((userId) => ({ userId, joinedAt: new Date() })) } } });
  const fresh = await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id });
  const names = [...(await usersById(ctx, ids)).values()].map((u) => u.name).join(', ');
  await systemMessage(ctx, fresh, `${ctx.userName} added ${names}`);
  await audit(ctx, 'chat.group_members', { entity: 'Chat', entityId: chat._id, summary: `Added ${names} to "${chat.name}"` });
  return detail(ctx, fresh);
}

/** Remove a member (group admins), or leave when removing yourself. */
export async function removeMember(ctx, id, userId) {
  if (sid(userId) === sid(ctx.userId)) return leave(ctx, id);
  const chat = await access(ctx, id);
  requireAdmin(ctx, chat);
  const m = memberOf(chat, userId);
  if (!m) throw ApiError.notFound('This person is not in the group');
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $pull: { members: { userId: m.userId } } });
  const fresh = await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id });
  const u = (await usersById(ctx, [m.userId])).get(sid(m.userId));
  await systemMessage(ctx, fresh, `${ctx.userName} removed ${u?.name || 'a member'}`, [m.userId]);
  await audit(ctx, 'chat.group_members', { entity: 'Chat', entityId: chat._id, summary: `Removed ${u?.name || 'a member'} from "${chat.name}"` });
  return detail(ctx, fresh);
}

export async function setMemberRole(ctx, id, userId, { role }) {
  const chat = await access(ctx, id);
  requireAdmin(ctx, chat);
  const m = memberOf(chat, userId);
  if (!m) throw ApiError.notFound('This person is not in the group');
  if (m.role === role) return detail(ctx, chat);
  if (role === 'member' && chat.members.filter((x) => x.role === 'admin').length < 2) throw ApiError.badRequest('A group needs at least one admin');
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id, members: { $elemMatch: { userId: m.userId } } }, { $set: { 'members.$.role': role } });
  const fresh = await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id });
  const u = (await usersById(ctx, [m.userId])).get(sid(m.userId));
  await systemMessage(ctx, fresh, role === 'admin' ? `${ctx.userName} made ${u?.name} a group admin` : `${u?.name} is no longer a group admin`);
  return detail(ctx, fresh);
}

/** Leave a group (the next longest-standing member becomes admin if needed) or stop following a record thread. */
export async function leave(ctx, id) {
  const chat = await access(ctx, id);
  if (chat.kind === 'dm') throw ApiError.badRequest('You cannot leave a direct conversation — mute it instead');
  const me = memberOf(chat, ctx.userId);
  if (!me) return { left: true };
  const update = { $pull: { members: { userId: ctx.userId } } };
  if (chat.kind === 'record') update.$addToSet = { leftBy: ctx.userId };
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, update);
  const fresh = await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id });
  if (chat.kind === 'group') {
    if (fresh.members.length && !fresh.members.some((m) => m.role === 'admin')) {
      const next = [...fresh.members].sort((a, b) => a.joinedAt - b.joinedAt)[0];
      await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id, members: { $elemMatch: { userId: next.userId } } }, { $set: { 'members.$.role': 'admin' } });
    }
    await systemMessage(ctx, fresh, `${ctx.userName} left the group`, [ctx.userId]);
  } else emitChat(fresh, 'members', [ctx.userId]);
  return { left: true };
}

export async function mute(ctx, id, { muted }) {
  const chat = await access(ctx, id, { join: true });
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id, members: { $elemMatch: { userId: ctx.userId } } }, { $set: { 'members.$.muted': muted } });
  emitToUser(ctx.userId, 'changed', { entity: 'chat', chatId: sid(chat._id), type: 'mute' });
  return { muted };
}

/** Mark the chat read up to a message (default: now). Never moves the read marker backwards. */
export async function markRead(ctx, id, { messageId } = {}) {
  const chat = await access(ctx, id, { join: true });
  let at = new Date();
  if (messageId) {
    const m = await ChatMessage.findOne({ tenantId: ctx.tenantId, chatId: chat._id, _id: assertId(messageId) }).setOptions({ withDeleted: true });
    if (!m) throw ApiError.badRequest('Message not found in this chat');
    at = m.createdAt;
  }
  const before = memberOf(chat, ctx.userId)?.lastReadAt;
  if (before && before >= at) return { lastReadAt: before };
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id, members: { $elemMatch: { userId: ctx.userId } } }, { $max: { 'members.$.lastReadAt': at } });
  emitChat(chat, 'read');
  return { lastReadAt: at };
}

// ---------------------------------------------------------------- Messages

export async function messages(ctx, id, { before, limit = 40 } = {}) {
  const chat = await access(ctx, id, { join: true });
  const f = { tenantId: ctx.tenantId, chatId: chat._id };
  if (before) f._id = { $lt: assertId(before) };
  const rows = await ChatMessage.find(f).setOptions({ withDeleted: true }).sort({ _id: -1 }).limit(limit + 1);
  return { data: await serialize(ctx, rows.slice(0, limit).reverse()), meta: { hasMore: rows.length > limit } };
}

async function notifyDm(ctx, chat, msg) {
  const other = chat.members.find((m) => sid(m.userId) !== sid(ctx.userId));
  if (!other || other.muted) return;
  const now = Date.now();
  const readAt = other.lastReadAt?.getTime() || 0;
  const notifiedAt = other.lastNotifiedAt?.getTime() || 0;
  if (now - readAt < ACTIVE_MS) return;
  if (now - notifiedAt < QUIET_MS && readAt < notifiedAt) return;
  // Claim the notification atomically so two quick messages cannot both notify.
  const claim = await Chat.updateOne(
    { tenantId: ctx.tenantId, _id: chat._id, members: { $elemMatch: { userId: other.userId, lastNotifiedAt: other.lastNotifiedAt ?? null } } },
    { $set: { 'members.$.lastNotifiedAt': new Date(now) } },
  );
  if (!claim.modifiedCount) return;
  await notify(ctx.tenantId, other.userId, { type: 'chat.message', title: `New message from ${ctx.userName}`, body: previewText(msg).slice(0, 140), link: `/chat?c=${chat._id}` });
}

/**
 * Whether this member may still open the chat. A discussion thread belongs to its lead, ticket or project: a member whose role or
 * scope no longer shows that record cannot open the thread (access() above), so they are not handed its words or its link either.
 * Any other chat is the members' own.
 */
async function mayStillOpen(ctx, chat, userId) {
  if (chat.kind !== 'record') return true;
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: userId, status: 'active' });
  if (!user) return false;
  let c;
  try { c = await contextForUser(user); } catch { return false; }
  if (!can(c, 'chat.use') || !chat.ref?.kind || !canKind(c, chat.ref.kind)) return false;
  const def = RECORDS[chat.ref.kind];
  // As that person would see the record: held to their branch when their role is (services/helpers.js findScoped, the branch plugin).
  const store = { tenantId: c.tenantId, branchId: c.branchLocked ? c.homeBranchId : null, createBranchId: c.homeBranchId, branchLocked: Boolean(c.branchLocked) };
  return Boolean(await tenantStore.run(store, () => def.model.exists({ tenantId: c.tenantId, _id: sid(chat.ref.id), ...scopeFilter(c, def.scope) })));
}

/** Bell notification for each member tagged with @ (any kind of chat), linking to the conversation. */
async function notifyMentions(ctx, chat, msg) {
  const where = chat.kind === 'dm' ? '' : ` in ${chat.name}`;
  for (const userId of msg.mentions) {
    if (!(await mayStillOpen(ctx, chat, userId))) continue;
    await notify(ctx.tenantId, userId, { type: 'chat.mention', title: `${ctx.userName} mentioned you${where}`, body: previewText(msg).slice(0, 140), link: `/chat?c=${chat._id}` });
  }
}

export async function send(ctx, id, { text = '', fileIds = [], replyTo, mentions = [], duration } = {}) {
  const chat = await access(ctx, id, { join: true });
  const body = String(text || '').trim();
  if (!body && !fileIds.length) throw ApiError.badRequest('Type a message or attach a file');
  if (fileIds.length > MAX_FILES) throw ApiError.badRequest(`Send at most ${MAX_FILES} files at a time`);
  const files = await assertFiles(ctx, fileIds, { purpose: MEDIA_PURPOSE });
  if (replyTo) {
    const r = await ChatMessage.findOne({ tenantId: ctx.tenantId, chatId: chat._id, _id: assertId(replyTo) }).setOptions({ withDeleted: true }).select('_id');
    if (!r) throw ApiError.badRequest('The message you are replying to is not in this chat');
  }
  // Only members of this chat can be tagged (yourself excluded); anyone else is ignored.
  const tagged = [...new Set(mentions.map(String))].filter((u) => u !== sid(ctx.userId) && memberOf(chat, u)).map(assertId);
  const kind = files.length === 1 && !body && files[0].mime.startsWith('audio/') ? 'voice' : files.length ? 'attachment' : 'text';
  const msg = await ChatMessage.create({
    tenantId: ctx.tenantId, chatId: chat._id, userId: ctx.userId, kind, text: body, fileIds: files.map((f) => f._id), replyTo: replyTo || null,
    mentions: tagged, duration: kind === 'voice' && duration != null ? Math.round(duration) : null,
  });
  if (files.length) await linkFiles(ctx, files, { kind: 'chat', id: chat._id });
  await setLast(ctx, chat, msg, ctx.userName);
  await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id, members: { $elemMatch: { userId: ctx.userId } } }, { $max: { 'members.$.lastReadAt': msg.createdAt } });
  emitChat(chat, 'message');
  if (tagged.length) await notifyMentions(ctx, chat, msg);
  // In a DM the mention already notified the other person.
  if (chat.kind === 'dm' && !tagged.length) await notifyDm(ctx, chat, msg);
  return (await serialize(ctx, [msg]))[0];
}

async function ownMessage(ctx, id, verb) {
  const msg = await ChatMessage.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!msg) throw ApiError.notFound('Message not found');
  const chat = await access(ctx, msg.chatId);
  if (msg.kind === 'system') throw ApiError.badRequest(`Group updates cannot be ${verb}`);
  return { msg, chat, own: sid(msg.userId) === sid(ctx.userId) };
}

export async function editMessage(ctx, id, { text }) {
  const { msg, chat, own } = await ownMessage(ctx, id, 'edited');
  if (!own) throw ApiError.forbidden('You can only edit your own messages');
  const body = String(text || '').trim();
  if (!body && !msg.fileIds.length) throw ApiError.badRequest('A message cannot be empty — delete it instead');
  if (body === msg.text) return (await serialize(ctx, [msg]))[0];
  msg.text = body;
  msg.editedAt = new Date();
  await msg.save();
  if (sid(chat.lastMessage?.msgId) === sid(msg._id)) await setLast(ctx, chat, msg, chat.lastMessage.byName);
  emitChat(chat, 'edit');
  return (await serialize(ctx, [msg]))[0];
}

/** Soft delete: the sender, or an administrator (settings.manage) for moderation. */
export async function removeMessage(ctx, id) {
  const { msg, chat, own } = await ownMessage(ctx, id, 'deleted');
  if (!own && !can(ctx, 'settings.manage')) throw ApiError.forbidden('You can only delete your own messages');
  msg.deletedAt = new Date();
  msg.deletedBy = ctx.userId;
  await msg.save();
  if (sid(chat.lastMessage?.msgId) === sid(msg._id)) await setLast(ctx, chat, msg, chat.lastMessage.byName);
  if (!own) await audit(ctx, 'chat.message_delete', { entity: 'Chat', entityId: chat._id, summary: 'Removed a chat message (moderation)' });
  emitChat(chat, 'delete');
}

/** Every file shared in the chat, newest first. */
export async function files(ctx, id) {
  return sharedFiles(ctx, await access(ctx, id, { join: true }));
}

/**
 * Files shared in a record's discussion (e.g. a project's Files tab). The caller must be able to see
 * the record; reading does not make them a participant. Empty when nobody has started the thread.
 */
export async function recordFiles(ctx, { kind, id }) {
  await loadRecord(ctx, { kind, id });
  const chat = await Chat.findOne({ tenantId: ctx.tenantId, 'ref.kind': kind, 'ref.id': assertId(sid(id)) });
  return chat ? sharedFiles(ctx, chat) : [];
}

async function sharedFiles(ctx, chat) {
  const msgs = await ChatMessage.find({ tenantId: ctx.tenantId, chatId: chat._id, 'fileIds.0': { $exists: true } }).sort({ _id: -1 }).limit(300).select('fileIds userId createdAt');
  const [loaded, users] = await Promise.all([loadFiles(ctx, msgs.flatMap((m) => m.fileIds)), usersById(ctx, msgs.map((m) => m.userId))]);
  const byId = new Map(loaded.map((f) => [f.id, f]));
  return msgs.flatMap((m) => m.fileIds.map((fid) => byId.get(sid(fid))).filter(Boolean).map((f) => ({ ...f, messageId: sid(m._id), sharedBy: users.get(sid(m.userId))?.name || '', sharedAt: m.createdAt })));
}

// ---------------------------------------------------------------- Record threads

/** Get (or start) the discussion thread of a lead, service ticket or project the caller can see. */
export async function recordChat(ctx, { kind, id }) {
  const def = RECORDS[kind];
  const rec = await loadRecord(ctx, { kind, id });
  const name = await def.label(rec, ctx);
  let chat = await Chat.findOne({ tenantId: ctx.tenantId, 'ref.kind': kind, 'ref.id': rec._id });
  const desk = def.desk ? await def.desk(ctx, rec) : [];
  if (!chat) {
    const people = await activeIds(ctx, [ctx.userId, ...def.people(rec), ...desk]);
    try {
      chat = await Chat.create({ tenantId: ctx.tenantId, kind: 'record', name, ref: { kind, id: rec._id }, createdBy: ctx.userId, members: people.map((userId) => ({ userId })) });
    } catch (e) {
      if (e?.code !== 11000) throw e;
      chat = await Chat.findOne({ tenantId: ctx.tenantId, 'ref.kind': kind, 'ref.id': rec._id });
    }
  } else if (chat.name !== name) {
    await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $set: { name } });
    chat.name = name;
  }
  if (desk.length) chat = await addQuietly(ctx, chat, desk);
  if (!memberOf(chat, ctx.userId)) chat = await joinChat(ctx, chat);
  return detail(ctx, chat);
}

/**
 * Keep a record's discussion in step with the people working on it. The lead, service-ticket and
 * project services call this after they assign people (one line each):
 * - the thread is created once two or more people work on the record (or when there is a `note`
 *   to post), with those people as members, and shows in their chat lists before anyone writes;
 * - people assigned later join it, announced as "<X> added A, B" (`created` marks a brand-new
 *   record, whose first members are not announced);
 * - `note` is posted as a system message, e.g. "<X> made this project from lead #12".
 * Nobody is removed here: the chat list already hides threads whose record a person can no longer
 * see. Chat is a side effect, so a failure is logged and never breaks the caller's update.
 */
export async function recordPeopleChanged(ctx, kind, rec, { created = false, note } = {}) {
  try {
    const def = RECORDS[kind];
    const people = await activeIds(ctx, def.people(rec));
    const find = () => Chat.findOne({ tenantId: ctx.tenantId, 'ref.kind': kind, 'ref.id': rec._id });
    let chat = await find();
    let added = [];
    let fresh = false;
    if (!chat) {
      if (people.length < 2 && !note) return null;
      // The desk joins with the first members, but is never announced as "added".
      const desk = def.desk ? (await def.desk(ctx, rec)).filter((u) => !people.some((p) => sid(p) === sid(u))) : [];
      try {
        chat = await Chat.create({ tenantId: ctx.tenantId, kind: 'record', name: await def.label(rec, ctx), ref: { kind, id: rec._id }, createdBy: ctx.userId, members: [...people, ...desk].map((userId) => ({ userId })) });
        fresh = true;
        if (!created) added = people.filter((u) => sid(u) !== sid(ctx.userId));
      } catch (e) {
        if (e?.code !== 11000) throw e;
        chat = await find();
      }
    }
    if (!fresh) {
      added = people.filter((u) => !memberOf(chat, u));
      if (added.length) {
        await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $push: { members: { $each: added.map((userId) => ({ userId, joinedAt: new Date() })) } } });
        chat = await find();
      }
    }
    if (added.length) {
      const users = await usersById(ctx, added);
      await systemMessage(ctx, chat, `${ctx.userName} added ${names(added.map((u) => users.get(sid(u))))}`);
    }
    if (note) await systemMessage(ctx, chat, note);
    if (fresh && !added.length && !note) emitChat(chat, 'members');
    return chat;
  } catch (err) {
    logger.warn({ err, kind, id: sid(rec?._id) }, 'record chat: could not sync the participants');
    return null;
  }
}

/**
 * Keep a record thread's participants in step with its record (used by projects when people leave
 * the team). Does nothing until the thread exists.
 */
export async function syncRecordChat(ctx, ref, { add = [], remove = [] } = {}) {
  const chat = await Chat.findOne({ tenantId: ctx.tenantId, 'ref.kind': ref.kind, 'ref.id': ref.id });
  if (!chat) return;
  const toAdd = (await activeIds(ctx, add)).filter((u) => !memberOf(chat, u));
  if (toAdd.length) await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $push: { members: { $each: toAdd.map((userId) => ({ userId, joinedAt: new Date() })) } } });
  if (remove.length) await Chat.updateOne({ tenantId: ctx.tenantId, _id: chat._id }, { $pull: { members: { userId: { $in: remove.map((u) => assertId(sid(u))) } } } });
  if (toAdd.length || remove.length) emitChat(await Chat.findOne({ tenantId: ctx.tenantId, _id: chat._id }), 'members', remove);
}
