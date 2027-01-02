import { ApiError } from '../../utils/errors.js';
import { EmployeeDocument } from './documents-models.js';
import { typeLabel } from './documents-catalog.js';
import { generateForEmployee } from './documents.js';
import { letterDate } from './documents-pdf.js';
import { statusLabel } from './exit-catalog.js';
import { findCase, recordEvent, refreshHr, sid } from './exit-common.js';
import { clearanceOfCase } from './exit-clearance.js';
import { readSettlement } from './exit-registry.js';
import { lettersOf } from './exit-tracker.js';

/**
 * The relieving letter and the experience certificate of an exit (docs/HRMS_PLAN.md H4, brief 6.3). They are made by
 * the H3 letter service from an approved template, as an ordinary draft: approval and release go through the H3
 * routes, so there is one place a letter is approved and released. What this adds is WHEN one may be made:
 *  - the resignation is approved (there is a confirmed last working day to print);
 *  - the clearance is complete (every item cleared, waived or not applicable);
 *  - and, when a settlement provider is registered (exit-registry.js), the full and final settlement is paid.
 * A letter that is not yet allowed is a 409 that lists what is missing. The last working day is filled in by the
 * system from the case (a value typed for it is ignored), so a letter cannot disagree with the case.
 */

/** What stands between the case and its papers: a list of { key, label }, empty when the letters may be made. */
export async function lettersBlockers(ctx, r, { clearance, settlement } = {}) {
  const missing = [];
  if (r.status !== 'approved') missing.push({ key: 'approval', label: 'The Super Admin has not approved the resignation yet' });
  const c = clearance || await clearanceOfCase(ctx, r, { sync: true });
  for (const item of c.items.filter((i) => i.status === 'pending')) missing.push({ key: item.key, label: `Clearance: ${item.label}` });
  const s = settlement || await readSettlement(ctx, r);
  if (s.registered && !s.paid) missing.push({ key: 'settlement', label: `Full and final settlement: ${s.label}` });
  return missing;
}

export async function makeLetter(ctx, id, { type, templateId, note, extra }) {
  const r = await findCase(ctx, id);
  if (['completed', 'withdrawn'].includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: its letters are made in Employee documents.`);
  const missing = await lettersBlockers(ctx, r);
  if (missing.length) {
    throw new ApiError(409, 'EXIT_NOT_READY', `The ${typeLabel(type).toLowerCase()} cannot be made yet: ${missing.map((m) => m.label).join('; ')}.`, { missing });
  }
  // One letter of a kind per case: a draft, an approved or a released one made since the case was recorded is the one to work on.
  const existing = await EmployeeDocument.findOne({ tenantId: ctx.tenantId, userId: r.userId, type, status: { $ne: 'revoked' }, createdAt: { $gte: r.createdAt } }).select('status referenceNo').lean();
  if (existing) {
    throw ApiError.conflict(`A ${typeLabel(type).toLowerCase()} was already made for this resignation (${existing.referenceNo || 'reference pending'}, ${existing.status}). Approve and release it in Employee documents, or revoke it there first.`);
  }
  const doc = await generateForEmployee(ctx, {
    userId: r.userId, type, templateId, note,
    extra: { ...(extra || {}), last_working_day: letterDate(r.lastDay) },
  });
  await recordEvent(ctx, r, 'letter_made', { summary: `The ${typeLabel(type).toLowerCase()} was made as a draft (${doc.referenceNo || type})`, details: { type, documentId: doc.id }, changes: { type, documentId: doc.id } });
  await refreshHr(ctx, { leaver: r.userId });
  return { case: { id: sid(r), caseNo: r.caseNo }, document: doc, letters: await lettersOf(ctx, r) };
}
