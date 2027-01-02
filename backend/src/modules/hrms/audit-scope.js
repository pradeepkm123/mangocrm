/**
 * Which audit entries of the HRMS leave the HR pages. The traces of employee papers (a letter made, opened or
 * revoked, with the person's name and the reason; a look at someone's pay; a template; the letter settings; a
 * profile change with the date of birth) are written to the company's audit log, and the HR audit history
 * (GET /hrms/audit, hrms.manage) is where they are read. The older readers of the whole log (the audit log
 * viewer, the dashboard's recent activity, a person's history in the staff report) must not show them to people
 * who are not HR or the Super Admin: the dashboard's activity goes to everyone who sees every branch (Finance
 * too), and the audit log viewer to whoever the Super Admin lets hold it.
 *
 * Kept free of imports of the modules, so that any service can use it (the one model it needs is found through mongoose).
 */
import mongoose from 'mongoose';

/**
 * EVERY action of the HRMS: the documents, templates, letter settings, payslip files and directory (phase H3), the news and the
 * events (H1), and, by the same rule, whatever the later areas (exit, settlements, assets, policies, access) write. Deny by default: a
 * new area is private from its first entry, with nothing to list here.
 *
 * The company news and the events used to be let through, because a published post is read by every employee anyway. That was
 * wrong for three kinds of entry: the title of a DRAFT or SCHEDULED post or event (nobody but HR may know it yet), a post that was
 * published to a branch or to a few people only (the title is not for the rest), and the entries of what an employee did to it
 * ("Ana acknowledged ...", "Ben answered no to ..."). The row cannot say which of these it is, so none of them leaves the HR
 * pages: HR and the Super Admin read them in the HR audit history (GET /hrms/audit), and every employee reads the posts themselves
 * in their own News and Events pages.
 */
export const HR_PRIVATE_ACTIONS = /^hrms\./;

/**
 * A fragment for an AuditLog filter: `{}` for HR and the Super Admin (who read them anyway), otherwise a `$nor`
 * that leaves those entries out. Spread it into a filter that has no `$nor` of its own, or push it into an `$and`.
 */
export const hrPrivateAuditHidden = (ctx) => (ctx?.permissions?.has?.('hrms.manage') ? {} : { $nor: [{ action: HR_PRIVATE_ACTIONS }] });

/**
 * An HR person who is leaving does not read the traces of their OWN exit: nobody works, reads or decides their own
 * resignation (the Super Admin may). A fragment for an AuditLog filter, `{}` or a `$nor` that leaves out the rows
 * about the cases whose subject the caller is, and the rows about the caller's own full and final settlement (phase H5: the
 * same rule, a settlement is part of the exit). Callers who do not hold hrms.manage see no exit row at all
 * (hrPrivateAuditHidden), so nothing is looked up for them.
 */
export async function ownExitAuditHidden(ctx) {
  const Resignation = mongoose.models.Resignation;
  if (!Resignation || !ctx?.userId || ctx.roleKey === 'tenant_admin' || !ctx.permissions?.has?.('hrms.manage')) return {};
  const Settlement = mongoose.models.Settlement;
  const [own, ownSettlements] = await Promise.all([
    Resignation.find({ tenantId: ctx.tenantId, userId: ctx.userId }).select('_id').lean(),
    Settlement ? Settlement.find({ tenantId: ctx.tenantId, userId: ctx.userId }).select('_id').lean() : [],
  ]);
  const nor = [];
  if (own.length) nor.push({ entity: 'Resignation', entityId: { $in: own.map((c) => c._id) } });
  if (ownSettlements.length) nor.push({ entity: 'Settlement', entityId: { $in: ownSettlements.map((c) => c._id) } });
  return nor.length ? { $nor: nor } : {};
}

/** Puts several hiding fragments into one (a filter can hold only one `$nor`). */
export const mergeHidden = (...parts) => {
  const nor = parts.flatMap((p) => p?.$nor || []);
  return nor.length ? { $nor: nor } : {};
};
