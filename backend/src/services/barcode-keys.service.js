import mongoose from 'mongoose';
import { Product } from '../models/index.js';
import { barcodeKeys } from '../utils/barcode.js';
import { logger } from '../utils/logger.js';

/** The unique index on the barcode as typed, which the one on `barcodeKeys` replaces. */
const OLD_INDEX = 'tenantId_1_barcode_1';

/**
 * Gives each product that has a barcode and no keys its `barcodeKeys` (utils/barcode.js: the barcode in
 * its kept form in capitals, and the other readings of the same number), oldest first, for one company or
 * for all. It changes nothing that is done, so it can run as often as wanted: at start-up
 * (ensureBarcodeKeys), and every few hours for every company (modules/billing-plus jobs), which keys
 * what a server older than the keys, still running while a new one starts, wrote since without them, or
 * what the start-up pass missed because it failed.
 *
 * Two live products of a company that share a key (the same code in another case, or two numbers that
 * read as one: saved at the same instant before the unique index existed) cannot both have it: the one
 * that already holds the key (the older, or one keyed at its save) keeps it and the other is left without
 * keys and named in the result and the log, for a person to give one of them another barcode (which of the
 * two keeps it is theirs to say). Until then a scan finds the keyed one first; the other only by its barcode
 * as typed (barcodeBranches).
 * Returns { keyed, clashes: [{ tenantId, productId, name, barcode, heldBy }] }.
 */
export async function keyProducts({ tenantId = null } = {}) {
  const coll = Product.collection;
  let keyed = 0;
  const clashes = [];
  const of = tenantId ? { tenantId: new mongoose.Types.ObjectId(String(tenantId)) } : {};
  const todo = coll.find({ ...of, barcode: { $gt: '' }, barcodeKeys: { $exists: false } }, { projection: { tenantId: 1, barcode: 1, name: 1 } }).sort({ createdAt: 1, _id: 1 });
  for await (const p of todo) {
    const keys = barcodeKeys(p.barcode);
    if (!keys.length) continue;
    try {
      keyed += (await coll.updateOne({ _id: p._id, barcodeKeys: { $exists: false } }, { $set: { barcodeKeys: keys } })).modifiedCount;
    } catch (err) {
      if (err?.code !== 11000) throw err;
      const holder = await coll.findOne({ tenantId: p.tenantId, barcodeKeys: { $in: keys }, deletedAt: null, _id: { $ne: p._id } }, { projection: { name: 1 } });
      clashes.push({ tenantId: String(p.tenantId), productId: String(p._id), name: p.name, barcode: p.barcode, heldBy: holder ? { productId: String(holder._id), name: holder.name } : null });
    }
  }
  for (const c of clashes) logger.warn(c, 'Two products have the same barcode (in another case, or the same number written the other way): the one that holds it keeps it; give the other another barcode');
  if (keyed || clashes.length) logger.info({ keyed, clashes: clashes.length, ...(tenantId ? { tenantId: String(tenantId) } : {}) }, 'Product barcode keys brought up to date');
  return { keyed, clashes };
}

/**
 * Brings the products of every company up to the barcode keys, at start (and again whenever it runs):
 * 1. the unique index on (tenantId, barcodeKeys) is made first, while no product has keys, so it cannot
 *    fail on what is already there, and every key set after it is checked by it;
 * 2. every product with a barcode gets its keys (keyProducts);
 * 3. the old index on the barcode as typed, which the keys' index makes redundant, is dropped only once no
 *    product with a barcode is left without keys (a clash left for a person to settle keeps it, harmlessly).
 *    The keys of what an older server writes later are made by the job (keyProducts), not by a restart.
 * Returns { keyed, clashes, dropped }.
 */
export async function ensureBarcodeKeys() {
  const [spec, options] = Product.schema.indexes().find(([fields]) => Object.hasOwn(fields, 'barcodeKeys'));
  await Product.collection.createIndex(spec, options);

  const { keyed, clashes } = await keyProducts();

  let dropped = false;
  if (!clashes.length && !(await Product.collection.countDocuments({ barcode: { $gt: '' }, barcodeKeys: { $exists: false } }, { limit: 1 }))) {
    dropped = await Product.collection.dropIndex(OLD_INDEX).then(() => true, (err) => {
      if (err?.codeName !== 'IndexNotFound' && err?.codeName !== 'NamespaceNotFound') throw err;
      return false;
    });
  }
  return { keyed, clashes, dropped };
}
