import zlib from 'node:zlib';
import PDFDocument from 'pdfkit';
import { ApiError } from '../../utils/errors.js';

/**
 * The company's own pictures printed on its documents: the logo, the signature and the round seal (purposes billing.logo, billing.signature,
 * billing.seal), uploaded by the owner from a scan or a phone photo.
 *
 * The PDF library embeds a PNG or a JPEG, nothing else, so those two are the only kinds taken. The kind is read from the bytes (a WEBP
 * named "logo.png" is not a PNG), a picture that is damaged or that the PDF library cannot read is refused at once instead of being
 * left out of every invoice later, and a picture that would make every PDF and e-mail heavy (an unshrunk phone scan) is refused with the
 * size it may be. There is no image library in the server to shrink it: the settings screen makes the picture smaller before it is sent.
 */
export const PICTURE_REFUSAL = 'Use a PNG or JPG picture';
export const PICTURE_UNREADABLE = `This picture could not be read. ${PICTURE_REFUSAL}`;
export const PICTURE_MIMES = ['image/png', 'image/jpeg'];
/** Every PDF and e-mail carries the pictures, so they are kept small: up to 2 MB and 2000 pixels on the longest side. */
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
export const PICTURE_MAX_SIDE = 2000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** What the bytes are: { mime, width, height } for a PNG or a JPEG whose size can be read, { mime } when it cannot, or null when it is neither. */
export function pictureInfo(buffer) {
  const b = buffer;
  if (!b || b.length < 4) return null;
  if (PNG_SIGNATURE.every((v, i) => b[i] === v)) {
    // IHDR is always the first chunk: length (4), "IHDR" (4), width (4), height (4).
    const ok = b.length >= 24 && b.toString('latin1', 12, 16) === 'IHDR';
    return ok ? { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : { mime: 'image/png' };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // Walk the segments to the frame header (SOF0-SOF15 except DHT, JPG and DAC), which holds the size.
    let pos = 2;
    while (pos + 4 <= b.length) {
      if (b[pos] !== 0xff) { pos += 1; continue; }
      const marker = b[pos + 1];
      if (marker === 0xff) { pos += 1; continue; } // fill byte
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { pos += 2; continue; } // no length
      if (marker === 0xda) break; // start of scan: the frame header would have come before it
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

/** Whether the PDF library can put these bytes on a page (the same call a document's PDF makes). */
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

/**
 * Whether a PNG's picture data is whole: the PDF library only decodes a PNG that has a clear background, and passes any other one on as
 * it is, so a damaged one (a scan cut short, a broken download) would go into every PDF as a picture nobody can show. The data must
 * unpack to exactly the rows the header promises (one that unpacks to more is refused too: it is not a picture, and is never unpacked in full).
 */
function pngDataWhole(b, { width, height }) {
  const depth = b[24], type = b[25], interlaced = b[28] === 1;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) return false;
  const rows = height * (1 + Math.ceil((width * channels * depth) / 8));
  const parts = [];
  for (let at = 8; at + 12 <= b.length;) {
    const length = b.readUInt32BE(at);
    const kind = b.toString('latin1', at + 4, at + 8);
    if (kind === 'IDAT') parts.push(b.subarray(at + 8, at + 8 + length));
    if (kind === 'IEND') break;
    at += 12 + length;
  }
  if (!parts.length) return false;
  try {
    // An interlaced picture is stored in seven smaller passes (a little more than the rows above): only its size is bounded.
    const raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: (interlaced ? rows * 2 + 1024 : rows) + 1 });
    return interlaced ? raw.length > 0 : raw.length === rows;
  } catch {
    return false;
  }
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * The upload check of the three pictures (`prepare` in services/file-guards.js): gives back the name and the real type to store the file
 * with, or refuses it in plain words.
 */
export function preparePicture(_ctx, { buffer, name }) {
  const info = pictureInfo(buffer);
  if (!info) throw ApiError.badRequest(PICTURE_REFUSAL);
  if (buffer.length > PICTURE_MAX_BYTES) throw ApiError.badRequest(`This picture is too large (${mb(buffer.length)}). Use a PNG or JPG picture of up to ${Math.round(PICTURE_MAX_BYTES / 1024 / 1024)} MB`);
  if (!info.width || !info.height) throw ApiError.badRequest(PICTURE_UNREADABLE);
  if (Math.max(info.width, info.height) > PICTURE_MAX_SIDE) {
    throw ApiError.badRequest(`This picture is too large (${info.width} x ${info.height} pixels). Use a PNG or JPG picture of up to ${PICTURE_MAX_SIDE} pixels on its longest side`);
  }
  if (info.mime === 'image/png' && !pngDataWhole(buffer, info)) throw ApiError.badRequest(PICTURE_UNREADABLE);
  if (!embeds(buffer)) throw ApiError.badRequest(PICTURE_UNREADABLE);
  return { name, mime: info.mime };
}

/** A stored file that is not a PNG or a JPEG cannot be chosen as the logo, signature or seal (an older upload of another kind, or one sent around the check). */
export function assertPictureFile(file) {
  if (!PICTURE_MIMES.includes(String(file?.mime || '').toLowerCase())) throw ApiError.badRequest(PICTURE_REFUSAL);
}
