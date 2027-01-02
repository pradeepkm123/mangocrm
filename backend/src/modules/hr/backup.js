/**
 * What a backup (modules/backup) may hold of the pay tables. A backup is a copy of every table of the company, so it
 * would be a way round "only payroll and HR see what people are paid": a person who may download one (someone who
 * manages the settings, who need not run payroll) would read every employee's salary structure, bank account details,
 * payroll runs, salary slips, advances and bonuses or deductions. So each table needs the permission of the screen that reads it:
 *
 *   payroll.manage   salary profiles and bank details (HrProfile), payroll runs, salary slips, bonuses and deductions (PayAdjustment),
 *                    and the notices ("Your salary slip ... Salary to pay Rs ...") and traces (`payroll.*`, a salary changed, a run
 *                    finalised, with amounts and the last four digits of a bank account) about them;
 *   advances.manage  salary advances (Advance, which is also where a salary cut for missing material is kept), and the notices
 *                    (`advance.*`) and traces (`advances.*`) about them.
 *
 * A holder of one is not given the other's tables: Finance and HR hold both, someone with only "Give salary advances" gets the advances
 * and none of the payroll, and someone who manages the settings and nothing else gets neither (the tables are there, empty, so a
 * restore has every table). hrms.manage alone is not a payroll permission: HR reads pay through payroll.manage, as the screens do.
 * The encrypted account number is never in a backup (the field is not selected), whoever downloads it.
 *
 * Same shape as hrms/documents-backup.js: `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 * The employee-code lock rows (a row of DocumentCounter) are HR's already (hrms/documents-backup.js).
 */

export const holdsPayroll = (ctx) => Boolean(ctx.permissions?.has('payroll.manage'));
export const holdsAdvances = (ctx) => Boolean(ctx.permissions?.has('advances.manage'));
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };
const needs = (holds) => async (ctx) => (holds(ctx) ? {} : none);

/** The records the pay traces are about, by the permission that reads them. */
const PAYROLL_ENTITIES = ['HrProfile', 'PayrollRun', 'Payslip', 'PayAdjustment'];
const ADVANCE_ENTITIES = ['Advance'];

export const payBackupFilters = {
  HrProfile: needs(holdsPayroll),
  Payslip: needs(holdsPayroll),
  PayrollRun: needs(holdsPayroll),
  PayAdjustment: needs(holdsPayroll),
  Advance: needs(holdsAdvances),
  // `$nor` of what the person may not read: a notice or trace of a kind they hold stays, the others go.
  Notification: async (ctx) => {
    const hidden = [...(holdsPayroll(ctx) ? [] : [/^payroll\./]), ...(holdsAdvances(ctx) ? [] : [/^advance\./])];
    return hidden.length ? { $nor: hidden.map((type) => ({ type })) } : {};
  },
  AuditLog: async (ctx) => {
    const hidden = [
      ...(holdsPayroll(ctx) ? [] : [{ action: /^payroll\./ }, { entity: { $in: PAYROLL_ENTITIES } }]),
      ...(holdsAdvances(ctx) ? [] : [{ action: /^advances\./ }, { entity: { $in: ADVANCE_ENTITIES } }]),
    ];
    return hidden.length ? { $nor: hidden } : {};
  },
};
