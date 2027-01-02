import { ZodError } from 'zod';
import mongoose from 'mongoose';
import { ApiError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/** validate({ body, query, params }) with zod schemas; replaces req.* with the parsed values. */
export const validate = (schemas) => {
  const mw = (req, _res, next) => {
    try {
      if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
      if (schemas.query) req.valid = { ...(req.valid || {}), query: schemas.query.parse(req.query) };
      if (schemas.params) schemas.params.parse(req.params);
      next();
    } catch (e) { next(e); }
  };
  mw.schemas = schemas; // read by the OpenAPI generator
  return mw;
};

/**
 * Removes keys starting with `$` or containing `.` from user input (NoSQL operator injection).
 * Express 5 makes req.query a getter, so sanitise in place.
 */
function clean(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 10) return;
  for (const k of Object.keys(obj)) {
    if (k.startsWith('$') || k.includes('.')) delete obj[k];
    else clean(obj[k], depth + 1);
  }
}
export function sanitize(req, _res, next) {
  clean(req.body);
  // Express 5 recomputes req.query on each access; pin a sanitised copy.
  const q = { ...req.query };
  clean(q);
  Object.defineProperty(req, 'query', { value: q, writable: true, configurable: true, enumerable: true });
  next();
}

export function notFound(_req, _res, next) { next(ApiError.notFound('Route not found')); }

export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields', details: err.flatten() } });
  }
  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.fromEntries(Object.entries(err.errors).map(([k, v]) => [k, v.message]));
    return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid data', details: { fieldErrors: details } } });
  }
  if (err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: `Invalid value for ${err.path}` } });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ error: { code: 'DUPLICATE', message: 'A record with these details already exists', details: err.keyValue } });
  }
  // A file over the upload limit, or more files than the route takes (multer): said plainly, not "something went wrong".
  if (err?.name === 'MulterError') {
    const big = err.code === 'LIMIT_FILE_SIZE';
    return res.status(big ? 413 : 400).json({ error: { code: big ? 'FILE_TOO_LARGE' : 'BAD_UPLOAD', message: big ? 'This file is larger than the upload limit. Send a smaller file, or split it.' : 'The upload could not be read. Send one file at a time.' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
  }
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  // http-errors from Express/body-parser/serve-static (e.g. 404 missing asset, 413 payload too large)
  const status = err?.status || err?.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ error: { code: status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', message: status === 404 ? 'Not found' : err.expose ? err.message : 'Bad request' } });
  }
  logger.error({ err, path: req.path }, 'Unhandled error');
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
}
