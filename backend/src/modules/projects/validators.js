import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { PROJECT_STATUSES, TASK_STATUSES } from './model.js';

const { id, optId, str, optStr, rupees } = fields;
/** Free text that may be sent blank to clear the field. */
const text = (max) => z.string().trim().max(max);
const date = z.union([z.literal(''), fields.ymd]);
const phone = z.string().trim().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number');
const email = z.union([z.literal(''), fields.email]);
const mapUrl = z.union([z.literal(''), z.string().trim().max(500).regex(/^https:\/\/[^\s<>"']+$/i, 'Paste a link that starts with https://')]);
const contact = z.object({ name: text(140), phone, email, company: text(140) }).partial();

const base = {
  branchId: optId,
  name: str(140).min(2, 'Give the project a name'),
  status: z.enum(PROJECT_STATUSES),
  customerId: optId,
  contact,
  siteAddress: text(500),
  mapUrl,
  scopeNotes: text(5000),
  value: rupees,
  startDate: date,
  endDate: date,
  ownerId: optId,
};

export const listQuery = z.object({
  q: optStr(100), status: z.enum(PROJECT_STATUSES).optional(), tab: z.enum(['active', 'closed', 'all']).optional(), customerId: id.optional(),
  page: z.coerce.number().optional(), limit: z.coerce.number().optional(),
});
export const create = z.object({ ...base, memberIds: z.array(id).max(100).optional() }).partial({ status: true, customerId: true, contact: true, siteAddress: true, mapUrl: true, scopeNotes: true, value: true, startDate: true, endDate: true, ownerId: true });
export const update = z.object(base).partial();
export const recordParams = z.object({ kind: z.enum(['lead', 'service']), id });
export const fromRecord = z.object({ name: optStr(140) });
export const members = z.object({ add: z.array(id).max(100).optional(), remove: z.array(id).max(100).optional() });
export const createTask = z.object({ title: str(200).min(1, 'Describe the task'), notes: text(2000).optional(), assigneeId: optId, dueDate: date.optional(), status: z.enum(TASK_STATUSES).optional() });
export const updateTask = z.object({ title: str(200).min(1, 'Describe the task'), notes: text(2000), assigneeId: optId, dueDate: date, status: z.enum(TASK_STATUSES), order: z.coerce.number().int().min(0).max(1e6) }).partial();
export const files = z.object({ fileIds: z.array(id).min(1).max(20) });
export const linkService = z.object({ serviceId: id });
export const linkDoc = z.object({ docId: id });
