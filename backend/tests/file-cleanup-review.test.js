import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, newOrg, api } from './helpers.js';
import { FileObject, Setting, User } from '../src/models/index.js';
import { Project } from '../src/modules/projects/model.js';
import { saveFile } from '../src/services/files.service.js';
import { cleanFiles } from '../src/services/file-cleanup.js';
import { heldFileIds } from '../src/services/file-refs.js';

useTestApp();

/**
 * Review of the file clean-up (B2): what it must never remove. A file a record lists stays, whatever the record's state (in the
 * recycle bin, or with the id stored as a real ObjectId in a free-form setting), two runs at the same moment remove each file once,
 * and a file a person sent in from a real screen and attached there is still readable after the clean-up has run.
 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const DAY = 24 * 60 * 60 * 1000;
const X = { crossTenant: true };
const files = () => mongoose.connection.db.collection('files.files');
const bytesOf = async (f) => Boolean(await files().findOne({ _id: f.gridId }));
const age = (f, days, field = 'createdAt') => FileObject.collection.updateOne({ _id: f._id }, { $set: { [field]: new Date(Date.now() - days * DAY) } });
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

describe('what the clean-up must never remove', () => {
  let org, tenantId, ctx, n = 0;
  const make = (extra = {}) => {
    n += 1;
    return saveFile(ctx, { buffer: Buffer.concat([PNG, Buffer.from(`review${n}`)]), name: `r${n}.png`, mime: 'image/png', purpose: 'test.cleanup', ...extra });
  };
  beforeAll(async () => {
    org = await newOrg('File cleanup review');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    ctx = { tenantId, userId: new mongoose.Types.ObjectId(org.user.id), userName: 'Tester' };
  }, 60000);
  beforeEach(() => FileObject.collection.updateMany({}, { $set: { purgedAt: new Date() } }));

  it('keeps a file that only a record in the recycle bin lists', async () => {
    const f = await make();
    await age(f, 40);
    // A project that was deleted (soft) and still lists the file.
    const p = await Project.collection.insertOne({ tenantId, name: 'Deleted project', fileIds: [f._id], deletedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    expect((await heldFileIds(tenantId, [f._id])).has(String(f._id))).toBe(true);
    const r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ unclaimed: 0, keptHeld: 1 });
    expect(await bytesOf(f)).toBe(true);
    await Project.collection.deleteOne({ _id: p.insertedId });
  });

  it('keeps a file a company setting holds as a real ObjectId (not as text)', async () => {
    const f = await make();
    await age(f, 40);
    await Setting.create({ tenantId, key: 'test.objectid', value: { logo: f._id, nested: { list: [f._id] } } });
    const r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ unclaimed: 0, keptHeld: 1 });
    expect(await bytesOf(f)).toBe(true);
    await Setting.deleteOne({ tenantId, key: 'test.objectid' });
  });

  it('two runs at the same moment remove every file exactly once and fail on none', async () => {
    const made = [];
    for (let i = 0; i < 12; i += 1) { const f = await make(); await age(f, 20); made.push(f); }
    const [a, b] = await Promise.all([cleanFiles({ tenantId }), cleanFiles({ tenantId })]);
    expect(a.failed + b.failed).toBe(0);
    expect(a.unclaimed + b.unclaimed).toBe(12);
    for (const f of made) expect(await bytesOf(f)).toBe(false);
  });

  it('never looks at another company: its old unclaimed file stays when this company is cleaned', async () => {
    const other = await newOrg('File cleanup review other');
    const oc = { tenantId: new mongoose.Types.ObjectId(String(other.user.tenantId)), userId: new mongoose.Types.ObjectId(other.user.id), userName: 'Other' };
    const theirs = await saveFile(oc, { buffer: Buffer.concat([PNG, Buffer.from('theirs')]), name: 't.png', mime: 'image/png', purpose: 'test.cleanup' });
    await age(theirs, 40);
    await FileObject.collection.updateMany({ _id: { $ne: theirs._id } }, { $set: { purgedAt: new Date() } });
    await cleanFiles({ tenantId });
    expect(await bytesOf(theirs)).toBe(true);
    const r = await cleanFiles({ tenantId: oc.tenantId });
    expect(r.unclaimed).toBe(1);
    expect(await bytesOf(theirs)).toBe(false);
  });

  it('a photo sent in from the profile screen is still there and readable after the clean-up runs', async () => {
    const up = ok(await api.post(`${V}/files`).set(org.auth).field('purpose', 'user.photo').attach('file', PNG, { filename: 'me.png', contentType: 'image/png' }), 201);
    ok(await api.put(`${V}/users/me/photo`).set(org.auth).send({ fileId: up.id }));
    const f = await FileObject.findOne({ _id: up.id }).setOptions(X);
    await age(f, 60);
    const r = await cleanFiles({ tenantId });
    expect(r.unclaimed).toBe(0);
    expect(await bytesOf(f)).toBe(true);
    const mine = await User.findOne({ _id: org.user.id }).setOptions(X).lean();
    expect(String(mine.photoFileId)).toBe(String(up.id));
    const meta = ok(await api.get(`${V}/files/${up.id}`).set(org.auth));
    const raw = await api.get(meta.url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse((res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(raw.status).toBe(200);
    expect(raw.body.length).toBe(f.size);
  });
  it('a profile photo that is replaced, or taken off, is let go and its bytes are removed; the new one stays', async () => {
    const put = async (who) => ok(await api.post(`${V}/files`).set(who.auth).field('purpose', 'user.photo').attach('file', Buffer.concat([PNG, Buffer.from(String(Math.random()))]), { filename: 'p.png', contentType: 'image/png' }), 201);
    const first = await put(org);
    ok(await api.put(`${V}/users/me/photo`).set(org.auth).send({ fileId: first.id }));
    const second = await put(org);
    ok(await api.put(`${V}/users/me/photo`).set(org.auth).send({ fileId: second.id }));
    const [a, b] = [await FileObject.findOne({ _id: first.id }).setOptions(X), await FileObject.findOne({ _id: second.id }).setOptions(X)];
    expect(a.ref?.id).toBeFalsy(); // the old one is on no record now
    expect(String(b.ref.id)).toBe(String(org.user.id));
    for (const f of [a, b]) await age(f, 30);
    let r = await cleanFiles({ tenantId });
    expect(r).toMatchObject({ unclaimed: 1, failed: 0 });
    expect(await bytesOf(a)).toBe(false);
    expect(await bytesOf(b)).toBe(true);
    // Taking the photo off lets the second go too.
    ok(await api.delete(`${V}/users/me/photo`).set(org.auth));
    r = await cleanFiles({ tenantId });
    expect(r.unclaimed).toBe(1);
    expect(await bytesOf(b)).toBe(false);
    // Choosing the same photo again changes nothing.
    const third = await put(org);
    ok(await api.put(`${V}/users/me/photo`).set(org.auth).send({ fileId: third.id }));
    ok(await api.put(`${V}/users/me/photo`).set(org.auth).send({ fileId: third.id }));
    expect(String((await FileObject.findOne({ _id: third.id }).setOptions(X)).ref.id)).toBe(String(org.user.id));
  });
});
