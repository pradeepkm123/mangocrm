/**
 * Fixed pieces of the HR reports (docs/HRMS_PLAN.md H7, docs/modules/hrms.md "Phase H7"). Nothing here is a company
 * setting. Every report is HR and Super Admin only (hrms.manage).
 */

export const REPORT_LIMITS = {
  /** The most rows one CSV holds. A bigger report says so (X-Truncated: true) and the file holds the first rows. */
  exportRows: 5000,
  /** The most records one report reads from the database. A company with more says so (`truncated`) and is asked to narrow the filters. */
  readRows: 20_000,
  /** The most people of ONE audience the announcements report counts views and acknowledgements among. A bigger audience says so (`truncated`, `cap`). */
  audienceRows: 10_000,
  /** The most rows one page of a report answers (the page size is the caller's, up to this). */
  pageMax: 100,
  /** A report that takes longer than this on the database is stopped, and the caller is asked to narrow the filters. */
  maxTimeMs: 15_000,
  /** The longest value of any filter. */
  filterText: 40,
};

/** What an export is recorded as, and what the audit row carries (report key, filters, the row count). */
export const REPORT_ACTIONS = { export: 'hrms.report.export', view: 'hrms.report.view' };
export const REPORT_ENTITY = 'HrReport';

/** The days a date filter may name at most (a typo guard). */
export const MAX_WITHIN_DAYS = 3650;

/** Said on every asset report that shows a value: a purchase value is information, never an amount to recover. */
export const VALUE_NOTICE = 'A purchase value is shown for information only. It is never an amount to recover from anyone: any recovery is decided and approved by people, under the company policy and the law.';

/** Said on the book value report: it is an estimate, not accounting. */
export const ESTIMATE_NOTICE = 'Estimate: a straight-line planning figure from the purchase value, the salvage percent and the useful life in the asset settings. It is not posted to any account and is not accounting depreciation.';
