import mongoose from 'mongoose';
import { Product, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex, parsePaging } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { Branch } from '../branches/index.js';
import { SerialUnit, StockBalance, TradeTransfer } from '../partners/model.js';
import { Warehouse, WarehouseStock, StoreMove, StoreTransfer, StockAudit } from './model.js';
import { ensureMain, elsewhere, mainQty } from './split.js';

/**
 * Warehouses (docs/CHANNEL_NETWORK_PLAN.md H3; the brief's 5.1 and 5.5): the list with each one's
 * stock and value, one warehouse's stock, bins and history, and the inventory overview by status.
 * A person held to a branch sees that branch's warehouses only.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
export const visible = (ctx) => (ctx.branchLocked ? { branchId: ctx.homeBranchId } : {});
/** SerialUnit.warehouseId of a warehouse: null for the main one. */
export const unitPlace = (w) => (w.main ? null : w._id);
/** The company's units that are in its stock (in a warehouse, sellable or returned to it). */
export const IN_STOCK = ['in_stock', 'returned'];

export async function warehouseOf(ctx, id, { active = false } = {}) {
  await ensureMain(ctx.tenantId, ctx.userName);
  const w = await Warehouse.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...visible(ctx) });
  if (!w) throw ApiError.notFound('Warehouse not found');
  if (active && w.status !== 'active') throw ApiError.conflict(`${w.name} is inactive`);
  return w;
}

/** Every stocked product's split over the warehouses (in scope). */
export async function stockSplit(ctx, { brand, category, q, productIds } = {}) {
  const f = { tenantId: ctx.tenantId, trackStock: true };
  if (brand) f.brand = { $regex: `^${escapeRegex(brand)}$`, $options: 'i' };
  if (category) f.category = { $regex: `^${escapeRegex(category)}$`, $options: 'i' };
  if (q) f.$or = [{ name: { $regex: escapeRegex(q), $options: 'i' } }, { sku: { $regex: escapeRegex(q), $options: 'i' } }, { brand: { $regex: escapeRegex(q), $options: 'i' } }];
  if (productIds) f._id = { $in: productIds.map(oid) };
  const products = await Product.find(f).select('name sku brand category unit stock purchasePrice active').sort({ name: 1 }).limit(5000).lean();
  const e = await elsewhere(ctx.tenantId, products.length < 500 ? products.map((p) => p._id) : null);
  return products.map((p) => {
    const x = e.get(String(p._id));
    return {
      product: p,
      main: mainQty(p.stock, x),
      byWarehouse: x?.byWarehouse || new Map(),
      transit: x?.transit || 0,
      missing: x?.missing || 0,
    };
  });
}
const qtyIn = (row, w) => (w.main ? row.main : row.byWarehouse.get(String(w._id)) || 0);

const refOf = (r) => (r ? { id: String(r._id), name: r.name } : null);
async function names(ctx, list) {
  const [branches, people] = await Promise.all([
    Branch.find({ tenantId: ctx.tenantId, _id: { $in: list.map((w) => w.branchId).filter(Boolean) } }).select('name').lean(),
    User.find({ tenantId: ctx.tenantId, _id: { $in: list.map((w) => w.managerId).filter(Boolean) } }).select('name').setOptions({ withDeleted: true }).lean(),
  ]);
  return { branch: new Map(branches.map((b) => [String(b._id), b])), person: new Map(people.map((u) => [String(u._id), u])) };
}
const brief = (w, n) => ({
  id: String(w._id), name: w.name, code: w.code, main: w.main, status: w.status,
  address: w.address || '', city: w.city || '', pincode: w.pincode || '',
  branch: refOf(n.branch.get(String(w.branchId))), manager: w.managerId ? { id: String(w.managerId), name: n.person.get(String(w.managerId))?.name || w.managerName || '' } : null,
  capacity: w.capacity || 0, bins: (w.bins || []).map((b) => ({ code: b.code, rack: b.rack || '', shelf: b.shelf || '', bin: b.bin || '', note: b.note || '' })), note: w.note || '',
});

export async function listWarehouses(ctx) {
  await ensureMain(ctx.tenantId, ctx.userName);
  const list = await Warehouse.find({ tenantId: ctx.tenantId, ...visible(ctx) }).sort({ main: -1, name: 1 }).lean();
  const [n, split, open, audits, units] = await Promise.all([
    names(ctx, list),
    stockSplit(ctx),
    StoreTransfer.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), state: { $in: ['requested', 'dispatched', 'short'] } } },
      { $project: { ids: ['$fromId', '$toId'] } }, { $unwind: '$ids' }, { $group: { _id: '$ids', n: { $sum: 1 } } },
    ]),
    StockAudit.aggregate([{ $match: { tenantId: oid(ctx.tenantId) } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$warehouseId', number: { $first: '$number' }, state: { $first: '$state' }, at: { $first: '$createdAt' } } }]),
    SerialUnit.aggregate([{ $match: { tenantId: oid(ctx.tenantId), ownerId: null, status: { $in: IN_STOCK } } }, { $group: { _id: '$warehouseId', n: { $sum: 1 } } }]),
  ]);
  const openBy = new Map(open.map((o) => [String(o._id), o.n]));
  const auditBy = new Map(audits.map((a) => [String(a._id), a]));
  const unitsBy = new Map(units.map((u) => [String(u._id), u.n]));
  const mainId = String(list.find((w) => w.main)?._id || '');
  const items = list.map((w) => {
    let qty = 0; let value = 0; let products = 0;
    for (const r of split) {
      const x = qtyIn(r, w);
      if (!x) continue;
      qty += x; value += x * (r.product.purchasePrice || 0); products += 1;
    }
    const a = auditBy.get(String(w._id));
    return {
      ...brief(w, n), qty, value, products,
      serials: unitsBy.get(String(w._id) === mainId ? 'null' : String(w._id)) || 0,
      utilisation: w.capacity ? Math.round((qty / w.capacity) * 1000) / 10 : null,
      openTransfers: openBy.get(String(w._id)) || 0,
      lastAudit: a ? { number: a.number, state: a.state, at: a.at } : null,
    };
  });
  const transit = split.reduce((a, r) => a + r.transit, 0);
  const missing = split.reduce((a, r) => a + r.missing, 0);
  return { items, transit, missing };
}

/** One warehouse: its stock by product (with bins and serial counts) and its last moves. */
export async function getWarehouse(ctx, id, q = {}) {
  const w = await warehouseOf(ctx, id);
  const [n, split, places, units, moves] = await Promise.all([
    names(ctx, [w]),
    stockSplit(ctx, { brand: q.brand, category: q.category, q: q.q }),
    WarehouseStock.find({ tenantId: ctx.tenantId, warehouseId: w._id }).select('productId bin').lean(),
    SerialUnit.aggregate([{ $match: { tenantId: oid(ctx.tenantId), ownerId: null, status: { $in: IN_STOCK }, warehouseId: unitPlace(w) } }, { $group: { _id: '$productId', n: { $sum: 1 }, bins: { $addToSet: '$bin' } } }]),
    StoreMove.find({ tenantId: ctx.tenantId, warehouseId: w._id }).sort({ at: -1 }).limit(50).lean(),
  ]);
  const bin = new Map(places.map((p) => [String(p.productId), p.bin || '']));
  const unitBy = new Map(units.map((u) => [String(u._id), u]));
  const stock = split.map((r) => ({ r, qty: qtyIn(r, w) })).filter((x) => x.qty !== 0 || unitBy.has(String(x.r.product._id))).map(({ r, qty }) => ({
    productId: String(r.product._id), name: r.product.name, sku: r.product.sku || '', brand: r.product.brand || '', category: r.product.category || '', unit: r.product.unit || 'Nos',
    qty, value: qty * (r.product.purchasePrice || 0), bin: bin.get(String(r.product._id)) || '',
    serials: unitBy.get(String(r.product._id))?.n || 0,
  }));
  return {
    ...brief(w, n),
    stock,
    totals: { qty: stock.reduce((a, s) => a + s.qty, 0), value: stock.reduce((a, s) => a + s.value, 0) },
    negative: w.main ? stock.filter((s) => s.qty < 0).map((s) => s.name) : [],
    moves: moves.map((m) => ({ at: m.at, name: m.name, qty: m.qty, kind: m.kind, ref: m.ref?.label || '', byName: m.byName || '' })),
  };
}

const BIN_RE = /^[A-Z0-9][A-Z0-9 ._/-]*$/;
async function checkedBody(ctx, input, current) {
  const out = { ...input };
  if (input.code) out.code = input.code.trim().toUpperCase();
  if (input.branchId) {
    const b = await Branch.findOne({ tenantId: ctx.tenantId, _id: assertId(input.branchId) }).select('_id').lean();
    if (!b) throw ApiError.badRequest('Branch not found');
  }
  if (ctx.branchLocked && 'branchId' in input && String(input.branchId || '') !== String(ctx.homeBranchId)) throw ApiError.forbidden('You set up warehouses of your own branch only');
  if (input.managerId) {
    const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(input.managerId), status: { $ne: 'disabled' }, tradePartnerId: null }).select('name').lean();
    if (!u) throw ApiError.badRequest('Pick a person of your team as the manager');
    out.managerName = u.name;
  } else if ('managerId' in input) out.managerName = '';
  if (input.bins) {
    const seen = new Set();
    out.bins = input.bins.map((b) => {
      const code = (b.code || [b.rack, b.shelf, b.bin].filter(Boolean).join('-')).trim().toUpperCase();
      if (!code || !BIN_RE.test(code)) throw ApiError.badRequest('Give each bin a code (letters, digits, - and /)');
      if (seen.has(code)) throw ApiError.badRequest(`Bin ${code} is listed twice`);
      seen.add(code);
      return { ...b, code };
    });
    if (current) {
      const gone = (current.bins || []).map((b) => b.code).filter((c) => !seen.has(c));
      if (gone.length) {
        const used = await SerialUnit.exists({ tenantId: ctx.tenantId, ownerId: null, status: { $in: IN_STOCK }, warehouseId: unitPlace(current), bin: { $in: gone } });
        const usedBy = await WarehouseStock.exists({ tenantId: ctx.tenantId, warehouseId: current._id, bin: { $in: gone } });
        if (used || usedBy) throw ApiError.conflict(`Bins still in use cannot be removed: move what is in ${gone.join(', ')} first`);
      }
    }
  }
  return out;
}

export async function createWarehouse(ctx, input) {
  await ensureMain(ctx.tenantId, ctx.userName);
  const body = await checkedBody(ctx, { ...input, ...(ctx.branchLocked ? { branchId: input.branchId ?? ctx.homeBranchId } : {}) });
  try {
    const w = await Warehouse.create({ ...body, tenantId: ctx.tenantId, main: false, createdByName: ctx.userName });
    await audit(ctx, 'warehouse.create', { entity: 'Warehouse', entityId: w._id, summary: `Added the warehouse ${w.name} (${w.code})` });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
    return getWarehouse(ctx, w._id);
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict(`The code ${body.code} is already used by another warehouse`);
    throw e;
  }
}

export async function updateWarehouse(ctx, id, input) {
  const w = await warehouseOf(ctx, id);
  const body = await checkedBody(ctx, input, w);
  if (body.status === 'inactive' && w.status !== 'inactive') {
    if (w.main) throw ApiError.conflict('The main warehouse holds the rest of the stock: it cannot be made inactive');
    const [held, moving] = await Promise.all([
      WarehouseStock.exists({ tenantId: ctx.tenantId, warehouseId: w._id, qty: { $gt: 0 } }),
      StoreTransfer.exists({ tenantId: ctx.tenantId, state: { $in: ['requested', 'dispatched', 'short'] }, $or: [{ fromId: w._id }, { toId: w._id }] }),
    ]);
    if (held) throw ApiError.conflict(`${w.name} still holds stock: transfer it out first`);
    if (moving) throw ApiError.conflict(`${w.name} has open transfers: finish them first`);
  }
  w.set({ ...body, updatedByName: ctx.userName });
  try {
    await w.save();
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict(`The code ${body.code} is already used by another warehouse`);
    throw e;
  }
  await audit(ctx, 'warehouse.update', { entity: 'Warehouse', entityId: w._id, summary: `Changed the warehouse ${w.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getWarehouse(ctx, w._id);
}

/** Put a product, or some of its serial numbers, in a bin of the warehouse. */
export async function assignBin(ctx, id, { productId, bin, serials }) {
  const w = await warehouseOf(ctx, id);
  const code = bin ? bin.trim().toUpperCase() : '';
  if (code && !(w.bins || []).some((b) => b.code === code)) throw ApiError.badRequest(`${w.name} has no bin ${code}: add it to the warehouse first`);
  const p = await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(productId), trackStock: true }).select('name').lean();
  if (!p) throw ApiError.badRequest('Product not found');
  if (serials?.length) {
    const list = [...new Set(serials.map((s) => s.trim().toUpperCase()))];
    const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: list }, productId: p._id, ownerId: null, status: { $in: IN_STOCK }, warehouseId: unitPlace(w) }).select('serial').lean();
    const found = new Set(units.map((u) => u.serial));
    const not = list.filter((s) => !found.has(s));
    if (not.length) throw ApiError.badRequest(`Not ${p.name} in ${w.name}'s stock: ${not.slice(0, 5).join(', ')}${not.length > 5 ? ` and ${not.length - 5} more` : ''}`);
    await SerialUnit.updateMany({ tenantId: ctx.tenantId, _id: { $in: units.map((u) => u._id) } }, code ? { $set: { bin: code } } : { $unset: { bin: 1 } });
  } else {
    await WarehouseStock.updateOne({ tenantId: ctx.tenantId, warehouseId: w._id, productId: p._id }, { $set: { bin: code || undefined, name: p.name } }, { upsert: true });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return { ok: true, bin: code || null };
}

/**
 * The inventory overview (5.5): by product with each warehouse's figure, by brand, and the company's
 * stock by status: available in each warehouse, reserved for partners, on transfers, under
 * inspection, quarantined, sent back damaged, returned by partners, missing, with partners, sold.
 */
export async function overview(ctx, q = {}) {
  await ensureMain(ctx.tenantId, ctx.userName);
  const whs = await Warehouse.find({ tenantId: ctx.tenantId, ...visible(ctx), ...(q.warehouseId ? { _id: assertId(q.warehouseId) } : {}) }).sort({ main: -1, name: 1 }).lean();
  if (q.warehouseId && !whs.length) throw ApiError.notFound('Warehouse not found');
  const split = await stockSplit(ctx, { brand: q.brand, category: q.category, q: q.q });
  const ids = split.map((r) => r.product._id);
  const scoped = { productId: { $in: ids } };
  const t = oid(ctx.tenantId);
  const [units, reserved, partners] = await Promise.all([
    SerialUnit.aggregate([{ $match: { tenantId: t, ...scoped, $or: [{ ownerId: null }, { status: 'sold' }] } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    TradeTransfer.aggregate([{ $match: { tenantId: t, sellerId: null, state: 'packed' } }, { $unwind: '$lines' }, { $match: { 'lines.productId': { $in: ids } } }, { $group: { _id: null, n: { $sum: '$lines.qty' } } }]),
    StockBalance.aggregate([{ $match: { tenantId: t, ...scoped } }, { $group: { _id: null, onHand: { $sum: '$onHand' } } }]),
  ]);
  const unit = Object.fromEntries(units.map((u) => [u._id, u.n]));
  const rows = split.map((r) => {
    const per = whs.map((w) => qtyIn(r, w));
    const total = per.reduce((a, x) => a + x, 0);
    return {
      productId: String(r.product._id), name: r.product.name, sku: r.product.sku || '', brand: r.product.brand || '', category: r.product.category || '', unit: r.product.unit || 'Nos',
      warehouses: per, total, transit: r.transit, missing: r.missing, value: total * (r.product.purchasePrice || 0),
    };
  }).filter((r) => r.total || r.transit || r.missing || q.all === '1');
  const { page, limit, skip } = parsePaging(q, { maxLimit: 200, defaultLimit: 50 });
  const brands = new Map();
  for (const r of rows) {
    const k = r.brand || '—';
    const b = brands.get(k) || { brand: k, qty: 0, value: 0, products: 0 };
    b.qty += r.total; b.value += r.value; b.products += 1;
    brands.set(k, b);
  }
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const scopeAll = !q.warehouseId;
  return {
    warehouses: whs.map((w) => ({ id: String(w._id), name: w.name, code: w.code, main: w.main, qty: rows.reduce((a, r) => a + r.warehouses[whs.indexOf(w)], 0) })),
    statuses: [
      { key: 'available', label: 'Available', qty: sum('total'), note: 'In the warehouses shown, ready to sell' },
      { key: 'reserved', label: 'Reserved', qty: reserved[0]?.n || 0, note: 'Packed for a partner, not dispatched' },
      ...(scopeAll ? [
        { key: 'in_transit', label: 'In transit', qty: sum('transit'), note: 'On transfers between warehouses' },
        { key: 'inspection', label: 'Under inspection', qty: unit.inspection || 0, note: 'Units received, not inspected yet' },
        { key: 'quarantined', label: 'Quarantined', qty: unit.quarantined || 0, note: 'Units found damaged on receipt, kept apart' },
        { key: 'damaged', label: 'Damaged', qty: unit.vendor_returned || 0, note: 'Units sent back to the vendor as damaged' },
        { key: 'returned', label: 'Returned', qty: unit.returned || 0, note: 'Units returned by partners, back in stock' },
        { key: 'missing', label: 'Missing', qty: sum('missing') + (unit.missing || 0), note: 'Short on transfers and not found yet, and units not found on transfers or audits' },
        { key: 'with_partners', label: 'With partners', qty: partners[0]?.onHand || 0, note: 'In distributors’ and dealers’ stock' },
        { key: 'sold', label: 'Sold', qty: unit.sold || 0, note: 'Units sold to end customers' },
      ] : []),
    ],
    brands: [...brands.values()].sort((a, b) => b.value - a.value),
    items: rows.slice(skip, skip + limit),
    total: rows.length, page, limit,
    totals: { qty: sum('total'), value: sum('value') },
  };
}
