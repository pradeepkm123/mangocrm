import * as files from '../services/files.service.js';
import * as guards from '../services/file-guards.js';
import { ok, ApiError } from '../utils/errors.js';

/**
 * Files by their id. Who may get a link, or take a file away, is decided by ONE registry, one rule per purpose
 * (services/file-guards.js): the uploader; after the file is on a record, whoever may see that record; an unknown
 * purpose, the uploader only. Whoever may not is told the file was not found. HR's confidential files and a vendor's
 * papers open only through their own audited routes, so a person sent there is told (403). A signed link that a record's
 * API already handed out stays what it is: a capability with an expiry.
 */
export const upload = async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach a file in the "file" field');
  const purpose = req.body?.purpose;
  // Text only: a list or an object (`purpose[]=…`) is neither a purpose nor something the guards below can read.
  if (typeof purpose !== 'string') throw ApiError.badRequest('A valid purpose is required');
  guards.assertMayUpload(req.ctx, purpose);
  // A purpose with its own look at the file (Old Data: the real type from the bytes, a clean name) decides the name and the type.
  const name = typeof req.body?.name === 'string' && req.body.name ? req.body.name : req.file.originalname;
  const prepared = guards.prepareUpload(req.ctx, purpose, { buffer: req.file.buffer, name });
  await files.assertUploadQuota(req.ctx, purpose, req.file.size);
  const f = await files.saveFile(req.ctx, prepared
    ? { buffer: req.file.buffer, name: prepared.name, mime: prepared.mime, purpose, verified: true }
    : { buffer: req.file.buffer, name: req.body?.name || req.file.originalname, mime: req.file.mimetype, purpose });
  // Uploads that arrive together all pass the count above before any of them is stored: count again now this one is in,
  // and take it back when the person is over (the last one stored always sees all the others).
  try {
    await files.assertUploadQuota(req.ctx, purpose, 0, { counted: true });
  } catch (err) {
    await files.removeFile(req.ctx, f._id);
    throw err;
  }
  return ok(res, files.filePublic(f), undefined, 201);
};
export const meta = async (req, res) => {
  const f = await files.getFile(req.ctx, req.params.id);
  await guards.assertMayOpen(req.ctx, f);
  return ok(res, files.filePublic(f));
};
export const remove = async (req, res) => {
  const f = await files.getFile(req.ctx, req.params.id);
  await guards.assertMayRemove(req.ctx, f);
  await files.removeFile(req.ctx, req.params.id);
  res.status(204).end();
};
export const raw = async (req, res) => files.streamSigned(req.params.id, req.query, res, req.headers.range);
