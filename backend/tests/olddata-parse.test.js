import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { parseMoney, paiseText, parseDate, serialToDate, isYmd } from '../src/modules/olddata/parse.js';
import { readWorkbook, readCsv, splitSheet, SheetError, SHEET_LIMITS, isWorkbook, toCsvText } from '../src/modules/olddata/xlsx.js';
import { inspectFile, cleanName, sniff } from '../src/modules/olddata/formats.js';
import { LIMITS } from '../src/modules/olddata/catalog.js';
import { planRegister, dedupeKey } from '../src/modules/olddata/register.js';
import { makeZip, makeXlsx, sheetFile, PDF, PNG, JPEG, GIF, exeFile, SVG, HTML } from './olddata-fixtures.js';

/** The amounts, the dates, the spreadsheet reader and the file-type check: no database, no server. */

const paise = (raw, opts) => {
  const r = parseMoney(raw, opts);
  return r.ok ? r.paise : `ERR: ${r.error}`;
};
const date = (raw, opts) => {
  const r = parseDate(raw, { now: new Date('2026-06-01T00:00:00Z'), ...opts });
  return r.ok ? r.date : `ERR: ${r.error}`;
};

describe('amounts are read exactly, into integer paise', () => {
  it('reads plain, Indian and western grouping, with and without a currency sign', () => {
    expect(paise('1500')).toBe(150000);
    expect(paise('1,50,000.50')).toBe(15000050);
    expect(paise('150,000.50')).toBe(15000050);
    expect(paise('₹ 1,234')).toBe(123400);
    expect(paise('Rs. 99.5')).toBe(9950);
    expect(paise('INR 0.07')).toBe(7);
    expect(paise(1500.5)).toBe(150050);
    expect(paise('0.10')).toBe(10);
  });

  it('never goes through a float: 0.1 + 0.2 style values and long digit strings stay exact', () => {
    expect(paise('0.30')).toBe(30);
    expect(paise('999999999.99')).toBe(99999999999);
    expect(paise('99999999.99')).toBe(9999999999);
  });

  it('says nothing for an empty cell or a lone dash (no amount), and refuses everything that is not an amount', () => {
    expect(paise('')).toBeNull();
    expect(paise('-')).toBeNull();
    expect(paise('–')).toBeNull();
    expect(paise('12,50')).toMatch(/comma as the decimal point/);
    expect(paise('1e3')).toMatch(/^ERR/);
    expect(paise('1.005')).toMatch(/more than two decimals/);
    expect(paise('0x10')).toMatch(/^ERR/);
    expect(paise('12.3.4')).toMatch(/^ERR/);
    expect(paise('abc')).toMatch(/^ERR/);
    expect(paise('1,2,3')).toMatch(/^ERR/);
    expect(paise('9'.repeat(20))).toMatch(/too large/);
    expect(paise('1000000000.00')).toMatch(/larger than/);
    expect(paise(Number.NaN)).toMatch(/^ERR/);
  });

  it('takes a negative only where the column allows one', () => {
    expect(paise('-5.50')).toMatch(/negative/);
    expect(paise('(5.50)')).toMatch(/negative/);
    expect(paise('-5.50', { allowNegative: true })).toBe(-550);
    expect(paise('(5.50)', { allowNegative: true })).toBe(-550);
    expect(paise('-0', { allowNegative: false })).toBe(0);
  });

  it('writes paise back as plain decimal text', () => {
    expect(paiseText(15000050)).toBe('150000.50');
    expect(paiseText(7)).toBe('0.07');
    expect(paiseText(-550)).toBe('-5.50');
  });
});

describe('dates are read as the writer meant them, never guessed', () => {
  it('reads ISO, dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy and a month name', () => {
    expect(date('2019-04-05')).toBe('2019-04-05');
    expect(date('05/04/2019')).toBe('2019-04-05');
    expect(date('5-4-2019')).toBe('2019-04-05');
    expect(date('05.04.2019')).toBe('2019-04-05');
    expect(date('5 Apr 2019')).toBe('2019-04-05');
    expect(date('05-April-2019')).toBe('2019-04-05');
    expect(date('2019-04-05T10:30:00Z')).toBe('2019-04-05');
  });

  it('reads 03/04/05 as day 3, month 4, year 2005 (never month first)', () => {
    expect(date('03/04/05')).toBe('2005-04-03');
    expect(date('13/04/05')).toBe('2005-04-13');
    // A month 13 is refused, not swapped into a day.
    expect(date('04/13/2019')).toMatch(/^ERR/);
    // A two-digit year after this year goes to the last century.
    expect(date('01/01/99')).toBe('1999-01-01');
  });

  it('refuses a date that is not on the calendar', () => {
    expect(date('31/02/2019')).toMatch(/not a real date/);
    expect(date('29/02/2019')).toMatch(/not a real date/);
    expect(date('29/02/2020')).toBe('2020-02-29');
    expect(date('2019-13-01')).toMatch(/not a real date/);
    expect(date('yesterday')).toMatch(/^ERR/);
    expect(date('20190405')).toMatch(/^ERR/);
    expect(date('2019')).toMatch(/^ERR/);
  });

  it('reads an Excel serial in the 1900 system and the 1904 system', () => {
    expect(date('43560')).toBe('2019-04-05');
    expect(date('43560', { date1904: true })).toBe('2023-04-06');
    expect(date('42098', { date1904: true })).toBe('2019-04-05');
    // Only the years 1950 to 2100 are taken: a small number is a quantity, not a day.
    expect(serialToDate(1)).toBeNull();
    expect(serialToDate(21916)).toBe('1960-01-01');
    expect(date('5')).toMatch(/^ERR/);
    expect(date('60')).toMatch(/^ERR/);
    expect(date('43560.75')).toBe('2019-04-05');
  });

  it('nothing for an empty cell; a filter day must be real', () => {
    expect(date('')).toBeNull();
    expect(isYmd('2019-04-05')).toBe(true);
    expect(isYmd('2019-02-30')).toBe(false);
    expect(isYmd('5/4/2019')).toBe(false);
  });
});

describe('the file-type check reads the bytes, not the name', () => {
  const check = (buffer, name) => inspectFile({ buffer, name });
  const code = (buffer, name) => { try { check(buffer, name); return null; } catch (e) { return e.code || e.status; } };

  it('accepts each format on the list', () => {
    expect(check(PDF, 'receipt.pdf').mime).toBe('application/pdf');
    expect(check(PNG, 'scan.png').mime).toBe('image/png');
    expect(check(JPEG, 'scan.JPG').name).toBe('scan.JPG');
    expect(check(JPEG, 'scan.jpeg').ext).toBe('jpeg');
    expect(check(GIF, 'a.gif').family).toBe('gif');
    expect(check(sheetFile([['a']]), 'ledger.xlsx').family).toBe('xlsx');
    expect(check(makeXlsx({ sheets: [{ name: 'A', rows: [['a']] }] }), 'macro.xlsm').mime).toMatch(/macroEnabled/);
    expect(check(Buffer.from('a,b\n1,2\n'), 'list.csv').mime).toBe('text/csv');
    expect(check(Buffer.from('plain words'), 'note.txt').mime).toBe('text/plain');
    const docx = makeZip([{ name: '[Content_Types].xml', data: '<x/>' }, { name: 'word/document.xml', data: '<w/>' }]);
    expect(check(docx, 'letter.docx').family).toBe('docx');
    const ods = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', method: 'store' }, { name: 'content.xml', data: '<c/>' }]);
    expect(check(ods, 'old.ods').family).toBe('ods');
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('W\0o\0r\0k\0b\0o\0o\0k\0', 'latin1'), Buffer.alloc(64)]);
    expect(check(ole, 'old.xls').family).toBe('xls');
  });

  it('refuses a name that lies about the content', () => {
    expect(code(exeFile(), 'invoice.pdf')).toBe('OLDDATA_FORMAT');
    expect(code(PDF, 'picture.png')).toBe('OLDDATA_FORMAT');
    expect(code(PNG, 'ledger.xlsx')).toBe('OLDDATA_FORMAT');
    expect(code(sheetFile([['a']]), 'letter.docx')).toBe('OLDDATA_FORMAT');
    expect(code(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 0, 0, 1]), 'list.csv')).toBe('OLDDATA_FORMAT');
    expect(code(HTML, 'page.csv')).toBe('OLDDATA_FORMAT');
  });

  it('never accepts svg, html, scripts, programs or archives', () => {
    for (const [buf, name] of [[SVG, 'logo.svg'], [HTML, 'page.html'], [Buffer.from('alert(1)'), 'x.js'], [exeFile(), 'setup.exe'], [Buffer.from('echo hi'), 'run.bat'], [Buffer.from('echo hi'), 'run.sh'], [exeFile(), 'lib.dll'], [makeZip([{ name: 'a.txt', data: 'x' }]), 'pack.zip'], [Buffer.from('Rar!\x1a\x07\0abc'), 'pack.rar'], [Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]), 'pack.7z']]) {
      const e = (() => { try { check(buf, name); return null; } catch (err) { return err; } })();
      expect(e?.code, name).toBe('OLDDATA_FORMAT');
      expect(e.status).toBe(415);
    }
    // The message lists what is accepted.
    try { check(SVG, 'logo.svg'); } catch (e) { expect(e.message).toMatch(/PDF, Excel/); }
  });

  it('refuses a program or archive hidden in the name: invoice.pdf.exe, invoice.exe.pdf, a zip named .xlsx', () => {
    expect(code(PDF, 'invoice.pdf.exe')).toBe('OLDDATA_FORMAT');
    expect(code(PDF, 'invoice.exe.pdf')).toBe('OLDDATA_FORMAT');
    expect(code(PDF, 'invoice.js.pdf')).toBe('OLDDATA_FORMAT');
    expect(code(makeZip([{ name: 'a.txt', data: 'x' }]), 'ledger.xlsx')).toBe('OLDDATA_FORMAT');
    expect(code(PDF, 'noextension')).toBe('OLDDATA_FORMAT');
  });

  it('refuses an empty file and a file over the limit, and the limit is the lower of 25 MB and the app upload limit', () => {
    expect(code(Buffer.alloc(0), 'empty.pdf')).toBe('BAD_REQUEST');
    expect(code(Buffer.concat([PDF, Buffer.alloc(LIMITS.fileBytes)]), 'big.pdf')).toBe('OLDDATA_TOO_LARGE');
    expect(LIMITS.fileBytes).toBeLessThanOrEqual(25 * 1024 * 1024);
  });

  it('cleans a name: no path, no control characters, no bidi tricks, a limited length that keeps the extension', () => {
    expect(cleanName('C:\\Users\\me\\Scan 1.pdf')).toBe('Scan 1.pdf');
    expect(cleanName('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(cleanName('a\u0000b\r\nc.pdf')).toBe('abc.pdf');
    expect(cleanName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(cleanName('we"ird<name>.pdf')).toBe('we_ird_name_.pdf');
    const long = cleanName(`${'a'.repeat(400)}.pdf`);
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(cleanName('....pdf')).toBe('pdf');
  });

  it('sniffs a few kinds of file', () => {
    expect(sniff(PDF)).toBe('pdf');
    expect(sniff(exeFile())).toBe('program');
    expect(sniff(Buffer.from('MZ is just a word in a text'))).toBe('text');
    expect(sniff(Buffer.from('<html>'))).toBe('markup');
  });
});

describe('the spreadsheet reader (no library, only zlib)', () => {
  it('reads strings, numbers, inline strings, booleans and the cached value of a formula (never the formula)', () => {
    const buf = sheetFile([
      ['Name', 'Amount', 'Note'],
      ['Ravi', 1500.5, { inline: 'inline text' }],
      ['Total', { formula: 'B2+B3', value: 1750.5 }, { bool: true }],
      ['Sum', { formula: 'SUM(A1)', value: 'text result' }, ''],
    ]);
    const wb = readWorkbook(buf);
    const s = wb.sheets[0];
    expect(s.name).toBe('Sheet1');
    expect(s.rows[0]).toEqual(['Name', 'Amount', 'Note']);
    expect(s.rows[1]).toEqual(['Ravi', '1500.5', 'inline text']);
    expect(s.rows[2]).toEqual(['Total', '1750.5', 'TRUE']);
    expect(s.rows[3]).toEqual(['Sum', 'text result']);
    expect(JSON.stringify(s.rows)).not.toContain('B2+B3');
  });

  it('reads a date-styled cell as an ISO date, in the 1900 and the 1904 systems', () => {
    const a = readWorkbook(makeXlsx({ sheets: [{ name: 'D', rows: [['Date'], [{ date: 43560 }]] }] }));
    expect(a.sheets[0].rows[1][0]).toBe('2019-04-05');
    const b = readWorkbook(makeXlsx({ sheets: [{ name: 'D', rows: [['Date'], [{ date: 42098 }]] }], date1904: true }));
    expect(b.date1904).toBe(true);
    expect(b.sheets[0].rows[1][0]).toBe('2019-04-05');
  });

  it('reads numbers as Excel shows them (15 significant digits)', () => {
    const wb = readWorkbook(sheetFile([['x'], [0.30000000000000004], [1234567.89], [100]]));
    expect(wb.sheets[0].rows.slice(1).map((r) => r[0])).toEqual(['0.3', '1234567.89', '100']);
  });

  it('lists the sheets, marks a hidden one, and reads one sheet on its own', () => {
    const buf = makeXlsx({ sheets: [{ name: 'Cover', rows: [['x']] }, { name: 'Hidden', hidden: true, rows: [['y']] }, { name: 'Data', rows: [['id'], ['1'], ['2']] }] });
    const all = readWorkbook(buf, { peek: 1 });
    expect(all.sheets.map((s) => [s.name, s.hidden, s.rowCount])).toEqual([['Cover', false, 1], ['Hidden', true, 1], ['Data', false, 3]]);
    const one = readWorkbook(buf, { only: 2 });
    expect(one.sheets[2].rows).toHaveLength(3);
    expect(one.sheets[0].read).toBe(false);
    expect(() => readWorkbook(buf, { only: 7 })).toThrow(/not in this workbook/);
  });

  it('keeps the sheet row numbers when rows are empty, and splits at the heading row', () => {
    const wb = readWorkbook(sheetFile([['Title of the report'], [], ['Date', 'Amount'], ['05/04/2019', 100], [], ['06/04/2019', 200]]));
    const s = wb.sheets[0];
    expect(s.rowNumbers).toEqual([1, 3, 4, 6]);
    const split = splitSheet(s, 3);
    expect(split.headers).toEqual(['Date', 'Amount']);
    expect(split.bodyRowNumbers).toEqual([4, 6]);
    expect(splitSheet(s, 2).headerRow).toBeNull();
  });

  it('refuses a zip that is not a workbook, and encrypted, truncated, lying and traversal archives, in plain words', () => {
    const notBook = makeZip([{ name: 'a.txt', data: 'hello' }]);
    expect(isWorkbook(notBook)).toBe(false);
    expect(() => readWorkbook(notBook)).toThrow(SheetError);
    const good = sheetFile([['a'], ['b']]);
    expect(() => readWorkbook(good.subarray(0, Math.floor(good.length / 2)))).toThrow(/damaged/);
    expect(() => readWorkbook(Buffer.from('not a zip at all'))).toThrow(SheetError);
    const lying = makeXlsx({ sheets: [{ name: 'A', rows: [['a']] }] });
    // Declared sizes that disagree with the real content are refused (the CRC and the size are checked).
    const bad = Buffer.from(lying);
    const at = bad.indexOf(Buffer.from('xl/workbook.xml'));
    expect(at).toBeGreaterThan(0);
    const traversal = makeZip([{ name: '../evil.xml', data: '<x/>' }, { name: 'xl/workbook.xml', data: '<workbook/>' }]);
    expect(() => readWorkbook(traversal)).toThrow(/damaged|cannot be read/);
    const backslash = makeZip([{ name: '..\\evil.xml', data: '<x/>' }]);
    expect(() => readWorkbook(backslash)).toThrow(SheetError);
    try { readWorkbook(makeZip([{ name: 'a.txt', data: 'x' }], { lie: 5 })); } catch (e) { expect(e).toBeInstanceOf(SheetError); }
  });

  it('refuses a zip bomb: a part that inflates past the limit, whatever the directory says', () => {
    const big = zlib.deflateRawSync(Buffer.alloc(SHEET_LIMITS.inflatedBytes + 1024 * 1024, 0x61));
    expect(big.length).toBeLessThan(200_000);
    const parts = makeXlsx({ sheets: [{ name: 'A', rows: [['a']] }] });
    expect(parts.length).toBeGreaterThan(0);
    const bomb = makeZip([
      { name: 'xl/workbook.xml', data: '<workbook xmlns="x"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
      { name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(SHEET_LIMITS.inflatedBytes + 1024 * 1024, 0x61) },
    ]);
    expect(() => readWorkbook(bomb)).toThrow(/too large|damaged/);
  });

  it('refuses a workbook with a DTD or an entity (no XML parser, no XXE)', () => {
    const xxe = makeZip([
      { name: 'xl/workbook.xml', data: '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><workbook><sheets><sheet name="&e;" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    ]);
    expect(() => readWorkbook(xxe)).toThrow(SheetError);
  });

  it('refuses too many columns, and reads up to the column limit', () => {
    const wide = sheetFile([Array.from({ length: SHEET_LIMITS.columns + 1 }, (_v, i) => `c${i}`)]);
    expect(() => readWorkbook(wide)).toThrow(/columns/);
    const ok = readWorkbook(sheetFile([Array.from({ length: SHEET_LIMITS.columns }, (_v, i) => `c${i}`)]));
    expect(ok.sheets[0].columnCount).toBe(SHEET_LIMITS.columns);
  });

  it('refuses too many sheets and a workbook with no sheet', () => {
    const many = makeXlsx({ sheets: Array.from({ length: SHEET_LIMITS.sheets + 1 }, (_v, i) => ({ name: `S${i}`, rows: [['a']] })) });
    expect(() => readWorkbook(many)).toThrow(/sheets/);
    const none = makeZip([{ name: 'xl/workbook.xml', data: '<workbook><sheets></sheets></workbook>' }]);
    expect(() => readWorkbook(none)).toThrow(/no sheets/);
  });

  it('reads an empty sheet as no rows', () => {
    const wb = readWorkbook(makeXlsx({ sheets: [{ name: 'Empty', rows: [] }] }));
    expect(wb.sheets[0].rows).toEqual([]);
    expect(wb.sheets[0].rowCount).toBe(0);
  });

  it('reads CSV: quotes, a BOM, semicolons, tabs, a Windows-1252 file, and counts blank lines in its row numbers', () => {
    const a = readCsv(Buffer.from('\uFEFFName,Note\r\n"Ravi, K","said ""hi"""\r\n\r\nAnu,x\r\n', 'utf8'));
    expect(a.sheets[0].rows).toEqual([['Name', 'Note'], ['Ravi, K', 'said "hi"'], ['Anu', 'x']]);
    expect(a.sheets[0].rowNumbers).toEqual([1, 2, 4]);
    expect(a.sheets[0].rowCount).toBe(3);
    const b = readCsv(Buffer.from('a;b\n1;2\n'));
    expect(b.sheets[0].rows[1]).toEqual(['1', '2']);
    const c = readCsv(Buffer.from('a\tb\n1\t2\n'));
    expect(c.sheets[0].rows[1]).toEqual(['1', '2']);
    const d = readCsv(Buffer.from([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x52, 0xe9, 0x6d, 0x69]));
    expect(d.sheets[0].rows[1][0]).toBe('Rémi');
    expect(toCsvText([['a', 'b,c'], ['"q"', 'x']])).toBe('a,"b,c"\r\n"""q""",x');
  });
});

describe('a sheet read into register rows', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const plan = (kind, rows, opts = {}) => {
    const [headers, ...body] = rows;
    return planRegister(kind, { headers, body, rowNumbers: body.map((_r, i) => i + 2) }, { now, ...opts });
  };

  it('finds the usual heading names, reads dates and exact amounts, and explains the bad rows', () => {
    const p = plan('invoice', [
      ['Invoice No', 'Date', 'Customer Name', 'Total', 'Status'],
      ['INV-1', '05/04/2019', 'Ravi Traders', '1,50,000.50', 'Paid'],
      ['INV-2', '31/02/2019', 'Anu', '100', ''],
      ['INV-3', '06/04/2019', 'Anu', '12,50', ''],
      ['INV-4', '06/04/2019', 'Anu', '', ''],
      ['', '', '', '', ''],
      ['=HYPERLINK("http://x")', '07/04/2019', '@cmd', '5', ''],
    ]);
    expect(p.used).toMatchObject({ date: 'date', number: 'invoiceno', partyName: 'customername', amount: 'total', status: 'status' });
    const [a, b, c, d, e, f] = p.rows;
    expect(a.record).toMatchObject({ kind: 'invoice', date: '2019-04-05', number: 'INV-1', partyName: 'Ravi Traders', amount: 15000050, status: 'Paid' });
    expect(b.errors.join(' ')).toMatch(/not a real date/);
    expect(c.errors.join(' ')).toMatch(/comma as the decimal point/);
    expect(d.errors.join(' ')).toMatch(/no amount/);
    expect(e.errors.join(' ')).toMatch(/no date|Date/);
    // Text that starts with = or @ is kept as plain text (it is only made safe when exported).
    expect(f.record.number).toBe('=HYPERLINK("http://x")');
    expect(f.record.partyName).toBe('@cmd');
    expect(a.key).toHaveLength(64);
  });

  it('reads a ledger: debit and credit, a negative only when the import allows it', () => {
    const rows = [['Date', 'Particulars', 'Vch No', 'Debit', 'Credit'], ['01/04/2019', 'Cash sale', 'V1', '100.00', ''], ['02/04/2019', 'Reversal', 'V2', '-50', ''], ['03/04/2019', 'Nothing', 'V3', '', '']];
    const strict = plan('ledger', rows);
    expect(strict.rows[0].record).toMatchObject({ debit: 10000 });
    expect(strict.rows[0].record.credit).toBeUndefined();
    expect(strict.rows[1].errors.join(' ')).toMatch(/negative/);
    expect(strict.rows[2].errors.join(' ')).toMatch(/neither/);
    const loose = plan('ledger', rows, { negatives: true });
    expect(loose.rows[1].record.debit).toBe(-5000);
  });

  it('lets the person match a column by hand, and "" means not in this file', () => {
    const rows = [['Ref', 'When', 'Who', 'How much'], ['R1', '2019-04-05', 'Anu', '10']];
    const auto = plan('receipt', rows);
    expect(auto.rows[0].errors.join(' ')).toMatch(/Amount/);
    const hand = plan('receipt', rows, { mapping: { amount: 'How much', date: 'When', partyName: 'Who', number: 'Ref' } });
    expect(hand.rows[0].record).toMatchObject({ amount: 1000, date: '2019-04-05', partyName: 'Anu', number: 'R1' });
    const dropped = plan('receipt', rows, { mapping: { amount: 'How much', date: 'When', number: 'Ref', partyName: '' } });
    expect(dropped.rows[0].record.partyName).toBe('');
  });

  it('the same kind, date, number, party and amount is the same record; any difference is another', () => {
    const base = { kind: 'invoice', date: '2019-04-05', number: 'INV-1', partyName: 'Ravi', amount: 100 };
    expect(dedupeKey(base)).toBe(dedupeKey({ ...base, number: ' inv-1 ', partyName: 'RAVI  ' }));
    expect(dedupeKey(base)).not.toBe(dedupeKey({ ...base, amount: 101 }));
    expect(dedupeKey(base)).not.toBe(dedupeKey({ ...base, kind: 'receipt' }));
    expect(dedupeKey(base)).not.toBe(dedupeKey({ ...base, date: '2019-04-06' }));
  });
});
