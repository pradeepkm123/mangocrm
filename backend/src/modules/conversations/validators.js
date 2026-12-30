import { z } from 'zod';
import { fields } from '../../validators/index.js';

const { id } = fields;
const text = z.string().trim().min(1, 'Write a message').max(4000);
const fileIds = z.array(id).max(5, 'Attach up to 5 files').optional();
/** A shipment received short or damaged: which serial numbers (none for goods without them). */
const report = z.object({ kind: z.enum(['shortage', 'damage']), serials: z.array(z.string().trim().min(1).max(80)).max(200).default([]) }).optional();

export const V = {
  list: z.object({ q: z.string().trim().max(100).optional(), with: z.enum(['vendors', 'partners', 'customers']).optional() }),
  contacts: z.object({ q: z.string().trim().max(100).optional() }),
  start: z.object({
    to: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('company') }),
      z.object({ kind: z.literal('partner'), id }),
      z.object({ kind: z.literal('customer'), id }),
    ]),
    subject: z.string().trim().max(160).optional(),
    ref: z.object({ kind: z.enum(['TradeTransfer', 'WarrantyClaim', 'ServiceRequest']), id }).optional(),
    text, fileIds, report,
  }),
  message: z.object({ text, fileIds, report }),
  idParam: z.object({ id }),
  slugId: z.object({ slug: z.string().trim().toLowerCase().min(1).max(80), id }),
};
