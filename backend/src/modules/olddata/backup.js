/**
 * What a backup (modules/backup) holds of Old Data. A backup is a copy of every table of the company, so it would be a way round
 * "Finance and the Super Admin only": anyone who may download one (a person who manages the settings, who need not be in Finance)
 * would read the uploads, the filing details, the register of old records and the files themselves. So for a downloader who does
 * not hold olddata.manage these tables come out empty and the files, traces and notices of Old Data are left out.
 *
 * Each entry is `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 */

const holds = (ctx) => Boolean(ctx.permissions?.has('olddata.manage'));
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };
const onlyHolders = async (ctx) => (holds(ctx) ? {} : none);

export const backupFilters = {
  OldUpload: onlyHolders,
  LegacyRecord: onlyHolders,
  OldImport: onlyHolders,
  FileObject: async (ctx) => (holds(ctx) ? {} : { purpose: { $not: /^olddata\./ } }),
  AuditLog: async (ctx) => (holds(ctx) ? {} : { $nor: [{ action: /^olddata\./ }] }),
  Notification: async (ctx) => (holds(ctx) ? {} : { type: { $not: /^olddata\./ } }),
};
