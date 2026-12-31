import { barcodeKeys } from '../utils/barcode.js';

/**
 * Keeps a product's `barcodeKeys` (utils/barcode.js: the barcode in its kept form, in capitals, then the
 * other readings of the same number: an EAN-8 that is also a UPC-E and the UPC-A it stands for) in step
 * with its `barcode` on every way a product is written, so the company's unique index on the keys holds
 * whatever the caller: two products that share any one key cannot both exist (case, or the one number written
 * two ways), however they are saved, even at the same moment.
 * - save / create / insertMany (validate): set when the product is new or its barcode changed;
 * - updateOne / updateMany / findOneAndUpdate: a $set, $setOnInsert, $unset or plain field of `barcode`
 *   brings the keys along; replaceOne / findOneAndReplace set them from the replacement;
 * - bulkWrite: the same, operation by operation.
 * An update pipeline that mentions the barcode is refused: it cannot be followed.
 * The keys are never shown (they only repeat the barcode).
 */
export function barcodeKeyPlugin(schema) {
  schema.pre('validate', function setKeys() {
    if (this.isNew || this.isModified('barcode')) {
      const keys = barcodeKeys(this.barcode);
      this.barcodeKeys = keys.length ? keys : undefined;
    }
  });

  schema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace'], function followBarcode() {
    follow(this.getUpdate(), this.op === 'replaceOne' || this.op === 'findOneAndReplace');
  });
  schema.pre('bulkWrite', function followBarcodes(ops) {
    for (const op of ops || []) {
      if (op.insertOne?.document) follow(op.insertOne.document, true);
      if (op.replaceOne?.replacement) follow(op.replaceOne.replacement, true);
      for (const k of ['updateOne', 'updateMany']) if (op[k]?.update) follow(op[k].update, false);
    }
  });

  const prev = schema.get('toJSON') || {};
  schema.set('toJSON', {
    ...prev,
    transform(doc, ret, options) {
      const out = prev.transform?.(doc, ret, options) ?? ret;
      delete out.barcodeKeys;
      return out;
    },
  });
}

const has = (o, k) => !!o && typeof o === 'object' && Object.hasOwn(o, k);

/**
 * Makes an update carry the keys of the barcode it writes (a blank barcode unsets them), or, for a whole
 * document or replacement, holds the keys of its own barcode.
 */
function follow(u, whole) {
  if (!u || typeof u !== 'object') return;
  if (Array.isArray(u)) {
    if (JSON.stringify(u).includes('barcode')) throw new Error('A product barcode cannot be written by an update pipeline: use $set so its barcodeKeys follow');
    return;
  }
  if (whole) {
    const keys = barcodeKeys(u.barcode);
    if (keys.length) u.barcodeKeys = keys;
    else delete u.barcodeKeys;
    return;
  }
  if (Object.keys(u).some((k) => !k.startsWith('$')) && has(u, 'barcode')) write(u, u, u.barcode); // plain fields are a $set
  if (has(u.$set, 'barcode')) write(u.$set, u, u.$set.barcode);
  if (has(u.$setOnInsert, 'barcode')) {
    const keys = barcodeKeys(u.$setOnInsert.barcode);
    if (keys.length) u.$setOnInsert.barcodeKeys = keys;
    else delete u.$setOnInsert.barcodeKeys;
  }
  if (has(u.$unset, 'barcode')) {
    u.$unset.barcodeKeys = '';
    if (u.$set) delete u.$set.barcodeKeys;
  }
}

/** `into` holds the fields being set (the update itself or its $set): the keys go there, or a blank barcode unsets them. */
function write(into, update, code) {
  const keys = barcodeKeys(code);
  if (keys.length) {
    into.barcodeKeys = keys;
    if (update.$unset) {
      delete update.$unset.barcodeKeys;
      if (!Object.keys(update.$unset).length) delete update.$unset;
    }
  } else {
    delete into.barcodeKeys;
    update.$unset = { ...update.$unset, barcodeKeys: '' };
  }
}
