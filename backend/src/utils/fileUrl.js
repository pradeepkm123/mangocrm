import { sign } from './crypto.js';

const URL_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Signed, expiring download URL for a stored file (see services/files.service.js).
 * Kept free of model imports so schemas can use it in virtuals.
 */
export function signedUrl(file, ttlMs = URL_TTL_MS) {
  const id = String(file?._id || file?.id || file);
  const exp = Math.floor((Date.now() + ttlMs) / 1000);
  return `/api/v1/files/${id}/raw?exp=${exp}&sig=${sign(`${id}.${exp}`)}`;
}
