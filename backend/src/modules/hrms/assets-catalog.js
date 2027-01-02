/**
 * Fixed lists of the company assets area (docs/HRMS_PLAN.md H6, brief section 8): what an asset can be, the
 * conditions and statuses, the movements that are allowed, and the limits. Nothing here is a company setting;
 * what a company chooses (useful life, warranty alert windows, the repair cost rule, its own handover terms)
 * lives in assets-settings.js. Every one of the things below is HR and Super Admin only (hrms.manage).
 */

import { declareHrPurpose } from './file-purposes.js';

/**
 * The categories of the brief (8.2). `code` is the middle part of the tag (AST-LAP-001); `needsSerial` says
 * the category cannot be registered without a serial number or a service tag (accessories).
 */
export const CATEGORIES = [
  { key: 'laptop', label: 'Laptop', code: 'LAP' },
  { key: 'desktop', label: 'Desktop computer', code: 'DSK' },
  { key: 'mobile', label: 'Mobile phone', code: 'MOB' },
  { key: 'id_card', label: 'ID card', code: 'IDC' },
  { key: 'access_card', label: 'Access card', code: 'ACC' },
  { key: 'accessory', label: 'Accessory', code: 'ACS', needsSerial: true },
  { key: 'sim_card', label: 'SIM card', code: 'SIM' },
  { key: 'vehicle', label: 'Company vehicle', code: 'VEH' },
  { key: 'tool', label: 'Tool or equipment', code: 'TOL' },
  { key: 'furniture', label: 'Office furniture', code: 'FUR' },
  { key: 'software_licence', label: 'Software licence', code: 'LIC' },
  { key: 'office_key', label: 'Office key', code: 'KEY' },
  { key: 'testing_equipment', label: 'Testing equipment', code: 'TST' },
];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryOf = (key) => CATEGORIES.find((c) => c.key === key) || null;
export const categoryLabel = (key) => categoryOf(key)?.label || key;

/** Better to worse; `rank` is what a comparison with the handover condition uses. */
export const CONDITIONS = [
  { key: 'new', label: 'New', rank: 0 },
  { key: 'good', label: 'Good', rank: 1 },
  { key: 'fair', label: 'Fair', rank: 2 },
  { key: 'poor', label: 'Poor', rank: 3 },
  { key: 'damaged', label: 'Damaged', rank: 4 },
];
export const CONDITION_KEYS = CONDITIONS.map((c) => c.key);
export const conditionRank = (key) => CONDITIONS.find((c) => c.key === key)?.rank ?? null;
export const conditionLabel = (key) => CONDITIONS.find((c) => c.key === key)?.label || key;

export const STATUSES = [
  { key: 'available', label: 'Available' },
  { key: 'assigned', label: 'Assigned' },
  { key: 'under_repair', label: 'Under repair' },
  { key: 'missing', label: 'Missing' },
  { key: 'quarantine', label: 'Quarantine' },
  { key: 'retired', label: 'Retired' },
];
export const STATUS_KEYS = STATUSES.map((s) => s.key);
export const statusLabel = (key) => STATUSES.find((s) => s.key === key)?.label || key;

/**
 * What HR can do to an asset's status by hand (POST /hrms/assets/:id/status). Everything else goes through
 * the process that owns it: an assignment (assign), a return (return, approve), a repair (raise, complete,
 * cancel). An assigned asset can only be marked missing; an asset under repair is moved by its repair; a
 * retired asset never moves again.
 */
export const MANUAL_MOVES = {
  available: ['quarantine', 'retired', 'missing'],
  assigned: ['missing'],
  quarantine: ['available', 'retired', 'missing'],
  missing: ['available', 'quarantine', 'retired'],
  under_repair: [],
  retired: [],
};

/** What a return can end in (brief 8.5) and the status each one gives the asset. */
export const OUTCOMES = [
  { key: 'available', label: 'Back to available stock', status: 'available' },
  { key: 'repair', label: 'Send for repair', status: 'under_repair' },
  { key: 'quarantine', label: 'Quarantine', status: 'quarantine' },
  { key: 'retired', label: 'Retire', status: 'retired' },
  { key: 'missing', label: 'Missing', status: 'missing' },
];
export const OUTCOME_KEYS = OUTCOMES.map((o) => o.key);
export const outcomeLabel = (key) => OUTCOMES.find((o) => o.key === key)?.label || key;
export const statusForOutcome = (key) => OUTCOMES.find((o) => o.key === key)?.status || null;

/**
 * Money and days as the screens write them (₹1,250.50 and 12 Mar 2024), for every sentence that is stored or worked out here to be read on a screen: the
 * replacement reasons and the movement history. The printed papers write "Rs." and the database holds 2024-03-12; neither belongs in a sentence.
 */
export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const niceDay = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const ASSIGNMENT_STATUSES = ['active', 'return_pending', 'closed'];
export const REPAIR_STATUSES = ['requested', 'in_repair', 'completed', 'cancelled'];
export const AUDIT_SCOPES = ['all', 'branch', 'category'];
export const AUDIT_RESULTS = ['found', 'missing', 'wrong_place', 'damaged', 'not_checked'];
/** Results that need a few words (where it was found, what is wrong). */
export const AUDIT_NOTE_RESULTS = ['wrong_place', 'damaged'];

/** The movement history: every kind of entry an asset's history can carry. */
export const EVENT_TYPES = [
  'registered', 'assigned', 'acknowledged', 'return_recorded', 'return_approved', 'return_rejected',
  'repair_requested', 'repair_started', 'repair_completed', 'repair_cancelled',
  'moved', 'condition_changed', 'marked_missing', 'found', 'retired', 'audited', 'edited',
];
/** The audit action each kind of entry is written under (docs: "hrms.asset.<action>"). */
export const EVENT_ACTIONS = {
  registered: 'register', assigned: 'assign', acknowledged: 'acknowledge', return_recorded: 'return.record', return_approved: 'return.approve',
  return_rejected: 'return.reject', repair_requested: 'repair.request', repair_started: 'repair.start', repair_completed: 'repair.complete',
  repair_cancelled: 'repair.cancel', moved: 'move', condition_changed: 'condition', marked_missing: 'missing', found: 'found', retired: 'retire',
  audited: 'audit', edited: 'edit',
};

/**
 * How the exit clearance's four asset items map onto the categories (phase H4 imports this through assets-api.js).
 * Every category is in exactly one group, so no asset a person holds escapes the clearance: whatever is not
 * a laptop, a phone or an ID or access card is checked with the keys and accessories.
 */
export const CLEARANCE_GROUPS = {
  laptop: ['laptop', 'desktop'],
  mobile: ['mobile', 'sim_card'],
  id_card: ['id_card', 'access_card'],
  keys_accessories: ['office_key', 'accessory', 'vehicle', 'tool', 'furniture', 'software_licence', 'testing_equipment'],
};

/** Confidential file purpose of asset photographs and signed handover or return scans (the `hr.` prefix makes it confidential). */
export const ASSET_PURPOSE = 'hr.asset';
declareHrPurpose(ASSET_PURPOSE, { area: 'assets' });
export const IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];
export const SCAN_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export const LIMITS = {
  name: 100, brand: 60, model: 80, serial: 60, location: 100, notes: 1000,
  accessory: 60, accessories: 20, damaged: 10, photos: 10,
  note: 500, reason: 300, issue: 500, provider: 100, title: 120, terms: 1500,
  /** The fewest letters the approver's note of a return may have: when they change the outcome the inspection proposed, and when the serial number did not match. The screen asks for the same (it reads these from the options). */
  approvalNoteChanged: 5, approvalNoteMismatch: 3,
  /** An audit run holds its lines inside one record: past this many assets, narrow it by branch or category. */
  auditLines: 5000, marks: 200,
  usefulLifeYears: 50, alertWindows: 5, maxAlertDays: 365,
};

/**
 * Where a company starts (settings key hrms.assets, assets-settings.js). A company changes every one of
 * these on the settings page. A category with no useful life is not depreciated: no book value is shown for
 * it (an ID card or a SIM has none).
 */
export const DEFAULT_SETTINGS = {
  usefulLifeYears: { laptop: 4, desktop: 5, mobile: 3, accessory: 3, vehicle: 8, tool: 5, furniture: 10, testing_equipment: 5 },
  salvagePercent: 5,
  warrantyAlertDays: [60, 30, 7],
  repairCostPercent: 50,
  repeatRepairCount: 3,
};

/** Printed on the handover and the return form unless the company wrote its own (settings `handoverTerms`). Generic wording: have it reviewed by the company's own adviser. */
export const STANDARD_TERMS = [
  'The asset described above belongs to the company. I confirm that I have received it, with the accessories listed, in the condition recorded on this form.',
  'I will use it for the company\'s work, take reasonable care of it and keep it safe. I will not lend it, sell it or let anyone else use it.',
  'I will tell HR at once if it is lost, stolen or damaged.',
  'I will return it, with all its accessories, when the company asks for it or when I leave the company.',
  'Any question of recovery for loss or damage is decided by the company under its policy and the law. This form does not decide it.',
];

/** Shown with the figures that name a purchase value, wherever the exit and settlement phases use them. */
export const RECOVERY_NOTICE = 'The purchase value is shown for information only. It is never an automatic recovery amount: any recovery from an employee is decided and approved by people, under the company\'s policy and the law.';
