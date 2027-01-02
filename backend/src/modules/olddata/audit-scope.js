/**
 * Which audit entries of Old Data leave the general readers of the audit log. Every step of Old Data is written to the company's
 * audit log (`olddata.<area>.<action>`: an upload, a look at a file, a filing, a spreadsheet read in, a download of the register),
 * and the entries name only the upload, its kind and counts, never a file name, a party or an amount. Even so they are Finance's
 * and the Super Admin's to read, so the older readers of the whole log must leave them out for everyone else: the dashboard's
 * recent activity and the staff report (for everyone: the entries are never activity of the team), and the audit log viewer
 * (unless the person holds olddata.manage).
 *
 * Kept free of imports of the modules so that any service can use it, like modules/hrms/audit-scope.js, whose `mergeHidden` puts
 * several of these fragments into one (a filter can hold only one `$nor`).
 */

/** Every action of Old Data. */
export const OLDDATA_AUDIT_ACTIONS = /^olddata\./;

/**
 * A fragment for an AuditLog filter: `{}` for a holder of olddata.manage, otherwise a `$nor` that leaves the entries out.
 * `everyone: true` leaves them out for every reader (the dashboard and the staff report).
 */
export const oldDataAuditHidden = (ctx, { everyone = false } = {}) => (!everyone && ctx?.permissions?.has?.('olddata.manage') ? {} : { $nor: [{ action: OLDDATA_AUDIT_ACTIONS }] });
