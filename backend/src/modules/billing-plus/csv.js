import { z } from 'zod';
import { Customer, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { parseCsv, toCsv } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import * as V from '../../validators/index.js';
import * as customers from '../../services/customer.service.js';
import { createProduct } from '../../services/billing.service.js';
import { BillingProfile, Vendor } from './model.js';
import { vendor as vendorSchema, profile as profileSchema } from './validators.js';
import { createVendor } from './parties.js';
import { customerBalances, vendorBalances } from './balances.js';
import { rupeesStr } from './util.js';

/**
 * CSV import (preview → commit) and export for products, customers and vendors.
 * Headers are matched loosely (case, spaces and punctuation are ignored; common aliases from
 * other billing apps are accepted). Each row is validated with the same rules as the forms.
 */
const ALIASES = {
  products: {
    name: ['name', 'productname', 'item', 'itemname', 'product'], sku: ['sku', 'code', 'itemcode', 'productcode'], hsn: ['hsn', 'hsnsac', 'hsncode', 'sac'],
    unit: ['unit', 'uqc', 'uom'], price: ['price', 'sellingprice', 'salesprice', 'rate', 'saleprice'], purchasePrice: ['purchaseprice', 'cost', 'costprice', 'buyingprice'],
    gstRate: ['gst', 'gstrate', 'tax', 'taxrate', 'gstpercent'], category: ['category', 'group'], brand: ['brand', 'make'], description: ['description', 'details'],
    openingStock: ['stock', 'openingstock', 'qty', 'quantity', 'stockopeningstock'], lowStockAt: ['lowstock', 'lowstockalert', 'reorderlevel', 'minstock'], trackStock: ['trackstock', 'track'],
  },
  customers: {
    name: ['name', 'customername', 'contactname'], company: ['company', 'business', 'companyname'], phone: ['phone', 'mobile', 'phonenumber', 'contactnumber'], email: ['email', 'emailid'],
    gstin: ['gstin', 'gst', 'gstnumber', 'gstno'], address: ['address', 'billingaddress'], city: ['city', 'town'], state: ['state', 'placeofsupply'],
    openingBalance: ['openingbalance', 'opening', 'balance'], creditLimit: ['creditlimit', 'limit'], creditDays: ['creditdays', 'creditperiod', 'paymentterms'],
  },
  vendors: {
    name: ['name', 'vendorname', 'suppliername', 'supplier', 'vendor'], company: ['company', 'business'], contactPerson: ['contactperson', 'contact'], phone: ['phone', 'mobile', 'phonenumber'],
    email: ['email', 'emailid'], gstin: ['gstin', 'gst', 'gstnumber', 'gstno'], address: ['address'], city: ['city'], state: ['state'], openingBalance: ['openingbalance', 'opening', 'balance'],
  },
};
export const KINDS = Object.keys(ALIASES);

const yes = (v) => /^(y|yes|true|1)$/i.test(String(v || '').trim());
const numOrUndef = (v) => (v === undefined || String(v).trim() === '' ? undefined : String(v).replace(/[,₹\s%]/g, ''));

function mapRow(kind, raw) {
  const out = {};
  for (const [field, names] of Object.entries(ALIASES[kind])) {
    const k = names.find((n) => raw[n] !== undefined && String(raw[n]).trim() !== '');
    if (k) out[field] = String(raw[k]).trim();
  }
  return out;
}

const productRow = V.product.create;
const customerRow = V.customer.create.extend(profileSchema.shape);
const vendorRow = vendorSchema.create;

function validate(kind, raw) {
  const m = mapRow(kind, raw);
  let schema, input;
  if (kind === 'products') {
    input = { ...m, price: numOrUndef(m.price), purchasePrice: numOrUndef(m.purchasePrice), gstRate: numOrUndef(m.gstRate), openingStock: numOrUndef(m.openingStock), lowStockAt: numOrUndef(m.lowStockAt) };
    input.trackStock = m.trackStock !== undefined ? yes(m.trackStock) : Number(input.openingStock) > 0 || Number(input.lowStockAt) > 0;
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
  if (r.success) return { data: r.data, display: m, errors: [] };
  const fe = z.flattenError(r.error).fieldErrors;
  return { data: null, display: m, errors: Object.entries(fe).map(([k, v]) => `${k}: ${v[0]}`) };
}

async function duplicateKeys(ctx, kind) {
  if (kind === 'products') {
    const ps = await Product.find({ tenantId: ctx.tenantId }).select('sku name');
    return { sku: new Set(ps.map((p) => p.sku?.toLowerCase()).filter(Boolean)), name: new Set(ps.map((p) => p.name.toLowerCase())) };
  }
  if (kind === 'customers') {
    const cs = await Customer.find({ tenantId: ctx.tenantId, phone: { $nin: [null, ''] } }).select('phone');
    return { phone: new Set(cs.map((c) => c.phone)) };
  }
  const vs = await Vendor.find({ tenantId: ctx.tenantId }).select('gstin name phone');
  return { gstin: new Set(vs.map((v) => v.gstin).filter(Boolean)), name: new Set(vs.map((v) => `${v.name.toLowerCase()}|${v.phone || ''}`)) };
}

function isDuplicate(kind, data, keys) {
  if (kind === 'products') {
    if (data.sku) { const k = data.sku.toLowerCase(); if (keys.sku.has(k)) return true; keys.sku.add(k); return false; }
    const n = data.name.toLowerCase(); if (keys.name.has(n)) return true; keys.name.add(n); return false;
  }
  if (kind === 'customers') {
    if (!data.phone) return false;
    if (keys.phone.has(data.phone)) return true; keys.phone.add(data.phone); return false;
  }
  if (data.gstin) { if (keys.gstin.has(data.gstin)) return true; keys.gstin.add(data.gstin); }
  const n = `${data.name.toLowerCase()}|${data.phone || ''}`; if (keys.name.has(n)) return true; keys.name.add(n); return false;
}

function parse(text) {
  const rows = parseCsv(text);
  if (!rows.length) throw ApiError.badRequest('No rows found. The first line must be the column headings.');
  if (rows.length > 5000) throw ApiError.badRequest('Import at most 5,000 rows at a time');
  return rows;
}

export async function preview(ctx, kind, text) {
  const rows = parse(text);
  const keys = await duplicateKeys(ctx, kind);
  const out = rows.map((raw, i) => {
    const v = validate(kind, raw);
    const duplicate = v.data ? isDuplicate(kind, v.data, keys) : false;
    return { row: i + 2, data: v.display, errors: v.errors, duplicate };
  });
  const headers = Object.keys(rows[0]);
  const recognised = Object.entries(ALIASES[kind]).filter(([, names]) => names.some((n) => headers.includes(n))).map(([f]) => f);
  return {
    kind, total: out.length, valid: out.filter((r) => !r.errors.length && !r.duplicate).length, invalid: out.filter((r) => r.errors.length).length,
    duplicates: out.filter((r) => r.duplicate).length, columns: recognised, rows: out.slice(0, 200),
  };
}

export async function commit(ctx, kind, text) {
  const rows = parse(text);
  const keys = await duplicateKeys(ctx, kind);
  let created = 0, skipped = 0;
  const errors = [];
  for (const [i, raw] of rows.entries()) {
    const v = validate(kind, raw);
    if (!v.data) { errors.push({ row: i + 2, message: v.errors.join('; ') }); continue; }
    if (isDuplicate(kind, v.data, keys)) { skipped += 1; continue; }
    try {
      if (kind === 'products') await createProduct(ctx, v.data);
      else if (kind === 'vendors') await createVendor(ctx, v.data);
      else {
        const { openingBalance, creditLimit, creditDays, ...c } = v.data;
        const cust = await customers.create(ctx, c);
        if (openingBalance || creditLimit || creditDays) await BillingProfile.create({ tenantId: ctx.tenantId, customerId: cust._id, openingBalance: openingBalance || 0, creditLimit: creditLimit || 0, creditDays: creditDays || 0 });
      }
      created += 1;
    } catch (err) {
      errors.push({ row: i + 2, message: err.message || 'Could not save this row' });
    }
  }
  await audit(ctx, `${kind === 'products' ? 'product' : kind === 'vendors' ? 'vendor' : 'customer'}.import`, { entity: kind, summary: `Imported ${created} ${kind} (${skipped} duplicates skipped, ${errors.length} rows with errors)` });
  emitToTenant(ctx.tenantId, 'changed', { entity: kind === 'customers' ? 'customer' : kind });
  return { created, skipped, invalid: errors.length, errors: errors.slice(0, 500) };
}

const TEMPLATES = {
  products: 'Name,SKU,HSN,Unit,Selling price,Purchase price,GST %,Category,Brand,Opening stock,Low stock alert\nCCTV Bullet Camera 2MP,CAM-B2,852580,Nos,2600,1850,18,Cameras,Hikvision,20,5\n',
  customers: 'Name,Company,Phone,Email,GSTIN,Address,City,State,Opening balance,Credit limit,Credit days\nRavi Kumar,RK Traders,9876543210,ravi@example.com,,12 Main Road,Chennai,Tamil Nadu,0,50000,15\n',
  vendors: 'Name,Company,Contact person,Phone,Email,GSTIN,Address,City,State,Opening balance\nSecure Vision Distributors,Secure Vision Pvt Ltd,Anand,9845012345,sales@example.com,29ABCDE1234F1Z5,4 Industrial Area,Bengaluru,Karnataka,0\n',
};
export const template = (kind) => TEMPLATES[kind];

export async function exportCsv(ctx, kind) {
  let out;
  if (kind === 'products') {
    const ps = await Product.find({ tenantId: ctx.tenantId }).sort({ name: 1 }).limit(50000);
    out = toCsv(ps, [
      { label: 'Name', get: (p) => p.name }, { label: 'SKU', get: (p) => p.sku }, { label: 'HSN', get: (p) => p.hsn }, { label: 'Unit', get: (p) => p.unit },
      { label: 'Selling price', get: (p) => rupeesStr(p.price) }, { label: 'Purchase price', get: (p) => rupeesStr(p.purchasePrice) }, { label: 'GST %', get: (p) => p.gstRate },
      { label: 'Category', get: (p) => p.category }, { label: 'Brand', get: (p) => p.brand }, { label: 'Track stock', get: (p) => (p.trackStock ? 'yes' : 'no') },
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
    ]);
  }
  await audit(ctx, 'billing.export', { entity: kind, summary: `Exported ${kind}` });
  return out;
}
