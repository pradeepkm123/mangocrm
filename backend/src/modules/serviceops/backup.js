import { holdsAdvances } from '../hr/backup.js';

/**
 * What a backup (modules/backup) shows of a salary cut for missing material. The cut is an HR advance (the Advance table, which a backup
 * holds only for someone who may give salary advances: hr/backup.js), but the words of it are ALSO written into two other tables that any
 * person who manages the settings can download: the material issue (its `deductions`, with each person's name and amount, and the
 * "Salary cut: Ana Rs 500.00" line of its history) and the history of the ticket ("... missing — salary cut: Ana Rs 500.00"). For a
 * downloader without the advances permission those fields are blanked: the fact that a cut was made stays (the outcome is `deducted`),
 * who and how much does not. Same shape as backupFilters, but for the fields of a row: `Model: async (ctx) => (doc) => doc` (modules/index.js).
 */

const CUT = /salary cut:.*$/i;
// The words keep their capital ("Salary cut: ..." at the start of a line, "... — salary cut: ..." in the middle of one).
const blank = (found) => `${found[0]}alary cut (who and how much: with payroll)`;

const blankText = (h, key) => (typeof h?.[key] === 'string' && CUT.test(h[key]) ? { ...h, [key]: h[key].replace(CUT, blank) } : h);

export const backupRedactions = {
  MaterialIssue: async (ctx) => (holdsAdvances(ctx) ? null : (doc) => ({
    ...doc,
    ...(doc.deductions ? { deductions: [] } : {}),
    ...(Array.isArray(doc.history) ? { history: doc.history.map((h) => blankText(h, 'text')) } : {}),
  })),
  Service: async (ctx) => (holdsAdvances(ctx) ? null : (doc) => (Array.isArray(doc.history) ? { ...doc, history: doc.history.map((h) => blankText(h, 'note')) } : doc)),
};
