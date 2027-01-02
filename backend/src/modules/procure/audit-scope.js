/**
 * Which audit entries of purchasing leave the general readers of the audit log. The vendor flow writes to the company's audit log
 * (`purchase.*`: orders, receipts, claims, courier steps and bills; `portal.*`: what a vendor did in its own portal; `vendor.*`: the
 * vendor's record, its credit and its notes), and the lines name the vendor's invoice number and amount, the courier's tracking number,
 * the claim and the credit limit ("RamCO dispatched PO/2026-27/0001 by Blue Dart (BD-9001-77): invoice RC/26-27/0001 (₹354)"). The owner:
 * the vendor's invoice and courier are for that vendor and the company's buyers only (docs/VENDOR_SCM_PLAN.md, phase 3). So the older
 * readers of the whole log must leave these entries out for anyone who may not see purchasing (purchases.view; vendors.view is enough for
 * the entries of the vendor's own record): the dashboard's recent activity (which goes to everyone who sees every branch, HR too), a
 * person's history in the staff report, and the audit log viewer (whoever the Super Admin lets hold audit.view).
 *
 * Deny by default: a new purchasing step is private from its first entry, with nothing to list here.
 *
 * Kept free of imports of the modules so that any service can use it, like modules/hrms/audit-scope.js, whose `mergeHidden` puts
 * several of these fragments into one (a filter can hold only one `$nor`).
 */

/** The orders, receipts, claims, courier steps and bills of purchasing, and what a vendor did in its portal. */
export const PURCHASING_AUDIT_ACTIONS = /^(purchase|portal)\./;
/** The vendor's own record: its details, documents, bank, credit and notes. */
export const VENDOR_AUDIT_ACTIONS = /^vendor\./;

/**
 * A fragment for an AuditLog filter: `{}` for someone who may see purchasing, otherwise a `$nor` that leaves the entries out.
 * Spread it into a filter that has no `$nor` of its own, or hand it to `mergeHidden`.
 */
export function purchasingAuditHidden(ctx) {
  const has = (perm) => Boolean(ctx?.permissions?.has?.(perm));
  const buys = has('purchases.view');
  const nor = [];
  if (!buys) nor.push({ action: PURCHASING_AUDIT_ACTIONS });
  if (!buys && !has('vendors.view')) nor.push({ action: VENDOR_AUDIT_ACTIONS });
  return nor.length ? { $nor: nor } : {};
}
