/**
 * Fixed lists of the employee documents area (docs/HRMS_PLAN.md H3): what a document can be, how it is made,
 * the placeholders a letter template may use, and the limits. Nothing here is a company setting; the things a
 * company chooses (signatory, reference formats, required types) live in documents-settings.js.
 */

import { declareHrPurpose } from './file-purposes.js';

/**
 * The document types of the brief (4.1). `how` says where one comes from:
 *  - template: generated from an approved template (a letter), approved, then released;
 *  - upload: a scanned paper HR files (pdf or image);
 *  - payroll: a payslip file made from a finalised payroll month (payslips.js);
 *  - service: made by a later phase through saveGeneratedPdf (the full and final statement).
 * `prefix` is the start of the default reference number series ("OFR" → OFR/2027/0001).
 * `salary` says the type may print the employee's salary figures.
 */
export const DOC_TYPES = [
  { key: 'offer_letter', label: 'Offer letter', how: 'template', prefix: 'OFR', salary: true },
  { key: 'appointment_letter', label: 'Appointment letter', how: 'template', prefix: 'APT', salary: true },
  { key: 'nda', label: 'Non-disclosure agreement (NDA)', how: 'template', prefix: 'NDA' },
  { key: 'employment_agreement', label: 'Employment agreement', how: 'template', prefix: 'AGR' },
  { key: 'personal_verification', label: 'Personal verification documents', how: 'upload' },
  { key: 'salary_revision', label: 'Salary revision letter', how: 'template', prefix: 'REV', salary: true },
  { key: 'payslip', label: 'Payslip', how: 'payroll' },
  { key: 'performance', label: 'Performance document', how: 'upload' },
  { key: 'resignation_letter', label: 'Resignation letter (received)', how: 'upload' },
  { key: 'relieving_letter', label: 'Relieving letter', how: 'template', prefix: 'REL' },
  { key: 'experience_certificate', label: 'Experience certificate', how: 'template', prefix: 'EXP' },
  { key: 'fnf_statement', label: 'Full and final statement', how: 'service', prefix: 'FNF' },
  { key: 'other', label: 'Other document', how: 'upload' },
];
export const TYPE_KEYS = DOC_TYPES.map((t) => t.key);
export const typeOf = (key) => DOC_TYPES.find((t) => t.key === key) || null;
export const typeLabel = (key) => typeOf(key)?.label || key;
export const TEMPLATE_TYPES = DOC_TYPES.filter((t) => t.how === 'template').map((t) => t.key);
/** Types a scanned paper can be filed under (a payslip and a settlement statement are only ever made by the system). */
export const UPLOAD_TYPES = DOC_TYPES.filter((t) => !['payroll', 'service'].includes(t.how)).map((t) => t.key);
/** Types a company can ask for on every employee. */
export const REQUIRABLE_TYPES = DOC_TYPES.filter((t) => t.how !== 'payroll' && t.how !== 'service' && t.key !== 'other').map((t) => t.key);
export const SALARY_TYPES = DOC_TYPES.filter((t) => t.salary).map((t) => t.key);
/** What a company asks for on every employee until it says otherwise (settings key hrms.letters). */
export const DEFAULT_REQUIRED = ['offer_letter', 'appointment_letter', 'nda', 'employment_agreement', 'personal_verification'];

export const DOC_STATUSES = ['draft', 'approved', 'released', 'revoked'];
export const DOC_SOURCES = ['generated', 'uploaded', 'payslip'];
export const TEMPLATE_STATUSES = ['draft', 'approved'];
/** Every way a document is touched, as the access log names it. */
export const ACCESS_ACTIONS = ['view', 'download', 'modify', 'release', 'approve', 'revoke', 'generate'];

/** Confidential file purpose of every employee document (a generated PDF, a payslip file or a scanned paper). */
export const DOC_PURPOSE = 'hr.doc';
declareHrPurpose(DOC_PURPOSE, { area: 'documents' });
/** What a scanned paper may be: PDF or picture, up to the 10 MB the files route allows. */
export const UPLOAD_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export const DOC_LIMITS = {
  title: 150,
  note: 300,
  reason: 300,
  subject: 150,
  body: 20_000,
  templateName: 100,
  extraKeys: 20,
  extraValue: 200,
  format: 40,
  signatory: 80,
  /** An upload's last day may be this far ahead at most (years): a typo guard, not a business rule. */
  validYears: 50,
};

/**
 * What a letter template may say between {{ }}. A strict whitelist: anything else is refused when the template
 * is saved, naming it. `extra.<name>` is the one open door: HR types its value when the letter is made
 * (a last working day, an effective date). The salary placeholders are for SALARY_TYPES only.
 */
export const PLACEHOLDERS = [
  { key: 'employee_name', label: 'Employee name' },
  { key: 'employee_code', label: 'Employee code' },
  { key: 'job_title', label: 'Job title' },
  { key: 'department', label: 'Department' },
  { key: 'branch', label: 'Branch' },
  { key: 'join_date', label: 'Joining date' },
  { key: 'today', label: 'Date of the letter' },
  { key: 'company_name', label: 'Company name' },
  { key: 'signatory_name', label: 'Signatory name' },
  { key: 'signatory_title', label: 'Signatory title' },
  { key: 'reference_no', label: 'Reference number' },
  { key: 'salary_monthly', label: 'Gross monthly salary', salary: true },
  { key: 'salary_basic', label: 'Basic salary a month', salary: true },
  { key: 'salary_hra', label: 'House rent allowance a month', salary: true },
  { key: 'salary_allowances', label: 'Other allowances a month', salary: true },
];
export const PLACEHOLDER_KEYS = PLACEHOLDERS.map((p) => p.key);
export const SALARY_PLACEHOLDERS = PLACEHOLDERS.filter((p) => p.salary).map((p) => p.key);
/** The name of an `extra.` value: lower case letters, digits and underscores. */
export const EXTRA_NAME = /^[a-z][a-z0-9_]{0,29}$/;
