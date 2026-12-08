import { z } from 'zod';
import { fields } from '../../validators/index.js';

const { id, str, optStr, email } = fields;
const RELATED_KINDS = ['lead', 'customer', 'service', 'billing'];
const host = z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^\d{1,3}(\.\d{1,3}){3}$/, 'Enter the server name, e.g. smtp.gmail.com');
const server = z.object({ host, port: z.coerce.number().int().min(1).max(65535), security: z.enum(['ssl', 'starttls', 'none']) });
const password = z.string().max(300).optional().or(z.literal('').transform(() => undefined));

export const account = z.object({
  email,
  fromName: optStr(80),
  username: optStr(160),
  password,
  smtp: server,
  imap: server.nullable().optional(),
  signature: optStr(2000),
  saveToSent: z.boolean().optional(),
});

export const relay = z.object({
  enabled: z.boolean(),
  host, port: z.coerce.number().int().min(1).max(65535), security: z.enum(['ssl', 'starttls', 'none']),
  username: optStr(160),
  password,
  fromEmail: email,
  fromName: optStr(80),
});

const list = z.array(email).max(50);
export const send = z.object({
  to: list.min(1, 'Add at least one recipient'),
  cc: list.optional(),
  bcc: list.optional(),
  subject: str(300).min(1, 'Write a subject'),
  text: z.string().max(100_000).refine((v) => v.trim().length > 0, 'Write the message'),
  fileIds: z.array(id).max(10).optional(),
  related: z.object({ kind: z.enum(RELATED_KINDS), id }).optional(),
  // Attach the PDF of the related billing document (rendered by the server, never uploaded).
  attachPdf: z.boolean().optional(),
});

export const relatedParams = z.object({ kind: z.enum(RELATED_KINDS), id });
export const docParams = z.object({ id });

const folder = z.enum(['inbox', 'sent']).optional();
export const inbox = z.object({ folder, page: z.coerce.number().int().min(1).max(10_000).optional(), limit: z.coerce.number().int().min(5).max(50).optional() });
export const msgQuery = z.object({ folder });
export const uidParams = z.object({ uid: z.string().regex(/^\d{1,10}$/, 'Invalid message') });
export const attParams = z.object({ uid: z.string().regex(/^\d{1,10}$/), index: z.string().regex(/^\d{1,3}$/) });
export const seen = z.object({ folder, seen: z.boolean() });
export const log = z.object({ page: z.coerce.number().optional(), all: z.enum(['1', 'true']).optional(), q: optStr(100) });
