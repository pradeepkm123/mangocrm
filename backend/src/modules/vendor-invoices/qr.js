import PDFDocument from 'pdfkit';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { getFile, readFileBuffer } from '../../services/files.service.js';

/**
 * The e-invoice QR picture a vendor uploads for its own invoice (design B.6-7). The upload route of the portal
 * (POST /portal/vendor/files) takes a PDF or a WebP up to 10 MB and believes the type the browser claims, so the picture is checked again
 * here, by its BYTES, before it may sit on a tax invoice:
 *   - it must be a file this vendor login uploaded for an invoice (another vendor's, or one that does not exist, is a 404);
 *   - a PNG or a JPEG by its first bytes (a PDF, a WebP or anything called ".png" is refused);
 *   - at most 1 MB, and at most 2000 pixels on a side (a small file can still unpack into a huge picture);
 *   - one the PDF library can draw, so a broken picture never spoils the printout.
 */

export const QR_MAX_BYTES = 1024 * 1024;
export const QR_MAX_SIDE = 2000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * What the bytes are: { mime, width, height } for a PNG or a JPEG whose size can be read, { mime } when it cannot, null when it is
 * neither (a 25-line copy of billing-plus/pictures.js pictureInfo, which is not in the repository's history yet).
 */
export function qrInfo(b) {
  if (!Buffer.isBuffer(b) || b.length < 4) return null;
  if (PNG_SIGNATURE.every((v, i) => b[i] === v)) {
    // IHDR is always the first chunk: length (4), "IHDR" (4), width (4), height (4).
    const ok = b.length >= 24 && b.toString('latin1', 12, 16) === 'IHDR';
    return ok ? { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : { mime: 'image/png' };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // Walk the segments to the frame header (SOF0 to SOF15 except DHT, JPG and DAC), which holds the size.
    let pos = 2;
    while (pos + 4 <= b.length) {
      if (b[pos] !== 0xff) { pos += 1; continue; }
      const marker = b[pos + 1];
      if (marker === 0xff) { pos += 1; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { pos += 2; continue; }
      if (marker === 0xda) break;
      const length = b.readUInt16BE(pos + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (pos + 9 > b.length) break;
        return { mime: 'image/jpeg', height: b.readUInt16BE(pos + 5), width: b.readUInt16BE(pos + 7) };
      }
      if (length < 2) break;
      pos += 2 + length;
    }
    return { mime: 'image/jpeg' };
  }
  return null;
}

/** Whether the PDF library can put these bytes on a page. */
function embeds(buffer) {
  try {
    const probe = new PDFDocument({ size: 'A4', margin: 0 });
    probe.on('data', () => {});
    probe.image(buffer, 0, 0, { fit: [10, 10] });
    probe.end();
    return true;
  } catch {
    return false;
  }
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const UNREADABLE = 'This QR picture could not be read. Use a PNG or JPG picture';

/** Throws the plain refusal for bytes that may not be a QR picture; returns the picture's type. */
export function assertQrBytes(buffer) {
  const info = qrInfo(buffer);
  if (!info) throw ApiError.badRequest('The QR code must be a PNG or JPG picture (a PDF or a WebP is not accepted)');
  if (buffer.length > QR_MAX_BYTES) throw ApiError.badRequest(`This QR picture is too large (${mb(buffer.length)}). Use a picture of up to 1 MB`);
  if (!info.width || !info.height) throw ApiError.badRequest(UNREADABLE);
  if (Math.max(info.width, info.height) > QR_MAX_SIDE) {
    throw ApiError.badRequest(`This QR picture is too large (${info.width} x ${info.height} pixels). Use a picture of up to ${QR_MAX_SIDE} pixels on each side`);
  }
  if (!embeds(buffer)) throw ApiError.badRequest(UNREADABLE);
  return info.mime;
}

/**
 * Checks the file a vendor names as its invoice's QR picture, in the vendor's own request: found among the uploads of the caller's own
 * login (a partner's read is narrowed to them, so another vendor's file is "not found"), uploaded for an invoice, small enough by its
 * stored size before any byte is read, then read back as the company and checked by its bytes.
 */
export async function checkQr(ctx, fileId) {
  const f = await getFile(ctx, String(fileId)); // 404 when it is not this login's own upload
  if (!String(f.purpose || '').startsWith('portal.invoice')) throw ApiError.badRequest('Upload the QR picture for your invoice first, then choose it');
  if (f.size > QR_MAX_BYTES) throw ApiError.badRequest(`This QR picture is too large (${mb(f.size)}). Use a picture of up to 1 MB`);
  const { buffer } = await asCompany(() => readFileBuffer(ctx, String(fileId)));
  assertQrBytes(buffer);
  return f;
}
