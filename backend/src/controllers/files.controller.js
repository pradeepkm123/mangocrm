import * as files from '../services/files.service.js';
import { ok, ApiError } from '../utils/errors.js';

export const upload = async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach a file in the "file" field');
  const f = await files.saveFile(req.ctx, { buffer: req.file.buffer, name: req.body?.name || req.file.originalname, mime: req.file.mimetype, purpose: req.body?.purpose });
  return ok(res, files.filePublic(f), undefined, 201);
};
export const meta = async (req, res) => ok(res, files.filePublic(await files.getFile(req.ctx, req.params.id)));
export const remove = async (req, res) => { await files.removeFile(req.ctx, req.params.id); res.status(204).end(); };
export const raw = async (req, res) => files.streamSigned(req.params.id, req.query, res, req.headers.range);
