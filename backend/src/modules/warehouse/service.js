import mongoose from 'mongoose';
import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { getSetting, setSetting, hasSecret, setSecret } from '../../services/settings.service.js';
import { KEY, parseUri, describe, openClient, forget, withInventory, serverAddress } from './connection.js';

/**
 * Reads of the inventory software's database (see connection.js: read only). Field names are the
 * inventory software's own. Money there is in rupees; it leaves here in paise, like the rest of the API.
 *
 *  - Overall stock: each product's "Available Stock" (products.reorderLevel, what the inventory
 *    software shows on its product cards and its Stock Details page), added up by sub-category
 *    (the category when a product has none).
 *  - A warehouse account's stock: what its account received (storeinwards by userId; a warehouse
 *    without an account user: by store name) and sold on (stockoutwards), by sub-category.
 *  - Dispatches: one record per invoice line; value = quantity × price, a line with no quantity
 *    counting once (as the inventory software's own total does).
 *
 * Stock groups filed under a general name (a "camera" category, "None", nothing) instead of an exact
 * sub-category are marked `general`: the inventory software's Stock Details page leaves them out, and
 * the Inventory page shows them in a row of their own.
 */

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const contains = (q) => new RegExp(esc(String(q).trim()), 'i');
/** A field as trimmed text ('' when missing or not text-like). */
const text = (f) => ({ $trim: { input: { $convert: { input: f, to: 'string', onError: '', onNull: '' } } } });
/** A field as a number (0 when missing or not a number). */
const num = (f) => ({ $convert: { input: f, to: 'double', onError: 0, onNull: 0 } });
/** Sub-category, else category, in capitals: how the inventory software groups its stock. */
const groupOf = {
  $let: {
    vars: { s: text('$subCategory'), c: text('$category') },
    in: { $toUpper: { $cond: [{ $gt: [{ $strLenCP: '$$s' }, 0] }, '$$s', { $cond: [{ $gt: [{ $strLenCP: '$$c' }, 0] }, '$$c', 'OTHER'] }] } },
  },
};
/** In stock / low / out, from the product's stock status (or its stock when the status is blank). */
const stateOf = {
  $let: {
    vars: { s: { $toLower: text('$stockStatus') } },
    in: {
      $switch: {
        branches: [
          { case: { $regexMatch: { input: '$$s', regex: 'out' } }, then: 'out' },
          { case: { $regexMatch: { input: '$$s', regex: 'low' } }, then: 'low' },
          { case: { $regexMatch: { input: '$$s', regex: 'in' } }, then: 'in' },
        ],
        default: { $cond: [{ $gt: [num('$reorderLevel'), 0] }, 'in', 'out'] },
      },
    },
  },
};
/** A dispatch line's value: price × quantity, a line with no quantity counting once. */
const lineValue = { $multiply: [num('$price'), { $cond: [{ $gt: [num('$quantity'), 0] }, num('$quantity'), 1] }] };
const lineRupees = (d) => (Number(d.price) || 0) * (Number(d.quantity) > 0 ? Number(d.quantity) : 1);
/** A stock group with no exact sub-category (see the note at the top). */
const isGeneral = (name) => !name || /CAMERA/.test(name) || ['OTHER', 'NONE', 'NA', 'N/A', '-'].includes(name);
const paise = (rupees) => Math.round((Number(rupees) || 0) * 100);
const str = (v) => (v == null ? '' : String(v).trim());
const sameText = (a, b) => str(a).toLowerCase() === str(b).toLowerCase();
/** Start of a YYYY-MM-DD day in India, plus `days`. */
const dayStart = (ymd, days = 0) => new Date(new Date(`${ymd}T00:00:00+05:30`).getTime() + days * 86_400_000);
const dateRange = (from, to) => (from || to ? { ...(from && { $gte: dayStart(from) }), ...(to && { $lt: dayStart(to, 1) }) } : null);
const validDate = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const oid = (s) => (mongoose.Types.ObjectId.isValid(s) && String(s).length === 24 ? new mongoose.mongo.ObjectId(String(s)) : null);
const total = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
/** A quantity this large is a typing slip in the inventory software; it is shown but kept out of totals. */
export const ODD_QUANTITY = 1_000_000;

// ---------------------------------------------------------------- connection

/**
 * Whether the inventory software is connected; details only for those who see the Inventory page.
 * `server`: through the address in the server's settings (nothing of the company's own saved; the
 * demo's sample does not count, see addressOf in connection.js).
 */
export async function status(ctx) {
  const saved = await hasSecret(ctx, KEY);
  const s = saved ? await getSetting(ctx, KEY) : null;
  const server = !saved || s.demo ? serverAddress(ctx) : null;
  if (!saved && !server) return { connected: false };
  if (!can(ctx, 'warehouse.view')) return { connected: true };
  if (server) return { connected: true, demo: false, server: true, ...describe(server), savedAt: null, savedBy: null };
  return { connected: true, demo: Boolean(s.demo), server: false, host: s.host || null, database: s.database || null, user: s.user || null, savedAt: s.savedAt || null, savedBy: s.savedBy || null };
}

const countsOf = async (db) => {
  const names = ['products', 'warehouses', 'dispatches', 'warranties'];
  const n = await Promise.all(names.map((c) => db.collection(c).countDocuments({})));
  return Object.fromEntries(names.map((c, i) => [c, n[i]]));
};

/** Checks the address answers and holds the inventory software's data, then saves it (encrypted). */
export async function connect(ctx, { uri }) {
  const p = parseUri(uri);
  let opened;
  try {
    opened = await openClient({ uri: p.uri });
  } catch (e) {
    // While connecting, "did not answer" is about the address typed: a 400 for the form.
    throw e instanceof ApiError && e.status === 503 ? new ApiError(400, e.code, e.message) : e;
  }
  let counts;
  try {
    const names = await opened.db.collectionNames();
    const missing = ['products', 'warehouses'].filter((n) => !names.includes(n));
    if (missing.length) {
      throw new ApiError(400, 'INVENTORY_NOT_FOUND', `The database “${p.database}” has no ${missing.join(' or ')} list, so it is not the inventory software’s database. Check the name at the end of the address.`);
    }
    counts = await countsOf(opened.db);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(400, 'INVENTORY_UNREADABLE', 'Connected, but the inventory database could not be read. Give this database user the “read” role on it.');
  } finally {
    await opened.client?.close().catch(() => {});
  }
  await setSecret(ctx, KEY, { uri: p.uri });
  await setSetting(ctx, KEY, { ...describe(p), demo: false, savedAt: new Date(), savedBy: ctx.userName || null }, { merge: false });
  forget(ctx.tenantId);
  await audit(ctx, 'warehouse.connect', { entity: 'Setting', summary: `Connected the inventory software (database ${p.database} on ${p.host})` });
  return { ...(await status(ctx)), counts };
}

export async function disconnect(ctx) {
  const had = await hasSecret(ctx, KEY);
  await setSecret(ctx, KEY, null);
  await setSetting(ctx, KEY, {}, { merge: false });
  forget(ctx.tenantId);
  if (had) await audit(ctx, 'warehouse.disconnect', { entity: 'Setting', summary: 'Disconnected the inventory software' });
}

// ---------------------------------------------------------------- stock

/**
 * The inventory software's warehouses, each with its account: the user with the Warehouse role whose
 * warehouse it is, else the warehouse's contact person. Accounts first, then by name.
 */
async function accountsOf(db) {
  const [warehouses, users] = await Promise.all([
    db.collection('warehouses').find({}, { projection: { warehouse: 1, contactPerson: 1, city: 1, status: 1 } }).limit(500).toArray(),
    // Only these fields: never e-mail addresses or passwords.
    db.collection('users').find({ role: /^\s*warehouse\s*$/i }, { projection: { name: 1, warehouseName: 1, assignedLocation: 1 } }).limit(500).toArray(),
  ]);
  const used = new Set();
  const list = warehouses.map((w) => {
    const u = users.find((x) => sameText(x.warehouseName, w.warehouse));
    if (u) used.add(String(u._id));
    return {
      id: String(w._id),
      name: str(w.warehouse) || 'Warehouse',
      account: str(u?.name) || str(w.contactPerson) || null,
      place: str(u?.assignedLocation) || str(w.city) || null,
      active: w.status !== false,
      userId: u ? String(u._id) : null,
    };
  });
  for (const u of users) {
    if (used.has(String(u._id))) continue;
    list.push({ id: `user-${u._id}`, name: str(u.warehouseName) || str(u.name) || 'Warehouse', account: str(u.name) || null, place: str(u.assignedLocation) || null, active: true, userId: String(u._id) });
  }
  return list.sort((a, b) => Number(Boolean(b.userId)) - Number(Boolean(a.userId)) || a.name.localeCompare(b.name));
}

const publicAccount = ({ userId, ...a }) => ({ ...a, by: userId ? 'account' : 'store' });

/** Stock details: the whole company (account 'all') or one warehouse account. */
export function stock(ctx, { account = 'all' } = {}) {
  return withInventory(ctx, async (db) => {
    const accounts = await accountsOf(db);
    if (account === 'all') {
      const rows = await db
        .collection('products')
        .aggregate([{ $group: { _id: groupOf, stock: { $sum: num('$reorderLevel') }, products: { $sum: 1 } } }, { $sort: { stock: -1, _id: 1 } }])
        .toArray();
      const groups = rows.map((r) => ({ name: r._id, stock: r.stock, products: r.products, general: isGeneral(r._id) }));
      return { accounts: accounts.map(publicAccount), view: { id: 'all', groups, stock: total(groups, 'stock'), products: total(groups, 'products') } };
    }
    const a = accounts.find((x) => x.id === account);
    if (!a) throw ApiError.notFound('This warehouse account is not in the inventory software any more.');
    const match = a.userId ? { userId: { $in: [a.userId, oid(a.userId)].filter(Boolean) } } : { storeName: contains(a.name) };
    const byGroup = (c) => db.collection(c).aggregate([{ $match: match }, { $group: { _id: groupOf, qty: { $sum: num('$quantity') }, entries: { $sum: 1 } } }]).toArray();
    const [received, sold] = await Promise.all([byGroup('storeinwards'), byGroup('stockoutwards')]);
    const names = [...new Set([...received, ...sold].map((r) => r._id))];
    const groups = names
      .map((name) => {
        const r = received.find((x) => x._id === name)?.qty || 0;
        const s = sold.find((x) => x._id === name)?.qty || 0;
        return { name, received: r, sold: s, balance: r - s, general: isGeneral(name) };
      })
      .sort((x, y) => y.received - x.received || x.name.localeCompare(y.name));
    return {
      accounts: accounts.map(publicAccount),
      view: { id: a.id, groups, received: total(groups, 'received'), sold: total(groups, 'sold'), balance: total(groups, 'balance'), entries: total(received, 'entries') },
    };
  });
}

// ---------------------------------------------------------------- products

/** The products catalogue: category tiles (with in / low / out counts) and a page of product cards. */
export function products(ctx, { q, category, state, page = 1, limit = 24 } = {}) {
  return withInventory(ctx, async (db) => {
    const P = db.collection('products');
    const base = [{ $addFields: { _state: stateOf, _cat: text('$category') } }];
    const count = (s) => ({ $sum: { $cond: [{ $eq: ['$_state', s] }, 1, 0] } });
    const [tiles, order] = await Promise.all([
      P.aggregate([...base, { $group: { _id: '$_cat', total: { $sum: 1 }, inStock: count('in'), low: count('low'), out: count('out') } }]).toArray(),
      db.collection('categories').find({}, { projection: { name: 1, createdOn: 1 } }).sort({ createdOn: 1, _id: 1 }).limit(500).toArray(),
    ]);
    const rank = new Map(order.map((c, i) => [str(c.name).toLowerCase(), i]));
    const categories = tiles
      .map((t) => ({ name: t._id || '', total: t.total, inStock: t.inStock, low: t.low, out: t.out }))
      .sort((a, b) => (rank.get(a.name.toLowerCase()) ?? 1e6) - (rank.get(b.name.toLowerCase()) ?? 1e6) || b.total - a.total || a.name.localeCompare(b.name));
    const all = { total: total(categories, 'total'), inStock: total(categories, 'inStock'), low: total(categories, 'low'), out: total(categories, 'out') };

    const match = {};
    if (category !== undefined && category !== '') match._cat = category === '(none)' ? '' : category;
    if (state) match._state = state;
    if (q) {
      const r = contains(q);
      match.$or = [{ brand: r }, { model: r }, { category: r }, { subCategory: r }, { productDescriptions: r }];
    }
    const [res] = await P.aggregate([
      ...base,
      { $match: match },
      { $sort: { createdAt: -1, _id: -1 } },
      {
        $facet: {
          items: [
            { $skip: (page - 1) * limit },
            { $limit: limit },
            { $project: { brand: 1, model: 1, productDescriptions: 1, category: 1, subCategory: 1, warranty: 1, reorderLevel: 1, uom: 1, dealerPrice: 1, mrp: 1, isSpare: 1, isAccessory: 1, isDisposed: 1, _state: 1 } },
          ],
          total: [{ $count: 'n' }],
        },
      },
    ]).toArray();
    return {
      categories,
      all,
      items: res.items.map((p) => ({
        id: String(p._id),
        brand: str(p.brand),
        model: str(p.model),
        description: str(p.productDescriptions),
        category: str(p.category),
        subCategory: str(p.subCategory),
        warranty: warrantyText(p.warranty),
        stock: Number(p.reorderLevel) || 0,
        unit: /^[a-z]{2,10}$/i.test(str(p.uom)) ? str(p.uom).toUpperCase() : 'NOS',
        dealerPrice: paise(p.dealerPrice),
        mrp: paise(p.mrp),
        state: p._state,
        spare: Boolean(p.isSpare),
        accessory: Boolean(p.isAccessory),
        disposed: Boolean(p.isDisposed),
      })),
      total: res.total[0]?.n || 0,
      page,
      limit,
    };
  });
}

/**
 * A product's warranty as the inventory software stores it: a bare number. Small numbers are years
 * (1, 2, 3, 5); larger ones are months (24).
 */
export const productMonths = (n) => (Number(n) > 0 ? (Number(n) <= 10 ? Number(n) * 12 : Number(n)) : null);
function warrantyText(n) {
  const m = productMonths(n);
  if (!m) return null;
  return m % 12 === 0 ? `${m / 12} year${m === 12 ? '' : 's'}` : `${m} months`;
}

// ---------------------------------------------------------------- dispatches

const DISPATCH_SORT = {
  newest: { dispatchDate: -1, _id: -1 },
  oldest: { dispatchDate: 1, _id: 1 },
  value: { _value: -1, _id: -1 },
  units: { _qty: -1, _id: -1 },
};

function dispatchMatch({ q, customer, salesPerson, from, to }) {
  const m = {};
  if (q) {
    const r = contains(q);
    m.$or = [{ invoiceNumber: r }, { customerName: r }, { modelNo: r }, { barcodes: r }, { storeName: r }, { phoneNumber: r }];
  }
  if (customer) m.customerName = customer;
  if (salesPerson) m.salePerson = salesPerson;
  const range = dateRange(from, to);
  if (range) m.dispatchDate = range;
  return m;
}

const dispatchRow = (d) => ({
  id: String(d._id),
  invoiceNumber: str(d.invoiceNumber),
  customerName: str(d.customerName),
  customerAddress: str(d.customerAddress),
  phone: str(d.phoneNumber),
  email: str(d.mailId),
  gstNo: str(d.gstNo),
  storeName: str(d.storeName),
  model: str(d.modelNo),
  category: str(d.category),
  subCategory: str(d.subCategory),
  quantity: Number(d.quantity) || 0,
  price: paise(d.price),
  value: paise(lineRupees(d)),
  salesPerson: str(d.salePerson),
  barcodes: Array.isArray(d.barcodes) ? d.barcodes.map(str).filter(Boolean) : [],
  dispatchDate: validDate(d.dispatchDate),
  status: str(d.status),
});

/** Invoices & dispatches: totals for the filter, the filter's choices and a page of invoice lines. */
export function dispatches(ctx, { sort = 'newest', page = 1, limit = 25, ...filter } = {}) {
  return withInventory(ctx, async (db) => {
    const D = db.collection('dispatches');
    const [res] = await D.aggregate([
      { $match: dispatchMatch(filter) },
      { $addFields: { _qty: num('$quantity'), _value: lineValue } },
      {
        $facet: {
          kpi: [{ $group: { _id: null, invoices: { $sum: 1 }, value: { $sum: '$_value' }, units: { $sum: '$_qty' }, customers: { $addToSet: '$customerName' } } }],
          items: [{ $sort: DISPATCH_SORT[sort] || DISPATCH_SORT.newest }, { $skip: (page - 1) * limit }, { $limit: limit }],
        },
      },
    ]).toArray();
    const [customers, people] = await Promise.all([
      D.aggregate([{ $group: { _id: '$customerName', n: { $sum: 1 } } }, { $sort: { _id: 1 } }, { $limit: 3000 }]).toArray(),
      D.aggregate([{ $group: { _id: '$salePerson', n: { $sum: 1 } } }, { $sort: { _id: 1 } }, { $limit: 500 }]).toArray(),
    ]);
    const k = res.kpi[0];
    const options = (rows) => rows.filter((r) => str(r._id)).map((r) => ({ name: str(r._id), count: r.n }));
    return {
      totals: { invoices: k?.invoices || 0, value: paise(k?.value), units: k?.units || 0, customers: (k?.customers || []).filter((c) => str(c)).length },
      customers: options(customers),
      salesPeople: options(people),
      items: res.items.map(dispatchRow),
      total: k?.invoices || 0,
      page,
      limit,
    };
  });
}

const rupeesText = (p) => (p / 100).toFixed(2);
const ymdIst = (d) => (d ? new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10) : '');

/** Every dispatch line for the filter, for the CSV download (up to 20,000). */
export function dispatchesCsvRows(ctx, { sort = 'newest', ...filter } = {}) {
  return withInventory(ctx, async (db) => {
    const rows = await db
      .collection('dispatches')
      .aggregate([{ $match: dispatchMatch(filter) }, { $addFields: { _qty: num('$quantity'), _value: lineValue } }, { $sort: DISPATCH_SORT[sort] || DISPATCH_SORT.newest }, { $limit: 20_000 }])
      .toArray();
    return rows.map(dispatchRow);
  });
}

export const DISPATCH_CSV = [
  { label: 'Invoice', get: (r) => r.invoiceNumber },
  { label: 'Dispatch date', get: (r) => ymdIst(r.dispatchDate) },
  { label: 'Customer', get: (r) => r.customerName },
  { label: 'Address', get: (r) => r.customerAddress },
  { label: 'Phone', get: (r) => r.phone },
  { label: 'Email', get: (r) => r.email },
  { label: 'GSTIN', get: (r) => r.gstNo },
  { label: 'Store', get: (r) => r.storeName },
  { label: 'Model', get: (r) => r.model },
  { label: 'Category', get: (r) => r.category },
  { label: 'Sub-category', get: (r) => r.subCategory },
  { label: 'Quantity', get: (r) => r.quantity },
  { label: 'Price (Rs.)', get: (r) => rupeesText(r.price) },
  { label: 'Value (Rs.)', get: (r) => rupeesText(r.value) },
  { label: 'Sales person', get: (r) => r.salesPerson },
  { label: 'Barcodes', get: (r) => r.barcodes.join(' ') },
];

// ---------------------------------------------------------------- reports

/**
 * Inward: stock taken in at the warehouse (the inventory software's inward entries).
 * Outward: dispatches from the warehouse. Store sales: what warehouse accounts sold on to customers.
 * Dispatches and store sales carry no brand, so it comes from the product with the same model.
 */
export const REPORTS = {
  inward: { collection: 'inventories', at: '$createdAt', location: '$location', party: null, ref: null, model: { $ifNull: ['$modelNo', '$model'] }, brand: '$brand', price: '$dealerPrice', stock: '$currentStock', person: null },
  outward: { collection: 'dispatches', at: '$dispatchDate', location: '$storeName', party: '$customerName', ref: '$invoiceNumber', model: '$modelNo', brand: null, price: '$price', stock: null, person: '$salePerson', countsOnce: true },
  sales: { collection: 'stockoutwards', at: '$createdAt', location: '$storeName', party: '$customerName', ref: '$reference', model: '$modelNo', brand: null, price: '$price', stock: null, person: '$salePerson' },
};

function reportPipeline(kind, { from, to, brand, category }) {
  const R = REPORTS[kind];
  const lookup = R.brand
    ? []
    : [
        {
          $lookup: {
            from: 'products',
            let: { m: { $toUpper: text(R.model) } },
            pipeline: [{ $match: { $expr: { $eq: [{ $toUpper: text('$model') }, '$$m'] } } }, { $project: { brand: 1 } }, { $limit: 1 }],
            as: '_p',
          },
        },
      ];
  const match = {};
  const range = dateRange(from, to);
  if (range) match.at = range;
  if (brand) match.brand = brand;
  if (category) match.category = category;
  return [
    ...lookup,
    {
      $project: {
        at: R.at,
        location: text(R.location),
        party: R.party ? text(R.party) : '',
        ref: R.ref ? text(R.ref) : '',
        brand: R.brand ? text(R.brand) : text({ $arrayElemAt: ['$_p.brand', 0] }),
        model: text(R.model),
        category: text('$category'),
        subCategory: text('$subCategory'),
        quantity: num('$quantity'),
        stock: R.stock ? num(R.stock) : null,
        price: num(R.price),
        person: R.person ? text(R.person) : '',
      },
    },
    { $match: match },
    {
      $addFields: {
        // Dispatch lines with no quantity count once, as on the Invoices & Dispatches total.
        value: { $multiply: ['$price', R.countsOnce ? { $cond: [{ $gt: ['$quantity', 0] }, '$quantity', 1] } : '$quantity'] },
        odd: { $gt: ['$quantity', ODD_QUANTITY] },
      },
    },
  ];
}

const reportRow = (r) => ({
  id: String(r._id),
  at: validDate(r.at),
  location: r.location,
  party: r.party,
  ref: r.ref,
  brand: r.brand,
  model: r.model,
  category: r.category,
  subCategory: r.subCategory,
  quantity: r.quantity,
  stock: r.stock,
  price: paise(r.price),
  value: r.odd ? null : paise(r.value),
  person: r.person,
  odd: Boolean(r.odd),
});

/** A report: totals (odd quantities left out), the brand and category choices, and a page of rows. */
export function report(ctx, kind, { page = 1, limit = 25, ...filter } = {}) {
  return withInventory(ctx, async (db) => {
    const R = REPORTS[kind];
    const C = db.collection(R.collection);
    const [res] = await C.aggregate([
      ...reportPipeline(kind, filter),
      {
        $facet: {
          totals: [{ $group: { _id: '$odd', count: { $sum: 1 }, quantity: { $sum: '$quantity' }, value: { $sum: '$value' } } }],
          odd: [{ $match: { odd: true } }, { $sort: { at: -1 } }, { $limit: 20 }],
          items: [{ $sort: { at: -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
        },
      },
    ]).toArray();
    const fine = res.totals.find((t) => t._id === false) || {};
    const odd = res.totals.find((t) => t._id === true) || {};
    const clean = (list) => [...new Set(list.map(str).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const [brands, categories] = await Promise.all([
      (R.brand ? C : db.collection('products')).distinct('brand'),
      C.distinct('category'),
    ]);
    const count = (fine.count || 0) + (odd.count || 0);
    return {
      totals: { entries: count, quantity: fine.quantity || 0, value: paise(fine.value), left: odd.count || 0 },
      odd: res.odd.map(reportRow),
      brands: clean(brands),
      categories: clean(categories),
      items: res.items.map(reportRow),
      total: count,
      page,
      limit,
    };
  });
}

/** Every report row for the filter, for the CSV download (up to 20,000). */
export function reportCsvRows(ctx, kind, filter = {}) {
  return withInventory(ctx, async (db) => {
    const rows = await db.collection(REPORTS[kind].collection).aggregate([...reportPipeline(kind, filter), { $sort: { at: -1, _id: -1 } }, { $limit: 20_000 }]).toArray();
    return rows.map(reportRow);
  });
}

export const reportCsv = (kind) => [
  { label: 'Date', get: (r) => ymdIst(r.at) },
  { label: kind === 'inward' ? 'Location' : 'Store', get: (r) => r.location },
  ...(kind === 'inward' ? [] : [{ label: 'Customer', get: (r) => r.party }, { label: kind === 'outward' ? 'Invoice' : 'Reference', get: (r) => r.ref }]),
  { label: 'Brand', get: (r) => r.brand },
  { label: 'Model', get: (r) => r.model },
  { label: 'Category', get: (r) => r.category },
  { label: 'Sub-category', get: (r) => r.subCategory },
  { label: 'Quantity', get: (r) => r.quantity },
  ...(kind === 'inward' ? [{ label: 'Stock', get: (r) => r.stock }] : []),
  { label: 'Price (Rs.)', get: (r) => rupeesText(r.price) },
  { label: 'Value (Rs.)', get: (r) => (r.value == null ? '' : rupeesText(r.value)) },
  ...(kind === 'inward' ? [] : [{ label: 'Sales person', get: (r) => r.person }]),
  { label: 'Note', get: (r) => (r.odd ? 'Quantity looks wrong; left out of the totals' : '') },
];

// ---------------------------------------------------------------- one store's sales (Mango in Help)

/**
 * The warehouse account or store a few typed words name ("north", "south depot"): a warehouse whose
 * name is the words, else one whose name, account or place holds them; else a store name in the
 * store receipts, store sales or dispatches that holds them. Several equally good warehouses: none
 * (the caller lists them, so the person can pick one).
 */
async function findStore(db, words) {
  // Letters and digits only, so "north delhi" finds "North [Delhi]".
  const plain = (s) => str(s).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const w = plain(words);
  const parts = [...new Set(w.split(' ').filter((x) => x.length >= 3))];
  const accounts = await accountsOf(db);
  const named = (a) => plain(a.name);
  const about = (a) => [a.name, a.account, a.place].map(plain).join(' ');
  const levels = [
    accounts.filter((a) => named(a) === w),
    accounts.filter((a) => named(a).includes(w) || (named(a).length >= 4 && w.includes(named(a)))),
    accounts.filter((a) => [a.account, a.place].some((x) => x && plain(x).includes(w))),
    // Every word somewhere in its name, account or place; then any one word in its name.
    parts.length ? accounts.filter((a) => parts.every((p) => about(a).includes(p))) : [],
    accounts.filter((a) => parts.some((p) => named(a).split(' ').some((n) => n.startsWith(p)))),
  ];
  for (const list of levels) {
    const byId = [...new Map(list.map((a) => [a.id, a])).values()];
    if (byId.length === 1) return { account: byId[0] };
    if (byId.length > 1) return { choices: byId.map((a) => a.name) };
  }
  // A store name in the store receipts, store sales or dispatches: the whole words, else any one.
  for (const q of [w, ...parts]) {
    if (!q) continue;
    const r = contains(q);
    const names = await Promise.all(['stockoutwards', 'storeinwards', 'dispatches'].map((c) => db.collection(c).aggregate([{ $match: { storeName: r } }, { $group: { _id: text('$storeName'), n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 1 }]).toArray()));
    const hit = names.flat().sort((a, b) => b.n - a.n)[0];
    if (hit) return { store: hit._id };
  }
  return { choices: [], known: accounts.map((a) => a.name) };
}

/** Totals, the products that sold most and the sales people, for a list of sales (store sales or dispatches). */
async function salesOf(C, at, match, range, value) {
  const [res] = await C.aggregate([
    { $match: { ...match, ...(range && { [at]: range }) } },
    { $addFields: { _q: num('$quantity'), _ok: { $lte: [num('$quantity'), ODD_QUANTITY] } } },
    { $addFields: { _v: value } },
    {
      $facet: {
        totals: [{ $group: { _id: null, entries: { $sum: 1 }, units: { $sum: { $cond: ['$_ok', '$_q', 0] } }, value: { $sum: { $cond: ['$_ok', '$_v', 0] } } } }],
        top: [
          { $match: { _ok: true } },
          { $group: { _id: { $toUpper: text('$modelNo') }, model: { $first: text('$modelNo') }, subCategory: { $first: text('$subCategory') }, category: { $first: text('$category') }, units: { $sum: '$_q' }, value: { $sum: '$_v' }, entries: { $sum: 1 } } },
          { $match: { _id: { $ne: '' } } },
          { $sort: { units: -1, value: -1, _id: 1 } },
          { $limit: 5 },
        ],
        people: [
          { $match: { _ok: true } },
          { $group: { _id: { $toUpper: text('$salePerson') }, name: { $first: text('$salePerson') }, units: { $sum: '$_q' }, value: { $sum: '$_v' } } },
          { $match: { _id: { $ne: '' } } },
          { $sort: { value: -1, units: -1, _id: 1 } },
          { $limit: 3 },
        ],
      },
    },
  ]).toArray();
  const t = res.totals[0] || {};
  return {
    totals: { entries: t.entries || 0, units: t.units || 0, value: paise(t.value) },
    top: res.top.map((p) => ({ model: p.model, subCategory: p.subCategory, category: p.category, units: p.units, value: paise(p.value), entries: p.entries })),
    people: res.people.map((p) => ({ name: p.name, units: p.units, value: paise(p.value) })),
  };
}

const dayOf = async (C, at, match, dir) => validDate((await C.find(match, { projection: { [at]: 1 } }).sort({ [at]: dir }).limit(1).toArray())[0]?.[at]);

/**
 * One store's sales for a period, or the whole company's when no store is named: for a store, what it
 * sold on (store sales, like its account on Stock details), what it received and what was dispatched
 * to it; for the company, its dispatches. `top`: the products that sold most (moving fastest); with
 * none in the period, the best sellers of all its sales instead (`topAllTime`).
 */
export function storeSales(ctx, { store, from, to } = {}) {
  return withInventory(ctx, async (db) => {
    const range = dateRange(from, to);
    let found = null;
    if (str(store)) {
      found = await findStore(db, store);
      if (!found.account && !found.store) return { found: false, store: str(store), choices: found.choices, known: found.known || [] };
    }
    const a = found?.account;
    const name = a ? a.name : found?.store;
    const C = db.collection(name ? 'stockoutwards' : 'dispatches');
    const field = name ? 'createdAt' : 'dispatchDate';
    const match = !name ? {} : a?.userId ? { userId: { $in: [a.userId, oid(a.userId)].filter(Boolean) } } : { storeName: contains(name) };
    const value = name ? { $multiply: [num('$price'), '$_q'] } : lineValue;
    const [sales, last, first, received, dispatched] = await Promise.all([
      salesOf(C, field, match, range, value),
      dayOf(C, field, match, -1),
      dayOf(C, field, match, 1),
      name ? salesOf(db.collection('storeinwards'), 'createdAt', match, range, { $multiply: [num('$dealerPrice'), '$_q'] }) : null,
      name ? salesOf(db.collection('dispatches'), 'dispatchDate', { storeName: contains(name) }, range, lineValue) : null,
    ]);
    let { top } = sales;
    const topAllTime = !top.length && Boolean(range);
    if (topAllTime) top = (await salesOf(C, field, match, null, value)).top;
    const models = top.map((p) => p.model).filter(Boolean);
    // Brand, and the group when the sale itself has none, from the product list.
    const products = models.length
      ? await db.collection('products').find({ $or: models.map((m) => ({ model: new RegExp(`^\\s*${esc(m)}\\s*$`, 'i') })) }, { projection: { model: 1, brand: 1, category: 1, subCategory: 1 } }).toArray()
      : [];
    const productOf = (m) => products.find((b) => sameText(b.model, m));
    return {
      found: true,
      basis: name ? 'store' : 'company',
      store: a ? { name: a.name, account: a.account, place: a.place, id: a.id } : name ? { name, account: null, place: null, id: null } : null,
      from: from || null,
      to: to || null,
      sales: sales.totals,
      people: sales.people,
      top: top.map((p) => {
        const q = productOf(p.model);
        return { ...p, brand: str(q?.brand) || null, subCategory: p.subCategory || str(q?.subCategory), category: p.category || str(q?.category) };
      }),
      topAllTime,
      first,
      last,
      ...(name ? { received: { entries: received.totals.entries, units: received.totals.units }, dispatched: dispatched.totals } : {}),
    };
  });
}

// ---------------------------------------------------------------- warranty

const unitMonths = (n, unit) => {
  const v = Number(n);
  if (!(v > 0)) return null;
  const u = str(unit).toLowerCase();
  if (u.startsWith('year')) return v * 12;
  if (u.startsWith('day')) return Math.max(1, Math.round(v / 30));
  return v;
};
const addMonths = (d, m) => {
  const x = new Date(d);
  x.setMonth(x.getMonth() + m);
  return x;
};
const short = (s, n = 160) => (str(s).length > n ? `${str(s).slice(0, n - 1)}…` : str(s));

/**
 * Warranty of one unit, by serial number or barcode (a QR code's text, "serial,model,…", works too).
 * Looked up in the inventory software's serial records, its dispatches, store receipts and store
 * sales, and its service, service-request and RMA records.
 *
 * The warranty runs from the sale to the customer when one is recorded, otherwise from the dispatch
 * date; its length is the serial record's customer warranty, else the product's warranty.
 * Phone numbers, addresses and prices are only for those who see the Inventory page.
 */
export function warranty(ctx, code) {
  const serial = str(String(code || '').split(',')[0]);
  if (serial.length < 3) throw ApiError.badRequest('Type at least 3 characters of the serial number or barcode.');
  const full = can(ctx, 'warehouse.view');
  return withInventory(ctx, async (db) => {
    const exact = new RegExp(`^${esc(serial)}(\\s*,.*)?$`, 'i');
    const [records, sent, received, sold] = await Promise.all([
      db.collection('warranties').find({ $or: [{ serialNumber: exact }, { barcode: exact }] }).sort({ updatedAt: -1 }).limit(1).toArray(),
      db.collection('dispatches').find({ barcodes: exact }, { projection: { barcodes: 0 } }).sort({ dispatchDate: -1 }).limit(5).toArray(),
      db.collection('storeinwards').find({ scannedBarcode: exact }, { projection: { scannedBarcode: 0 } }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection('stockoutwards').find({ scannedList: exact }, { projection: { scannedList: 0, scannedCodes: 0 } }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);
    const rec = records[0];
    if (!rec && !sent.length && !received.length && !sold.length) return { code: serial, found: false };

    const model = str(rec?.modelNo) || str(sent[0]?.modelNo) || str(sold[0]?.modelNo) || str(received[0]?.modelNo) || str(received[0]?.model);
    const [product, services, requests, rmas] = await Promise.all([
      model ? db.collection('products').findOne({ model: new RegExp(`^\\s*${esc(model)}\\s*$`, 'i') }, { projection: { brand: 1, model: 1, productDescriptions: 1, category: 1, subCategory: 1, warranty: 1 } }) : null,
      db.collection('services').find({ serialNo: exact }, { projection: { serviceId: 1, status: 1, warrantyStatus: 1, receivedDate: 1, problemDescription: 1, storeName: 1 } }).sort({ receivedDate: -1 }).limit(10).toArray(),
      db.collection('servicerequests').find({ serialNumber: exact }, { projection: { ticketNo: 1, currentStatus: 1, createdAt: 1, 'complaint.description': 1, 'warranty.status': 1, storeName: 1 } }).sort({ createdAt: -1 }).limit(10).toArray(),
      db.collection('rmas').find({ serialNumber: exact }, { projection: { rmaNo: 1, currentStatus: 1, warrantyStatus: 1, receivedAt: 1, createdAt: 1, 'diagnosis.observedFault': 1 } }).sort({ createdAt: -1 }).limit(10).toArray(),
    ]);

    const disp = sent[0] || null;
    const sale = sold[0] || null;
    const months = unitMonths(rec?.customerWarranty?.period, rec?.customerWarranty?.periodUnit) ?? unitMonths(rec?.warrantyPeriod, rec?.warrantyUnit) ?? productMonths(product?.warranty);
    let start = null;
    let from = null;
    const pick = (d, how) => {
      if (start || !validDate(d)) return;
      start = validDate(d);
      from = how;
    };
    pick(rec?.customerWarranty?.startDate, 'record');
    pick(rec?.warrantyStartDate, 'record');
    if (rec?.sale?.sold) pick(rec.sale.date, 'sale');
    pick(sale?.createdAt, 'sale');
    pick(disp?.dispatchDate, 'dispatch');
    pick(rec?.dispatch?.date, 'dispatch');
    const end = validDate(rec?.customerWarranty?.endDate) || validDate(rec?.warrantyEndDate) || (start && months ? addMonths(start, months) : null);
    const replaced = /replaced/i.test(str(rec?.status)) || str(rec?.currentStatus).toUpperCase() === 'REPLACED';
    const now = new Date();
    const state = replaced ? 'replaced' : !start ? 'not_started' : !end ? 'unknown' : end >= now ? 'active' : 'expired';

    const events = [];
    const add = (at, kind, title, detail) => validDate(at) && events.push({ at: validDate(at), kind, title, detail: detail || null });
    if (rec) add(rec.createdAt, 'inward', 'Taken into stock at the warehouse', [str(rec.inward?.location), str(rec.inward?.invoiceNo) && `inward invoice ${str(rec.inward.invoiceNo)}`].filter(Boolean).join(' · '));
    for (const d of sent) add(d.dispatchDate, 'dispatch', `Dispatched on invoice ${str(d.invoiceNumber) || '—'}`, [str(d.customerName), str(d.storeName), str(d.salePerson) && `by ${str(d.salePerson)}`].filter(Boolean).join(' · '));
    if (!sent.length && rec?.dispatch?.date) add(rec.dispatch.date, 'dispatch', `Dispatched${str(rec.dispatch.dispatchNo) ? ` on ${str(rec.dispatch.dispatchNo)}` : ''}`, [str(rec.dispatch.destinationStore), str(rec.dispatch.salesPerson) && `by ${str(rec.dispatch.salesPerson)}`].filter(Boolean).join(' · '));
    for (const r of received) add(r.createdAt, 'store', `Received at ${str(r.storeName) || 'the store'}`, str(r.invoiceNumber) && `invoice ${str(r.invoiceNumber)}`);
    for (const s of sold) add(s.createdAt, 'sale', `Sold by ${str(s.storeName) || 'the store'}`, [str(s.customerName), str(s.salePerson) && `by ${str(s.salePerson)}`].filter(Boolean).join(' · '));
    if (rec?.sale?.sold && !sold.length) add(rec.sale.date, 'sale', 'Sold to the customer', [str(rec.sale.customerName), str(rec.sale.invoiceNo) && `invoice ${str(rec.sale.invoiceNo)}`].filter(Boolean).join(' · '));
    if (rec?.replacement?.rmaNumber || rec?.replacement?.isReplacement) {
      const rp = rec.replacement;
      add(rec.updatedAt, 'replacement', rp.isReplacement ? `Given as a replacement${str(rp.replacesSerialNumber) ? ` for ${str(rp.replacesSerialNumber)}` : ''}` : `Replaced${str(rp.replacedBySerialNumber) ? ` by ${str(rp.replacedBySerialNumber)}` : ''}`, str(rp.rmaNumber) && `RMA ${str(rp.rmaNumber)}`);
    }
    for (const s of services) add(s.receivedDate, 'service', `Service ${str(s.serviceId)}: ${str(s.status).toLowerCase().replace(/_/g, ' ') || 'open'}`, [short(s.problemDescription), str(s.warrantyStatus) && `warranty: ${str(s.warrantyStatus).toLowerCase().replace(/_/g, ' ')}`].filter(Boolean).join(' · '));
    for (const r of requests) add(r.createdAt, 'service', `Service request ${str(r.ticketNo)}: ${str(r.currentStatus).toLowerCase().replace(/_/g, ' ') || 'open'}`, short(r.complaint?.description));
    for (const r of rmas) add(r.receivedAt || r.createdAt, 'rma', `RMA ${str(r.rmaNo)}: ${str(r.currentStatus).toLowerCase().replace(/_/g, ' ') || 'open'}`, short(r.diagnosis?.observedFault));
    events.sort((a, b) => a.at - b.at);

    const customer = str(sale?.customerName) || str(rec?.sale?.customerName) || str(disp?.customerName) || null;
    return {
      code: serial,
      found: true,
      product: {
        model: str(product?.model) || model || null,
        brand: str(product?.brand) || str(rec?.brand) || null,
        description: str(product?.productDescriptions) || str(rec?.productName) || null,
        category: str(product?.category) || str(rec?.category) || str(disp?.category) || null,
        subCategory: str(product?.subCategory) || str(rec?.subCategory) || str(disp?.subCategory) || null,
      },
      warranty: { state, months, start, end, from, daysLeft: state === 'active' ? Math.ceil((end - now) / 86_400_000) : null },
      unit: rec ? { status: str(rec.currentStatus) || null, location: str(rec.currentLocation) || null } : null,
      customer: customer ? { name: customer, ...(full && sale ? { phone: str(sale.customerMobile) || null, address: str(sale.customerAddress) || null } : full && disp ? { phone: str(disp.phoneNumber) || null, address: str(disp.customerAddress) || null } : {}) } : null,
      dispatch: disp ? { invoice: str(disp.invoiceNumber) || null, date: validDate(disp.dispatchDate), customer: str(disp.customerName) || null, store: str(disp.storeName) || null, ...(full ? { price: paise(disp.price) } : {}) } : null,
      sale: sale ? { date: validDate(sale.createdAt), store: str(sale.storeName) || null, customer: str(sale.customerName) || null } : null,
      events,
    };
  });
}
