import { ApiError } from '../../utils/errors.js';
import { LIMITS } from './catalog.js';
import { listZip, SheetError } from './xlsx.js';

/**
 * Which files Old Data takes, and how it knows what a file REALLY is.
 *
 * "Any format" means any ordinary business file, from an allow-list; never everything. The name (its last extension) must be
 * on the list, and the file's first bytes (its magic number) must be that kind of file: the browser's own type is not
 * trusted, and a program renamed .pdf or a web page renamed .jpg is refused. A zip, rar, 7z or any other archive, a script, a
 * program and anything that draws a page (svg, html) is never accepted. Word, Excel and ODS files are zips inside, so their
 * parts are listed (the names only; nothing is inflated here) to tell them from any other archive.
 *
 * There is NO virus scanner in this app. Nothing the server stores is ever opened or run by the server, except the two
 * spreadsheet formats the reader reads (xlsx, xlsm and csv, see xlsx.js); files go back out only as attachments with
 * `X-Content-Type-Options: nosniff`.
 */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSM_MIME = 'application/vnd.ms-excel.sheet.macroEnabled.12';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ODS_MIME = 'application/vnd.oasis.opendocument.spreadsheet';

/** What is accepted: the extension, what the file must be inside (`family`), the type it is stored as, and the group on screen. */
export const FORMATS = [
  { ext: 'pdf', family: 'pdf', mime: 'application/pdf', group: 'PDF' },
  { ext: 'xlsx', family: 'xlsx', mime: XLSX_MIME, group: 'Excel' },
  { ext: 'xlsm', family: 'xlsx', mime: XLSM_MIME, group: 'Excel' },
  { ext: 'xls', family: 'xls', mime: 'application/vnd.ms-excel', group: 'Excel' },
  { ext: 'csv', family: 'text', mime: 'text/csv', group: 'CSV' },
  { ext: 'ods', family: 'ods', mime: ODS_MIME, group: 'ODS' },
  { ext: 'doc', family: 'doc', mime: 'application/msword', group: 'Word' },
  { ext: 'docx', family: 'docx', mime: DOCX_MIME, group: 'Word' },
  { ext: 'txt', family: 'text', mime: 'text/plain', group: 'Text' },
  { ext: 'jpg', family: 'jpeg', mime: 'image/jpeg', group: 'Picture' },
  { ext: 'jpeg', family: 'jpeg', mime: 'image/jpeg', group: 'Picture' },
  { ext: 'png', family: 'png', mime: 'image/png', group: 'Picture' },
  { ext: 'gif', family: 'gif', mime: 'image/gif', group: 'Picture' },
  { ext: 'webp', family: 'webp', mime: 'image/webp', group: 'Picture' },
  { ext: 'bmp', family: 'bmp', mime: 'image/bmp', group: 'Picture' },
  { ext: 'tif', family: 'tiff', mime: 'image/tiff', group: 'Picture' },
  { ext: 'tiff', family: 'tiff', mime: 'image/tiff', group: 'Picture' },
  { ext: 'heic', family: 'heic', mime: 'image/heic', group: 'Picture' },
  { ext: 'heif', family: 'heic', mime: 'image/heif', group: 'Picture' },
];
export const ACCEPTED_EXTENSIONS = FORMATS.map((f) => f.ext);
/** The stored types a spreadsheet the reader can read has. */
export const READABLE_MIMES = [XLSX_MIME, XLSM_MIME, 'text/csv'];
export const isReadableMime = (mime) => READABLE_MIMES.includes(mime);

/** What the error says is accepted. */
export const ACCEPTED_TEXT = 'PDF, Excel (.xlsx, .xlsm, .xls), CSV, ODS, Word (.doc, .docx), plain text (.txt) and pictures (.jpg, .jpeg, .png, .gif, .webp, .bmp, .tif, .tiff, .heic, .heif)';

/** Extensions that are never allowed anywhere in a name, so `invoice.exe.pdf` and `page.html.jpg` are refused as well as `invoice.pdf.exe`. */
const DANGEROUS = new Set([
  'exe', 'dll', 'bat', 'cmd', 'com', 'scr', 'msi', 'sh', 'bash', 'js', 'mjs', 'vbs', 'vbe', 'wsf', 'ps1', 'jar', 'apk', 'app', 'dmg', 'iso',
  'html', 'htm', 'xhtml', 'svg', 'xml', 'php', 'py', 'pl', 'rb', 'lnk', 'reg', 'hta', 'zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'bz2', 'xz', 'cab',
]);

const refused = (message, extra) => new ApiError(415, 'OLDDATA_FORMAT', message, { accepted: ACCEPTED_EXTENSIONS, ...extra });

/**
 * A name a person sent, made safe to keep and to show: any folder part is dropped (both slashes), control characters, zero-width
 * characters and the right-to-left overrides that make "fdp.exe" look like "exe.pdf" are removed, characters that break a
 * header or a path become "_", a leading dot goes, runs of spaces become one, and it is cut to 120 characters keeping the extension.
 */
export function cleanName(raw) {
  let s = String(raw ?? '').normalize('NFC');
  s = s.split(/[\\/]/).pop() || '';
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  s = s.replace(/["<>:|?*`\u0000]/g, '_').replace(/\s+/g, ' ').trim();
  // Dots and spaces are cut off both ends by a walk, not by a pattern: `/[.\s]+$/` looks again from every dot of a long run of them
  // (a 160 KB name of ". . . ." took twelve seconds to clean). Runs of white space are already one space here.
  let from = 0;
  let to = s.length;
  while (from < to && (s[from] === '.' || s[from] === ' ')) from += 1;
  while (to > from && (s[to - 1] === '.' || s[to - 1] === ' ')) to -= 1;
  s = s.slice(from, to);
  const max = 120;
  if (s.length > max) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : '';
    s = s.slice(0, max - ext.length) + ext;
  }
  return s || 'file';
}

/** The last extension of a clean name, lower case ('' when it has none). */
export const extOf = (name) => {
  const i = String(name).lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : '';
};

const startsWith = (buf, bytes, at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
const ascii = (buf, at, len) => buf.toString('latin1', at, at + len);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/** Words for what a file turned out to be, for the message when it is not what its name says. */
const WHAT = {
  pdf: 'a PDF', jpeg: 'a JPEG picture', png: 'a PNG picture', gif: 'a GIF picture', webp: 'a WebP picture', bmp: 'a BMP picture', tiff: 'a TIFF picture', heic: 'a HEIC picture',
  zip: 'a zip archive', ole: 'an old Microsoft Office file', text: 'plain text', program: 'a program', script: 'a script', markup: 'a web page or markup', rar: 'a rar archive',
  '7z': 'a 7z archive', gzip: 'a compressed archive', binary: 'a file of a kind that is not accepted',
};

/** A Windows program: the MZ header, and the offset at 0x3C that points at PE00 (a text that merely starts with MZ is not one). */
function isPe(buf) {
  if (ascii(buf, 0, 2) !== 'MZ') return false;
  if (buf.length < 64) return false;
  const at = buf.readUInt32LE(60);
  return at > 0 && at + 4 <= buf.length && ascii(buf, at, 4) === 'PE\0\0';
}

/** The first bytes say which kind of file this is (one key of WHAT, or 'text'/'binary'). */
export function sniff(buf) {
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a') return 'gif';
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') return 'webp';
  if (ascii(buf, 0, 2) === 'BM' && buf.length > 18 && buf.readUInt32LE(6) === 0 && [12, 40, 52, 56, 64, 108, 124].includes(buf.readUInt32LE(14))) return 'bmp';
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) return 'tiff';
  if (ascii(buf, 4, 4) === 'ftyp' && HEIC_BRANDS.has(ascii(buf, 8, 4))) return 'heic';
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buf, [0x50, 0x4b, 0x05, 0x06])) return 'zip';
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
  if (isPe(buf) || startsWith(buf, [0x7f, 0x45, 0x4c, 0x46]) || startsWith(buf, [0xcf, 0xfa, 0xed, 0xfe]) || startsWith(buf, [0xca, 0xfe, 0xba, 0xbe])) return 'program';
  if (ascii(buf, 0, 2) === '#!') return 'script';
  if (ascii(buf, 0, 6) === 'Rar!\x1a\x07') return 'rar';
  if (startsWith(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7z';
  if (startsWith(buf, [0x1f, 0x8b])) return 'gzip';
  return looksLikeText(buf);
}

/** The first characters of a UTF-16 text, in either byte order (a page written big-endian must not slip past the markup check). */
function utf16Head(sample) {
  const bytes = Buffer.from(sample.subarray(2, 1026)); // a copy: swap16 works in place, and needs an even length
  const even = bytes.subarray(0, bytes.length - (bytes.length % 2));
  return (sample[0] === 0xff ? even : even.swap16()).toString('utf16le');
}

/** 'text' for text (UTF-8, UTF-16 with a BOM, or plain single-byte text), 'markup' for text that starts like a page or a script, else 'binary'. */
function looksLikeText(buf) {
  const utf16 = (buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff);
  const sample = buf.subarray(0, 65536);
  let odd = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const b = sample[i];
    if (b === 0) { if (!utf16) return 'binary'; continue; }
    if ((b < 9 || (b > 13 && b < 32)) && b !== 0x1b) odd += 1;
  }
  if (sample.length && odd / sample.length > 0.01) return 'binary';
  const head = (utf16 ? utf16Head(sample) : sample.toString('utf8', 0, 1024)).replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('<') || head.startsWith('#!')) return 'markup';
  return 'text';
}

/** Has the OLE2 (old Office) container a stream of this name (names are UTF-16 in the directory)? */
const hasStream = (buf, name) => buf.indexOf(Buffer.from(name, 'utf16le')) >= 0;

/** The first part of an ODS is a stored 'mimetype' that says it is a spreadsheet. */
function isOdsMimetype(buf, e) {
  if (e.method !== 0 || e.size !== ODS_MIME.length) return false;
  if (e.offset + 30 > buf.length) return false; // the directory points outside the file: not an ODS (and nothing to read)
  const at = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  return buf.toString('latin1', at, at + e.size) === ODS_MIME;
}

/** Parts that only a file with macros (programs inside the file) has: the VBA project, Excel 4.0 macro sheets, OpenDocument Basic and scripts. */
const MACRO_PART = /(?:^|\/)vbaProject\.bin$|^xl\/macrosheets\/.|^(?:Basic|Scripts)\/./i;
/** The same two Office parts looked for in the bytes, when the list of parts cannot be made (a part's name is never compressed). */
const MACRO_BYTES = /vbaproject\.bin|xl\/macrosheets\//i;

/**
 * Looks inside a zip-based file without opening it: the list of its parts tells an Excel workbook, a Word file or an ODS from
 * every other archive, and whether it carries macros. Returns { kind, macros }. A workbook too broken for a list is kept when its
 * first part is one Office writes first (it is filed as a document, and the reader says plainly that it cannot read it).
 */
function zipKind(buf) {
  try {
    const entries = listZip(buf);
    const names = entries.map((e) => e.name);
    const macros = names.some((n) => MACRO_PART.test(n));
    if (names.includes('xl/workbook.xml')) return { kind: 'xlsx', macros };
    if (names.includes('word/document.xml')) return { kind: 'docx', macros };
    if (names[0] === 'mimetype' && isOdsMimetype(buf, entries[0])) return { kind: 'ods', macros };
    return { kind: 'archive', macros };
  } catch (err) {
    if (!(err instanceof SheetError)) throw err;
    // An encrypted or broken archive: only an Office file's first part (its own name, at the top of the archive) is let through, and a broken list is no way round the macro rule.
    const nameLen = buf.length > 30 ? buf.readUInt16LE(26) : 0;
    const first = buf.length > 30 ? buf.toString('latin1', 30, Math.min(buf.length, 30 + nameLen)) : '';
    if (/^(\[Content_Types\]\.xml|_rels\/\.rels|xl\/|word\/|docProps\/|mimetype$)/.test(first)) return { kind: first.startsWith('word/') ? 'docx' : first === 'mimetype' ? 'ods' : 'xlsx', macros: MACRO_BYTES.test(buf.toString('latin1')) };
    return { kind: 'archive', macros: false };
  }
}

/** A file whose name says it has no macros (.xlsx, .docx, .ods) but that carries some. Only .xlsm is a macro-carrying kind that is accepted. */
const withMacros = (name, ext) => refused(`"${name}" says it is a .${ext} file, but it carries macros (programs inside the file). Macros are not accepted in a .${ext} file: save a copy without macros and send that.`);

/**
 * Checks a file and says what it is. Returns { name, ext, mime, family, size } or throws ApiError:
 *  - 400 the file is empty, 413 OLDDATA_TOO_LARGE, 415 OLDDATA_FORMAT (not an accepted kind, a name with a program or archive in it,
 *    or content that is not what the name says).
 * `mime` is the type worked out from the BYTES (by the name only where the bytes cannot tell .csv from .txt, or .xlsx from .xlsm).
 */
export function inspectFile({ buffer, name: rawName }) {
  const name = cleanName(rawName);
  const ext = extOf(name);
  if (!buffer?.length) throw ApiError.badRequest(`The file "${name}" is empty`);
  if (buffer.length > LIMITS.fileBytes) throw new ApiError(413, 'OLDDATA_TOO_LARGE', `"${name}" is larger than ${LIMITS.fileBytes / 1024 / 1024} MB. Send a smaller file, or split it.`);
  const parts = name.split('.').slice(1).map((p) => p.toLowerCase());
  const format = FORMATS.find((f) => f.ext === ext);
  if (!format) throw refused(`"${name}" is not a kind of file Old Data accepts${ext ? ` (.${ext})` : ' (it has no extension)'}. Accepted: ${ACCEPTED_TEXT}.`);
  if (parts.slice(0, -1).some((p) => DANGEROUS.has(p))) throw refused(`"${name}" has a program, script, web page or archive extension in its name. Rename the file (for example ${name.split('.')[0]}.${ext}) and send it again.`);

  const real = sniff(buffer);
  const mismatch = (what = WHAT[real] || 'a different kind of file') => refused(`"${name}" says it is a .${ext} file, but its content is ${what}. Send the real file.`);
  let mime = format.mime;
  const family = format.family;
  if (family === 'text') {
    if (real !== 'text') throw mismatch();
  } else if (family === 'xlsx') {
    if (real === 'zip') {
      const z = zipKind(buffer);
      if (z.kind !== 'xlsx') throw mismatch(z.kind === 'docx' ? 'a Word file' : z.kind === 'ods' ? 'an ODS spreadsheet' : WHAT.zip);
      if (z.macros && ext !== 'xlsm') throw withMacros(name, ext);
    } else if (real === 'ole' && hasStream(buffer, 'EncryptedPackage')) {
      // A password-protected workbook is an old container around the encrypted zip: kept as a document, never read.
      mime = FORMATS.find((f) => f.ext === 'xls').mime;
    } else throw mismatch();
  } else if (family === 'docx' || family === 'ods') {
    if (real !== 'zip') throw mismatch();
    const z = zipKind(buffer);
    if (z.kind !== family) throw mismatch(z.kind === 'xlsx' ? 'an Excel workbook' : z.kind === 'docx' ? 'a Word file' : z.kind === 'ods' ? 'an ODS spreadsheet' : WHAT.zip);
    if (z.macros) throw withMacros(name, ext);
  } else if (family === 'xls' || family === 'doc') {
    if (real !== 'ole') throw mismatch();
    const sheet = hasStream(buffer, 'Workbook') || hasStream(buffer, 'Book');
    const word = hasStream(buffer, 'WordDocument');
    if ((family === 'xls' && !sheet) || (family === 'doc' && !word)) throw mismatch(family === 'xls' ? 'not an Excel workbook' : 'not a Word document');
  } else if (real !== family) throw mismatch();
  return { name, ext, mime, family, size: buffer.length };
}

/**
 * The hook of the file registry for the purpose `olddata.file` (services/file-guards.js): what the upload route runs before it
 * stores anything. Returns the name to keep and the type to store.
 */
export function prepareUpload(_ctx, { buffer, name }) {
  const f = inspectFile({ buffer, name });
  return { name: f.name, mime: f.mime };
}
