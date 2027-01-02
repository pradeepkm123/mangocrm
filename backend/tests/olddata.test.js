import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject, AuditLog, Notification } from '../src/models/index.js';
import { OldUpload, LegacyRecord } from '../src/modules/olddata/models.js';
import { RATE_CAPS, LIMITS } from '../src/modules/olddata/catalog.js';
import { UPLOAD_QUOTA } from '../src/services/files.service.js';
import { sheetFile, makeZip, PDF, PNG, JPEG, exeFile, SVG, HTML } from './olddata-fixtures.js';

useTestApp();

/**
 * Old Data (docs/modules/olddata.md): sending papers in, who sees what, how Finance works through them (open, return, file, delete),
 * what the audit trail says, the file registry's verdicts, the limits and the quotas.
 */

const V = '/api/v1';
const X = { crossTenant: true };
const body = (r, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};

/** POST /files as the browser does it: the file, its purpose and its own name. */
const sendFile = (who, buffer, name, purpose = 'olddata.file') => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).field('name', name).attach('file', buffer, name);
const stored = async (who, buffer, name) => body(await sendFile(who, buffer, name), 201).id;
/** Files stored, then one upload naming them. */
async function upload(who, files, fields = {}) {
  const fileIds = [];
  for (const [buffer, name] of files) fileIds.push(await stored(who, buffer, name));
  return api.post(`${V}/old-data`).set(who.auth).send({ kind: 'invoice', fileIds, ...fields });
}

let org, admin, finance, sales, hr, tech, staff;
let other, otherFinance;

beforeAll(async () => {
  org = await newOrg('Old');
  await setOrgPlan(org, 'enterprise');
  admin = { ...org, id: org.user.id };
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  hr = await addMember(org, 'hr');
  tech = await addMember(org, 'technician');
  staff = await addMember(org, 'staff');
  other = await newOrg('Neighbour');
  await setOrgPlan(other, 'enterprise');
  otherFinance = await addMember(other, 'finance');
});

describe('meta', () => {
  it('tells every staff login what can be sent, and who can handle it', async () => {
    for (const who of [admin, finance, sales, hr, tech, staff]) {
      const m = body(await api.get(`${V}/old-data/meta`).set(who.auth));
      expect(m.kinds.map((k) => k.key)).toEqual(['receipt', 'invoice', 'customer', 'vendor', 'ledger', 'other']);
      expect(m.kinds.find((k) => k.key === 'customer').reads).toBe('live');
      expect(m.kinds.find((k) => k.key === 'ledger').reads).toBe('register');
      expect(m.kinds.find((k) => k.key === 'other').reads).toBeNull();
      expect(m.formats.extensions).toEqual(expect.arrayContaining(['pdf', 'xlsx', 'xls', 'csv', 'jpg', 'png', 'heic', 'docx', 'ods', 'txt']));
      expect(m.formats.extensions).not.toEqual(expect.arrayContaining(['svg', 'html', 'js', 'exe', 'zip']));
      expect(m.limits.files).toBe(LIMITS.files);
      expect(m.limits.fileBytes).toBe(LIMITS.fileBytes);
      expect(m.limits.fileBytes).toBeLessThanOrEqual(25 * 1024 * 1024);
      expect(m.upload).toEqual({ purpose: 'olddata.file', fileField: 'file', nameField: 'name' });
      expect(m.canHandle).toBe(who === admin || who === finance);
      expect(m.liveBooks).toMatch(/read only/);
    }
  });

  it('is only for a signed-in staff login', async () => {
    expect((await api.get(`${V}/old-data/meta`)).status).toBe(401);
    expect((await api.post(`${V}/old-data`).send({})).status).toBe(401);
  });
});

describe('sending files in', () => {
  it('a sales person sends a PDF and a spreadsheet, and sees them by name, size and status only', async () => {
    const sheet = sheetFile([['Date', 'Amount'], ['05/04/2019', '100']]);
    const res = await upload(sales, [[PDF, 'April receipts.pdf'], [sheet, 'April.xlsx']], { kind: 'receipt', partyName: 'Ravi   Traders', period: 'Apr 2019', note: 'From the old shop' });
    const up = body(res, 201);
    expect(up).toMatchObject({ kind: 'receipt', kindLabel: 'Payment receipt', partyName: 'Ravi Traders', period: 'Apr 2019', status: 'received', canWithdraw: true, returnReason: null });
    expect(up.files).toEqual([
      { name: 'April receipts.pdf', ext: 'pdf', mime: 'application/pdf', size: PDF.length },
      { name: 'April.xlsx', ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: sheet.length },
    ]);
    // Nothing they could use to read it back: no file ids, no link.
    expect(JSON.stringify(up)).not.toMatch(/fileId|url|uploader|handledBy/);
    const mine = await api.get(`${V}/old-data/mine`).set(sales.auth);
    expect(mine.body.data.map((u) => u.id)).toContain(up.id);
    expect(mine.body.meta).toMatchObject({ page: 1 });
    // Somebody else's list is their own.
    expect((await api.get(`${V}/old-data/mine`).set(staff.auth)).body.data.map((u) => u.id)).not.toContain(up.id);
  });

  it('an uploader cannot read an upload back, not even their own, and cannot use any handling route', async () => {
    const up = body(await upload(sales, [[PDF, 'own.pdf']]), 201);
    for (const [method, path, send] of [
      ['get', `/old-data/${up.id}`],
      ['get', '/old-data'],
      ['get', '/old-data/archive'],
      ['get', '/old-data/records'],
      ['get', '/old-data/records/export'],
      ['post', `/old-data/${up.id}/status`, { status: 'in_review' }],
      ['delete', `/old-data/${up.id}`],
      ['get', `/old-data/${up.id}/files/${new mongoose.Types.ObjectId()}/open`],
    ]) {
      const r = await api[method](`${V}${path}`).set(sales.auth).send(send);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body.error.message).toMatch(/olddata\.manage/);
    }
  });

  it('checks the body: a kind, 1 to 20 files, no unknown fields, clean text', async () => {
    const id = await stored(sales, PDF, 'a.pdf');
    const post = (send) => api.post(`${V}/old-data`).set(sales.auth).send(send);
    expect((await post({ fileIds: [id] })).status).toBe(422);
    expect((await post({ kind: 'payroll', fileIds: [id] })).status).toBe(422);
    expect((await post({ kind: 'invoice', fileIds: [] })).status).toBe(422);
    expect((await post({ kind: 'invoice', fileIds: [id], status: 'filed' })).status).toBe(422);
    expect((await post({ kind: 'invoice', fileIds: [id], partyName: 'x'.repeat(121) })).status).toBe(422);
    const many = Array.from({ length: LIMITS.files + 1 }, () => String(new mongoose.Types.ObjectId()));
    const tooMany = await post({ kind: 'invoice', fileIds: many });
    expect(tooMany.status).toBe(422);
    expect(JSON.stringify(tooMany.body)).toMatch(/At most 20 files/);
    expect((await post({ kind: 'invoice', fileIds: ['nope'] })).status).toBe(422);
    const dup = await post({ kind: 'invoice', fileIds: [id, id] });
    expect(dup.status).toBe(400);
    const ok = body(await post({ kind: 'invoice', fileIds: [id], partyName: '  Anu\u0000 \n Stores  ', note: 'line one\nline two\u0007' }), 201);
    expect(ok.partyName).toBe('Anu Stores');
    expect(ok.note).toBe('line one\nline two');
  });

  it('takes up to 20 files in one upload', async () => {
    const ids = [];
    for (let i = 0; i < LIMITS.files; i += 1) ids.push(await stored(staff, PDF, `scan-${i}.pdf`));
    const up = body(await api.post(`${V}/old-data`).set(staff.auth).send({ kind: 'other', fileIds: ids }), 201);
    expect(up.files).toHaveLength(LIMITS.files);
  });

  it('refuses files that are not the sender\'s own, or are already part of an upload', async () => {
    const mineId = await stored(sales, PDF, 'mine.pdf');
    const r = await api.post(`${V}/old-data`).set(staff.auth).send({ kind: 'invoice', fileIds: [mineId] });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/only attach files you uploaded/);
    body(await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [mineId] }), 201);
    const again = await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [mineId] });
    expect(again.status).toBe(409);
    // A file of another purpose cannot be put in an upload.
    const photo = body(await sendFile(sales, PNG, 'p.png', 'product.photo'), 201).id;
    expect((await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [photo] })).status).toBe(400);
  });

  it('two presses of the same upload make one (the files are claimed once)', async () => {
    const id = await stored(sales, PDF, 'twice.pdf');
    const send = () => api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [id] });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await OldUpload.countDocuments({ tenantId: org.user.tenantId, 'files.fileId': new mongoose.Types.ObjectId(id) })).toBe(1);
  });
});

describe('what may be uploaded', () => {
  it('only the purpose olddata.file, and only by people who can send old data', async () => {
    expect((await sendFile(sales, PDF, 'a.pdf', 'olddata.other')).status).toBe(403);
    expect((await sendFile(sales, PDF, 'a.pdf', 'olddata.')).status).toBe(403);
    // The ordinary upload list does not take an old-data type either.
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(32)]);
    expect((await sendFile(sales, heic, 'x.heic', 'product.photo')).status).toBe(400);
    expect((await sendFile(sales, heic, 'x.heic')).status).toBe(201);
  });

  it('accepts each kind of file on the list, checked from its bytes, and keeps the real type', async () => {
    const docx = makeZip([{ name: '[Content_Types].xml', data: '<x/>' }, { name: 'word/document.xml', data: '<w/>' }]);
    for (const [buffer, name, mime] of [
      [PDF, 'a.pdf', 'application/pdf'],
      [JPEG, 'a.jpg', 'image/jpeg'],
      [PNG, 'a.png', 'image/png'],
      [Buffer.from('a,b\n1,2\n'), 'a.csv', 'text/csv'],
      [Buffer.from('notes'), 'a.txt', 'text/plain'],
      [sheetFile([['a']]), 'a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      [docx, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ]) {
      const f = body(await sendFile(staff, buffer, name), 201);
      expect(f.mime, name).toBe(mime);
      expect(f.url).toBeNull();
      expect(f.purpose).toBe('olddata.file');
    }
  });

  it('refuses disguised and dangerous files; a kind that is not accepted says what is', async () => {
    const zipped = makeZip([{ name: 'a.txt', data: 'x' }]);
    for (const [buffer, name] of [[SVG, 'logo.svg'], [HTML, 'page.html'], [exeFile(), 'setup.exe'], [Buffer.from('echo'), 'run.bat'], [Buffer.from('echo'), 'run.sh'], [zipped, 'all.zip'], [Buffer.from('x'), 'noextension']]) {
      const r = await sendFile(sales, buffer, name);
      expect(r.status, name).toBe(415);
      expect(r.body.error.code, name).toBe('OLDDATA_FORMAT');
      expect(r.body.error.message, name).toMatch(/Accepted: PDF, Excel/);
    }
    for (const [buffer, name] of [[exeFile(), 'invoice.pdf'], [zipped, 'ledger.xlsx'], [PDF, 'invoice.pdf.exe'], [PDF, 'invoice.exe.pdf'], [PNG, 'ledger.pdf']]) {
      const r = await sendFile(sales, buffer, name);
      expect(r.status, name).toBe(415);
      expect(r.body.error.code, name).toBe('OLDDATA_FORMAT');
    }
    expect((await sendFile(sales, Buffer.alloc(0), 'empty.pdf')).status).toBe(400);
  });

  it('a file over the limit is told plainly (413), not "something went wrong"', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(LIMITS.fileBytes + 1024)]);
    const r = await sendFile(sales, big, 'big.pdf');
    expect(r.status).toBe(413);
    expect(['FILE_TOO_LARGE', 'OLDDATA_TOO_LARGE']).toContain(r.body.error.code);
    // Exactly at the limit is taken.
    const edge = Buffer.concat([PDF, Buffer.alloc(LIMITS.fileBytes - PDF.length - 1024)]);
    expect((await sendFile(sales, edge, 'edge.pdf')).status).toBe(201);
  });

  it('cleans the name: no path, no control or direction characters; the name sent in its own field wins (a non-English name)', async () => {
    const a = body(await sendFile(sales, PDF, 'C:\\fakepath\\..\\sc\u202Ean.pdf'), 201);
    expect(a.name).toBe('scan.pdf');
    const b = body(await sendFile(sales, PDF, 'रसीद 2019.pdf'), 201);
    expect(b.name).toBe('रसीद 2019.pdf');
    const f = await FileObject.findById(b.id).setOptions(X).lean();
    expect(f.name).toBe('रसीद 2019.pdf');
  });

  it('a person quota: files waiting for an upload are limited', async () => {
    const who = await addMember(org, 'staff');
    const keep = { ...UPLOAD_QUOTA.olddata.unattached };
    UPLOAD_QUOTA.olddata.unattached.files = 2;
    try {
      await stored(who, PDF, '1.pdf');
      await stored(who, PDF, '2.pdf');
      const r = await sendFile(who, PDF, '3.pdf');
      expect(r.status).toBe(429);
      expect(r.body.error.code).toBe('UPLOAD_LIMIT');
    } finally {
      Object.assign(UPLOAD_QUOTA.olddata.unattached, keep);
    }
  });
});

describe('the file registry (GET /files/:id) for an old-data file', () => {
  it('before it is sent only the uploader knows it (and with no link); afterwards nobody but Finance is told of it, and Finance is sent to the opener', async () => {
    const id = await stored(sales, PDF, 'reg.pdf');
    const seen = body(await api.get(`${V}/files/${id}`).set(sales.auth));
    expect(seen).toMatchObject({ id, purpose: 'olddata.file', url: null });
    expect((await api.get(`${V}/files/${id}`).set(staff.auth)).status).toBe(404);
    expect((await api.get(`${V}/files/${id}`).set(finance.auth)).status).toBe(404);
    // The sender may take a file back before sending (as for any upload).
    const spare = await stored(sales, PDF, 'spare.pdf');
    expect((await api.delete(`${V}/files/${spare}`).set(sales.auth)).status).toBe(204);

    body(await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'invoice', fileIds: [id] }), 201);
    // After: the sender cannot get it back by its id (404), nor remove it.
    expect((await api.get(`${V}/files/${id}`).set(sales.auth)).status).toBe(404);
    expect((await api.delete(`${V}/files/${id}`).set(sales.auth)).status).toBe(404);
    expect((await api.get(`${V}/files/${id}`).set(staff.auth)).status).toBe(404);
    // Finance and the Super Admin are sent to the audited opener.
    for (const who of [finance, admin]) {
      const r = await api.get(`${V}/files/${id}`).set(who.auth);
      expect(r.status).toBe(403);
      expect(r.body.error.message).toMatch(/Old Data page/);
    }
    const del = await api.delete(`${V}/files/${id}`).set(finance.auth);
    expect(del.status).toBe(403);
    expect(del.body.error.message).toMatch(/Old Data page/);
    // Another company never sees it.
    expect((await api.get(`${V}/files/${id}`).set(otherFinance.auth)).status).toBe(404);
  });
});

describe('Finance handles an upload', () => {
  let up;
  beforeAll(async () => {
    up = body(await upload(sales, [[PDF, 'Receipt book 1.pdf'], [JPEG, 'Receipt book 2.jpg']], { kind: 'receipt', partyName: 'Hari Stores', note: 'Old shop' }), 201);
  });

  it('is in the inbox with who sent it, counts and file states; the inbox filters and pages', async () => {
    const r = await api.get(`${V}/old-data`).set(finance.auth);
    expect(r.status).toBe(200);
    expect(r.body.meta.counts).toMatchObject({ received: expect.any(Number), in_review: 0, filed: 0, imported: 0, returned: 0 });
    const row = r.body.data.find((u) => u.id === up.id);
    expect(row.uploader.name).toMatch(/sales_executive/);
    expect(row.summary).toEqual({ files: 2, pending: 2, filed: 0, imported: 0 });
    expect(row.files[0]).toMatchObject({ name: 'Receipt book 1.pdf', state: 'pending', readable: false });
    expect(row.files[0].id).toMatch(/^[a-f\d]{24}$/);
    const filtered = await api.get(`${V}/old-data`).query({ kind: 'receipt', status: 'received', q: 'hari' }).set(admin.auth);
    expect(filtered.body.data.map((u) => u.id)).toContain(up.id);
    const none = await api.get(`${V}/old-data`).query({ kind: 'ledger' }).set(admin.auth);
    expect(none.body.data.map((u) => u.id)).not.toContain(up.id);
    expect((await api.get(`${V}/old-data`).query({ status: 'nonsense' }).set(finance.auth)).status).toBe(422);
    const paged = await api.get(`${V}/old-data`).query({ limit: 1, page: 1 }).set(finance.auth);
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.meta.limit).toBe(1);
    expect((await api.get(`${V}/old-data`).query({ limit: 101 }).set(finance.auth)).status).toBe(422);
  });

  it('Finance and the Super Admin were told of it in the app, without names or amounts; the sender was not', async () => {
    const rows = await Notification.find({ tenantId: org.user.tenantId, type: 'olddata.received' }).setOptions(X).lean();
    const to = new Set(rows.map((n) => String(n.userId)));
    expect(to.has(String(finance.id))).toBe(true);
    expect(to.has(String(admin.id))).toBe(true);
    expect(to.has(String(sales.id))).toBe(false);
    expect(to.has(String(hr.id))).toBe(false);
    for (const n of rows) {
      expect(n.title).toMatch(/^\d+ file\(s\) of old data were uploaded$/);
      expect(n.link).toBe('/old-data');
      expect(JSON.stringify(n)).not.toMatch(/Hari|Receipt book/);
    }
  });

  it('opens a file: the look is written first, the link lasts five minutes, it is never cached and always a download', async () => {
    const d = body(await api.get(`${V}/old-data/${up.id}`).set(finance.auth));
    const file = d.files[0];
    const r = await api.get(`${V}/old-data/${up.id}/files/${file.id}/open`).set(finance.auth);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.body.data).toMatchObject({ name: 'Receipt book 1.pdf', ext: 'pdf', expiresInSeconds: 300 });
    expect(r.body.data.url).toMatch(/\/files\/.+\/raw\?exp=\d+&sig=/);
    const expiry = Number(new URL(r.body.data.url, 'http://x').searchParams.get('exp')) * 1000;
    expect(expiry - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const raw = await api.get(new URL(r.body.data.url, 'http://x').pathname.replace(/^\/api\/v1/, V) + new URL(r.body.data.url, 'http://x').search);
    expect(raw.status).toBe(200);
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.headers['cache-control']).toBe('private, no-store');
    expect(raw.headers['content-disposition']).toMatch(/^attachment/);
    expect(raw.headers['content-type']).toMatch(/application\/pdf/);
    // The audit row was written, names the upload and the place of the file, never its name.
    const rows = await AuditLog.find({ tenantId: org.user.tenantId, action: 'olddata.file.open', entityId: up.id }).setOptions(X).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toMatch(/file 1 of 2/);
    expect(rows[0].summary).not.toMatch(/Receipt book|Hari/);
    expect(String(rows[0].userId)).toBe(String(finance.id));
    // A file of somebody else's upload, or an unknown file, is not found.
    expect((await api.get(`${V}/old-data/${up.id}/files/${new mongoose.Types.ObjectId()}/open`).set(finance.auth)).status).toBe(404);
    expect((await api.get(`${V}/old-data/${up.id}/files/${file.id}/open`).set(otherFinance.auth)).status).toBe(404);
  });

  it('a link made long-lived is refused for an old-data file', async () => {
    const d = body(await api.get(`${V}/old-data/${up.id}`).set(finance.auth));
    const f = await FileObject.findById(d.files[0].id).setOptions(X).lean();
    const { signedUrl } = await import('../src/utils/fileUrl.js');
    const long = signedUrl(f);
    const r = await api.get(new URL(long, 'http://x').pathname.replace(/^\/api\/v1/, V) + new URL(long, 'http://x').search);
    expect(r.status).toBe(403);
  });

  it('does not open a file when the audit entry cannot be written', async () => {
    const d = body(await api.get(`${V}/old-data/${up.id}`).set(finance.auth));
    const real = AuditLog.create;
    AuditLog.create = () => Promise.reject(new Error('audit down'));
    try {
      const r = await api.get(`${V}/old-data/${up.id}/files/${d.files[1].id}/open`).set(finance.auth);
      expect(r.status).toBe(503);
      expect(r.body.error.code).toBe('AUDIT_UNAVAILABLE');
    } finally {
      AuditLog.create = real;
    }
  });

  it('files a paper with the details Finance typed, and finds it in the archive by every one of them', async () => {
    const d = body(await api.get(`${V}/old-data/${up.id}`).set(finance.auth));
    const first = d.files[0].id;
    const r = await api.post(`${V}/old-data/${up.id}/files/${first}/file`).set(finance.auth).send({ docDate: '2019-04-05', partyName: 'Hari Stores', amount: '1,50,000.50', reference: 'RCPT-77', note: 'Page 3 is torn' });
    const after = body(r);
    expect(after.status).toBe('in_review');
    expect(after.summary).toEqual({ files: 2, pending: 1, filed: 1, imported: 0 });
    expect(after.files[0].filed).toMatchObject({ docDate: '2019-04-05', partyName: 'Hari Stores', amount: 15000050, reference: 'RCPT-77', note: 'Page 3 is torn', customerId: null });
    const second = body(await api.post(`${V}/old-data/${up.id}/files/${d.files[1].id}/file`).set(finance.auth).send({ reference: 'RCPT-78' }));
    expect(second.status).toBe('filed');

    const find = async (query) => (await api.get(`${V}/old-data/archive`).query(query).set(finance.auth)).body;
    const all = await find({});
    const row = all.data.find((x) => x.fileId === first);
    expect(row).toMatchObject({ uploadId: up.id, kind: 'receipt', name: 'Receipt book 1.pdf', docDate: '2019-04-05', partyName: 'Hari Stores', amount: 15000050, reference: 'RCPT-77' });
    expect((await find({ kind: 'receipt', party: 'hari' })).data.map((x) => x.fileId)).toContain(first);
    expect((await find({ kind: 'invoice' })).data.map((x) => x.fileId)).not.toContain(first);
    expect((await find({ reference: 'rcpt-77' })).data.map((x) => x.fileId)).toEqual([first]);
    expect((await find({ from: '2019-04-01', to: '2019-04-30' })).data.map((x) => x.fileId)).toEqual([first]);
    expect((await find({ from: '2019-05-01' })).data.map((x) => x.fileId)).not.toContain(first);
    expect((await find({ amount: '150000.50' })).data.map((x) => x.fileId)).toEqual([first]);
    expect((await find({ amount: '150000.51' })).data).toHaveLength(0);
    expect((await find({ q: 'torn' })).data.map((x) => x.fileId)).toEqual([first]);
    expect((await api.get(`${V}/old-data/archive`).query({ amount: '12,50' }).set(finance.auth)).status).toBe(422);
    expect((await api.get(`${V}/old-data/archive`).query({ from: '2019-02-30' }).set(finance.auth)).status).toBe(422);
    // The upload's own sender was told, without names or amounts.
    const told = await Notification.find({ tenantId: org.user.tenantId, userId: sales.id, type: 'olddata.handled' }).setOptions(X).lean();
    expect(told.map((n) => n.title)).toContain('Your upload was filed');
    expect(JSON.stringify(told)).not.toMatch(/Hari|RCPT|1,50|150000/);
  });

  it('filing needs something to find the paper by; a customer and a vendor cannot both be named; a stranger\'s customer is refused', async () => {
    const d = body(await api.get(`${V}/old-data/${up.id}`).set(finance.auth));
    const url = `${V}/old-data/${up.id}/files/${d.files[0].id}/file`;
    expect((await api.post(url).set(finance.auth).send({})).status).toBe(422);
    expect((await api.post(url).set(finance.auth).send({ note: 'only a note' })).status).toBe(422);
    expect((await api.post(url).set(finance.auth).send({ docDate: '2019-02-31' })).status).toBe(422);
    expect((await api.post(url).set(finance.auth).send({ amount: '12,50', reference: 'x' })).status).toBe(422);
    expect((await api.post(url).set(finance.auth).send({ amount: '1e3', reference: 'x' })).status).toBe(422);
    expect((await api.post(url).set(finance.auth).send({ amount: -5, reference: 'x' })).status).toBe(422);
    expect((await api.post(url).set(finance.auth).send({ reference: 'x', extra: 1 })).status).toBe(422);
    const mine = body(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Linked Customer', phone: '9840011111' }), 201);
    const theirs = body(await api.post(`${V}/customers`).set(other.auth).send({ name: 'Their Customer', phone: '9840011112' }), 201);
    expect((await api.post(url).set(finance.auth).send({ customerId: theirs.id })).status).toBe(400);
    expect((await api.post(url).set(finance.auth).send({ customerId: mine.id, vendorId: mine.id })).status).toBe(422);
    const linked = body(await api.post(url).set(finance.auth).send({ customerId: mine.id, reference: 'LINK-1' }));
    expect(linked.files[0].filed.customerId).toBe(mine.id);
    const rows = (await api.get(`${V}/old-data/archive`).query({ reference: 'LINK-1' }).set(finance.auth)).body.data;
    expect(rows[0]).toMatchObject({ customerId: mine.id, linkedName: 'Linked Customer' });
  });

  it('takes the filing details off again, and the file goes back to waiting', async () => {
    const fresh = body(await upload(staff, [[PDF, 'unfile.pdf']], { kind: 'other' }), 201);
    const d = body(await api.get(`${V}/old-data/${fresh.id}`).set(finance.auth));
    const fid = d.files[0].id;
    const filed = body(await api.post(`${V}/old-data/${fresh.id}/files/${fid}/file`).set(finance.auth).send({ reference: 'U-1' }));
    expect(filed.status).toBe('filed');
    const back = body(await api.delete(`${V}/old-data/${fresh.id}/files/${fid}/file`).set(finance.auth));
    expect(back.files[0]).toMatchObject({ state: 'pending', filed: null });
    expect(back.status).toBe('in_review');
    expect((await api.delete(`${V}/old-data/${fresh.id}/files/${fid}/file`).set(finance.auth)).status).toBe(404);
  });
});

describe('returning, withdrawing and deleting', () => {
  it('Finance returns an upload with a reason; the sender sees the reason and is told; nothing more can be done with it', async () => {
    const up = body(await upload(tech, [[PDF, 'blurry.pdf']], { kind: 'invoice' }), 201);
    expect((await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'returned' })).status).toBe(422);
    expect((await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'returned', reason: 'no' })).status).toBe(422);
    expect((await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'filed' })).status).toBe(422);
    expect((await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'in_review', reason: 'x' })).status).toBe(422);
    const r = body(await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'returned', reason: 'The scan is too blurry to read' }));
    expect(r).toMatchObject({ status: 'returned', returnReason: 'The scan is too blurry to read' });
    const mine = body(await api.get(`${V}/old-data/mine`).query({ status: 'returned' }).set(tech.auth)).find((u) => u.id === up.id);
    expect(mine).toMatchObject({ status: 'returned', returnReason: 'The scan is too blurry to read', canWithdraw: false });
    const told = await Notification.find({ tenantId: org.user.tenantId, userId: tech.id, type: 'olddata.handled' }).setOptions(X).lean();
    expect(told.map((n) => n.title)).toContain('Your upload was returned');
    expect(JSON.stringify(told)).not.toMatch(/blurry/);
    // Finished: no second return, no filing; the sender can still upload again (a new upload) and cannot withdraw a returned one.
    expect((await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'in_review' })).status).toBe(409);
    const file = r.files[0].id;
    expect((await api.post(`${V}/old-data/${up.id}/files/${file}/file`).set(finance.auth).send({ reference: 'x' })).status).toBe(409);
    expect((await api.post(`${V}/old-data/${up.id}/withdraw`).set(tech.auth)).status).toBe(409);
    body(await upload(tech, [[PDF, 'clear.pdf']], { kind: 'invoice' }), 201);
    // The reason is not in the audit trail, only the fact.
    const rows = await AuditLog.find({ tenantId: org.user.tenantId, action: 'olddata.upload.return', entityId: up.id }).setOptions(X).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).not.toMatch(/blurry/);
  });

  it('the sender withdraws an upload while it is only received; the files go with it; once Finance has started it cannot', async () => {
    const up = body(await upload(hr, [[PDF, 'oops.pdf']], { kind: 'other' }), 201);
    const fileId = (await OldUpload.findById(up.id).setOptions(X).lean()).files[0].fileId;
    expect((await api.post(`${V}/old-data/${up.id}/withdraw`).set(staff.auth)).status).toBe(404);
    expect((await api.post(`${V}/old-data/${up.id}/withdraw`).set(finance.auth)).status).toBe(404);
    const r = body(await api.post(`${V}/old-data/${up.id}/withdraw`).set(hr.auth));
    expect(r).toEqual({ id: up.id, withdrawn: true });
    expect((await api.get(`${V}/old-data/mine`).set(hr.auth)).body.data.map((u) => u.id)).not.toContain(up.id);
    expect((await api.get(`${V}/old-data/${up.id}`).set(finance.auth)).status).toBe(404);
    const f = await FileObject.findById(fileId).setOptions({ ...X, withDeleted: true }).lean();
    expect(f.deletedAt).toBeTruthy();
    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'files' });
    expect(await bucket.find({ _id: f.gridId }).toArray()).toHaveLength(0);
    expect((await api.post(`${V}/old-data/${up.id}/withdraw`).set(hr.auth)).status).toBe(404);

    const started = body(await upload(hr, [[PDF, 'started.pdf']], { kind: 'other' }), 201);
    body(await api.post(`${V}/old-data/${started.id}/status`).set(finance.auth).send({ status: 'in_review' }));
    const late = await api.post(`${V}/old-data/${started.id}/withdraw`).set(hr.auth);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('OLDDATA_STARTED');
    expect(body(await api.get(`${V}/old-data/mine`).set(hr.auth)).find((u) => u.id === started.id).canWithdraw).toBe(false);
  });

  it('withdrawing twice at the same moment works once', async () => {
    const up = body(await upload(hr, [[PDF, 'race.pdf']], { kind: 'other' }), 201);
    const go = () => api.post(`${V}/old-data/${up.id}/withdraw`).set(hr.auth);
    const res = await Promise.all([go(), go()]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 404].sort());
  });

  it('Finance deletes an upload and its files', async () => {
    const up = body(await upload(staff, [[PDF, 'del.pdf']], { kind: 'other' }), 201);
    const fileId = (await OldUpload.findById(up.id).setOptions(X).lean()).files[0].fileId;
    expect((await api.delete(`${V}/old-data/${up.id}`).set(otherFinance.auth)).status).toBe(404);
    expect((await api.delete(`${V}/old-data/${up.id}`).set(finance.auth)).status).toBe(204);
    expect((await api.get(`${V}/old-data/${up.id}`).set(finance.auth)).status).toBe(404);
    expect((await FileObject.findById(fileId).setOptions({ ...X, withDeleted: true }).lean()).deletedAt).toBeTruthy();
    expect((await api.delete(`${V}/old-data/${up.id}`).set(finance.auth)).status).toBe(404);
  });

  it('an unknown or malformed id is a 404 or a 400, never a crash', async () => {
    expect((await api.get(`${V}/old-data/${new mongoose.Types.ObjectId()}`).set(finance.auth)).status).toBe(404);
    expect([400, 404]).toContain((await api.get(`${V}/old-data/not-an-id`).set(finance.auth)).status);
    expect([400, 404]).toContain((await api.post(`${V}/old-data/not-an-id/withdraw`).set(sales.auth)).status);
  });
});

describe('another company', () => {
  it('sees none of it: its inbox, archive and register are empty and every id is unknown', async () => {
    const up = body(await upload(sales, [[PDF, 'ours.pdf']], { kind: 'invoice' }), 201);
    const file = (await OldUpload.findById(up.id).setOptions(X).lean()).files[0];
    expect((await api.get(`${V}/old-data`).set(otherFinance.auth)).body.data).toEqual([]);
    expect((await api.get(`${V}/old-data/archive`).set(otherFinance.auth)).body.data).toEqual([]);
    expect((await api.get(`${V}/old-data/records`).set(other.auth)).body.data).toEqual([]);
    for (const [method, path, send] of [
      ['get', `/old-data/${up.id}`], ['delete', `/old-data/${up.id}`], ['post', `/old-data/${up.id}/status`, { status: 'in_review' }],
      ['get', `/old-data/${up.id}/files/${file.fileId}/open`], ['post', `/old-data/${up.id}/files/${file.fileId}/file`, { reference: 'x' }],
      ['get', `/old-data/${up.id}/files/${file.fileId}/sheets`], ['post', `/old-data/${up.id}/files/${file.fileId}/import/preview`, {}],
      ['post', `/old-data/${up.id}/files/${file.fileId}/import/commit`, {}], ['delete', `/old-data/${up.id}/import/${new mongoose.Types.ObjectId()}`],
    ]) {
      const r = await api[method](`${V}${path}`).set(other.auth).send(send);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    // And theirs to us.
    const theirs = body(await upload(otherFinance, [[PDF, 'theirs.pdf']], { kind: 'invoice' }), 201);
    expect((await api.get(`${V}/old-data/${theirs.id}`).set(admin.auth)).status).toBe(404);
    expect((await api.get(`${V}/old-data`).set(admin.auth)).body.data.map((u) => u.id)).not.toContain(theirs.id);
  });
});

describe('the audit trail of Old Data', () => {
  it('records every step by upload, kind and counts, never a file name, a party or an amount', async () => {
    const rows = await AuditLog.find({ tenantId: org.user.tenantId, action: /^olddata\./ }).setOptions(X).lean();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['olddata.upload.create', 'olddata.upload.withdraw', 'olddata.upload.return', 'olddata.upload.review', 'olddata.upload.delete', 'olddata.file.open', 'olddata.archive.file', 'olddata.archive.unfile']) expect(actions.has(a), a).toBe(true);
    const text = rows.map((r) => `${r.summary} ${JSON.stringify(r.changes || '')}`).join('\n');
    for (const secret of ['Receipt book', 'Hari', 'RCPT', 'Ravi', '150000', '1,50,000', 'blurry', 'April', 'Old shop', '.pdf', '.xlsx']) expect(text, secret).not.toContain(secret);
  });

  it('is kept out of the dashboard\'s recent activity and the staff report, and out of the audit log viewer for anyone without olddata.manage', async () => {
    const dash = await api.get(`${V}/dashboard`).set(admin.auth);
    expect(dash.status).toBe(200);
    expect(JSON.stringify(dash.body)).not.toMatch(/olddata\./);
    const hist = await api.get(`${V}/staff-report/people/${sales.id}/history`).set(admin.auth);
    expect(hist.status).toBe(200);
    expect(JSON.stringify(hist.body)).not.toMatch(/olddata\./);
    // The audit log viewer shows them to the Super Admin (who holds olddata.manage) and to Finance when Finance may read the log; not to anyone else.
    const viewer = await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(admin.auth);
    expect(viewer.status).toBe(200);
    expect(viewer.body.data.some((r) => /^olddata\./.test(r.action))).toBe(true);
    const granted = await addMember(org, 'staff');
    const base = body(await api.get(`${V}/users/${granted.id}/features`).set(org.auth));
    body(await api.put(`${V}/users/${granted.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'audit.view'] }));
    const seen = await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(granted.auth);
    expect(seen.status).toBe(200);
    expect(seen.body.data.length).toBeGreaterThan(0);
    expect(seen.body.data.some((r) => /^olddata\./.test(r.action))).toBe(false);
  });
});

describe('limits per person', () => {
  it('each kind of call has a cap per minute; past it the answer is 429 RATE_LIMITED', async () => {
    const who = await addMember(org, 'staff');
    const keep = { ...RATE_CAPS };
    RATE_CAPS.read = 2;
    RATE_CAPS.create = 1;
    try {
      expect((await api.get(`${V}/old-data/mine`).set(who.auth)).status).toBe(200);
      expect((await api.get(`${V}/old-data/mine`).set(who.auth)).status).toBe(200);
      const third = await api.get(`${V}/old-data/mine`).set(who.auth);
      expect(third.status).toBe(429);
      expect(third.body.error.code).toBe('RATE_LIMITED');
      // Another person is not held back by it.
      expect((await api.get(`${V}/old-data/mine`).set(sales.auth)).status).toBe(200);
      const id = await stored(who, PDF, 'rate.pdf');
      expect((await api.post(`${V}/old-data`).set(who.auth).send({ kind: 'other', fileIds: [id] })).status).toBe(201);
      const second = await api.post(`${V}/old-data`).set(who.auth).send({ kind: 'other', fileIds: [id] });
      expect(second.status).toBe(429);
    } finally {
      Object.assign(RATE_CAPS, keep);
    }
  });
});

describe('the register is not part of the live books', () => {
  it('starts empty and read only: no route writes to it but an import', async () => {
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId })).toBe(0);
    const r = await api.get(`${V}/old-data/records`).set(finance.auth);
    expect(r.body.data).toEqual([]);
    expect(r.body.meta.totals).toEqual({ count: 0, amount: 0, debit: 0, credit: 0, exact: true });
    for (const method of ['post', 'put', 'patch', 'delete']) expect((await api[method](`${V}/old-data/records`).set(finance.auth).send({})).status).toBeGreaterThanOrEqual(400);
  });
});
