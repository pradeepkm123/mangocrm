import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { PURPOSES, LANGUAGES, CAMPAIGN_STATUSES, ITEM_STATUSES } from './model.js';

const { str, optStr, phone } = fields;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
// The uploaded sheet as CSV text (the page turns .xlsx into CSV); 1000 rows fit well under this.
const csv = z.string().min(1, 'Upload a file').max(900_000, 'The file is too large: keep it under 1000 rows');
const heading = z.string().trim().max(120);
const mapping = z.object({
  name: heading.optional(), phone: heading.optional(), company: heading.optional(), email: heading.optional(),
  language: heading.optional(), note: heading.optional(), amount: heading.optional(),
}).optional();
// E.164 (+ and 8–15 digits) or a 10-digit Indian number.
const callerId = z.string().trim().regex(/^(\+[1-9]\d{7,14}|[6-9]\d{9})$/, 'Use +91 and the 10-digit number, e.g. +919876543210');

export const preview = z.object({ csv, mapping, purpose: z.enum(PURPOSES) });

export const create = z.object({
  name: str(120).min(2, 'Give the campaign a name'),
  purpose: z.enum(PURPOSES),
  language: z.enum(LANGUAGES).default('auto'),
  instructions: optStr(2000),
  createLeads: z.boolean().optional(),
  csv,
  mapping,
  fileName: optStr(200),
  consent: z.literal(true, { message: 'Confirm that the people in this list agreed to be called' }),
  start: z.boolean().optional(),
});

export const list = z.object({ status: z.enum(CAMPAIGN_STATUSES).optional() });

export const items = z.object({
  status: z.enum([...ITEM_STATUSES, 'open', 'unreached']).optional(),
  q: optStr(80),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const settings = z.object({
  apiKey: z.string().trim().max(200).nullable().optional(), // '' or null removes the saved key
  agentId: z.string().trim().max(80).regex(/^[A-Za-z0-9-]*$/, 'The agent ID has letters, digits and dashes only').optional(),
  fromNumber: callerId.optional().or(z.literal('')),
  agentName: str(40).min(1).optional(),
  callStart: hhmm.optional(),
  callEnd: hhmm.optional(),
  days: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day').max(7).optional(),
  maxAttempts: z.coerce.number().int().min(1).max(5).optional(),
  retryGapMin: z.coerce.number().int().min(15).max(24 * 60).optional(),
  transferNumber: callerId.optional().or(z.literal('')),
  officeStart: hhmm.optional(),
  officeEnd: hhmm.optional(),
});

export const testCall = z.object({ phone, purpose: z.enum(PURPOSES).default('qualify'), language: z.enum(['en', 'ta', 'hi']).default('en') });

export const optOut = {
  list: z.object({ q: optStr(80) }),
  create: z.object({ phone, name: optStr(140), reason: optStr(300) }),
};
