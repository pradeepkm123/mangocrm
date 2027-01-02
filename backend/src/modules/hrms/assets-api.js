import { assertId } from '../../middleware/auth.js';
import { sid, ymdIST } from './common.js';
import { Asset, AssetAssignment } from './assets-models.js';
import { categoryLabel, niceDay } from './assets-catalog.js';
import { displayName } from './assets-common.js';

export { CLEARANCE_GROUPS, RECOVERY_NOTICE } from './assets-catalog.js';

/**
 * What the exit and settlement phases ask the assets area (docs/modules/hrms.md, "Services for other areas").
 * Each takes the request context (`ctx`, from buildContext) and runs inside the tenant; NEITHER CHECKS A PERMISSION,
 * the caller's own route does (hrms.manage). They read; they never change an asset.
 *
 * `CLEARANCE_GROUPS` maps the four asset items of the exit clearance (laptop, mobile, ID card, keys and accessories)
 * to the asset categories, and every category is in exactly one group.
 */

const ONLY_INFORMATION = 'Shown for information only. Any recovery from an employee is decided by people, under the company policy and the law.';

/** One row of what an employee did not give back, as the exit and settlement phases read it (purchaseValuePaise is information, never a recovery). */
const row = (asset, a, state, note) => ({
  id: sid(asset), assignmentId: a ? sid(a) : null, tag: asset.assetTag, category: asset.category, categoryLabel: categoryLabel(asset.category), name: displayName(asset), state,
  purchaseValuePaise: asset.purchaseValuePaise ?? null, note: `${note}. ${ONLY_INFORMATION}`,
});

/** The loans of one employee that were closed as lost, with their asset, while the asset has not turned up: still missing, or retired, and the lost loan is still its last one. */
async function lostLoansOf(ctx, uid) {
  const loans = await AssetAssignment.find({ tenantId: ctx.tenantId, userId: uid, closedReason: 'missing' }).sort({ assignedAt: 1 }).lean();
  if (!loans.length) return [];
  const assets = new Map((await Asset.find({ tenantId: ctx.tenantId, _id: { $in: loans.map((l) => l.assetId) }, status: { $in: ['missing', 'retired'] } }).lean()).map((a) => [sid(a), a]));
  return loans
    .map((loan) => ({ loan, asset: assets.get(String(loan.assetId)) }))
    .filter(({ loan, asset }) => asset && asset.lastAssignmentId && String(asset.lastAssignmentId) === String(loan._id));
}

/**
 * The assets an employee still holds: every asset with an open assignment, including one whose return has been
 * recorded and is waiting for approval (`return_pending`), and one that is away for repair.
 * @returns {Promise<Array<{id: string, assignmentId: string, tag: string, category: string, categoryLabel: string, name: string, since: string, expectedReturn: string|null, status: 'assigned'|'return_pending'}>>}
 */
export async function outstandingForUser(ctx, userId) {
  const assignments = await AssetAssignment.find({ tenantId: ctx.tenantId, userId: assertId(String(userId)), open: true }).sort({ assignedAt: 1 }).lean();
  if (!assignments.length) return [];
  const assets = new Map((await Asset.find({ tenantId: ctx.tenantId, _id: { $in: assignments.map((a) => a.assetId) } }).lean()).map((a) => [sid(a), a]));
  return assignments.map((a) => {
    const asset = assets.get(String(a.assetId));
    return {
      id: String(a.assetId), assignmentId: sid(a), tag: a.assetTag, category: asset?.category || null, categoryLabel: asset ? categoryLabel(asset.category) : null,
      name: asset ? displayName(asset) : a.assetTag, since: a.assignedOn, expectedReturn: a.expectedReturn || null,
      status: a.status === 'return_pending' ? 'return_pending' : 'assigned',
    };
  });
}

/**
 * What an employee did not give back or gave back damaged, as INFORMATION for the exit phase's clearance and its
 * full and final statement. Rows:
 *   - `unreturned`: an asset still on an open assignment with no return recorded;
 *   - `damaged`: a return recorded or approved as damaged (or with damaged parts), on the asset's latest assignment;
 *   - `missing`: an asset marked missing that this employee last held, or accessories that were not given back.
 * `purchaseValuePaise` (integer paise, or null when none is recorded) is shown ONLY so that people can see what the
 * item is worth. IT IS NEVER AN AUTOMATIC RECOVERY AMOUNT: nothing here creates a deduction, a recovery or a
 * receivable, and a caller must not turn it into one. Any recovery is decided and approved by people, under the
 * company's policy and the law.
 * @returns {Promise<Array<{id: string, assignmentId: string|null, tag: string, category: string, categoryLabel: string, name: string, state: 'unreturned'|'missing'|'damaged', purchaseValuePaise: number|null, note: string}>>}
 */
export async function unreturnedOrDamagedForUser(ctx, userId) {
  const uid = assertId(String(userId));
  const [assignments, lost, lostLoans] = await Promise.all([
    AssetAssignment.find({ tenantId: ctx.tenantId, userId: uid, $or: [{ open: true }, { return: { $exists: true } }] }).sort({ assignedAt: 1 }).lean(),
    Asset.find({ tenantId: ctx.tenantId, lastAssignedTo: uid, status: 'missing' }).sort({ missingAt: -1 }).lean(),
    lostLoansOf(ctx, uid),
  ]);
  const assets = new Map((await Asset.find({ tenantId: ctx.tenantId, _id: { $in: assignments.map((a) => a.assetId) } }).lean()).map((a) => [sid(a), a]));
  const out = [];
  for (const a of assignments) {
    const asset = assets.get(String(a.assetId));
    if (!asset) continue;
    const r = a.return;
    if (a.open && !r) out.push(row(asset, a, 'unreturned', `Still with the employee since ${niceDay(a.assignedOn)}`));
    if (!r) continue;
    const latest = [asset.currentAssignmentId, asset.lastAssignmentId].some((x) => x && String(x) === String(a._id));
    if (latest && (r.conditionIn === 'damaged' || (r.damaged || []).length)) {
      out.push(row(asset, a, 'damaged', `Returned ${r.conditionIn === 'damaged' ? 'damaged' : 'with damaged parts'}${(r.damaged || []).length ? ` (${r.damaged.join(', ')})` : ''}${r.approvedAt ? '' : ', the return is not approved yet'}`));
    }
    if (r.outcome !== 'missing' && (r.missing || []).length) out.push(row(asset, a, 'missing', `Not given back with it: ${r.missing.join(', ')}`));
  }
  for (const asset of lost) out.push(row(asset, null, 'missing', `Marked missing${asset.missingAt ? ` on ${niceDay(ymdIST(asset.missingAt))}` : ''}; the employee held it last`));
  // Lost while with the employee and then written off (retired): it is no longer 'missing', but the loss stands until somebody has decided about it.
  for (const { asset, loan } of lostLoans) if (asset.status === 'retired') out.push(row(asset, loan, 'missing', `Lost while with the employee${asset.missingAt ? ` (${niceDay(ymdIST(asset.missingAt))})` : ''}, and then retired from the register`));
  return out;
}

/**
 * The assets an employee LOST: a loan that was closed as lost (an approved return reported it missing, HR marked an assigned asset missing, or an
 * audit run found it missing) and the asset has not turned up since: it is still missing, or it was retired (written off). `outstandingForUser`
 * reads open assignments only, so a lost asset is not in it: this is the other half, for the exit clearance. An asset that was found and
 * lent again (it is available or held by someone else now, its last loan is another one) is not lost any more.
 * Same rows as `unreturnedOrDamagedForUser` (state 'missing', the assignment is the lost loan). INFORMATION: never a recovery amount.
 * @returns {Promise<Array<{id: string, assignmentId: string, tag: string, category: string, categoryLabel: string, name: string, state: 'missing', purchaseValuePaise: number|null, note: string}>>}
 */
export async function lostForUser(ctx, userId) {
  const loans = await lostLoansOf(ctx, assertId(String(userId)));
  return loans.map(({ asset, loan }) => row(asset, loan, 'missing', `Lost while with the employee${asset.missingAt ? ` (${niceDay(ymdIST(asset.missingAt))})` : ''}; ${asset.status === 'retired' ? 'it was then retired from the register' : 'it has not been found'}`));
}
