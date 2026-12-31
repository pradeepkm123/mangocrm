import { z } from 'zod';
import { Customer, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { csvKey, parseCsvRows, toCsv } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import * as V from '../../validators/index.js';
import * as customers from '../../services/customer.service.js';
import { createProduct, updateProduct } from '../../services/billing.service.js';
import { BillingProfile, Vendor, vendorStatus } from './model.js';
import { vendor as vendorSchema, profile as profileSchema } from './validators.js';
import { createVendor, panMismatch, setProfile, updateVendor } from './parties.js';
import { customerBalances, vendorBalances } from './balances.js';
import { rupeesStr } from './util.js';
import { barcodeKey, barcodeKeys, barcodeNote, lostZero, normalBarcode, parseSpecs, specsText } from '../../utils/barcode.js';

/**
 * CSV import (preview → commit) and export for products, customers and vendors.
 * Headings are matched loosely (case, spaces and punctuation are ignored; common names used by other
 * billing apps are accepted), and the person can re-match any field to a column of their file.
 * Each row is validated with the same rules as the forms. A row that matches an existing record is
 * skipped, or — when asked — updated with only the columns the file has.
 */
const ALIASES = {
  products: {
    name: ['name', 'productname', 'item', 'itemname', 'product'], sku: ['sku', 'code', 'itemcode', 'productcode'], hsn: ['hsn', 'hsnsac', 'hsncode', 'sac'],
    unit: ['unit', 'uqc', 'uom'], price: ['price', 'sellingprice', 'salesprice', 'rate', 'saleprice'], purchasePrice: ['purchaseprice', 'cost', 'costprice', 'buyingprice'],
    gstRate: ['gst', 'gstrate', 'tax', 'taxrate', 'gstpercent'], category: ['category', 'group'], brand: ['brand', 'make'], description: ['description', 'details'],
    openingStock: ['stock', 'openingstock', 'qty', 'quantity', 'stockopeningstock'], lowStockAt: ['lowstock', 'lowstockalert', 'reorderlevel', 'minstock'], trackStock: ['trackstock', 'track'],
    barcode: ['barcode', 'barcodeno', 'barcodenumber', 'ean', 'ean13', 'eancode', 'upc', 'gtin'], specs: ['specifications', 'specification', 'specs', 'spec', 'technicalspecifications'],
  },
  customers: {
    name: ['name', 'customername', 'contactname'], company: ['company', 'business', 'companyname'], phone: ['phone', 'mobile', 'phonenumber', 'contactnumber'], email: ['email', 'emailid'],
    gstin: ['gstin', 'gst', 'gstnumber', 'gstno'], address: ['address', 'billingaddress'], city: ['city', 'town'], state: ['state', 'placeofsupply'], pincode: ['pincode', 'pin', 'zip', 'postalcode'],
    openingBalance: ['openingbalance', 'opening', 'balance'], creditLimit: ['creditlimit', 'limit'], creditDays: ['creditdays', 'creditperiod', 'paymentterms'],
  },
  vendors: {
    name: ['name', 'vendorname', 'suppliername', 'supplier', 'vendor'], company: ['company', 'business'], contactPerson: ['contactperson', 'contact'], phone: ['phone', 'mobile', 'phonenumber'],
    email: ['email', 'emailid'], gstin: ['gstin', 'gst', 'gstnumber', 'gstno'], address: ['address'], city: ['city'], state: ['state'], openingBalance: ['openingbalance', 'opening', 'balance'],
    pan: ['pan', 'panno', 'pannumber'],
  },
};
export const KINDS = Object.keys(ALIASES);

/** What each field is called on screen, in the order the column-matching list shows them. */
const LABELS = {
  products: {
    name: 'Name', sku: 'SKU / item code', hsn: 'HSN / SAC', unit: 'Unit', price: 'Selling price', purchasePrice: 'Purchase price', gstRate: 'GST %', category: 'Category',
    brand: 'Brand', description: 'Description', openingStock: 'Opening stock', lowStockAt: 'Low stock alert', trackStock: 'Track stock (yes / no)',
    barcode: 'Barcode', specs: 'Specifications',
  },
  customers: {
    name: 'Name', company: 'Company', phone: 'Phone', email: 'Email', gstin: 'GSTIN', address: 'Billing address', city: 'City', state: 'State', pincode: 'Pincode',
    openingBalance: 'Opening balance', creditLimit: 'Credit limit', creditDays: 'Credit period (days)',
  },
  vendors: {
    name: 'Name', company: 'Company', contactPerson: 'Contact person', phone: 'Phone', email: 'Email', gstin: 'GSTIN', address: 'Address', city: 'City', state: 'State',
    openingBalance: 'Opening balance', pan: 'PAN',
  },
};
/** How an existing record is recognised (shown next to the "update existing" choice). */
const MATCHED_BY = { products: 'SKU, or name when there is no SKU', customers: 'phone number', vendors: 'GSTIN, or name and phone' };
/** Fields an update never touches: stock only changes through stock in / out. */
const NOT_UPDATED = { products: ['openingStock'], customers: [], vendors: [] };

const yes = (v) => /^(y|yes|true|1)$/i.test(String(v || '').trim());
/** What a sheet puts in a barcode cell for an item that has none (a VLOOKUP's #N/A, a database's NULL, pandas' nan): read as blank. */
const NO_BARCODE = /^(-+|#?n\/?a|n\.a\.?|null|nil|none|nan|0+)$/i;
/** A spreadsheet's error in the cell (a formula that broke): no barcode, and not one to save. */
const SHEET_ERROR = /^#(VALUE!|REF!|NAME\?|DIV\/0!|NUM!|NULL!)$/i;
const numOrUndef = (v) => (v === undefined || String(v).trim() === '' ? undefined : String(v).replace(/[,₹\s%]/g, ''));

/** The file's headings, de-duplicated, with the keys rows are stored under. */
function read(text) {
  const all = parseCsvRows(text);
  if (all.length < 2) throw ApiError.badRequest('No rows found. The first line must be the column headings.');
  if (all.length - 1 > 5000) throw ApiError.badRequest('Import at most 5,000 rows at a time');
  const labels = all[0].map((h) => h.trim());
  const keys = labels.map(csvKey);
  const headers = [];
  for (const [i, k] of keys.entries()) if (k && !headers.some((h) => h.key === k)) headers.push({ key: k, label: labels[i] });
  const rows = all.slice(1).map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
  return { headers, rows };
}

/**
 * Field → the column it is read from. A field named in `mapping` uses that column ('' = not in this
 * file); the rest are found by their usual names.
 */
function matchColumns(kind, headers, mapping = {}) {
  const have = new Set(headers.map((h) => h.key));
  const used = {};
  for (const [field, names] of Object.entries(ALIASES[kind])) {
    if (Object.hasOwn(mapping, field)) {
      const k = csvKey(mapping[field] || '');
      used[field] = k && have.has(k) ? k : null;
    } else used[field] = names.find((n) => have.has(n)) ?? null;
  }
  return used;
}

function mapRow(raw, used) {
  const out = {};
  for (const [field, col] of Object.entries(used)) if (col && String(raw[col] ?? '').trim() !== '') out[field] = String(raw[col]).trim();
  return out;
}

const productRow = V.product.create;
const customerRow = V.customer.create.extend(profileSchema.shape);
const vendorRow = vendorSchema.create;

function validate(kind, raw, used, keys) {
  const m = mapRow(raw, used);
  if (kind === 'products' && m.barcode !== undefined && SHEET_ERROR.test(m.barcode)) {
    return { data: null, display: m, errors: [`${LABELS.products.barcode}: The cell holds a spreadsheet error (${m.barcode}), not a barcode: fix the column and import again`] };
  }
  let schema, input;
  if (kind === 'products') {
    input = { ...m, price: numOrUndef(m.price), purchasePrice: numOrUndef(m.purchasePrice), gstRate: numOrUndef(m.gstRate), openingStock: numOrUndef(m.openingStock), lowStockAt: numOrUndef(m.lowStockAt) };
    input.trackStock = m.trackStock !== undefined ? yes(m.trackStock) : Number(input.openingStock) > 0 || Number(input.lowStockAt) > 0;
    if (m.specs !== undefined) input.specs = parseSpecs(m.specs); // "Resolution: 4 MP; Lens: 2.8 mm"
    if (m.barcode !== undefined && NO_BARCODE.test(m.barcode)) delete input.barcode;
    schema = productRow;
  } else if (kind === 'customers') {
    input = { ...m, openingBalance: numOrUndef(m.openingBalance), creditLimit: numOrUndef(m.creditLimit), creditDays: numOrUndef(m.creditDays) };
    schema = customerRow;
  } else {
    input = { ...m, openingBalance: numOrUndef(m.openingBalance) };
    schema = vendorRow;
  }
  for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k];
  const r = schema.safeParse(input);
  if (r.success) {
    // A UPC-A or EAN-8 a spreadsheet cut the leading zeros off: refused, rather than kept as another
    // barcode; not a product's own barcode as saved (an exported file read back).
    const typed = kind === 'products' ? r.data.barcode : null; // as typed: the save keeps it in one form (normalBarcode)
    const code = typed ? normalBarcode(typed) : '';
    const cut = code && !keys.barcode.has(barcodeKey(code)) ? lostZero(code) : '';
    // Hyphens or spaces taken out of a number that is a barcode (a numbered label that happens to be one): said, never blocking.
    return cut ? { data: null, display: m, errors: [`${LABELS.products.barcode}: ${cut}`] } : { data: r.data, display: m, errors: [], notes: [barcodeNote(typed, code)].filter(Boolean) };
  }
  const fe = z.flattenError(r.error).fieldErrors;
  return { data: null, display: m, errors: Object.entries(fe).map(([k, v]) => `${LABELS[kind][k] || k}: ${v[0]}`) };
}

/** Marks a key first met earlier in the same file (a repeat row is never saved twice). */
const IN_FILE = 'in-file';

/** Lookup maps key → id of the existing record. */
async function existingKeys(ctx, kind) {
  const t = { tenantId: ctx.tenantId };
  if (kind === 'products') {
    const ps = await Product.find(t).select('sku name barcode');
    return {
      sku: new Map(ps.filter((p) => p.sku).map((p) => [p.sku.toLowerCase(), String(p._id)])),
      name: new Map(ps.map((p) => [p.name.toLowerCase(), String(p._id)])),
      // Every key a barcode is held under (its own and its other readings': barcodeKeys), as saving holds them.
      barcode: new Map(ps.filter((p) => p.barcode).flatMap((p) => barcodeKeys(p.barcode).map((k) => [k, String(p._id)]))),
      // Each product's keys as the rows so far leave them (an update row can free them for a later row).
      barcodeOf: new Map(ps.filter((p) => p.barcode).map((p) => [String(p._id), barcodeKeys(p.barcode)])),
      names: new Map(ps.map((p) => [String(p._id), p.name])),
    };
  }
  if (kind === 'customers') {
    const cs = await Customer.find({ ...t, phone: { $nin: [null, ''] } }).select('phone');
    return { phone: new Map(cs.map((c) => [c.phone, String(c._id)])) };
  }
  const vs = await Vendor.find(t).select('gstin pan name phone');
  return {
    gstin: new Map(vs.filter((v) => v.gstin).map((v) => [v.gstin, String(v._id)])),
    name: new Map(vs.map((v) => [`${v.name.toLowerCase()}|${v.phone || ''}`, String(v._id)])),
    // The GSTIN and PAN saved, which an update row's PAN or GSTIN must agree with.
    saved: new Map(vs.map((v) => [String(v._id), { gstin: v.gstin || '', pan: v.pan || '' }])),
  };
}

/**
 * null = new; an id = already exists; IN_FILE = repeats an earlier row of this file. `take`: a new
 * row's keys are taken for it (only once it is to be saved, so a refused row leaves them to a later one).
 */
function findMatch(kind, data, keys, { take = true } = {}) {
  const claim = (map, k) => {
    if (map.has(k)) return map.get(k);
    if (take) map.set(k, IN_FILE);
    return null;
  };
  if (kind === 'products') return data.sku ? claim(keys.sku, data.sku.toLowerCase()) : claim(keys.name, data.name.toLowerCase());
  if (kind === 'customers') return data.phone ? claim(keys.phone, data.phone) : null;
  if (data.gstin) {
    const g = claim(keys.gstin, data.gstin);
    if (g) return g;
  }
  return claim(keys.name, `${data.name.toLowerCase()}|${data.phone || ''}`);
}

function actionOf(match, update) {
  if (!match) return 'create';
  if (match === IN_FILE) return 'repeat';
  return update ? 'update' : 'skip';
}

/**
 * A product row to save whose barcode is another product's, or an earlier row's of the file: why it is
 * refused ('' when the barcode is free, and it is then taken for this row).
 */
function barcodeClash(kind, data, match, keys) {
  if (kind !== 'products' || !data.barcode) return '';
  const self = match && match !== IN_FILE ? match : null;
  const code = normalBarcode(data.barcode);
  // In any case, and in any reading of the one number (an EAN-8 that is also a UPC-E, and its UPC-A): as saving does.
  const all = barcodeKeys(code);
  const owner = all.map((x) => keys.barcode.get(x)).find((o) => o && o !== self);
  if (owner) return `Barcode: ${code} is already on ${owner === IN_FILE ? 'an earlier row of this file' : keys.names.get(owner) || 'another product'}`;
  if (self) {
    // The product's earlier barcode is free for the rows after this one.
    for (const had of keys.barcodeOf.get(self) || []) if (!all.includes(had) && keys.barcode.get(had) === self) keys.barcode.delete(had);
    keys.barcodeOf.set(self, all);
  }
  for (const x of all) keys.barcode.set(x, self || IN_FILE);
  return '';
}

/**
 * A vendor row whose PAN is not characters 3 to 12 of its GSTIN, as saving it would refuse (parties.js
 * checkPan): for an update, a column the file leaves blank keeps the vendor's saved one.
 */
function panClash(kind, data, match, keys, action) {
  if (kind !== 'vendors') return '';
  const had = action === 'update' ? keys.saved.get(match) : null;
  const part = panMismatch(data.pan ?? had?.pan, data.gstin ?? had?.gstin);
  return part ? `${LABELS.vendors.pan}: Does not match the GSTIN (its PAN part is ${part})` : '';
}

/** A row's action and its errors: the form's rules, then a barcode another product has, or a PAN its GSTIN does not carry. */
function rowPlan(kind, v, keys, update) {
  if (!v.data) return { action: 'error', match: null, errors: v.errors };
  const match = findMatch(kind, v.data, keys, { take: false });
  const action = actionOf(match, update);
  const saving = action === 'create' || action === 'update';
  const clash = saving ? panClash(kind, v.data, match, keys, action) || barcodeClash(kind, v.data, match, keys) : '';
  if (clash) return { action: 'error', match, errors: [clash] };
  findMatch(kind, v.data, keys); // its keys are taken: a later row with them repeats it
  return { action, match, errors: [], notes: saving ? v.notes || [] : [] };
}

async function createRow(ctx, kind, data) {
  if (kind === 'products') return createProduct(ctx, data, { openingNote: 'Import' });
  if (kind === 'vendors') return createVendor(ctx, data);
  const { openingBalance, creditLimit, creditDays, ...c } = data;
  const cust = await customers.create(ctx, c);
  if (openingBalance || creditLimit || creditDays) await BillingProfile.create({ tenantId: ctx.tenantId, customerId: cust._id, openingBalance: openingBalance || 0, creditLimit: creditLimit || 0, creditDays: creditDays || 0 });
  return cust;
}

/** Updates only the fields the file has a value for, so blank or missing columns never wipe data. */
async function updateRow(ctx, kind, id, data, present) {
  const pick = Object.fromEntries(present.filter((k) => data[k] !== undefined && !NOT_UPDATED[kind].includes(k)).map((k) => [k, data[k]]));
  if (kind === 'products') return updateProduct(ctx, id, pick);
  if (kind === 'vendors') return updateVendor(ctx, id, pick);
  const { openingBalance, creditLimit, creditDays, ...c } = pick;
  if (Object.keys(c).length) await customers.update(ctx, id, c);
  const terms = Object.fromEntries(Object.entries({ openingBalance, creditLimit, creditDays }).filter(([, v]) => v !== undefined));
  if (Object.keys(terms).length) await setProfile(ctx, id, terms);
}

const fieldList = (kind) => Object.entries(LABELS[kind]).map(([key, label]) => ({ key, label, required: key === 'name' }));

export async function preview(ctx, kind, text, opts = {}) {
  const { headers, rows } = read(text);
  const used = matchColumns(kind, headers, opts.mapping);
  const keys = await existingKeys(ctx, kind);
  const out = rows.map((raw, i) => {
    const v = validate(kind, raw, used, keys);
    const { action, errors, notes } = rowPlan(kind, v, keys, opts.update);
    return { row: i + 2, data: v.display, errors, notes: notes || [], duplicate: action === 'skip' || action === 'repeat', action };
  });
  const count = (a) => out.filter((r) => r.action === a).length;
  const creates = count('create'), updates = count('update');
  return {
    kind, total: out.length, valid: creates + updates, creates, updates, invalid: count('error'), duplicates: count('skip') + count('repeat'),
    columns: Object.keys(used).filter((f) => used[f]), headers, matched: used, fields: fieldList(kind), matchedBy: MATCHED_BY[kind],
    unmatched: headers.filter((h) => !Object.values(used).includes(h.key)).map((h) => h.label), rows: out.slice(0, 200),
  };
}

export async function commit(ctx, kind, text, opts = {}) {
  const { headers, rows } = read(text);
  const used = matchColumns(kind, headers, opts.mapping);
  const keys = await existingKeys(ctx, kind);
  let created = 0, updated = 0, skipped = 0;
  const errors = [];
  const notes = []; // rows saved, with something to tell: a barcode kept in another form than typed
  for (const [i, raw] of rows.entries()) {
    const v = validate(kind, raw, used, keys);
    const { action, match, errors: why, notes: said } = rowPlan(kind, v, keys, opts.update);
    if (action === 'error') { errors.push({ row: i + 2, message: why.join('; ') }); continue; }
    if (action === 'skip' || action === 'repeat') { skipped += 1; continue; }
    try {
      if (action === 'update') { await updateRow(ctx, kind, match, v.data, Object.keys(v.display)); updated += 1; }
      else { await createRow(ctx, kind, v.data); created += 1; }
      for (const message of said || []) notes.push({ row: i + 2, message });
    } catch (err) {
      errors.push({ row: i + 2, message: err.message || 'Could not save this row' });
    }
  }
  const noun = kind === 'products' ? 'product' : kind === 'vendors' ? 'vendor' : 'customer';
  await audit(ctx, `${noun}.import`, { entity: kind, summary: `Imported ${kind}: ${created} added, ${updated} updated, ${skipped} skipped, ${errors.length} rows with errors` });
  emitToTenant(ctx.tenantId, 'changed', { entity: kind === 'customers' ? 'customer' : kind });
  return { created, updated, skipped, invalid: errors.length, errors: errors.slice(0, 500), notes: notes.slice(0, 500) };
}

const TEMPLATES = {
  products: 'Name,SKU,HSN,Unit,Selling price,Purchase price,GST %,Category,Brand,Opening stock,Low stock alert,Barcode,Specifications\nCCTV Bullet Camera 2MP,CAM-B2,852580,Nos,2600,1850,18,Cameras,Hikvision,20,5,8901234567890,Resolution: 2 MP; Lens: 3.6 mm\n',
  customers: 'Name,Company,Phone,Email,GSTIN,Address,City,State,Opening balance,Credit limit,Credit days\nRavi Kumar,RK Traders,9876543210,ravi@example.com,,12 Main Road,Chennai,Tamil Nadu,0,50000,15\n',
  vendors: 'Name,Company,Contact person,Phone,Email,GSTIN,Address,City,State,Opening balance\nSecure Vision Distributors,Secure Vision Pvt Ltd,Anand,9845012345,sales@example.com,29ABCDE1234F1Z5,4 Industrial Area,Bengaluru,Karnataka,0\n',
};
export const template = (kind) => TEMPLATES[kind];

export async function exportCsv(ctx, kind) {
  let out;
  if (kind === 'products') {
    const ps = await Product.find({ tenantId: ctx.tenantId }).sort({ name: 1 }).limit(50000);
    out = toCsv(ps, [
      { label: 'Name', get: (p) => p.name }, { label: 'SKU', get: (p) => p.sku }, { label: 'Barcode', get: (p) => p.barcode }, { label: 'HSN', get: (p) => p.hsn }, { label: 'Unit', get: (p) => p.unit },
      { label: 'Selling price', get: (p) => rupeesStr(p.price) }, { label: 'Purchase price', get: (p) => rupeesStr(p.purchasePrice) }, { label: 'GST %', get: (p) => p.gstRate },
      { label: 'Category', get: (p) => p.category }, { label: 'Brand', get: (p) => p.brand }, { label: 'Specifications', get: (p) => specsText(p.specs) }, { label: 'Track stock', get: (p) => (p.trackStock ? 'yes' : 'no') },
      { label: 'Stock', get: (p) => (p.trackStock ? p.stock : '') }, { label: 'Low stock alert', get: (p) => (p.trackStock ? p.lowStockAt : '') }, { label: 'Active', get: (p) => (p.active ? 'yes' : 'no') },
    ]);
  } else if (kind === 'customers') {
    const cs = await Customer.find({ tenantId: ctx.tenantId }).sort({ name: 1 }).limit(50000).select('name company phone email gstin address city state');
    const bal = await customerBalances(ctx);
    out = toCsv(cs, [
      { label: 'Name', get: (c) => c.name }, { label: 'Company', get: (c) => c.company }, { label: 'Phone', get: (c) => c.phone }, { label: 'Email', get: (c) => c.email },
      { label: 'GSTIN', get: (c) => c.gstin }, { label: 'Address', get: (c) => c.address }, { label: 'City', get: (c) => c.city }, { label: 'State', get: (c) => c.state },
      { label: 'Opening balance', get: (c) => rupeesStr(bal.get(String(c._id))?.opening) }, { label: 'Credit limit', get: (c) => rupeesStr(bal.get(String(c._id))?.creditLimit) },
      { label: 'Credit days', get: (c) => bal.get(String(c._id))?.creditDays || 0 }, { label: 'Balance', get: (c) => rupeesStr(bal.get(String(c._id))?.balance) },
    ]);
  } else {
    const vs = await Vendor.find({ tenantId: ctx.tenantId }).sort({ name: 1 }).limit(50000);
    const bal = await vendorBalances(ctx);
    out = toCsv(vs, [
      { label: 'Name', get: (v) => v.name }, { label: 'Company', get: (v) => v.company }, { label: 'Contact person', get: (v) => v.contactPerson }, { label: 'Phone', get: (v) => v.phone },
      { label: 'Email', get: (v) => v.email }, { label: 'GSTIN', get: (v) => v.gstin }, { label: 'Address', get: (v) => v.address }, { label: 'City', get: (v) => v.city },
      { label: 'State', get: (v) => v.state }, { label: 'Opening balance', get: (v) => rupeesStr(v.openingBalance) }, { label: 'Balance', get: (v) => rupeesStr(bal.get(String(v._id))?.balance) },
      // The bank account never goes in a file (brief §3): PAN, the brands and the standing do.
      { label: 'PAN', get: (v) => v.pan }, { label: 'Brands', get: (v) => (v.brands || []).join('; ') },
      { label: 'Status', get: (v) => ({ active: 'Active', on_hold: 'On hold', blocked: 'Blocked' })[vendorStatus(v)] },
    ]);
  }
  await audit(ctx, 'billing.export', { entity: kind, summary: `Exported ${kind}` });
  return out;
}
