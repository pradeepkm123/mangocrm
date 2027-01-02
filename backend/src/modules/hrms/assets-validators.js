import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { strictRupees, strictInt, strictDecimal, orNull } from './numbers.js';
import {
  CATEGORY_KEYS, CONDITION_KEYS, STATUS_KEYS, OUTCOME_KEYS, ASSIGNMENT_STATUSES, REPAIR_STATUSES, AUDIT_SCOPES, AUDIT_RESULTS, EVENT_TYPES, LIMITS,
} from './assets-catalog.js';

/** Request shapes of the company assets area (docs/HRMS_PLAN.md H6). Money comes in as rupees and is stored as integer paise. */

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
/** Search words go into a regular expression, which the database refuses when it holds a null character (it would be a 500). */
const noNul = (v) => !v || !String(v).includes('\u0000');
const q = fields.optStr(100).refine(noNul, 'Remove the null character');
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
/** A value, or null / '' to clear it. */
const clearable = (schema) => schema.nullish().or(z.literal('').transform(() => null));
const day = clearable(fields.ymd);
/** A day that is not in the past (India time): an expected return, an expected return from repair. */
const notPast = (what) => day.refine((d) => !d || d >= today(), `${what} cannot be in the past`);
const bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());
const text = (max, what, min = 1) => fields.str(max).min(min, `Write ${what}`);
const names = (max, what) => z.array(z.string().trim().min(1).max(LIMITS.accessory)).max(max, `Up to ${max} ${what}`);
const ids = (max, what) => z.array(fields.id).max(max, `Attach up to ${max} ${what}`);
// Strict (numbers.js): "0x10", "1e3" and " " are not money; the number parser would have read them as 16, 1000 and 0.
const rupees = (what) => orNull(strictRupees({ what }));

// ---------- The register ----------

const assetFields = {
  name: clearable(fields.str(LIMITS.name)),
  brand: clearable(fields.str(LIMITS.brand)),
  model: clearable(fields.str(LIMITS.model)),
  serial: clearable(fields.str(LIMITS.serial)),
  purchaseDate: clearable(fields.ymd.refine((d) => d <= today(), 'The purchase date cannot be in the future')),
  purchaseValue: rupees('the purchase value'),
  warrantyExpiry: day,
  location: clearable(fields.str(LIMITS.location)),
  branchId: fields.optId,
  condition: z.enum(CONDITION_KEYS, { message: 'Choose new, good, fair, poor or damaged' }),
  notes: clearable(fields.str(LIMITS.notes)),
  usefulLifeYears: orNull(strictInt({ min: 1, max: LIMITS.usefulLifeYears, what: 'whole years' })),
  salvagePercent: orNull(strictDecimal({ min: 0, max: 100, what: 'a percent' })),
};
export const registerBody = z.object({
  category: z.enum(CATEGORY_KEYS, { message: 'Choose what kind of asset this is' }),
  ...Object.fromEntries(Object.entries(assetFields).map(([k, v]) => [k, v.optional()])),
  photos: ids(LIMITS.photos, 'photographs').optional(),
});
export const patchBody = z.object(Object.fromEntries(Object.entries(assetFields).map(([k, v]) => [k, v.optional()])));
export const photosBody = z.object({ fileIds: ids(LIMITS.photos, 'photographs').min(1, 'Choose the photographs') });

export const SORTS = ['tag', 'newest', 'warranty', 'purchase', 'name'];
export const listQuery = z.object({
  status: z.enum(STATUS_KEYS).optional(), category: z.enum(CATEGORY_KEYS).optional(), condition: z.enum(CONDITION_KEYS).optional(),
  branchId: fields.id.optional(), assigneeId: fields.id.optional(), q,
  warranty: z.enum(['expiring', 'expired']).optional(), overdue: bool.optional(), sort: z.enum(SORTS).optional(), ...paging,
});
export const historyQuery = z.object({ type: z.enum(EVENT_TYPES).optional(), ...paging });
export const dashboardQuery = z.object({ branchId: fields.id.optional() });
export const conditionQuery = z.object({ branchId: fields.id.optional(), category: z.enum(CATEGORY_KEYS).optional() });
export const warrantyQuery = z.object({
  state: z.enum(['expiring', 'expired']).optional(), within: strictInt({ min: 1, max: LIMITS.maxAlertDays, what: 'whole days' }).optional(),
  category: z.enum(CATEGORY_KEYS).optional(), branchId: fields.id.optional(), q, ...paging,
});
export const bookValueQuery = z.object({ branchId: fields.id.optional(), category: z.enum(CATEGORY_KEYS).optional(), ...paging });
export const REASONS = ['past_useful_life', 'poor_condition', 'repeated_repairs', 'repair_cost'];
export const planQuery = z.object({ reason: z.enum(REASONS).optional(), category: z.enum(CATEGORY_KEYS).optional(), branchId: fields.id.optional(), ...paging });

/** A manual move of status (available, quarantine, retired, missing): the note says why. */
export const statusBody = z.object({
  to: z.enum(['available', 'quarantine', 'retired', 'missing'], { message: 'Choose available, quarantine, retired or missing' }),
  note: text(LIMITS.reason, 'why', 3),
});

// ---------- Assignment, handover, return ----------

export const assignBody = z.object({
  userId: fields.id,
  conditionOut: z.enum(CONDITION_KEYS).optional(),
  accessories: names(LIMITS.accessories, 'accessories').optional(),
  photos: ids(LIMITS.photos, 'photographs').optional(),
  expectedReturn: notPast('The expected return').optional(),
  note: clearable(fields.str(LIMITS.reason)).optional(),
});
export const assignmentList = z.object({
  status: z.enum(ASSIGNMENT_STATUSES).optional(), userId: fields.id.optional(), assetId: fields.id.optional(),
  overdue: bool.optional(), unacknowledged: bool.optional(), q, ...paging,
});
export const ackBody = z.object({
  stage: z.enum(['handover', 'return'], { message: 'Say whether this is the handover or the return form' }),
  fileId: fields.id.optional(),
  note: fields.str(LIMITS.note).optional(),
});
export const formQuery = z.object({ stage: z.enum(['handover', 'return']).optional() });
export const returnBody = z.object({
  conditionIn: z.enum(CONDITION_KEYS).optional(),
  accessoriesReturned: names(LIMITS.accessories, 'accessories').optional(),
  damaged: z.array(z.string().trim().min(1).max(LIMITS.accessory * 2)).max(LIMITS.damaged, `Up to ${LIMITS.damaged} items`).optional(),
  serialSeen: fields.optStr(LIMITS.serial),
  serialVerified: z.boolean().optional(),
  note: clearable(fields.str(LIMITS.note)).optional(),
  outcome: z.enum(OUTCOME_KEYS, { message: 'Choose where the asset goes: available, repair, quarantine, retired or missing' }),
  photos: ids(LIMITS.photos, 'photographs').optional(),
});
export const approveBody = z.object({ outcome: z.enum(OUTCOME_KEYS).optional(), note: clearable(fields.str(LIMITS.note)).optional() });
export const rejectBody = z.object({ reason: text(LIMITS.reason, 'why the return is sent back', 3) });

// ---------- Repairs ----------

export const raiseRepairBody = z.object({
  issue: text(LIMITS.issue, 'what is wrong', 3),
  provider: fields.optStr(LIMITS.provider),
  warrantyService: z.boolean().optional(),
  expectedBack: notPast('The day it is expected back').optional(),
});
export const repairList = z.object({ status: z.enum(REPAIR_STATUSES).optional(), assetId: fields.id.optional(), q, ...paging });
export const startRepairBody = z.object({
  provider: text(LIMITS.provider, 'the service provider'),
  warrantyService: z.boolean().optional(),
  expectedBack: notPast('The day it is expected back').optional(),
  note: clearable(fields.str(LIMITS.note)).optional(),
});
export const replacementBody = z.object({ assetId: fields.id, expectedReturn: notPast('The expected return').optional() });
export const completeRepairBody = z.object({
  conditionAfter: z.enum(CONDITION_KEYS, { message: 'Say what condition it is in after the repair' }),
  cost: rupees('the repair cost').optional(),
  note: clearable(fields.str(LIMITS.note)).optional(),
});
export const cancelRepairBody = z.object({ reason: text(LIMITS.reason, 'why the repair is cancelled', 3) });

// ---------- Audit runs and reconciliation ----------

export const createAudit = z.object({
  title: fields.str(LIMITS.title).min(3, 'Give the audit a title').optional(),
  scope: z.enum(AUDIT_SCOPES, { message: 'Choose all assets, one branch or one category' }),
  branchId: fields.optId,
  category: z.enum(CATEGORY_KEYS).optional(),
});
export const auditList = z.object({ status: z.enum(['open', 'closed']).optional(), ...paging });
export const auditQuery = z.object({
  result: z.enum(AUDIT_RESULTS).optional(), q, page: paging.page, limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const marksBody = z.object({
  marks: z.array(z.object({
    assetId: fields.id, result: z.enum(AUDIT_RESULTS, { message: 'Choose found, missing, wrong place, damaged or not checked' }), note: clearable(fields.str(LIMITS.note)).optional(),
  })).min(1, 'Mark at least one asset').max(LIMITS.marks, `Up to ${LIMITS.marks} assets at a time`),
});
export const closeAuditBody = z.object({ applyMissing: z.boolean().optional(), applyFound: z.boolean().optional() });
export const reconcileQuery = z.object({ userId: fields.id });

// ---------- Settings ----------

export const settingsBody = z.object({
  usefulLifeYears: z.partialRecord(z.enum(CATEGORY_KEYS), z.union([z.null(), z.number().int('Use whole years').min(1).max(LIMITS.usefulLifeYears)])).optional(),
  salvagePercent: z.number().min(0).max(100).optional(),
  warrantyAlertDays: z.array(z.number().int('Use whole days').min(1).max(LIMITS.maxAlertDays)).min(1).max(LIMITS.alertWindows).optional(),
  repairCostPercent: z.number().int('Use a whole percent').min(1).max(500).optional(),
  repeatRepairCount: z.number().int('Use a whole number').min(2).max(20).optional(),
  handoverTerms: z.string().trim().max(LIMITS.terms).optional(),
});

export const employeeAssetsQuery = z.object(paging);
