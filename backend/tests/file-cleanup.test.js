import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';
import env from '../src/config/env.js';
import { useTestApp, newOrg } from './helpers.js';
import { FileObject, User, AuditLog, Setting } from '../src/models/index.js';
import { saveFile } from '../src/services/files.service.js';
import { cleanFiles } from '../src/services/file-cleanup.js';
import { registerFileHolder, declaredFilePaths, registeredFileHolders, heldFileIds } from '../src/services/file-refs.js';
import { runModuleJob } from '../src/jobs/scheduler.js';
import { modules } from '../src/modules/index.js';
import { logger } from '../src/utils/logger.js';

useTestApp();

/**
 * The clean-up of stored bytes that nobody will ask for again (services/file-cleanup.js, run by the scheduler as the module
 * `filecleanup`): uploads that were never put on a record, and files a record dropped, after 7 days; never a file a record
 * still lists (services/file-refs.js).
 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const DAY = 24 * 60 * 60 * 1000;
const X = { crossTenant: true };
const files = () => mongoose.connection.db.collection('files.files');
const bytesOf = async (f) => Boolean(await files().findOne({ _id: f.gridId }));
/** Moves the clock of a file back, as the driver (createdAt is immutable in the model). */
const age = (f, days, field = 'createdAt') => FileObject.collection.updateOne({ _id: f._id }, { $set: { [field]: new Date(Date.now() - days * DAY) } });
const row = (f) => FileObject.findOne({ _id: f._id }).setOptions({ ...X, withDeleted: true }).lean();

describe('the clean-up of unclaimed and dropped files', () => {
  let org, tenantId, ctx, otherOrg, otherCtx, user;
  let n = 0;
  const make = async (c, extra = {}) => {
    n += 1;
    const f = await saveFile(c, { buffer: Buffer.concat([PNG, Buffer.from(String(n))]), name: `f${n}.png`, mime: 'image/png', purpose: 'test.cleanup', ...extra });
    return f;
  };
  const untouched = async (f) => {
    expect(await bytesOf(f)).toBe(true);
    expect(await row(f)).toMatchObject({ deletedAt: null });
  };

  beforeAll(async () => {
    org = await newOrg('File cleanup');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    user = org.user;
    ctx = { tenantId, userId: new mongoose.Types.ObjectId(user.id), userName: 'Tester' };
    otherOrg = await newOrg('File cleanup other');
    otherCtx = { tenantId: new mongoose.Types.ObjectId(String(otherOrg.user.tenantId)), userId: new mongoose.Types.ObjectId(otherOrg.user.id), userName: 'Other' };
  }, 60000);

  // Each test starts from a clean slate: what earlier tests left is marked as already dealt with.
  beforeEach(() => FileObject.collection.updateMany({}, { $set: { purgedAt: new Date() } }));
  afterEach(() => { env.FILE_CLEANUP_ENABLED = 'true'; env.fileCleanupEnabled = true; });

  it('removes an upload that no record ever claimed after 7 days, and keeps a young one', async () => {
    const old = await make(ctx);
    const young = await make(ctx);
    const almost = await make(ctx);
    await age(old, 8);
    await age(almost, 6.9);
    const r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ dryRun: false, unclaimed: 1, dropped: 0, failed: 0 });
    expect(r.bytes).toBe(old.size);
    expect(await bytesOf(old)).toBe(false);
    expect(await row(old)).toMatchObject({ deletedAt: expect.any(Date), purgedAt: expect.any(Date) }); // the row stays as the record of it
    await untouched(young);
    await untouched(almost);
  });

  it('keeps a file on a record (it has a ref) however old it is', async () => {
    const attached = await make(ctx, { ref: { kind: 'Project', id: new mongoose.Types.ObjectId() } });
    await age(attached, 400);
    const r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ unclaimed: 0, dropped: 0 });
    await untouched(attached);
  });

  it('keeps an old file with no ref that a record still lists: a field declared as a reference, free-form settings, and a holder a module registers', async () => {
    // 1. User.photoFileId is declared `ref: 'FileObject'`, and nothing set the file's own ref.
    const photo = await make(ctx, { purpose: 'user.photo' });
    await User.updateOne({ _id: user.id }, { $set: { photoFileId: photo._id } }).setOptions(X);
    // 2. A company setting holds the id as text (the price list does).
    const sheet = await make(ctx, { purpose: 'price_list' });
    await Setting.create({ tenantId, key: 'test.pricelist', value: { fileId: String(sheet._id), note: 'kept in a setting' } });
    // 3. A module that keeps ids where no schema shows them registers itself.
    const custom = await make(ctx, { purpose: 'test.custom' });
    registerFileHolder('test custom holder', async (t, ids) => ids.filter((id) => String(id) === String(custom._id)));
    const loose = await make(ctx); // nobody holds this one
    for (const f of [photo, sheet, custom, loose]) await age(f, 30);
    const r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ unclaimed: 1, keptHeld: 3 });
    for (const f of [photo, sheet, custom]) await untouched(f);
    expect(await bytesOf(loose)).toBe(false);
    // Once the record lets go, the file goes too.
    await User.updateOne({ _id: user.id }, { $set: { photoFileId: null } }).setOptions(X);
    await Setting.deleteOne({ tenantId, key: 'test.pricelist' });
    registerFileHolder('test custom holder', async () => []);
    const again = await cleanFiles({ tenantId });
    expect(again).toMatchObject({ unclaimed: 3, keptHeld: 0 });
    for (const f of [photo, sheet, custom]) expect(await bytesOf(f)).toBe(false);
  });

  it('removes the bytes of a file a record dropped (taken off, older than 7 days), and keeps a young one and one a record still lists', async () => {
    const dropped = await make(ctx, { ref: { kind: 'Project', id: new mongoose.Types.ObjectId() } });
    const recent = await make(ctx, { ref: { kind: 'Project', id: new mongoose.Types.ObjectId() } });
    const listed = await make(ctx, { ref: { kind: 'Project', id: new mongoose.Types.ObjectId() } });
    for (const f of [dropped, recent, listed]) await FileObject.updateOne({ _id: f._id }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } }).setOptions({ ...X, withDeleted: true });
    await age(dropped, 9, 'deletedAt');
    await age(listed, 9, 'deletedAt');
    // A record (here the user's photo) still lists `listed`.
    await User.updateOne({ _id: user.id }, { $set: { photoFileId: listed._id } }).setOptions(X);
    const r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ unclaimed: 0, dropped: 1, keptHeld: 1, failed: 0 });
    expect(await bytesOf(dropped)).toBe(false);
    expect(await row(dropped)).toMatchObject({ purgedAt: expect.any(Date) });
    expect(await bytesOf(recent)).toBe(true);
    expect(await bytesOf(listed)).toBe(true);
    expect(await row(listed)).toMatchObject({ purgedAt: null });
    await User.updateOne({ _id: user.id }, { $set: { photoFileId: null } }).setOptions(X);
  });

  it('a dry run counts what would go and changes nothing', async () => {
    const a = await make(ctx);
    const b = await make(ctx, { ref: { kind: 'Project', id: new mongoose.Types.ObjectId() } });
    await age(a, 20);
    await FileObject.updateOne({ _id: b._id }, { $set: { deletedAt: new Date(Date.now() - 20 * DAY) } }).setOptions({ ...X, withDeleted: true });
    const dry = await cleanFiles({ tenantId, dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, unclaimed: 1, dropped: 1, bytes: a.size + b.size });
    expect(await bytesOf(a)).toBe(true);
    expect(await bytesOf(b)).toBe(true);
    expect(await row(a)).toMatchObject({ deletedAt: null, purgedAt: null });
    expect(await row(b)).toMatchObject({ purgedAt: null });
    const real = await cleanFiles({ tenantId });
    expect(real).toMatchObject({ unclaimed: 1, dropped: 1 });
    expect(await bytesOf(a)).toBe(false);
    expect(await bytesOf(b)).toBe(false);
    // Nothing is looked at twice.
    expect(await cleanFiles({ tenantId })).toMatchObject({ looked: 0, unclaimed: 0, dropped: 0 });
  });

  it('another company is never touched, and the audit and the log carry the count', async () => {
    const mine = await make(ctx);
    const theirs = await make(otherCtx);
    await age(mine, 10);
    await age(theirs, 10);
    const lines = [];
    const orig = logger.info.bind(logger);
    logger.info = (obj, msg) => { lines.push({ obj, msg }); return orig(obj, msg); };
    try {
      await cleanFiles({ tenantId });
    } finally {
      logger.info = orig;
    }
    expect(await bytesOf(mine)).toBe(false);
    await untouched(theirs);
    expect(lines.find((l) => l.msg === 'file clean-up')?.obj).toMatchObject({ unclaimed: 1, dropped: 0, keptHeld: 0, failed: 0 });
    const audited = await AuditLog.findOne({ tenantId, action: 'files.cleanup' }).sort({ createdAt: -1 }).setOptions(X).lean();
    expect(audited.summary).toMatch(/^Removed 1 unused upload and 0 removed files \(\d+ KB freed\)$/);
    // A dry run writes no audit row.
    const count = await AuditLog.countDocuments({ tenantId, action: 'files.cleanup' }).setOptions(X);
    const x = await make(ctx);
    await age(x, 10);
    await cleanFiles({ tenantId, dryRun: true });
    expect(await AuditLog.countDocuments({ tenantId, action: 'files.cleanup' }).setOptions(X)).toBe(count);
    await cleanFiles({ tenantId });
  });

  it('removes nothing when the check of who holds a file cannot be answered', async () => {
    const f = await make(ctx);
    await age(f, 12);
    registerFileHolder('test failing holder', async () => { throw new Error('the database is busy'); });
    try {
      await expect(cleanFiles({ tenantId })).rejects.toThrow(/busy/);
    } finally {
      registerFileHolder('test failing holder', async () => []);
    }
    await untouched(f);
    // With the holders answering again, the same file goes on the next run.
    await cleanFiles({ tenantId });
    expect(await bytesOf(f)).toBe(false);
  });

  it('runs through the scheduler like the other jobs, for each company, and can be switched off', async () => {
    const job = modules.flatMap((m) => m.jobs || []).find((j) => j.name === 'files.cleanup');
    expect(job).toBeTruthy();
    expect(job.everyMs).toBeGreaterThan(0);
    expect(modules.find((m) => m.key === 'filecleanup').jobs).toContain(job);
    const mine = await make(ctx);
    const theirs = await make(otherCtx);
    await age(mine, 15);
    await age(theirs, 15);
    env.FILE_CLEANUP_ENABLED = 'false';
    env.fileCleanupEnabled = false;
    await runModuleJob(job);
    await untouched(mine);
    await untouched(theirs);
    env.FILE_CLEANUP_ENABLED = 'true';
    env.fileCleanupEnabled = true;
    await runModuleJob(job);
    expect(await bytesOf(mine)).toBe(false);
    expect(await bytesOf(theirs)).toBe(false);
  });

  it('a file whose record could not be made leaves no bytes behind', async () => {
    const before = await files().countDocuments();
    await expect(saveFile(ctx, { buffer: PNG, name: 'x.png', mime: 'image/png', purpose: 'test.cleanup', origin: { kind: 'robot', id: new mongoose.Types.ObjectId() } })).rejects.toThrow();
    expect(await files().countDocuments()).toBe(before);
  });

  it('answers who holds a file from every declared reference, so a new field is covered without a list of names', async () => {
    const paths = declaredFilePaths();
    const names = new Set(paths.map(([model]) => model));
    // Spot checks from different modules: a core model, a module's, a sub-document and an array of sub-documents.
    expect(paths).toEqual(expect.arrayContaining([['User', 'photoFileId'], ['Task', 'proof.fileIds'], ['Service', 'photos.fileId'], ['Announcement', 'fileIds'], ['WaCampaign', 'audience.csvFileId']]));
    expect(names.size).toBeGreaterThan(30);
    expect(registeredFileHolders()).toContain('Setting values');
    const f = await make(ctx);
    expect((await heldFileIds(tenantId, [f._id])).size).toBe(0);
    expect((await heldFileIds(tenantId, [])).size).toBe(0);
  });
});

describe('no field that holds a file can be forgotten', () => {
  // Every ObjectId (or array of ObjectId) path whose name says it holds a file must be declared `ref: 'FileObject'` (found by the registry
  // by itself). The few below are not files and say what they are; a new one is a failing test, not a photo that vanishes after a week.
  const NOT_A_FILE = {
    'TradeTransfer.invoiceId': 'a billing document',
    'SerialUnit.receiptId': 'a goods receipt',
    'PurchaseOrder.shipments.invoiceId': 'a vendor invoice record',
    'PurchaseOrder.receiptIds': 'goods receipts',
    'DispatchSerial.receiptId': 'a goods receipt',
    'VendorClaim.receiptId': 'a goods receipt',
    'VendorClaim.receiptIds': 'goods receipts',
    'LegacyRecord.uploadId': 'an Old Data batch record',
    'OldImport.uploadId': 'an Old Data batch record',
    'BankStatement.uploadedBy': 'a user',
    'OldUpload.uploaderId': 'a user',
    'Settlement.statement.documentId': 'an employee document record (its file is EmployeeDocument.versions.fileId, declared)',
    'AssetAssignment.handoverDocumentId': 'an employee document record',
    'AssetAssignment.return.formDocumentId': 'an employee document record',
  };
  const NAME = /(file|photo|selfie|signature|attachment|receipt|voice|logo|seal|image|proof|media|document|upload|picture|avatar|scan)/i;
  it('lists every ObjectId path named like a file that is neither declared nor known not to be one', () => {
    const declared = new Set(declaredFilePaths().map(([m, p]) => `${m}.${p}`));
    const found = [];
    const walk = (schema, prefix, model, seen = new Set()) => {
      if (seen.has(schema)) return;
      seen.add(schema);
      for (const [path, type] of Object.entries(schema.paths)) {
        const element = type.embeddedSchemaType || type.caster;
        const kind = element?.instance || type.instance;
        const full = `${prefix}${path}`;
        if (kind === 'ObjectId' && NAME.test(path.split('.').pop()) && !declared.has(`${model}.${full}`) && !(`${model}.${full}` in NOT_A_FILE)) found.push(`${model}.${full}`);
        const child = type.schema || element?.schema;
        if (child) walk(child, `${full}.`, model, seen);
      }
    };
    for (const [name, m] of Object.entries(mongoose.models)) if (name !== 'FileObject') walk(m.schema, '', name);
    expect(found).toEqual([]);
  });
});
