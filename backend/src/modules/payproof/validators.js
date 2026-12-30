import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { CHECK_STATES } from './model.js';

const { id, optId, str, optStr, ymd, rupees } = fields;
const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'];
const positiveRupees = rupees.refine((v) => v > 0, 'Amount must be greater than zero');
const page = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
};
const col = z.coerce.number().int().min(0).max(200).nullable().optional();

export const V = {
  idParam: z.object({ id }),
  list: z.object({
    ...page, tab: z.enum(['waiting', 'flagged', 'verified', 'rejected', 'reports']).optional(), kind: z.enum(['receipt', 'vendor', 'trade']).optional(),
    mode: z.enum(MODES).optional(), q: optStr(100), from: ymd.optional(), to: ymd.optional(),
  }),
  decide: z.object({ note: optStr(500) }),
  reject: z.object({ reason: str(500).min(3, 'Say why the payment is not accepted'), release: z.boolean().optional() }),
  proof: z.object({ fileIds: z.array(id).min(1).max(5) }),
  reference: z.object({ mode: z.enum(MODES), reference: z.string().max(120), partyId: id.optional() }),
  settings: z.object({
    proofFor: z.enum(['non_cash', 'all', 'none']).optional(),
    refuseWithoutProof: z.boolean().optional(),
    // '' takes the keys away.
    razorpayKeyId: z.union([z.literal(''), z.string().trim().regex(/^rzp_(live|test)_[A-Za-z0-9]{6,30}$/, 'A Razorpay key id starts with rzp_live_ or rzp_test_')]).optional(),
    razorpaySecret: z.string().trim().max(100).optional(),
  }),
  statementBody: z.object({ name: optStr(200), accountId: optId }),
  statements: z.object({ ...page }),
  columns: z.object({
    headerRow: z.coerce.number().int().min(0).optional(),
    columns: z.object({ date: col, narration: col, reference: col, credit: col, debit: col, amount: col, type: col }),
  }),
  statementVerify: z.object({ lines: z.array(z.object({ n: z.number().int().min(1), checkId: id.optional() })).min(1).max(500) }),
  // The partner portal
  portalList: z.object({ ...page, side: z.enum(['mine', 'to_me']).optional(), state: z.enum(CHECK_STATES).optional() }),
  report: z.object({
    to: z.union([z.literal('company'), id]),
    amount: positiveRupees, mode: z.enum(MODES), reference: optStr(120), date: z.coerce.date().optional(),
    proofFileIds: z.array(id).max(5).optional(), docIds: z.array(id).max(50).optional(), transferIds: z.array(id).max(50).optional(), note: optStr(500),
  }).refine((b) => !b.date || b.date <= new Date(Date.now() + 864e5), { message: 'The payment date cannot be in the future', path: ['date'] }),
};
