import { FileObject, AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { filePublic, isConfidentialPurpose, confidentialLink, CONFIDENTIAL_LINK_MS } from '../../services/files.service.js';

/**
 * The one way to open a confidential file (purpose `hr.…`, see services/files.service.js): a module's own
 * route calls this after it has checked that the caller may see the record the file belongs to (a grievance,
 * an employee's document, a settlement…). It checks the caller holds `perm` (hrms.manage unless the route
 * says another), writes the audit entry FIRST (if the entry cannot be written the file is not opened), and
 * returns the file with a link that works for five minutes. The route sends it with `Cache-Control: no-store`
 * (sendConfidential). Never put the file's id in a list response and never hand out a longer link.
 *
 *   openConfidentialFile(ctx, fileId, { entity, entityId, summary, action?: 'hrms.document.open', perm?: 'hrms.manage', named?: true })
 *
 * The entry names the file (`named`, the default) so that the HR trail says which paper was opened. A caller whose entries must hold ids
 * and actions only (the policy library: a file name is typed by whoever uploaded it) passes `named: false`.
 */
export async function openConfidentialFile(ctx, fileId, { entity, entityId, summary, action = 'hrms.file.open', perm = 'hrms.manage', named = true } = {}) {
  if (!summary || !action.startsWith('hrms.')) throw new Error('openConfidentialFile needs a summary and an hrms.* action');
  if (!ctx.permissions?.has(perm)) throw ApiError.forbidden('You cannot open this file');
  const f = await FileObject.findOne({ tenantId: ctx.tenantId, _id: assertId(fileId) });
  if (!f) throw ApiError.notFound('File not found');
  if (!isConfidentialPurpose(f.purpose)) throw ApiError.badRequest('This is not a confidential HR file');
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity, entityId, summary: named ? `${summary} (${f.name})` : summary, ip: ctx.ip });
  } catch (err) {
    logger.error({ err, action }, 'confidential file not opened: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'The file was not opened because the look could not be recorded. Try again.');
  }
  return { ...filePublic(f), url: confidentialLink(f), expiresAt: new Date(Date.now() + CONFIDENTIAL_LINK_MS), expiresInSeconds: CONFIDENTIAL_LINK_MS / 1000 };
}

/** Sends what openConfidentialFile returned, kept out of every cache. */
export function sendConfidential(res, data) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).json({ data });
}
