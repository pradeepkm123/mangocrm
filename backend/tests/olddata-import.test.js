import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Customer, Notification, BillingDoc, Payment, StockMove } from '../src/models/index.js';
import { Vendor } from '../src/modules/billing-plus/model.js';
import { OldUpload, LegacyRecord, OldImport } from '../src/modules/olddata/models.js';
import { LIMITS } from '../src/modules/olddata/catalog.js';
import { sheetFile, makeXlsx, makeZip, CSV, PDF } from './olddata-fixtures.js';

useTestApp();

/**
 * Reading a spreadsheet of an upload into the system: the sheets, the preview (stores nothing), the commit (once), the register of old
 * records (read only, exact totals, export, undo) and the customers and vendors that go through the billing import engine.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const body = (r, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};

let org, finance, sales, other, otherFinance;
const sendFile = (who, buffer, name) => api.post(`${V}/files`).set(who.auth).field('purpose', 'olddata.file').field('name', name).attach('file', buffer, name);

/** A sender sends one file of a kind; Finance is given the upload and the id of its file. */
async function send(kind, buffer, name, who = sales, fields = {}) {
  const f = body(await sendFile(who, buffer, name), 201);
  const up = body(await api.post(`${V}/old-data`).set(who.auth).send({ kind, fileIds: [f.id], ...fields }), 201);
  return { up: up.id, file: f.id, url: (path) => `${V}/old-data/${up.id}/files/${f.id}/${path}` };
}
const preview = (s, send_ = {}, who = finance) => api.post(s.url('import/preview')).set(who.auth).send(send_);
const commit = (s, send_ = {}, who = finance) => api.post(s.url('import/commit')).set(who.auth).send(send_);

/** Rows that go through every check of an invoice sheet. */
const INVOICES = [
  ['Invoice No', 'Date', 'Customer Name', 'Total', 'Status'],
  ['INV-1', '05/04/2019', 'Ravi Traders', '1,50,000.50', 'Paid'],
  ['INV-2', '06/04/2019', 'Anu Stores', 12000, 'Unpaid'],
  ['INV-3', '31/02/2019', 'Bad Date', 100, ''],
  ['INV-4', '08/04/2019', 'Comma Amount', '12,50', ''],
  ['INV-5', '09/04/2019', 'No Amount', '', ''],
  ['INV-1', '05/04/2019', 'Ravi Traders', '1,50,000.50', 'Paid'],
  ['=HYPERLINK("http://evil")', '10/04/2019', '@SUM(A1)', 5, 'x'],
];
const countLive = async () => {
  const t = org.user.tenantId;
  const [docs, pays, stock, customers, vendors] = await Promise.all([
    BillingDoc.countDocuments({ tenantId: t }).setOptions({ withDeleted: true }),
    Payment.countDocuments({ tenantId: t }).setOptions({ withDeleted: true }),
    StockMove.countDocuments({ tenantId: t }).setOptions({ withDeleted: true }),
    Customer.countDocuments({ tenantId: t }).setOptions({ withDeleted: true }),
    Vendor.countDocuments({ tenantId: t }).setOptions({ withDeleted: true }),
  ]);
  return { docs, pays, stock, customers, vendors };
};

beforeAll(async () => {
  org = await newOrg('OldImport');
  await setOrgPlan(org, 'enterprise');
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  other = await newOrg('OldImportNeighbour');
  await setOrgPlan(other, 'enterprise');
  otherFinance = await addMember(other, 'finance');
});

describe('looking into a spreadsheet', () => {
  it('lists the sheets (a hidden one marked), a few rows of each, the likely row of headings and the fields to match', async () => {
    const buf = makeXlsx({ sheets: [
      { name: 'Cover', hidden: true, rows: [['Old books']] },
      { name: 'Invoices', rows: [['Report of invoices'], [], ...INVOICES] },
    ] });
    const s = await send('invoice', buf, 'books.xlsx');
    const r = body(await api.get(s.url('sheets')).set(finance.auth));
    expect(r).toMatchObject({ uploadId: s.up, fileId: s.file, kind: 'invoice', target: 'register', canImport: true, defaultSheet: 1 });
    expect(r.fields.map((f) => f.key)).toEqual(['date', 'number', 'partyName', 'description', 'amount', 'status']);
    expect(r.fields.filter((f) => f.required).map((f) => f.key)).toEqual(['date', 'amount']);
    expect(r.sheets.map((x) => [x.name, x.hidden])).toEqual([['Cover', true], ['Invoices', false]]);
    const inv = r.sheets[1];
    expect(inv.rowCount).toBe(INVOICES.length + 1);
    expect(inv.suggestedHeaderRow).toBe(3);
    expect(inv.rows[0]).toEqual({ row: 1, cells: ['Report of invoices'] });
    expect(inv.rows.length).toBeLessThanOrEqual(LIMITS.peekRows);
    // Nobody else reads it.
    expect((await api.get(s.url('sheets')).set(sales.auth)).status).toBe(403);
    expect((await api.get(s.url('sheets')).set(otherFinance.auth)).status).toBe(404);
  });

  it('reads a CSV too, and says plainly that a kind that is only filed has nothing to import', async () => {
    const s = await send('other', CSV('a;b\n1;2\n'), 'misc.csv');
    const r = body(await api.get(s.url('sheets')).set(finance.auth));
    expect(r).toMatchObject({ kind: 'other', target: null, canImport: false, fields: null });
    expect(r.sheets[0].rows).toEqual([{ row: 1, cells: ['a', 'b'] }, { row: 2, cells: ['1', '2'] }]);
    const p = await preview(s);
    expect(p.status).toBe(422);
    expect(p.body.error.code).toBe('OLDDATA_NOT_IMPORTABLE');
    expect((await commit(s)).status).toBe(422);
  });

  it('a PDF, an old .xls and an .ods are filed, not read: the answer says to save it as .xlsx or .csv', async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('Workbook', 'utf16le'), Buffer.alloc(128)]);
    const ods = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', method: 'store' }, { name: 'content.xml', data: '<x/>' }]);
    for (const [buffer, name] of [[PDF, 'a.pdf'], [ole, 'old.xls'], [ods, 'sheet.ods']]) {
      const s = await send('ledger', buffer, name);
      const detail = body(await api.get(`${V}/old-data/${s.up}`).set(finance.auth));
      expect(detail.files[0].readable, name).toBe(false);
      for (const r of [await api.get(s.url('sheets')).set(finance.auth), await preview(s), await commit(s)]) {
        expect(r.status, name).toBe(422);
        expect(r.body.error.code).toBe('OLDDATA_NOT_READABLE');
        expect(r.body.error.message).toMatch(/save it as \.xlsx or \.csv/);
      }
    }
  });

  it('a password-protected workbook and a damaged one are refused in plain words, and remembered as unreadable', async () => {
    const locked = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('EncryptedPackage', 'utf16le'), Buffer.alloc(128)]);
    const good = sheetFile([['a'], ['b']]);
    const damaged = good.subarray(0, Math.floor(good.length * 0.7));
    for (const [buffer, name, why] of [[locked, 'locked.xlsx', /password/], [damaged, 'damaged.xlsx', /damaged/]]) {
      const s = await send('invoice', buffer, name);
      const r = await api.get(s.url('sheets')).set(finance.auth);
      if (name === 'locked.xlsx') {
        // Kept as a document from the first moment.
        expect(r.status).toBe(422);
        expect(r.body.error.code).toBe('OLDDATA_NOT_READABLE');
        expect(r.body.error.message).toMatch(why);
        continue;
      }
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('OLDDATA_UNREADABLE');
      expect(r.body.error.message).toMatch(why);
      const after = body(await api.get(`${V}/old-data/${s.up}`).set(finance.auth));
      expect(after.files[0]).toMatchObject({ readable: false, readError: expect.stringMatching(why) });
      // It can still be filed as a document.
      const filed = await api.post(s.url('file')).set(finance.auth).send({ reference: 'DAMAGED-1' });
      expect(filed.status).toBe(200);
    }
  });

  it('asks for a sheet or a row of headings that is not there: told, not guessed', async () => {
    const s = await send('invoice', sheetFile([['Date', 'Amount'], ['05/04/2019', 1]]), 'one.xlsx');
    expect((await preview(s, { sheet: 3 })).status).toBe(422);
    expect((await preview(s, { sheet: 3 })).body.error.code).toBe('OLDDATA_NO_SHEET');
    const bad = await preview(s, { headerRow: 9 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/Row 9/);
    expect((await preview(s, { headerRow: 2 })).body.error.code).toBe('OLDDATA_NO_ROWS');
    expect((await preview(s, { sheet: 11 })).status).toBe(422);
    expect((await preview(s, { unknown: 1 })).status).toBe(422);
    const empty = await send('invoice', makeXlsx({ sheets: [{ name: 'Empty', rows: [] }] }), 'empty.xlsx');
    expect((await preview(empty)).body.error.code).toBe('OLDDATA_EMPTY_SHEET');
  });
});

describe('the register of old records', () => {
  let s;
  let liveBefore;
  beforeAll(async () => {
    s = await send('invoice', sheetFile(INVOICES), 'invoices.xlsx');
    liveBefore = await countLive();
  });

  it('a preview stores nothing: it says what would be added, what repeats, what is wrong and why, and the sums', async () => {
    const p = body(await preview(s));
    expect(p).toMatchObject({ kind: 'invoice', target: 'register', sheet: { index: 0, name: 'Sheet1' }, headerRow: 1, total: 7, valid: 3, creates: 3, updates: 0, invalid: 3, duplicates: 1 });
    expect(p.totals).toEqual({ count: 3, amount: 15000050 + 1200000 + 500, debit: 0, credit: 0, exact: true });
    expect(p.matched).toMatchObject({ date: 'date', number: 'invoiceno', partyName: 'customername', amount: 'total', status: 'status' });
    expect(p.headers.map((h) => h.label)).toEqual(['Invoice No', 'Date', 'Customer Name', 'Total', 'Status']);
    const byRow = Object.fromEntries(p.rows.map((r) => [r.row, r]));
    expect(byRow[2]).toMatchObject({ action: 'create', errors: [], data: { number: 'INV-1', date: '05/04/2019', amount: '1,50,000.50' } });
    expect(byRow[4].errors.join(' ')).toMatch(/Date: .*not a real date/);
    expect(byRow[5].errors.join(' ')).toMatch(/Amount: .*comma as the decimal point/);
    expect(byRow[6].errors.join(' ')).toMatch(/Amount: .*no amount/);
    expect(byRow[7]).toMatchObject({ action: 'repeat', duplicate: true });
    // Nothing was stored, and no live book moved.
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId }).setOptions({ withDeleted: true })).toBe(0);
    expect(await OldImport.countDocuments({ tenantId: org.user.tenantId })).toBe(0);
    expect(await countLive()).toEqual(liveBefore);
    const rows = await AuditLog.find({ tenantId: org.user.tenantId, action: 'olddata.import.preview' }).setOptions(X).lean();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.at(-1).summary).toMatch(/7 rows, 3 to add, 1 repeated, 3 with problems/);
    expect(rows.at(-1).summary).not.toMatch(/Ravi|INV-1|invoices\.xlsx|150000/);
  });

  it('a wrong match of columns is fixed on the preview, by the heading the person picks; "" means not in this file', async () => {
    const t = await send('receipt', sheetFile([['Ref', 'When', 'Who', 'How much'], ['R1', '2019-04-05', 'Anu', 10], ['R2', '2019-04-06', 'Ravi', '20.50']]), 'receipts.xlsx');
    const auto = body(await preview(t));
    expect(auto.invalid).toBe(2);
    expect(auto.unmatched).toEqual(['Ref', 'When', 'Who', 'How much']);
    const fixed = body(await preview(t, { mapping: { number: 'Ref', date: 'When', partyName: 'Who', amount: 'How much' } }));
    expect(fixed).toMatchObject({ valid: 2, invalid: 0, totals: { count: 2, amount: 1000 + 2050 } });
    expect(fixed.columns.sort()).toEqual(['amount', 'date', 'number', 'partyName']);
    expect((await preview(t, { mapping: { 'bad key!': 'x' } })).status).toBe(422);
    const dropped = body(await preview(t, { mapping: { number: 'Ref', date: 'When', partyName: '', amount: 'How much' } }));
    expect(dropped.matched.partyName).toBeNull();
  });

  it('commit stores the good rows, counts the rest, and leaves the live books exactly as they were', async () => {
    const r = body(await commit(s));
    expect(r).toMatchObject({ target: 'register', kind: 'invoice', repeated: false, counts: { total: 7, created: 3, updated: 0, skipped: 1, invalid: 3 } });
    expect(r.totals).toMatchObject({ count: 3, amount: 15000050 + 1200000 + 500, exact: true });
    expect(r.errors.map((e) => e.row).sort()).toEqual([4, 5, 6]);
    expect(r.errors.find((e) => e.row === 5).message).toMatch(/comma as the decimal point/);
    expect(r.upload).toMatchObject({ status: 'imported', summary: { files: 1, pending: 0, filed: 0, imported: 1 } });
    expect(r.upload.files[0]).toMatchObject({ state: 'imported', imports: [{ batchId: r.batchId, target: 'register', undone: false, counts: { created: 3 } }] });
    const rows = await LegacyRecord.find({ tenantId: org.user.tenantId, batchId: r.batchId }).setOptions(X).sort({ row: 1 }).lean();
    expect(rows.map((x) => x.row)).toEqual([2, 3, 8]);
    expect(rows[0]).toMatchObject({ kind: 'invoice', date: '2019-04-05', number: 'INV-1', partyName: 'Ravi Traders', amount: 15000050, status: 'Paid', uploadId: expect.anything() });
    // Text that looks like a formula is kept as plain text.
    expect(rows[2]).toMatchObject({ number: '=HYPERLINK("http://evil")', partyName: '@SUM(A1)', amount: 500 });
    // The live books did not move: no invoice, payment, stock move, customer or vendor appeared.
    expect(await countLive()).toEqual(liveBefore);
    // Audited by counts, never by names or amounts.
    const audit = await AuditLog.findOne({ tenantId: org.user.tenantId, action: 'olddata.import.commit' }).setOptions(X).sort({ createdAt: -1 }).lean();
    expect(audit.summary).toMatch(/3 added, 0 updated, 1 skipped, 3 with problems/);
    expect(audit.summary).not.toMatch(/Ravi|INV-|invoices\.xlsx|150000/);
    // The sender was told in the app, without the numbers.
    const told = await Notification.find({ tenantId: org.user.tenantId, userId: sales.id, type: 'olddata.handled' }).setOptions(X).lean();
    expect(told.map((n) => n.title)).toContain('Your upload was imported');
    expect(JSON.stringify(told)).not.toMatch(/Ravi|INV-/);
  });

  it('pressing commit again, with the same choices, returns the first result and stores nothing more', async () => {
    const before = await LegacyRecord.countDocuments({ tenantId: org.user.tenantId });
    const again = body(await commit(s));
    expect(again).toMatchObject({ repeated: true, counts: { created: 3, skipped: 1, invalid: 3 } });
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId })).toBe(before);
    expect(await OldImport.countDocuments({ tenantId: org.user.tenantId, uploadId: s.up })).toBe(1);
  });

  it('two presses at the same moment import once', async () => {
    const t = await send('receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 100, 'Q1'], ['02/04/2019', 200, 'Q2']]), 'race.xlsx');
    const res = await Promise.all([commit(t), commit(t), commit(t)]);
    const ok = res.filter((r) => r.status === 200);
    const busy = res.filter((r) => r.status === 409);
    expect(ok.length + busy.length).toBe(3);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of busy) expect(r.body.error.code).toBe('OLDDATA_IMPORT_RUNNING');
    expect(ok.filter((r) => !r.body.data.repeated)).toHaveLength(1);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: t.up })).toBe(2);
    expect(await OldImport.countDocuments({ tenantId: org.user.tenantId, uploadId: t.up, active: true })).toBe(1);
  });

  it('the same old records sent again are skipped and counted, not stored twice; a change in any of the five is another record', async () => {
    const again = await send('invoice', sheetFile(INVOICES), 'invoices again.xlsx');
    const r = body(await commit(again));
    expect(r.counts).toMatchObject({ created: 0, skipped: 4, invalid: 3 });
    // Nothing was added, so the file is not marked as read in.
    expect(r.upload.status).toBe('in_review');
    expect(r.upload.files[0].state).toBe('pending');
    const changed = await send('invoice', sheetFile([['Invoice No', 'Date', 'Customer Name', 'Total'], ['INV-1', '05/04/2019', 'Ravi Traders', '1,50,000.51'], ['INV-1', '05/04/2019', 'RAVI  traders', '1,50,000.50']]), 'changed.xlsx');
    const c = body(await commit(changed));
    expect(c.counts).toMatchObject({ created: 1, skipped: 1 });
  });

  it('lists the register with server-side totals, filters, sorting and paging', async () => {
    const all = await api.get(`${V}/old-data/records`).query({ kind: 'invoice', limit: 100 }).set(finance.auth);
    expect(all.status).toBe(200);
    const total = all.body.meta.totals;
    expect(total.exact).toBe(true);
    expect(all.body.meta.total).toBeLessThanOrEqual(100);
    expect(total.amount).toBe(all.body.data.reduce((a, r) => a + r.amount, 0));
    expect(all.body.meta.byKind.invoice.count).toBe(all.body.meta.total);
    expect(all.body.meta.byKind.receipt).toMatchObject({ exact: true });
    expect(all.body.meta.byKind.ledger).toEqual({ count: 0, amount: 0, debit: 0, credit: 0, exact: true });
    const one = await api.get(`${V}/old-data/records`).query({ q: 'ravi', from: '2019-04-01', to: '2019-04-05', kind: 'invoice', uploadId: s.up }).set(finance.auth);
    expect(one.body.data).toHaveLength(1);
    expect(one.body.data[0]).toMatchObject({ kind: 'invoice', kindLabel: 'Invoice', date: '2019-04-05', number: 'INV-1', partyName: 'Ravi Traders', amount: 15000050, debit: null, credit: null, status: 'Paid', uploadId: s.up, row: 2 });
    expect(one.body.meta.totals).toMatchObject({ count: 1, amount: 15000050 });
    const byNumber = await api.get(`${V}/old-data/records`).query({ number: 'inv-2' }).set(finance.auth);
    expect(byNumber.body.data.map((r) => r.number)).toEqual(['INV-2']);
    const asc = await api.get(`${V}/old-data/records`).query({ sort: 'date', uploadId: s.up }).set(finance.auth);
    expect(asc.body.data.map((r) => r.date)).toEqual(['2019-04-05', '2019-04-06', '2019-04-10']);
    const desc = await api.get(`${V}/old-data/records`).query({ sort: '-date', uploadId: s.up, limit: 2, page: 1 }).set(finance.auth);
    expect(desc.body.data.map((r) => r.date)).toEqual(['2019-04-10', '2019-04-06']);
    expect(desc.body.meta).toMatchObject({ total: 3, limit: 2, page: 1 });
    // The totals are those of the whole filter, not of the page.
    expect(desc.body.meta.totals.count).toBe(3);
    expect((await api.get(`${V}/old-data/records`).query({ kind: 'customer' }).set(finance.auth)).status).toBe(422);
    expect((await api.get(`${V}/old-data/records`).query({ from: '2019-02-30' }).set(finance.auth)).status).toBe(422);
    expect((await api.get(`${V}/old-data/records`).query({ q: 'a\u0000b(' }).set(finance.auth)).status).toBe(200);
    expect((await api.get(`${V}/old-data/records`).query({ q: '(((' }).set(finance.auth)).status).toBe(200);
    // Another company sees none of it.
    expect((await api.get(`${V}/old-data/records`).set(otherFinance.auth)).body.data).toEqual([]);
  });

  it('adds up exactly in integer paise, where a float would not: 0.10 + 0.20', async () => {
    const t = await send('receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/05/2019', '0.10', 'E1'], ['02/05/2019', '0.20', 'E2'], ['03/05/2019', '33333333.33', 'E3'], ['04/05/2019', '33333333.33', 'E4'], ['05/05/2019', '33333333.34', 'E5']]), 'exact.xlsx');
    const r = body(await commit(t));
    expect(r.counts.created).toBe(5);
    expect(r.totals.amount).toBe(10 + 20 + 3333333333 + 3333333333 + 3333333334);
    const page = await api.get(`${V}/old-data/records`).query({ uploadId: t.up }).set(finance.auth);
    expect(page.body.meta.totals).toEqual({ count: 5, amount: 10 + 20 + 3333333333 * 2 + 3333333334, debit: 0, credit: 0, exact: true });
  });

  it('reads a ledger: debit and credit, with a negative only when the import says so', async () => {
    const rows = [['Date', 'Particulars', 'Vch No', 'Debit', 'Credit'], ['01/04/2019', 'Cash sale', 'V1', '100.00', ''], ['02/04/2019', 'Reversal', 'V2', '-50', ''], ['03/04/2019', 'Bank', 'V3', '', '1,000.25'], ['04/04/2019', 'Nothing', 'V4', '', '']];
    const strict = await send('ledger', sheetFile(rows), 'ledger.xlsx');
    const p = body(await preview(strict));
    expect(p).toMatchObject({ valid: 2, invalid: 2, totals: { debit: 10000, credit: 100025, amount: 0 } });
    const lenient = await send('ledger', sheetFile(rows), 'ledger 2.xlsx');
    const q = body(await preview(lenient, { negatives: true }));
    expect(q).toMatchObject({ valid: 3, invalid: 1, totals: { debit: 10000 - 5000, credit: 100025 } });
    const c = body(await commit(lenient, { negatives: true }));
    expect(c.counts).toMatchObject({ created: 3, invalid: 1 });
    const stored = await LegacyRecord.find({ tenantId: org.user.tenantId, batchId: c.batchId }).setOptions(X).sort({ row: 1 }).lean();
    expect(stored.map((x) => [x.debit, x.credit])).toEqual([[10000, null], [-5000, null], [null, 100025]]);
    // Another choice of the negatives flag is another import of the same file: allowed, the rows repeat and are skipped.
    const more = body(await commit(lenient, {}));
    expect(more.repeated).toBe(false);
    expect(more.counts.created).toBe(0);
  });

  it('dates: the Excel serial, a date-styled cell, the 1904 system, and text in day-first order', async () => {
    const a = await send('invoice', makeXlsx({ sheets: [{ name: 'A', rows: [['Date', 'Amount', 'Number'], [{ date: 43560 }, 1, 'D1'], [43561, 2, 'D2'], ['03/04/05', 3, 'D3'], ['2019-04-08', 4, 'D4']] }] }), 'dates.xlsx');
    const ra = body(await commit(a));
    expect(ra.counts.created).toBe(4);
    const da = await LegacyRecord.find({ tenantId: org.user.tenantId, uploadId: a.up }).setOptions(X).sort({ row: 1 }).lean();
    expect(da.map((x) => x.date)).toEqual(['2019-04-05', '2019-04-06', '2005-04-03', '2019-04-08']);
    const b = await send('invoice', makeXlsx({ date1904: true, sheets: [{ name: 'A', rows: [['Date', 'Amount', 'Number'], [{ date: 42098 }, 1, 'N1']] }] }), 'dates1904.xlsx');
    body(await commit(b));
    expect((await LegacyRecord.findOne({ tenantId: org.user.tenantId, uploadId: b.up }).setOptions(X).lean()).date).toBe('2019-04-05');
  });

  it('reads the cached value of a formula cell and never the formula', async () => {
    const f = await send('invoice', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', { formula: 'B3*2', value: 250 }, 'F1'], ['02/04/2019', { formula: 'SUM(1,1)', value: 'twelve' }, 'F2']]), 'formula.xlsx');
    const p = body(await preview(f));
    expect(p).toMatchObject({ valid: 1, invalid: 1 });
    expect(p.totals.amount).toBe(25000);
    expect(JSON.stringify(p)).not.toMatch(/B3\*2|SUM\(1/);
  });

  it('a CSV is read the same way (a semicolon, a BOM, a blank line, dd-mm-yyyy)', async () => {
    const csv = CSV('\uFEFFDate;Amount;Number;Name\r\n05-04-2019;1,50,000.50;C1;"Hari; Sons"\r\n\r\n06-04-2019;200;C2;Anu\r\n');
    const c = await send('receipt', csv, 'receipts.csv');
    const p = body(await preview(c));
    expect(p).toMatchObject({ total: 2, valid: 2, totals: { amount: 15000050 + 20000 } });
    expect(p.rows.map((r) => r.row)).toEqual([2, 4]);
    body(await commit(c));
    expect((await LegacyRecord.findOne({ tenantId: org.user.tenantId, uploadId: c.up, number: 'C1' }).setOptions(X).lean()).partyName).toBe('Hari; Sons');
  });

  it('reads 3,000 rows in one go', async () => {
    const rows = [['Date', 'Amount', 'Number', 'Party']];
    for (let i = 0; i < 3000; i += 1) rows.push(['01/04/2019', i + 1, `BIG-${i}`, `Party ${i % 7}`]);
    const big = await send('invoice', sheetFile(rows), 'big.xlsx');
    const r = body(await commit(big));
    expect(r.counts).toMatchObject({ created: 3000, skipped: 0, invalid: 0 });
    expect(r.totals.amount).toBe(((3000 * 3001) / 2) * 100);
  }, 120_000);

  it('a run that fails leaves nothing behind and frees the claim, so the same import can be tried again', async () => {
    const t = await send('receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 100, 'FAIL1'], ['02/04/2019', 200, 'FAIL2']]), 'fails.xlsx');
    const spy = vi.spyOn(LegacyRecord, 'insertMany').mockRejectedValueOnce(new Error('disk full'));
    const bad = await commit(t);
    spy.mockRestore();
    expect(bad.status).toBe(500);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: t.up })).toBe(0);
    const batch = await OldImport.findOne({ tenantId: org.user.tenantId, uploadId: t.up }).lean();
    expect(batch).toMatchObject({ status: 'failed', active: false });
    const good = body(await commit(t));
    expect(good).toMatchObject({ repeated: false, counts: { created: 2 } });
  });

  it('a run that was cut off long ago is taken over; a fresh one is waited for', async () => {
    const v = await send('receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 100, 'STALE3']]), 'stale3.xlsx');
    expect((await commit(v)).status).toBe(200);
    const claimed = await OldImport.findOne({ tenantId: org.user.tenantId, uploadId: v.up }).lean();
    // Make it look like a run in progress, started a moment ago.
    await OldImport.collection.updateOne({ _id: claimed._id }, { $set: { status: 'running', updatedAt: new Date() } });
    const waiting = await commit(v);
    expect(waiting.status).toBe(409);
    expect(waiting.body.error.code).toBe('OLDDATA_IMPORT_RUNNING');
    // The same run, cut off long ago: taken over, and it finishes (the rows it stored before are counted, none is stored twice).
    await OldImport.collection.updateOne({ _id: claimed._id }, { $set: { updatedAt: new Date(Date.now() - LIMITS.staleImportMs - 60_000) } });
    const took = body(await commit(v));
    expect(took.repeated).toBe(false);
    expect(took.counts.created).toBe(1);
    expect(took.counts.skipped).toBe(0);
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: v.up })).toBe(1);
    expect((await OldImport.findOne({ tenantId: org.user.tenantId, _id: claimed._id }).lean()).status).toBe('done');
  });

  it('undo takes the whole import out of the register; the same rows can then be read in again; twice is refused', async () => {
    const t = await send('invoice', sheetFile([['Date', 'Amount', 'Number'], ['01/06/2019', 100, 'UNDO1'], ['02/06/2019', 200, 'UNDO2']]), 'undo.xlsx');
    const c = body(await commit(t));
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: t.up })).toBe(2);
    // Finance cannot return it while something of it stands in the register, nor delete it.
    const ret = await api.post(`${V}/old-data/${t.up}/status`).set(finance.auth).send({ status: 'returned', reason: 'Please send again' });
    expect(ret.status).toBe(409);
    expect(ret.body.error.code).toBe('OLDDATA_DONE');
    const del = await api.delete(`${V}/old-data/${t.up}`).set(finance.auth);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('OLDDATA_IN_USE');
    // Only Finance can undo; another upload's batch id is not found.
    expect((await api.delete(`${V}/old-data/${t.up}/import/${c.batchId}`).set(sales.auth)).status).toBe(403);
    expect((await api.delete(`${V}/old-data/${s.up}/import/${c.batchId}`).set(finance.auth)).status).toBe(404);
    expect((await api.delete(`${V}/old-data/${t.up}/import/${c.batchId}`).set(otherFinance.auth)).status).toBe(404);
    const undone = body(await api.delete(`${V}/old-data/${t.up}/import/${c.batchId}`).set(finance.auth));
    expect(undone).toMatchObject({ batchId: c.batchId, undone: true, removed: 2 });
    expect(undone.upload.files[0]).toMatchObject({ state: 'pending', imports: [{ batchId: c.batchId, undone: true }] });
    expect(undone.upload.status).toBe('in_review');
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId, uploadId: t.up })).toBe(0);
    expect((await api.get(`${V}/old-data/records`).query({ uploadId: t.up }).set(finance.auth)).body.data).toEqual([]);
    const twice = await api.delete(`${V}/old-data/${t.up}/import/${c.batchId}`).set(finance.auth);
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('OLDDATA_NOTHING_TO_UNDO');
    // The rows come in again (the claim and the dedupe keys were freed), and the audit trail says who undid what, by counts.
    const again = body(await commit(t));
    expect(again).toMatchObject({ repeated: false, counts: { created: 2, skipped: 0 } });
    const audit = await AuditLog.findOne({ tenantId: org.user.tenantId, action: 'olddata.import.undo' }).setOptions(X).lean();
    expect(audit.summary).toMatch(/2 rows taken out of the register/);
    expect(audit.summary).not.toMatch(/UNDO/);
    // Undo, then the upload can be deleted.
    body(await api.delete(`${V}/old-data/${t.up}/import/${again.batchId}`).set(finance.auth));
    expect((await api.delete(`${V}/old-data/${t.up}`).set(finance.auth)).status).toBe(204);
  });

  it('exports the register as a CSV that a spreadsheet cannot turn into a formula; the look is audited first; a huge result is refused', async () => {
    const t = await send('ledger', sheetFile([['Date', 'Particulars', 'Vch No', 'Debit', 'Credit'], ['01/07/2019', '=cmd|calc', '+91 98400', '-50', '1,000.05'], ['02/07/2019', '@SUM(1)', 'tab\there', '10', ''], ['03/07/2019', 'Quote "x", y', 'V3', '', '0.07']]), 'export.xlsx');
    body(await commit(t, { negatives: true }));
    const r = await api.get(`${V}/old-data/records/export`).query({ uploadId: t.up }).set(finance.auth);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="old-records-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const text = r.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n').filter(Boolean);
    expect(lines[0]).toBe('Kind,Date,Number,Party,Description,Amount,Debit,Credit,Status');
    expect(lines).toHaveLength(4);
    // Newest first; text that starts a formula gets a quote in front; money is plain decimal text, a negative one too.
    expect(lines[1]).toBe('Ledger,2019-07-03,V3,,"Quote ""x"", y",,,0.07,');
    expect(lines[2]).toContain("'@SUM(1)");
    expect(lines[3]).toContain("'+91 98400");
    expect(lines[3]).toContain("'=cmd|calc");
    expect(lines[3]).toContain(',-50.00,1000.05,');
    for (const line of lines.slice(1)) for (const cell of line.split(',')) expect(cell).not.toMatch(/^[=+@]/);
    const audit = await AuditLog.findOne({ tenantId: org.user.tenantId, action: 'olddata.register.export' }).setOptions(X).sort({ createdAt: -1 }).lean();
    expect(audit.summary).toBe('Downloaded 3 rows of the register of old records');
    // Only Finance; limited per person; refused when the audit cannot be written; refused past the cap.
    expect((await api.get(`${V}/old-data/records/export`).set(sales.auth)).status).toBe(403);
    const realCreate = AuditLog.create;
    AuditLog.create = () => Promise.reject(new Error('audit down'));
    try {
      const down = await api.get(`${V}/old-data/records/export`).set(finance.auth);
      expect(down.status).toBe(503);
      expect(down.body.error.code).toBe('AUDIT_UNAVAILABLE');
    } finally {
      AuditLog.create = realCreate;
    }
    const keep = LIMITS.exportRows;
    LIMITS.exportRows = 2;
    try {
      const big = await api.get(`${V}/old-data/records/export`).query({ uploadId: t.up }).set(finance.auth);
      expect(big.status).toBe(400);
      expect(big.body.error.code).toBe('OLDDATA_EXPORT_TOO_BIG');
    } finally {
      LIMITS.exportRows = keep;
    }
  });

  it('the register is read only: no route adds, changes or removes a row but an import and its undo', async () => {
    const before = await LegacyRecord.countDocuments({ tenantId: org.user.tenantId });
    for (const [method, path] of [['post', '/old-data/records'], ['put', '/old-data/records'], ['patch', '/old-data/records'], ['delete', '/old-data/records'], ['delete', `/old-data/records/${new mongoose.Types.ObjectId()}`]]) {
      const r = await api[method](`${V}${path}`).set(finance.auth).send({ kind: 'invoice' });
      expect(r.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    }
    expect(await LegacyRecord.countDocuments({ tenantId: org.user.tenantId })).toBe(before);
  });
});

describe('customers and vendors go through the billing import engine into the live books', () => {
  const CUSTOMERS = [
    ['', ''],
    ['Customer Name', 'Mobile', 'Email', 'City', 'GSTIN'],
    ['Ravi Kumar', '9840011001', 'ravi@example.com', 'Chennai', ''],
    ['Anu Stores', '9840011002', '', 'Madurai', ''],
    ['', '9840011003', '', '', ''],
    ['Bad Phone', '12', '', '', ''],
    ['Ravi Again', '9840011001', '', '', ''],
  ];

  it('previews with the engine\'s own rules, numbers the rows as the sheet does, and stores nothing', async () => {
    const s = await send('customer', sheetFile(CUSTOMERS.slice(1)), 'customers.xlsx');
    const before = await countLive();
    const p = body(await preview(s));
    expect(p).toMatchObject({ kind: 'customer', target: 'customers', total: 5, creates: 2, invalid: 2, duplicates: 1, matchedBy: 'phone number' });
    expect(p.matched).toMatchObject({ name: 'customername', phone: 'mobile', email: 'email', city: 'city' });
    expect(p.fields.map((f) => f.key)).toContain('phone');
    expect(p.rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6]);
    expect(p.rows.find((r) => r.row === 4).errors.join(' ')).toMatch(/Name/);
    expect(p.rows.find((r) => r.row === 6).action).toBe('repeat');
    expect(await countLive()).toEqual(before);
    expect(await OldImport.countDocuments({ tenantId: org.user.tenantId, uploadId: s.up })).toBe(0);
    // Heading row and sheet rows are the sheet's own, also when there are rows above the headings.
    const t = await send('customer', sheetFile(CUSTOMERS), 'customers2.xlsx');
    const q = body(await preview(t, { headerRow: 2 }));
    expect(q.rows.map((r) => r.row)).toEqual([3, 4, 5, 6, 7]);
    expect(q.headerRow).toBe(2);
  });

  it('commit makes real customers, skips the ones that exist, and a second press does nothing more', async () => {
    const s = await send('customer', sheetFile(CUSTOMERS.slice(1)), 'customers commit.xlsx');
    const before = await countLive();
    const r = body(await commit(s));
    expect(r).toMatchObject({ target: 'customers', repeated: false, counts: { total: 5, created: 2, updated: 0, skipped: 1, invalid: 2 } });
    expect(r.errors.map((e) => e.row).sort()).toEqual([4, 5]);
    expect(r.totals).toBeNull();
    expect(r.upload).toMatchObject({ status: 'imported' });
    expect((await countLive()).customers).toBe(before.customers + 2);
    const ravi = await Customer.findOne({ tenantId: org.user.tenantId, phone: '9840011001' }).setOptions(X).lean();
    expect(ravi).toMatchObject({ name: 'Ravi Kumar', city: 'Chennai' });
    // The existing engine wrote its own audit row too (by its own counts).
    expect(await AuditLog.exists({ tenantId: org.user.tenantId, action: 'customer.import' })).toBeTruthy();
    const again = body(await commit(s));
    expect(again.repeated).toBe(true);
    expect((await countLive()).customers).toBe(before.customers + 2);
    // Another file with the same phone numbers: nothing new, so it stays in review.
    const dup = await send('customer', sheetFile(CUSTOMERS.slice(1)), 'customers dup.xlsx');
    const d = body(await commit(dup));
    expect(d.counts).toMatchObject({ created: 0, skipped: 3 });
    expect(d.upload.status).toBe('in_review');
    expect((await countLive()).customers).toBe(before.customers + 2);
    // "Update existing" changes a customer that is already there, and only with what the sheet has.
    const upd = await send('customer', sheetFile([['Customer Name', 'Mobile', 'City'], ['Ravi K.', '9840011001', 'Salem']]), 'customers update.xlsx');
    const u = body(await commit(upd, { update: true }));
    expect(u.counts).toMatchObject({ created: 0, updated: 1 });
    const after = await Customer.findOne({ tenantId: org.user.tenantId, phone: '9840011001' }).setOptions(X).lean();
    expect(after).toMatchObject({ name: 'Ravi K.', city: 'Salem' });
  });

  it('vendors are read the same way; a live import is not undone from here', async () => {
    const rows = [['Vendor Name', 'Phone', 'GSTIN', 'City'], ['Secure Vision', '9845012345', '', 'Bengaluru'], ['Cam Traders', '9845012346', '', 'Pune']];
    const s = await send('vendor', sheetFile(rows), 'vendors.xlsx');
    const p = body(await preview(s));
    expect(p).toMatchObject({ target: 'vendors', creates: 2, invalid: 0 });
    const before = await countLive();
    const r = body(await commit(s));
    expect(r.counts).toMatchObject({ created: 2 });
    expect((await countLive()).vendors).toBe(before.vendors + 2);
    const undo = await api.delete(`${V}/old-data/${s.up}/import/${r.batchId}`).set(finance.auth);
    expect(undo.status).toBe(409);
    expect(undo.body.error.code).toBe('OLDDATA_NOT_UNDOABLE');
    expect((await countLive()).vendors).toBe(before.vendors + 2);
    // Sent by another company, it never touches ours.
    const theirs = await send('vendor', sheetFile([['Vendor Name', 'Phone'], ['Their Vendor', '9845099999']]), 'theirs.xlsx', otherFinance);
    body(await commit(theirs, {}, otherFinance));
    expect(await Vendor.countDocuments({ tenantId: org.user.tenantId, name: 'Their Vendor' })).toBe(0);
    expect(await Vendor.countDocuments({ tenantId: other.user.tenantId, name: 'Their Vendor' })).toBe(1);
  });

  it('more rows than the engine takes at a time are refused with the engine\'s words', async () => {
    const rows = [['Name', 'Phone']];
    for (let i = 0; i < 5001; i += 1) rows.push([`Person ${i}`, `98400${String(i).padStart(5, '0')}`]);
    const s = await send('customer', sheetFile(rows), 'huge.xlsx');
    const r = await preview(s);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/at most 5,000 rows/i);
    expect(await OldImport.countDocuments({ tenantId: org.user.tenantId, uploadId: s.up })).toBe(0);
  }, 120_000);
});

describe('what Finance does with an upload that is partly read', () => {
  it('a sheet read in and a PDF filed make the upload imported; a returned upload cannot be read in', async () => {
    const sheet = sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 100, 'MIX1']]);
    const f1 = body(await sendFile(sales, sheet, 'mix.xlsx'), 201).id;
    const f2 = body(await sendFile(sales, PDF, 'mix.pdf'), 201).id;
    const up = body(await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'receipt', fileIds: [f1, f2] }), 201);
    const r = body(await api.post(`${V}/old-data/${up.id}/files/${f1}/import/commit`).set(finance.auth).send({}));
    expect(r.upload).toMatchObject({ status: 'in_review', summary: { files: 2, pending: 1, imported: 1 } });
    // Something of it stands in the register: it cannot be returned until that is undone.
    const stuck = await api.post(`${V}/old-data/${up.id}/status`).set(finance.auth).send({ status: 'returned', reason: 'Please send again' });
    expect(stuck.status).toBe(409);
    expect(stuck.body.error.code).toBe('OLDDATA_IN_USE');
    const filed = body(await api.post(`${V}/old-data/${up.id}/files/${f2}/file`).set(finance.auth).send({ reference: 'MIX-PDF' }));
    expect(filed.status).toBe('imported');
    expect(filed.summary).toEqual({ files: 2, pending: 0, filed: 1, imported: 1 });

    const second = await send('receipt', sheetFile([['Date', 'Amount', 'Number'], ['01/04/2019', 100, 'MIX2']]), 'mix2.xlsx');
    body(await api.post(`${V}/old-data/${second.up}/status`).set(finance.auth).send({ status: 'returned', reason: 'Wrong company' }));
    const late = await commit(second);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('OLDDATA_RETURNED');
    expect((await preview(second)).status).toBe(409);
    expect((await api.get(second.url('sheets')).set(finance.auth)).status).toBe(409);
  });

  it('deleting an upload whose sheet was read into the live customers is allowed (the customers are the books\' own)', async () => {
    const s = await send('customer', sheetFile([['Name', 'Phone'], ['Delete Test', '9840022001']]), 'cust del.xlsx');
    body(await commit(s));
    expect((await api.delete(`${V}/old-data/${s.up}`).set(finance.auth)).status).toBe(204);
    expect(await Customer.countDocuments({ tenantId: org.user.tenantId, phone: '9840022001' })).toBe(1);
    expect(await OldUpload.countDocuments({ tenantId: org.user.tenantId, _id: s.up })).toBe(0);
  });
});
