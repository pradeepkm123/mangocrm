import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { peopleNamed } from './common.js';
import { EmployeeDocument } from './documents-models.js';
import {
  saveGeneratedPdf, allocateReference, openVersion, revoke as revokeDocument,
} from './documents.js';
import { employeesOf } from './exit.js';
import { statusLabel } from './settlement-catalog.js';
import { totalsOf } from './settlement-lines.js';
import { findSettlement, transition, refreshHr, today, sid } from './settlement-common.js';
import { present, syncReleased } from './settlement.js';
import { renderStatementPdf } from './settlement-pdf.js';

/**
 * The full and final statement (docs/HRMS_PLAN.md H5): a PDF of the settlement kept in the employee's vault as type `fnf_statement`
 * (documents area, H3), so it is held, versioned and released by the same routes as every other letter (`POST /hrms/documents/:id/release`).
 *  - after the Super Admin's approval and before the payment: a DRAFT (watermarked) copy, saved as a draft document;
 *  - after the payment: the FINAL statement, no watermark, saved as an approved document, ready for the release route;
 *  - once it is released (or revoked by HR in the documents area) it is not changed any more.
 * Each call adds a version to the same document (one reference number, `FNF/2027/0001`). The PDF prints the lines as they are stored.
 */

const TITLE = 'Full and final settlement statement';

export async function makeStatement(ctx, id, { version } = {}) {
  let s = await findSettlement(ctx, id);
  // A released statement that was revoked in the documents area since: the settlement is paid again (and a new statement can be made).
  if (s.status === 'released' && await syncReleased(ctx, { _id: s._id })) s = await findSettlement(ctx, id);
  if (!['approved', 'paid'].includes(s.status)) {
    throw ApiError.conflict(s.status === 'released'
      ? 'The statement was released to the employee and is not changed any more.'
      : `The statement is made after the Super Admin's approval (this settlement is: ${statusLabel(s.status).toLowerCase()}).`);
  }
  if (version !== undefined && s.version !== version) throw ApiError.conflict('The lines were changed by someone else. Open the settlement again.', { version: s.version });
  const final = s.status === 'paid';
  let doc = s.statement?.documentId ? await EmployeeDocument.findOne({ tenantId: ctx.tenantId, _id: s.statement.documentId }).select('status referenceNo currentVersion').lean() : null;
  if (doc?.status === 'revoked') doc = null; // HR revoked it in the documents area: a new document is made
  if (doc?.status === 'released') throw ApiError.conflict('The statement was released to the employee and is not changed any more. Revoke it in the documents area first if a new one is needed.');

  const [emps, people] = await Promise.all([employeesOf(ctx, [s]), peopleNamed(ctx.tenantId, [s.preparedBy, s.hrApprovedBy, s.saApprovedBy])]);
  const employee = emps.get(String(s.userId));
  if (!employee) throw ApiError.notFound('The employee of this settlement was not found');
  const referenceNo = doc?.referenceNo || await allocateReference(ctx, 'fnf_statement');
  const buffer = await renderStatementPdf(ctx, { settlement: s.toObject(), employee, people, referenceNo, final, today: today() });
  const saved = await saveGeneratedPdf(ctx, {
    userId: s.userId, type: 'fnf_statement', title: TITLE, buffer, source: 'generated', status: final ? 'approved' : 'draft',
    ...(doc ? { documentId: sid(doc) } : { referenceNo }), note: final ? 'After the payment' : 'Draft, before the payment',
  });
  let updated;
  try {
    updated = await transition(ctx, s, {
      expect: { status: s.status, version: s.version },
      set: {
        statement: {
          documentId: saved.id, referenceNo: saved.referenceNo, version: saved.currentVersion, basedOnVersion: s.version, final, generatedAt: new Date(), generatedBy: ctx.userId, netPaise: totalsOf(s.lines).netPaise,
        },
      },
      type: 'statement', summary: `Made the ${final ? 'final' : 'draft'} statement, version ${saved.currentVersion}`,
      conflict: 'This settlement was changed while the statement was being made. Open it and make the statement again.',
    });
  } catch (err) {
    // A document made for a settlement that moved on in the meantime must not stay behind in the vault.
    if (!doc && err.status === 409) {
      try { await revokeDocument(ctx, saved.id, { reason: 'The settlement changed while this statement was made' }); } catch (e) { logger.warn({ err: e }, 'settlement: a statement made in vain was not revoked'); }
    }
    throw err;
  }
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, updated);
}

/** The latest statement through the audited opener of the documents area (the look is recorded first; no entry, no file). */
export async function openStatement(ctx, id, { mode } = {}) {
  const s = await findSettlement(ctx, id);
  if (!s.statement?.documentId) throw ApiError.notFound('No statement has been made for this settlement yet');
  return openVersion(ctx, String(s.statement.documentId), { version: s.statement.version, mode: mode || 'view' });
}
