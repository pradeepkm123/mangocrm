/**
 * Fixed lists of the full and final settlement area of the HRMS (docs/HRMS_PLAN.md H5, brief section 7). Nothing here is
 * a company setting: what a company chooses (which leave types may be encashed, the divisor of the daily rate, the cap,
 * whether a short notice is recovered) lives in settlement-settings.js, and where it has chosen nothing
 * DEFAULT_SETTINGS is where it starts (documented, never hidden in a formula). Everything is HR and Super Admin only
 * (hrms.manage): an employee has no settlement page.
 */

export const SETTINGS_KEY = 'hrms.settlement';
export const SETTLEMENT_KIND = 'Settlement';

/**
 * Where a company starts until it sets its own (Settlement settings).
 *  - `encashableLeaveTypes`: the leave types (names as in the attendance settings) whose unused balance is paid out. EMPTY
 *    until the company says so: MangoFlo does not decide who is eligible.
 *  - `dailyRateDays`: the daily rate is the monthly salary over this many days. 30 is what the payroll calculation itself
 *    uses for a day of leave (pay-calc.js: salary / 30).
 *  - `encashCapDays`: at most this many days are encashed in total; null means no cap.
 *  - `recoverShortNotice`: when true, the notice days not served (and not waived by the Super Admin) are recovered at the daily
 *    rate. False until the company says so: a recovery is a decision of people, under the contract and the law.
 */
export const DEFAULT_SETTINGS = { encashableLeaveTypes: [], dailyRateDays: 30, encashCapDays: null, recoverShortNotice: false };

/** The life of a settlement. Every move is one atomic update on the expected state. */
export const STATUSES = [
  { key: 'draft', label: 'Draft' },
  { key: 'verified', label: 'Verified, waiting for HR approval' },
  { key: 'hr_approved', label: 'HR approved, waiting for the Super Admin' },
  { key: 'approved', label: 'Approved, waiting for payment' },
  { key: 'paid', label: 'Paid' },
  { key: 'released', label: 'Paid, statement released' },
  { key: 'cancelled', label: 'Cancelled' },
];
export const STATUS_KEYS = STATUSES.map((s) => s.key);
export const statusLabel = (key) => STATUSES.find((s) => s.key === key)?.label || key;
/** A settlement that can still change (lines, verification, approvals) or be cancelled. */
export const OPEN_STATUSES = ['draft', 'verified', 'hr_approved', 'approved'];
export const PAID_STATUSES = ['paid', 'released'];

/** The three separate confirmations (brief 7.3): each is recorded with the person and the time. */
export const VERIFY_STEPS = [
  { key: 'attendanceSalary', label: 'Attendance and salary', covers: 'The final salary, the unpaid months and the statutory lines agree with the attendance register and the pay rules.' },
  { key: 'incentivesClaims', label: 'Pending incentives and expense claims', covers: 'Incentives, bonus, overtime and expense claims that are owed are all in, and nothing that is not owed is.' },
  { key: 'benefitsDeductions', label: 'Eligible benefits and deductions', covers: 'Leave encashment, gratuity or other benefits, advances, recoveries and other deductions are eligible under the contract, the law and the company policy.' },
];
export const VERIFY_KEYS = VERIFY_STEPS.map((s) => s.key);

export const PAY_MODES = [
  { key: 'bank', label: 'Bank transfer', expense: 'Bank transfer' },
  { key: 'cash', label: 'Cash', expense: 'Cash' },
  { key: 'upi', label: 'UPI', expense: 'UPI' },
  { key: 'cheque', label: 'Cheque', expense: 'Cheque' },
  { key: 'other', label: 'Other', expense: 'Other' },
];
export const MODE_KEYS = PAY_MODES.map((m) => m.key);
export const modeLabel = (key) => PAY_MODES.find((m) => m.key === key)?.label || key;

/**
 * The topics of a line: which component of the brief (7.2) it belongs to. A system line has a topic of its own; a manual
 * line chooses one of `MANUAL_TOPICS` for its side. `manualOnly` says why a component has no computed figure.
 */
export const TOPICS = {
  earning: [
    { key: 'salary', label: 'Final earned salary' },
    { key: 'unpaid_month', label: 'Earlier month not yet paid' },
    { key: 'leave_encashment', label: 'Leave encashment' },
    { key: 'overtime', label: 'Overtime' },
    { key: 'incentive', label: 'Pending incentives' },
    { key: 'bonus', label: 'Pending bonus' },
    { key: 'reimbursement', label: 'Expense reimbursement' },
    { key: 'benefit', label: 'Gratuity or other benefits' },
    { key: 'adjustment', label: 'Adjustment' },
  ],
  deduction: [
    { key: 'statutory', label: 'Statutory deductions' },
    { key: 'advance', label: 'Outstanding salary advance' },
    { key: 'loan', label: 'Loan recovery' },
    { key: 'notice', label: 'Notice-period recovery' },
    { key: 'asset', label: 'Asset recovery' },
    { key: 'other', label: 'Other permitted deductions' },
    { key: 'adjustment', label: 'Adjustment' },
  ],
};
/** What HR may add by hand. The computed topics (salary, unpaid months, leave encashment, advances) come only from the calculation. */
export const MANUAL_TOPICS = {
  earning: ['incentive', 'bonus', 'overtime', 'reimbursement', 'benefit', 'adjustment'],
  deduction: ['statutory', 'loan', 'notice', 'asset', 'other', 'adjustment'],
};
export const SIDES = ['earning', 'deduction'];
export const topicLabel = (side, key) => TOPICS[side]?.find((t) => t.key === key)?.label || key;

/**
 * Components the system cannot compute, with the reason, shown to HR so that nothing is forgotten and nothing is invented:
 * each is entered as a manual line with a reason, or left out on purpose.
 */
export const MANUAL_COMPONENTS = [
  { topic: 'incentive', side: 'earning', why: 'MangoFlo holds no record of incentives owed to an employee.' },
  { topic: 'benefit', side: 'earning', why: 'Gratuity and other benefits depend on the contract and the law: the system does not decide eligibility.' },
  { topic: 'reimbursement', side: 'earning', why: 'Approved reimbursements recorded in payroll are picked up; MangoFlo keeps no expense-claim record for anything else.' },
  { topic: 'loan', side: 'deduction', why: 'MangoFlo has no loan record other than salary advances, which are computed.' },
  { topic: 'asset', side: 'deduction', why: 'An asset recovery is never computed from the purchase value: enter only an approved figure, with the reason naming the asset tag.' },
  { topic: 'other', side: 'deduction', why: 'Any other deduction must be permitted by the contract, the law and the company policy: enter it with the reason.' },
  { topic: 'adjustment', side: 'earning', why: 'An adjustment is a decision of people: enter it with the reason.' },
];

/** The sentence printed beside every figure of an unreturned, damaged or missing asset. */
export const ASSET_NOTICE = 'Recovery amount: enter only an approved figure with a reason';
/** Shown on every settlement and on the statement: MangoFlo calculates, people decide. */
export const LEGAL_BANNER = 'Deductions and benefits must be checked against the employment contract, the applicable law and the company policy before approval. MangoFlo calculates what the records say and is not legal advice.';
/** Said when the net is negative: the employee owes the company. */
export const NEGATIVE_NOTICE = 'The net is negative: this is an amount the employee owes the company. MangoFlo does not collect or recover it: any recovery is arranged outside the system.';

/** What the history of a settlement can hold, and the audit action each is written under (`hrms.settlement.<action>`). */
export const EVENT_ACTIONS = {
  created: 'create', restarted: 'create', recalculated: 'recalculate', lines_changed: 'lines', verified: 'verify', hr_approved: 'approve.hr', sa_approved: 'approve.sa',
  paid: 'payment', cancelled: 'cancel', statement: 'statement', finance: 'finance',
};
export const EVENT_TYPES = Object.keys(EVENT_ACTIONS);

export const LIMITS = {
  label: 120, reason: 300, note: 300, reference: 60, verifyNote: 300, cancelReason: 300,
  /** A typo guard, not a policy: the most lines a settlement holds, the most edits in one request, the longest history kept. */
  lines: 200, ops: 50, history: 200,
  /** A typo guard: the largest amount one line may hold (rupees in, 10 crore). */
  maxRupees: 100_000_000,
  /** How many earlier unpaid months are listed (the list says when it was cut). */
  unpaidMonths: 24,
  /** Reasons are sentences, not "ok": the shortest that counts. */
  minReason: 5,
  encashCapDays: 366, dailyRateMin: 1, dailyRateMax: 31, leaveTypes: 20,
};

/** Stale (older than this) claims of the finance posting are taken over. */
export const FINANCE_CLAIM_MS = 120_000;
export const FINANCE_CATEGORY = 'Employee settlement';
