import { Grievance } from './grievance-models.js';
import { viewerOf, visibleFilter } from './grievance-access.js';

/**
 * What a backup (modules/backup) may hold of the complaint tickets. A backup is a copy of every table of the
 * company, so it would be a way round the rule of who may read a ticket (grievance-access.js): anyone who may
 * download one (a person who manages the settings, who need not be HR) would read every ticket, and the Super
 * Admin the ones about themselves. So the backup of a person holds the tickets that person may read as an
 * officer (nothing for someone who is not HR or the Super Admin), the files of those tickets, and the traces of
 * those tickets: not the other tickets, their attachments, the notifications that name them (they say who was
 * told or who sent one) or the counters that say who sent how many tickets in an hour.
 *
 * Each entry is `Model: async (ctx) => filter` and is ANDed to the backup's own filter (modules/index.js).
 */

/** Ids of the tickets the downloader may read. */
async function readable(ctx) {
  const rows = await Grievance.find(await visibleFilter(ctx)).setOptions({ allBranches: true }).select('_id').lean();
  return rows.map((r) => r._id);
}

export const backupFilters = {
  Grievance: async (ctx) => {
    const { tenantId: _tenantId, ...rule } = await visibleFilter(ctx); // the backup adds the company itself
    return rule;
  },
  // Complaint attachments (purpose hr.grievance) only for the tickets the person may read; no confidential HR file for someone who is not HR.
  FileObject: async (ctx) => {
    if (!viewerOf(ctx).manage) return { purpose: { $not: /^hr\./ } };
    return { $nor: [{ purpose: /^hr\.grievance/, 'ref.id': { $nin: await readable(ctx) } }] };
  },
  // The traces of tickets the person may not read (an entry without a ticket, such as an export, says no number: see exportCsv).
  AuditLog: async (ctx) => ({ $nor: [{ entity: 'Grievance', entityId: { $exists: true, $nin: await readable(ctx) } }] }),
  Notification: async () => ({ type: { $not: /^hrms\.grievance\./ } }),
  Counter: async () => ({ key: { $not: /^grievance-rate:/ } }),
};
