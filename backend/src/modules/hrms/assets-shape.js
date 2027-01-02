import { categoryLabel, conditionLabel, conditionRank, statusLabel, outcomeLabel } from './assets-catalog.js';
import { displayName, sid } from './assets-common.js';
import { warrantyOf, bookValueOf } from './assets-calc.js';
import { ymdIST } from './common.js';

/**
 * What the HR pages are given. Lists and details carry metadata only: no photograph's link, no signed scan's link
 * (they open through the audited opener), and for an employee only their name, title and code.
 */

/** The ids a batch of records mentions, so one lookups() call loads every name. */
export function peopleOf(assets = [], assignments = [], repairs = []) {
  return [
    ...assets.flatMap((a) => [a.assignedTo, a.lastAssignedTo, a.createdBy]),
    ...assignments.flatMap((a) => [a.userId, a.assignedBy, a.acknowledgedBy, a.return?.recordedBy, a.return?.approvedBy, a.return?.acknowledgedBy, ...(a.rejections || []).flatMap((r) => [r.by, r.recordedBy])]),
    ...repairs.flatMap((r) => [r.previousAssigneeId, r.raisedBy, r.completedBy, r.returnedToUserId]),
  ].filter(Boolean).map(String);
}

export function shapeAsset(a, L, { today, settings }) {
  return {
    id: sid(a), tag: a.assetTag, category: a.category, categoryLabel: categoryLabel(a.category),
    name: displayName(a), customName: a.name || null, brand: a.brand || null, model: a.model || null, serial: a.serial || null,
    purchaseDate: a.purchaseDate || null, purchaseValuePaise: a.purchaseValuePaise ?? null,
    warrantyExpiry: a.warrantyExpiry || null, warranty: warrantyOf(a.warrantyExpiry, today, settings.warrantyAlertDays),
    location: a.location || null, branch: L.branch(a.branchId),
    condition: a.condition, conditionLabel: conditionLabel(a.condition), status: a.status, statusLabel: statusLabel(a.status),
    assignedTo: L.person(a.assignedTo), lastAssignedTo: L.person(a.lastAssignedTo),
    photoCount: (a.photos || []).length, notes: a.notes || null,
    usefulLifeYears: a.usefulLifeYears ?? null, salvagePercent: a.salvagePercent ?? null,
    bookValue: bookValueOf(a, today, settings),
    missingAt: a.missingAt || null, retiredAt: a.retiredAt || null, retiredReason: a.retiredReason || null,
    sample: Boolean(a.sample), createdAt: a.createdAt, updatedAt: a.updatedAt,
  };
}

/** How a returned asset compares with the condition it was handed over in: same, worse or better. */
export function comparison(conditionOut, conditionIn) {
  const out = conditionRank(conditionOut);
  const back = conditionRank(conditionIn);
  if (back === null) return { conditionOut, conditionIn: null, change: null, worse: false };
  return { conditionOut, conditionIn, change: back > out ? 'worse' : back < out ? 'better' : 'same', worse: back > out };
}

const ack = (src, L) => ({
  acknowledged: Boolean(src.acknowledgedAt), at: src.acknowledgedAt || null, by: L.person(src.acknowledgedBy),
  mode: src.acknowledgementMode || null, note: src.acknowledgementNote || null, hasScan: Boolean(src.signedCopyFileId),
});

/**
 * One assignment. `asset` is the asset record (a map entry); `files` (a detail) adds the metadata of its photographs and scans.
 */
export function shapeAssignment(a, L, { asset, today, files } = {}) {
  const r = a.return;
  return {
    id: sid(a), status: a.status, open: a.open,
    asset: asset ? { id: sid(asset), tag: asset.assetTag, name: displayName(asset), category: asset.category, categoryLabel: categoryLabel(asset.category), serial: asset.serial || null, status: asset.status } : { id: sid(a.assetId), tag: a.assetTag },
    employee: L.person(a.userId),
    assignedAt: a.assignedAt, assignedOn: a.assignedOn, assignedBy: L.person(a.assignedBy),
    conditionOut: a.conditionOut, conditionOutLabel: conditionLabel(a.conditionOut), accessoriesOut: a.accessoriesOut || [], photosOutCount: (a.photosOut || []).length,
    expectedReturn: a.expectedReturn || null, overdue: Boolean(a.status === 'active' && a.expectedReturn && a.expectedReturn < today), note: a.note || null,
    handover: { documentId: a.handoverDocumentId ? sid(a.handoverDocumentId) : null, formStored: Boolean(a.handoverDocumentId) },
    acknowledgement: ack(a, L),
    returnedAt: a.returnedAt || null, closedAt: a.closedAt || null,
    return: r ? {
      conditionIn: r.conditionIn || null, conditionInLabel: r.conditionIn ? conditionLabel(r.conditionIn) : null,
      comparison: comparison(a.conditionOut, r.conditionIn),
      accessoriesReturned: r.accessoriesReturned || [], missing: r.missing || [], damaged: r.damaged || [],
      serialVerified: r.serialVerified ?? null, serialSeen: r.serialSeen || null, note: r.note || null,
      outcome: r.outcome, outcomeLabel: outcomeLabel(r.outcome), photosInCount: (r.photosIn || []).length,
      recordedBy: L.person(r.recordedBy), recordedAt: r.recordedAt || null,
      approvedBy: L.person(r.approvedBy), approvedAt: r.approvedAt || null, approvalNote: r.approvalNote || null,
      formStored: Boolean(r.formDocumentId), acknowledgement: ack(r, L),
    } : null,
    rejections: (a.rejections || []).map((x) => ({
      at: x.at, by: L.person(x.by), recordedBy: L.person(x.recordedBy), reason: x.reason || null,
      inspection: x.inspection ? {
        conditionIn: x.inspection.conditionIn || null, conditionInLabel: x.inspection.conditionIn ? conditionLabel(x.inspection.conditionIn) : null,
        accessoriesReturned: x.inspection.accessoriesReturned || [], missing: x.inspection.missing || [], damaged: x.inspection.damaged || [],
        serialVerified: x.inspection.serialVerified ?? null, note: x.inspection.note || null, outcome: x.inspection.outcome, outcomeLabel: outcomeLabel(x.inspection.outcome),
        photosInCount: (x.inspection.photosIn || []).length, hasSignedCopy: Boolean(x.inspection.signedCopyFileId), acknowledged: Boolean(x.inspection.acknowledgedAt),
      } : null,
    })),
    repairId: a.repairId ? sid(a.repairId) : null,
    ...(files ? { files } : {}),
    sample: Boolean(a.sample),
  };
}

export function shapeRepair(r, L, { asset } = {}) {
  return {
    id: sid(r), status: r.status, open: r.open,
    asset: asset ? { id: sid(asset), tag: asset.assetTag, name: displayName(asset), category: asset.category, categoryLabel: categoryLabel(asset.category), status: asset.status } : { id: sid(r.assetId), tag: r.assetTag },
    assignmentId: r.assignmentId ? sid(r.assignmentId) : null,
    previousStatus: r.previousStatus, previousStatusLabel: statusLabel(r.previousStatus), heldBy: L.person(r.previousAssigneeId),
    raisedAt: r.raisedAt, raisedBy: L.person(r.raisedBy), issue: r.issue,
    underWarranty: Boolean(asset?.warrantyExpiry && r.raisedAt && asset.warrantyExpiry >= ymdIST(r.raisedAt)),
    provider: r.provider || null, warrantyService: Boolean(r.warrantyService), expectedBack: r.expectedBack || null, costPaise: r.costPaise ?? null,
    temporaryReplacementAssetId: r.temporaryReplacementAssetId ? sid(r.temporaryReplacementAssetId) : null,
    temporaryAssignmentId: r.temporaryAssignmentId ? sid(r.temporaryAssignmentId) : null,
    startedAt: r.startedAt || null, completedAt: r.completedAt || null, completedBy: L.person(r.completedBy),
    conditionAfter: r.conditionAfter || null, returnedTo: L.person(r.returnedToUserId), note: r.note || null,
    cancelledAt: r.cancelledAt || null, cancelReason: r.cancelReason || null, sample: Boolean(r.sample),
  };
}

export function shapeEvent(e, L) {
  return { id: sid(e), type: e.type, at: e.at, by: L.person(e.by), user: L.person(e.userId), assignmentId: e.assignmentId ? sid(e.assignmentId) : null, summary: e.summary || null, details: e.details ?? null };
}
