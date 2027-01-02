import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import nodemailer from 'nodemailer';
import { unzipSync, strFromU8 } from 'fflate';
import mongoose from 'mongoose';
import { useTestApp, api, app, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject, AuditLog, Notification, Customer, Role, User } from '../src/models/index.js';
import { OldUpload, LegacyRecord, OldImport } from '../src/modules/olddata/models.js';
import { readWorkbook, readCsv, plainNumber, serialText, SheetError, SHEET_LIMITS } from '../src/modules/olddata/xlsx.js';
import { inspectFile, cleanName } from '../src/modules/olddata/formats.js';
import { LIMITS } from '../src/modules/olddata/catalog.js';
import { parseDate, parseMoney } from '../src/modules/olddata/parse.js';
import { dedupeKey } from '../src/modules/olddata/register.js';
import { factories } from '../src/modules/mail/transport.js';
import router from '../src/routes/index.js';
import { makeZip, makeXlsx, sheetFile, CSV, PDF } from './olddata-fixtures.js';

useTestApp();

/**
 * The second look at Old Data: a reviewer who tries to break it. Hostile workbooks and names (each of them stalled the server for
 * seconds to minutes before it was fixed: the limits below are generous, the truth is milliseconds), files put where they do not
 * belong, people reaching for what is not theirs, a register import that must touch nothing else, and places where a name, an
 * amount or the text of a file must never turn up.
 */

const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = String(new mongoose.Types.ObjectId());
const body = (r, status = 200) => {
  expect(r.status, `${r.req?.method} ${r.req?.path} → ${JSON.stringify(r.body)}`).toBe(status);
  return r.body.data;
};
/** A password made for this run (a test login needs one; none is written in the code). */
const PW = `Pw${crypto.randomBytes(6).toString('hex')}!aA1`;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const me = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data;
/** The cells of one CSV line (quoted cells, doubled quotes). */
const csvCells = (line) => (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).slice(0, -1).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
let counter = 0;
const mail = (who) => `${who}.${Date.now()}.${(counter += 1)}@example.com`;

/** How long a hostile input may take. Each used to take seconds to minutes; each takes milliseconds now. */
const QUICK = 2000;
const timed = (fn) => {
  const t0 = performance.now();
  try { return { out: fn(), ms: performance.now() - t0 }; } catch (err) { return { err, ms: performance.now() - t0 }; }
};

// ---------- Hostile workbooks, made by hand ----------

const SHEET = 'xl/worksheets/sheet1.xml';
/** A one-sheet workbook around the given sheet XML (and, when given, its shared strings and styles). */
const book = (sheetXml, { sst, styles, extra = [], workbook } = {}) => makeZip([
  { name: '[Content_Types].xml', data: '<Types/>' },
  { name: 'xl/workbook.xml', data: workbook || '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' },
  { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Type="http://x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
  ...(sst !== undefined ? [{ name: 'xl/sharedStrings.xml', data: sst }] : []),
  ...(styles !== undefined ? [{ name: 'xl/styles.xml', data: styles }] : []),
  { name: SHEET, data: sheetXml },
  ...extra,
]);
const A1 = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>';
const cellXml = (attrs, inner) => `<worksheet><sheetData><row r="1"><c r="A1"${attrs}>${inner}</c></row></sheetData></worksheet>`;
const firstCell = (wb) => wb.sheets[0].rows[0]?.[0];
const refusedAs = (err, code, words) => {
  expect(err, 'it was read, but should have been refused').toBeInstanceOf(SheetError);
  expect(err.code).toBe(code);
  if (words) expect(err.message).toMatch(words);
};

describe('a hostile workbook is refused or read in moments, never a stalled server', () => {
  it('tags nested inside one another are read once: 10,000 of them at once, 20,000 are more than a cell can hold', () => {
    const nested = (n) => book(A1, { sst: `<sst><si>${'<t>'.repeat(n)}x</t></si></sst>` });
    const small = timed(() => readWorkbook(nested(10_000)));
    expect(small.err, small.err?.message).toBeUndefined();
    expect(small.ms).toBeLessThan(QUICK);
    expect(firstCell(small.out)).toHaveLength(3 * 9_999 + 1);
    const big = timed(() => readWorkbook(nested(1_000_000)));
    refusedAs(big.err, 'too_big', /more than 32,767 characters/);
    expect(big.ms).toBeLessThan(QUICK);
  });

  it('a text longer than a cell can be is refused, however it is written; one of exactly the limit is read in full', () => {
    const long = 'a'.repeat(SHEET_LIMITS.textChars + 1);
    const cases = {
      'a shared string': book(A1, { sst: `<sst><si><t>${long}</t></si></sst>` }),
      'an inline string': book(cellXml(' t="inlineStr"', `<is><t>${long}</t></is>`)),
      'the result of a formula': book(cellXml(' t="str"', `<f>A2</f><v>${long}</v>`)),
      'a number of 40,000 digits': book(cellXml('', `<v>${'7'.repeat(40_000)}</v>`)),
      'two million entities in one text': book(A1, { sst: `<sst><si><t>${'&amp;'.repeat(2_000_000)}</t></si></sst>` }),
      'CDATA sections opened and never closed': book(A1, { sst: `<sst><si><t>${'<![CDATA['.repeat(36_000)}</t></si></sst>` }),
    };
    for (const [what, wb] of Object.entries(cases)) {
      const r = timed(() => readWorkbook(wb));
      expect(r.err, what).toBeInstanceOf(SheetError);
      expect(r.err.code, what).toBe('too_big');
      expect(r.err.message, what).toMatch(/32,767/);
      expect(r.ms, what).toBeLessThan(QUICK);
    }
    const exact = readWorkbook(book(A1, { sst: `<sst><si><t>${'a'.repeat(SHEET_LIMITS.textChars)}</t></si></sst>` }));
    expect(firstCell(exact)).toHaveLength(SHEET_LIMITS.textChars);
    // A CSV says the same of its own fields.
    const field = timed(() => readCsv(CSV(`Name,Note\r\nRavi,${'x'.repeat(SHEET_LIMITS.textChars + 1)}\r\n`)));
    refusedAs(field.err, 'too_big', /32,767/);
    expect(readCsv(CSV(`Name,Note\r\nRavi,${'x'.repeat(SHEET_LIMITS.textChars)}\r\n`)).sheets[0].rows[1][1]).toHaveLength(SHEET_LIMITS.textChars);
  });

  it('a number cell of digits and a letter is kept as the text it is, at once (a pattern used to look again from every digit)', () => {
    const text = `${'1'.repeat(30_000)}x`;
    const r = timed(() => readWorkbook(book(cellXml('', `<v>${text}</v>`))));
    expect(firstCell(r.out)).toBe(text);
    expect(r.ms).toBeLessThan(QUICK);
    const direct = timed(() => plainNumber(`${'1'.repeat(100_000)}x`));
    expect(direct.out).toHaveLength(100_001);
    expect(direct.ms).toBeLessThan(QUICK);
    // Real numbers are still written out as Excel shows them.
    expect([plainNumber('0.30000000000000004'), plainNumber('1E21'), plainNumber('-12.50'), plainNumber(' 5 '), plainNumber('.5'), plainNumber('1.'), plainNumber('abc')]).toEqual(['0.3', '1000000000000000000000', '-12.5', '5', '0.5', '1', 'abc']);
  });

  it('a number format of 20,000 brackets used by 20 styles is judged once, and real date formats are still told from the rest', () => {
    const hostile = `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${'['.repeat(20_000)}"/></numFmts><cellXfs count="21"><xf numFmtId="0"/>${'<xf numFmtId="164"/>'.repeat(20)}</cellXfs></styleSheet>`;
    const r = timed(() => readWorkbook(book(cellXml(' s="5"', '<v>43560</v>'), { styles: hostile })));
    expect(r.err, r.err?.message).toBeUndefined();
    expect(r.ms).toBeLessThan(QUICK);
    expect(firstCell(r.out)).toBe('43560');
    const styles = (code) => `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${code}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`;
    const read = (code) => firstCell(readWorkbook(book(cellXml(' s="1"', '<v>43560</v>'), { styles: styles(code) })));
    expect(read('[Red]dd\\/mm\\/yyyy')).toBe('2019-04-05');
    expect(read('[$-409]d\\-mmm\\-yy;@')).toBe('2019-04-05');
    expect(read('&quot;Rs &quot;0.00')).toBe('43560');
    expect(read('[Red]0.00;[Blue]-0.00')).toBe('43560');
  });

  it('50,000 empty rows cost 50,000 looks, not 50,000 looks at the rest of the sheet', () => {
    const empty = `<worksheet><sheetData>${'<row r="1"></row>'.repeat(50_000)}<row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>`;
    const r = timed(() => readWorkbook(book(empty)));
    expect(r.err, r.err?.message).toBeUndefined();
    expect(r.out.sheets[0].rowCount).toBe(1);
    expect(r.ms).toBeLessThan(QUICK);
  });

  it('100,000 rows are refused when the sheet is read in full and shown (ten rows and the count) when it is only looked at', () => {
    const rows = Array.from({ length: 100_000 }, (_v, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join('');
    const wb = book(`<worksheet><sheetData>${rows}</sheetData></worksheet>`);
    const full = timed(() => readWorkbook(wb));
    refusedAs(full.err, 'too_big', /more than 50,000 rows/);
    expect(full.ms).toBeLessThan(QUICK);
    const peek = timed(() => readWorkbook(wb, { peek: 10 }));
    expect(peek.out.sheets[0]).toMatchObject({ rowCount: 100_000, more: true });
    expect(peek.out.sheets[0].rows).toHaveLength(10);
  });

  it('a part that declares 500 MB is refused before anything is inflated, and one that holds more than it declares is refused as a bomb', () => {
    const declared = timed(() => readWorkbook(makeZip([{ name: 'xl/workbook.xml', data: '<workbook/>' }], { lie: 500 * 1024 * 1024 })));
    refusedAs(declared.err, 'too_big', /more than 50 MB/);
    expect(declared.ms).toBeLessThan(QUICK);
    const bomb = timed(() => readWorkbook(makeZip([{ name: 'xl/workbook.xml', data: Buffer.alloc(8 * 1024 * 1024, 0x61) }], { lie: 1024 })));
    expect(bomb.err).toBeInstanceOf(SheetError);
    expect(bomb.err.code).toMatch(/too_big|corrupt/);
    expect(bomb.ms).toBeLessThan(QUICK);
  });

  it('a DOCTYPE or an entity in any part is refused: the workbook, its relationships, the texts, the styles and the sheet (no XXE, no billion laughs)', () => {
    const laughs = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><r>&lol2;</r>';
    const xxe = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><r>&e;</r>';
    const plainBook = { workbook: '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' };
    const parts = {
      'the workbook': () => book(A1, { workbook: laughs }),
      'the texts': () => book(A1, { sst: laughs }),
      'the styles': () => book(A1, { styles: xxe }),
      'the sheet': () => book(laughs, plainBook),
      'the relationships': () => makeZip([
        { name: 'xl/workbook.xml', data: plainBook.workbook },
        { name: 'xl/_rels/workbook.xml.rels', data: xxe },
        { name: SHEET, data: A1 },
      ]),
    };
    for (const [what, make] of Object.entries(parts)) {
      const r = timed(() => readWorkbook(make()));
      expect(r.err, what).toBeInstanceOf(SheetError);
      expect(r.err.code, what).toBe('corrupt');
      expect(r.ms, what).toBeLessThan(QUICK);
    }
  });

  it('a sheet name of 10 MB is cut: the answer never carries what a sender made huge', () => {
    const name = 'n'.repeat(10_000_000);
    const r = readWorkbook(book(A1, { sst: '<sst><si><t>a</t></si></sst>', workbook: `<workbook xmlns:r="x"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>` }));
    expect(r.sheets[0].name).toHaveLength(SHEET_LIMITS.nameChars);
  });

  it('names that climb out, absolute names, a symlink entry and a zip inside the zip are never written anywhere and never followed', () => {
    for (const name of ['../../etc/passwd', '/etc/passwd', 'C:/Windows/x.xml', 'xl/../../x.xml', 'xl\\worksheets\\sheet1.xml', 'a\0b.xml']) {
      const bad = makeZip([{ name, data: '<x/>' }, { name: 'xl/workbook.xml', data: '<workbook/>' }]);
      expect(() => readWorkbook(bad), name).toThrow(SheetError);
      // An archive that does not start like a workbook is turned away as an archive. One that does is kept as a document (an encrypted
      // workbook has a list nobody can read either), and it is the reader that refuses it: a name is never a path on this server.
      if (name.startsWith('xl/')) expect(inspectFile({ buffer: bad, name: 'a.xlsx' }), name).toMatchObject({ family: 'xlsx' });
      else expect(() => inspectFile({ buffer: bad, name: 'a.xlsx' }), name).toThrow(/zip archive/);
    }
    // A list that cannot be read is no way round the macro rule.
    const hidden = makeZip([{ name: 'xl/../../x.xml', data: '<x/>' }, { name: 'xl/VBAProject.bin', data: Buffer.from('VBA') }]);
    expect(() => inspectFile({ buffer: hidden, name: 'a.xlsx' })).toThrow(/carries macros/);
    expect(inspectFile({ buffer: hidden, name: 'a.xlsm' })).toMatchObject({ ext: 'xlsm' });
    // A symlink entry (Unix mode 120777 in the directory) named like the sheet: its "content" is the text of the link, read as any bytes are.
    const link = book('/etc/passwd');
    const at = link.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), link.length - 600);
    expect(at).toBeGreaterThan(0);
    const linked = Buffer.from(link);
    linked.writeUInt16LE(0x031e, at + 4);
    linked.writeUInt32LE(0xa1ff0000, at + 38);
    const r = readWorkbook(linked);
    expect(r.sheets[0].rows).toEqual([]);
    // A zip inside the workbook is one more part that is never opened.
    const inner = makeZip([{ name: 'evil.exe', data: 'MZ' }]);
    const nested = book(A1, { sst: '<sst><si><t>a</t></si></sst>', extra: [{ name: 'xl/embeddings/inner.zip', data: inner }] });
    expect(firstCell(readWorkbook(nested))).toBe('a');
    expect(inspectFile({ buffer: nested, name: 'nested.xlsx' })).toMatchObject({ family: 'xlsx' });
  });

  it('a formula is never read or run: its cached value is the text, even when it looks like =HYPERLINK or a DDE call', () => {
    const wb = readWorkbook(makeXlsx({ sheets: [{ name: 'F', rows: [
      [{ formula: 'HYPERLINK("http://evil.example","click")', value: 'click' }, { formula: "cmd|'/c calc'!A1", value: "=cmd|'/c calc'!A1" }, { formula: 'A1+1', value: 4 }],
    ] }] }));
    expect(wb.sheets[0].rows[0]).toEqual(['click', "=cmd|'/c calc'!A1", '4']);
  });

  it('a CSV of 61 columns or more than 50,000 records is refused, and is quick about it', () => {
    const wide = timed(() => readCsv(CSV(`${Array.from({ length: SHEET_LIMITS.columns + 1 }, (_v, i) => `c${i}`).join(',')}\r\n`)));
    refusedAs(wide.err, 'too_big', /columns/);
    const tall = timed(() => readCsv(CSV(`a,b\r\n${'1,2\r\n'.repeat(SHEET_LIMITS.rows + 5)}`)));
    refusedAs(tall.err, 'too_big', /rows/);
    expect(tall.ms).toBeLessThan(QUICK);
  });
});

describe('what the upload check lets in and what it does not', () => {
  it('a directory that points outside the file is refused (415), not a crash; a workbook of the same kind is not confused by it', () => {
    const ods = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', method: 'store' }]);
    expect(inspectFile({ buffer: ods, name: 'a.ods' })).toMatchObject({ family: 'ods' });
    const crafted = Buffer.from(ods);
    crafted.writeUInt32LE(0x00ffffff, crafted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 42);
    let caught;
    try { inspectFile({ buffer: crafted, name: 'a.ods' }); } catch (e) { caught = e; }
    expect(caught?.status, String(caught)).toBe(415);
  });

  it('macros are refused in a .xlsx, a .docx and an .ods (by their parts); a .xlsm is the Excel kind that carries them, by name', () => {
    const vba = { name: 'xl/vbaProject.bin', data: Buffer.from('VBA') };
    const sheetParts = [{ name: 'xl/workbook.xml', data: '<workbook/>' }];
    expect(() => inspectFile({ buffer: makeZip([...sheetParts, vba]), name: 'a.xlsx' })).toThrow(/carries macros/);
    expect(() => inspectFile({ buffer: makeZip([...sheetParts, { name: 'xl/macrosheets/sheet1.xml', data: '<x/>' }]), name: 'a.xlsx' })).toThrow(/carries macros/);
    expect(() => inspectFile({ buffer: makeZip([{ name: 'word/document.xml', data: '<d/>' }, { name: 'word/vbaProject.bin', data: Buffer.from('VBA') }]), name: 'a.docx' })).toThrow(/carries macros/);
    const ods = [{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', method: 'store' }];
    expect(() => inspectFile({ buffer: makeZip([...ods, { name: 'Basic/Standard/Module1.xml', data: '<x/>' }]), name: 'a.ods' })).toThrow(/carries macros/);
    expect(inspectFile({ buffer: makeZip([...ods, { name: 'Basic/', data: '' }]), name: 'a.ods' })).toMatchObject({ family: 'ods' });
    expect(inspectFile({ buffer: makeZip([...sheetParts, vba]), name: 'a.xlsm' })).toMatchObject({ ext: 'xlsm' });
    expect(inspectFile({ buffer: makeZip(sheetParts), name: 'a.xlsx' })).toMatchObject({ ext: 'xlsx' });
  });

  it('a page written in UTF-16 either way round is refused as text, like one written in UTF-8', () => {
    const page = '<html><script>alert(1)</script></html>';
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(page, 'utf16le')]);
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(page, 'utf16le').swap16()]);
    for (const [what, buffer] of [['UTF-16LE', le], ['UTF-16BE', be]]) {
      expect(() => inspectFile({ buffer, name: 'note.txt' }), what).toThrow(/web page or markup/);
      expect(() => inspectFile({ buffer, name: 'note.csv' }), what).toThrow(/web page or markup/);
    }
    const honest = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Name,Amount\r\nRavi,5', 'utf16le').swap16()]);
    expect(inspectFile({ buffer: honest, name: 'note.csv' })).toMatchObject({ family: 'text' });
  });

  it('a name that is a long run of dots and spaces is cleaned at once (a pattern used to take twelve seconds over 160 KB)', () => {
    const r = timed(() => cleanName(`a${'. '.repeat(60_000)}b`));
    expect(r.out.length).toBeLessThanOrEqual(120);
    expect(r.ms).toBeLessThan(QUICK);
    const tail = timed(() => cleanName(`a${'. '.repeat(60_000)}`));
    expect(tail.out).toBe('a');
    expect(tail.ms).toBeLessThan(QUICK);
    expect(cleanName('  ..x.pdf.. ')).toBe('x.pdf');
    expect(cleanName('..')).toBe('file');
    expect(cleanName('a  b\t.pdf')).toBe('a b.pdf');
    expect(cleanName('C:\\Users\\x\\..\\pay\u202Efdp.pdf')).toBe('payfdp.pdf');
    expect(cleanName(`${'a'.repeat(300)}.pdf`)).toHaveLength(120);
  });
});

// ---------- The app ----------

let org, admin, finance, sales, other, staff, hr, branchAdmin, vendor, otherFinance;

const sendFile = (who, buffer, name, purpose = 'olddata.file') => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).field('name', name).attach('file', buffer, 'upload.bin');
/** One upload of one file; Finance is given the upload id and the file id. */
async function send(kind, buffer, name, who = sales, fields = {}) {
  const f = body(await sendFile(who, buffer, name), 201);
  const up = body(await api.post(`${V}/old-data`).set(who.auth).send({ kind, fileIds: [f.id], ...fields }), 201);
  return { up: up.id, file: f.id, url: (path) => `${V}/old-data/${up.id}/files/${f.id}/${path}` };
}
const preview = (s, b = {}, who = finance) => api.post(s.url('import/preview')).set(who.auth).send(b);
const commit = (s, b = {}, who = finance) => api.post(s.url('import/commit')).set(who.auth).send(b);
const linkPath = (url) => new URL(url, 'http://x').pathname.replace(/^\/api\/v1/, V) + new URL(url, 'http://x').search;

async function partnerLogin(o) {
  const accept = async (link) => body(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(link).searchParams.get('token'), password: PW }));
  const v = body(await api.post(`${V}/billing/vendors`).set(o.auth).send({ name: 'Review Vendor', phone: '9840066001' }), 201);
  const add = body(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(o.auth).send({ name: 'Vendor Login', email: mail('vendor') }), 201);
  return { auth: bearer((await accept(add.devInviteLink)).accessToken) };
}

beforeAll(async () => {
  org = await newOrg('OldReview');
  await setOrgPlan(org, 'enterprise');
  admin = { ...org, id: org.user.id };
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  staff = await addMember(org, 'staff');
  hr = await addMember(org, 'hr');
  branchAdmin = await addMember(org, 'branch_admin', { branchId: body(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Review North' }), 201).id });
  vendor = await partnerLogin(org);
  other = await newOrg('OldReviewNeighbour');
  await setOrgPlan(other, 'enterprise');
  otherFinance = await addMember(other, 'finance');
});

describe('files put where they do not belong', () => {
  it('a hostile name sent with an upload is cleaned at once and kept short; the answer is in moments', async () => {
    const t0 = performance.now();
    const f = body(await sendFile(sales, PDF, `x${'. '.repeat(200_000)}y.pdf`), 201);
    expect(performance.now() - t0).toBeLessThan(5_000);
    expect(f.name.length).toBeLessThanOrEqual(120);
    expect(f.name).toMatch(/\.pdf$/);
    for (const [name, want] of [['../../etc/passwd.pdf', 'passwd.pdf'], ['a\\b\\c.pdf', 'c.pdf'], ['CON.pdf', 'CON.pdf'], ['nul\u0000byte.pdf', 'nulbyte.pdf'], ['pay\u202Efdp.pdf', 'payfdp.pdf']]) {
      expect(body(await sendFile(sales, PDF, name), 201).name, name).toBe(want);
    }
    expect((await sendFile(sales, PDF, 'pay\u202Egpj.exe')).status).toBe(415);
  });

  it('a crafted ODS answers 415 over the API, not "something went wrong"; a macro workbook named .xlsx answers 415 with the reason', async () => {
    const ods = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', method: 'store' }]);
    const crafted = Buffer.from(ods);
    crafted.writeUInt32LE(0x00ffffff, crafted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 42);
    const r = await sendFile(sales, crafted, 'crafted.ods');
    expect(r.status).toBe(415);
    expect(r.body.error.code).toBe('OLDDATA_FORMAT');
    const macro = makeZip([{ name: 'xl/workbook.xml', data: '<workbook/>' }, { name: 'xl/vbaProject.bin', data: Buffer.from('VBA') }]);
    const m = await sendFile(sales, macro, 'macros.xlsx');
    expect(m.status).toBe(415);
    expect(m.body.error.message).toMatch(/carries macros/);
    expect((await sendFile(sales, macro, 'macros.xlsm')).status).toBe(201);
  });

  it('only the purpose olddata.file is taken here; any other olddata.* purpose, a list of purposes and a made-up one are not', async () => {
    for (const purpose of ['olddata.other', 'olddata.', 'olddata.file2', 'olddata.register']) {
      const r = await api.post(`${V}/files`).set(sales.auth).field('purpose', purpose).attach('file', PDF, 'a.pdf');
      expect(r.status, purpose).toBe(403);
    }
    const list = await api.post(`${V}/files`).set(sales.auth).field('purpose', 'olddata.file').field('purpose', 'hr.letter').attach('file', PDF, 'a.pdf');
    expect([400, 403]).toContain(list.status);
    expect((await api.post(`${V}/files`).set(sales.auth).attach('file', PDF, 'a.pdf')).status).toBe(400);
  });

  it('a file of another purpose cannot be put in an upload, and a file already in an upload cannot be put in another', async () => {
    const other_ = await api.post(`${V}/files`).set(sales.auth).field('purpose', 'mail.attachment').attach('file', PDF, { filename: 'a.pdf', contentType: 'application/pdf' });
    const id = body(other_, 201).id;
    const r = await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [id] });
    expect(r.status).toBe(400);
    expect((await FileObject.findById(id).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    const s = await send('invoice', PDF, 'one.pdf');
    const again = await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [s.file] });
    expect(again.status).toBe(409);
    // Somebody else's file (or one that does not exist) is not theirs to send.
    const mine = body(await sendFile(staff, PDF, 'mine.pdf'), 201).id;
    expect((await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [mine] })).status).toBe(400);
    expect((await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [NOBODY] })).status).toBe(400);
  });

  describe('an email cannot carry an old-data paper out of its upload', () => {
    const original = { ...factories };
    afterEach(() => Object.assign(factories, original));
    afterAll(() => Object.assign(factories, original));

    it('before it is sent or after, the attachment is refused and the file stays where it was', async () => {
      const sent = [];
      factories.smtp = async () => {
        const t = nodemailer.createTransport({ jsonTransport: true });
        t.verify = async () => true;
        const real = t.sendMail.bind(t);
        t.sendMail = async (m) => { const info = await real(m); sent.push(m); return { ...info, response: '250 OK', accepted: [].concat(m.to) }; };
        return t;
      };
      factories.imap = async () => ({ connect: async () => {}, logout: async () => {}, close: () => {}, list: async () => [], mailboxOpen: async () => ({ exists: 0 }) });
      const box = await api.put(`${V}/mail/me`).set(sales.auth).send({ email: sales.email, fromName: 'Sales', password: 'app-pass-123', smtp: { host: 'smtp.example.com', port: 465, security: 'ssl' }, imap: { host: 'imap.example.com', port: 993, security: 'ssl' } });
      expect(box.status, JSON.stringify(box.body)).toBeLessThan(300);
      const inUpload = await send('invoice', PDF, 'emailed.pdf');
      const waiting = body(await sendFile(sales, PDF, 'waiting.pdf'), 201).id;
      for (const fileId of [inUpload.file, waiting]) {
        const r = await api.post(`${V}/mail/send`).set(sales.auth).send({ to: ['someone@example.com'], subject: 'Hi', text: 'Hello', fileIds: [fileId] });
        expect(r.status, JSON.stringify(r.body)).toBe(400);
        expect(r.body.error.message).toMatch(/cannot be attached here/);
      }
      expect(sent).toHaveLength(0);
      expect((await FileObject.findById(inUpload.file).setOptions(X).lean()).ref).toMatchObject({ kind: 'OldUpload' });
      expect((await FileObject.findById(waiting).setOptions(X).lean()).ref?.id ?? null).toBeNull();
      // An ordinary attachment still goes.
      const plain = body(await api.post(`${V}/files`).set(sales.auth).field('purpose', 'mail.attachment').attach('file', PDF, { filename: 'q.pdf', contentType: 'application/pdf' }), 201).id;
      expect((await api.post(`${V}/mail/send`).set(sales.auth).send({ to: ['someone@example.com'], subject: 'Hi', text: 'Hello', fileIds: [plain] })).status).toBe(201);
    });
  });

  it('who may read or remove an old-data file by its id: the sender until it is in an upload, nobody after, Finance is sent to the page, a partner login is shut out', async () => {
    const s = await send('invoice', PDF, 'byid.pdf');
    const get = (who) => api.get(`${V}/files/${s.file}`).set(who.auth);
    const del = (who) => api.delete(`${V}/files/${s.file}`).set(who.auth);
    const status = async (call, people) => Object.fromEntries(await Promise.all(Object.entries(people).map(async ([k, v]) => [k, (await call(v)).status])));
    const people = { sales, staff, hr, branchAdmin, finance, admin, otherFinance, vendor };
    expect(await status(get, people)).toEqual({ sales: 404, staff: 404, hr: 404, branchAdmin: 404, finance: 403, admin: 403, otherFinance: 404, vendor: 403 });
    expect(await status(del, people)).toEqual({ sales: 404, staff: 404, hr: 404, branchAdmin: 404, finance: 403, admin: 403, otherFinance: 404, vendor: 403 });
    expect((await FileObject.findById(s.file).setOptions({ ...X, withDeleted: true }).lean()).deletedAt ?? null).toBeNull();
    // Finance is told where to go, in words.
    expect((await get(finance)).body.error.message).toMatch(/Old Data page/);
  });

  it('the paper opens only from the page, as an attachment that a browser never shows or caches, and only for five minutes', async () => {
    const polyglot = Buffer.concat([PDF, Buffer.from('\n<html><script>alert(document.cookie)</script></html>\n')]);
    const s = await send('invoice', polyglot, 'page.pdf');
    const opened = body(await api.get(s.url('open')).set(finance.auth));
    const path = linkPath(opened.url);
    const served = await api.get(path);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toMatch(/^application\/pdf/);
    expect(served.headers['content-disposition']).toMatch(/^attachment/);
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(served.headers['cache-control']).toBe('private, no-store');
    expect(served.headers['content-security-policy']).toMatch(/sandbox/);
    // A link with one letter of its signature changed, or made for another file, is refused.
    const broken = path.replace(/sig=(.)/, (_m, c) => `sig=${c === 'a' ? 'b' : 'a'}`);
    expect((await api.get(broken)).status).toBe(403);
    const otherFile = await send('invoice', PDF, 'second.pdf');
    const swapped = linkPath(body(await api.get(otherFile.url('open')).set(finance.auth)).url).replace(/sig=[^&]+/, `sig=${new URL(path, 'http://x').searchParams.get('sig')}`);
    expect((await api.get(swapped)).status).toBe(403);
    // Six minutes later the same link is dead.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 6 * 60_000);
      expect((await api.get(path)).status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
    expect((await api.get(path)).status).toBe(200);
    // The opener of one upload does not give out a file of another.
    expect((await api.get(`${V}/old-data/${s.up}/files/${otherFile.file}/open`).set(finance.auth)).status).toBe(404);
  });
});

describe('people reaching for what is not theirs', () => {
  it('a body may not carry what the server decides: who sent it, whose it is, where it stands, how it was read', async () => {
    const f = body(await sendFile(sales, PDF, 'mass.pdf'), 201).id;
    const real = { kind: 'invoice', fileIds: [f] };
    for (const extra of [{ uploaderId: staff.id }, { tenantId: other.user.tenantId }, { status: 'imported' }, { handledBy: finance.id }, { files: [] }, { summary: { files: 99 } }, { uploaderName: 'Finance' }, { _id: NOBODY }, { __proto__: { admin: true }, status: 'filed' }, { deletedAt: null }]) {
      const r = await api.post(`${V}/old-data`).set(sales.auth).send({ ...real, ...extra });
      expect(r.status, JSON.stringify(extra)).toBe(422);
    }
    expect((await FileObject.findById(f).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    const s = await send('invoice', PDF, 'mass2.pdf');
    for (const extra of [{ uploaderId: staff.id }, { tenantId: other.user.tenantId }, { status: 'filed', handledBy: finance.id }]) {
      expect((await api.post(`${V}/old-data/${s.up}/status`).set(finance.auth).send({ status: 'in_review', ...extra })).status, JSON.stringify(extra)).toBe(422);
    }
    for (const extra of [{ state: 'imported' }, { filed: true }, { by: staff.id }, { at: '2001-01-01' }, { imports: [] }]) {
      expect((await api.post(s.url('file')).set(finance.auth).send({ reference: 'R1', ...extra })).status, JSON.stringify(extra)).toBe(422);
    }
    for (const extra of [{ tenantId: other.user.tenantId }, { uploadId: NOBODY }, { counts: { created: 99 } }, { status: 'done' }]) {
      expect((await preview(s, extra)).status, JSON.stringify(extra)).toBe(422);
      expect((await commit(s, extra)).status, JSON.stringify(extra)).toBe(422);
    }
    const row = await OldUpload.findById(s.up).setOptions(X).lean();
    expect(row).toMatchObject({ status: 'received' });
    expect(String(row.uploaderId)).toBe(String(sales.id));
    expect(row.files[0].state).toBe('pending');
  });

  it('another employee cannot take back, or even find, somebody else\'s upload: a guessed id, another company\'s id and a made-up one are all the same 404', async () => {
    const s = await send('invoice', PDF, 'theirs.pdf');
    expect((await api.post(`${V}/old-data/${s.up}/withdraw`).set(staff.auth)).status).toBe(404);
    expect((await api.post(`${V}/old-data/${s.up}/withdraw`).set(finance.auth)).status).toBe(404);
    expect((await api.post(`${V}/old-data/${s.up}/withdraw`).set(otherFinance.auth)).status).toBe(404);
    expect((await api.post(`${V}/old-data/${NOBODY}/withdraw`).set(staff.auth)).status).toBe(404);
    const mine = body(await api.get(`${V}/old-data/mine`).set(staff.auth));
    expect(mine.every((u) => u.id !== s.up)).toBe(true);
    // A filter on somebody else's id does not widen what a sender sees.
    const sneaky = body(await api.get(`${V}/old-data/mine`).query({ uploaderId: sales.id }).set(staff.auth));
    expect(sneaky.every((u) => u.id !== s.up)).toBe(true);
    expect(body(await api.get(`${V}/old-data/mine`).set(sales.auth)).some((u) => u.id === s.up)).toBe(true);
    // And it is still there and still received.
    expect(await OldUpload.findById(s.up).setOptions(X).lean()).toMatchObject({ status: 'received' });
  });

  it('nobody but the Super Admin makes Finance: not HR, not a branch admin, not a role that works like Finance, and not by a personal grant; what is granted by the Super Admin is taken back at once', async () => {
    const roles = body(await api.get(`${V}/roles`).set(org.auth)).roles;
    const financeRole = roles.find((r) => r.key === 'finance');
    const staffRole = roles.find((r) => r.key === 'staff');
    const victim = await addMember(org, 'staff');
    // A refusal: "not allowed", "not that", or "no such person" (a branch admin does not even see people of other branches).
    const turnedAway = [400, 403, 404];
    for (const [name, who] of Object.entries({ hr, branchAdmin, sales })) {
      // Promote somebody else, promote oneself, make a person of the Finance role, make a role that works like Finance, grant it to oneself.
      expect(turnedAway, `${name} promotes another`).toContain((await api.patch(`${V}/users/${victim.id}`).set(who.auth).send({ roleId: financeRole.id })).status);
      expect(turnedAway, `${name} promotes self`).toContain((await api.patch(`${V}/users/${who.id}`).set(who.auth).send({ roleId: financeRole.id })).status);
      expect(turnedAway, `${name} adds a Finance person`).toContain((await api.post(`${V}/users`).set(who.auth).send({ name: 'New Finance', email: mail('nf'), roleId: financeRole.id, password: PW })).status);
      expect(turnedAway, `${name} makes a role`).toContain((await api.post(`${V}/roles`).set(who.auth).send({ name: `Desk ${name}`, worksLike: 'finance' })).status);
      expect(turnedAway, `${name} grants self`).toContain((await api.put(`${V}/users/${who.id}/features`).set(who.auth).send({ permissions: ['olddata.manage'] })).status);
    }
    // Nothing changed: the three still cannot handle, the person is still Staff, and no Finance login or role was made.
    for (const [name, who] of Object.entries({ hr, branchAdmin, sales, victim })) expect((await api.get(`${V}/old-data`).set(who.auth)).status, name).toBe(403);
    expect(await Role.countDocuments({ tenantId: org.user.tenantId, name: /^Desk / }).setOptions(X)).toBe(0);
    expect(await User.countDocuments({ tenantId: org.user.tenantId, email: /^nf\./ }).setOptions(X)).toBe(0);
    // A company role that works like staff cannot be turned into one that works like Finance by anyone else.
    const made = body(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Helpers Review', worksLike: 'staff' }), 201);
    expect(turnedAway).toContain((await api.put(`${V}/roles/${made.id}`).set(hr.auth).send({ name: 'Helpers Review', scope: 'own', worksLike: 'finance', permissions: ['olddata.manage'] })).status);
    expect((await Role.findById(made.id).setOptions(X).lean()).worksLike).toBe('staff');
    // The Super Admin may: the person is Finance from the next request, with the same token.
    expect((await api.get(`${V}/old-data`).set(victim.auth)).status).toBe(403);
    body(await api.patch(`${V}/users/${victim.id}`).set(org.auth).send({ roleId: financeRole.id }));
    expect((await api.get(`${V}/old-data`).set(victim.auth)).status).toBe(200);
    // Demoted, the same token handles nothing from the very next request, and still sends.
    body(await api.patch(`${V}/users/${victim.id}`).set(org.auth).send({ roleId: staffRole.id }));
    expect((await api.get(`${V}/old-data`).set(victim.auth)).status).toBe(403);
    expect((await api.get(`${V}/old-data/archive`).set(victim.auth)).status).toBe(403);
    expect((await api.get(`${V}/old-data/mine`).set(victim.auth)).status).toBe(200);
    // Disabled, the login is refused altogether.
    body(await api.patch(`${V}/users/${victim.id}`).set(org.auth).send({ roleId: financeRole.id }));
    expect((await api.get(`${V}/old-data`).set(victim.auth)).status).toBe(200);
    body(await api.patch(`${V}/users/${victim.id}`).set(org.auth).send({ status: 'disabled' }));
    for (const path of ['/old-data', '/old-data/mine', '/old-data/meta']) expect([401, 403], path).toContain((await api.get(`${V}${path}`).set(victim.auth)).status);
  });

  it('saving the roles can not take handling away from the Super Admin or from the Finance role', async () => {
    const roles = body(await api.get(`${V}/roles`).set(org.auth)).roles;
    const sa = roles.find((r) => r.key === 'tenant_admin');
    const fin = roles.find((r) => r.key === 'finance');
    await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: sa.id, permissions: sa.permissions.filter((p) => p !== 'olddata.manage') }] });
    expect((await me(admin)).permissions).toContain('olddata.manage');
    expect((await api.get(`${V}/old-data`).set(org.auth)).status).toBe(200);
    // Finance's own checklist may be changed by the Super Admin: that is the company's choice (and is restored so the rest of the file is not changed).
    await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: fin.id, permissions: fin.permissions.filter((p) => p !== 'olddata.manage') }] });
    const after = await Role.findOne({ tenantId: org.user.tenantId, key: 'finance' }).setOptions(X).lean();
    await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: fin.id, permissions: [...new Set([...after.permissions, 'olddata.manage'])] }] });
    expect((await api.get(`${V}/old-data`).set(finance.auth)).status).toBe(200);
  });
});

describe('the register of old records stays apart from the live books', () => {
  /** Every collection of the database but the ones Old Data writes to, as a fingerprint per collection. */
  const SKIP = () => new Set([OldUpload, OldImport, LegacyRecord, AuditLog, Notification, FileObject].map((m) => m.collection.name).concat(['files.files', 'files.chunks', 'sessions', 'users', 'ratelimits']));
  async function fingerprint() {
    const db = mongoose.connection.db;
    const skip = SKIP();
    const out = {};
    for (const { name } of await db.listCollections().toArray()) {
      if (skip.has(name) || name.startsWith('system.')) continue;
      const docs = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
      out[name] = `${docs.length}:${crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex')}`;
    }
    return out;
  }

  it('reading a sheet of invoices, receipts and a ledger, and taking it back, changes no other collection by a single field', async () => {
    // Something real in the books first: a customer with an invoice and a payment, a product, a vendor.
    const customer = body(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Books Customer', phone: '9840055001' }), 201);
    const product = body(await api.post(`${V}/products`).set(org.auth).send({ name: 'Books Item', price: 1000, gstRate: 18, trackStock: true, openingStock: 20 }), 201);
    const doc = body(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: customer.id, items: [{ productId: product.id, name: product.name, qty: 2, unitPrice: 1000, gstRate: 18 }] }), 201);
    body(await api.post(`${V}/payments`).set(org.auth).send({ docId: doc.id, amount: 500, mode: 'Cash' }), 201);
    const before = await fingerprint();
    expect(Object.keys(before).length).toBeGreaterThan(10);
    const sheets = [
      ['invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], ['R-1', '05/04/2019', 'Books Customer', '1,180.00'], ['R-2', '06/04/2019', 'Other Trader', 250]])],
      ['receipt', sheetFile([['Receipt No', 'Date', 'Received From', 'Amount'], ['RC-1', '07/04/2019', 'Books Customer', 500]])],
      ['ledger', sheetFile([['Date', 'Particulars', 'Debit', 'Credit'], ['08/04/2019', 'Opening', '', 100], ['09/04/2019', 'Sale', 50, '']])],
    ];
    const batches = [];
    for (const [kind, file] of sheets) {
      const s = await send(kind, file, `${kind}.xlsx`);
      const done = body(await commit(s));
      expect(done.counts.created, kind).toBeGreaterThan(0);
      batches.push({ s, id: done.batchId });
    }
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, deletedAt: null, uploadId: { $in: batches.map((b) => b.s.up) } })).toBe(5);
    expect(await fingerprint()).toEqual(before);
    for (const b of batches) body(await api.delete(`${V}/old-data/${b.s.up}/import/${b.id}`).set(finance.auth));
    expect(await fingerprint()).toEqual(before);
    expect(await Customer.countDocuments({ tenantId: org.user.tenantId, name: 'Other Trader' }).setOptions({ withDeleted: true })).toBe(0);
  });

  it('two lines of one day and one amount with no number are two records, not a repeat (a bank statement has no voucher numbers)', async () => {
    const statement = sheetFile([
      ['Date', 'Particulars', 'Debit', 'Credit'],
      ['10/04/2019', 'UPI/PETROL PUMP', 500, ''],
      ['10/04/2019', 'UPI/TEA STALL', 500, ''],
      ['10/04/2019', 'UPI/TEA STALL', 500, ''],
      ['11/04/2019', 'UPI/PETROL PUMP', '', 500],
    ]);
    const s = await send('ledger', statement, 'bank.xlsx');
    const p = body(await preview(s));
    expect(p).toMatchObject({ total: 4, creates: 3, duplicates: 1 });
    const done = body(await commit(s));
    expect(done.counts).toMatchObject({ created: 3, skipped: 1 });
    // The same statement again adds nothing; a line with a number still keeps its old identity.
    const again = body(await commit(await send('ledger', statement, 'bank-again.xlsx')));
    expect(again.counts).toMatchObject({ created: 0, skipped: 4 });
    const base = { kind: 'ledger', date: '2019-04-10', number: '', partyName: '', debit: 500, credit: null };
    expect(dedupeKey({ ...base, description: 'Petrol' })).not.toBe(dedupeKey({ ...base, description: 'Tea' }));
    expect(dedupeKey({ ...base, description: ' petrol  ' })).toBe(dedupeKey({ ...base, description: 'PETROL' }));
    const numbered = { ...base, number: 'V-9' };
    expect(dedupeKey({ ...numbered, description: 'Petrol' })).toBe(dedupeKey({ ...numbered, description: 'Tea' }));
  });

  it('five presses on one file, and three uploads of the same rows at the same moment, store each row once', async () => {
    const rows = [['Invoice No', 'Date', 'Customer Name', 'Total'], ['C-1', '01/05/2019', 'Race One', 100], ['C-2', '02/05/2019', 'Race Two', 200], ['C-3', '03/05/2019', 'Race Three', 300]];
    const one = await send('invoice', sheetFile(rows), 'race.xlsx');
    const presses = await Promise.all(Array.from({ length: 5 }, () => commit(one)));
    const good = presses.filter((r) => r.status === 200);
    expect(presses.every((r) => [200, 409].includes(r.status)), presses.map((r) => r.status).join()).toBe(true);
    expect(good.filter((r) => r.body.data.repeated === false)).toHaveLength(1);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: one.up })).toBe(3);
    // Three different uploads of the very same rows, read in together: the register holds each row once.
    const more = [['Invoice No', 'Date', 'Customer Name', 'Total'], ['D-1', '01/06/2019', 'Twin One', 10], ['D-2', '02/06/2019', 'Twin Two', 20]];
    const trio = await Promise.all([1, 2, 3].map(() => send('invoice', sheetFile(more), 'twin.xlsx')));
    const results = await Promise.all(trio.map((s) => commit(s)));
    expect(results.every((r) => r.status === 200), results.map((r) => r.status).join()).toBe(true);
    expect(results.reduce((n, r) => n + r.body.data.counts.created, 0)).toBe(2);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, partyName: /^Twin/ })).toBe(2);
  });

  it('undo takes out exactly the rows of that import: another import of the register, and the same rows read again, are not touched', async () => {
    const first = await send('invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], ['U-1', '01/07/2019', 'Undo One', 100], ['U-2', '02/07/2019', 'Undo Two', 200]]), 'u1.xlsx');
    const second = await send('invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], ['U-2', '02/07/2019', 'Undo Two', 200], ['U-3', '03/07/2019', 'Undo Three', 300]]), 'u2.xlsx');
    const a = body(await commit(first));
    const b = body(await commit(second));
    expect(b.counts).toMatchObject({ created: 1, skipped: 1 });
    const mine = () => LegacyRecord.find({ tenantId: org.user.tenantId, partyName: /^Undo/, deletedAt: null }).setOptions(X).lean().then((r) => r.map((x) => x.partyName).sort());
    expect(await mine()).toEqual(['Undo One', 'Undo Three', 'Undo Two']);
    const undone = body(await api.delete(`${V}/old-data/${second.up}/import/${b.batchId}`).set(finance.auth));
    expect(undone).toMatchObject({ undone: true, removed: 1 });
    expect(await mine()).toEqual(['Undo One', 'Undo Two']);
    // The other company's batch id, and this company's batch under another upload, are not found.
    expect((await api.delete(`${V}/old-data/${first.up}/import/${b.batchId}`).set(finance.auth)).status).toBe(404);
    expect((await api.delete(`${V}/old-data/${first.up}/import/${a.batchId}`).set(otherFinance.auth)).status).toBe(404);
    body(await api.delete(`${V}/old-data/${first.up}/import/${a.batchId}`).set(finance.auth));
    expect(await mine()).toEqual([]);
    // Taken out, the rows may be read in again, and the upload of the second is no longer held by its import.
    expect(body(await commit(first)).counts.created).toBe(2);
  });

  it('an upload cannot be taken back while its rows are being read in: the sender is told it has started, and no row is left without its upload', async () => {
    const rows = [['Invoice No', 'Date', 'Customer Name', 'Total'], ['W-1', '01/09/2019', 'Withdraw Co', 100], ['W-2', '02/09/2019', 'Withdraw Co', 200]];
    const mid = async (kind, cash, who, act) => {
      const s = await send(kind, cash, `${kind}-mid.xlsx`, who);
      let during;
      const real = LegacyRecord.insertMany.bind(LegacyRecord);
      // The sender presses "Withdraw" at the moment the rows are about to be stored.
      const spy = vi.spyOn(LegacyRecord, 'insertMany').mockImplementation(async (...args) => { during = await act(s); return real(...args); });
      try {
        const done = await commit(s);
        return { s, during, done };
      } finally {
        spy.mockRestore();
      }
    };
    const r = await mid('invoice', sheetFile(rows), sales, (s) => api.post(`${V}/old-data/${s.up}/withdraw`).set(sales.auth));
    expect(r.during.status, JSON.stringify(r.during.body)).toBe(409);
    expect(r.during.body.error.code).toBe('OLDDATA_STARTED');
    expect(r.done.status, JSON.stringify(r.done.body)).toBe(200);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: r.s.up })).toBe(2);
    expect(body(await api.get(`${V}/old-data/${r.s.up}`).set(finance.auth)).status).toBe('imported');
    // The same moment for a withdrawn upload the other way round: gone first, so nothing is stored and the claim is free.
    const gone = await send('invoice', sheetFile([rows[0], ['W-3', '03/09/2019', 'Gone Co', 300]]), 'gone.xlsx');
    body(await api.post(`${V}/old-data/${gone.up}/withdraw`).set(sales.auth));
    expect((await commit(gone)).status).toBe(404);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: gone.up })).toBe(0);
    // Filing a paper is the same: taken back a moment before, nothing is filed and Finance is told it is gone (not "filed" for a paper that is not there).
    const paper = await send('other', PDF, 'gone-paper.pdf');
    const customer = body(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Race Customer', phone: '9840066444' }), 201);
    const realExists = Customer.exists.bind(Customer);
    const spy = vi.spyOn(Customer, 'exists').mockImplementation(async (...args) => {
      await api.post(`${V}/old-data/${paper.up}/withdraw`).set(sales.auth);
      return realExists(...args);
    });
    let filing;
    try {
      filing = await api.post(paper.url('file')).set(finance.auth).send({ reference: 'GONE-1', customerId: customer.id });
    } finally {
      spy.mockRestore();
    }
    expect(filing.status, JSON.stringify(filing.body)).toBe(404);
    expect(body(await api.get(`${V}/old-data/archive`).query({ reference: 'GONE-1' }).set(finance.auth))).toEqual([]);
  });

  it('the totals are the server\'s exact sums of every row the filter matches (not of the page shown), and the download holds the very same rows', async () => {
    const s = await send('receipt', sheetFile([
      ['Receipt No', 'Date', 'Received From', 'Amount'],
      ['T-1', '01/10/2019', 'Totals Party', 0.1], ['T-2', '02/10/2019', 'Totals Party', 0.2], ['T-3', '03/10/2019', 'Totals Party', '1,00,00,000.35'],
      ['T-4', '04/10/2019', 'Totals Party', 19.99], ['T-5', '05/10/2019', 'Somebody Else', 77],
    ]), 'totals.xlsx');
    body(await commit(s));
    const list = (q) => api.get(`${V}/old-data/records`).query({ party: 'Totals Party', ...q }).set(finance.auth);
    const sum = 10 + 20 + 1_000_000_035 + 1999;
    for (const page of [1, 2, 3]) {
      const r = await list({ limit: 2, page });
      expect(r.status).toBe(200);
      expect(r.body.meta.totals, `page ${page}`).toMatchObject({ count: 4, amount: sum, exact: true });
      expect(r.body.meta.byKind.receipt).toMatchObject({ count: 4, amount: sum });
      expect(r.body.data).toHaveLength(page === 3 ? 0 : 2);
    }
    const narrowed = await list({ from: '2019-10-03', limit: 1 });
    expect(narrowed.body.meta.totals).toMatchObject({ count: 2, amount: 1_000_000_035 + 1999 });
    expect(narrowed.body.data).toHaveLength(1);
    // Every row of the download (the same filter) is the same paise, added here as whole numbers.
    const csv = await api.get(`${V}/old-data/records/export`).query({ party: 'Totals Party' }).set(finance.auth);
    const lines = csv.text.replace(/^\uFEFF/, '').split(/\r\n/).filter(Boolean);
    expect(lines.length).toBe(5); // the heading and four rows
    const head = csvCells(lines[0]);
    const amounts = lines.slice(1).map((l) => csvCells(l)[head.indexOf('Amount')]);
    expect(amounts.sort()).toEqual(['0.10', '0.20', '10000000.35', '19.99']);
    const paise = amounts.reduce((n, t) => n + BigInt(t.replace('.', '')), 0n);
    expect(paise).toBe(BigInt(sum));
  });

  it('amounts and dates are read exactly, whatever the server\'s clock says: a date never moves a day, a rupee never becomes a float', () => {
    const paise = (s, o) => parseMoney(s, o);
    expect(paise('0.1').paise + paise('0.2').paise).toBe(30);
    expect(paise('19.99').paise).toBe(1999);
    expect(paise('999999999.99').paise).toBe(99_999_999_999);
    expect(paise('1,00,00,000.50').paise).toBe(1_000_000_050);
    expect(paise('  12 ').paise).toBe(1200);
    expect(paise('-0').paise).toBe(0);
    expect(paise('0').paise).toBe(0);
    for (const bad of ['1.005', '0.001', '99999999999.99', '1e21', '1 200', '12,50', '(500.00)', 'NaN', 'Infinity', '-Infinity', '0x10', '١٢', '1,2,3', '12.', '.5', '--5', '5-', '₹', 'Rs']) {
      expect(paise(bad).ok, bad).toBe(false);
    }
    expect(paise('(500.00)', { allowNegative: true }).paise).toBe(-50_000);
    // A date is read as written (day first), the same in every time zone of the world.
    const results = (zone) => {
      process.env.TZ = zone;
      const day = (raw, o) => { const r = parseDate(raw, { now: new Date('2027-01-01T00:00:00Z'), ...o }); return r.ok ? r.date : r.error.split('"')[2].trim().split('.')[0]; };
      return {
        offset: new Date(2019, 3, 5).getTimezoneOffset(),
        days: [day('01/02/03'), day('05/04/2019'), day('2019-04-05'), day('2019-04-05T23:30:00-08:00'), day('2019-04-05 00:00:00'), day('5-Apr-2019'), day('29/02/2024'), day('31/04/2024'), day('29/02/2023'),
          day(43560), day(60), day(0), day(-5), day(43560.99999), day('2019'), day('20190405'), day('01/13/2019'), day('12/25/19'), day(43561, { date1904: false }), day(42099, { date1904: true })],
        serials: [serialText(43560), serialText(43560.99999), serialText(43560.5), serialText(60), serialText(0), serialText(-1), serialText(42099, true)],
      };
    };
    const was = process.env.TZ;
    try {
      const zones = ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Pago_Pago', 'Pacific/Kiritimati'];
      const all = zones.map(results);
      expect(new Set(all.map((r) => r.offset)).size, 'the zones really differ').toBeGreaterThan(3);
      for (const r of all) {
        expect(r.days).toEqual(all[0].days);
        expect(r.serials).toEqual(all[0].serials);
      }
      expect(all[0].days.slice(0, 3)).toEqual(['2003-02-01', '2019-04-05', '2019-04-05']);
      expect(all[0].days[6]).toBe('2024-02-29');
      expect(all[0].days[7]).toMatch(/not a real date/);
      expect(all[0].days[8]).toMatch(/not a real date/);
      expect(all[0].days[9]).toBe('2019-04-05');
      expect(all[0].days[10]).toMatch(/not a date/);
      expect(all[0].days[11]).toMatch(/not a date/);
      expect(all[0].serials[0]).toBe('2019-04-05');
      expect(all[0].serials[1]).toBe('2019-04-05 23:59:59');
      expect(all[0].serials[3]).toBeNull();
    } finally {
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
  });

  it('a very long party name and a hostile cell are kept short and plain; the export neutralises every text column that could become a formula', async () => {
    const evil = ['=HYPERLINK("http://evil.example","x")', '+cmd|\' /c calc\'!A1', '-2+3', '@SUM(1+1)'];
    const rows = [['Invoice No', 'Date', 'Customer Name', 'Total', 'Description', 'Status']];
    evil.forEach((e, i) => rows.push([e, `0${i + 1}/08/2019`, i === 0 ? `${'N'.repeat(5_000)}` : evil[(i + 1) % 4], 100 + i, evil[(i + 2) % 4], evil[(i + 3) % 4]]));
    const s = await send('invoice', sheetFile(rows), 'evil.xlsx');
    const p = body(await preview(s));
    expect(JSON.stringify(p)).not.toContain('N'.repeat(500));
    const done = body(await commit(s));
    expect(done.counts.created).toBe(4);
    expect(done.notes.some((n) => /cut to 120 characters/.test(n.message))).toBe(true);
    const stored = await LegacyRecord.find({ tenantId: org.user.tenantId, uploadId: s.up }).setOptions(X).lean();
    expect(stored.every((r) => r.partyName.length <= 120 && (r.description || '').length <= 300)).toBe(true);
    const csv = await api.get(`${V}/old-data/records/export`).query({ uploadId: s.up }).set(finance.auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['cache-control']).toBe('private, no-store');
    expect(csv.headers['x-content-type-options']).toBe('nosniff');
    const text = csv.text;
    // Every cell that starts with a formula character has a quote in front of it, in every column, and no cell of the file starts with one.
    for (const e of evil) expect(text).toContain(`'${e.replace(/"/g, '""')}`);
    const cells = text.replace(/^\uFEFF/, '').split(/\r\n/).slice(1).filter(Boolean).flatMap(csvCells);
    expect(cells.filter((c) => /^[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c)), 'an unguarded cell').toEqual([]);
  });
});

describe('the customers and vendors of a sheet go through the existing import engine, with its rules', () => {
  it('a vendor whose PAN is not part of its GSTIN is turned down by the engine\'s own rule; a customer with a phone the company already has is skipped', async () => {
    const vendors = await send('vendor', sheetFile([['Name', 'Phone', 'GSTIN', 'PAN'], ['Clash Traders', '9840011111', '27AAPFU0939F1ZV', 'ABCDE1234F'], ['Fine Traders', '9840011112', '27AAPFU0939F1ZV', 'AAPFU0939F']]), 'vendors.xlsx');
    const p = body(await preview(vendors));
    const clash = p.rows.find((r) => r.data?.name === 'Clash Traders' || /Clash/.test(JSON.stringify(r.data)));
    expect(clash?.errors.join(' ')).toMatch(/PAN|GSTIN/);
    const done = body(await commit(vendors));
    expect(done.counts.created).toBeGreaterThanOrEqual(1);
    expect(done.counts.invalid).toBeGreaterThanOrEqual(1);
    const known = body(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Known One', phone: '9840022222' }), 201);
    const customers = await send('customer', sheetFile([['Name', 'Phone'], ['Known One Again', '9840022222'], ['Brand New', '9840022223']]), 'customers.xlsx');
    const c = body(await commit(customers));
    expect(c.counts).toMatchObject({ created: 1, skipped: 1 });
    expect(await Customer.countDocuments({ tenantId: org.user.tenantId, phone: '9840022222' })).toBe(1);
    expect(String((await Customer.findOne({ tenantId: org.user.tenantId, phone: '9840022222' })).name)).toBe(known.name);
  });
});

describe('a file that breaks the reader is the file\'s fault, said plainly, and remembered', () => {
  it('a workbook with one cell too long is refused in words (422), its file is marked unreadable, and the next look does not read it again', async () => {
    const long = book(A1, { sst: `<sst><si><t>${'a'.repeat(SHEET_LIMITS.textChars + 1)}</t></si></sst>` });
    const s = await send('invoice', long, 'toolong.xlsx');
    const r = await api.get(s.url('sheets')).set(finance.auth);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('OLDDATA_UNREADABLE');
    expect(r.body.error.message).toMatch(/32,767 characters/);
    const again = await preview(s);
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('OLDDATA_NOT_READABLE');
    const view = body(await api.get(`${V}/old-data/${s.up}`).set(finance.auth));
    expect(view.files[0]).toMatchObject({ readable: false });
    // It can still be filed as a paper.
    body(await api.post(s.url('file')).set(finance.auth).send({ reference: 'TOO-LONG', partyName: 'Long Cell Traders' }));
  });

  it('a workbook full of empty rows is answered in moments, and a request made at the same time is answered at once', async () => {
    const empty = book(`<worksheet><sheetData>${'<row r="1"></row>'.repeat(50_000)}<row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>`);
    const s = await send('invoice', empty, 'empty-rows.xlsx');
    const t0 = performance.now();
    const [reading, health] = await Promise.all([api.get(s.url('sheets')).set(finance.auth), api.get('/health')]);
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(reading.status).toBe(200);
    expect(health.status).toBeLessThan(500);
  });
});

/** A request through a real listening server: supertest's own server resets a connection that carries a few MB, which is the size of the answers this test is about. */
async function overHttp(method, path, who, payload) {
  const server = http.createServer(app);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { ...who.auth, 'Content-Type': 'application/json' }, body: payload ? JSON.stringify(payload) : undefined });
    const text = await res.text();
    return { status: res.status, size: text.length, data: text ? JSON.parse(text).data : undefined };
  } finally {
    server.close();
  }
}

describe('a long text in a sheet is shown short', () => {
  const SHOWN = LIMITS.glanceChars;
  const SCREENFUL = 60_000; // bytes: what a screen needs is a few KB; a file of 5 KB used to bring back megabytes
  const long = 'L'.repeat(30_000);
  const many = (tag, n) => Array.from({ length: n }, (_, i) => `${long}${tag}${i}`);

  it('the look at a sheet and the check of a register import carry the start of a long heading or cell, never all of it; the columns that fit are still found', async () => {
    const s = await send('invoice', sheetFile([
      ['Invoice No', 'Date', 'Customer Name', 'Total', ...many('H', 8)],
      ...Array.from({ length: 6 }, (_, r) => [`LT-${r}`, '05/04/2019', `${long}${r}`, '10.00', ...many(`R${r}-`, 8)]),
    ]), 'long-invoices.xlsx');
    const look = await overHttp('GET', s.url('sheets'), finance);
    expect(look.status).toBe(200);
    expect(look.size, 'the look at the sheet is a screenful, not the megabytes of text that are in the file').toBeLessThan(SCREENFUL);
    const [heads, first] = look.data.sheets[0].rows;
    expect(heads.cells.slice(0, 4)).toEqual(['Invoice No', 'Date', 'Customer Name', 'Total']); // what fits is untouched
    expect(first.cells.slice(0, 2)).toEqual(['LT-0', '05/04/2019']);
    for (const cell of [first.cells[2], heads.cells[4], first.cells[11]]) {
      expect(cell).toHaveLength(SHOWN + 1);
      expect(cell).toMatch(/^L+…$/);
    }
    const check = await overHttp('POST', s.url('import/preview'), finance, {});
    expect(check.status).toBe(200);
    expect(check.size).toBeLessThan(SCREENFUL);
    expect(check.data).toMatchObject({ total: 6, creates: 6, invalid: 0 }); // the whole text is what is read, whatever is shown
    expect(check.data.unmatched).toHaveLength(8);
    expect(check.data.unmatched.every((h) => h.length === SHOWN + 1)).toBe(true);
    expect(check.data.headers.slice(0, 4).map((h) => h.label)).toEqual(['Invoice No', 'Date', 'Customer Name', 'Total']);
    expect(check.data.headers.every((h) => h.label.length <= SHOWN + 1 && h.key.length <= SHOWN + 1)).toBe(true);
    // What is stored is what the import reads (the register's own rule of 120 characters for a party), never what was shown.
    body(await commit(s));
    const stored = await LegacyRecord.findOne({ tenantId: org.user.tenantId, uploadId: s.up, number: 'LT-0' }).setOptions(X).lean();
    expect(stored.partyName).toBe(long.slice(0, 120));
  });

  it('the check of customers carries the start of a long name, e-mail or heading, and the phone beside it whole', async () => {
    const s = await send('customer', sheetFile([
      ['Name', 'Phone', 'Email', ...many('C', 6)],
      ...Array.from({ length: 6 }, (_, r) => [`${long}${r}`, `9840077${String(r).padStart(3, '0')}`, `${long}${r}@example.com`, ...many(`D${r}-`, 6)]),
    ]), 'long-customers.xlsx');
    const look = await overHttp('GET', s.url('sheets'), finance);
    expect(look.status).toBe(200);
    expect(look.size).toBeLessThan(SCREENFUL);
    const check = await overHttp('POST', s.url('import/preview'), finance, {});
    expect(check.status).toBe(200);
    expect(check.size, 'the check of customers is a screenful too').toBeLessThan(SCREENFUL);
    expect(check.data.total).toBe(6);
    const [row] = check.data.rows;
    expect(row.data.phone).toBe('9840077000');
    expect(row.data.name).toHaveLength(SHOWN + 1);
    expect(check.data.headers.slice(0, 3).map((h) => h.label)).toEqual(['Name', 'Phone', 'Email']);
    for (const h of check.data.headers) expect(h.label.length).toBeLessThanOrEqual(SHOWN + 1);
    for (const h of check.data.unmatched) expect(h.length).toBeLessThanOrEqual(SHOWN + 1);
  });

  it('a text of exactly the length shown is left as it is, one more is cut, and never in the middle of an emoji', async () => {
    const exact = 'a'.repeat(SHOWN);
    const emoji = `${'b'.repeat(SHOWN - 1)}\u{1F600}${'c'.repeat(50)}`; // the two halves of the emoji would sit on either side of the cut
    const s = await send('other', sheetFile([['A', 'B', 'C'], [exact, `${exact}a`, emoji]]), 'edge.xlsx');
    const look = await overHttp('GET', s.url('sheets'), finance);
    const cells = look.data.sheets[0].rows[1].cells;
    expect(cells[0]).toBe(exact);
    expect(cells[1]).toBe(`${exact}…`);
    expect(cells[2]).toBe(`${'b'.repeat(SHOWN - 1)}…`);
  });
});

describe('nothing Old Data holds turns up where it may not', () => {
  const MARK = `ZQX${crypto.randomBytes(4).toString('hex')}`;

  it('a name, a party and an amount typed into an upload and a filing are in no list, feed, report, search, notice, link or log of anybody who is not Finance or the Super Admin', async () => {
    const s = await send('invoice', PDF, `${MARK}-file.pdf`, sales, { partyName: `${MARK} Traders`, period: `${MARK}-period`, note: `${MARK} note` });
    body(await api.post(s.url('file')).set(finance.auth).send({ docDate: '2019-04-05', partyName: `${MARK} Party`, amount: '7,77,777.77', reference: `${MARK}-REF`, note: `${MARK} filing` }));
    const sheet = await send('invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], [`${MARK}-INV`, '05/04/2019', `${MARK} Buyer`, '8,88,888.88']]), `${MARK}-sheet.xlsx`, staff);
    body(await commit(sheet));
    const back = await send('receipt', PDF, `${MARK}-back.pdf`, staff);
    body(await api.post(`${V}/old-data/${back.up}/status`).set(finance.auth).send({ status: 'returned', reason: `${MARK} please resend` }));
    const opened = body(await api.get(s.url('open')).set(finance.auth));
    const places = [
      '/dashboard', '/dashboard?range=month', '/search?q=' + MARK, '/notifications', '/audit-logs', '/auth/me', '/files/' + s.file, '/staff-report', `/staff-report/people/${sales.id}`, `/staff-report/people/${finance.id}`,
      `/staff-report/people/${finance.id}/history`, '/customers', '/users', '/billing/docs', '/payments', '/tasks', '/leads', '/notifications?unread=1',
    ];
    const watchers = { hr, branchAdmin, sales, staff, vendor };
    // The sender sees their own upload and the reason; nobody who is not a handler sees the filing, the paper's name beyond their own, or a link.
    const leaks = [];
    for (const [who, person] of Object.entries(watchers)) {
      for (const path of places) {
        const r = await api.get(`${V}${path}`).set(person.auth);
        const text = JSON.stringify(r.body) + JSON.stringify(r.headers);
        if (text.includes(MARK)) leaks.push(`${who} ${path}`);
        if (text.includes('7,77,777') || text.includes('777777') || text.includes('888888')) leaks.push(`${who} ${path} (amount)`);
        if (text.includes(new URL(opened.url, 'http://x').searchParams.get('sig'))) leaks.push(`${who} ${path} (link)`);
      }
    }
    expect(leaks).toEqual([]);
    // A person who may read the audit log but does not handle old data sees none of its rows, however the log is filtered.
    const auditor = await addMember(org, 'staff');
    const granted = body(await api.get(`${V}/users/${auditor.id}/features`).set(org.auth));
    body(await api.put(`${V}/users/${auditor.id}/features`).set(org.auth).send({ permissions: [...granted.effective, 'audit.view'] }));
    for (const query of [{}, { limit: 100 }, { entity: 'OldUpload' }, { entity: 'LegacyRecord' }, { q: 'old data' }, { q: 'Sent old data' }, { q: 'register' }, { userId: sales.id }, { userId: finance.id }]) {
      const r = await api.get(`${V}/audit-logs`).query(query).set(auditor.auth);
      expect(r.status, JSON.stringify(query)).toBe(200);
      expect(r.body.data.filter((x) => /^olddata\./.test(x.action) || ['OldUpload', 'LegacyRecord', 'OldImport'].includes(x.entity)), JSON.stringify(query)).toEqual([]);
    }
    // What the sender is meant to see: their own words, and (for a returned upload) the reason; never Finance's filing.
    const mine = JSON.stringify(body(await api.get(`${V}/old-data/mine`).set(sales.auth)));
    expect(mine).not.toContain('7,77,777');
    expect(mine).not.toContain(`${MARK} Party`);
    expect(mine).not.toContain(`${MARK}-REF`);
    const returned = JSON.stringify(body(await api.get(`${V}/old-data/mine`).set(staff.auth)));
    expect(returned).toContain(`${MARK} please resend`);
    // The notices that came from Old Data name nothing (they are read by people and pushed to phones).
    const notices = await Notification.find({ tenantId: org.user.tenantId, type: /^olddata\./ }).setOptions(X).lean();
    expect(notices.length).toBeGreaterThan(0);
    expect(JSON.stringify(notices)).not.toContain(MARK);
    expect(JSON.stringify(notices)).not.toMatch(/777777|888888|7,77,777|8,88,888/);
    // The audit trail of the whole flow: ids and counts, never a word the people typed.
    const trail = await AuditLog.find({ tenantId: org.user.tenantId, action: /^olddata\./ }).setOptions(X).lean();
    expect(trail.length).toBeGreaterThan(5);
    const text = JSON.stringify(trail.map((t) => [t.summary, t.changes]));
    expect(text).not.toContain(MARK);
    expect(text).not.toMatch(/777777|888888|7,77,777|8,88,888|Traders|Buyer/);
  });

  it('a backup downloaded by somebody who manages the settings but is not in Finance holds none of it: no table, no paper, no notice, no trace', async () => {
    const desk = body(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Settings Desk', worksLike: 'hr', permissions: ['settings.manage', 'olddata.upload'] }), 201);
    const email = mail('desk');
    const created = body(await api.post(`${V}/users`).set(org.auth).send({ name: 'Settings Desk', email, roleId: desk.id, password: PW }), 201);
    const person = { id: created.user.id, auth: bearer(body(await api.post(`${V}/auth/login`).send({ email, password: PW })).accessToken) };
    expect((await api.get(`${V}/backup/status`).set(person.auth)).status).toBe(200);
    expect((await api.get(`${V}/old-data`).set(person.auth)).status).toBe(403);
    // Something of each kind that Old Data keeps: an upload with a party, a filing, a register import, a returned upload (a notice), and the audit rows of all of it.
    const kept = await send('invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], [`${MARK}-BK`, '05/04/2019', `${MARK} Backup Party`, '4,44,444.44']]), `${MARK}-bk.xlsx`, sales, { partyName: `${MARK} Backup Party` });
    body(await commit(kept));
    body(await api.post(kept.url('file')).set(finance.auth).send({ reference: `${MARK}-BKREF`, partyName: `${MARK} Backup Party` }));
    const zipOf = async (who) => {
      const r = await api.get(`${V}/backup/download?files=1`).set(who.auth).buffer(true).parse(binary);
      expect(r.status).toBe(200);
      return unzipSync(new Uint8Array(r.body));
    };
    const text = (z) => Object.entries(z).map(([name, bytes]) => {
      if (!/\.xlsx$/.test(name)) return /\.json$/.test(name) ? strFromU8(bytes) : '';
      const inner = unzipSync(bytes); // the workbook of the backup: its texts
      return Object.values(inner).map((b) => strFromU8(b)).join('\n');
    }).join('\n');
    const whole = await zipOf(org);
    expect(text(whole)).toContain(MARK); // the control: the Super Admin's backup does hold it (so the check below can see it)
    expect(Object.keys(whole).some((k) => k.startsWith('files/olddata.file/'))).toBe(true);
    const theirs = await zipOf(person);
    expect(text(theirs)).not.toContain(MARK);
    expect(text(theirs)).not.toMatch(/4,44,444|444444/);
    for (const table of ['olduploads', 'legacyrecords', 'oldimports']) expect(JSON.parse(strFromU8(theirs[`data/${table}.json`])), table).toEqual([]);
    expect(Object.keys(theirs).filter((k) => k.startsWith('files/olddata.file/'))).toEqual([]);
    const audit = JSON.parse(strFromU8(theirs['data/auditlogs.json']));
    const notices = JSON.parse(strFromU8(theirs['data/notifications.json']));
    expect(audit.length).toBeGreaterThan(5); // the rest of the company's trail is there
    expect(audit.filter((r) => /^olddata\./.test(r.action))).toEqual([]);
    expect(notices.filter((r) => /^olddata\./.test(r.type))).toEqual([]);
    expect(JSON.parse(strFromU8(whole['data/auditlogs.json'])).some((r) => /^olddata\./.test(r.action))).toBe(true);
    // The files of the backup: nothing of this company's old data is among them, whatever they are called.
    expect(Object.keys(theirs).some((k) => k.includes(MARK))).toBe(false);
  });

  it('the server log lines of a broken spreadsheet carry the kind of error and an id, never the text of the file', async () => {
    const lines = [];
    const { logger } = await import('../src/utils/logger.js');
    const spy = vi.spyOn(logger, 'warn').mockImplementation((...args) => { lines.push(JSON.stringify(args)); });
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation((...args) => { lines.push(JSON.stringify(args)); });
    try {
      const secret = `${MARK}-log-text`;
      const broken = book(cellXml(' t="inlineStr"', `<is><t>${secret}</t></is>`), { styles: '<styleSheet><!DOCTYPE x></styleSheet>' });
      const s = await send('invoice', broken, `${secret}.xlsx`);
      expect((await api.get(s.url('sheets')).set(finance.auth)).status).toBe(422);
    } finally {
      spy.mockRestore();
      errorSpy.mockRestore();
    }
    expect(lines.join('\n')).not.toContain(MARK);
  });
});

describe('nothing the module answers is a crash', () => {
  const routes = router.stack.filter((l) => l.route && typeof l.route.path === 'string' && l.route.path.startsWith('/old-data'))
    .flatMap((l) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), l.route.path]));

  it('every route, asked nonsense in every place (ids, query, body), answers with a 4xx and a JSON error, never a 500', async () => {
    const s = await send('invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], ['F-1', '05/04/2019', 'Fuzz', 1]]), 'fuzz.xlsx');
    const ids = [NOBODY, 'x', '0', 'null', '%00', 'undefined', '{}', '-1', 'a'.repeat(300)];
    const bodies = [[], 'text', null, 7, true, { status: { $ne: 'x' } }, { sheet: 'a' }, { sheet: -1 }, { sheet: 1e9 }, { headerRow: 0 }, { mapping: [] }, { mapping: { date: { $gt: '' } } }, { mapping: { 'bad key': 'x' } },
      { reason: 'x'.repeat(100_000) }, { amount: { $gt: 0 } }, { amount: 'NaN' }, { docDate: '2019-13-45' }, { partyName: ['a'] }, { fileIds: 'x' }, { fileIds: [NOBODY, NOBODY] }, JSON.parse('{"__proto__":{"polluted":true},"kind":"invoice"}'), { a: { b: { c: { d: { e: 1 } } } } }];
    const queries = ['page=abc', 'page=-1', 'page=99999999999', 'limit=0', 'limit=100000', 'limit=1.5', 'from=2019-13-45', 'to=yesterday', 'q[]=a&q[]=b', 'q[$ne]=a', 'status[$ne]=received', 'kind=nonsense', 'sort=__proto__', 'uploaderId=x', 'amount=1e999', `q=${'a'.repeat(5_000)}`, 'q=%00', 'reference=%5B', 'party=.*'];
    const bad = [];
    let asked = 0;
    for (const [method, path] of routes) {
      const reads = ['GET', 'DELETE'].includes(method);
      for (const who of [finance, sales]) {
        const make = (id, qs) => {
          const url = `${V}${path.replace(':id', id === NOBODY ? s.up : id).replace(':fileId', id === NOBODY ? s.file : id).replace(':batchId', id)}${qs ? `?${qs}` : ''}`;
          return api[method.toLowerCase()](url).set(who.auth);
        };
        // A person the gate shuts out is told so before an id, a query or a body is looked at: one ask shows it, and the rest would be the same answer.
        if (who === sales) {
          const gate = await make(NOBODY, '').send(reads ? undefined : {});
          asked += 1;
          if (gate.status === 403) continue;
        }
        // A route with no id in it is asked once; a query is read by the routes that list (the module reads no query anywhere else); a body by the routes that write.
        for (const id of /:(id|fileId|batchId)/.test(path) ? ids : [NOBODY]) {
          const r = await make(id, '').send(reads ? undefined : {});
          asked += 1;
          if (r.status >= 500) bad.push(`${who === finance ? 'finance' : 'sales'} ${method} ${path} id=${id.slice(0, 20)} → ${r.status}`);
        }
        if (method === 'GET') {
          for (const qs of queries) {
            const r = await make(NOBODY, qs);
            asked += 1;
            if (r.status >= 500) bad.push(`${who === finance ? 'finance' : 'sales'} ${method} ${path}?${qs.slice(0, 30)} → ${r.status}`);
          }
        }
        if (!reads) {
          for (const b of bodies) {
            const r = await make(NOBODY, '').set('Content-Type', 'application/json').send(JSON.stringify(b));
            asked += 1;
            if (r.status >= 500) bad.push(`${who === finance ? 'finance' : 'sales'} ${method} ${path} body=${JSON.stringify(b).slice(0, 40)} → ${r.status}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(asked).toBeGreaterThan(routes.length * 2); // it did ask (a sweep that asked nothing would pass too)
    expect(({}).polluted).toBeUndefined();
  }, 240_000);
});
