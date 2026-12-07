import { describe, it, expect } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { backupDue, clean, flatten } from '../src/modules/backup/service.js';
import { buildXlsx, colName, sheetNames } from '../src/modules/backup/xlsx.js';

useTestApp();

const { EJSON } = mongoose.mongo.BSON;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const unzip = (buf) => unzipSync(new Uint8Array(buf));

describe('backup helpers', () => {
  it('drops credential fields at any depth and flattens nested records', () => {
    const id = new mongoose.Types.ObjectId();
    const doc = clean({ _id: id, name: 'A', passwordHash: 'x', meta: { appSecret: 's', keep: 1 }, list: [{ tokenHash: 't', n: 2 }] });
    expect(doc).toEqual({ _id: id, name: 'A', meta: { keep: 1 }, list: [{ n: 2 }] });
    expect(flatten({ _id: id, a: { b: 1, c: new Date('2026-01-02T00:00:00Z') }, tags: ['x', 'y'], items: [{ q: 1 }], none: null }))
      .toEqual({ _id: String(id), 'a.b': 1, 'a.c': '2026-01-02T00:00:00.000Z', tags: 'x, y', items: '[{"q":1}]', none: '' });
  });

  it('writes a valid workbook', () => {
    expect([colName(0), colName(25), colName(26), colName(701)]).toEqual(['A', 'Z', 'AA', 'ZZ']);
    expect(sheetNames(['leads', 'Leads', 'a/b', 'x'.repeat(40)])).toEqual(['leads', 'Leads 2', 'a b', 'x'.repeat(31)]);
    const files = unzip(Buffer.from(buildXlsx([{ name: 'leads', columns: ['name', 'value', 'won'], rows: [['Asha & Co <1>', 1250, true]] }])));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
    expect(sheet).toContain('Asha &amp; Co &lt;1&gt;');
    expect(sheet).toContain('<c r="B2"><v>1250</v></c>');
    expect(sheet).toContain('<c r="C2" t="b"><v>1</v></c>');
  });

  it('asks for the month-end backup from the 25th to the 5th', () => {
    expect(backupDue('2026-12-10', null)).toEqual({ due: false, month: null });
    expect(backupDue('2026-12-26', null)).toEqual({ due: true, month: '2026-12' });
    expect(backupDue('2026-12-26', '2026-12-25T10:00:00Z')).toEqual({ due: false, month: '2026-12' });
    expect(backupDue('2027-01-03', '2026-12-20T10:00:00Z')).toEqual({ due: true, month: '2026-12' });
  });
});

describe('backup download', () => {
  it("contains the organization's own data only, without passwords", async () => {
    const a = await newOrg('Backup');
    const b = await newOrg('Other');
    await api.post('/api/v1/leads').set(a.auth).send({ firstName: 'Mine', phone: '9876500001' });
    await api.post('/api/v1/leads').set(b.auth).send({ firstName: 'Theirs', phone: '9876500002' });
    const r = await api.get('/api/v1/backup/download').set(a.auth).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toMatch(/backup-\d{4}-\d{2}-\d{2}\.zip/);
    const z = unzip(r.body);
    expect(Object.keys(z)).toEqual(expect.arrayContaining(['README.txt', 'organization.json', 'backup.xlsx', 'data/leads.json', 'data/users.json']));
    expect(Object.keys(z)).not.toContain('data/sessions.json');
    const leads = EJSON.parse(strFromU8(z['data/leads.json']));
    expect(leads.map((l) => l.firstName)).toEqual(['Mine']);
    const users = strFromU8(z['data/users.json']);
    expect(users).toContain(a.email);
    expect(users).not.toMatch(/passwordHash|\$2[aby]\$/);
    const book = unzip(Buffer.from(z['backup.xlsx']));
    const sheets = Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])).join('');
    expect(sheets).toContain('Mine');
    expect(sheets).not.toContain('Theirs');

    const status = await api.get('/api/v1/backup/status').set(a.auth);
    expect(status.body.data.last).toMatchObject({ by: a.user.name, withFiles: false });
    expect(status.body.data.last.rows).toBeGreaterThan(1);
    expect(status.body.data.tables).toContain('leads');
  });

  it('adds uploaded files when asked, and is only for organization admins', async () => {
    const a = await newOrg('BackupFiles');
    const up = await api.post('/api/v1/files').set(a.auth).field('purpose', 'test.photo').attach('file', PNG, { filename: 'dot.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    const r = await api.get('/api/v1/backup/download?files=1').set(a.auth).buffer(true).parse(binary);
    const z = unzip(r.body);
    const name = Object.keys(z).find((k) => k.startsWith('files/test.photo/'));
    expect(name).toMatch(/dot\.png$/);
    expect(Buffer.from(z[name]).equals(PNG)).toBe(true);
    const sales = await addMember(a, 'sales_executive');
    expect((await api.get('/api/v1/backup/download').set(sales.auth)).status).toBe(403);
    expect((await api.get('/api/v1/backup/status').set(sales.auth)).status).toBe(403);
  });
});
