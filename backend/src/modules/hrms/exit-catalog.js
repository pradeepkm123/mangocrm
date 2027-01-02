/**
 * Fixed lists of the exit area of the HRMS (docs/HRMS_PLAN.md H4, brief sections 5 and 6): why people leave, the ten
 * clearance items and how each is satisfied, the twelve steps of the tracker, the limits. Nothing here is a company
 * setting. What a company chooses (the notice period, who is responsible for each clearance item) lives in
 * exit-settings.js, and where it has chosen nothing DEFAULT_SETTINGS is where it starts (documented, never hidden in
 * a formula). Every one of the things below is HR and Super Admin only (hrms.manage): an employee has no exit page.
 */

import { declareHrPurpose } from './file-purposes.js';

export const SETTINGS_KEY = 'hrms.exit';
/** Confidential file purpose of the papers of a case (a resignation letter, the evidence of a clearance item): the `hr.` prefix makes it confidential. */
export const EXIT_PURPOSE = 'hr.exit';
declareHrPurpose(EXIT_PURPOSE, { area: 'exit' });
export const EXIT_KIND = 'Resignation';

/** Where a company starts until it sets its own (Exit settings). The notice period of a case is this unless HR overrides it for that case, with a reason. */
export const DEFAULT_SETTINGS = { noticeDays: 30 };

/** Why people leave (brief 5.1). `other` needs a few words. */
export const REASONS = [
  { key: 'better_opportunity', label: 'Better opportunity' },
  { key: 'higher_studies', label: 'Higher studies' },
  { key: 'health', label: 'Health' },
  { key: 'relocation', label: 'Relocation' },
  { key: 'family', label: 'Family reasons' },
  { key: 'career_change', label: 'Career change' },
  { key: 'retirement', label: 'Retirement' },
  { key: 'other', label: 'Other' },
];
export const REASON_KEYS = REASONS.map((r) => r.key);
export const reasonLabel = (key) => REASONS.find((r) => r.key === key)?.label || key;

/** The life of a case. `open` is true until it is completed or withdrawn (one open case per person). */
export const STATUSES = [
  { key: 'recorded', label: 'Recorded' },
  { key: 'under_review', label: 'Reviewed, awaiting approval' },
  { key: 'approved', label: 'Approved, serving notice' },
  { key: 'completed', label: 'Completed' },
  { key: 'withdrawn', label: 'Withdrawn' },
];
export const STATUS_KEYS = STATUSES.map((s) => s.key);
export const OPEN_STATUSES = ['recorded', 'under_review', 'approved'];
export const statusLabel = (key) => STATUSES.find((s) => s.key === key)?.label || key;

/**
 * The ten clearance items of the brief (6.1). `how` says how an item is satisfied:
 *  - handover: computed from what the person still holds in the CRM and the to-do list (exit-handover.js). It clears
 *    itself when nothing is held; HR may waive it, with a reason;
 *  - assets: computed from the asset register (assets-api.js, `assetGroup` is a key of CLEARANCE_GROUPS). It clears
 *    itself when nothing of that group is outstanding or lost; while something is outstanding, it CANNOT be cleared by hand. HR may
 *    mark it not applicable, with a reason, only when the person never held an asset of the group, and may WAIVE it (with a reason) only
 *    for something LOST (a loan closed as lost: the asset is missing or was retired): a lost asset is not returned and must not clear by itself;
 *  - interview: computed from the exit interview (it clears when the interview is completed); HR may waive it;
 *  - manual: confirmed by hand (HR or the Super Admin, on the word of the responsible approver). The codebase has no
 *    expense-claim or finance-clearance record to read, so these are manual and say so.
 * `counts` names what a handover item counts. `allowed` are the statuses HR may set by hand.
 */
export const CLEARANCE_ITEMS = [
  {
    key: 'work_handover', label: 'Work and project handover', group: 'work', how: 'handover', counts: ['leads', 'customers', 'tasks'], allowed: ['pending', 'waived'],
    rule: 'Clears itself when the person holds no open lead, no customer and no open task. HR may waive it with a reason.',
  },
  {
    key: 'customer_handover', label: 'Customer handover', group: 'work', how: 'handover', counts: ['customers'], allowed: ['pending', 'waived'],
    rule: 'Clears itself when the person owns no customer. HR may waive it with a reason.',
  },
  {
    key: 'pending_expense_claims', label: 'Pending expense claims', group: 'finance', how: 'manual', allowed: ['pending', 'cleared', 'waived', 'not_applicable'],
    rule: 'Confirmed by hand. MangoFlo keeps no expense-claim record to check, so the responsible approver confirms that none is pending.',
  },
  {
    key: 'laptop_returned', label: 'Laptop returned', group: 'assets', how: 'assets', assetGroup: 'laptop', allowed: ['pending', 'waived', 'not_applicable'],
    rule: 'Clears itself when the asset register shows no laptop or desktop with the person. Not applicable only when they never held one. Something LOST keeps it pending until HR waives it with a reason, or the asset is found.',
  },
  {
    key: 'mobile_returned', label: 'Mobile phone returned', group: 'assets', how: 'assets', assetGroup: 'mobile', allowed: ['pending', 'waived', 'not_applicable'],
    rule: 'Clears itself when the asset register shows no phone or SIM card with the person. Not applicable only when they never held one. Something LOST keeps it pending until HR waives it with a reason, or the asset is found.',
  },
  {
    key: 'id_card_returned', label: 'ID card returned', group: 'assets', how: 'assets', assetGroup: 'id_card', allowed: ['pending', 'waived', 'not_applicable'],
    rule: 'Clears itself when the asset register shows no ID or access card with the person. Not applicable only when they never held one. Something LOST keeps it pending until HR waives it with a reason, or the asset is found.',
  },
  {
    key: 'keys_accessories_returned', label: 'Office keys and accessories returned', group: 'assets', how: 'assets', assetGroup: 'keys_accessories', allowed: ['pending', 'waived', 'not_applicable'],
    rule: 'Clears itself when the asset register shows no key, accessory, vehicle, tool, furniture, licence or test equipment with the person. Not applicable only when they never held one. Something LOST keeps it pending until HR waives it with a reason, or the asset is found.',
  },
  {
    key: 'access_revoked', label: 'Software and account access revoked', group: 'it', how: 'manual', allowed: ['pending', 'cleared', 'waived', 'not_applicable'],
    rule: 'Confirmed by hand by the responsible approver. Evidence is optional. The sign-in itself is closed when the exit is completed.',
  },
  {
    key: 'financial_clearance', label: 'Financial clearance', group: 'finance', how: 'manual', allowed: ['pending', 'cleared', 'waived', 'not_applicable'],
    rule: 'Confirmed by hand by the responsible approver (advances, dues, recoveries).',
  },
  {
    key: 'exit_interview_done', label: 'Exit interview completed', group: 'hr', how: 'interview', allowed: ['pending', 'waived'],
    rule: 'Clears itself when the exit interview is completed. HR may waive it with a reason (for instance, the employee declined).',
  },
];
export const ITEM_KEYS = CLEARANCE_ITEMS.map((i) => i.key);
export const itemOf = (key) => CLEARANCE_ITEMS.find((i) => i.key === key) || null;
export const ITEM_STATUSES = ['pending', 'cleared', 'waived', 'not_applicable'];
/** What counts as done for the progress count. */
export const RESOLVED = ['cleared', 'waived', 'not_applicable'];
export const CLEARANCE_GROUP_LABELS = { work: 'Work', finance: 'Finance', assets: 'Assets', it: 'IT', hr: 'HR' };
/** The items that are not asset items: what the "department clearance" step of the tracker counts. */
export const NON_ASSET_KEYS = CLEARANCE_ITEMS.filter((i) => i.how !== 'assets').map((i) => i.key);
export const ASSET_KEYS = CLEARANCE_ITEMS.filter((i) => i.how === 'assets').map((i) => i.key);

/** The twelve steps of the tracker (brief 5.3 and the plan): each is COMPUTED from the data on every read, never typed. */
export const TRACKER_STEPS = [
  { n: 1, key: 'recorded', label: 'Resignation recorded' },
  { n: 2, key: 'review', label: 'HR review' },
  { n: 3, key: 'approval', label: 'Super Admin approval' },
  { n: 4, key: 'notice', label: 'Notice period confirmed' },
  { n: 5, key: 'handover', label: 'Work handover' },
  { n: 6, key: 'clearance', label: 'Department clearance' },
  { n: 7, key: 'assets', label: 'Asset return' },
  { n: 8, key: 'interview', label: 'Exit interview' },
  { n: 9, key: 'settlement', label: 'Full and final settlement' },
  { n: 10, key: 'letters', label: 'Relieving letter and experience certificate' },
  { n: 11, key: 'account', label: 'Account deactivation' },
  { n: 12, key: 'completed', label: 'Exit completed' },
];

/** The two letters of an exit (document types of the H3 vault). */
export const LETTER_TYPES = ['relieving_letter', 'experience_certificate'];

export const REHIRE = [
  { key: 'yes', label: 'Yes' },
  { key: 'no', label: 'No' },
  { key: 'conditional', label: 'Yes, on conditions' },
];
export const REHIRE_KEYS = REHIRE.map((r) => r.key);
export const INTERVIEW_STATUSES = ['scheduled', 'completed'];

/** What the history (ExitEvent) can hold, and the audit action each is written under (`hrms.exit.<action>`). */
export const EVENT_ACTIONS = {
  recorded: 'record', edited: 'edit', reviewed: 'review', approved: 'approve', note_added: 'note', notice_waived: 'waive', withdrawn: 'withdraw',
  clearance_updated: 'clearance', handover_reassigned: 'handover.reassign', interview_scheduled: 'interview.schedule', interview_saved: 'interview.save',
  interview_completed: 'interview.complete', letter_made: 'letter', files_added: 'files', completed: 'complete', forced: 'complete.forced', reminded: 'reminder',
};
export const EVENT_TYPES = Object.keys(EVENT_ACTIONS);

export const LIMITS = {
  reasonText: 1000, remarks: 1000, note: 2000, reason: 300, itemNotes: 500, review: 1000,
  supportingFiles: 10, evidenceFiles: 5, managementNotes: 200,
  /** A typo guard, not a policy: the longest notice period and the furthest last working day (days after the resignation). */
  maxNoticeDays: 365, maxLastDayDays: 730,
  reassignIds: 200, handoverPage: 50, interviewText: 3000, events: 100,
  /** A list of cases the clearance list reads at most. */
  clearanceCases: 500,
};

/** Shown beside every list of what a person did not return: the purchase value is information, never a recovery. */
export { RECOVERY_NOTICE } from './assets-catalog.js';
