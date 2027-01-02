import { backupFilters as grievanceFilters } from './grievance-backup.js';
import { hrPrivateAuditHidden } from './audit-scope.js';

/**
 * What a backup (modules/backup) may hold of the employee papers. A backup is a copy of every table of the
 * company, so it would be a way round "HR and the Super Admin only": anyone who may download one (a person who
 * manages the settings, who need not be HR) would read every employee's document list (titles, reference numbers,
 * who it was revoked for and why), the letter templates, who opened which paper and from which address, and the
 * traces and notices of all of it. So for a downloader who does not hold hrms.manage these tables come out empty
 * and the traces are left out; the papers' files are already left out (purpose `hr.`, grievance-backup.js).
 * HR and the Super Admin get them.
 *
 * Each entry is `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js). The filters
 * of the complaint tickets (grievance-backup.js) are kept and ANDed to these where both name the same model.
 */

const isHr = (ctx) => Boolean(ctx.permissions?.has('hrms.manage'));
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };
const onlyHr = async (ctx) => (isHr(ctx) ? {} : none);

const documentFilters = {
  EmployeeDocument: onlyHr,
  DocumentTemplate: onlyHr,
  DocumentAccessLog: onlyHr,
  DocumentCounter: onlyHr,
  AuditLog: async (ctx) => hrPrivateAuditHidden(ctx),
  // "A document is ready with HR" names the paper's title.
  Notification: async (ctx) => (isHr(ctx) ? {} : { type: { $ne: 'hrms.document.ready' } }),
};

/** Both sets of filters, ANDed where a model is in both. */
export const backupFilters = Object.fromEntries([...new Set([...Object.keys(grievanceFilters), ...Object.keys(documentFilters)])].map((model) => [
  model,
  async (ctx) => {
    const parts = [];
    for (const set of [grievanceFilters, documentFilters]) if (set[model]) parts.push(await set[model](ctx));
    const real = parts.filter((p) => p && Object.keys(p).length);
    return real.length > 1 ? { $and: real } : real[0] || {};
  },
]));
