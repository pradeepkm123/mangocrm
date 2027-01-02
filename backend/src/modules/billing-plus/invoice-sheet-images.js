import { loadFiles, readFileBuffer } from '../../services/files.service.js';
import { asCompany, currentTenantId } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';

/**
 * The pictures of an InvoiceSheet (logo, signature, seal, e-invoice QR) for the three places a sheet goes. The builders put `{ fileId }`
 * (a stored picture) or `{ dataUrl }` (a generated one) into the sheet; these three functions make it fit the reader:
 *
 *   forBrowser(sheet, ctx?)  a STAFF browser: every fileId becomes a signed `url`; a dataUrl stays
 *   forPortal(sheet, ctx?)   a PARTNER's or VENDOR's browser: every picture becomes a `dataUrl` (a signed URL of the company's signature or seal
 *                            would be a capability anyone holding the JSON could share), and no `fileId` or `url` is left
 *   forPdf(sheet, ctx?)      the PDF renderer: `{ logo, sign, seal, qr }`, each the picture's bytes or null (pass it as supplierPdf(sheet, images))
 *
 * Only PNG and JPEG are drawn anywhere (what the PDF library embeds): any other file, and a file that cannot be read, is left out, so the
 * screen and the PDF show the same pictures. A `fileId` never reaches a browser. `ctx` is optional: without it the request's tenant is used.
 * The first two return a copy; the sheet they are given is not changed.
 */

const SLOTS = [['seller', 'logo'], ['signatory', 'sign'], ['signatory', 'seal'], ['einvoice', 'qr']];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** 'image/png' or 'image/jpeg' by the first bytes (the file's stored type is the uploader's claim), else null. */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf.subarray(0, 4).equals(PNG)) return 'image/png';
  if (buf.subarray(0, 3).equals(JPEG)) return 'image/jpeg';
  return null;
}

/** The bytes of a data URL that holds a PNG or a JPEG, else null. */
function fromDataUrl(url) {
  const m = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(url || ''));
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  return sniffImage(buf) ? buf : null;
}

function contextOf(ctx) {
  const tenantId = ctx?.tenantId || currentTenantId();
  if (!tenantId) throw new Error('forBrowser/forPortal/forPdf need the request context (no tenant)');
  return ctx?.tenantId ? ctx : { tenantId };
}

/** The bytes of one SheetImage (a stored file read as the company, or a data URL), or null. */
async function bytesOf(ctx, img) {
  if (!img) return null;
  if (img.dataUrl) return fromDataUrl(img.dataUrl);
  if (!img.fileId) return null;
  try {
    const { buffer } = await asCompany(() => readFileBuffer(ctx, String(img.fileId)));
    return sniffImage(buffer) ? buffer : null;
  } catch (err) {
    logger.warn({ err, id: String(img.fileId) }, 'invoice sheet: picture not readable');
    return null;
  }
}

/** A copy of the sheet whose picture slots are decided by `pick(img, key) -> SheetImage | undefined`. */
async function mapped(sheet, pick) {
  const out = structuredClone(sheet);
  const jobs = [];
  for (const [parent, slot] of SLOTS) {
    const holder = out[parent];
    if (holder && holder[slot]) {
      jobs.push(pick(holder[slot]).then((next) => { if (next) holder[slot] = next; else delete holder[slot]; }));
    }
  }
  await Promise.all(jobs);
  return out;
}

export async function forBrowser(sheet, ctx) {
  const c = contextOf(ctx);
  return mapped(sheet, async (img) => {
    if (img.dataUrl) return fromDataUrl(img.dataUrl) ? { dataUrl: img.dataUrl } : undefined;
    if (!img.fileId) return undefined; // a url that is already there was not made by a builder: not trusted
    try {
      const [f] = await loadFiles(c, [img.fileId]);
      return f?.url && /^image\/(png|jpeg)$/.test(f.mime) ? { url: f.url } : undefined;
    } catch (err) {
      logger.warn({ err, id: String(img.fileId) }, 'invoice sheet: picture not found');
      return undefined;
    }
  });
}

export async function forPortal(sheet, ctx) {
  const c = contextOf(ctx);
  return mapped(sheet, async (img) => {
    const buf = await bytesOf(c, img);
    return buf ? { dataUrl: `data:${sniffImage(buf)};base64,${buf.toString('base64')}` } : undefined;
  });
}

export async function forPdf(sheet, ctx) {
  const c = contextOf(ctx);
  const [logo, sign, seal, qr] = await Promise.all(SLOTS.map(([parent, slot]) => bytesOf(c, sheet[parent]?.[slot])));
  return { logo, sign, seal, qr };
}
