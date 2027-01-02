import { Product, nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { parsePaging } from '../../utils/query.js';
import { withTxn, fyLabel } from '../../services/billing.service.js';
import { moveStock } from '../../services/stock.service.js';
import { audit } from '../../services/audit.service.js';
import { notify, notifyMany } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { SerialUnit } from '../partners/model.js';
import { Warehouse, StoreTransfer } from './model.js';
import { bumpHeld, heldIn } from './split.js';
import { IN_STOCK, unitPlace, visible, warehouseOf } from './warehouses.js';

/**
 * Stock transfers between the company's warehouses (H3; the brief's 5.6): asked for with the products
 * and serial numbers (inventory.adjust), approved and dispatched by a supervisor (inventory.approve),
 * received at the destination (inventory.adjust), and a shortage found later or written off (the
 * write-off is a stock adjustment, inventory.approve). A transfer is no sale: it gives no points and
 * starts no warranty, and the company's stock stays the same except for a write-off.
 */
const OPEN = ['requested', 'dispatched', 'short'];
const serialsOf = (list) => [...new Set((list || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
const shortOf = (l) => l.qty - l.received - l.found - l.writtenOff;
const step = (t, ctx, text) => t.history.push({ at: new Date(), byName: ctx.userName, text });

async function transferOf(ctx, id) {
  const t = await StoreTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!t) throw ApiError.notFound('Transfer not found');
  if (ctx.branchLocked) {
    const ok = await Warehouse.exists({ tenantId: ctx.tenantId, _id: { $in: [t.fromId, t.toId] }, ...visible(ctx) });
    if (!ok) throw ApiError.notFound('Transfer not found');
  }
  return t;
}

async function view(ctx, t) {
  const whs = await Warehouse.find({ tenantId: ctx.tenantId, _id: { $in: [t.fromId, t.toId] } }).select('name code main managerId').lean();
  const w = new Map(whs.map((x) => [String(x._id), x]));
  const ref = (id) => {
    const x = w.get(String(id));
    return x ? { id: String(x._id), name: x.name, code: x.code, main: x.main } : null;
  };
  return {
    id: String(t._id), number: t.number, state: t.state, from: ref(t.fromId), to: ref(t.toId), note: t.note || '', vehicle: t.vehicle || '',
    lines: t.lines.map((l) => ({
      productId: String(l.productId), name: l.name, unit: l.unit || 'Nos', qty: l.qty, serials: l.serials || [],
      received: l.received, receivedSerials: l.receivedSerials || [], found: l.found, writtenOff: l.writtenOff,
      short: t.state === 'short' || t.state === 'closed' ? shortOf(l) : 0,
      missingSerials: (l.serials || []).filter((s) => t.state !== 'requested' && t.state !== 'dispatched' && !(l.receivedSerials || []).includes(s)),
    })),
    units: t.lines.reduce((a, l) => a + l.qty, 0),
    requestedByName: t.requestedByName || '', requestedAt: t.createdAt,
    dispatchedAt: t.dispatchedAt || null, dispatchedByName: t.dispatchedByName || '',
    receivedAt: t.receivedAt || null, receivedByName: t.receivedByName || '', receiptNote: t.receiptNote || '',
    closedAt: t.closedAt || null, cancelledAt: t.cancelledAt || null,
    history: (t.history || []).map((h) => ({ at: h.at, byName: h.byName || '', text: h.text })),
    can: {
      dispatch: t.state === 'requested' && ctx.permissions.has('inventory.approve'),
      cancel: t.state === 'requested' && (ctx.permissions.has('inventory.approve') || String(t.requestedById) === String(ctx.userId)),
      receive: t.state === 'dispatched' && ctx.permissions.has('inventory.adjust'),
      found: t.state === 'short' && ctx.permissions.has('inventory.adjust'),
      writeOff: t.state === 'short' && ctx.permissions.has('inventory.approve'),
    },
  };
}

export async function listTransfers(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId };
  if (q.state === 'open') f.state = { $in: OPEN };
  else if (q.state) f.state = q.state;
  const mine = ctx.branchLocked ? (await Warehouse.find({ tenantId: ctx.tenantId, ...visible(ctx) }).select('_id').lean()).map((w) => w._id) : null;
  if (q.warehouseId) {
    const w = assertId(q.warehouseId);
    if (mine && !mine.some((x) => String(x) === String(w))) throw ApiError.notFound('Warehouse not found');
    f.$or = [{ fromId: w }, { toId: w }];
  } else if (mine) f.$or = [{ fromId: { $in: mine } }, { toId: { $in: mine } }];
  const { page, limit, skip } = parsePaging(q);
  const [rows, total] = await Promise.all([StoreTransfer.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit), StoreTransfer.countDocuments(f)]);
  return { items: await Promise.all(rows.map((t) => view(ctx, t))), total, page, limit };
}

export const getTransfer = async (ctx, id) => view(ctx, await transferOf(ctx, id));

/** Every line must be in the source now: the quantity, and each serial number in its stock there. */
async function checkLines(ctx, from, lines, session = null, { exceptTransfer } = {}) {
  const ids = lines.map((l) => assertId(l.productId));
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name unit trackStock').session(session).lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const seen = new Set();
  const out = [];
  for (const l of lines) {
    const p = byId.get(String(l.productId));
    if (!p) throw ApiError.badRequest('Product not found');
    if (!p.trackStock) throw ApiError.badRequest(`${p.name} does not keep stock`);
    if (seen.has(String(p._id))) throw ApiError.badRequest(`${p.name} is listed twice`);
    seen.add(String(p._id));
    const serials = serialsOf(l.serials);
    if (serials.length && serials.length !== l.qty) throw ApiError.badRequest(`${p.name}: ${l.qty} to move but ${serials.length} serial numbers given`);
    const have = await heldIn(ctx.tenantId, from, p._id, session);
    if (have < l.qty) throw ApiError.conflict(`${from.name} holds ${Math.max(0, have)} ${p.name}: not ${l.qty}`);
    if (serials.length) {
      const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: serials } }).select('serial productId ownerId status warehouseId heldBy storeTransferId').session(session).lean();
      const ok = new Set(units.filter((u) => String(u.productId) === String(p._id) && u.ownerId == null && !u.heldBy
        && (IN_STOCK.includes(u.status) || (exceptTransfer && String(u.storeTransferId) === String(exceptTransfer)))
        && String(u.warehouseId || '') === String(unitPlace(from) || '')).map((u) => u.serial));
      const bad = serials.filter((s) => !ok.has(s));
      if (bad.length) throw ApiError.conflict(`Not ${p.name} in ${from.name}'s stock (or kept for a sale): ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ` and ${bad.length - 5} more` : ''}`);
    }
    out.push({ productId: p._id, name: p.name, unit: p.unit || 'Nos', qty: l.qty, ...(serials.length ? { serials } : {}) });
  }
  return out;
}

export async function createTransfer(ctx, input) {
  const [from, to] = [await warehouseOf(ctx, input.fromId, { active: true }), await warehouseOf(ctx, input.toId, { active: true })];
  if (String(from._id) === String(to._id)) throw ApiError.badRequest('Pick two different warehouses');
  const lines = await checkLines(ctx, from, input.lines);
  const number = `ST/${fyLabel()}/${String(await nextSeq(ctx.tenantId, `store-transfer:${fyLabel()}`)).padStart(4, '0')}`;
  const t = new StoreTransfer({ tenantId: ctx.tenantId, number, fromId: from._id, toId: to._id, lines, note: input.note, requestedById: ctx.userId, requestedByName: ctx.userName, history: [] });
  step(t, ctx, `Asked to move ${lines.reduce((a, l) => a + l.qty, 0)} units from ${from.name} to ${to.name}`);
  await t.save();
  await audit(ctx, 'stores.transfer', { entity: 'StoreTransfer', entityId: t._id, summary: `Asked for transfer ${number}: ${from.name} to ${to.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return view(ctx, t);
}

export async function cancelTransfer(ctx, id) {
  const t = await transferOf(ctx, id);
  if (t.state !== 'requested') throw ApiError.conflict(`This transfer is already ${t.state}`);
  if (!ctx.permissions.has('inventory.approve') && String(t.requestedById) !== String(ctx.userId)) throw ApiError.forbidden('Only who asked for it, or a supervisor, cancels a transfer');
  const r = await StoreTransfer.updateOne({ _id: t._id, tenantId: ctx.tenantId, state: 'requested' }, { $set: { state: 'cancelled', cancelledAt: new Date(), cancelledByName: ctx.userName }, $push: { history: { at: new Date(), byName: ctx.userName, text: 'Cancelled' } } });
  if (!r.modifiedCount) throw ApiError.conflict('This transfer changed: open it again');
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getTransfer(ctx, id);
}

/** A supervisor approves and dispatches: the goods leave the source and are on the way. */
export async function dispatchTransfer(ctx, id, input = {}) {
  const t = await transferOf(ctx, id);
  if (t.state !== 'requested') throw ApiError.conflict(`This transfer is already ${t.state}`);
  const from = await warehouseOf(ctx, t.fromId, { active: true });
  const to = await warehouseOf(ctx, t.toId, { active: true });
  await withTxn(async (session) => {
    // Read again in the transaction: two at once conflict, and the one retried finds it dispatched.
    const d = await StoreTransfer.findOne({ _id: t._id, tenantId: ctx.tenantId, state: 'requested' }).session(session);
    if (!d) throw ApiError.conflict('This transfer changed: open it again');
    await checkLines(ctx, from, d.lines.map((l) => ({ productId: l.productId, qty: l.qty, serials: l.serials })), session);
    const ref = { kind: 'StoreTransfer', id: d._id, label: d.number };
    for (const l of d.lines) {
      if (!from.main) await bumpHeld(ctx, { warehouseId: from._id, productId: l.productId, name: l.name, qty: -l.qty, kind: 'transfer_out', ref }, session);
      if (l.serials?.length) {
        await SerialUnit.updateMany({ tenantId: ctx.tenantId, serial: { $in: l.serials } }, { $set: { status: 'in_transit', storeTransferId: d._id }, $unset: { bin: 1 } }, { session });
      }
    }
    d.set({ state: 'dispatched', dispatchedAt: new Date(), dispatchedById: ctx.userId, dispatchedByName: ctx.userName, vehicle: input.vehicle || d.vehicle });
    step(d, ctx, `Approved and dispatched${input.note ? `: ${input.note}` : ''}`);
    await d.save({ session });
  });
  if (to.managerId && String(to.managerId) !== String(ctx.userId)) {
    // A login held to one branch opens a transfer when either end is in it (transferOf): the notice goes by the same rule.
    await notify(ctx.tenantId, to.managerId, { type: 'stores.transfer', title: `Transfer ${t.number} is on its way`, body: `${t.lines.reduce((a, l) => a + l.qty, 0)} units from ${from.name} to ${to.name}. Confirm what arrives.`, link: `/warehouses?tab=transfers&id=${t._id}`, branchId: [from.branchId, to.branchId].filter(Boolean) });
  }
  await audit(ctx, 'stores.dispatch', { entity: 'StoreTransfer', entityId: t._id, summary: `Dispatched transfer ${t.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getTransfer(ctx, id);
}

/** The destination confirms what arrived; what did not is short until found or written off. */
export async function receiveTransfer(ctx, id, input) {
  const t = await transferOf(ctx, id);
  if (t.state !== 'dispatched') throw ApiError.conflict(t.state === 'requested' ? 'This transfer is not dispatched yet' : `This transfer is already ${t.state}`);
  const to = await warehouseOf(ctx, t.toId);
  const given = new Map((input.lines || []).map((l) => [String(l.productId), l]));
  for (const k of given.keys()) if (!t.lines.some((l) => String(l.productId) === k)) throw ApiError.badRequest('A product received is not on this transfer');
  const plan = t.lines.map((l) => {
    const g = given.get(String(l.productId));
    if (l.serials?.length) {
      // Serial goods: the serial numbers scanned at the destination (all, when none is given).
      const got = g?.serials ? serialsOf(g.serials) : g && g.received != null ? null : l.serials;
      if (!got) throw ApiError.badRequest(`${l.name}: scan the serial numbers that arrived`);
      const extra = got.filter((s) => !l.serials.includes(s));
      if (extra.length) throw ApiError.badRequest(`Not on this transfer: ${extra.slice(0, 5).join(', ')}`);
      return { productId: String(l.productId), qty: l.qty, received: got.length, serials: got };
    }
    const received = g?.received ?? l.qty;
    if (received > l.qty) throw ApiError.badRequest(`${l.name}: ${received} received but ${l.qty} sent`);
    return { productId: String(l.productId), qty: l.qty, received };
  });
  const missing = plan.reduce((a, x) => a + x.qty - x.received, 0);
  await withTxn(async (session) => {
    const d = await StoreTransfer.findOne({ _id: t._id, tenantId: ctx.tenantId, state: 'dispatched' }).session(session);
    if (!d) throw ApiError.conflict('This transfer changed: open it again');
    const ref = { kind: 'StoreTransfer', id: d._id, label: d.number };
    for (const x of plan) {
      const l = d.lines.find((y) => String(y.productId) === x.productId);
      l.received = x.received;
      if (x.serials) l.receivedSerials = x.serials;
      if (!to.main) await bumpHeld(ctx, { warehouseId: to._id, productId: l.productId, name: l.name, qty: x.received, kind: 'transfer_in', ref }, session);
      if (l.serials?.length) {
        if (x.serials.length) await SerialUnit.updateMany({ tenantId: ctx.tenantId, serial: { $in: x.serials }, storeTransferId: d._id }, { $set: { status: 'in_stock', warehouseId: unitPlace(to), storeTransferId: null } }, { session });
        const lost = l.serials.filter((s) => !x.serials.includes(s));
        if (lost.length) await SerialUnit.updateMany({ tenantId: ctx.tenantId, serial: { $in: lost }, storeTransferId: d._id }, { $set: { status: 'missing' } }, { session });
      }
    }
    d.set({ state: missing ? 'short' : 'received', receivedAt: new Date(), receivedById: ctx.userId, receivedByName: ctx.userName, receiptNote: input.note, ...(missing ? {} : { closedAt: new Date() }) });
    step(d, ctx, missing ? `Received, ${missing} short` : 'Received in full');
    d.markModified('lines');
    await d.save({ session });
  });
  const short = missing > 0;
  if (short) await tellApprovers(ctx, t, `Transfer ${t.number} arrived short`, `${missing} units did not arrive at ${to.name}. Find them or write them off.`);
  await audit(ctx, 'stores.receive', { entity: 'StoreTransfer', entityId: t._id, summary: `Received transfer ${t.number}${short ? ' (short)' : ''}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getTransfer(ctx, id);
}

/** Whoever asked for it and whoever dispatched it hear of a shortage. */
async function tellApprovers(ctx, t, title, body) {
  const ids = [...new Set([t.requestedById, t.dispatchedById].filter(Boolean).map(String))].filter((x) => x !== String(ctx.userId));
  const ends = await Warehouse.find({ tenantId: ctx.tenantId, _id: { $in: [t.fromId, t.toId] } }).select('branchId').lean();
  // Active logins only, and only those who may open this transfer now (the guard: stock permission, and a branch of either end).
  await notifyMany(ctx.tenantId, ids, { type: 'stores.transfer', title, body, link: `/warehouses?tab=transfers&id=${t._id}`, branchId: ends.map((w) => w.branchId).filter(Boolean) });
}

/**
 * A shortage reconciled, one product at a time: found (it arrived after all, inventory.adjust) or
 * written off (gone: a stock adjustment, inventory.approve, with the reason). Closed when nothing is short.
 */
export async function settleShortage(ctx, id, { productId, action, qty, serials, reason }) {
  const t = await transferOf(ctx, id);
  if (t.state !== 'short') throw ApiError.conflict('Nothing is short on this transfer');
  if (action === 'write_off' && !ctx.permissions.has('inventory.approve')) throw ApiError.forbidden('Missing permission: inventory.approve');
  if (action === 'write_off' && !reason) throw ApiError.badRequest('Say why it is written off');
  const l = t.lines.find((x) => String(x.productId) === String(productId));
  if (!l) throw ApiError.badRequest('This product is not on the transfer');
  const open = shortOf(l);
  const lostSerials = (l.serials || []).filter((s) => !(l.receivedSerials || []).includes(s));
  let list = serialsOf(serials);
  if (l.serials?.length) {
    if (!list.length) throw ApiError.badRequest(`${l.name}: give the serial numbers`);
    const not = list.filter((s) => !lostSerials.includes(s));
    if (not.length) throw ApiError.badRequest(`Not short on this transfer: ${not.slice(0, 5).join(', ')}`);
    const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: list }, status: 'missing', storeTransferId: t._id }).select('serial').lean();
    if (units.length !== list.length) throw ApiError.conflict('Some of these serial numbers were already settled');
    qty = list.length;
  } else list = [];
  if (!(qty > 0) || qty > open) throw ApiError.badRequest(`${l.name}: ${open} short`);
  const to = await warehouseOf(ctx, t.toId);
  await withTxn(async (session) => {
    // Read again in the transaction: two at once conflict, and the one retried counts what the first did.
    const d = await StoreTransfer.findOne({ _id: t._id, tenantId: ctx.tenantId, state: 'short' }).session(session);
    if (!d) throw ApiError.conflict('This transfer changed: open it again');
    const dl = d.lines.find((x) => String(x.productId) === String(l.productId));
    if (qty > shortOf(dl)) throw ApiError.conflict(`${dl.name}: only ${shortOf(dl)} still short`);
    const ref = { kind: 'StoreTransfer', id: d._id, label: d.number };
    // The line first: the stock move reads what is still short (modules/stores/split.js).
    if (action === 'found') {
      dl.found += qty;
      if (list.length) dl.receivedSerials = [...(dl.receivedSerials || []), ...list];
    } else dl.writtenOff += qty;
    const closed = d.lines.every((x) => shortOf(x) === 0);
    d.set({ state: closed ? 'closed' : 'short', ...(closed ? { closedAt: new Date() } : {}) });
    step(d, ctx, action === 'found' ? `${qty} ${dl.name} found at ${to.name}` : `${qty} ${dl.name} written off: ${reason}`);
    d.markModified('lines');
    await d.save({ session });
    if (action === 'found') {
      if (!to.main) await bumpHeld(ctx, { warehouseId: to._id, productId: dl.productId, name: dl.name, qty, kind: 'found', ref }, session);
      if (list.length) await SerialUnit.updateMany({ tenantId: ctx.tenantId, serial: { $in: list }, storeTransferId: d._id }, { $set: { status: 'in_stock', warehouseId: unitPlace(to), storeTransferId: null } }, { session });
    } else {
      await moveStock(ctx, { productId: dl.productId, qty: -qty, kind: 'adjustment', ref, note: `Written off on transfer ${d.number}: ${reason}`.slice(0, 300), allowNegative: true, session });
      if (list.length) await SerialUnit.updateMany({ tenantId: ctx.tenantId, serial: { $in: list }, storeTransferId: d._id }, { $set: { storeTransferId: null } }, { session });
    }
  });
  await audit(ctx, action === 'found' ? 'stores.found' : 'stores.write_off', { entity: 'StoreTransfer', entityId: t._id, summary: action === 'found' ? `Found ${qty} ${l.name} short on ${t.number}` : `Wrote off ${qty} ${l.name} short on ${t.number}: ${reason}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getTransfer(ctx, id);
}
