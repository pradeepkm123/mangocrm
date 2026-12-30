import { z } from 'zod';
import { fields } from '../../validators/index.js';

const { id, optStr, ymd } = fields;
const format = z.enum(['csv', 'xlsx']).optional();
const scope = { from: ymd.optional(), to: ymd.optional(), productId: id.optional(), brand: optStr(80), category: optStr(80), format };

export const V = {
  keyParam: z.object({ key: z.string().trim().min(2).max(40).regex(/^[a-z_]+$/) }),
  report: z.object({ ...scope, partnerId: id.optional(), vendorId: id.optional(), serial: optStr(80) }),
  // In a partner's portal the other side is a partner or 'company'.
  portal: z.object({ ...scope, partnerId: z.union([id, z.literal('company')]).optional() }),
};
