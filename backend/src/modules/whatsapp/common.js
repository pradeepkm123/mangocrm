import { Lead, Customer, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, scopeFilter } from '../../middleware/auth.js';
import { userHasPermission } from '../../services/access.service.js';
import { WaNumber, WaThread } from './model.js';
import { WINDOW_MS, phoneRegex } from './config.js';

const sid = (v) => (v ? String(v._id || v) : null);

/** Numbers the user may work with. Managers see every number; staff see enabled numbers open to everyone or to them. */
export async function visibleNumbers(ctx) {
  const all = await WaNumber.find({ tenantId: ctx.tenantId }).sort({ createdAt: 1 });
  if (can(ctx, 'whatsapp.manage')) return all;
  return all.filter((n) => n.enabled && (n.access === 'everyone' || n.memberIds.some((id) => String(id) === String(ctx.userId))));
}

/**
 * Thread filter for a user. Managers see all chats of all numbers. Other staff see the numbers open
 * to them, and within those, depending on the organisation's chat visibility:
 *   all      → every chat of the number
 *   mine_new → chats assigned to them (or their team, by role scope) plus unassigned chats
 *   mine     → only chats assigned to them (or their team)
 */
export function threadScope(ctx, numbers, visibility = 'mine_new') {
  const f = { tenantId: ctx.tenantId, numberId: { $in: numbers.map((n) => n._id) } };
  if (can(ctx, 'whatsapp.manage') || visibility === 'all') return f;
  const mine = scopeFilter(ctx, ['assigneeId', 'helperIds']);
  if (visibility === 'mine') return { ...f, ...mine };
  return mine.$or ? { ...f, $or: [...mine.$or, { assigneeId: null }] } : f;
}

/** Load a thread the user may see, with its number; 404 otherwise. */
export async function loadThread(ctx, id, settings) {
  const numbers = await visibleNumbers(ctx);
  const t = await WaThread.findOne({ ...threadScope(ctx, numbers, settings.chatVisibility), _id: assertId(id) });
  if (!t) throw ApiError.notFound('Chat not found');
  return { thread: t, number: numbers.find((n) => String(n._id) === String(t.numberId)), numbers };
}

/**
 * May this person open chats of this number right now? The rule visibleNumbers applies to a request: a manager (whatsapp.manage, by
 * role or by the person's own grant) any number, everyone else a number that is on and open to everyone or to them. What a
 * notice about a customer's message checks, so its preview never goes to someone taken off the number.
 */
export async function mayOpenNumber(tenantId, number, userId) {
  if (number.enabled && (number.access === 'everyone' || (number.memberIds || []).some((id) => String(id) === String(userId)))) return true;
  return userHasPermission(tenantId, userId, 'whatsapp.manage');
}

/** Can this user see chats of this number (used before assigning a chat to them)? */
export async function userCanSeeNumber(ctx, number, userId) {
  if (number.access === 'everyone') return true;
  if (number.memberIds.some((id) => String(id) === String(userId))) return true;
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: userId }).populate({ path: 'roleId', select: 'permissions' });
  return Boolean(u?.roleId?.permissions?.includes('whatsapp.manage'));
}

export const windowOpen = (thread, now = Date.now()) => Boolean(thread.lastInboundAt && now - new Date(thread.lastInboundAt).getTime() < WINDOW_MS);

/** Find leads/customers with the same phone (any formatting) to link a new chat to. */
export async function matchRecords(ctx, phone) {
  const rx = phoneRegex(phone);
  const [lead, customer] = await Promise.all([
    Lead.findOne({ tenantId: ctx.tenantId, $or: [{ phone: rx }, { whatsapp: rx }] }).sort({ createdAt: -1 }).select('_id assigneeId'),
    Customer.findOne({ tenantId: ctx.tenantId, $or: [{ phone: rx }, { whatsapp: rx }] }).sort({ createdAt: -1 }).select('_id'),
  ]);
  return { lead, customer };
}

/** The chat for (number, phone), created and linked to a matching lead/customer when new. */
export async function findOrCreateThread(ctx, number, phone, { name, sample = false } = {}) {
  const existing = await WaThread.findOne({ tenantId: ctx.tenantId, numberId: number._id, phone });
  if (existing) return { thread: existing, created: false };
  const { lead, customer } = await matchRecords(ctx, phone);
  try {
    const thread = await WaThread.create({
      tenantId: ctx.tenantId, numberId: number._id, phone, name, sample,
      leadId: lead?._id || null, customerId: customer?._id || null, assigneeId: lead?.assigneeId || null,
      lastMessageAt: new Date(),
    });
    return { thread, created: true };
  } catch (e) {
    if (e?.code !== 11000) throw e; // created concurrently by another webhook delivery
    return { thread: await WaThread.findOne({ tenantId: ctx.tenantId, numberId: number._id, phone }), created: false };
  }
}

export const previewOf = (m) => {
  const cap = m.body ? `: ${m.body}` : '';
  const p = {
    image: `Photo${cap}`, sticker: 'Sticker', video: `Video${cap}`, audio: 'Voice message', document: `Document: ${m.media?.name || m.body || 'file'}`,
    location: `Location${m.body ? `: ${m.body}` : ''}`, template: `Template: ${m.body || m.template?.name || ''}`, note: `Note: ${m.body || ''}`,
  }[m.direction === 'note' && m.type !== 'system' ? 'note' : m.type];
  return String(p ?? m.body ?? '').slice(0, 160);
};

/** Client-facing thread. `lead`, `customer`, `assignee` are populated when present. */
export function threadJson(t, numbers = []) {
  const n = numbers.find((x) => String(x._id) === String(t.numberId?._id || t.numberId));
  const lead = t.leadId && t.leadId._id ? t.leadId : null;
  const customer = t.customerId && t.customerId._id ? t.customerId : null;
  const assignee = t.assigneeId && t.assigneeId._id ? t.assigneeId : null;
  const helpers = (t.helperIds || []).map((h) => (h && h._id ? { id: String(h._id), name: h.name } : { id: sid(h) }));
  const leadName = lead ? [lead.firstName, lead.lastName].filter(Boolean).join(' ') : null;
  const ends = t.lastInboundAt ? new Date(new Date(t.lastInboundAt).getTime() + WINDOW_MS) : null;
  return {
    id: String(t._id),
    numberId: sid(t.numberId),
    number: n ? { id: String(n._id), label: n.label, displayNumber: n.displayNumber, sample: n.sample } : null,
    phone: t.phone,
    name: t.name || null,
    title: leadName || customer?.name || t.name || `+${t.phone}`,
    lead: lead ? { id: String(lead._id), leadNo: lead.leadNo, name: leadName, stage: lead.stage } : t.leadId ? { id: sid(t.leadId) } : null,
    customer: customer ? { id: String(customer._id), name: customer.name } : t.customerId ? { id: sid(t.customerId) } : null,
    assignee: assignee ? { id: String(assignee._id), name: assignee.name } : t.assigneeId ? { id: sid(t.assigneeId) } : null,
    helpers,
    labelIds: (t.labelIds || []).map(String),
    status: t.status,
    unread: t.unread,
    lastMessageAt: t.lastMessageAt,
    lastPreview: t.lastPreview,
    lastDirection: t.lastDirection,
    lastInboundAt: t.lastInboundAt,
    windowOpen: windowOpen(t),
    windowEndsAt: ends && ends.getTime() > Date.now() ? ends : null,
    sample: t.sample,
    createdAt: t.createdAt,
  };
}

export const THREAD_POP = [
  { path: 'leadId', select: 'leadNo firstName lastName stage' },
  { path: 'customerId', select: 'name' },
  { path: 'assigneeId', select: 'name' },
  { path: 'helperIds', select: 'name' },
];
