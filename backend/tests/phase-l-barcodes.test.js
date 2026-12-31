import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Product } from '../src/models/index.js';
import { ensureBarcodeKeys, keyProducts } from '../src/services/barcode-keys.service.js';
import { barcodeKey, barcodeKeys, barcodeNote, normalBarcode, otherReadings } from '../src/utils/barcode.js';

/**
 * Phase L3: barcode edge cases. A product's barcode is compared by its barcodeKeys (its kept form in
 * capitals, and the other readings of the same number) under a unique multikey index, so two saves at the
 * same moment cannot both get through, whether their codes differ in case or are one number written two
 * ways; a code that is right as an EAN-8 and as a UPC-E is found, and refused as taken, in either reading;
 * a numbered label whose hyphens were taken out because its digits are a barcode number says so; products
 * written without keys are keyed again and again, not only at a restart.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const msg = (r) => r.body.error?.message || '';
const as = (who) => ({
  get: (p) => api.get(V + p).set(who.auth),
  post: (p, b = {}) => api.post(V + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V + p).set(who.auth).send(b),
  del: (p) => api.delete(V + p).set(who.auth),
});
const oid = (id) => new mongoose.Types.ObjectId(String(id));
/** The product as stored (no schema, no tenant guard): what the database holds. */
const raw = (id) => Product.collection.findOne({ _id: oid(id) });

let seq = 0;
async function portalLogin(org, path, name) {
  seq += 1;
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.l3.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}

// 12345106 is right as an EAN-8 and as a UPC-E; the UPC-A the UPC-E stands for is 123000004516.
const BOTH = '12345106';
const BOTH_UPCA = '123000004516';

describe('L3 the barcode helpers', () => {
  it('keys a code in its kept form and in capitals, so case and printing marks do not make two codes', () => {
    expect(barcodeKey(' abc-1 ')).toBe('ABC-1');
    expect(barcodeKey('ABC-1')).toBe('ABC-1');
    expect(barcodeKey('8 901234 567890')).toBe('8901234567890');
    expect(barcodeKey('0012345678905')).toBe('012345678905'); // an EAN-13 starting with 0 is the UPC-A
    expect(barcodeKey('04252614')).toBe('042100005264'); // a UPC-E that is no EAN-8 is the UPC-A
    for (const none of ['', '   ', null, undefined]) expect(barcodeKey(none)).toBe('');
    expect(barcodeKeys('')).toEqual([]);
  });

  it('reads a code that is both an EAN-8 and a UPC-E either way, and a UPC-A that squeezes into such an EAN-8 either way', () => {
    expect(normalBarcode(BOTH)).toBe(BOTH); // kept as the EAN-8
    expect(otherReadings(BOTH)).toEqual([BOTH_UPCA]);
    expect(otherReadings(BOTH_UPCA)).toEqual([BOTH]);
    expect(barcodeKeys(BOTH)).toEqual([BOTH, BOTH_UPCA]);
    expect(barcodeKeys(BOTH_UPCA)).toEqual([BOTH_UPCA, BOTH]);
    // Four ways to squeeze zeros out: each with an EAN-8 that is also right (found by search, kept here as a check of the rule).
    for (const e of ['00000284', '00000352', '00000499', '00000567', '12345052', '12345151']) {
      const [a] = otherReadings(e);
      expect(a).toHaveLength(12);
      expect(otherReadings(a)).toContain(e);
    }
    // One way only: an EAN-8 that is no UPC-E, a UPC-E that is no EAN-8 (kept as its UPC-A, which has no EAN-8 form), text, other lengths.
    expect(otherReadings('96385074')).toEqual([]); // starts with 9
    expect(otherReadings('04252614')).toEqual([]);
    expect(otherReadings('042100005264')).toEqual([]);
    expect(otherReadings('ABC-123')).toEqual([]);
    expect(otherReadings('4006381333931')).toEqual([]);
    expect(otherReadings('036000291452')).toEqual([]); // number system 0, but it does not squeeze
  });

  it('tells what taking the separators out did, only when it did', () => {
    const note = (typed) => barcodeNote(typed, normalBarcode(typed));
    expect(note('2024-0004')).toMatch(/is kept as 20240004.*valid EAN-8 number.*hyphens are taken out.*add a letter/);
    expect(note('590 1234 12345 7')).toMatch(/is kept as 5901234123457.*EAN-13.*spaces/);
    // The same sentence is shown before anything is saved (an import's preview) and after: no "was saved" / "were taken out".
    for (const typed of ['2024-0004', '590 1234 12345 7', '2024 0004', '0 36000-29145 2']) {
      expect(note(typed)).toMatch(/^This barcode is kept as /);
      expect(note(typed)).not.toMatch(/\bsaved\b|\bwas\b|\bwere\b/);
    }
    expect(note('2024-0001')).toBe(''); // not a barcode number: kept as typed
    expect(note('20240004')).toBe(''); // nothing taken out
    expect(note('L-2024-0004')).toBe('');
    expect(note('')).toBe('');
  });
});

describe('L3 one barcode per product in the database, whatever the case and whatever writes it', () => {
  let org, A, tenantId;
  const base = () => ({ tenantId, price: 100, name: `Direct ${++seq}` });
  beforeAll(async () => {
    org = await newOrg('Barcode keys');
    A = as(org);
    tenantId = oid(org.user.tenantId);
  });

  it('has the unique index on the keys for products not deleted, and none on the barcode as typed', async () => {
    const idx = await Product.collection.indexes();
    const key = idx.find((i) => i.name === 'tenantId_1_barcodeKeys_1');
    expect(key).toMatchObject({ unique: true, key: { tenantId: 1, barcodeKeys: 1 }, partialFilterExpression: { barcodeKeys: { $gt: '' }, deletedAt: null } });
    expect(idx.some((i) => Object.hasOwn(i.key, 'barcode') || Object.hasOwn(i.key, 'barcodeKey'))).toBe(false);
  });

  it('lets exactly one of two saves with "abc-1" and "ABC-1" at the same moment through (through the API, five rounds)', async () => {
    for (let n = 1; n <= 5; n += 1) {
      const both = await Promise.all([
        A.post('/products', { name: `Lower ${n}`, price: 10, barcode: `race-${n}` }),
        A.post('/products', { name: `Upper ${n}`, price: 10, barcode: `RACE-${n}` }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      const won = both.find((r) => r.status === 201).body.data;
      const lost = both.find((r) => r.status === 409);
      const sent = both[0].status === 409 ? `race-${n}` : `RACE-${n}`; // the code the second one sent
      expect(msg(lost)).toBe(`The barcode ${sent} is already on ${won.name}`);
      expect(lost.body.error.details.fieldErrors.barcode).toBe(msg(lost));
      expect(await Product.collection.countDocuments({ tenantId, barcodeKeys: `RACE-${n}` })).toBe(1);
    }
  });

  it('lets exactly one of two edits to "abc" and "ABC" at the same moment through, and leaves the other product as it was', async () => {
    for (let n = 1; n <= 3; n += 1) {
      const [a, b] = await Promise.all([`Edit lower ${n}`, `Edit upper ${n}`].map(async (name) => ok(await A.post('/products', { name, price: 10 }), 201)));
      const both = await Promise.all([A.patch(`/products/${a.id}`, { barcode: `edit-${n}` }), A.patch(`/products/${b.id}`, { barcode: `EDIT-${n}` })]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const lost = both[0].status === 409 ? a : b;
      expect(msg(both.find((r) => r.status === 409))).toMatch(new RegExp(`^The barcode (edit|EDIT)-${n} is already on Edit (lower|upper) ${n}$`));
      expect((await raw(lost.id)).barcodeKeys).toBeUndefined();
      expect((await raw(lost.id)).barcode).toBeUndefined();
      expect(await Product.collection.countDocuments({ tenantId, barcodeKeys: `EDIT-${n}` })).toBe(1);
    }
  });

  it('refuses the second of two direct saves, even when nothing checked first (the index alone holds)', async () => {
    const r = await Promise.allSettled([
      Product.create({ ...base(), barcode: 'db-race-1' }),
      Product.create({ ...base(), barcode: 'DB-RACE-1' }),
    ]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    const err = r.find((x) => x.status === 'rejected').reason;
    expect(err.code).toBe(11000);
    expect(err.keyPattern).toEqual({ tenantId: 1, barcodeKeys: 1 });
  });

  it('refuses the second of two direct saves of one number written two ways, and of two numbers that read as one, whatever checked first', async () => {
    // 12345106 (EAN-8) and 123000004516 (its UPC-A); 00000505 and 00000055 (two EAN-8s) both read as UPC-A 000000000055.
    for (const [a, b] of [[BOTH, BOTH_UPCA], [BOTH_UPCA, BOTH], ['00000505', '00000055'], ['00000055', '000000000055']]) {
      const r = await Promise.allSettled([Product.create({ ...base(), barcode: a }), Product.create({ ...base(), barcode: b })]);
      expect(r.map((x) => x.status).sort(), `${a} and ${b} at the same moment`).toEqual(['fulfilled', 'rejected']);
      expect(r.find((x) => x.status === 'rejected').reason).toMatchObject({ code: 11000, keyPattern: { tenantId: 1, barcodeKeys: 1 } });
      // Whichever won, the loser is not in the database, and the keys of the winner are both readings.
      const won = r.find((x) => x.status === 'fulfilled').value;
      expect((await raw(won._id)).barcodeKeys).toEqual(barcodeKeys(won.barcode));
      await Product.collection.deleteMany({ tenantId, barcode: { $in: [a, b] } }); // for the next pair
    }
  });

  it('lets exactly one of two saves of one number written two ways at the same moment through the API (five numbers, both orders)', async () => {
    // Each of these is right as an EAN-8 and as a UPC-E: its UPC-A is the other way to write it.
    for (const [n, ean8] of ['00000284', '00000352', '00000499', '12345052', '12345151'].entries()) {
      const [upca] = otherReadings(ean8);
      const [first, second] = n % 2 ? [upca, ean8] : [ean8, upca];
      const both = await Promise.all([
        A.post('/products', { name: `Reading one ${n}`, price: 10, barcode: first }),
        A.post('/products', { name: `Reading two ${n}`, price: 10, barcode: second }),
      ]);
      expect(both.map((r) => r.status).sort(), `${first} and ${second}`).toEqual([201, 409]);
      const lost = both.find((r) => r.status === 409);
      expect(msg(lost)).toMatch(/^The barcode \d+ is already on Reading (one|two) \d( \(SKU .+\))? as \d+ \(the same number written the other way\)$/);
      expect(lost.body.error.details.fieldErrors.barcode).toBe(msg(lost));
      // One product answers a scan of either reading.
      const won = both.find((r) => r.status === 201).body.data;
      expect(ok(await A.get(`/products/barcode?code=${ean8}`)).id).toBe(won.id);
      expect(ok(await A.get(`/products/barcode?code=${upca}`)).id).toBe(won.id);
    }
  });

  it('refuses a number that reads as the same UPC-A as another product’s, saved one after the other, and shadows nothing', async () => {
    // 00000505 and 00000055 are both right EAN-8s, and a scan of UPC-A 000000000055 is each of them.
    const one = ok(await A.post('/products', { name: 'Sibling one', price: 10, barcode: '00000505' }), 201);
    const two = await A.post('/products', { name: 'Sibling two', price: 10, barcode: '00000055' });
    expect(two.status).toBe(409);
    expect(msg(two)).toBe('The barcode 00000055 is already on Sibling one as 00000505 (a scan of 000000000055 would read as both)');
    expect(two.body.error.details.productId).toBe(one.id);
    // An edit is held the same way.
    const free = ok(await A.post('/products', { name: 'Sibling three', price: 10 }), 201);
    const edit = await A.patch(`/products/${free.id}`, { barcode: '00000055' });
    expect(edit.status).toBe(409);
    expect(msg(edit)).toBe(msg(two));
    // A scan of the shared UPC-A finds the one product.
    expect(ok(await A.get('/products/barcode?code=000000000055')).id).toBe(one.id);
    // Deleting it frees every reading of it.
    expect((await A.del(`/products/${one.id}`)).status).toBe(204);
    expect(ok(await A.patch(`/products/${free.id}`, { barcode: '00000055' })).barcode).toBe('00000055');
    expect(ok(await A.get('/products/barcode?code=000000000055')).id).toBe(free.id);
  });

  it('sets the key on every way a product is written, and takes it away when the barcode goes', async () => {
    // save / create
    const p = await Product.create({ ...base(), barcode: 'wp-save-1' });
    expect((await raw(p._id)).barcodeKeys).toEqual(['WP-SAVE-1']);
    p.barcode = 'WP-save-2';
    await p.save();
    expect((await raw(p._id)).barcodeKeys).toEqual(['WP-SAVE-2']);
    p.name = 'Renamed';
    await p.save(); // barcode untouched: key untouched
    expect((await raw(p._id)).barcodeKeys).toEqual(['WP-SAVE-2']);
    p.barcode = undefined;
    await p.save();
    expect((await raw(p._id)).barcodeKeys).toBeUndefined();

    // updateOne: $set, plain field, $unset
    const q = await Product.create({ ...base(), barcode: 'wp-upd-1' });
    await Product.updateOne({ tenantId, _id: q._id }, { $set: { barcode: 'wp-upd-2' } });
    expect((await raw(q._id)).barcodeKeys).toEqual(['WP-UPD-2']);
    await Product.updateOne({ tenantId, _id: q._id }, { barcode: '8 901234 567890' });
    expect(await raw(q._id)).toMatchObject({ barcode: '8 901234 567890', barcodeKeys: ['8901234567890'] }); // keyed as it is looked up
    await Product.updateOne({ tenantId, _id: q._id }, { $set: { barcode: '' } });
    expect((await raw(q._id)).barcodeKeys).toBeUndefined();
    await Product.updateOne({ tenantId, _id: q._id }, { $set: { barcode: 'wp-upd-3' } });
    await Product.updateOne({ tenantId, _id: q._id }, { $unset: { barcode: '' } });
    expect(await raw(q._id)).toMatchObject({ name: q.name });
    expect((await raw(q._id)).barcodeKeys).toBeUndefined();
    expect((await raw(q._id)).barcode).toBeUndefined();

    // updateMany and findOneAndUpdate
    const [m1, m2] = await Promise.all(['wp-many-1', 'wp-many-2'].map((barcode) => Product.create({ ...base(), barcode })));
    await Product.updateMany({ tenantId, _id: m1._id }, { $set: { barcode: 'wp-many-1b' } });
    expect((await raw(m1._id)).barcodeKeys).toEqual(['WP-MANY-1B']);
    const f = await Product.findOneAndUpdate({ tenantId, _id: m2._id }, { $set: { barcode: 'wp-many-2b' } }, { returnDocument: 'after' });
    expect(f.barcode).toBe('wp-many-2b');
    expect((await raw(m2._id)).barcodeKeys).toEqual(['WP-MANY-2B']);
    // another field alone leaves the key
    await Product.updateOne({ tenantId, _id: m2._id }, { $set: { price: 5 } });
    expect((await raw(m2._id)).barcodeKeys).toEqual(['WP-MANY-2B']);
    // an update that holds the code's other case is refused by the index
    await expect(Product.updateMany({ tenantId, _id: m1._id }, { $set: { barcode: 'WP-MANY-2B' } })).rejects.toMatchObject({ code: 11000 });
    await expect(Product.findOneAndUpdate({ tenantId, _id: m1._id }, { barcode: 'Wp-Many-2b' })).rejects.toMatchObject({ code: 11000 });

    // insertMany and bulkWrite (insertOne, updateOne, updateMany, replaceOne)
    const many = await Product.insertMany([{ ...base(), barcode: 'wp-ins-1' }, { ...base() }]);
    expect((await raw(many[0]._id)).barcodeKeys).toEqual(['WP-INS-1']);
    expect((await raw(many[1]._id)).barcodeKeys).toBeUndefined();
    await expect(Product.insertMany([{ ...base(), barcode: 'WP-INS-1' }])).rejects.toMatchObject({ code: 11000 });
    await Product.bulkWrite([
      { insertOne: { document: { ...base(), name: 'Bulk inserted', barcode: 'wp-bulk-1' } } },
      { updateOne: { filter: { tenantId, _id: many[1]._id }, update: { $set: { barcode: 'wp-bulk-2' } } } },
      { updateMany: { filter: { tenantId, _id: many[0]._id }, update: { barcode: 'wp-bulk-3' } } },
    ]);
    expect((await Product.collection.findOne({ tenantId, name: 'Bulk inserted' })).barcodeKeys).toEqual(['WP-BULK-1']);
    expect((await raw(many[1]._id)).barcodeKeys).toEqual(['WP-BULK-2']);
    expect((await raw(many[0]._id)).barcodeKeys).toEqual(['WP-BULK-3']);
    await expect(Product.bulkWrite([{ updateOne: { filter: { tenantId, _id: many[0]._id }, update: { $set: { barcode: 'WP-BULK-2' } } } }])).rejects.toMatchObject({ code: 11000 });
    await Product.bulkWrite([{ replaceOne: { filter: { tenantId, _id: many[1]._id }, replacement: { tenantId, name: 'Replaced', price: 1, barcode: 'wp-repl-1' } } }]);
    expect(await raw(many[1]._id)).toMatchObject({ name: 'Replaced', barcodeKeys: ['WP-REPL-1'] });
    await Product.replaceOne({ tenantId, _id: many[1]._id }, { tenantId, name: 'Replaced again', price: 1 });
    expect((await raw(many[1]._id)).barcodeKeys).toBeUndefined();

    // a pipeline update cannot be followed
    await expect(Product.updateOne({ tenantId, _id: many[0]._id }, [{ $set: { barcode: 'x-pipeline' } }], { updatePipeline: true })).rejects.toThrow(/update pipeline/);
    await expect(Product.bulkWrite([{ updateOne: { filter: { tenantId, _id: many[0]._id }, update: [{ $set: { barcode: 'x-pipeline' } }] } }])).rejects.toThrow(/update pipeline/);
    await Product.updateOne({ tenantId, _id: many[0]._id }, [{ $set: { price: 7 } }], { updatePipeline: true }); // one that leaves the barcode alone is fine
    expect(await raw(many[0]._id)).toMatchObject({ price: 7, barcodeKeys: ['WP-BULK-3'] });
  });

  it('never shows the key, and lookups find a product in any case', async () => {
    const made = ok(await A.post('/products', { name: 'Shown product', price: 10, barcode: 'show-me-1' }), 201);
    expect(made).not.toHaveProperty('barcodeKeys');
    expect(ok(await A.get('/products/barcode?code=SHOW-ME-1'))).not.toHaveProperty('barcodeKeys');
    expect(ok(await A.get('/products/barcode?code=SHOW-ME-1')).id).toBe(made.id);
    expect(ok(await A.get('/products?q=Show-Me-1'))[0].id).toBe(made.id);
    expect(ok(await A.get(`/billing/products/${made.id}/detail`)).product).not.toHaveProperty('barcodeKeys');
    expect(ok(await A.patch(`/products/${made.id}`, { price: 11 }))).not.toHaveProperty('barcodeKeys');
  });

  it('refuses another case of a code on a patch, freeing it again when the product is deleted', async () => {
    const one = ok(await A.post('/products', { name: 'Case holder', price: 10, barcode: 'Case-Code-9' }), 201);
    const two = ok(await A.post('/products', { name: 'Case taker', price: 10 }), 201);
    const r = await A.patch(`/products/${two.id}`, { barcode: 'CASE-CODE-9' });
    expect(r.status).toBe(409);
    expect(msg(r)).toBe('The barcode CASE-CODE-9 is already on Case holder');
    expect((await A.del(`/products/${one.id}`)).status).toBe(204);
    expect(ok(await A.patch(`/products/${two.id}`, { barcode: 'CASE-CODE-9' })).barcode).toBe('CASE-CODE-9');
  });

  it('runs a lookup on the key index', async () => {
    const found = await Product.find({ tenantId, barcodeKeys: { $in: ['SHOW-ME-1', 'OTHER'] }, deletedAt: null }).hint('tenantId_1_barcodeKeys_1');
    expect(found.map((p) => p.barcode)).toEqual(['show-me-1']);
    const plan = await Product.find({ tenantId, barcodeKeys: { $in: ['SHOW-ME-1'] }, deletedAt: null }).explain('queryPlanner');
    expect(JSON.stringify(plan.queryPlanner)).toContain('tenantId_1_barcodeKeys_1');
  });
});

describe('L3 products from before the key: the start-up pass', () => {
  let org, tenantId, other;
  beforeAll(async () => {
    org = await newOrg('Legacy keys');
    other = await newOrg('Legacy keys other');
    tenantId = oid(org.user.tenantId);
  });

  it('gives each product its key, oldest first, leaves a case-variant duplicate without one and names it, drops the old index, and changes nothing the second time', async () => {
    // As an older server left them: the unique index on the barcode as typed, and products with no key.
    await Product.collection.createIndex({ tenantId: 1, barcode: 1 }, { name: 'tenantId_1_barcode_1', unique: true, partialFilterExpression: { barcode: { $gt: '' }, deletedAt: null } });
    const t = (d) => new Date(Date.UTC(2026, 0, d));
    const legacy = (name, barcode, extra = {}) => ({ _id: new mongoose.Types.ObjectId(), tenantId, name, price: 100, deletedAt: null, ...(barcode ? { barcode } : {}), createdAt: t(1), updatedAt: t(1), ...extra });
    const older = legacy('Older', 'lg-1', { createdAt: t(1) });
    const newer = legacy('Newer', 'LG-1', { createdAt: t(5) }); // same code in another case: could be saved at the same instant
    const printed = legacy('Printed', '8 901234 567890');
    const label = legacy('Label', '2024-0001');
    const deleted = legacy('Gone', 'lg-gone', { deletedAt: t(3) });
    const none = legacy('No code', null);
    const empty = legacy('Empty code', '');
    const theirs = { ...legacy('Theirs', 'lg-1'), tenantId: oid(other.user.tenantId) };
    const keyed = legacy('Already keyed', 'lg-keyed', { barcodeKeys: ['LG-KEYED'] });
    await Product.collection.insertMany([newer, older, printed, label, deleted, none, empty, theirs, keyed]);

    const first = await ensureBarcodeKeys();
    // Two companies' products hold 'lg-1': the other company's takes it as well; only this company's newer one clashes.
    expect(first.keyed).toBe(5); // older, printed, label, deleted, and the other company's; not the clashing one, nor those with no code or a key already
    expect(first.clashes).toEqual([{ tenantId: String(tenantId), productId: String(newer._id), name: 'Newer', barcode: 'LG-1', heldBy: { productId: String(older._id), name: 'Older' } }]);

    const keyOf = async (p) => (await Product.collection.findOne({ _id: p._id })).barcodeKeys;
    expect(await keyOf(older)).toEqual(['LG-1']);
    expect(await keyOf(newer)).toBeUndefined();
    expect(await keyOf(printed)).toEqual(['8901234567890']);
    expect(await keyOf(label)).toEqual(['2024-0001']);
    expect(await keyOf(deleted)).toEqual(['LG-GONE']);
    expect(await keyOf(none)).toBeUndefined();
    expect(await keyOf(empty)).toBeUndefined();
    expect(await keyOf(theirs)).toEqual(['LG-1']);
    expect(await keyOf(keyed)).toEqual(['LG-KEYED']);
    // The old index stays while a product with a barcode is left without keys (the clash is for a person to settle).
    const has = async (name) => (await Product.collection.indexes()).some((i) => i.name === name);
    expect(first.dropped).toBe(false);
    expect(await has('tenantId_1_barcode_1')).toBe(true);
    expect(await has('tenantId_1_barcodeKeys_1')).toBe(true);

    // Again: the same two products still clash, nothing else changes.
    const again = await ensureBarcodeKeys();
    expect(again.keyed).toBe(0);
    expect(again.dropped).toBe(false);
    expect(again.clashes.map((c) => c.productId)).toEqual([String(newer._id)]);

    // The keyed ones are held by the index from now on: through the API, in any case.
    const A = as(org);
    const copy = await A.post('/products', { name: 'Printed again', price: 1, barcode: '8901234567890' });
    expect(copy.status).toBe(409);
    expect(msg(copy)).toBe('The barcode 8901234567890 is already on Printed');
    expect((await A.post('/products', { name: 'Older again', price: 1, barcode: 'Lg-1' })).status).toBe(409);
    expect(ok(await A.get('/products/barcode?code=lg-1')).id).toBe(String(older._id));
    // The one left without a key can be given another barcode, and is then keyed like the rest.
    expect(ok(await A.patch(`/products/${newer._id}`, { barcode: 'LG-1-NEW' })).barcode).toBe('LG-1-NEW');
    expect(await keyOf(newer)).toEqual(['LG-1-NEW']);
    // Nothing is left without keys now: the old index goes, once.
    const settled = await ensureBarcodeKeys();
    expect(settled).toMatchObject({ keyed: 0, clashes: [], dropped: true });
    expect(await has('tenantId_1_barcode_1')).toBe(false);
    expect(await ensureBarcodeKeys()).toMatchObject({ keyed: 0, clashes: [], dropped: false });

    // A product written before its keys were made (an older server still running) is found by its barcode
    // as typed until the next pass keys it.
    const solo = legacy('Unkeyed only', 'lg-solo');
    await Product.collection.insertOne(solo);
    expect(ok(await A.get('/products/barcode?code=LG-SOLO')).id).toBe(String(solo._id));
    expect((await ensureBarcodeKeys()).keyed).toBe(1);
    expect(await keyOf(solo)).toEqual(['LG-SOLO']);
    expect(ok(await A.get('/products/barcode?code=LG-SOLO')).id).toBe(String(solo._id));
  });

  it('a product written without keys after start-up is found, held against a copy, and keyed by the periodic job, not only at a restart', async () => {
    const A = as(org);
    await ensureBarcodeKeys();
    // What an older server still running writes: a barcode and no keys (and no index of the old kind to stop it).
    const stray = (name, barcode, tenant = tenantId) => ({ _id: new mongoose.Types.ObjectId(), tenantId: tenant, name, price: 100, deletedAt: null, barcode, createdAt: new Date(), updatedAt: new Date() });
    const one = stray('Stray one', 'ZZ-LEG-1');
    const theirs = stray('Their stray', 'ZZ-LEG-2', oid(other.user.tenantId));
    await Product.collection.insertMany([one, theirs]);
    // Before anything keys it: found by the pickers' search and by the scan, in any case, and not duplicated.
    expect(ok(await A.get('/products?q=ZZ-LEG-1'))[0].id).toBe(String(one._id));
    expect(ok(await A.get('/products?q=zz-leg-1'))[0].id).toBe(String(one._id));
    expect(ok(await A.get('/products/barcode?code=zz-leg-1')).id).toBe(String(one._id));
    const copy = await A.post('/products', { name: 'Stray copy', price: 1, barcode: 'zz-LEG-1' });
    expect(copy.status).toBe(409);
    expect(msg(copy)).toBe('The barcode zz-LEG-1 is already on Stray one');
    const edit = ok(await A.post('/products', { name: 'Stray taker', price: 1 }), 201);
    expect((await A.patch(`/products/${edit.id}`, { barcode: 'ZZ-leg-1' })).status).toBe(409);
    expect((await raw(one._id)).barcodeKeys).toBeUndefined();

    // The periodic job (billing.barcodeKeys) keys this company's, and only this company's.
    const { modules } = await import('../src/modules/index.js');
    const job = modules.flatMap((m) => m.jobs || []).find((j) => j.name === 'billing.barcodeKeys');
    expect(job).toMatchObject({ everyMs: 6 * 3600_000 });
    await job.run({ tenantId: org.user.tenantId });
    expect((await raw(one._id)).barcodeKeys).toEqual(['ZZ-LEG-1']);
    expect((await raw(theirs._id)).barcodeKeys).toBeUndefined();
    // Held by the index from now on, found the same.
    expect(ok(await A.get('/products?q=ZZ-LEG-1'))[0].id).toBe(String(one._id));
    expect((await A.post('/products', { name: 'Stray copy 2', price: 1, barcode: 'ZZ-LEG-1' })).status).toBe(409);
    expect(await keyProducts({ tenantId: other.user.tenantId })).toMatchObject({ keyed: 1, clashes: [] });
    expect((await raw(theirs._id)).barcodeKeys).toEqual(['ZZ-LEG-2']);
    expect(await keyProducts()).toMatchObject({ keyed: 0, clashes: [] });
  });

  it('a product keyed at its save wins over an older one written without keys: the older is named, left as it was, and still found by its barcode', async () => {
    const A = as(org);
    const old = { _id: new mongoose.Types.ObjectId(), tenantId, name: 'Old keyless', price: 100, deletedAt: null, barcode: 'ZZ-WIN-1', createdAt: new Date(2020, 0, 1), updatedAt: new Date(2020, 0, 1) };
    // The newer one is saved by this server (keyed) while the older, from an older server, has no keys.
    const made = ok(await A.post('/products', { name: 'New keyed', price: 1, barcode: 'ZZ-WIN-0' }), 201);
    await Product.collection.insertOne(old);
    await Product.collection.updateOne({ _id: new mongoose.Types.ObjectId(made.id) }, { $set: { barcode: 'zz-win-1', barcodeKeys: ['ZZ-WIN-1'] } });
    const r = await keyProducts({ tenantId });
    expect(r.keyed).toBe(0);
    expect(r.clashes).toEqual([{ tenantId: String(tenantId), productId: String(old._id), name: 'Old keyless', barcode: 'ZZ-WIN-1', heldBy: { productId: made.id, name: 'New keyed' } }]);
    expect((await raw(old._id)).barcodeKeys).toBeUndefined();
    // A scan finds the keyed one first.
    expect(ok(await A.get('/products/barcode?code=ZZ-WIN-1')).id).toBe(made.id);
  });
});

describe('L3 a code that is both an EAN-8 and a UPC-E: found and held in either reading', () => {
  let org, A, cam, D;
  beforeAll(async () => {
    org = await newOrg('Both readings');
    await setOrgPlan(org, 'enterprise');
    A = as(org);
    cam = ok(await A.post('/products', { name: 'Both camera', sku: 'BC-1', price: 2500, barcode: BOTH }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Both Dealer', phone: '9840079777', company: 'Both Dealer' }), 201);
    const dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    D = await portalLogin(org, `network/${dealer.id}`, 'Person at Both Dealer');
  });

  it('is kept as the EAN-8 and found by it and by the UPC-A it stands for', async () => {
    expect(cam.barcode).toBe(BOTH);
    expect(ok(await A.get(`/products/barcode?code=${BOTH}`)).id).toBe(cam.id);
    expect(ok(await A.get(`/products/barcode?code=${BOTH_UPCA}`)).id).toBe(cam.id);
    // As a scanner may send the UPC-A, as an EAN-13 with a 0 in front, or with printing spaces.
    expect(ok(await A.get(`/products/barcode?code=0${BOTH_UPCA}`)).id).toBe(cam.id);
    expect(ok(await A.get(`/products/barcode?code=${encodeURIComponent('1 23000 004516')}`)).id).toBe(cam.id);
    // Only the whole number: a part of it finds nothing.
    expect((await A.get(`/products/barcode?code=${BOTH_UPCA.slice(0, 8)}`)).status).toBe(404);
  });

  it('is found by the search of the pickers and of the dealer’s catalogue by either reading, first in the list', async () => {
    const named = ok(await A.post('/products', { name: `Adapter for ${BOTH_UPCA}`, price: 10 }), 201);
    for (const q of [BOTH, BOTH_UPCA]) {
      const found = (await A.get(`/products?q=${q}`)).body;
      expect(found.data[0].id).toBe(cam.id);
    }
    expect((await A.get(`/products?q=${BOTH_UPCA}`)).body.data.map((p) => p.id)).toEqual([cam.id, named.id]);
    for (const q of [BOTH, BOTH_UPCA]) {
      const r = ok(await api.get(`${V}/portal/trade/catalog?q=${q}`).set(D.auth));
      expect(r.items[0]).toMatchObject({ id: cam.id, barcode: BOTH });
    }
  });

  it('refuses the other reading on a new product and on an edit, naming where it is kept', async () => {
    const r = await A.post('/products', { name: 'Same by UPC-A', price: 10, barcode: BOTH_UPCA });
    expect(r.status).toBe(409);
    expect(msg(r)).toBe(`The barcode ${BOTH_UPCA} is already on Both camera (SKU BC-1) as ${BOTH} (the same number written the other way)`);
    expect(r.body.error.details.fieldErrors.barcode).toBe(msg(r));
    expect(r.body.error.details.productId).toBe(cam.id);
    const free = ok(await A.post('/products', { name: 'Free product', price: 10 }), 201);
    const e = await A.patch(`/products/${free.id}`, { barcode: BOTH_UPCA });
    expect(e.status).toBe(409);
    // Its own product may be saved again with either.
    expect(ok(await A.patch(`/products/${cam.id}`, { barcode: BOTH, price: 2600 })).barcode).toBe(BOTH);
  });

  it('refuses the EAN-8 when the UPC-A is what is kept, found by either, in every pair of readings', async () => {
    const pack = ok(await A.post('/products', { name: 'Kept as UPC-A', price: 10, barcode: '123450000052' }), 201);
    expect(pack.barcode).toBe('123450000052');
    expect(ok(await A.get('/products/barcode?code=12345052')).id).toBe(pack.id);
    const r = await A.post('/products', { name: 'Same by EAN-8', price: 10, barcode: '12345052' });
    expect(r.status).toBe(409);
    expect(msg(r)).toBe('The barcode 12345052 is already on Kept as UPC-A as 123450000052 (the same number written the other way)');
    // A UPC-E that is no EAN-8 has one reading only: unchanged.
    const e = ok(await A.post('/products', { name: 'Only a UPC-E', price: 10, barcode: '04252614' }), 201);
    expect(e.barcode).toBe('042100005264');
    expect(msg(await A.post('/products', { name: 'Its UPC-A', price: 10, barcode: '042100005264' }))).toBe('The barcode 042100005264 is already on Only a UPC-E');
  });

  it('is held in the CSV import too, and a found-either-way product is not a lost-zero case', async () => {
    const pv = ok(await A.post('/billing/import/products/preview', { csv: `Name,SKU,Selling price,Barcode\nCopy by UPC-A,CU-1,10,${BOTH_UPCA}\nSame twice,CU-2,10,12345069\nSame twice again,CU-3,10,123450000069\n` }));
    expect(pv.rows.map((r) => r.action)).toEqual(['error', 'create', 'error']);
    expect(pv.rows[0].errors).toEqual([`Barcode: ${BOTH_UPCA} is already on Both camera`]);
    expect(pv.rows[2].errors).toEqual(['Barcode: 123450000069 is already on an earlier row of this file']);
  });

  it('is found by the other reading in a company of its own only', async () => {
    const B = as(await newOrg('Both readings elsewhere'));
    expect((await B.get(`/products/barcode?code=${BOTH_UPCA}`)).status).toBe(404);
    expect(ok(await B.post('/products', { name: 'Their camera', price: 10, barcode: BOTH_UPCA }), 201).barcode).toBe(BOTH_UPCA);
  });
});

describe('L3 hyphens or spaces taken out of a barcode say so, and never block the save', () => {
  let A;
  beforeAll(async () => {
    A = as(await newOrg('Barcode warnings'));
  });

  it('warns with the saved product when a numbered label whose digits are an EAN-8 loses its hyphens', async () => {
    const made = ok(await A.post('/products', { name: 'Numbered label', price: 10, barcode: '2024-0004' }), 201);
    expect(made.barcode).toBe('20240004');
    expect(made.warning).toMatch(/is kept as 20240004.*"2024-0004".*valid EAN-8 number.*hyphens are taken out.*add a letter.*L-2024-0004/);
    // The warning is for this save only.
    expect(ok(await A.get(`/billing/products/${made.id}/detail`)).product).not.toHaveProperty('warning');
    expect(ok(await A.get('/products?q=Numbered label'))[0]).not.toHaveProperty('warning');
    expect(ok(await A.patch(`/products/${made.id}`, { price: 11 }))).not.toHaveProperty('warning');
    // Typed again with the hyphens on an edit: the same warning; a letter keeps them.
    const again = ok(await A.patch(`/products/${made.id}`, { barcode: '2024-0004' }));
    expect(again.warning).toMatch(/is kept as 20240004/);
    const kept = ok(await A.patch(`/products/${made.id}`, { barcode: 'L-2024-0004' }));
    expect(kept.barcode).toBe('L-2024-0004');
    expect(kept).not.toHaveProperty('warning');
  });

  it('warns for spaces too, and not for what needs no telling', async () => {
    const spaced = ok(await A.post('/products', { name: 'Printed spaced', price: 10, barcode: '590 1234 12345 7' }), 201);
    expect(spaced.barcode).toBe('5901234123457');
    expect(spaced.warning).toMatch(/spaces are taken out/);
    // A label that is no barcode number is kept as typed, with nothing to say; so is a bare number and a cleared barcode.
    const label = ok(await A.post('/products', { name: 'Plain label', price: 10, barcode: '2024-0001' }), 201);
    expect(label.barcode).toBe('2024-0001');
    expect(label).not.toHaveProperty('warning');
    const bare = ok(await A.post('/products', { name: 'Bare number', price: 10, barcode: '4006381333931' }), 201);
    expect(bare).not.toHaveProperty('warning');
    expect(ok(await A.patch(`/products/${bare.id}`, { barcode: null }))).not.toHaveProperty('warning');
    expect(ok(await A.post('/products', { name: 'No code', price: 10 }), 201)).not.toHaveProperty('warning');
  });

  it('keeps the label as one barcode with its bare number: the next one typed either way is refused, naming the barcode as kept', async () => {
    ok(await A.post('/products', { name: 'Label holder', price: 10, barcode: '2024-0028' }), 201);
    for (const typed of ['2024-0028', '20240028', '2024 0028']) {
      const r = await A.post('/products', { name: `Label copy ${typed}`, price: 10, barcode: typed });
      expect(r.status).toBe(409);
      expect(msg(r)).toBe('The barcode 20240028 is already on Label holder');
    }
    // The 409 is the answer, not the warning: a refused save has no product to warn about.
    expect((await A.post('/products', { name: 'Label copy', price: 10, barcode: '2024-0028' })).body.data).toBeUndefined();
  });

  it('tells the import too: a note on the row in the preview and in the result, the row still saved', async () => {
    const csv = 'Name,SKU,Selling price,Barcode\nCSV label,CL-1,10,2024-0011\nCSV plain,CL-2,10,2024-0002\n';
    const pv = ok(await A.post('/billing/import/products/preview', { csv }));
    expect(pv.rows.map((r) => r.action)).toEqual(['create', 'create']);
    // Nothing is saved yet by a preview, so the note must not say it was.
    expect(pv.rows[0].notes).toEqual([expect.stringMatching(/is kept as 20240011.*EAN-8.*hyphens are taken out/)]);
    expect(pv.rows[0].notes[0]).not.toMatch(/\bsaved\b|\bwas\b|\bwere\b/);
    expect(pv.rows[1].notes).toEqual([]);
    const done = ok(await A.post('/billing/import/products/commit', { csv }));
    expect(done).toMatchObject({ created: 2, invalid: 0 });
    expect(done.notes).toEqual([{ row: 2, message: pv.rows[0].notes[0] }]); // the same sentence reads right under "Saved, with a note"
    expect(ok(await A.get('/products/barcode?code=20240011')).name).toBe('CSV label');
    expect(ok(await A.get('/products/barcode?code=2024-0002')).name).toBe('CSV plain');
  });
});
