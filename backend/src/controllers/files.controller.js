import * as files from '../services/files.service.js';
import { ok, ApiError } from '../utils/errors.js';

/**
 * A vendor's papers (its PAN card, a cancelled cheque) open and go from its documents, where who may
 * is checked and each look is audited (billing-plus/vendor-docs.js): never by the file's id, except by
 * the one who uploaded it until it is put on a vendor.
 */
const vendorPaper = (ctx, f) => String(f.purpose || '').startsWith('vendor.') && (Boolean(f.ref?.id) || String(f.ownerId) !== String(ctx.userId));

export const upload = async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach a file in the "file" field');
  const f = await files.saveFile(req.ctx, { buffer: req.file.buffer, name: req.body?.name || req.file.originalname, mime: req.file.mimetype, purpose: req.body?.purpose });
  return ok(res, files.filePublic(f), undefined, 201);
};
export const meta = async (req, res) => {
  const f = await files.getFile(req.ctx, req.params.id);
  if (vendorPaper(req.ctx, f)) throw ApiError.forbidden('Open this file from the vendor’s documents');
  return ok(res, files.filePublic(f));
};
export const remove = async (req, res) => {
  const f = await files.getFile(req.ctx, req.params.id);
  if (vendorPaper(req.ctx, f)) throw ApiError.forbidden('Remove this file from the vendor’s documents');
  await files.removeFile(req.ctx, req.params.id);
  res.status(204).end();
};
export const raw = async (req, res) => files.streamSigned(req.params.id, req.query, res, req.headers.range);
