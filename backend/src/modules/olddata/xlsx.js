import zlib from 'node:zlib';

/**
 * A small, careful spreadsheet reader with no dependency but node:zlib (the repo has no spreadsheet library, and adding one is
 * the owner's decision). It reads .xlsx and .xlsm workbooks and CSV text, and nothing else (an old .xls, an .ods and a
 * password-protected or damaged workbook are never read: Old Data files them as documents).
 *
 * What it does, and the care it takes:
 *  - A workbook is a zip. The central directory is read first and every entry name is checked (no path parts that climb out,
 *    no backslashes, no NUL); nothing is ever written to disk. Only the few parts it needs are inflated (the workbook, its
 *    relationships, the shared strings, the styles and the sheets), each one checked against the size and the CRC-32 the
 *    directory declares, so a truncated or lying archive is refused.
 *  - Hard limits, against zip bombs and giant sheets: at most LIMITS.entries parts, LIMITS.inflatedBytes when inflated
 *    (the running total is enforced while inflating, whatever the headers say), LIMITS.columns columns, LIMITS.rows rows,
 *    LIMITS.sheets sheets, LIMITS.cells filled cells and LIMITS.textChars characters in a cell. A sheet over a limit is refused, never cut short.
 *  - The XML is never given to an XML parser: a DTD or an entity declaration is refused outright (so there is no external
 *    entity, and no XXE), and the parts are read with plain index scans that cannot backtrack (each search starts where the last one
 *    ended, and no pattern that can backtrack is run over a text a sender can make long: the work is the size of the file, never its square). Nothing is evaluated: the
 *    value of a formula cell is the CACHED value the workbook holds; the formula is never read.
 *  - Numbers are read as Excel shows them (15 significant digits: 0.30000000000000004 is 0.3) and written out as plain
 *    decimal text; a cell whose style is a date or time becomes an ISO text ("2019-04-05"), with the 1904 flag honoured.
 */

export const SHEET_LIMITS = {
  entries: 200,
  inflatedBytes: 50 * 1024 * 1024,
  columns: 60,
  rows: 50_000,
  sheets: 10,
  cells: 1_000_000,
  /** The most characters one cell holds: Excel's own limit. A workbook or a CSV with a longer text is refused, never cut short. */
  textChars: 32_767,
  /** A sheet's name is only a label: it is cut to this (Excel's own limit is 31). */
  nameChars: 100,
};

/** A reason the file cannot be read. `code` says which, `message` is plain words for the person who sent the file. */
export class SheetError extends Error {
  constructor(code, message) { super(message); this.name = 'SheetError'; this.code = code; }
}
const corrupt = (why = '') => new SheetError('corrupt', `This workbook is damaged${why ? ` (${why})` : ''} and cannot be read. Open it, save it again as .xlsx or .csv, and send that one. It can still be filed as a document.`);
const tooBig = (what) => new SheetError('too_big', `This workbook is too large to read (${what}). Save the sheet you need as a smaller .csv file and send that. It can still be filed as a document.`);
const locked = () => new SheetError('encrypted', 'This workbook is password-protected and cannot be read. Open it, remove the password, save it as .xlsx or .csv and send that one. It can still be filed as a document.');
const unsupported = (what) => new SheetError('unsupported', `This file cannot be read (${what}). Open it and save it as .xlsx or .csv to import it. It can still be filed as a document.`);

// ---------- The zip ----------

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Entry names that could climb out of a folder, or are not names at all: the whole archive is refused. */
const unsafeName = (n) => !n || n.includes('\0') || n.includes('\\') || n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..');

/**
 * The entries of a zip, from its central directory: [{ name, method, flags, crc, size, csize, offset }].
 * Throws a SheetError for a file that is not a readable zip, has too many parts, declares more than the inflated limit,
 * is password-protected, is split over several files, or names a part with a path that climbs out.
 */
export function listZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw corrupt('it is too short');
  const floor = Math.max(0, buf.length - 22 - 0xffff);
  let at = -1;
  for (let i = buf.length - 22; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) <= buf.length) { at = i; break; }
  }
  if (at < 0) throw corrupt('the end of the archive is missing');
  const disk = buf.readUInt16LE(at + 4);
  const total = buf.readUInt16LE(at + 10);
  const dirSize = buf.readUInt32LE(at + 12);
  const dirAt = buf.readUInt32LE(at + 16);
  if (disk !== 0 || buf.readUInt16LE(at + 6) !== 0) throw unsupported('an archive split over several files');
  if (total === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) throw unsupported('a zip64 archive');
  if (total > SHEET_LIMITS.entries) throw tooBig(`more than ${SHEET_LIMITS.entries} parts inside`);
  if (dirAt + dirSize > at) throw corrupt('the list of parts is cut short');
  const out = [];
  let p = dirAt;
  let declared = 0;
  for (let n = 0; n < total; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw corrupt('the list of parts is wrong');
    const flags = buf.readUInt16LE(p + 8);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    if (p + 46 + nameLen > buf.length) throw corrupt('the list of parts is cut short');
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);
    if (flags & 1) throw locked();
    if (unsafeName(name)) throw corrupt('a part has a name that is not allowed');
    const entry = { name, flags, method: buf.readUInt16LE(p + 10), crc: buf.readUInt32LE(p + 16), csize: buf.readUInt32LE(p + 20), size: buf.readUInt32LE(p + 24), offset: buf.readUInt32LE(p + 42) };
    if (entry.csize === 0xffffffff || entry.size === 0xffffffff) throw unsupported('a zip64 archive');
    declared += entry.size;
    if (declared > SHEET_LIMITS.inflatedBytes) throw tooBig(`more than ${SHEET_LIMITS.inflatedBytes / 1024 / 1024} MB when opened`);
    out.push(entry);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The bytes of one entry, inflated and checked (size, CRC-32), within what is left of the inflated budget. */
function inflate(buf, entry, budget) {
  const p = entry.offset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== 0x04034b50) throw corrupt('a part is missing');
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const end = start + entry.csize;
  if (end > buf.length) throw corrupt('the file is cut short');
  if (entry.size > budget.left) throw tooBig(`more than ${SHEET_LIMITS.inflatedBytes / 1024 / 1024} MB when opened`);
  const raw = buf.subarray(start, end);
  let out;
  if (entry.method === 0) {
    if (entry.csize !== entry.size) throw corrupt('a part has the wrong size');
    out = Buffer.from(raw);
  } else if (entry.method === 8) {
    try {
      // The most it may inflate to is what the directory declared: an entry that claims little and holds a lot is refused here.
      out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) });
    } catch (err) {
      if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) throw tooBig('a part is larger inside than it says');
      throw corrupt('a part cannot be opened');
    }
  } else throw unsupported('a way of packing that is not used by Excel');
  if (out.length !== entry.size) throw corrupt('a part has the wrong size');
  if (crc32(out) !== entry.crc) throw corrupt('a part fails its check');
  budget.left -= out.length;
  return out;
}

// ---------- The XML, read by scanning ----------

/** A DTD or an entity declaration is never accepted: no entity can be defined, so none can be external. */
function assertPlainXml(xml) {
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) throw corrupt('it holds a declaration that Excel never writes');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** &amp; &lt; &gt; &quot; &apos; and numeric references; and Excel's _x000D_ escapes. Unknown names stay as they are. */
function decode(text) {
  if (!text.includes('&') && !text.includes('_x')) return text;
  return text
    .replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (m, e) => {
      if (e[0] !== '#') return ENTITIES[e];
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
    })
    .replace(/_x([0-9a-fA-F]{4})_/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}
/** Control characters other than tab and line breaks carry nothing a person typed. */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const stripControl = (s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

/** The attributes of one tag's text (after the name): name → decoded value. Linear; a value ends at its own quote. */
function attrs(text) {
  const out = Object.create(null);
  let i = 0;
  const n = text.length;
  while (i < n) {
    const eq = text.indexOf('=', i);
    if (eq < 0) break;
    const name = text.slice(i, eq).trim();
    let q = eq + 1;
    while (q < n && (text[q] === ' ' || text[q] === '\n' || text[q] === '\r' || text[q] === '\t')) q += 1;
    const quote = text[q];
    if (quote !== '"' && quote !== "'") break;
    const close = text.indexOf(quote, q + 1);
    if (close < 0) break;
    if (name) out[name] = decode(text.slice(q + 1, close));
    i = close + 1;
  }
  return out;
}

/** Every `<name ...>` or `<name .../>` opening tag in xml, as { attrs, start, end (after '>'), selfClosed }. */
function* tagsNamed(xml, name, from = 0, to = xml.length) {
  const open = `<${name}`;
  let pos = from;
  for (;;) {
    const s = xml.indexOf(open, pos);
    if (s < 0 || s >= to) return;
    const c = xml.charCodeAt(s + open.length);
    // Not a longer name (<row vs <rowBreaks): the next character must end the name.
    if (!(c === 32 || c === 62 || c === 47 || c === 10 || c === 13 || c === 9)) { pos = s + open.length; continue; }
    const e = xml.indexOf('>', s);
    if (e < 0) throw corrupt('a tag is not closed');
    const selfClosed = xml.charCodeAt(e - 1) === 47;
    yield { attrs: attrs(xml.slice(s + open.length, selfClosed ? e - 1 : e)), start: s, end: e + 1, selfClosed };
    pos = e + 1;
  }
}

// A cell that is too long is the cell's fault, not the file's size: saving a smaller .csv would not help, shortening that cell does.
const tooLong = () => new SheetError('too_big', `A cell of this file holds more than ${SHEET_LIMITS.textChars.toLocaleString('en-IN')} characters, which is more than is read. Shorten the text in that cell, save the file again and send that one. It can still be filed as a document.`);

/** CDATA sections written out as escaped text, so that decode() reads them like the rest. A section never closed is left as it is. Linear. */
function unwrapCdata(raw) {
  let out = '';
  let pos = 0;
  for (;;) {
    const s = raw.indexOf('<![CDATA[', pos);
    if (s < 0) break;
    const e = raw.indexOf(']]>', s + 9);
    if (e < 0) break;
    out += raw.slice(pos, s) + raw.slice(s + 9, e).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    pos = e + 3;
  }
  return out + raw.slice(pos);
}

/**
 * The text of every `<t>` in a piece of XML, put together (a shared string may be in several runs; phonetic runs are left out).
 * Each search starts where the last text ended, so tags nested inside one another (`<t><t><t>`) are read once, not once per tag:
 * the work is the size of the XML, never its square.
 */
function textOf(xml) {
  let body = xml;
  if (body.includes('<rPh')) {
    let out = '';
    let pos = 0;
    for (;;) {
      const s = body.indexOf('<rPh', pos);
      if (s < 0) { out += body.slice(pos); break; }
      out += body.slice(pos, s);
      const e = body.indexOf('</rPh>', s);
      if (e < 0) break;
      pos = e + 6;
    }
    body = out;
  }
  let text = '';
  let pos = 0;
  for (;;) {
    const s = body.indexOf('<t', pos);
    if (s < 0) break;
    const c = body.charCodeAt(s + 2);
    // Not a longer name (<t vs <tableParts): the next character must end the name.
    if (!(c === 32 || c === 62 || c === 47 || c === 10 || c === 13 || c === 9)) { pos = s + 2; continue; }
    const e = body.indexOf('>', s);
    if (e < 0) throw corrupt('a tag is not closed');
    if (body.charCodeAt(e - 1) === 47) { pos = e + 1; continue; }
    const close = body.indexOf('</t>', e);
    if (close < 0) throw corrupt('a text is not closed');
    pos = close + 4;
    // No text of up to the limit is more than ten times as long as written (&#1114111; is the longest way to write a character).
    if (close - e > SHEET_LIMITS.textChars * 10) throw tooLong();
    let raw = body.slice(e + 1, close);
    if (raw.includes('<![CDATA[')) raw = unwrapCdata(raw);
    text += decode(raw);
    if (text.length > SHEET_LIMITS.textChars) throw tooLong();
  }
  return text;
}

function sharedStrings(xml) {
  assertPlainXml(xml);
  const out = [];
  let pos = 0;
  for (;;) {
    const s = xml.indexOf('<si', pos);
    if (s < 0) break;
    const c = xml.charCodeAt(s + 3);
    if (!(c === 62 || c === 32 || c === 47)) { pos = s + 3; continue; }
    const open = xml.indexOf('>', s);
    if (open < 0) throw corrupt('a shared text is not closed');
    if (xml.charCodeAt(open - 1) === 47) { out.push(''); pos = open + 1; continue; }
    const close = xml.indexOf('</si>', open);
    if (close < 0) throw corrupt('a shared text is not closed');
    out.push(stripControl(textOf(xml.slice(open + 1, close))));
    pos = close + 5;
    if (out.length > SHEET_LIMITS.cells) throw tooBig('too many different texts');
  }
  return out;
}

// ---------- Dates, numbers and styles ----------

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
/** Is this number format's code a date or a time (not "0.00", "#,##0" or "General")? */
function dateFormat(code) {
  // `[^\][]` (not `[^\]]`): a bracket never starts a second, overlapping look for its end, so a code of 100,000 "[" is read in one pass.
  const c = String(code).replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\][]*\]/g, '').replace(/_./g, '').replace(/\*./g, '');
  return /[ymdhs]/i.test(c) && !/^general$/i.test(c.trim());
}

/** The cell styles (cellXfs index → is a date) of styles.xml. */
function dateStyles(xml) {
  assertPlainXml(xml);
  const custom = new Map();
  for (const f of tagsNamed(xml, 'numFmt')) if (f.attrs.numFmtId !== undefined) custom.set(Number(f.attrs.numFmtId), f.attrs.formatCode || '');
  // Each format is judged once, however many styles use it (a styles part may hold a million).
  const judged = new Map();
  const isCustomDate = (id) => {
    if (!custom.has(id)) return false;
    if (!judged.has(id)) judged.set(id, dateFormat(custom.get(id)));
    return judged.get(id);
  };
  const from = xml.indexOf('<cellXfs');
  const to = from < 0 ? -1 : xml.indexOf('</cellXfs>', from);
  const styles = [];
  if (from >= 0 && to > from) {
    for (const x of tagsNamed(xml, 'xf', from, to)) {
      const id = Number(x.attrs.numFmtId || 0);
      styles.push(BUILTIN_DATE_FORMATS.has(id) || isCustomDate(id));
    }
  }
  return styles;
}

const pad = (n) => String(n).padStart(2, '0');
/** A serial (days since the workbook's origin, a fraction of a day for the time) as "YYYY-MM-DD", "YYYY-MM-DD HH:MM:SS" or "HH:MM:SS". */
export function serialText(serial, date1904) {
  if (!Number.isFinite(serial) || serial < 0 || serial >= 2958466) return null;
  let days = Math.floor(serial);
  let secs = Math.round((serial - days) * 86400);
  if (secs >= 86400) { secs -= 86400; days += 1; }
  const time = `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
  if (days === 0 && !date1904) return secs ? time : '';
  if (!date1904 && days === 60) return null; // the day that never was
  const origin = date1904 ? Date.UTC(1904, 0, 1) : days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const d = new Date(origin + days * 86400000);
  const ymd = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return secs ? `${ymd} ${time}` : ymd;
}

/** The longest text that can still be a number a workbook wrote (Excel writes 17 digits, a point, a sign and an exponent). */
const NUMBER_CHARS = 40;

/** A number as text the way Excel shows it (15 significant digits), written out in full (no exponent). */
export function plainNumber(text) {
  const t = String(text).trim();
  // A longer text is no number: it is kept as it is. (The length check also keeps the pattern from ever working on a long text.)
  if (t.length > NUMBER_CHARS || !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(t)) return t;
  const n = Number(t);
  if (!Number.isFinite(n)) return t;
  const r = Number(n.toPrecision(15));
  if (r === 0) return '0';
  const abs = Math.abs(r);
  let s;
  if (abs >= 1e21) s = BigInt(r).toString();
  else if (abs < 1e-6) s = r.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
  else s = String(r);
  if (/e/i.test(s)) s = Number(s).toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

// ---------- Sheets ----------

/** A1 → column number (A = 1). 0 when it is not a cell reference. */
function columnOf(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i += 1) {
    const c = ref.charCodeAt(i);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
    if (n > 100_000) return n;
  }
  return n;
}

/**
 * The rows of one worksheet's XML. `peek`: stop after that many filled rows (the sheet list only needs the top).
 * Returns { rows: string[][], rowNumbers, rowCount, columnCount, more } where rowCount counts the rows that have something in them.
 */
function readSheet(xml, { strings, styles, date1904, peek = Infinity }) {
  assertPlainXml(xml);
  const rows = [];
  const rowNumbers = [];
  let columns = 0;
  let cells = 0;
  let rowCount = 0;
  let seq = 0;
  let pos = 0;
  let more = false;
  for (;;) {
    const s = xml.indexOf('<row', pos);
    if (s < 0) break;
    const c = xml.charCodeAt(s + 4);
    if (!(c === 32 || c === 62 || c === 47 || c === 10 || c === 13 || c === 9)) { pos = s + 4; continue; }
    const e = xml.indexOf('>', s);
    if (e < 0) throw corrupt('a row is not closed');
    const selfClosed = xml.charCodeAt(e - 1) === 47;
    if (rows.length >= peek) {
      more = true;
      if (selfClosed) { pos = e + 1; continue; }
      const skip = xml.indexOf('</row>', e);
      if (skip < 0) throw corrupt('a row is not closed');
      // Not read any further: a row counts when it holds a value (or an inline text).
      const inside = xml.slice(e + 1, skip);
      if (inside.includes('<v') || inside.includes('<is')) rowCount += 1;
      pos = skip + 6;
      continue;
    }
    const a = attrs(xml.slice(s + 4, selfClosed ? e - 1 : e));
    seq = a.r && /^\d+$/.test(a.r) ? Number(a.r) : seq + 1;
    if (seq > SHEET_LIMITS.rows) throw tooBig(`more than ${SHEET_LIMITS.rows.toLocaleString('en-IN')} rows`);
    let end = e + 1;
    if (!selfClosed) {
      const close = xml.indexOf('</row>', e);
      if (close < 0) throw corrupt('a row is not closed');
      // The row alone is handed on: every search for a cell stays inside it (a row with no cell must not look through the rest of the sheet).
      const cellsOfRow = readCells(xml.slice(e + 1, close), { strings, styles, date1904 });
      end = close + 6;
      if (cellsOfRow.length) {
        columns = Math.max(columns, cellsOfRow.length);
        if (columns > SHEET_LIMITS.columns) throw tooBig(`more than ${SHEET_LIMITS.columns} columns`);
        cells += cellsOfRow.filter((v) => v !== '').length;
        if (cells > SHEET_LIMITS.cells) throw tooBig('too many filled cells');
        if (cellsOfRow.some((v) => v !== '')) { rows.push(cellsOfRow); rowNumbers.push(seq); rowCount += 1; }
      }
    }
    pos = end;
  }
  return { rows, rowNumbers, rowCount, columnCount: columns, more };
}

/** The cells of one row (its XML between the row's tags) as a dense list of text, trailing empty cells dropped. */
function readCells(xml, { strings, styles, date1904 }) {
  const out = [];
  let next = 1;
  let pos = 0;
  for (;;) {
    const s = xml.indexOf('<c', pos);
    if (s < 0) break;
    const ch = xml.charCodeAt(s + 2);
    if (!(ch === 32 || ch === 62 || ch === 47 || ch === 10 || ch === 13 || ch === 9)) { pos = s + 2; continue; }
    const e = xml.indexOf('>', s);
    if (e < 0) throw corrupt('a cell is not closed');
    const selfClosed = xml.charCodeAt(e - 1) === 47;
    const a = attrs(xml.slice(s + 2, selfClosed ? e - 1 : e));
    let col = a.r ? columnOf(a.r) : next;
    if (col < 1) col = next;
    if (col > SHEET_LIMITS.columns) {
      // An empty cell out there is nothing; a filled one is a sheet with too many columns.
      if (selfClosed) { pos = e + 1; next = col + 1; continue; }
    }
    next = col + 1;
    let value = '';
    let end = e + 1;
    if (!selfClosed) {
      const close = xml.indexOf('</c>', e);
      if (close < 0) throw corrupt('a cell is not closed');
      const body = xml.slice(e + 1, close);
      value = cellValue(body, a, { strings, styles, date1904 });
      end = close + 4;
    }
    if (value !== '') {
      if (col > SHEET_LIMITS.columns) throw tooBig(`more than ${SHEET_LIMITS.columns} columns`);
      while (out.length < col - 1) out.push('');
      out[col - 1] = value;
    }
    pos = end;
  }
  return out;
}

function between(body, open, close) {
  const s = body.indexOf(open);
  if (s < 0) return null;
  const e = body.indexOf('>', s);
  if (e < 0) return null;
  if (body.charCodeAt(e - 1) === 47) return '';
  const c = body.indexOf(close, e);
  return c < 0 ? null : body.slice(e + 1, c);
}

/** The shown value of one cell: the cached value of a formula, never the formula. */
function cellValue(body, a, { strings, styles, date1904 }) {
  const type = a.t || 'n';
  if (type === 'inlineStr') {
    const is = between(body, '<is', '</is>');
    return is == null ? '' : stripControl(textOf(is));
  }
  const raw = between(body, '<v', '</v>');
  if (raw == null || raw === '') return '';
  if (raw.length > SHEET_LIMITS.textChars * 10) throw tooLong(); // see textOf: no text of up to the limit is written longer than this
  const decoded = decode(raw);
  if (decoded.length > SHEET_LIMITS.textChars) throw tooLong();
  const v = decoded.trim();
  if (type === 's') {
    const i = /^\d+$/.test(v) ? Number(v) : -1;
    return i >= 0 && i < strings.length ? strings[i] : '';
  }
  if (type === 'str' || type === 'd') return stripControl(decoded);
  if (type === 'b') return v === '1' ? 'TRUE' : 'FALSE';
  if (type === 'e') return stripControl(v);
  // A number; a date or time when its style says so.
  if (a.s !== undefined && styles[Number(a.s)]) {
    const n = Number(v);
    const t = Number.isFinite(n) ? serialText(n, date1904) : null;
    if (t !== null) return t;
  }
  return plainNumber(v);
}

/** The target of a workbook relationship, as the name of a part in the zip. */
function partName(target) {
  const t = String(target).replace(/^\/+/, '');
  return /^(xl\/)/.test(t) ? t : `xl/${t}`;
}

/**
 * Reads a workbook. `peek`: only the first rows of each sheet (and the count of the rest).
 * `only`: the index of the one sheet to read (the others are listed by name and not opened).
 * Returns { date1904, sheets: [{ index, name, hidden, rows, rowNumbers, rowCount, columnCount, more, read }] }.
 * Throws SheetError (see the top of this file).
 */
export function readWorkbook(buf, { peek = Infinity, only = null } = {}) {
  const entries = listZip(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const budget = { left: SHEET_LIMITS.inflatedBytes };
  const text = (name, required = false) => {
    const e = byName.get(name);
    if (!e) {
      if (required) throw new SheetError('not_workbook', 'This is not an Excel workbook (.xlsx). Open it and save it as .xlsx or .csv to import it. It can still be filed as a document.');
      return null;
    }
    return inflate(buf, e, budget).toString('utf8');
  };
  const workbook = text('xl/workbook.xml', true);
  assertPlainXml(workbook);
  const rels = text('xl/_rels/workbook.xml.rels');
  if (rels) assertPlainXml(rels);
  const date1904 = [...tagsNamed(workbook, 'workbookPr')].some((t) => /^(1|true)$/i.test(t.attrs.date1904 || ''));
  const targets = new Map();
  if (rels) for (const r of tagsNamed(rels, 'Relationship')) if (/\/worksheet$/.test(r.attrs.Type || '') && r.attrs.Id && r.attrs.Target) targets.set(r.attrs.Id, partName(r.attrs.Target));
  const listed = [];
  for (const s of tagsNamed(workbook, 'sheet')) {
    const id = s.attrs['r:id'];
    if (id && targets.has(id)) listed.push({ name: stripControl(s.attrs.name || `Sheet ${listed.length + 1}`).slice(0, SHEET_LIMITS.nameChars), hidden: Boolean(s.attrs.state && s.attrs.state !== 'visible'), part: targets.get(id) });
  }
  if (!listed.length) throw new SheetError('empty', 'This workbook has no sheets to read.');
  if (listed.length > SHEET_LIMITS.sheets) throw tooBig(`more than ${SHEET_LIMITS.sheets} sheets`);
  const wanted = listed.map((s, index) => ({ ...s, index })).filter((s) => only === null || s.index === only);
  if (only !== null && !wanted.length) throw new SheetError('no_sheet', 'That sheet is not in this workbook.');
  const sst = text('xl/sharedStrings.xml');
  const styleXml = text('xl/styles.xml');
  const ctx = { strings: sst ? sharedStrings(sst) : [], styles: styleXml ? dateStyles(styleXml) : [], date1904, peek };
  const sheets = listed.map((s, index) => ({ index, name: s.name, hidden: s.hidden, rows: [], rowNumbers: [], rowCount: 0, columnCount: 0, more: false, read: false }));
  for (const w of wanted) {
    const xml = text(w.part);
    if (xml === null) throw corrupt(`the sheet "${w.name}" is missing`);
    Object.assign(sheets[w.index], readSheet(xml, ctx), { read: true });
  }
  return { date1904, sheets };
}

/** Is this the central directory of a workbook (it holds xl/workbook.xml)? Reads the names only; nothing is inflated. */
export const isWorkbook = (buf) => listZip(buf).some((e) => e.name === 'xl/workbook.xml');

// ---------- CSV ----------

/** Text of a CSV file: UTF-8 (with or without a BOM), UTF-16 with a BOM, or else Windows-1252 (what Excel's plain "CSV" writes). */
export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/** The separator a CSV's first lines use: the one of , ; tab | that appears most often outside quotes (a comma if none). */
function separatorOf(text) {
  const head = text.slice(0, 4000).split(/\r\n|\n|\r/).slice(0, 5);
  const score = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  for (const line of head) {
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (!q && ch in score) score[ch] += 1;
    }
  }
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return best[1] ? best[0] : ',';
}

/**
 * CSV text → the same shape as a worksheet: one sheet called "CSV" (rows without anything in them are left out; rowNumbers
 * are the record numbers of the file, blank ones counted). The delimiter is found from the top of the file.
 */
export function readCsv(buf, { peek = Infinity } = {}) {
  const text = decodeText(buf);
  const sep = separatorOf(text);
  const rows = [];
  const rowNumbers = [];
  let row = [];
  let field = '';
  let quoted = false;
  let record = 0;
  let total = 0;
  let columns = 0;
  // A field is put in its row once it ends; one longer than a cell can be is refused (nothing in a sheet is cut short).
  const put = () => {
    if (field.length > SHEET_LIMITS.textChars) throw tooLong();
    row.push(field);
    field = '';
  };
  const endRecord = () => {
    put();
    record += 1;
    const filled = row.some((x) => x.trim() !== '');
    if (filled) {
      total += 1;
      while (row.length && row[row.length - 1].trim() === '') row.pop();
      if (record > SHEET_LIMITS.rows) throw tooBig(`more than ${SHEET_LIMITS.rows.toLocaleString('en-IN')} rows`);
      columns = Math.max(columns, row.length);
      if (columns > SHEET_LIMITS.columns) throw tooBig(`more than ${SHEET_LIMITS.columns} columns`);
      if (rows.length < peek) { rows.push(row.map((x) => stripControl(x.trim()))); rowNumbers.push(record); }
    }
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) put();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
    } else field += c;
  }
  if (field !== '' || row.length) endRecord();
  return { date1904: false, sheets: [{ index: 0, name: 'CSV', hidden: false, rows, rowNumbers, rowCount: total, columnCount: columns, more: rows.length < total, read: true }] };
}

/** Quote one cell for CSV text. */
const cell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Rows of text → CSV text (what the billing import engine reads). */
export const toCsvText = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n');

/**
 * The rows of a sheet after its header row: { headers, body, bodyRowNumbers }. `headerRow`: the sheet's own row number of the
 * headings, or null for the first filled row. Rows above it are dropped; rows that are filled but short are padded.
 */
export function splitSheet(sheet, headerRow = null) {
  const at = headerRow == null ? 0 : sheet.rowNumbers.findIndex((n) => n === headerRow);
  if (at < 0 || !sheet.rows.length) return { headers: [], body: [], bodyRowNumbers: [], headerRow: null };
  const width = sheet.columnCount;
  const pad2 = (r) => Array.from({ length: width }, (_v, i) => r[i] ?? '');
  return { headers: pad2(sheet.rows[at]), body: sheet.rows.slice(at + 1).map(pad2), bodyRowNumbers: sheet.rowNumbers.slice(at + 1), headerRow: sheet.rowNumbers[at] };
}
