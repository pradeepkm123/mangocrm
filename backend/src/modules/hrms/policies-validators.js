import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { CATEGORY_KEYS, STATUS_KEYS, LIMITS } from './policies-catalog.js';

/** What the policy library takes (docs/HRMS_PLAN.md H7). Text has no NUL character; a day is a real calendar day. */
const noNul = (s) => !s.includes('\u0000');
const text = (max, label, min = 1) => fields.str(max).min(min, `Write ${label}`).refine(noNul, 'That text is not allowed');
const optText = (max) => fields.str(max).refine(noNul, 'That text is not allowed').optional();
const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
const rev = z.number().int().min(0).max(1_000_000);

const versionInput = z.object({ fileId: fields.id, effectiveFrom: fields.ymd.optional(), note: optText(LIMITS.note) });

export const listQuery = z.object({
  status: z.enum(STATUS_KEYS).optional(),
  category: z.enum(CATEGORY_KEYS).optional(),
  q: fields.str(100).refine(noNul, 'That text is not allowed').optional(),
  ...paging,
});
export const createBody = z.object({
  title: text(LIMITS.title, 'the policy title', 3),
  category: z.enum(CATEGORY_KEYS, { message: 'Choose a category' }),
  summary: optText(LIMITS.summary),
  version: versionInput.optional(),
});
export const patchBody = z.object({
  rev,
  title: text(LIMITS.title, 'the policy title', 3).optional(),
  category: z.enum(CATEGORY_KEYS, { message: 'Choose a category' }).optional(),
  summary: optText(LIMITS.summary),
});
export const versionBody = versionInput.extend({ rev: rev.optional() });
export const statusBody = z.object({
  to: z.enum(STATUS_KEYS, { message: 'Choose draft, current or retired' }),
  reason: optText(LIMITS.reason),
  rev: rev.optional(),
}).superRefine((b, c) => {
  if (b.to === 'retired' && !b.reason) c.addIssue({ code: 'custom', path: ['reason'], message: 'Say why the policy is retired' });
});
export const historyQuery = z.object(paging);
