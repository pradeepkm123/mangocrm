import { sign } from './crypto.js';

const URL_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * The address file links start with. When the API runs on its own and the website is hosted
 * elsewhere (as on Render), a short /api/v1/… link would send the browser to the website, where the
 * file is not, so links carry the API's public address: PUBLIC_API_URL, else Render's
 * RENDER_EXTERNAL_URL. When the API also serves the website (STATIC_DIR, the Docker image), or no
 * address is known (your own computer, where the dev server passes /api on), links stay short.
 */
export const fileLinkBase = () =>
  process.env.STATIC_DIR ? '' : String(process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');

/**
 * Signed, expiring download URL for a stored file (see services/files.service.js).
 * Kept free of model imports so schemas can use it in virtuals.
 */
export function signedUrl(file, ttlMs = URL_TTL_MS) {
  const id = String(file?._id || file?.id || file);
  const exp = Math.floor((Date.now() + ttlMs) / 1000);
  return `${fileLinkBase()}/api/v1/files/${id}/raw?exp=${exp}&sig=${sign(`${id}.${exp}`)}`;
}
