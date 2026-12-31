import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { REQUEST_STATES, CHANGE_KINDS, ACTION_SOURCES, PRIORITIES } from './model.js';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.day('A date as YYYY-MM-DD');
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const page = z.coerce.number().int().min(1).max(10000).optional();
const limit = z.coerce.number().int().min(1).max(100).optional();
/** Rupees in, paise kept. */
const amount = z.coerce.number().positive('Enter an amount').max(1e9).transform((v) => Math.round(v * 100));

export const idParam = z.object({ id });

export const accounts = z.object({
  kind: z.enum(['company', 'network', 'vendor']).optional(),
  state: z.enum(['over', 'near', 'overdue', 'pending', 'no_limit']).optional(),
  q: z.string().trim().max(80).optional(),
  page, limit,
});

export const requests = z.object({
  state: z.enum(REQUEST_STATES).optional(),
  side: z.enum(['company', 'network']).optional(),
  partnerId: id.optional(),
  page, limit,
});

export const history = z.object({
  kind: z.enum(CHANGE_KINDS).optional(),
  customerId: id.optional(), linkId: id.optional(), vendorId: id.optional(), partnerId: id.optional(),
  page, limit,
});

/** A partner asks for more credit: of the company, or a dealer of its distributor (its id). */
export const request = z.object({
  provider: z.union([z.literal('company'), id]),
  additional: amount,
  reason: z.string().trim().min(3, 'Say why you need it').max(500),
  fileIds: z.array(id).max(5).optional(),
});

export const decide = z.object({
  decision: z.enum(['approve', 'partial', 'reject']),
  approvedLimit: amount.optional(),
  note: z.string().trim().max(500).optional(),
})
  .refine((v) => v.decision !== 'partial' || v.approvedLimit, { message: 'Enter the limit you approve', path: ['approvedLimit'] })
  .refine((v) => v.decision !== 'reject' || (v.note && v.note.length >= 3), { message: 'Say why it is rejected', path: ['note'] });

export const dashboard = z.object({ from: ymd.optional(), to: ymd.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'The end date is before the start date', path: ['to'] });

export const aging = z.object({
  side: z.enum(['receivable', 'payable', 'network']).optional(),
  q: z.string().trim().max(80).optional(),
  overdue: flag.optional(),
  page, limit,
});

// G3: the action centre.
export const actionParam = z.object({ source: z.enum(ACTION_SOURCES), id });
export const actions = z.object({
  source: z.enum(ACTION_SOURCES).optional(),
  mine: flag.optional(),
  priority: z.enum(PRIORITIES).optional(),
  assigned: z.enum(['none']).optional(),
  page, limit,
});
export const actionUpdate = z.object({
  assigneeId: id.nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  due: ymd.nullable().optional(),
  remark: z.string().trim().min(1, 'Write a remark').max(500).optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' });
export const actionDecide = z.object({
  decision: z.enum(['approve', 'partial', 'reject', 'review']),
  approvedLimit: amount.optional(),
  note: z.string().trim().max(500).optional(),
})
  .refine((v) => v.decision !== 'partial' || v.approvedLimit, { message: 'Enter the limit you approve', path: ['approvedLimit'] })
  .refine((v) => v.decision !== 'reject' || (v.note && v.note.length >= 3), { message: 'Say why it is rejected', path: ['note'] });
