import { User } from '../../models/index.js';
import { Branch } from '../branches/index.js';
import { peopleNamed, filesById, sid, ymdIST } from './common.js';
import {
  KIND_LABEL, STEPS, LIMITS, EMPLOYEE_CAN_REPLY, REOPENABLE, TRANSITIONS, STATUS_SETTABLE,
  categoryLabel, statusLabel, employeeStatusLabel,
} from './grievance-catalog.js';

/** Where a ticket last entered a status (the tracking page's steps). */
const enteredAt = (t, key) => [...(t.timeline || [])].reverse().find((s) => s.to === key)?.at || null;
const steps = (t, label) => STEPS.map((key) => ({ key, label: label(key), at: enteredAt(t, key), current: t.status === key }));
const pendingRequest = (t) => (t.reopenRequests || []).find((r) => r.status === 'pending');

/**
 * A ticket as its SENDER reads it. Nothing internal: no priority, no assignee (only the officer's name, and
 * the label the officer wrote under), no internal note, no id of any officer, no word of who else may see it.
 */
export async function shapeMine(ctx, t) {
  const replies = (t.thread || []).filter((m) => m.kind === 'reply');
  const [names, files] = await Promise.all([
    peopleNamed(ctx.tenantId, [...replies.filter((m) => m.by === 'officer').map((m) => m.authorId), t.assignedTo]),
    filesById(ctx.tenantId, t.fileIds || []),
  ]);
  const request = pendingRequest(t);
  return {
    id: sid(t), ticketId: t.ticketId, kind: t.kind, kindLabel: KIND_LABEL[t.kind], category: t.category, categoryLabel: categoryLabel(t.category),
    subject: t.subject, description: t.description, concerns: t.concerns,
    status: t.status, statusLabel: employeeStatusLabel(t.status), steps: steps(t, employeeStatusLabel),
    officer: t.assignedTo && names.get(String(t.assignedTo)) ? { name: names.get(String(t.assignedTo)).name } : null,
    thread: replies.map((m) => ({
      id: sid(m), from: m.by === 'employee' ? 'you' : 'officer', label: m.by === 'officer' ? m.label : null,
      authorName: m.by === 'officer' ? names.get(String(m.authorId))?.name || 'Former employee' : null,
      text: m.text, isResolution: Boolean(m.isResolution), at: m.at,
    })),
    timeline: (t.timeline || []).map((s) => ({ at: s.at, status: s.to, statusLabel: employeeStatusLabel(s.to), by: s.by === 'employee' ? 'you' : 'officer', reason: s.reason || null })),
    resolution: t.resolution?.text ? { text: t.resolution.text, at: t.resolution.at } : null,
    acknowledgedAt: t.acknowledgedAt, closedAt: t.closedAt, closeReason: t.closeReason || null,
    reopenRequests: (t.reopenRequests || []).map((r) => ({ id: sid(r), reason: r.reason, at: r.at, status: r.status, decidedAt: r.decidedAt, decisionReason: r.decisionReason || null })),
    attachments: (t.fileIds || []).map((f) => files.get(String(f))).filter(Boolean),
    canReply: EMPLOYEE_CAN_REPLY.includes(t.status) && (t.thread || []).length < LIMITS.messages,
    canAcknowledge: t.status === 'resolved',
    canRequestReopen: REOPENABLE.includes(t.status) && !request && (t.reopenRequests || []).length < LIMITS.reopenRequests,
    // `updatedAt` moves with every internal note, priority and assignment, which the sender must not be able to see happen: the last thing they were shown is the last thing they may know of.
    createdAt: t.createdAt, updatedAt: t.lastActivityAt, lastActivityAt: t.lastActivityAt,
  };
}

/** The sender's own tickets, as a list: no text, no files. */
export function shapeMineList(t) {
  return {
    id: sid(t), ticketId: t.ticketId, kind: t.kind, kindLabel: KIND_LABEL[t.kind], category: t.category, categoryLabel: categoryLabel(t.category),
    subject: t.subject, status: t.status, statusLabel: employeeStatusLabel(t.status),
    replies: (t.thread || []).filter((m) => m.kind === 'reply' && m.by === 'officer').length,
    attachments: (t.fileIds || []).length, createdAt: t.createdAt, updatedAt: t.lastActivityAt, lastActivityAt: t.lastActivityAt,
  };
}

/**
 * The tickets as an officer's list shows them. The subject and who sent it are in the list only for an ordinary
 * ticket; a sensitive one shows neither until it is opened (which is audited). No file is listed.
 */
export async function shapeList(ctx, tickets) {
  if (!tickets.length) return [];
  const open = tickets.filter((t) => !t.sensitive);
  const [names, senders] = await Promise.all([
    peopleNamed(ctx.tenantId, tickets.map((t) => t.assignedTo)),
    peopleNamed(ctx.tenantId, open.map((t) => t.submittedBy)),
  ]);
  return tickets.map((t) => ({
    id: sid(t), ticketId: t.ticketId, kind: t.kind, kindLabel: KIND_LABEL[t.kind], category: t.category, categoryLabel: categoryLabel(t.category),
    sensitive: t.sensitive, concerns: t.concerns, priority: t.priority, status: t.status, statusLabel: statusLabel(t.status),
    subject: t.sensitive ? null : t.subject,
    submittedBy: t.sensitive ? null : senders.get(String(t.submittedBy)) || { id: String(t.submittedBy), name: 'Former employee', title: null },
    assignedTo: t.assignedTo ? names.get(String(t.assignedTo)) || { id: String(t.assignedTo), name: 'Former employee', title: null } : null,
    attachments: (t.fileIds || []).length, messages: (t.thread || []).filter((m) => m.kind === 'reply').length,
    reopenPending: Boolean(pendingRequest(t)), sample: Boolean(t.sample),
    createdAt: t.createdAt, updatedAt: t.updatedAt, lastActivityAt: t.lastActivityAt,
  }));
}

/** One ticket for an officer who may see it: everything, with the people named. `extra` is what the service adds (what they may do, who may be assigned). */
export async function shapeOfficer(ctx, t, extra = {}) {
  const [names, files] = await Promise.all([
    peopleNamed(ctx.tenantId, [
      t.submittedBy, t.assignedTo, t.assignedBy, t.resolution?.by,
      ...(t.thread || []).map((m) => m.authorId), ...(t.timeline || []).map((s) => s.userId), ...(t.reopenRequests || []).map((r) => r.decidedBy),
    ]),
    filesById(ctx.tenantId, t.fileIds || []),
  ]);
  const person = (id) => (id ? names.get(String(id)) || { id: String(id), name: 'Former employee', title: null } : null);
  const sender = person(t.submittedBy);
  const home = sender ? await User.findOne({ tenantId: ctx.tenantId, _id: t.submittedBy }).setOptions({ withDeleted: true }).select('branchId').lean() : null;
  const branch = home?.branchId ? await Branch.findOne({ tenantId: ctx.tenantId, _id: home.branchId }).setOptions({ withDeleted: true }).select('name').lean() : null;
  return {
    id: sid(t), ticketId: t.ticketId, kind: t.kind, kindLabel: KIND_LABEL[t.kind], category: t.category, categoryLabel: categoryLabel(t.category),
    subject: t.subject, description: t.description, concerns: t.concerns, sensitive: t.sensitive,
    priority: t.priority, status: t.status, statusLabel: statusLabel(t.status),
    submittedBy: sender && { ...sender, branch: branch?.name || null },
    assignedTo: person(t.assignedTo), assignedAt: t.assignedAt, assignedBy: person(t.assignedBy),
    thread: (t.thread || []).map((m) => ({
      id: sid(m), by: m.by, label: m.label || null, kind: m.kind, text: m.text, isResolution: Boolean(m.isResolution), at: m.at,
      author: person(m.authorId),
    })),
    timeline: (t.timeline || []).map((s) => ({ at: s.at, from: s.from, to: s.to, statusLabel: statusLabel(s.to), by: s.by, user: person(s.userId), reason: s.reason || null })),
    resolution: t.resolution?.text ? { text: t.resolution.text, at: t.resolution.at, by: person(t.resolution.by) } : null,
    acknowledgedAt: t.acknowledgedAt, closedAt: t.closedAt, closeReason: t.closeReason || null,
    reopenRequests: (t.reopenRequests || []).map((r) => ({ id: sid(r), reason: r.reason, at: r.at, from: r.from, status: r.status, decidedAt: r.decidedAt, decidedBy: person(r.decidedBy), decisionReason: r.decisionReason || null })),
    attachments: (t.fileIds || []).map((f) => files.get(String(f))).filter(Boolean),
    nextStatuses: (TRANSITIONS[t.status] || []).filter((s) => STATUS_SETTABLE.includes(s)),
    sample: Boolean(t.sample), createdAt: t.createdAt, updatedAt: t.updatedAt, lastActivityAt: t.lastActivityAt,
    ...extra,
  };
}

/** CSV columns of the export: the ticket's id, kind, category, priority, status, dates (India time) and the officer's name. No sender, no text. */
export const CSV_COLUMNS = (names) => [
  { label: 'Ticket id', get: (t) => t.ticketId },
  { label: 'Kind', get: (t) => KIND_LABEL[t.kind] },
  { label: 'Category', get: (t) => categoryLabel(t.category) },
  { label: 'Confidential', get: (t) => (t.sensitive ? 'Yes' : 'No') },
  { label: 'Priority', get: (t) => t.priority },
  { label: 'Status', get: (t) => statusLabel(t.status) },
  { label: 'Submitted on', get: (t) => ymdIST(t.createdAt) },
  { label: 'Last activity on', get: (t) => ymdIST(t.lastActivityAt || t.updatedAt) },
  { label: 'Resolved on', get: (t) => (t.resolution?.at ? ymdIST(t.resolution.at) : '') },
  { label: 'Closed on', get: (t) => (t.closedAt ? ymdIST(t.closedAt) : '') },
  { label: 'Assigned officer', get: (t) => (t.assignedTo ? names.get(String(t.assignedTo))?.name || 'Former employee' : '') },
];
