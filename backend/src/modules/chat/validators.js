import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { RECORD_KINDS } from './model.js';

const { id, optId, str, optStr } = fields;
const people = z.array(id).max(200);

export const listQuery = z.object({ q: optStr(80) });
export const peopleQuery = z.object({ q: optStr(80) });
export const createGroup = z.object({ name: str(80).min(1, 'Give the group a name'), memberIds: people.min(1, 'Choose at least one person') });
export const rename = z.object({ name: str(80).min(1, 'Give the group a name') });
export const members = z.object({ userIds: people.min(1, 'Choose at least one person') });
export const memberRole = z.object({ role: z.enum(['admin', 'member']) });
export const dm = z.object({ userId: id });
export const record = z.object({ kind: z.enum(RECORD_KINDS), id });
export const mute = z.object({ muted: z.boolean() });
export const read = z.object({ messageId: optId });
export const messagesQuery = z.object({ before: id.optional(), limit: z.coerce.number().int().min(1).max(100).optional() });
export const send = z.object({
  text: z.string().max(4000).optional(),
  fileIds: z.array(id).max(10).optional(),
  replyTo: optId,
  mentions: z.array(id).max(50).optional(),
  duration: z.coerce.number().min(0).max(3600).optional(),
});
export const edit = z.object({ text: z.string().max(4000) });
