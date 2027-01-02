import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { refreshHr, sid } from './common.js';
import { Asset, AssetAssignment, AssetRepair } from './assets-models.js';
import { statusLabel, conditionLabel, rupees } from './assets-catalog.js';
import { findAsset, recordEvent, lookups } from './assets-common.js';
import { shapeRepair, peopleOf } from './assets-shape.js';

/**
 * Repair and maintenance (docs/HRMS_PLAN.md H6, brief 8.6): raise a request, assign the service provider, track
 * warranty service, record the cost, issue a temporary replacement (assets-assign.js), record completion, give the
 * asset back to the employee. HR and the Super Admin only.
 *
 * While a repair is open (requested or in_repair) the asset is `under_repair` and nothing else moves it. The
 * status it had before (`previousStatus`, and who held it) is where it goes back to when the repair completes
 * (an asset that was in quarantine comes back available: it has been mended) or is cancelled (exactly as it was).
 * An asset an employee holds stays on their assignment while it is away, so it is still theirs to give back.
 */

const now = () => new Date();
/** Statuses an asset can be sent for repair from. */
const REPAIRABLE = ['available', 'assigned', 'quarantine'];
const REFUSED = {
  under_repair: 'This asset is already under repair',
  missing: 'A missing asset cannot be repaired. Mark it found first.',
  retired: 'A retired asset cannot be repaired',
};

async function findRepair(ctx, id) {
  const r = await AssetRepair.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) });
  if (!r) throw ApiError.notFound('Repair not found');
  return r;
}

/** The assignment that still holds the asset after a repair, or null (a repair of an asset nobody held, or whose loan has ended). */
async function stillHeld(ctx, repair) {
  if (repair.previousStatus !== 'assigned' || !repair.assignmentId) return null;
  return AssetAssignment.findOne({ tenantId: ctx.tenantId, _id: repair.assignmentId, open: true });
}

/**
 * Creates the repair record of an asset that has already been moved to `under_repair` (by raise, or by a
 * returned asset's outcome). One open repair per asset: the unique index says 409 when there is one.
 */
export async function openRepair(ctx, asset, { issue, provider, warrantyService = false, expectedBack, previousStatus, previousAssigneeId = null, assignmentId = null, summary }) {
  let repair;
  try {
    repair = await AssetRepair.create({
      tenantId: ctx.tenantId, assetId: asset._id, assetTag: asset.assetTag, assignmentId, previousStatus, previousAssigneeId,
      raisedBy: ctx.userId, issue, provider: provider || undefined, warrantyService, expectedBack: expectedBack || null, status: 'requested', open: true, sample: Boolean(asset.sample),
    });
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('This asset already has an open repair');
    throw err;
  }
  await recordEvent(ctx, asset, 'repair_requested', {
    userId: previousAssigneeId, assignmentId,
    summary: summary || `Raised a repair request for ${asset.assetTag}: ${issue}`,
    details: { repairId: sid(repair), issue, previousStatus },
  });
  return repair;
}

/** Raises a repair request. The asset goes under repair at once; an assigned asset stays with its holder's assignment. */
export async function raise(ctx, assetId, { issue, provider, warrantyService, expectedBack }) {
  const asset = await findAsset(ctx, assetId);
  if (!REPAIRABLE.includes(asset.status)) throw ApiError.conflict(REFUSED[asset.status] || 'This asset cannot be sent for repair now');
  let assignment = null;
  if (asset.status === 'assigned') {
    assignment = await AssetAssignment.findOne({ tenantId: ctx.tenantId, _id: asset.currentAssignmentId, open: true });
    if (assignment?.status === 'return_pending') throw ApiError.conflict('A return of this asset is waiting for approval. Approve or send it back first.');
  }
  const flipped = await Asset.findOneAndUpdate({ tenantId: ctx.tenantId, _id: asset._id, status: asset.status }, { $set: { status: 'under_repair', updatedBy: ctx.userId } }, { returnDocument: 'after' });
  if (!flipped) throw ApiError.conflict('This asset was just changed by someone else. Open it again.');
  let repair;
  try {
    repair = await openRepair(ctx, flipped, {
      issue, provider, warrantyService: Boolean(warrantyService), expectedBack, previousStatus: asset.status,
      previousAssigneeId: assignment ? assignment.userId : null, assignmentId: assignment ? assignment._id : null,
    });
  } catch (err) {
    await Asset.updateOne({ tenantId: ctx.tenantId, _id: asset._id, status: 'under_repair' }, { $set: { status: asset.status } });
    throw err;
  }
  await refreshHr(ctx);
  return repairView(ctx, repair, flipped);
}

/** One repair as HR reads it. */
async function repairView(ctx, repair, asset) {
  const a = asset || await Asset.findOne({ tenantId: ctx.tenantId, _id: repair.assetId });
  const L = await lookups(ctx, { userIds: peopleOf([], [], [repair]) });
  return shapeRepair(repair, L, { asset: a });
}

export async function get(ctx, id) {
  return repairView(ctx, await findRepair(ctx, id));
}

/** The service provider takes it: the repair is in progress. */
export async function start(ctx, id, { provider, warrantyService, expectedBack, note }) {
  const repair = await findRepair(ctx, id);
  if (repair.status !== 'requested') throw ApiError.conflict(repair.status === 'in_repair' ? 'This repair has already started' : `This repair is ${repair.status}`);
  const res = await AssetRepair.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: repair._id, status: 'requested' },
    { $set: { status: 'in_repair', provider, startedAt: now(), ...(warrantyService !== undefined ? { warrantyService } : {}), ...(expectedBack !== undefined ? { expectedBack } : {}), ...(note ? { note } : {}) } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This repair was just changed by someone else. Open it again.');
  const asset = await findAsset(ctx, res.assetId);
  await recordEvent(ctx, asset, 'repair_started', {
    userId: res.previousAssigneeId, assignmentId: res.assignmentId,
    summary: `${asset.assetTag} went to ${provider} for repair${res.warrantyService ? ' (warranty service)' : ''}`,
    details: { repairId: sid(res), provider, warrantyService: res.warrantyService },
  });
  await refreshHr(ctx);
  return repairView(ctx, res, asset);
}

/** Puts the asset back where it was once a repair ends: with its holder, or available. `to` is the status to use when nobody holds it. */
async function releaseAsset(ctx, repair, { to, set = {} }) {
  const held = await stillHeld(ctx, repair);
  const status = held ? 'assigned' : to;
  const res = await Asset.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: repair.assetId, status: 'under_repair' },
    { $set: { status, updatedBy: ctx.userId, ...set, ...(held ? {} : { assignedTo: null, currentAssignmentId: null }) } },
    { returnDocument: 'after' },
  );
  return { asset: res, held };
}

/** Records the end of a repair: what it cost (integer paise, optional: a warranty repair costs nothing) and the condition afterwards. The asset goes back to its holder, or to available. */
export async function complete(ctx, id, { conditionAfter, cost, note }) {
  const repair = await findRepair(ctx, id);
  if (repair.status === 'requested') throw ApiError.conflict('Start the repair first, with the service provider');
  if (repair.status !== 'in_repair') throw ApiError.conflict(`This repair is already ${repair.status}`);
  const at = now();
  const held = await stillHeld(ctx, repair);
  const res = await AssetRepair.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: repair._id, status: 'in_repair' },
    { $set: { status: 'completed', open: false, completedAt: at, completedBy: ctx.userId, conditionAfter, costPaise: cost ?? null, returnedToUserId: held ? held.userId : null, ...(note ? { note } : {}) } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This repair was just changed by someone else. Open it again.');
  const before = await findAsset(ctx, res.assetId);
  const { asset } = await releaseAsset(ctx, res, { to: 'available', set: { condition: conditionAfter } });
  if (!asset) throw ApiError.conflict('The asset was changed while it was being repaired. Check its status.');
  await recordEvent(ctx, asset, 'repair_completed', {
    userId: res.returnedToUserId, assignmentId: res.assignmentId, at,
    summary: `Repair of ${asset.assetTag} completed${res.costPaise !== null ? ` (cost ${rupees(res.costPaise)})` : ''}; ${held ? 'given back to its holder' : 'available again'}`,
    details: { repairId: sid(res), costPaise: res.costPaise, conditionAfter, backTo: asset.status },
  });
  if (before.condition !== conditionAfter) {
    await recordEvent(ctx, asset, 'condition_changed', {
      at, summary: `Condition of ${asset.assetTag} after repair: ${conditionLabel(before.condition)} to ${conditionLabel(conditionAfter)}`,
      details: { from: before.condition, to: conditionAfter, repairId: sid(res) }, changes: { condition: { from: before.condition, to: conditionAfter } },
    });
  }
  await refreshHr(ctx);
  const out = await repairView(ctx, res, asset);
  // A temporary replacement still with the employee is a loose end: it is said, never returned on its own (it needs an inspection).
  let replacement = null;
  if (res.temporaryAssignmentId) {
    const t = await AssetAssignment.findOne({ tenantId: ctx.tenantId, _id: res.temporaryAssignmentId, open: true });
    if (t) replacement = { assignmentId: sid(t), assetId: sid(t.assetId), tag: t.assetTag, note: 'The temporary replacement is still with the employee. Record its return.' };
  }
  return { ...out, temporaryReplacementStillOut: replacement };
}

/** Cancels an open repair: the asset goes back exactly as it was (with its holder, in quarantine or available). */
export async function cancel(ctx, id, { reason }) {
  const repair = await findRepair(ctx, id);
  if (!repair.open) throw ApiError.conflict(`This repair is already ${repair.status}`);
  const at = now();
  const res = await AssetRepair.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: repair._id, open: true },
    { $set: { status: 'cancelled', open: false, cancelledAt: at, cancelReason: reason } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This repair was just changed by someone else. Open it again.');
  const { asset } = await releaseAsset(ctx, res, { to: res.previousStatus === 'quarantine' ? 'quarantine' : 'available' });
  if (!asset) throw ApiError.conflict('The asset was changed while the repair was open. Check its status.');
  await recordEvent(ctx, asset, 'repair_cancelled', {
    userId: res.previousAssigneeId, assignmentId: res.assignmentId, at,
    summary: `Cancelled the repair of ${asset.assetTag}: ${reason}. It is ${statusLabel(asset.status).toLowerCase()} again`,
    details: { repairId: sid(res), reason, backTo: asset.status },
  });
  await refreshHr(ctx);
  return repairView(ctx, res, asset);
}

/** The list of repairs, newest first, with what the open ones and the finished ones add up to. */
export async function list(ctx, { status, assetId, q, page, limit }) {
  const filter = { tenantId: ctx.tenantId, ...(status ? { status } : {}), ...(assetId ? { assetId: assertId(assetId) } : {}) };
  if (q) {
    const found = await Asset.find({ tenantId: ctx.tenantId, $or: [{ assetTag: { $regex: escapeRegex(q), $options: 'i' } }, { brand: { $regex: escapeRegex(q), $options: 'i' } }, { model: { $regex: escapeRegex(q), $options: 'i' } }] }).select('_id').lean();
    filter.assetId = { $in: found.map((a) => a._id) };
  }
  const paging = parsePaging({ page, limit });
  const [items, total, sums] = await Promise.all([
    AssetRepair.find(filter).sort({ raisedAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    AssetRepair.countDocuments(filter),
    AssetRepair.aggregate([{ $match: { tenantId: ctx.tenantId } }, { $group: { _id: '$status', n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$costPaise', 0] } } } }]),
  ]);
  const assets = await Asset.find({ tenantId: ctx.tenantId, _id: { $in: items.map((r) => r.assetId) } });
  const byId = new Map(assets.map((a) => [sid(a), a]));
  const L = await lookups(ctx, { userIds: peopleOf([], [], items) });
  const count = (s) => sums.find((x) => x._id === s)?.n || 0;
  return {
    data: {
      items: items.map((r) => shapeRepair(r, L, { asset: byId.get(String(r.assetId)) })),
      counts: { requested: count('requested'), in_repair: count('in_repair'), completed: count('completed'), cancelled: count('cancelled'), open: count('requested') + count('in_repair') },
      completedCostPaise: sums.find((x) => x._id === 'completed')?.cost || 0,
    },
    meta: pageMeta(total, paging),
  };
}
