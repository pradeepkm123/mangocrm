/**
 * Bringing the inventory software's products into MangoFlo's own product list, which is what distributors
 * and dealers see and order from. The inventory database is only read. A product MangoFlo already has
 * (the same name, or the same brand and model number) is left as it is, so running it again adds only what
 * is new and never overwrites an edit. Stock is not copied: the inventory software stays the place that
 * counts it, and a number copied once would soon be wrong.
 */
import { Product } from '../../models/index.js';
import { createProduct } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { withInventory } from './connection.js';
import { productMonths } from './service.js';

const str = (v) => String(v ?? '').trim();
const low = (v) => str(v).toLowerCase();
const paise = (rupees) => Math.max(0, Math.round((Number(rupees) || 0) * 100));
const UNITS = { nos: 'Nos', no: 'Nos', pcs: 'Pcs', pc: 'Pcs', mtr: 'Mtr', set: 'Set', box: 'Box', roll: 'Roll', kg: 'Kg', ltr: 'Ltr', pair: 'Pair' };
const warrantyOf = (n) => {
  const m = productMonths(n);
  return !m ? '' : m % 12 === 0 ? `${m / 12} year${m === 12 ? '' : 's'}` : `${m} months`;
};

/** One inventory product as MangoFlo keeps it. Its dealer price is the selling price, before GST. */
function toProduct(p) {
  const brand = str(p.brand);
  const model = str(p.model);
  const name = (brand && !low(model).startsWith(low(brand)) ? `${brand} ${model}` : model).slice(0, 160);
  const price = paise(p.dealerPrice);
  const mrp = paise(p.mrp);
  const description = str(p.productDescriptions);
  const warranty = warrantyOf(p.warranty);
  return {
    name, sku: model.slice(0, 60), brand: brand.slice(0, 80), category: str(p.subCategory || p.category).slice(0, 80),
    unit: UNITS[low(p.uom)] || 'Nos', price, gstRate: 18, kind: 'product', trackStock: false,
    // Without a price it is added switched off: distributors and dealers never see a product at ₹0.
    active: price > 0,
    description: description.length >= 5 ? description.slice(0, 1000) : '',
    // An MRP below the selling price is a typing mistake in the inventory software: it is left out.
    specs: [
      ...(warranty ? [{ name: 'Warranty', value: warranty }] : []),
      ...(mrp && mrp >= price ? [{ name: 'MRP', value: `₹${(mrp / 100).toLocaleString('en-IN')}` }] : []),
    ],
  };
}

/** What an import would do now. */
async function plan(ctx) {
  const rows = await withInventory(ctx, (db) =>
    db.collection('products').find({}, { projection: { brand: 1, model: 1, productDescriptions: 1, category: 1, subCategory: 1, warranty: 1, uom: 1, dealerPrice: 1, mrp: 1, isDisposed: 1 } }).limit(5000).toArray(),
  );
  const have = await Product.find({ tenantId: ctx.tenantId }).select('name sku brand').lean();
  const names = new Set(have.map((p) => low(p.name)));
  const skus = new Set(have.map((p) => low(p.sku)).filter(Boolean));
  const models = new Set(have.filter((p) => p.sku).map((p) => `${low(p.brand)}|${low(p.sku)}`));
  const add = [];
  let already = 0;
  let skipped = 0;
  for (const row of rows) {
    // Disposed of, or with no model number to call it by.
    if (row.isDisposed || !str(row.model)) { skipped += 1; continue; }
    const p = toProduct(row);
    const key = `${low(p.brand)}|${low(p.sku)}`;
    if (names.has(low(p.name)) || models.has(key)) { already += 1; continue; }
    // A model number is one product's only: a second brand using it is added without one.
    if (skus.has(low(p.sku))) delete p.sku;
    else skus.add(low(p.sku));
    names.add(low(p.name));
    models.add(key);
    add.push(p);
  }
  return { add, counts: { total: rows.length, new: add.length, already, skipped, noPrice: add.filter((p) => !p.active).length } };
}

export const importPreview = async (ctx) => (await plan(ctx)).counts;

export async function importProducts(ctx) {
  const { add, counts } = await plan(ctx);
  const failed = [];
  for (const p of add) {
    try {
      await createProduct(ctx, p);
    } catch (e) {
      failed.push({ name: p.name, reason: e?.expose || e?.status ? e.message : 'It could not be saved' });
    }
  }
  const added = add.length - failed.length;
  if (added) await audit(ctx, 'product.import', { entity: 'Product', summary: `Brought ${added} products in from the inventory software` });
  return { ...counts, added, failed: failed.slice(0, 20) };
}
