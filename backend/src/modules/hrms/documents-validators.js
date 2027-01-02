import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { strictInt } from './numbers.js';
import { CODE_PATTERN, CODE_MESSAGE } from './code-form.js';
import { TYPE_KEYS, TEMPLATE_TYPES, UPLOAD_TYPES, DOC_STATUSES, DOC_SOURCES, REQUIRABLE_TYPES, DOC_LIMITS, EXTRA_NAME } from './documents-catalog.js';

/** Request shapes of the employee documents area (docs/HRMS_PLAN.md H3). */

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
/** Search words go into a regular expression, which the database refuses when it holds a null character (it would be a 500). */
const noNul = (v) => !v || !String(v).includes('\u0000');
const q = fields.optStr(100).refine(noNul, 'Remove the null character');
/** A day, or null / '' to clear one. */
const day = fields.ymd.nullish().or(z.literal('').transform(() => null));
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);

// ---------- Documents ----------

export const docList = z.object({
  userId: fields.id.optional(), type: z.enum(TYPE_KEYS).optional(), status: z.enum(DOC_STATUSES).optional(), source: z.enum(DOC_SOURCES).optional(),
  expiry: z.enum(['expired', 'expiring']).optional(), q, ...paging,
});
export const missingQuery = z.object({ type: z.enum(REQUIRABLE_TYPES).optional(), q, branchId: fields.id.optional(), ...paging });
export const docQuery = z.object({ include: z.enum(['data']).optional(), version: strictInt({ min: 1, max: 1_000_000, what: 'a version number' }).optional() });
export const openQuery = z.object({ version: strictInt({ min: 1, max: 1_000_000, what: 'a version number' }).optional(), mode: z.enum(['view', 'download']).optional() });
export const logQuery = z.object(paging);

/** The values of a template's `{{extra.name}}` placeholders: one line of plain text each. */
export const extraValues = z.record(z.string().regex(EXTRA_NAME, 'Use lower case letters, digits and underscores'), z.string().trim().max(DOC_LIMITS.extraValue)
  .transform((v) => v.replace(/\s+/g, ' '))
  .refine((v) => !/\{\{|\}\}/.test(v), 'A value cannot contain {{ or }}'))
  .refine((o) => Object.keys(o).length <= DOC_LIMITS.extraKeys, `Up to ${DOC_LIMITS.extraKeys} values`);

export const generateBody = z.object({
  userId: fields.id,
  type: z.enum(TEMPLATE_TYPES, { message: 'Choose a letter type' }),
  templateId: fields.optId,
  extra: extraValues.optional(),
  title: fields.str(DOC_LIMITS.title).min(2).optional(),
  note: fields.str(DOC_LIMITS.note).optional(),
});
export const regenerateBody = z.object({ templateId: fields.optId, extra: extraValues.optional(), note: fields.str(DOC_LIMITS.note).optional() });

const lastDay = day.refine((d) => !d || d <= `${Number(today().slice(0, 4)) + DOC_LIMITS.validYears}-12-31`, 'That last day is too far ahead');
export const uploadBody = z.object({
  userId: fields.id,
  type: z.enum(UPLOAD_TYPES, { message: 'Choose what kind of paper this is' }),
  title: fields.str(DOC_LIMITS.title).min(2, 'Give the document a title'),
  fileId: fields.id,
  validUntil: lastDay.optional(),
  note: fields.str(DOC_LIMITS.note).optional(),
});
export const versionBody = z.object({ fileId: fields.id, note: fields.str(DOC_LIMITS.note).optional() });
export const patchDoc = z.object({ title: fields.str(DOC_LIMITS.title).min(2, 'Give the document a title').optional(), validUntil: lastDay.optional() });
export const releaseBody = z.object({ emailEmployee: z.boolean().optional() });
export const revokeBody = z.object({ reason: fields.str(DOC_LIMITS.reason).min(3, 'Say why it is revoked') });

// ---------- Templates ----------

export const templateList = z.object({ type: z.enum(TEMPLATE_TYPES).optional(), status: z.enum(['draft', 'approved']).optional() });
const templateText = {
  name: fields.str(DOC_LIMITS.templateName).min(3, 'Name the template'),
  subject: z.string().trim().max(DOC_LIMITS.subject),
  body: z.string().max(DOC_LIMITS.body).refine((b) => b.trim().length >= 10, 'Write the letter'),
  notice: z.string().trim().max(DOC_LIMITS.note),
};
export const createTemplate = z.object({
  type: z.enum(TEMPLATE_TYPES, { message: 'Choose a letter type' }), name: templateText.name, subject: templateText.subject.optional(), body: templateText.body, notice: templateText.notice.optional(),
});
export const patchTemplate = z.object({ name: templateText.name.optional(), subject: templateText.subject.optional(), body: templateText.body.optional(), notice: templateText.notice.optional() });

// ---------- Letter settings ----------

export const lettersSettings = z.object({
  signatoryName: fields.str(DOC_LIMITS.signatory).optional(),
  signatoryTitle: fields.str(DOC_LIMITS.signatory).optional(),
  placeSignature: z.boolean().optional(),
  // A type's format ('' puts the standard one back). What is wrong with one is told per type by the service.
  referenceFormats: z.partialRecord(z.enum(TYPE_KEYS), z.string().trim().max(DOC_LIMITS.format)).optional(),
  requiredTypes: z.array(z.enum(REQUIRABLE_TYPES)).max(REQUIRABLE_TYPES.length).optional(),
  expiryWarnDays: z.number().int('Use whole days').min(1).max(365).optional(),
});

// ---------- Payslip files ----------

export const payslipGenerate = z.object({ month: fields.month });
export const payslipList = z.object({ month: fields.month, q, status: z.enum(['none', 'current', 'outdated', 'revoked']).optional(), ...paging });

// ---------- Employee directory ----------

export const employeeList = z.object({
  status: z.enum(['active', 'invited', 'disabled']).optional(), branchId: fields.id.optional(), department: fields.optStr(60).refine(noNul, 'Remove the null character'), q, ...paging,
});
export const employeeQuery = z.object({ include: z.enum(['pay']).optional() });
const code = z.string().trim().regex(CODE_PATTERN, CODE_MESSAGE);
export const profilePatch = z.object({
  employeeCode: code.nullish().or(z.literal('').transform(() => null)).optional(),
  department: fields.str(60).nullish().or(z.literal('').transform(() => null)).optional(),
  joinDate: day.refine((d) => !d || (d >= '1950-01-01' && d <= `${Number(today().slice(0, 4)) + 5}-12-31`), 'Enter a real joining date').optional(),
  dob: day.refine((d) => !d || (d >= '1900-01-01' && d <= today()), 'Enter a real date of birth, not in the future').optional(),
});
