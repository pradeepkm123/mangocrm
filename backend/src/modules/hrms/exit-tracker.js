import { User } from '../../models/index.js';
import { EmployeeDocument } from './documents-models.js';
import { typeLabel } from './documents-catalog.js';
import { TRACKER_STEPS, LETTER_TYPES, NON_ASSET_KEYS, ASSET_KEYS, RESOLVED } from './exit-catalog.js';
import { noticeOf } from './exit-calc.js';

/**
 * The twelve steps of the tracker (brief 5.3): COMPUTED from the data on every read, never typed. Each step is
 * `done`, `current` (the first one that is not done), `pending` (after the current one) or `skipped` (the case was
 * withdrawn before it was done). A step's data can flip it back: a letter made again goes back to draft, an asset
 * assigned after clearance is pending again.
 */

const RANK = { released: 4, approved: 3, draft: 2, revoked: 1 };

/**
 * The relieving letter and the experience certificate of the case, from the H3 vault: the best state of each among
 * the documents made for this person since the case was recorded (released beats approved beats draft; a revoked
 * one does not count). `released` is true when both are released.
 */
export async function lettersOf(ctx, r) {
  const docs = await EmployeeDocument.find({ tenantId: ctx.tenantId, userId: r.userId, type: { $in: LETTER_TYPES }, createdAt: { $gte: r.createdAt } }).select('type status referenceNo').lean();
  const out = {};
  for (const type of LETTER_TYPES) {
    const best = docs.filter((d) => d.type === type).sort((a, b) => (RANK[b.status] || 0) - (RANK[a.status] || 0))[0];
    out[type] = best ? { state: best.status, documentId: String(best._id), referenceNo: best.referenceNo || null } : { state: 'missing', documentId: null, referenceNo: null };
  }
  return { ...out, released: LETTER_TYPES.every((t) => out[t].state === 'released') };
}

/** Whether the person's sign-in is closed (the Team page's "disabled"). */
export async function accountOf(ctx, r) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: r.userId }).select('status').lean();
  return { status: u?.status || null, closed: u?.status === 'disabled' };
}

const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * @param {object} r the case
 * @param {object} parts `{ clearance, interview, settlement, letters, account, today }`
 * @returns {{ steps: object[], completed: number, total: number, current: number|null }}
 */
export function buildTracker(r, { clearance, interview, settlement, letters, account, today }) {
  const byKey = new Map(clearance.items.map((i) => [i.key, i]));
  const resolved = (keys) => keys.filter((k) => RESOLVED.includes(byKey.get(k)?.status));
  const notice = noticeOf(r, today);
  const handover = byKey.get('work_handover');
  const assetRows = ASSET_KEYS.map((k) => byKey.get(k));
  const outstandingAssets = assetRows.reduce((sum, row) => sum + (row?.outstanding?.length || 0), 0);
  // Lost assets whose item is still pending: the item waits for HR's waiver (with a reason) or for the asset to be found.
  const lostAssets = assetRows.reduce((sum, row) => sum + (row?.status === 'pending' ? (row?.lost?.length || 0) : 0), 0);
  const nonAsset = resolved(NON_ASSET_KEYS);
  const assetsDone = resolved(ASSET_KEYS);
  const held = handover?.counts || {};
  const holding = [held.leads && n(held.leads, 'open lead'), held.customers && n(held.customers, 'customer'), held.tasks && n(held.tasks, 'open task')].filter(Boolean);
  const done = {
    recorded: { ok: true, at: r.createdAt, detail: `Recorded ${r.caseNo}` },
    review: { ok: Boolean(r.reviewedAt), at: r.reviewedAt, detail: r.reviewedAt ? 'Reviewed by HR' : 'Waiting for HR to review it' },
    approval: { ok: Boolean(r.approvedAt), at: r.approvedAt, detail: r.approvedAt ? 'Approved by the Super Admin' : 'Waiting for the Super Admin' },
    notice: {
      ok: Boolean(r.confirmedLastDay), at: r.approvedAt,
      detail: !r.confirmedLastDay ? `Proposed last working day ${r.proposedLastDay}`
        : notice.state === 'completed' ? `Last working day ${notice.lastDay}`
          : notice.daysLeft > 0 ? `Last working day ${notice.lastDay}: ${n(notice.daysLeft, 'day')} left${notice.waived ? ' (notice waived)' : ''}`
            : notice.daysLeft === 0 ? `Last working day is today (${notice.lastDay})` : `Last working day ${notice.lastDay} has passed`,
    },
    handover: { ok: ['cleared', 'waived'].includes(handover?.status), at: handover?.completedAt || null, detail: holding.length ? `Still held: ${holding.join(', ')}` : 'Nothing is held' },
    clearance: { ok: nonAsset.length === NON_ASSET_KEYS.length, at: null, detail: `${nonAsset.length} of ${NON_ASSET_KEYS.length} items done` },
    assets: { ok: assetsDone.length === ASSET_KEYS.length, at: null, detail: outstandingAssets ? `${n(outstandingAssets, 'asset')} still with the employee` : lostAssets ? `${n(lostAssets, 'asset')} lost: found again, or waived by HR with a reason` : `${assetsDone.length} of ${ASSET_KEYS.length} items done` },
    interview: {
      ok: ['cleared', 'waived'].includes(byKey.get('exit_interview_done')?.status), at: interview?.completedAt || null,
      detail: interview?.status === 'completed' ? 'Exit interview completed' : interview?.scheduledFor ? 'Exit interview scheduled' : 'No exit interview yet',
    },
    settlement: { ok: settlement.paid, at: null, detail: settlement.label, state: settlement.state },
    letters: {
      ok: letters.released, at: null,
      detail: LETTER_TYPES.map((t) => `${typeLabel(t)}: ${letters[t].state === 'missing' ? 'not made' : letters[t].state}`).join('; '),
    },
    account: { ok: account.closed, at: r.closing?.completedAt || null, detail: account.closed ? 'Sign-in closed' : 'Sign-in is open' },
    completed: { ok: r.status === 'completed', at: r.closing?.completedAt || null, detail: r.status === 'completed' ? 'Exit completed' : 'Not completed yet' },
  };
  let current = null;
  const steps = TRACKER_STEPS.map((s) => {
    const d = done[s.key];
    let state = d.ok ? 'done' : 'pending';
    if (!d.ok && r.status === 'withdrawn') state = 'skipped';
    else if (!d.ok && current === null) { state = 'current'; current = s.n; }
    return { n: s.n, key: s.key, label: s.label, state, at: d.at || null, detail: d.detail, ...(d.state ? { settlementState: d.state } : {}) };
  });
  return { steps, completed: steps.filter((s) => s.state === 'done').length, total: steps.length, current };
}
