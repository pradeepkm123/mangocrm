import { Settlement } from './settlement-models.js';

/**
 * What a backup (modules/backup) may hold of the settlements. A backup is a copy of every table of the company, so it would be a
 * way round "HR and the Super Admin only": a person who may download one (someone who manages the settings, who need not be HR)
 * would read every leaver's earnings, deductions, net, payment reference and the history of every change to the figures. So for a
 * downloader who does not hold hrms.manage the settlements come out empty, the notices and the settlement-number counters are
 * left out; the statements are employee papers (documents-backup.js) and their files are already left out (purpose `hr.`), and
 * the traces go through audit-scope.js. HR and the Super Admin get everything, except that an HR person who is leaving does not
 * get their OWN settlement (nobody works, reads or decides their own exit; the Super Admin may).
 *
 * Same shape as exit-backup.js: `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 */

const isHr = (ctx) => Boolean(ctx.permissions?.has('hrms.manage'));
const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };

/** The settlements that are the downloader's own (an HR person who is leaving): left out of what they download. */
const ownSettlements = async (ctx) => (await Settlement.find({ tenantId: ctx.tenantId, userId: ctx.userId }).select('_id').lean()).map((c) => c._id);

export const settlementBackupFilters = {
  Settlement: async (ctx) => {
    if (!isHr(ctx)) return none;
    if (isSuperAdmin(ctx)) return {};
    return { userId: { $ne: ctx.userId } };
  },
  Notification: async (ctx) => (isHr(ctx) ? {} : { type: { $not: /^hrms\.settlement\./ } }),
  // The settlement-number series (`settlement:2027`) say how many people have left this year.
  Counter: async (ctx) => (isHr(ctx) ? {} : { key: { $not: /^settlement:/ } }),
  // The traces of an HR person's own settlement: what was done to it is not theirs to read.
  AuditLog: async (ctx) => {
    if (!isHr(ctx) || isSuperAdmin(ctx)) return {};
    const own = await ownSettlements(ctx);
    return own.length ? { $nor: [{ entity: 'Settlement', entityId: { $in: own } }] } : {};
  },
};

/** `base` (the filters the module already has) with these added, ANDed where a model is in both. */
export function withSettlementFilters(base = {}) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(settlementBackupFilters)])].map((model) => [
    model,
    async (ctx) => {
      const parts = await Promise.all([base[model], settlementBackupFilters[model]].filter(Boolean).map((make) => make(ctx)));
      const real = parts.filter((p) => p && Object.keys(p).length);
      return real.length > 1 ? { $and: real } : real[0] || {};
    },
  ]));
}
