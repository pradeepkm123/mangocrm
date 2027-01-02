import mongoose from 'mongoose';
import { BillingDoc, Product, Customer, Payment, Service, Tenant, FileObject, Lead, Counter, nextSeq } from '../models/index.js';
import { DOC_PREFIX } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { computeTotals } from '../utils/money.js';
import { barcodeBranches, barcodeKeys, barcodeNote, closestReading, normalBarcode } from '../utils/barcode.js';
import { escapeRegex, parsePaging, pageMeta } from '../utils/query.js';
import { can, assertId, scopeFilter } from '../middleware/auth.js';
import { findScoped, assertTenantRef, toCsv, paymentBranchFilter } from './helpers.js';
import { openableIds } from './openable.js';
import { audit } from './audit.service.js';
import { moveStock } from './stock.service.js';
import { assertFiles, linkFiles, loadFiles, signedUrl } from './files.service.js';
import { emitToTenant } from '../realtime/socket.js';
import { emitEvent } from '../jobs/events.js';
import { BillingAccount, Vendor } from '../modules/billing-plus/model.js';
import { docStockPlan, syncRefStock, assertStockAvailable, loggedEffect } from '../modules/billing-plus/stock-sync.js';
import { getBillingSettings, termsFor } from '../modules/billing-plus/settings.js';
import { DISPATCH_TYPES, newDispatch, mergeDispatch, pickDispatch } from '../modules/billing-plus/dispatch.js';
import { creditDaysFor, enforceCredit, markApprovalUsed } from '../modules/billing-plus/credit.js';
import { dueDateRefusal, dueWithinLimit, sameIstDay } from '../utils/creditDays.js';
import { User } from '../models/core.js';
import { branchMatch } from '../models/plugins.js';
import { tellCustomerOfPayment } from '../modules/partners/notices.js';
import { prepareCheck, saveCheck, paymentsRemoved } from '../modules/payproof/checks.js';

/** Run fn(session) in a MongoDB transaction. */
export async function withTxn(fn) {
  const session = await mongoose.startSession();
  try {
    let out;
    await session.withTransaction(async () => { out = await fn(session); });
    return out;
  } finally {
    await session.endSession();
  }
}

// ---------------- Products ----------------
const stockState = (p) => (!p.trackStock ? null : p.stock <= 0 ? 'out' : p.stock <= (p.lowStockAt || 0) ? 'low' : 'in');

/** Products with their photo URL and stock state for responses. */
export async function productsOut(ctx, products) {
  const ids = products.flatMap((p) => [p.photoId, ...(p.photoIds || []), ...[...(p.manuals || []), ...(p.installDocs || [])].map((d) => d.fileId)]).filter(Boolean);
  const files = ids.length ? await FileObject.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('_id name') : [];
  const have = new Map(files.map((f) => [String(f._id), f.name]));
  const picture = (id) => ({ id: String(id), url: signedUrl(id) });
  const documents = (list) => (list || []).filter((d) => have.has(String(d.fileId))).map((d) => ({ fileId: String(d.fileId), name: d.name || have.get(String(d.fileId)), url: signedUrl(d.fileId) }));
  // Accessories by name, for the product form.
  const accIds = products.flatMap((p) => p.accessoryIds || []);
  const acc = accIds.length ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: accIds } }).select('name') : [];
  const accName = new Map(acc.map((a) => [String(a._id), a.name]));
  return products.map((p) => {
    const { barcodeKeys: _keys, ...j } = p.toJSON ? p.toJSON() : p; // the keys only repeat the barcode
    // `warning`: what a save did to the barcode that the person should know (only on the product just saved).
    return { ...j, stockState: stockState(p), photo: p.photoId && have.has(String(p.photoId)) ? picture(p.photoId) : null,
      photos: [p.photoId, ...(p.photoIds || [])].filter((id) => id && have.has(String(id))).map(picture), manuals: documents(p.manuals), installDocs: documents(p.installDocs),
      accessories: (p.accessoryIds || []).filter((id) => accName.has(String(id))).map((id) => ({ id: String(id), name: accName.get(String(id)) })), ...(p.$locals?.barcodeWarning ? { warning: p.$locals.barcodeWarning } : {}) };
  });
}

export function productFilter(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    // A scanned barcode: the whole code only, in any case, as the one number or the other way it reads (barcodeBranches).
    f.$or = [{ name: rx }, { sku: rx }, { category: rx }, { hsn: rx }, { brand: rx }, ...barcodeBranches(q.q)];
  }
  if (q.active === 'true') f.active = true;
  if (q.category) f.category = q.category === '__none' ? { $in: [null, ''] } : String(q.category); // __none: no category
  if (q.brand) f.brand = String(q.brand);
  if (q.tracked === 'true') f.trackStock = true;
  if (q.stock === 'positive') Object.assign(f, { trackStock: true, stock: { $gt: 0 } });
  if (q.stock === 'out') Object.assign(f, { trackStock: true, stock: { $lte: 0 } });
  if (q.stock === 'low') Object.assign(f, { trackStock: true, stock: { $gt: 0 }, $expr: { $lte: ['$stock', '$lowStockAt'] } });
  if (q.stock === 'in') Object.assign(f, { trackStock: true, stock: { $gt: 0 }, $expr: { $gt: ['$stock', '$lowStockAt'] } });
  return f;
}

/**
 * The product list and the pickers' search. A search that is exactly a product's barcode (a scanner
 * typed it) puts that product first, then the rest by name.
 */
export async function listProducts(ctx, q) {
  const f = productFilter(ctx, q);
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const branches = q.q ? barcodeBranches(q.q) : [];
  const { $or: _search, ...others } = f; // the filters other than the search box: the barcode's product is looked for under them
  const exact = branches.length ? closestReading(await Product.find({ ...others, $or: branches }).limit(10), barcodeKeys(q.q)) : null;
  if (!exact) {
    const [rows, total] = await Promise.all([Product.find(f).sort({ name: 1 }).skip(paging.skip).limit(paging.limit), Product.countDocuments(f)]);
    return { data: await productsOut(ctx, rows), meta: pageMeta(total, paging) };
  }
  // Page 1 holds the barcode's product and one fewer of the rest; later pages start one earlier.
  const first = paging.skip === 0;
  const take = first ? paging.limit - 1 : paging.limit;
  const [rows, total] = await Promise.all([
    take > 0 ? Product.find({ ...f, _id: { $ne: exact._id } }).sort({ name: 1 }).skip(first ? 0 : paging.skip - 1).limit(take) : [],
    Product.countDocuments(f),
  ]);
  return { data: await productsOut(ctx, first ? [exact, ...rows] : rows), meta: pageMeta(total, paging) };
}

/** 409 naming the product that already has this barcode (a form shows it on the barcode field). */
function barcodeTaken(code, other) {
  // The same number kept in its other form (an EAN-8 that is also a UPC-E, and the UPC-A it stands for), or
  // another number that reads as one of the same (two EAN-8s that are the same UPC-E): say how it is kept there.
  const mine = barcodeKeys(code);
  const theirs = other.barcode ? barcodeKeys(other.barcode) : [];
  let as = '';
  if (theirs.length && theirs[0] !== mine[0]) {
    as = mine.includes(theirs[0])
      ? ` as ${other.barcode} (the same number written the other way)`
      : ` as ${other.barcode} (a scan of ${mine.find((k) => theirs.includes(k))} would read as both)`;
  }
  const msg = `The barcode ${code} is already on ${other.name}${other.sku ? ` (SKU ${other.sku})` : ''}${as}`;
  return ApiError.conflict(msg, { fieldErrors: { barcode: msg }, productId: String(other._id) });
}

/** The product of the company (not deleted, and not `selfId`) that answers the code (barcodeBranches), or null. */
const holderOf = (ctx, code, selfId) => {
  const branches = barcodeBranches(code);
  return branches.length ? Product.findOne({ tenantId: ctx.tenantId, $or: branches, ...(selfId ? { _id: { $ne: selfId } } : {}) }).select('name sku barcode').lean() : null;
};

/**
 * Refuses a barcode another product of the company (not deleted) already has: in any case (the lookup
 * matches a scanned code in another case too, see productByBarcode) and in either reading of the one
 * number (an EAN-8 that is also a UPC-E, and its UPC-A), so two products never answer one scan. This gives
 * the friendly answer; the unique index on the barcode keys (models/crm.js) is what holds when two saves
 * race, for the readings as much as for the case.
 */
async function assertBarcodeFree(ctx, code, selfId = null) {
  const other = await holderOf(ctx, code, selfId);
  if (other) throw barcodeTaken(code, other);
}

/** Two saves with one barcode at the same moment: the unique index refuses the second, said the same way. */
async function onBarcodeClash(ctx, err, code, selfId = null) {
  if (err?.code === 11000 && (err.keyPattern?.barcodeKeys || err.keyPattern?.barcode) && code) {
    const other = await holderOf(ctx, code, selfId);
    if (other) throw barcodeTaken(code, other);
    // The other product went away again in between: still not saved, said the same way.
    const msg = `The barcode ${code} was just taken by another product: try again`;
    throw ApiError.conflict(msg, { fieldErrors: { barcode: msg } });
  }
  throw err;
}

/**
 * The product a scanned code is the barcode of (any product, active or not): as scanned (in the form
 * barcodes are kept: an EAN-13 starting with 0 is its UPC-A), in any case (a camera reads letters as
 * capitals), or in the other reading of the same number (a UPC-A for the EAN-8 it is kept as); the one
 * kept as the code itself first.
 */
export async function productByBarcode(ctx, code) {
  const c = normalBarcode(code);
  const branches = barcodeBranches(c);
  // Under its keys; a product not keyed yet (barcode-keys.service.js keys it) is found by its barcode as typed.
  const p = branches.length ? closestReading(await Product.find({ tenantId: ctx.tenantId, $or: branches }).limit(10), barcodeKeys(c)) : null;
  if (!p) throw ApiError.notFound(`No product has the barcode ${c}`);
  return (await productsOut(ctx, [p]))[0];
}

async function checkPhoto(ctx, photoId) {
  if (!photoId) return;
  await assertFiles(ctx, [photoId], { purpose: 'product.photo', ownOnly: false });
}

const PRICE_FIELDS = [['price', 'priceGross', 'priceInclGst'], ['purchasePrice', 'purchaseGross', 'purchaseInclGst']];

/** The pictures, documents and accessories of its catalogue page: each must be the company's own, of the right kind. */
async function checkPage(ctx, data, selfId = null) {
  const { photoIds = [], manuals = [], installDocs = [], accessoryIds = [] } = data;
  if (photoIds.length) await assertFiles(ctx, photoIds, { purpose: 'product.photo', ownOnly: false });
  const docIds = [...manuals, ...installDocs].map((d) => d.fileId);
  if (docIds.length) {
    const files = await assertFiles(ctx, docIds, { purpose: 'product.document', ownOnly: false });
    if (files?.some((f) => f.mime !== 'application/pdf')) throw ApiError.badRequest('Manuals and installation documents are PDF files');
  }
  if (accessoryIds.length) {
    if (selfId && accessoryIds.some((a) => String(a) === String(selfId))) throw ApiError.badRequest('A product is not its own accessory');
    const n = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: accessoryIds } });
    if (n !== new Set(accessoryIds.map(String)).size) throw ApiError.badRequest('One or more accessories were not found');
  }
}
const pageFiles = (d) => [...(d.photoIds || []), ...[...(d.manuals || []), ...(d.installDocs || [])].map((x) => x.fileId)];

/** A product's price with GST in paise: as typed when it still matches the stored price (a purchase bill may since have changed it), else worked out. */
export function grossOf(p, net = 'price', gross = 'priceGross') {
  const g = Number(p?.gstRate ?? 18);
  const v = Number(p?.[net] || 0);
  const typed = p?.[gross];
  return typed != null && Math.round((typed * 100) / (100 + g)) === v ? typed : Math.round((v * (100 + g)) / 100);
}

/**
 * Prices typed with GST (priceInclGst / purchaseInclGst): keep the amount as typed in priceGross /
 * purchaseGross and store price / purchasePrice without GST. A GST rate change keeps the typed final price.
 * Services never track stock.
 */
export function productInput(data, cur = null) {
  const out = { ...data };
  const g = Number(out.gstRate ?? cur?.gstRate ?? 18);
  for (const [net, gross, flag] of PRICE_FIELDS) {
    if (out[net] === undefined && out[flag] === undefined && out.gstRate === undefined) continue;
    const incl = out[flag] ?? cur?.[flag] ?? false;
    if (!incl) {
      if (out[net] !== undefined || out[flag] === false) out[gross] = null;
      continue;
    }
    const typed = out[net] ?? grossOf(cur, net, gross);
    out[gross] = typed;
    out[net] = Math.round((typed * 100) / (100 + g));
  }
  if ((out.kind ?? cur?.kind) === 'service') Object.assign(out, { trackStock: false, lowStockAt: 0, openingStock: undefined });
  return out;
}

/** `openingNote`: where the opening stock came from (an import says so in the stock history). */
export async function createProduct(ctx, input, { openingNote = 'Opening stock' } = {}) {
  const { openingStock, photoId, barcode: typed, ...rest } = productInput(input);
  // The barcode is kept in one form (normalBarcode); the text as typed only says what that did to it.
  const barcode = typed ? normalBarcode(typed) : '';
  if (barcode) rest.barcode = barcode; // none: left unset
  await checkPhoto(ctx, photoId);
  await checkPage(ctx, rest);
  await assertTenantRef(Vendor, ctx, rest.vendorId, 'Vendor');
  await assertBarcodeFree(ctx, barcode);
  const p = await Product.create({ ...rest, stock: 0, photoId: photoId || null, tenantId: ctx.tenantId }).catch((e) => onBarcodeClash(ctx, e, barcode));
  const attached = [photoId, ...pageFiles(rest)].filter(Boolean);
  if (attached.length) await linkFiles(ctx, attached, { kind: 'Product', id: p._id });
  if (p.trackStock && Number(openingStock) > 0) {
    await moveStock(ctx, { productId: p._id, qty: Number(openingStock), kind: 'opening', unitCost: p.purchasePrice || 0, ref: { kind: 'Product', id: p._id, label: 'Opening stock' }, note: openingNote });
  }
  await audit(ctx, 'product.create', { entity: 'Product', entityId: p._id, summary: `Created product ${p.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'products' });
  const saved = await Product.findOne({ tenantId: ctx.tenantId, _id: p._id });
  if (saved) saved.$locals.barcodeWarning = barcodeNote(typed, barcode); // shown with the saved product (productsOut)
  return saved;
}

export async function updateProduct(ctx, id, data) {
  const p = await findScoped(Product, ctx, id);
  if (data.kind === 'service' && p.kind !== 'service' && p.trackStock && p.stock !== 0) {
    throw ApiError.conflict(`${p.name} has ${p.stock} ${p.unit || ''} in stock. Bring the stock to zero before making it a service.`.replace(/\s+\./, '.'));
  }
  const { photoId, ...rest } = productInput(data, p);
  await assertTenantRef(Vendor, ctx, rest.vendorId, 'Vendor');
  await checkPage(ctx, rest, p._id);
  if (pageFiles(rest).length) await linkFiles(ctx, pageFiles(rest), { kind: 'Product', id: p._id });
  if (photoId !== undefined && String(photoId || '') !== String(p.photoId || '')) {
    await checkPhoto(ctx, photoId);
    if (photoId) await linkFiles(ctx, [photoId], { kind: 'Product', id: p._id });
    p.photoId = photoId || null;
  }
  delete rest.stock; // stock only changes through the stock ledger
  delete rest.openingStock;
  let warning = '';
  if (rest.barcode !== undefined) {
    // In the one form barcodes are kept in; blank (or null) clears it (unset).
    const typed = rest.barcode;
    rest.barcode = typed ? normalBarcode(typed) : undefined;
    if (rest.barcode && rest.barcode !== p.barcode) await assertBarcodeFree(ctx, rest.barcode, p._id);
    warning = barcodeNote(typed, rest.barcode);
  }
  Object.assign(p, rest);
  await p.save().catch((e) => onBarcodeClash(ctx, e, rest.barcode, p._id));
  await audit(ctx, 'product.update', { entity: 'Product', entityId: p._id, summary: `Updated product ${p.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'products' });
  p.$locals.barcodeWarning = warning; // shown with the saved product (productsOut)
  return p;
}

export async function removeProduct(ctx, id) {
  const p = await findScoped(Product, ctx, id);
  p.deletedAt = new Date(); p.deletedBy = ctx.userId;
  await p.save();
  await audit(ctx, 'product.delete', { entity: 'Product', entityId: p._id, summary: `Archived product ${p.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'products' });
}

// ---------------- Documents ----------------
/** Indian financial year label, e.g. 2026-27 for any date from 1 Apr 2026 to 31 Mar 2027. */
export function fyLabel(d = new Date()) {
  const ist = new Date(d.getTime() + 330 * 6e4);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

const ISSUED = ['Issued', 'Sent'];

/**
 * Status a document gets when saved with saveAs 'final' (the "Save" button): quotations and
 * proformas are ready to go to the customer, invoices are owed, challans and credit notes take
 * effect. saveAs 'draft' keeps 'Draft', which never moves stock or counts in reports and balances.
 */
export const SAVED_STATUS = { quotation: 'Sent', proforma: 'Sent', invoice: 'Unpaid', challan: 'Issued', credit_note: 'Issued' };

/** Bill of supply documents are numbered in their own series: QT-BOS/2026-27/0001. */
const seqKey = (type, taxMode, fy) => `doc:${type}:${taxMode === 'bos' ? 'bos:' : ''}${fy}`;
const docNumber = (type, taxMode, fy, seq) => `${DOC_PREFIX[type]}${taxMode === 'bos' ? '-BOS' : ''}/${fy}/${String(seq).padStart(4, '0')}`;

/** The number the next document of a type would get (read only: the number is taken on save). */
export async function nextNumber(ctx, { type, taxMode = 'gst', date }) {
  const fy = fyLabel(date ? new Date(`${date}T12:00:00+05:30`) : new Date());
  const c = await Counter.findOne({ tenantId: ctx.tenantId, key: seqKey(type, taxMode, fy) }).select('seq');
  return { type, taxMode, number: docNumber(type, taxMode, fy, (c?.seq || 0) + 1) };
}

/** The organization's default bank account (printed on new documents unless another is chosen). */
const defaultBank = (ctx) => BillingAccount.findOne({ tenantId: ctx.tenantId, kind: 'bank', active: true, isDefault: true }).select('_id');

/** A bank account chosen for a document: null = none; else an active bank account of this organization. */
async function checkBank(ctx, value, current) {
  if (value === undefined) return undefined;
  if (!value) return null;
  if (current && String(current) === String(value)) return current; // unchanged (it may have been deactivated since)
  const a = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: assertId(String(value)), kind: 'bank', active: true }).select('_id');
  if (!a) throw ApiError.badRequest('Bank account not found');
  return a._id;
}

/** A lead a document is made for: a lead of this organization that the user can see, of the same customer. */
async function checkLead(ctx, leadId, customerId) {
  if (!leadId) return null;
  const lead = can(ctx, 'leads.view')
    ? await Lead.findOne({ tenantId: ctx.tenantId, _id: assertId(String(leadId)), ...scopeFilter(ctx, ['assigneeId', 'ownerId']) }).select('customerId')
    : null;
  if (!lead) throw ApiError.badRequest('Lead not found');
  if (lead.customerId && String(lead.customerId) !== String(customerId)) throw ApiError.badRequest('This lead belongs to another customer');
  return lead._id;
}

async function buildDoc(ctx, input, existing, settings) {
  const customer = await assertTenantRef(Customer, ctx, input.customerId ?? existing?.customerId, 'Customer');
  if (input.serviceId) await assertTenantRef(Service, ctx, input.serviceId, 'Service');
  // A lead link must be a lead of this organization (an archived one still counts: documents keep their link).
  if (input.leadId && String(input.leadId) !== String(existing?.leadId || '')
    && !(await Lead.exists({ tenantId: ctx.tenantId, _id: assertId(input.leadId) }).setOptions({ withDeleted: true }))) throw ApiError.badRequest('Lead not found');
  const tenant = await Tenant.findById(ctx.tenantId);
  const taxMode = existing ? existing.taxMode || 'gst' : input.taxMode || 'gst';
  const bos = taxMode === 'bos';
  const items = input.items ?? existing.items.map((i) => i.toObject());
  // Validate product references belong to this tenant and capture their cost for profit reports.
  const pids = [...new Set(items.map((i) => i.productId).filter(Boolean).map(String))];
  const cost = new Map();
  if (pids.length) {
    const prods = await Product.find({ tenantId: ctx.tenantId, _id: { $in: pids.map(assertId) } }).select('purchasePrice hsn unit');
    if (prods.length !== pids.length) throw ApiError.badRequest('One or more products were not found');
    for (const p of prods) cost.set(String(p._id), p);
  }
  const interState = input.interState ?? (customer.state && tenant.settings?.state
    ? customer.state.trim().toLowerCase() !== tenant.settings.state.trim().toLowerCase()
    : existing?.interState ?? false);
  const charges = input.otherCharges !== undefined ? input.otherCharges : existing?.otherCharges;
  const roundOff = input.roundOff ?? existing?.roundOff ?? true; // missing on older documents = rounded
  const { lines, totals, charges: ch } = computeTotals(items.map((i) => {
    const p = i.productId ? cost.get(String(i.productId)) : null;
    // Lines remember the product's cost (for profit reports) and fall back to its HSN/unit when left blank.
    // A bill of supply carries no GST on any line.
    return { ...i, gstRate: bos ? 0 : i.gstRate, hsn: i.hsn || p?.hsn || '', unit: i.unit || p?.unit, costPrice: p?.purchasePrice || 0 };
  }), { interState, extraDiscount: input.extraDiscount ?? existing?.extraDiscount ?? 0, charges: charges?.amount || 0, roundOff });
  // A credit note the server works out (partners/orders.js creditAgainstInvoice) carries its own
  // round-off, under ₹2, so the notes against one invoice add up as the invoice was rounded. Not an
  // input of the API. It is kept where an exact total has none of its own (roundOff false gives 0), so an
  // edit keeps it while the document is still not rounded and its goods come to the same (its notes
  // edited, say); an edit that changes them rounds as its roundOff says.
  const had = existing && existing.roundOff === false ? existing.totals?.roundOff || 0 : 0;
  const by = existing
    ? (!roundOff && had && Math.abs(had) < 200 && totals.grandTotal === (existing.totals?.grandTotal || 0) - had ? had : 0)
    : (!roundOff && Number.isInteger(input.roundBy) && Math.abs(input.roundBy) < 200 ? input.roundBy : 0);
  if (by) {
    totals.roundOff = by;
    totals.grandTotal += by;
  }
  const type = input.type ?? existing?.type;
  return {
    customer, interState, items: lines, totals, taxMode, roundOff,
    otherCharges: ch.amount > 0 ? { label: charges.label || 'Other charges', ...ch } : null,
    customerSnapshot: { name: customer.name, company: customer.company, gstin: customer.gstin, address: customer.address, shippingAddress: customer.shippingAddress, city: customer.city, pincode: customer.pincode, state: customer.state, phone: customer.phone, email: customer.email },
    terms: input.terms ?? existing?.terms ?? termsFor(settings, type, tenant.settings?.invoiceTerms),
  };
}

// ---------------- Document lists: status tabs, filters, sorting and totals ----------------
const PAYABLE = ['Unpaid', 'Partially Paid'];
/**
 * The status tabs of each document list: the statuses a tab holds, and `overdue` for invoices past
 * their due date that are not fully paid. "All" is every document of the type.
 * Quotations: Open = sent and waiting for the customer, Closed = approved or converted, Lost = rejected.
 * Proforma and challans cannot be rejected, so they have no Lost tab.
 */
export const DOC_TABS = {
  invoice: { unpaid: ['Unpaid'], partial: ['Partially Paid'], paid: ['Paid'], overdue: { statuses: PAYABLE, overdue: true }, cancelled: ['Cancelled'], drafts: ['Draft'] },
  quotation: { open: ['Sent', 'Issued'], closed: ['Approved', 'Converted'], lost: ['Rejected'], cancelled: ['Cancelled'], drafts: ['Draft'] },
  proforma: { open: ['Sent', 'Issued'], closed: ['Converted'], cancelled: ['Cancelled'], drafts: ['Draft'] },
  challan: { open: ['Issued', 'Sent'], closed: ['Converted'], cancelled: ['Cancelled'], drafts: ['Draft'] },
  credit_note: { cancelled: ['Cancelled'], drafts: ['Draft'] },
};
const tabDef = (d) => (Array.isArray(d) ? { statuses: d, overdue: false } : d);
const CLOSED = { quotation: ['Approved', 'Converted'], proforma: ['Converted'], challan: ['Converted'] };
const LIST_SORT = { amount: 'totals.grandTotal', status: 'status', number: 'number', customer: 'customerSnapshot.name', date: 'date' };
const filled = (path) => ({ [path]: { $nin: [null, ''] } });
const blank = (path) => ({ [path]: { $in: [null, ''] } });
/**
 * Delivery details have no "mode": a vehicle or driver on record means it went by transport;
 * a hand-over (received by, time, photo or signature) with no vehicle and no driver means it was
 * collected; nothing recorded means not set.
 */
const DELIVERY = {
  transport: { $or: [filled('delivery.vehicle'), filled('delivery.driver')] },
  collected: { $and: [blank('delivery.vehicle'), blank('delivery.driver'), { $or: [filled('delivery.deliveredTo'), { 'delivery.deliveredAt': { $ne: null } }, { 'delivery.signatureId': { $ne: null } }, { 'delivery.photoIds.0': { $exists: true } }] }] },
  none: { $and: [blank('delivery.vehicle'), blank('delivery.driver'), blank('delivery.deliveredTo'), { 'delivery.deliveredAt': null }, { 'delivery.signatureId': null }, { 'delivery.photoIds.0': { $exists: false } }] },
};
/** Rupees typed in a filter → paise; '' → undefined. */
export function listPaise(v, label) {
  if (v === undefined || v === null || String(v).trim() === '') return undefined;
  const n = Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0) throw ApiError.badRequest(`${label} must be an amount in rupees`);
  return Math.round(n * 100);
}
/** sort=-amount → { 'totals.grandTotal': -1, _id: -1 }; newest first by default. */
export function listSort(sort, fields, fallback) {
  const s = String(sort || '');
  const key = s.replace(/^-/, '');
  if (!fields[key]) return fallback;
  const dir = s.startsWith('-') ? -1 : 1;
  return key === 'date' ? { date: dir, seq: dir, _id: dir } : { [fields[key]]: dir, _id: dir };
}
const tabsOf = (q) => {
  const types = q.type ? String(q.type).split(',') : [];
  return types.length === 1 ? DOC_TABS[types[0]] : null;
};

function docFilter(ctx, q, { withTab = true } = {}) {
  const f = { tenantId: ctx.tenantId };
  const and = [];
  if (q.type) f.type = { $in: String(q.type).split(',') };
  if (q.status) and.push({ status: String(q.status) });
  if (q.customerId) f.customerId = assertId(q.customerId);
  if (q.leadId) f.leadId = assertId(q.leadId);
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: new Date(`${q.from}T00:00:00+05:30`) } : {}), ...(q.to ? { $lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 864e5) } : {}) };
  if (q.overdue === 'true') Object.assign(f, { type: 'invoice', status: { $in: PAYABLE }, dueDate: { $lt: new Date() } });
  if (q.q) {
    const rx = new RegExp(escapeRegex(String(q.q)), 'i');
    f.$or = [{ number: rx }, { 'customerSnapshot.name': rx }, { 'customerSnapshot.company': rx }, { 'customerSnapshot.phone': rx }];
  }
  if (q.number) and.push({ number: new RegExp(escapeRegex(String(q.number)), 'i') });
  if (q.customer) {
    const rx = new RegExp(escapeRegex(String(q.customer)), 'i');
    and.push({ $or: [{ 'customerSnapshot.name': rx }, { 'customerSnapshot.company': rx }, { 'customerSnapshot.phone': rx }] });
  }
  const min = listPaise(q.amountMin, 'Amount from');
  const max = listPaise(q.amountMax, 'Amount to');
  if (min !== undefined || max !== undefined) and.push({ 'totals.grandTotal': { ...(min !== undefined ? { $gte: min } : {}), ...(max !== undefined ? { $lte: max } : {}) } });
  if (q.delivery) {
    if (!DELIVERY[q.delivery]) throw ApiError.badRequest('Delivery must be transport, collected or none');
    and.push(DELIVERY[q.delivery]);
  }
  if (withTab && q.tab && q.tab !== 'all') {
    const def = tabsOf(q)?.[q.tab];
    if (!def) throw ApiError.badRequest('Unknown status tab for this list');
    const { statuses, overdue } = tabDef(def);
    and.push({ status: { $in: statuses }, ...(overdue ? { dueDate: { $lt: new Date() } } : {}) });
  }
  if (and.length) f.$and = and;
  return f;
}

/** Each status tab's count, over the same search and filters (but any tab). */
async function docTabCounts(ctx, q) {
  const tabs = tabsOf(q) || {};
  const now = new Date();
  const rows = await BillingDoc.aggregate([
    { $match: { ...docFilter(ctx, q, { withTab: false }), deletedAt: null, ...branchMatch() } },
    { $group: { _id: { s: '$status', o: { $and: [{ $in: ['$status', PAYABLE] }, { $eq: [{ $type: '$dueDate' }, 'date'] }, { $lt: ['$dueDate', now] }] } }, n: { $sum: 1 } } },
  ]);
  const out = { all: rows.reduce((s, r) => s + r.n, 0) };
  for (const [key, def] of Object.entries(tabs)) {
    const { statuses, overdue } = tabDef(def);
    out[key] = rows.filter((r) => statuses.includes(r._id.s) && (!overdue || r._id.o)).reduce((s, r) => s + r.n, 0);
  }
  return out;
}

/**
 * Totals of the documents in view (search, filters and tab). Cancelled documents and drafts count
 * nowhere, so they are left out, except on their own tab. Due counts only issued, not fully paid
 * invoices; Closed is the value of quotations, proforma and challans that were approved or converted.
 */
async function docSums(ctx, q) {
  const type = String(q.type || '');
  const live = ['cancelled', 'drafts'].includes(q.tab) ? true : { $not: [{ $in: ['$status', ['Cancelled', 'Draft']] }] };
  const [r] = await BillingDoc.aggregate([
    { $match: { ...docFilter(ctx, q), deletedAt: null, ...branchMatch() } },
    { $group: {
      _id: null,
      total: { $sum: { $cond: [live, '$totals.grandTotal', 0] } },
      received: { $sum: { $cond: [live, '$amountPaid', 0] } },
      due: { $sum: { $cond: [{ $in: ['$status', PAYABLE] }, { $max: [0, { $subtract: ['$totals.grandTotal', { $add: ['$amountPaid', { $ifNull: ['$amountCredited', 0] }] }] }] }, 0] } },
      closed: { $sum: { $cond: [{ $in: ['$status', CLOSED[type] || []] }, '$totals.grandTotal', 0] } },
    } },
  ]);
  const s = { total: r?.total || 0, received: r?.received || 0, due: r?.due || 0, closed: r?.closed || 0 };
  if (type === 'invoice') return { total: s.total, received: s.received, due: s.due };
  if (CLOSED[type]) return { total: s.total, closed: s.closed };
  return { total: s.total };
}

/** The names of the people who made these records, by id. */
export async function creatorNames(ctx, rows) {
  const ids = [...new Set(rows.map((d) => d.createdBy).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').setOptions({ withDeleted: true }).lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

export async function listDocs(ctx, q) {
  const f = docFilter(ctx, q);
  const paging = parsePaging(q);
  const sort = listSort(q.sort, LIST_SORT, { date: -1, seq: -1, _id: -1 });
  const byText = ['number', 'customer'].includes(String(q.sort || '').replace(/^-/, ''));
  const find = BillingDoc.find(f).sort(sort).skip(paging.skip).limit(paging.limit).select('-items');
  if (byText) find.collation({ locale: 'en', numericOrdering: true, strength: 2 });
  const summary = q.summary === 'true' || q.summary === '1';
  const [docs, total, tabs, sums] = await Promise.all([find, BillingDoc.countDocuments(f), summary ? docTabCounts(ctx, q) : null, summary ? docSums(ctx, q) : null]);
  const names = await creatorNames(ctx, docs);
  const data = docs.map((d) => ({ ...d.toJSON(), createdByName: names.get(String(d.createdBy)) || null }));
  return { data, meta: { ...pageMeta(total, paging), ...(summary ? { tabs, sums } : {}) } };
}

/**
 * Per document type, for the Billing Desk title line and tabs, in the branch open at the top.
 * n counts every document (the tab's "All" list, drafts and cancelled included); total and paid
 * count issued documents only (no drafts or cancelled). Invoices also get net (invoiced less issued
 * credit notes) and due (still to be received on unpaid and part-paid invoices, after payments and
 * credit notes).
 */
export async function docCounts(ctx) {
  const issued = { $not: [{ $in: ['$status', ['Cancelled', 'Draft']] }] };
  const rows = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch() } },
    { $group: {
      _id: '$type', n: { $sum: 1 },
      total: { $sum: { $cond: [issued, '$totals.grandTotal', 0] } },
      paid: { $sum: { $cond: [issued, '$amountPaid', 0] } },
      due: { $sum: { $cond: [{ $in: ['$status', PAYABLE] }, { $max: [0, { $subtract: ['$totals.grandTotal', { $add: ['$amountPaid', { $ifNull: ['$amountCredited', 0] }] }] }] }, 0] } },
    } },
  ]);
  const out = Object.fromEntries(rows.map((r) => [r._id, { n: r.n, total: r.total, paid: r.paid }]));
  const inv = rows.find((r) => r._id === 'invoice');
  if (inv) Object.assign(out.invoice, { net: inv.total - (out.credit_note?.total || 0), due: inv.due });
  return out;
}

export async function getDoc(ctx, id) {
  const d = await findScoped(BillingDoc, ctx, id);
  const [payments, creditNotes, against, source, photos, signature] = await Promise.all([
    d.type === 'invoice' ? Payment.find({ tenantId: ctx.tenantId, docId: d._id }).sort({ receivedAt: -1 }).populate({ path: 'accountId', select: 'name kind' }) : [],
    d.type === 'invoice' ? BillingDoc.find({ tenantId: ctx.tenantId, type: 'credit_note', againstDocId: d._id }).select('number date status totals.grandTotal') : [],
    d.againstDocId ? BillingDoc.findOne({ tenantId: ctx.tenantId, _id: d.againstDocId }).select('number type date') : null,
    d.sourceDocId ? BillingDoc.findOne({ tenantId: ctx.tenantId, _id: d.sourceDocId }).select('number type date') : null,
    d.delivery?.photoIds?.length ? loadFiles(ctx, d.delivery.photoIds) : [],
    d.delivery?.signatureId ? loadFiles(ctx, [d.delivery.signatureId]) : [],
  ]);
  const j = d.toJSON();
  if (j.delivery) j.delivery = { ...j.delivery, photos, signature: signature[0] || null };
  // A bill can name a customer of another branch, or an archived one (whose statement still opens).
  const [opens, statement] = await Promise.all([
    openableIds(ctx, 'customer', [d.customerId]),
    d.customerId ? Customer.exists({ tenantId: ctx.tenantId, _id: d.customerId }).setOptions({ withDeleted: true }) : null,
  ]);
  return {
    ...j, payments, creditNotes, againstDoc: against, sourceDoc: source,
    ...(d.customerId && !opens.has(String(d.customerId)) ? { customerOpen: false } : {}),
    ...(d.customerId && !statement ? { customerLedger: false } : {}),
  };
}

const invoiceStatus = (doc) => {
  const settled = (doc.amountPaid || 0) + (doc.amountCredited || 0);
  return settled <= 0 ? 'Unpaid' : settled >= doc.totals.grandTotal ? 'Paid' : 'Partially Paid';
};

/** Re-apply a document's stock effect (see modules/billing-plus/stock-sync.js). */
async function applyDocStock(ctx, doc, settings, session, why) {
  const { kind, want } = docStockPlan(doc);
  await syncRefStock(ctx, { ref: { kind: 'BillingDoc', id: doc._id, label: doc.number }, kind, want, note: why, allowNegative: settings.allowNegativeStock, session });
}

/** Credit notes reduce the balance of the invoice they are raised against. */
async function recomputeCredited(ctx, invoiceId, session) {
  if (!invoiceId) return;
  const [r] = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, type: 'credit_note', againstDocId: invoiceId, status: { $in: ISSUED } } },
    { $group: { _id: null, t: { $sum: '$totals.grandTotal' } } },
  ]).session(session || null);
  const inv = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: invoiceId }).session(session || null);
  if (!inv) return;
  inv.amountCredited = r?.t || 0;
  if (!['Cancelled', 'Draft'].includes(inv.status)) inv.status = invoiceStatus(inv);
  await inv.save({ session });
}

/** The invoice a credit note is raised against: same customer, not cancelled, room left to credit. */
async function checkAgainst(ctx, againstId, customerId, total, selfId) {
  if (!againstId) return null;
  const inv = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(String(againstId)) });
  if (!inv || inv.type !== 'invoice') throw ApiError.badRequest('Invoice not found for this credit note');
  if (inv.status === 'Cancelled') throw ApiError.badRequest('This invoice is cancelled');
  if (inv.status === 'Draft') throw ApiError.badRequest('Issue this invoice before raising a credit note against it');
  if (String(inv.customerId) !== String(customerId)) throw ApiError.badRequest('The credit note must be for the invoice’s customer');
  const [r] = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, type: 'credit_note', againstDocId: inv._id, status: { $in: ISSUED }, ...(selfId ? { _id: { $ne: selfId } } : {}) } },
    { $group: { _id: null, t: { $sum: '$totals.grandTotal' } } },
  ]);
  const room = inv.totals.grandTotal - (r?.t || 0);
  if (total > room) throw ApiError.badRequest(`Credit notes cannot exceed the invoice total: ₹${(room / 100).toLocaleString('en-IN')} can still be credited on ${inv.number}`);
  return inv;
}

const addDaysDate = (d, n) => new Date(new Date(d).getTime() + n * 864e5);
/** The documents a customer is asked to pay by a date: the due date typed on them is at most 30 days after the document's date. */
const DUE_LIMITED = ['invoice', 'proforma'];

/** Status of a new document: saveAs decides when given; otherwise the behaviour before saveAs existed. */
function newStatus(type, input) {
  if (input.saveAs === 'draft') return 'Draft';
  if (input.saveAs === 'final') return SAVED_STATUS[type];
  return type === 'invoice' ? 'Unpaid' : ['challan', 'credit_note'].includes(type) && input.issue ? 'Issued' : 'Draft';
}

/**
 * Create a quotation / proforma / invoice / challan / credit note.
 * input.saveAs: 'draft' saves a Draft (an invoice too: it moves no stock and counts nowhere until
 *   issued); 'final' gives the type's saved status (SAVED_STATUS).
 * input.issue: create a challan or credit note already issued (stock moves) instead of a draft.
 * input.stockMode: 'none' to skip stock movement (e.g. a service bill whose material was issued on the job).
 * input.taxMode: 'bos' for a bill of supply. A credit note against an invoice follows the invoice.
 * opts.creditCheck: enforce customer credit control (the API sets this for invoices; not for drafts).
 */
export async function createDoc(ctx, input, opts = {}) {
  const settings = await getBillingSettings(ctx);
  const type = input.type;
  if (type === 'credit_note' && input.againstDocId) {
    const inv = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(String(input.againstDocId)) }).select('taxMode');
    if (inv) input = { ...input, taxMode: inv.taxMode || 'gst' };
  }
  const built = await buildDoc(ctx, input, null, settings);
  const against = type === 'credit_note' ? await checkAgainst(ctx, input.againstDocId, built.customer._id, built.totals.grandTotal) : null;
  const status = newStatus(type, input);
  const date = input.date || new Date();
  let dueDate = input.dueDate;
  // A due date typed on an invoice or a pro forma is at most 30 days after its date (none typed: the customer's credit days, below).
  if (dueDate && DUE_LIMITED.includes(type) && !dueWithinLimit(date, dueDate)) throw dueDateRefusal();
  let approval = null;
  if (type === 'invoice') {
    if (!dueDate) {
      const days = await creditDaysFor(ctx, built.customer._id, settings);
      if (days > 0) dueDate = addDaysDate(date, days);
    }
    if (opts.creditCheck && status !== 'Draft') approval = await enforceCredit(ctx, { customerId: built.customer._id, amount: built.totals.grandTotal, settings, date, dueDate });
  }
  const leadId = await checkLead(ctx, input.leadId, built.customer._id);
  const bankAccountId = input.bankAccountId === undefined ? (await defaultBank(ctx))?._id : await checkBank(ctx, input.bankAccountId);
  const stockMode = input.stockMode || 'auto';
  const { want } = docStockPlan({ type, status, items: built.items, stockMode, deletedAt: null });
  await assertStockAvailable(ctx, want, { allowNegative: settings.allowNegativeStock });

  const fy = fyLabel(date);
  const seq = await nextSeq(ctx.tenantId, seqKey(type, built.taxMode, fy));
  const number = docNumber(type, built.taxMode, fy, seq);
  const { issue: _issue, saveAs: _saveAs, leadId: _lead, bankAccountId: _bank, roundBy: _roundBy, dispatch: typedDispatch, ...rest } = input;
  // The boxes of the tax invoice's details grid: kept on invoices, challans and credit notes only; a new invoice starts with the company's terms of delivery.
  const dispatch = newDispatch(type, typedDispatch, settings);
  // opts.session: part of the caller's transaction (a partner transfer); the caller audits once it commits.
  const run = (fn) => (opts.session ? fn(opts.session) : withTxn(fn));
  const doc = await run(async (session) => {
    const [d] = await BillingDoc.create([{
      ...rest, ...built, date, dueDate, stockMode, customerId: built.customer._id, tenantId: ctx.tenantId, seq, number, createdBy: ctx.userId, status,
      againstDocId: against?._id, creditApprovalId: approval?._id, showSeal: input.showSeal ?? true,
      ...(leadId ? { leadId } : {}), ...(bankAccountId !== undefined ? { bankAccountId } : {}), ...(dispatch ? { dispatch } : {}),
    }], { session });
    await applyDocStock(ctx, d, settings, session, `${number} issued`);
    if (against && ISSUED.includes(status)) await recomputeCredited(ctx, against._id, session);
    await markApprovalUsed(approval, d, session);
    return d;
  });
  if (opts.session) return doc;
  await audit(ctx, 'billing.create', { entity: 'BillingDoc', entityId: doc._id, summary: `Created ${type.replace('_', ' ')} ${number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return doc;
}

export async function updateDoc(ctx, id, input) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (['Cancelled', 'Converted', 'Paid'].includes(doc.status) || doc.amountPaid > 0) throw ApiError.conflict(`A ${doc.status.toLowerCase()} document cannot be edited`);
  if (doc.amountCredited > 0) throw ApiError.conflict('This invoice has credit notes against it and cannot be edited');
  if (doc.status === 'Approved' && !can(ctx, 'billing.approve')) throw ApiError.forbidden('Approved documents can only be edited by an approver');
  // A due date typed now (new, or on another day than the stored one), or kept while the document's date is moved to another day, is at
  // most 30 days after the document's date. The one stored is otherwise never judged again: an old document with a longer due date can
  // still be saved, paid and cancelled.
  const dateMoved = !!input.date && !sameIstDay(input.date, doc.date);
  if (input.dueDate && DUE_LIMITED.includes(doc.type) && (dateMoved || !sameIstDay(input.dueDate, doc.dueDate)) && !dueWithinLimit(input.date || doc.date, input.dueDate)) throw dueDateRefusal();
  const settings = await getBillingSettings(ctx);
  const built = await buildDoc(ctx, input, doc, settings);
  const { issue: _issue, type: _type, againstDocId: _a, saveAs: _saveAs, leadId: _lead, bankAccountId: _bank, dispatch: typedDispatch, ...rest } = input;
  if (doc.type === 'credit_note' && doc.againstDocId) await checkAgainst(ctx, doc.againstDocId, built.customer._id, built.totals.grandTotal, doc._id);
  // Status after the edit: an approved quotation needs approval again; saveAs 'final' takes a
  // draft to its saved status; saveAs 'draft' is only for documents that are still drafts.
  let status = doc.type === 'quotation' && doc.status === 'Approved' ? 'Draft' : doc.status;
  if (input.saveAs === 'draft' && status !== 'Draft') throw ApiError.conflict(`This ${doc.type.replace('_', ' ')} is ${doc.status.toLowerCase()} and cannot go back to draft`);
  if (input.saveAs === 'final' && status === 'Draft') status = SAVED_STATUS[doc.type];
  let approval = null;
  if (doc.type === 'invoice' && doc.status === 'Draft' && status !== 'Draft') {
    approval = await enforceCredit(ctx, { customerId: built.customer._id, amount: built.totals.grandTotal, settings, date: input.date || doc.date, dueDate: input.dueDate !== undefined ? input.dueDate : doc.dueDate });
  }
  const bank = await checkBank(ctx, input.bankAccountId, doc.bankAccountId);
  const lead = input.leadId === undefined || String(input.leadId || '') === String(doc.leadId || '') ? undefined : await checkLead(ctx, input.leadId, built.customer._id);
  const next = { type: doc.type, status, items: built.items, stockMode: rest.stockMode || doc.stockMode, deletedAt: null };
  await assertStockAvailable(ctx, docStockPlan(next).want, { allowNegative: settings.allowNegativeStock, previous: await loggedEffect(ctx, { kind: 'BillingDoc', id: doc._id }) });
  const from = doc.status;
  Object.assign(doc, rest, { ...built, customerId: built.customer._id, status });
  // A box of the details grid that is named is set (or emptied), one that is not named stays as it was; types without the grid ignore it.
  if (typedDispatch !== undefined && DISPATCH_TYPES.includes(doc.type)) doc.dispatch = mergeDispatch(doc.dispatch, typedDispatch);
  if (bank !== undefined) doc.bankAccountId = bank;
  if (lead !== undefined) doc.leadId = lead;
  if (approval) doc.creditApprovalId = approval._id;
  await withTxn(async (session) => {
    await doc.save({ session });
    await applyDocStock(ctx, doc, settings, session, `${doc.number} edited`);
    if (doc.againstDocId) await recomputeCredited(ctx, doc.againstDocId, session);
    await markApprovalUsed(approval, doc, session);
  });
  await audit(ctx, 'billing.update', { entity: 'BillingDoc', entityId: doc._id, summary: `Edited ${doc.number}${from !== doc.status ? ` (${from} → ${doc.status})` : ''}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return doc;
}

export async function setDocStatus(ctx, id, { status }) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (['Approved', 'Rejected'].includes(status)) {
    if (doc.type !== 'quotation') throw ApiError.badRequest('Only quotations are approved');
    if (!can(ctx, 'billing.approve')) throw ApiError.forbidden('You cannot approve quotations');
    doc.approvedBy = ctx.userId; doc.approvedAt = new Date();
  }
  if (status === 'Issued') {
    if (!['challan', 'credit_note', 'invoice'].includes(doc.type)) throw ApiError.badRequest('Only challans, credit notes and draft invoices are issued');
    if (doc.status !== 'Draft') throw ApiError.conflict(`This ${doc.type.replace('_', ' ')} is already ${doc.status.toLowerCase()}`);
  }
  if (status === 'Cancelled' && doc.amountPaid > 0) throw ApiError.conflict('Remove the payments before cancelling this invoice');
  if (status === 'Cancelled' && doc.type === 'invoice') {
    const n = await BillingDoc.countDocuments({ tenantId: ctx.tenantId, type: 'credit_note', againstDocId: doc._id, status: { $in: ISSUED } });
    if (n) throw ApiError.conflict('Cancel the credit notes raised against this invoice first');
  }
  if (doc.status === 'Converted' || doc.status === 'Cancelled') throw ApiError.conflict(`Document is already ${doc.status.toLowerCase()}`);
  if (status === 'Sent' && doc.type === 'invoice') throw ApiError.badRequest('Invoices track payment status instead');
  const settings = await getBillingSettings(ctx);
  const from = doc.status;
  // Issuing a draft invoice makes it owed, under the same credit control as a new invoice.
  const issuingInvoice = doc.type === 'invoice' && status === 'Issued';
  const approval = issuingInvoice ? await enforceCredit(ctx, { customerId: doc.customerId, amount: doc.totals.grandTotal, settings, date: doc.date, dueDate: doc.dueDate }) : null;
  doc.status = issuingInvoice ? invoiceStatus(doc) : status;
  if (approval) doc.creditApprovalId = approval._id;
  if (doc.type === 'credit_note' && doc.againstDocId && ISSUED.includes(status) && !ISSUED.includes(from)) await checkAgainst(ctx, doc.againstDocId, doc.customerId, doc.totals.grandTotal, doc._id);
  await assertStockAvailable(ctx, docStockPlan(doc).want, { allowNegative: settings.allowNegativeStock, previous: await loggedEffect(ctx, { kind: 'BillingDoc', id: doc._id }) });
  await withTxn(async (session) => {
    await doc.save({ session });
    await applyDocStock(ctx, doc, settings, session, `${doc.number}: ${from} → ${doc.status}`);
    if (doc.againstDocId) await recomputeCredited(ctx, doc.againstDocId, session);
    await markApprovalUsed(approval, doc, session);
  });
  await audit(ctx, 'billing.status', { entity: 'BillingDoc', entityId: doc._id, summary: `${doc.number}: ${from} → ${doc.status}` });
  if (status === 'Approved') emitEvent('quotation.approved', ctx, { docId: String(doc._id) });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return doc;
}

/**
 * Convert a quotation/proforma into an invoice, proforma or challan, or a challan into an
 * invoice. Prevents double conversion. An invoice made from a challan does not move stock
 * again: the challan already took the goods out.
 */
export async function convertDoc(ctx, id, { to }, opts = {}) {
  const src = await findScoped(BillingDoc, ctx, id);
  const allowed = { quotation: ['invoice', 'proforma', 'challan'], proforma: ['invoice', 'challan'], challan: ['invoice'] }[src.type];
  if (!allowed) throw ApiError.badRequest('Only quotations, proformas and challans can be converted');
  if (!allowed.includes(to)) throw ApiError.badRequest(`A ${src.type.replace('_', ' ')} cannot be converted to a ${to.replace('_', ' ')}`);
  if (src.status === 'Converted') throw ApiError.conflict('This document has already been converted');
  if (src.status === 'Cancelled') throw ApiError.conflict('This document is cancelled');
  if (src.type === 'quotation' && to === 'invoice' && src.status !== 'Approved') throw ApiError.badRequest('Approve the quotation before invoicing it');
  const fromChallan = src.type === 'challan';
  const settings = await getBillingSettings(ctx);
  if (fromChallan) {
    // A draft challan takes the goods out now, as it becomes the delivery record of the invoice.
    await assertStockAvailable(ctx, docStockPlan({ ...src.toObject(), status: 'Converted' }).want, { allowNegative: settings.allowNegativeStock, previous: await loggedEffect(ctx, { kind: 'BillingDoc', id: src._id }) });
  }
  // The source's bank account carries over while it is still an active bank account; else the default.
  const bankOk = src.bankAccountId && await BillingAccount.exists({ tenantId: ctx.tenantId, _id: src.bankAccountId, kind: 'bank', active: true });
  const doc = await createDoc(ctx, {
    type: to, customerId: String(src.customerId), serviceId: src.serviceId ? String(src.serviceId) : undefined,
    items: src.items.map((i) => ({ productId: i.productId ? String(i.productId) : undefined, name: i.name, description: i.description, hsn: i.hsn, qty: i.qty, unit: i.unit, unitPrice: i.unitPrice, discountPct: i.discountPct, gstRate: i.gstRate })),
    extraDiscount: src.extraDiscount, notes: src.notes, terms: src.terms, interState: src.interState,
    stockMode: fromChallan || src.stockMode === 'none' ? 'none' : 'auto',
    taxMode: src.taxMode || 'gst', reference: src.reference, roundOff: src.roundOff ?? true, showSeal: src.showSeal ?? true,
    // The invoice made from a challan keeps the challan's dispatch details (transport, buyer's order, terms of delivery...).
    dispatch: fromChallan ? pickDispatch(src.dispatch) : undefined,
    otherCharges: src.otherCharges?.amount ? { label: src.otherCharges.label, amount: src.otherCharges.amount } : null,
    bankAccountId: bankOk ? String(src.bankAccountId) : src.bankAccountId === null ? null : undefined,
  }, opts);
  doc.sourceDocId = src._id;
  if (src.leadId) doc.leadId = src.leadId; // inherited from the source, so no lead visibility check
  await doc.save();
  src.status = 'Converted';
  await withTxn(async (session) => {
    await src.save({ session });
    if (fromChallan) await applyDocStock(ctx, src, settings, session, `${src.number} converted to ${doc.number}`);
  });
  await audit(ctx, 'billing.convert', { entity: 'BillingDoc', entityId: src._id, summary: `${src.number} converted to ${doc.number}` });
  return doc;
}

export async function removeDoc(ctx, id) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (doc.amountPaid > 0) throw ApiError.conflict('Documents with payments cannot be deleted');
  if (doc.type === 'invoice' && doc.status !== 'Cancelled') throw ApiError.conflict('Cancel the invoice before deleting it (invoice numbers must stay continuous)');
  const settings = await getBillingSettings(ctx);
  doc.deletedAt = new Date(); doc.deletedBy = ctx.userId;
  await withTxn(async (session) => {
    await doc.save({ session });
    await applyDocStock(ctx, doc, settings, session, `${doc.number} deleted`);
    if (doc.againstDocId) await recomputeCredited(ctx, doc.againstDocId, session);
  });
  await audit(ctx, 'billing.delete', { entity: 'BillingDoc', entityId: doc._id, summary: `Deleted ${doc.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

/** Delivery details of a challan or invoice: vehicle, driver, receiver, photos and signature. */
export async function setDelivery(ctx, id, input) {
  const doc = await findScoped(BillingDoc, ctx, id);
  if (!['challan', 'invoice'].includes(doc.type)) throw ApiError.badRequest('Delivery details are recorded on challans and invoices');
  if (doc.status === 'Cancelled') throw ApiError.conflict('This document is cancelled');
  const photoIds = input.photoIds ?? (doc.delivery?.photoIds || []).map(String);
  const signatureId = input.signatureId === undefined ? doc.delivery?.signatureId : input.signatureId;
  const fresh = [...photoIds, ...(signatureId ? [String(signatureId)] : [])].filter((f) => ![...(doc.delivery?.photoIds || []), doc.delivery?.signatureId].filter(Boolean).map(String).includes(String(f)));
  if (fresh.length) await assertFiles(ctx, fresh, { purpose: 'billing.delivery' });
  doc.delivery = {
    ...(doc.delivery?.toObject?.() || {}), ...input, photoIds, signatureId: signatureId || null, updatedBy: ctx.userId,
    deliveredAt: input.deliveredAt === undefined ? doc.delivery?.deliveredAt : input.deliveredAt,
  };
  await doc.save();
  await linkFiles(ctx, [...photoIds, ...(signatureId ? [signatureId] : [])], { kind: 'BillingDoc', id: doc._id });
  await audit(ctx, 'billing.delivery', { entity: 'BillingDoc', entityId: doc._id, summary: `Updated delivery details of ${doc.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return getDoc(ctx, id);
}

// ---------------- Payments ----------------
/** The account a payment goes into: the one chosen, else the default cash (Cash) or bank account. */
export async function resolveAccount(ctx, { accountId, mode }, session) {
  if (accountId) {
    const a = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: assertId(String(accountId)), active: true }).session(session || null);
    if (!a) throw ApiError.badRequest('Account not found');
    return a;
  }
  const kind = mode === 'Cash' ? 'cash' : 'bank';
  return BillingAccount.findOne({ tenantId: ctx.tenantId, kind, active: true }).sort({ isDefault: -1, createdAt: 1 }).session(session || null);
}

/**
 * Record a payment against an invoice and/or service ticket, atomically updating balances.
 * input.accountId (optional) is the cash/bank account the money went into.
 */
export async function recordPayment(ctx, input) {
  // Proof and reference checks (modules/payproof), before the transaction: who paid, for a cheque number.
  const payer = input.customerId
    || (input.docId && (await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(input.docId) }).select('customerId').lean())?.customerId)
    || (input.serviceId && (await Service.findOne({ tenantId: ctx.tenantId, _id: assertId(input.serviceId) }).select('customerId').lean())?.customerId);
  const prep = await prepareCheck(ctx, { mode: input.mode || 'Cash', reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, partyId: payer });
  const { proofFileIds: _proof, ...fields } = input;
  const session = await mongoose.startSession();
  let payment;
  try {
    await session.withTransaction(async () => {
      let customerId = input.customerId ? assertId(input.customerId) : null;
      let doc = null, svc = null;
      if (input.docId) {
        doc = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(input.docId) }).session(session);
        if (!doc) throw ApiError.badRequest('Invoice not found');
        if (doc.type !== 'invoice') throw ApiError.badRequest('Payments can only be recorded against invoices');
        if (doc.status === 'Cancelled') throw ApiError.badRequest('This invoice is cancelled');
        if (doc.status === 'Draft') throw ApiError.badRequest('Issue this draft invoice before recording a payment');
        const balance = doc.totals.grandTotal - doc.amountPaid - (doc.amountCredited || 0);
        if (input.amount > balance) throw ApiError.badRequest(`Amount exceeds the balance of ₹${(Math.max(0, balance) / 100).toLocaleString('en-IN')}`);
        customerId = doc.customerId;
      }
      if (input.serviceId) {
        svc = await Service.findOne({ tenantId: ctx.tenantId, _id: assertId(input.serviceId) }).session(session);
        if (!svc) throw ApiError.badRequest('Service ticket not found');
        if (!doc) {
          const due = (svc.charges || 0) - (svc.discount || 0) - (svc.paid || 0);
          if (input.amount > due) throw ApiError.badRequest(`Amount exceeds the amount due of ₹${(due / 100).toLocaleString('en-IN')}`);
        }
        customerId = customerId || svc.customerId;
      }
      if (!customerId) throw ApiError.badRequest('Customer is required');
      const cust = await Customer.findOne({ tenantId: ctx.tenantId, _id: customerId }).session(session);
      if (!cust) throw ApiError.badRequest('Customer not found');
      const account = await resolveAccount(ctx, input, session);
      [payment] = await Payment.create([{ ...fields, tenantId: ctx.tenantId, customerId, docId: doc?._id, serviceId: svc?._id, receivedBy: ctx.userId, accountId: account?._id || null }], { session });
      if (doc) { doc.amountPaid += input.amount; doc.status = invoiceStatus(doc); await doc.save({ session }); }
      if (svc) { svc.paid += input.amount; await svc.save({ session }); }
      await saveCheck(ctx, prep, { kind: 'receipt', paymentIds: [payment._id], customerId, partyName: cust.name, amount: input.amount, paidAt: payment.receivedAt, note: input.note, docIds: doc ? [doc._id] : [] }, session);
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'payment.create', { entity: 'Payment', entityId: payment._id, summary: `Received ₹${(payment.amount / 100).toLocaleString('en-IN')} (${payment.mode})` });
  emitEvent('payment.recorded', ctx, { paymentId: String(payment._id), docId: payment.docId ? String(payment.docId) : null, customerId: String(payment.customerId), amount: payment.amount });
  // A distributor's or dealer's payment also shows in their partner portal.
  if (!input.serviceId) await tellCustomerOfPayment(ctx, payment.customerId, payment.amount, input.docId ? (await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: payment.docId }).select('number').lean())?.number : null);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return payment;
}

/** Takes one receipt off its invoice and ticket and deletes it, inside the caller's transaction. */
export async function undoReceipt(ctx, p, session) {
  if (p.docId) {
    const doc = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: p.docId }).session(session);
    if (doc) { doc.amountPaid = Math.max(0, doc.amountPaid - p.amount); if (!['Cancelled', 'Draft'].includes(doc.status)) doc.status = invoiceStatus(doc); await doc.save({ session }); }
  }
  if (p.serviceId) {
    const s = await Service.findOne({ tenantId: ctx.tenantId, _id: p.serviceId }).session(session);
    if (s) { s.paid = Math.max(0, s.paid - p.amount); await s.save({ session }); }
  }
  p.deletedAt = new Date(); p.deletedBy = ctx.userId;
  await p.save({ session });
}

export async function removePayment(ctx, id) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const p = await Payment.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).session(session);
      if (!p) throw ApiError.notFound('Payment not found');
      await undoReceipt(ctx, p, session);
      await paymentsRemoved(ctx, 'receipt', [p._id], session);
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'payment.delete', { entity: 'Payment', entityId: assertId(id), summary: 'Deleted a payment' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
}

export async function listPayments(ctx, q) {
  // While one branch is viewed: the payments of its invoices, tickets and customers.
  const f = { tenantId: ctx.tenantId, ...(await paymentBranchFilter(ctx)) };
  if (q.from || q.to) f.receivedAt = { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lt: new Date(q.to) } : {}) };
  if (q.mode) f.mode = q.mode;
  if (q.accountId) f.accountId = q.accountId === 'none' ? null : assertId(q.accountId);
  if (q.customerId) f.customerId = assertId(q.customerId);
  const paging = parsePaging(q);
  const [data, total, sum] = await Promise.all([
    Payment.find(f).sort({ receivedAt: -1 }).skip(paging.skip).limit(paging.limit).populate([{ path: 'customerId', select: 'name phone' }, { path: 'docId', select: 'number' }, { path: 'serviceId', select: 'ticketNo' }, { path: 'receivedBy', select: 'name' }, { path: 'accountId', select: 'name kind' }]),
    Payment.countDocuments(f),
    Payment.aggregate([{ $match: { ...f, deletedAt: null } }, { $group: { _id: '$mode', total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
  ]);
  // The money is listed for the branch; its ticket opens only for those whose own scope holds it.
  const opens = await openableIds(ctx, 'service', data.map((p) => p.serviceId?._id));
  for (const p of data) if (p.serviceId?._id && !opens.has(String(p.serviceId._id))) p.serviceId.set('open', false, { strict: false });
  return { data, meta: { ...pageMeta(total, paging), byMode: sum } };
}

export async function exportDocsCsv(ctx, q) {
  const all = await BillingDoc.find(docFilter(ctx, q)).sort({ date: 1, seq: 1 }).limit(50000).select('-items');
  await audit(ctx, 'billing.export', { entity: 'BillingDoc', summary: `Exported ${all.length} documents` });
  const r = (v) => ((v || 0) / 100).toFixed(2);
  return toCsv(all, [
    { label: 'Number', get: (d) => d.number }, { label: 'Type', get: (d) => d.type }, { label: 'Date', get: (d) => d.date?.toISOString().slice(0, 10) },
    { label: 'Customer', get: (d) => d.customerSnapshot?.name }, { label: 'GSTIN', get: (d) => d.customerSnapshot?.gstin }, { label: 'Status', get: (d) => d.status },
    { label: 'Taxable', get: (d) => r(d.totals?.taxable) }, { label: 'CGST', get: (d) => r(d.totals?.cgst) }, { label: 'SGST', get: (d) => r(d.totals?.sgst) },
    { label: 'IGST', get: (d) => r(d.totals?.igst) }, { label: 'Total', get: (d) => r(d.totals?.grandTotal) }, { label: 'Paid', get: (d) => r(d.amountPaid) },
    { label: 'Credited', get: (d) => r(d.amountCredited) },
  ]);
}
