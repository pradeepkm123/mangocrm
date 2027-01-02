import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { CATEGORY_KEYS, KINDS, CONCERNS, PRIORITIES, STATUS_KEYS, LIMITS } from './grievance-catalog.js';

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
const q = fields.optStr(100);
const text = (max, label, min = 1) => fields.str(max).min(min, `Write ${label}`);

// ---------- Employee ----------

export const submitBody = z.object({
  category: z.enum(CATEGORY_KEYS, { message: 'Choose what this is about' }),
  subject: fields.str(LIMITS.subject).min(3, 'Give it a subject'),
  description: fields.str(LIMITS.description).min(10, 'Describe it in a few words'),
  concerns: z.enum(CONCERNS, { message: 'Choose who this is about' }).optional(),
  fileIds: z.array(fields.id).max(LIMITS.files, `Attach up to ${LIMITS.files} files`).optional(),
});
export const replyBody = z.object({ text: text(LIMITS.message, 'your reply') });
export const reopenRequestBody = z.object({ reason: text(LIMITS.reopenReason, 'why it should be reopened', 5) });
export const myList = z.object({ status: z.enum(STATUS_KEYS).optional(), ...paging });

// ---------- HR ----------

export const officerReply = z.object({ text: text(LIMITS.message, 'the reply'), waitForEmployee: z.boolean().optional() });
export const noteBody = z.object({ text: text(LIMITS.message, 'the note') });
export const triageBody = z.object({ priority: z.enum(PRIORITIES, { message: 'Choose low, medium, high or urgent' }) });
export const assignBody = z.object({ userId: z.union([fields.id, z.null()], { message: 'Choose an officer, or null to unassign' }) });
export const statusBody = z.object({ to: z.enum(STATUS_KEYS, { message: 'Choose a status' }) });
export const resolveBody = z.object({ resolution: text(LIMITS.resolution, 'the resolution the employee will read', 5) });
export const closeBody = z.object({ reason: text(LIMITS.reason, 'why it is being closed', 3) });
export const decideBody = z.object({
  decision: z.enum(['approve', 'refuse'], { message: 'Approve or refuse the request' }),
  reason: fields.str(LIMITS.reason).optional(),
}).superRefine((b, c) => {
  if (b.decision === 'refuse' && !b.reason) c.addIssue({ code: 'custom', path: ['reason'], message: 'Say why the request is refused' });
});
export const SORTS = ['newest', 'oldest', 'activity', 'priority'];
export const listQuery = z.object({
  status: z.enum(STATUS_KEYS).optional(),
  category: z.enum(CATEGORY_KEYS).optional(),
  priority: z.enum(PRIORITIES).optional(),
  kind: z.enum(KINDS).optional(),
  assignedTo: z.union([z.enum(['me', 'none']), fields.id]).optional(),
  q,
  sort: z.enum(SORTS).optional(),
  ...paging,
});
export const exportQuery = listQuery.omit({ page: true, limit: true });
export const settingsBody = z.object({ escalationUserId: z.union([fields.id, z.null()], { message: 'Choose a person, or null to clear it' }) });
