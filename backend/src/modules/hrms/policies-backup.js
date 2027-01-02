/**
 * What a backup (modules/backup) may hold of the policy library. A backup is a copy of every table of the company, so it
 * would be a way round "HR and the Super Admin only": a person who may download one (someone who manages the settings, who
 * need not be HR) would read every policy and the list of its papers. So for a downloader who does not hold hrms.manage the
 * policy table comes out empty; the papers themselves are files of purpose `hr.policy` and are already left out of a backup,
 * and the traces go through audit-scope.js (every `hrms.policy.*` action is private to HR). HR and the Super Admin get all.
 *
 * Same shape as assets-backup.js: `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 */

const isHr = (ctx) => Boolean(ctx.permissions?.has('hrms.manage'));
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };

export const policyBackupFilters = {
  HrPolicy: async (ctx) => (isHr(ctx) ? {} : none),
};

/** `base` (the filters the module already has) with these added, ANDed where a model is in both. */
export function withPolicyFilters(base = {}) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(policyBackupFilters)])].map((model) => [
    model,
    async (ctx) => {
      const parts = await Promise.all([base[model], policyBackupFilters[model]].filter(Boolean).map((make) => make(ctx)));
      const real = parts.filter((p) => p && Object.keys(p).length);
      return real.length > 1 ? { $and: real } : real[0] || {};
    },
  ]));
}
