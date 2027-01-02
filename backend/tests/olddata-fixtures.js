import zlib from 'node:zlib';
import { crc32 } from '../src/modules/olddata/xlsx.js';

/**
 * Files for the Old Data tests, made here (no binary fixtures in the repository): a small zip writer and a real .xlsx builder,
 * and the magic bytes of the other formats the upload must recognise.
 */

/** Zip bytes. entries: [{ name, data (Buffer | string), method: 'deflate' | 'store' }]. `lie`: a size to write in the directory instead of the real one. */
export function makeZip(entries, { lie = null } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    const deflate = (e.method || 'deflate') === 'deflate';
    const body = deflate ? zlib.deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const declared = lie ?? raw.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(deflate ? 8 : 0, 10);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(declared, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += local.length + name.length + body.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i) => {
  let n = i + 1;
  let s = '';
  while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); }
  return s;
};

/**
 * A real workbook. sheets: [{ name, hidden, rows: [[cell, ...], ...] }]. A cell is a string (a shared string), { inline: 'text' }, a number,
 * { date: 43561 } (a serial day number in a date-styled cell), { formula: 'A1+B1', value: 3 } (cached value), { bool: true }, or null/'' (nothing).
 * `date1904`: the 1904 date system. `extra`: more parts to put in the zip (for the bad-archive tests).
 */
export function makeXlsx({ sheets, date1904 = false, extra = [] }) {
  const strings = [];
  const sst = (s) => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const sheetXml = (sh) => {
    const rows = sh.rows.map((cells, r) => {
      const cs = cells.map((c, i) => {
        if (c === null || c === undefined || c === '') return '';
        const ref = `${colName(i)}${r + 1}`;
        if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`;
        if (typeof c === 'string') return `<c r="${ref}" t="s"><v>${sst(c)}</v></c>`;
        if (c.inline !== undefined) return `<c r="${ref}" t="inlineStr"><is><t>${esc(c.inline)}</t></is></c>`;
        if (c.date !== undefined) return `<c r="${ref}" s="1"><v>${c.date}</v></c>`;
        if (c.bool !== undefined) return `<c r="${ref}" t="b"><v>${c.bool ? 1 : 0}</v></c>`;
        if (c.formula !== undefined) return typeof c.value === 'string'
          ? `<c r="${ref}" t="str"><f>${esc(c.formula)}</f><v>${esc(c.value)}</v></c>`
          : `<c r="${ref}"><f>${esc(c.formula)}</f><v>${c.value}</v></c>`;
        throw new Error('unknown cell');
      }).join('');
      return `<row r="${r + 1}">${cs}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  };
  const sheetParts = sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) }));
  const sstXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`;
  const styles = '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>';
  return makeZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>' },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/sharedStrings.xml', data: sstXml },
    { name: 'xl/styles.xml', data: styles },
    ...sheetParts,
    ...extra,
  ]);
}

/** One sheet of rows as an .xlsx. */
export const sheetFile = (rows, name = 'Sheet1') => makeXlsx({ sheets: [{ name, rows }] });

/** The first bytes of other kinds of file, followed by filler, for the format checks. */
export const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 0x20), Buffer.from('\n%%EOF\n')]);
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
export const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32, 3)]);
export const CSV = (text) => Buffer.from(text, 'utf8');
/** A Windows program: the MZ header and a PE signature where it points. */
export function exeFile() {
  const b = Buffer.alloc(256);
  b.write('MZ', 0);
  b.writeUInt32LE(128, 0x3c);
  b.write('PE\0\0', 128, 'latin1');
  return b;
}
export const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
export const HTML = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');
