import { describe, it, expect, beforeAll } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject, Customer, AuditLog, Notification } from '../src/models/index.js';
import { OldUpload, LegacyRecord, OldImport } from '../src/modules/olddata/models.js';
import { backupFilters } from '../src/modules/olddata/backup.js';
import { sheetFile, PDF } from './olddata-fixtures.js';

useTestApp();

/** Old Data and the company-wide tools: the backup, "Delete old data", and a sender who deletes their own account. */
const V = '/api/v1';
const X = { crossTenant: true };
const PW = 'Passw0rd!';
const { EJSON } = mongoose.mongo.BSON;
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const body = (r, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};
const sendFile = (who, buffer, name) => api.post(`${V}/files`).set(who.auth).field('purpose', 'olddata.file').field('name', name).attach('file', buffer, name);
async function send(who, kind, buffer, name) {
  const f = body(await sendFile(who, buffer, name), 201);
  const up = body(await api.post(`${V}/old-data`).set(who.auth).send({ kind, fileIds: [f.id], partyName: 'Secret Party Name' }), 201);
  return { up: up.id, file: f.id };
}

let org, finance, sales, other, otherFinance, mine, theirs;

beforeAll(async () => {
  org = await newOrg('OldData');
  await setOrgPlan(org, 'enterprise');
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  other = await newOrg('OldDataNeighbour');
  await setOrgPlan(other, 'enterprise');
  otherFinance = await addMember(other, 'finance');
  mine = await send(sales, 'receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 100, 'BK1']]), 'mine.xlsx');
  body(await api.post(`${V}/old-data/${mine.up}/files/${mine.file}/import/commit`).set(finance.auth).send({}));
  const second = await send(sales, 'invoice', PDF, 'paper.pdf');
  body(await api.post(`${V}/old-data/${second.up}/files/${second.file}/file`).set(finance.auth).send({ reference: 'KEEP-1', partyName: 'Archive Party' }));
  theirs = await send(otherFinance, 'receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 555, 'THEIRS1']]), 'theirs.xlsx');
  body(await api.post(`${V}/old-data/${theirs.up}/files/${theirs.file}/import/commit`).set(otherFinance.auth).send({}));
});

describe('the backup', () => {
  it('holds the company\'s own old data (uploads, register, imports and the files with ?files=1), never another company\'s', async () => {
    const r = await api.get(`${V}/backup/download?files=1`).set(org.auth).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    const z = unzipSync(new Uint8Array(r.body));
    const table = (name) => EJSON.parse(strFromU8(z[`data/${name}.json`]));
    expect(Object.keys(z)).toEqual(expect.arrayContaining(['data/olduploads.json', 'data/legacyrecords.json', 'data/oldimports.json']));
    expect(table('olduploads')).toHaveLength(2);
    expect(table('legacyrecords').map((x) => x.number)).toEqual(['BK1']);
    expect(table('oldimports')).toHaveLength(1);
    expect(JSON.stringify(table('legacyrecords'))).not.toContain('THEIRS1');
    const files = Object.keys(z).filter((k) => k.startsWith('files/olddata.file/'));
    expect(files).toHaveLength(2);
    expect(files.some((k) => /paper\.pdf$/.test(k))).toBe(true);
  });

  it('leaves Old Data out for a downloader who does not hold olddata.manage: the tables empty, no files, traces or notices', async () => {
    const without = { permissions: new Set(['settings.manage']), tenantId: org.user.tenantId };
    const holder = { permissions: new Set(['olddata.manage']), tenantId: org.user.tenantId };
    const none = { _id: { $in: [] } };
    for (const model of ['OldUpload', 'LegacyRecord', 'OldImport']) {
      expect(await backupFilters[model](without)).toEqual(none);
      expect(await backupFilters[model](holder)).toEqual({});
    }
    expect(await backupFilters.FileObject(without)).toEqual({ purpose: { $not: /^olddata\./ } });
    expect(await backupFilters.AuditLog(without)).toEqual({ $nor: [{ action: /^olddata\./ }] });
    expect(await backupFilters.Notification(without)).toEqual({ type: { $not: /^olddata\./ } });
    for (const model of ['FileObject', 'AuditLog', 'Notification']) expect(await backupFilters[model](holder)).toEqual({});
    // The filters really leave the rows out when they are read the way the backup reads them.
    expect(await OldUpload.countDocuments({ tenantId: org.user.tenantId, ...none }).setOptions({ withDeleted: true })).toBe(0);
    expect(await FileObject.countDocuments({ tenantId: org.user.tenantId, ...(await backupFilters.FileObject(without)) }).setOptions({ withDeleted: true })).toBe(
      await FileObject.countDocuments({ tenantId: org.user.tenantId, purpose: { $not: /^olddata\./ } }).setOptions({ withDeleted: true }),
    );
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, ...(await backupFilters.AuditLog(without)) })).toBe(
      await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: { $not: /^olddata\./ } }),
    );
    expect(await Notification.countDocuments({ tenantId: org.user.tenantId, type: { $regex: /^olddata\./ } }).setOptions(X)).toBeGreaterThan(0);
  });
});

describe('delete my account', () => {
  it('a sender who deletes their account leaves what they sent with Finance, under "Deleted user"', async () => {
    const leaver = await addMember(org, 'technician');
    const a = await send(leaver, 'other', PDF, 'leaver.pdf');
    body(await api.post(`${V}/old-data/${a.up}/files/${a.file}/file`).set(finance.auth).send({ reference: 'LEAVER-1' }));
    const before = body(await api.get(`${V}/old-data/${a.up}`).set(finance.auth));
    expect(before.uploader.name).toMatch(/technician/);
    expect((await api.post(`${V}/account/delete`).set(leaver.auth).send({ password: PW })).status).toBe(200);
    const after = body(await api.get(`${V}/old-data/${a.up}`).set(finance.auth));
    expect(after.uploader.name).toBe('Deleted user');
    expect(after.files[0].filed).toMatchObject({ reference: 'LEAVER-1' });
    // Still opens, and the archive row stays.
    expect((await api.get(`${V}/old-data/${a.up}/files/${a.file}/open`).set(finance.auth)).status).toBe(200);
    const archive = body(await api.get(`${V}/old-data/archive`).query({ reference: 'LEAVER-1' }).set(finance.auth).then((x) => ({ ...x, body: { data: x.body.data } })));
    expect(archive).toHaveLength(1);
    // The row in the database no longer carries the person's name.
    const row = await OldUpload.findById(a.up).setOptions(X).lean();
    expect(row.uploaderName).toBe('Deleted user');
    expect(await OldUpload.countDocuments({ tenantId: org.user.tenantId, uploaderId: leaver.id })).toBe(1);
  });
});

describe('Delete old data (Settings)', () => {
  it('is a category of its own, for the Super Admin only; it removes the uploads, the archive, the register and the files, of this company alone', async () => {
    const cats = body(await api.get(`${V}/data/wipe`).set(org.auth));
    const cat = cats.find((c) => c.key === 'olddata');
    expect(cat).toMatchObject({ key: 'olddata', label: expect.stringMatching(/Old data/) });
    expect(cat.count).toBeGreaterThan(0);
    expect((await api.get(`${V}/data/wipe`).set(finance.auth)).status).toBe(403);
    expect((await api.post(`${V}/data/wipe`).set(finance.auth).send({ what: ['olddata'], password: PW, confirm: 'DELETE' })).status).toBe(403);
    const customers = await Customer.countDocuments({ tenantId: org.user.tenantId }).setOptions({ withDeleted: true });
    const before = await FileObject.countDocuments({ tenantId: org.user.tenantId, purpose: 'olddata.file' }).setOptions({ ...X, withDeleted: true });
    expect(before).toBeGreaterThan(0);
    const r = body(await api.post(`${V}/data/wipe`).set(org.auth).send({ what: ['olddata'], password: PW, confirm: 'DELETE' }));
    expect(r.removed).toMatchObject({ OldUpload: expect.any(Number), LegacyRecord: 1, OldImport: 1 });
    expect(await OldUpload.countDocuments({ tenantId: org.user.tenantId }).setOptions({ withDeleted: true })).toBe(0);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId }).setOptions({ withDeleted: true })).toBe(0);
    expect(await OldImport.countDocuments({ tenantId: org.user.tenantId })).toBe(0);
    expect(await FileObject.countDocuments({ tenantId: org.user.tenantId, purpose: 'olddata.file', 'ref.kind': 'OldUpload' }).setOptions({ ...X, withDeleted: true })).toBe(0);
    expect(await Customer.countDocuments({ tenantId: org.user.tenantId }).setOptions({ withDeleted: true })).toBe(customers);
    // The other company kept every bit of its own.
    expect(await OldUpload.countDocuments({ tenantId: other.user.tenantId })).toBe(1);
    expect(await LegacyRecord.countDocuments({ tenantId: other.user.tenantId })).toBe(1);
    expect((await api.get(`${V}/old-data`).set(otherFinance.auth)).body.data).toHaveLength(1);
    expect((await api.get(`${V}/old-data`).set(finance.auth)).body.data).toEqual([]);
  });
});
