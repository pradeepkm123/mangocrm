/**
 * What a backup (modules/backup) may hold of the company assets. A backup is a copy of every table of the company,
 * so it would be a way round "HR and the Super Admin only": a person who may download one (someone who manages the
 * settings, who need not be HR) would read who holds which asset, every return inspection with its notes, what was
 * lost or damaged, the repairs and the physical audits, and the notices HR was sent about them. So for a downloader
 * who does not hold hrms.manage these tables come out empty and the notices are left out; the photographs and signed
 * scans are already left out (purpose `hr.`, grievance-backup.js), and the traces are left out through
 * audit-scope.js. HR and the Super Admin get everything.
 *
 * Same shape as documents-backup.js: `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 */

const isHr = (ctx) => Boolean(ctx.permissions?.has('hrms.manage'));
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };
const onlyHr = async (ctx) => (isHr(ctx) ? {} : none);

export const assetBackupFilters = {
  Asset: onlyHr,
  AssetAssignment: onlyHr,
  AssetRepair: onlyHr,
  AssetAudit: onlyHr,
  AssetEvent: onlyHr,
  Notification: async (ctx) => (isHr(ctx) ? {} : { type: { $not: /^hrms\.asset\./ } }),
  // The tag series (`asset:LAP`…) say how many assets of each kind the company has ever registered.
  Counter: async (ctx) => (isHr(ctx) ? {} : { key: { $not: /^asset:/ } }),
};

/** `base` (the filters the module already has) with these added, ANDed where a model is in both. */
export function withAssetFilters(base = {}) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(assetBackupFilters)])].map((model) => [
    model,
    async (ctx) => {
      const parts = await Promise.all([base[model], assetBackupFilters[model]].filter(Boolean).map((make) => make(ctx)));
      const real = parts.filter((p) => p && Object.keys(p).length);
      return real.length > 1 ? { $and: real } : real[0] || {};
    },
  ]));
}
