import { Resignation } from './exit-models.js';
import { EXIT_PURPOSE } from './exit-catalog.js';

/**
 * What a backup (modules/backup) may hold of the exits. A backup is a copy of every table of the company, so it
 * would be a way round "HR and the Super Admin only": a person who may download one (someone who manages the
 * settings, who need not be HR) would read who is leaving and why, the notes of the management discussion, the
 * clearance with its evidence, every exit interview and the history. So for a downloader who does not hold
 * hrms.manage these tables come out empty, the notices and the case-number counters are left out; the papers are
 * already left out (purpose `hr.`, grievance-backup.js) and the traces through audit-scope.js. HR and the Super
 * Admin get everything, except that an HR person who is leaving does not get their OWN case (nobody works, reads
 * or decides their own exit; the Super Admin may).
 *
 * Same shape as assets-backup.js: `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 */

const isHr = (ctx) => Boolean(ctx.permissions?.has('hrms.manage'));
const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };

/** The cases that are the downloader's own (an HR person who is leaving): left out of what they download. */
const ownCases = async (ctx) => (await Resignation.find({ tenantId: ctx.tenantId, userId: ctx.userId }).select('_id').lean()).map((c) => c._id);

const onlyHr = (own) => async (ctx) => {
  if (!isHr(ctx)) return none;
  if (isSuperAdmin(ctx)) return {};
  return own(ctx);
};
const ofCases = onlyHr(async (ctx) => ({ resignationId: { $nin: await ownCases(ctx) } }));

export const exitBackupFilters = {
  Resignation: onlyHr(async (ctx) => ({ userId: { $ne: ctx.userId } })),
  ExitClearanceItem: ofCases,
  ExitInterview: ofCases,
  ExitEvent: ofCases,
  Notification: async (ctx) => (isHr(ctx) ? {} : { type: { $not: /^hrms\.exit\./ } }),
  // The case-number series (`exit:2027`) say how many resignations the company has had this year.
  Counter: async (ctx) => (isHr(ctx) ? {} : { key: { $not: /^exit:/ } }),
  // The traces of an HR person's own case: what was done to it is not theirs to read.
  AuditLog: async (ctx) => {
    if (!isHr(ctx) || isSuperAdmin(ctx)) return {};
    const own = await ownCases(ctx);
    return own.length ? { $nor: [{ entity: 'Resignation', entityId: { $in: own } }] } : {};
  },
  FileObject: async (ctx) => {
    if (!isHr(ctx) || isSuperAdmin(ctx)) return {};
    const own = await ownCases(ctx);
    return own.length ? { $nor: [{ purpose: EXIT_PURPOSE, 'ref.id': { $in: own } }] } : {};
  },
};

/** `base` (the filters the module already has) with these added, ANDed where a model is in both. */
export function withExitFilters(base = {}) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(exitBackupFilters)])].map((model) => [
    model,
    async (ctx) => {
      const parts = await Promise.all([base[model], exitBackupFilters[model]].filter(Boolean).map((make) => make(ctx)));
      const real = parts.filter((p) => p && Object.keys(p).length);
      return real.length > 1 ? { $and: real } : real[0] || {};
    },
  ]));
}
