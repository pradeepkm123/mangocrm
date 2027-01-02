/**
 * Fixed lists of the HR policy library (docs/HRMS_PLAN.md H7, docs/modules/hrms.md "Phase H7"): what a policy can be about,
 * where it is in its life, the moves between those places and the limits. Nothing here is a company setting.
 *
 * The library is for HR and the Super Admin (hrms.manage) and for nobody else: employees have no page for it and are told
 * nothing when a policy is added or changed. A policy reaches employees in one way only: HR writes a Company News
 * announcement (category "Company policy") and the employees read that.
 */

import { declareHrPurpose } from './file-purposes.js';

/** Confidential file purpose of a policy paper (the `hr.` prefix makes it confidential: opened only through the audited opener, with a five-minute link). */
export const POLICY_PURPOSE = 'hr.policy';
declareHrPurpose(POLICY_PURPOSE, { area: 'policies' });
/** The `entity` of a policy's audit entries. */
export const POLICY_KIND = 'HrPolicy';

export const CATEGORIES = [
  { key: 'conduct', label: 'Code of conduct and ethics' },
  { key: 'attendance_leave', label: 'Attendance and leave' },
  { key: 'compensation', label: 'Pay and benefits' },
  { key: 'travel_expenses', label: 'Travel and expenses' },
  { key: 'it_security', label: 'IT and information security' },
  { key: 'health_safety', label: 'Health and safety' },
  { key: 'anti_harassment', label: 'Anti-harassment and grievances' },
  { key: 'recruitment', label: 'Recruitment and onboarding' },
  { key: 'exit', label: 'Exit and separation' },
  { key: 'assets', label: 'Company assets' },
  { key: 'other', label: 'Other' },
];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryLabel = (key) => CATEGORIES.find((c) => c.key === key)?.label || key;

/** `draft` is being written; `current` is in force; `retired` is no longer in force (kept, never deleted). */
export const STATUSES = [
  { key: 'draft', label: 'Draft' },
  { key: 'current', label: 'Current' },
  { key: 'retired', label: 'Retired' },
];
export const STATUS_KEYS = STATUSES.map((s) => s.key);
export const statusLabel = (key) => STATUSES.find((s) => s.key === key)?.label || key;

/** The only moves a policy makes. Retiring needs a reason; making one current needs at least one version (a file). */
export const TRANSITIONS = {
  draft: ['current', 'retired'],
  current: ['draft', 'retired'],
  retired: ['draft'],
};

/** What a policy paper may be, and what its first bytes must be (a PDF, or a Word file, which is a zip). */
export const POLICY_MIME = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

export const LIMITS = {
  title: 150, summary: 2000, note: 500, reason: 300,
  /** The most versions one policy holds. */
  versions: 100,
  /** How many times a new version retries its number when another version is added at the same moment. */
  numberRetries: 6,
};

/** The audit actions of the library. Every one is private to HR (audit-scope.js: `hrms.` except the news and events). */
export const ACTIONS = {
  create: 'hrms.policy.create', version: 'hrms.policy.version', status: 'hrms.policy.status', edit: 'hrms.policy.edit', open: 'hrms.policy.open', view: 'hrms.policy.view',
};

/** Said on every policy: how it reaches employees. */
export const REACH_NOTE = 'Employees do not see the policy library. To tell them about a policy, write a Company News announcement (category "Company policy") under Announcements: it is the only way a policy reaches them, and nobody is notified when a policy is added or changed here.';
