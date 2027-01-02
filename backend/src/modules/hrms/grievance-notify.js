import { emitToUser } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';
import { tellMany } from './audience.js';
import { officersWhoSee } from './grievance-access.js';
import { CONFIDENTIAL_TITLE, KIND_LABEL, categoryLabel } from './grievance-catalog.js';

/**
 * Who is told what about a ticket (type hrms.grievance.*). In the app, and as a web push on devices that have
 * it on: nothing is emailed, and the answers of the routes say so.
 *  - OFFICERS are told only if the ticket is theirs to see (grievance-access.js decides, the same rule as every
 *    read). A sensitive ticket's notification says only "A confidential ticket needs attention" and the ticket
 *    id: no category, no subject, no text.
 *  - The EMPLOYEE is told that something happened, never what was written: no description, no reply text.
 */

const officerLink = (t) => `/hrms/grievances?ticket=${t._id}`;
const mineLink = (t) => `/hrms/feedback?ticket=${t._id}`;

/**
 * Tell the officers who may see the ticket, except the person who did it. When the ticket is assigned and its
 * assignee may still see it, only the assignee is told (a follow-up on someone's ticket is theirs); otherwise
 * everyone who may see it.
 */
export async function tellOfficers(ctx, t, { type, headline, body }) {
  let ids = await officersWhoSee(ctx, t);
  if (t.assignedTo && ids.includes(String(t.assignedTo))) ids = [String(t.assignedTo)];
  const except = String(ctx.userId || '');
  const notice = t.sensitive ? { title: CONFIDENTIAL_TITLE, body: t.ticketId } : { title: headline, body: body || t.ticketId };
  return tellMany(ctx.tenantId, ids.filter((id) => id !== except), { type, ...notice, link: officerLink(t) });
}

/** Tell everyone who may see a NEW ticket. */
export async function tellNew(ctx, t) {
  const ids = (await officersWhoSee(ctx, t)).filter((id) => id !== String(ctx.userId || ''));
  const notice = t.sensitive
    ? { title: CONFIDENTIAL_TITLE, body: t.ticketId }
    : { title: `New ${KIND_LABEL[t.kind].toLowerCase()}`, body: `${t.ticketId}: ${categoryLabel(t.category)}` };
  return tellMany(ctx.tenantId, ids, { type: 'hrms.grievance.new', ...notice, link: officerLink(t) });
}

/** Tell the employee; returns what the officer who caused it is told about delivery. */
export async function tellEmployee(ctx, t, { type, title }) {
  const notified = await tellMany(ctx.tenantId, [t.submittedBy], { type, title, body: t.ticketId, link: mineLink(t) });
  return {
    notified, channels: { app: notified },
    note: notified ? 'Sent to their notifications in the app (and as a push alert on devices that have it on). Nothing is emailed.' : 'No notification could be sent.',
  };
}

/**
 * Tells the open pages of the people who may know about this ticket (its sender and the officers who may see it)
 * to load it again. Never the whole company: a company-wide "something changed" would tell every connected
 * employee, at the second it happens, that somebody has just sent or worked a complaint.
 */
export async function refresh(ctx, t, { also = [] } = {}) {
  try {
    // `also`: people who could read the ticket until this change (an officer it was taken from) and must load it again to find it gone.
    const ids = new Set([String(t.submittedBy), ...(await officersWhoSee(ctx, t)), ...also.filter(Boolean).map(String)]);
    for (const id of ids) emitToUser(id, 'changed', { entity: 'hrms' });
  } catch (err) {
    logger.warn({ err }, 'the open pages were not told to refresh');
  }
}

/** Tell the officer a ticket was given to. */
export async function tellAssignee(ctx, t, userId) {
  const notice = t.sensitive ? { title: CONFIDENTIAL_TITLE, body: t.ticketId } : { title: 'A ticket was given to you', body: t.ticketId };
  return tellMany(ctx.tenantId, [userId], { type: 'hrms.grievance.assigned', ...notice, link: officerLink(t) });
}
