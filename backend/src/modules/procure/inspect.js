import { z } from 'zod';
import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { Vendor } from '../billing-plus/model.js';
import { syncRefStock } from '../billing-plus/stock-sync.js';
import { SerialUnit } from '../partners/model.js';
import { addEvents, addMonths } from '../partners/common.js';
import { DispatchSerial, GoodsReceipt, PurchaseOrder, VendorClaim } from './models.js';
import { serialKey } from './dispatch.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { withTxn } from '../../services/billing.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';

/**
 * Goods receipt with inspection (docs/VENDOR_SCM_PLAN.md, phase 4; CHANNEL_NETWORK_PLAN phase E1).
 *
 * Receiving: the serials that arrived are scanned into MangoFlo, one per unit, and compared with what
 * the vendor listed on its dispatch: listed and not in the goods is missing, in the goods and not
 * listed is unexpected. Each serial becomes a unit in the serial register, held by the company.
 *  - A plain receipt puts everything in stock at once, as before.
 *  - A receipt with inspection puts nothing in stock. Each unit (or, for goods without serials, each
 *    quantity) is then passed, into stock, or marked damaged with a reason and photos, into quarantine.
 *    The receipt is done when all of it is decided. Units waiting or in quarantine cannot be sent.
 * Every step is in the unit's history and the receipt's. Quantities are in the order's units.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const serial = z.string().trim().min(1).max(80);
const amount = z.coerce.number().min(0).max(1e6);
const reason = z.string().trim().max(300);
const r3 = (n) => Math.round(n * 1000) / 1000;
const same = (a, b) => a != null && b != null && String(a) === String(b);
const list = (arr, n = 10) => `${arr.slice(0, n).join(', ')}${arr.length > n ? ` and ${arr.length - n} more` : ''}`;
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'billing' });
/** A receipt's own reply carries this many units a line at most: a receipt of thousands is read page by page (receiving.js unitsPage). */
export const UNIT_CAP = 100;

/** Added to the receive form (service.js S.receive): per line, and for the whole receipt. */
export const receiveLine = { serials: z.array(serial).max(2000, 'At most 2,000 serial numbers of one item can be received in one go: save this part as a sitting, then receive the rest').optional(), batch: z.string().trim().max(60).optional() };
// partial: one sitting of a delivery that is still being scanned: what the vendor listed and was not scanned yet is not counted missing.
export const receiveWhole = { inspection: z.boolean().optional(), shipmentId: id.optional(), partial: z.boolean().optional() };

export const IS = {
  inspect: z.object({
    units: z.array(z.object({ serial, result: z.enum(['passed', 'damaged']), reason: reason.optional() })).max(5000).optional(),
    lines: z.array(z.object({ lineId: id, passed: amount.optional(), damaged: amount.optional(), reason: reason.optional() })).max(100).optional(),
    reason: reason.optional(), // for damage that has no reason of its own
    fileIds: z.array(id).max(10).optional(), // photos of the damage
    note: z.string().trim().max(500).optional(),
    // Pass everything still waiting except what this step marks damaged (no list of thousands of serials to send back and forth).
    passRest: z.boolean().optional(),
  }).refine((v) => v.passRest || v.units?.length || v.lines?.some((l) => l.passed || l.damaged), { message: 'Pass or mark damaged at least one unit', path: ['units'] }),
  list: z.object({
    state: z.enum(['inspecting', 'done']).optional(),
    orderId: id.optional(),
    page: z.coerce.number().int().min(1).max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
};

// ------------------------------------------------------------------------------------------------
// Receiving

/**
 * Checks the serials of a receipt (inside its transaction, before anything is written). `items` are
 * the receipt's lines as service.js receive() built them, with their serials normalised. Returns what
 * saveSerials() needs: the dispatch chosen, the vendor's rows matched, and what is missing or unexpected.
 */
export async function checkSerials(ctx, po, input, items, session) {
  const where = new Map();
  const twice = new Set();
  for (const i of items) {
    if (i.serials.length && i.serials.length !== i.qty) {
      throw ApiError.badRequest(`${i.name}: ${i.qty} received but ${i.serials.length} serial number${i.serials.length === 1 ? '' : 's'} scanned`, { fieldErrors: { [`items.${i.lineId}.serials`]: `One per unit: ${i.qty}` } });
    }
    for (const s of i.serials) { if (where.has(s)) twice.add(s); where.set(s, i); }
  }
  if (twice.size) throw ApiError.badRequest(`Scanned twice: ${list([...twice])}`);
  let shipment = null;
  if (input.shipmentId) {
    shipment = (po.shipments || []).find((s) => same(s._id, input.shipmentId));
    if (!shipment) throw ApiError.badRequest('That dispatch is not on this order');
  }
  const all = [...where.keys()];
  if (all.length > 5000) throw ApiError.badRequest('Up to 5,000 serial numbers in one receipt: receive the rest on another');
  const t = { tenantId: ctx.tenantId };
  const [held, live, late, listedLines] = all.length ? await Promise.all([
    SerialUnit.find({ ...t, serial: { $in: all } }).select('serial status vendorId').session(session).lean(),
    DispatchSerial.find({ ...t, serial: { $in: all }, live: true }).select('serial orderId lineId status').session(session).lean(),
    // Marked missing on an earlier receipt of this order, and here now after all.
    DispatchSerial.find({ ...t, orderId: po._id, serial: { $in: all }, status: 'missing' }).select('serial lineId').session(session).lean(),
    DispatchSerial.distinct('lineId', { ...t, orderId: po._id }).session(session),
  ]) : [[], [], [], []];
  // A unit sent back to this vendor on a claim may come back (repaired, or as its replacement): its record is reused.
  const back = held.filter((u) => u.status === 'vendor_returned' && same(u.vendorId, po.vendorId));
  const taken = held.filter((u) => !back.includes(u));
  if (taken.length) throw ApiError.conflict(`Already in the serial register: ${list(taken.map((x) => x.serial))}`);
  const elsewhere = live.filter((x) => !same(x.orderId, po._id));
  if (elsewhere.length) {
    const orders = await PurchaseOrder.find({ ...t, _id: { $in: elsewhere.map((x) => x.orderId) } }).select('number').session(session).lean();
    throw ApiError.conflict(`Listed by the vendor on another order (${orders.map((o) => o.number).join(', ') || 'another order'}): ${list(elsewhere.map((x) => x.serial))}. Receive them on that order.`);
  }
  const liveSet = new Set(live.map((x) => x.serial));
  const matched = [...live, ...late.filter((x) => !liveSet.has(x.serial))];
  for (const x of matched) {
    const line = where.get(x.serial);
    if (!same(x.lineId, line.lineId)) {
      const listedFor = po.items.find((i) => same(i._id, x.lineId))?.name || 'another line';
      throw ApiError.badRequest(`${x.serial} was listed by the vendor for ${listedFor}, not ${line.name}`);
    }
  }
  const matchedSet = new Set(matched.map((x) => x.serial));
  const listedFor = new Set(listedLines.map(String));
  const unexpected = all.filter((s) => !matchedSet.has(s) && listedFor.has(String(where.get(s).lineId)));
  // With the vendor's dispatch chosen, whatever it listed and was not scanned did not come (unless this is one sitting of a delivery still being scanned).
  const missing = shipment && !input.partial
    ? await DispatchSerial.find({ ...t, orderId: po._id, shipmentId: shipment._id, status: 'expected' }).select('serial').session(session).lean().then((rows) => rows.filter((r) => !where.has(r.serial)))
    : [];
  return { shipment, matched, late: late.filter((x) => !liveSet.has(x.serial)), missing, unexpected, back };
}

/** Writes the receipt's units, their first event and the vendor's list's answers (inside the receipt's transaction). */
export async function saveSerials(ctx, { po, grn, items, plan, inspection, session }) {
  const withSerials = items.filter((i) => i.serials.length);
  if (withSerials.length) {
    const ids = [...new Set(withSerials.map((i) => i.productId).filter(Boolean).map(String))];
    const [prods, vendor] = await Promise.all([
      ids.length ? Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('brand category').session(session).lean() : [],
      Vendor.findOne({ tenantId: ctx.tenantId, _id: po.vendorId }).select('warrantyMonths').session(session).lean(),
    ]);
    const prod = new Map(prods.map((p) => [String(p._id), p]));
    // The vendor's warranty (phase 7): the order line's months (from its quote), else the vendor's, from this receipt.
    const warrantyOf = (i) => {
      const months = po.items.find((x) => same(x._id, i.lineId))?.warrantyMonths ?? vendor?.warrantyMonths;
      return months > 0 ? { months, endsAt: addMonths(grn.receivedAt, months) } : null;
    };
    const fields = (i) => ({
      productId: i.productId || null, name: i.name, brand: prod.get(String(i.productId))?.brand, category: prod.get(String(i.productId))?.category,
      ownerId: null, toId: null, status: inspection ? 'inspection' : 'in_stock',
      vendorId: po.vendorId, orderId: po._id, receiptId: grn._id, batch: i.batch,
      quality: inspection ? { state: 'pending' } : undefined, receivedAt: grn.receivedAt, vendorWarranty: warrantyOf(i),
    });
    const backIds = new Map((plan.back || []).map((u) => [u.serial, u._id]));
    const rows = withSerials.flatMap((i) => i.serials.filter((s) => !backIds.has(s)).map((s) => ({ tenantId: ctx.tenantId, serial: s, trail: [], ...fields(i) })));
    let units = [];
    try {
      if (rows.length) units = await SerialUnit.insertMany(rows, { session, ordered: true }); // one bulk insert: thousands of units in one receipt
    } catch (e) {
      if (e?.code === 11000) throw ApiError.conflict('One of these serial numbers was received a moment ago: check them and save again');
      throw e;
    }
    // Back from the vendor: the same unit, held by the company again (only if it is still the vendor's).
    for (const i of withSerials) {
      for (const s of i.serials.filter((x) => backIds.has(x))) {
        const { quality, ...rest } = fields(i);
        const update = quality ? { $set: { ...rest, quality } } : { $set: rest, $unset: { quality: 1 } };
        const r = await SerialUnit.updateOne({ tenantId: ctx.tenantId, _id: backIds.get(s), status: 'vendor_returned' }, update, { session });
        if (!r.modifiedCount) throw ApiError.conflict(`${s} changed a moment ago: check it and save again`);
        units.push({ _id: backIds.get(s), serial: s });
      }
    }
    const batchOf = new Map(withSerials.flatMap((i) => i.serials.map((s) => [s, i.batch])));
    await addEvents(units.map((u) => ({
      tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'purchased', partnerId: null, otherId: null,
      ref: { kind: 'GoodsReceipt', id: grn._id, number: grn.number },
      note: [`On ${po.number}`, batchOf.get(u.serial) && `batch ${batchOf.get(u.serial)}`, inspection && 'waiting for inspection'].filter(Boolean).join(', '),
      by: ctx.userId,
    })), session);
  }
  const t = { tenantId: ctx.tenantId };
  if (plan.matched.length) await DispatchSerial.updateMany({ ...t, _id: { $in: plan.matched.map((x) => x._id) } }, { $set: { status: 'received', live: true, receiptId: grn._id } }, { session });
  if (plan.missing.length) await DispatchSerial.updateMany({ ...t, _id: { $in: plan.missing.map((x) => x._id) }, status: 'expected' }, { $set: { status: 'missing', live: false, receiptId: grn._id } }, { session });
  // What an earlier receipt counted missing has arrived: it is not missing there any more.
  if (plan.late.length) await GoodsReceipt.updateMany({ ...t, orderId: po._id, missing: { $in: plan.late.map((x) => x.serial) } }, { $pullAll: { missing: plan.late.map((x) => x.serial) } }, { session });
}

/** The receive form's lines, normalised: serials in capitals with spaces taken out. */
export const serialsOf = (l) => [...(l.serials || []).map(serialKey).filter(Boolean)];

// ------------------------------------------------------------------------------------------------
// Inspecting

const left = (i) => r3(i.qty - (i.passed || 0) - (i.damaged || 0));

/**
 * Passes units or quantities into stock, or marks them damaged (a reason, photos) into quarantine. In
 * steps: what is decided stays decided; the receipt is done when nothing is left. The stock moves of
 * the receipt always equal what passed, product by product.
 */
export async function inspectReceipt(ctx, grnId, input) {
  const files = input.fileIds?.length ? await assertFiles(ctx, input.fileIds, { purpose: 'grn.' }) : [];
  if (files.some((f) => !/^image\//.test(f.mime))) throw ApiError.badRequest('Attach photos of the damage (JPEG, PNG or WebP)');
  const fileIds = files.map((f) => f._id);
  const out = await withTxn(async (session) => {
    const grn = await GoodsReceipt.findOne({ tenantId: ctx.tenantId, _id: assertId(grnId) }).session(session);
    if (!grn) throw ApiError.notFound('Goods receipt not found');
    if (!grn.inspection) throw ApiError.conflict(`${grn.number} went into stock without inspection`);
    if (grn.state !== 'inspecting') throw ApiError.conflict(`${grn.number} is inspected already`);
    const now = new Date();
    const by = { at: now, byName: ctx.userName };
    const ref = { kind: 'GoodsReceipt', id: grn._id, number: grn.number };
    const events = [];
    let passed = 0;
    let damaged = 0;

    // Units, by serial.
    const asked = new Map();
    for (const u of input.units || []) {
      const s = serialKey(u.serial);
      if (asked.has(s)) throw ApiError.badRequest(`${s} is in the list twice`);
      asked.set(s, u);
    }
    // Everything still waiting passes, except what this step marks damaged and the serial numbers the vendor never listed:
    // those wait until someone decides them by name, or 'Report to vendor now' rejects them (procure/receiving.js).
    if (input.passRest) {
      const notListed = new Set(grn.unexpected || []);
      const waiting = await SerialUnit.find({ tenantId: ctx.tenantId, receiptId: grn._id, status: 'inspection', 'quality.state': 'pending' }).select('serial').session(session).lean();
      for (const u of waiting) if (!asked.has(u.serial) && !notListed.has(u.serial)) asked.set(u.serial, { serial: u.serial, result: 'passed' });
    }
    if (asked.size) {
      const units = await SerialUnit.find({ tenantId: ctx.tenantId, receiptId: grn._id, serial: { $in: [...asked.keys()] } }).select('serial status quality').session(session).lean();
      const found = new Set(units.map((u) => u.serial));
      const stranger = [...asked.keys()].filter((s) => !found.has(s));
      if (stranger.length) throw ApiError.badRequest(`Not on ${grn.number}: ${list(stranger)}`);
      const decided = units.filter((u) => u.status !== 'inspection' || u.quality?.state !== 'pending');
      if (decided.length) throw ApiError.conflict(`Decided already: ${list(decided.map((u) => u.serial))}`);
      const ops = units.map((u) => {
        const d = asked.get(u.serial);
        const why = d.reason || input.reason;
        if (d.result === 'damaged' && !why) throw ApiError.badRequest(`Say what is wrong with ${u.serial}`, { fieldErrors: { reason: 'What is wrong' } });
        const set = d.result === 'damaged'
          ? { status: 'quarantined', quality: { state: 'damaged', reason: why, fileIds, ...by } }
          : { status: 'in_stock', quality: { state: 'passed', fileIds: [], ...by } };
        if (d.result === 'damaged') damaged += 1; else passed += 1;
        events.push({
          tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: d.result === 'damaged' ? 'quarantined' : 'inspected', partnerId: null, otherId: null, ref,
          note: d.result === 'damaged' ? `Damaged: ${why}` : 'Passed inspection', by: ctx.userId,
        });
        return { updateOne: { filter: { tenantId: ctx.tenantId, _id: u._id, status: 'inspection' }, update: { $set: set } } };
      });
      const r = await SerialUnit.bulkWrite(ops, { session, ordered: true });
      if (r.modifiedCount !== ops.length) throw ApiError.conflict('Some of these units were decided a moment ago: refresh and try again');
    }

    // Quantities, for lines without serials.
    for (const l of input.lines || []) {
      const line = grn.items.find((i) => same(i.lineId, l.lineId));
      if (!line) throw ApiError.badRequest('That line is not on this receipt');
      const p = r3(l.passed || 0);
      const d = r3(l.damaged || 0);
      if (!p && !d) continue;
      if (line.serials?.length) throw ApiError.badRequest(`${line.name} has serial numbers: pass or mark each unit`);
      if (p + d > left(line) + 1e-9) throw ApiError.badRequest(left(line) > 0 ? `${line.name}: only ${left(line)} left to inspect` : `${line.name} is inspected already`);
      const why = l.reason || input.reason;
      if (d > 0 && !why) throw ApiError.badRequest(`Say what is wrong with the damaged ${line.name}`, { fieldErrors: { [`lines.${line.lineId}.reason`]: 'What is wrong' } });
      line.passed = r3((line.passed || 0) + p);
      line.damaged = r3((line.damaged || 0) + d);
      if (d > 0) {
        line.reason = [line.reason, why].filter(Boolean).join('; ').slice(0, 300);
        line.fileIds = [...(line.fileIds || []), ...fileIds];
      }
      passed += p;
      damaged += d;
    }
    if (input.passRest) {
      for (const line of grn.items) {
        if (line.serials?.length || left(line) <= 1e-9) continue;
        const rest = left(line);
        line.passed = r3((line.passed || 0) + rest);
        passed += rest;
      }
    }
    if (!passed && !damaged) throw ApiError.badRequest('Pass or mark damaged at least one unit');

    // Serial lines: counted again from their units.
    if (grn.items.some((i) => i.serials?.length)) {
      const units = await SerialUnit.find({ tenantId: ctx.tenantId, receiptId: grn._id }).select('serial quality.state').session(session).lean();
      const state = new Map(units.map((u) => [u.serial, u.quality?.state]));
      for (const i of grn.items) {
        if (!i.serials?.length) continue;
        i.passed = i.serials.filter((s) => state.get(s) === 'passed').length;
        i.damaged = i.serials.filter((s) => state.get(s) === 'damaged').length;
      }
    }

    // Stock: what passed, product by product, at the order's prices.
    const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: grn.orderId }).select('number items').session(session).lean();
    const want = new Map();
    const costs = new Map();
    for (const i of grn.items) {
      if (!i.productId) continue;
      const k = String(i.productId);
      want.set(k, r3((want.get(k) || 0) + (i.passed || 0)));
      costs.set(k, po?.items.find((x) => same(x._id, i.lineId))?.unitPrice ?? 0);
    }
    await syncRefStock(ctx, { ref: { kind: 'GoodsReceipt', id: grn._id, label: `${grn.number} (${po?.number || ''})` }, kind: 'purchase', want, unitCosts: costs, note: `Passed inspection on ${po?.number || grn.number}`, session });

    grn.inspections = [...(grn.inspections || []), { ...by, passed: r3(passed), damaged: r3(damaged), note: input.note }];
    if (grn.items.every((i) => left(i) <= 1e-9)) grn.set({ state: 'done', inspectedAt: now, inspectedByName: ctx.userName });
    grn.markModified('items');
    await grn.save({ session });
    await addEvents(events, session);
    return { grn, passed: r3(passed), damaged: r3(damaged) };
  });
  if (fileIds.length) await linkFiles(ctx, fileIds, { kind: 'GoodsReceipt', id: out.grn._id });
  await audit(ctx, 'purchase.inspect', {
    entity: 'GoodsReceipt', entityId: out.grn._id,
    summary: `Inspected ${out.grn.number}: ${out.passed} passed${out.damaged ? `, ${out.damaged} damaged` : ''}${out.grn.state === 'done' ? ' (done)' : ''}`,
  });
  changed(ctx.tenantId);
  return getReceipt(ctx, out.grn._id);
}

// ------------------------------------------------------------------------------------------------
// Reading

function counts(r) {
  const qty = r3(r.items.reduce((a, i) => a + i.qty, 0));
  if (!r.inspection) return { qty, passed: null, damaged: null, pending: 0 };
  const passed = r3(r.items.reduce((a, i) => a + (i.passed || 0), 0));
  const damaged = r3(r.items.reduce((a, i) => a + (i.damaged || 0), 0));
  return { qty, passed, damaged, pending: r3(qty - passed - damaged) };
}

/** A receipt as a row: what came, how much is decided, and what the vendor's list did not agree with. */
export function receiptRow(r, { order, vendor, serialCounts } = {}) {
  return {
    id: String(r._id), number: r.number, orderId: String(r.orderId), orderNumber: order?.number || '', vendor: vendor?.name || '',
    receivedAt: r.receivedAt, receivedByName: r.receivedByName || '', challanNo: r.challanNo || '', note: r.note || '',
    inspection: Boolean(r.inspection), state: r.state || 'done', inspectedAt: r.inspectedAt || null, inspectedByName: r.inspectedByName || '',
    ...counts(r),
    missing: (r.missing || []).length, unexpected: (r.unexpected || []).length,
    items: r.items.map((i, k) => ({
      lineId: String(i.lineId), productId: i.productId ? String(i.productId) : null, name: i.name, qty: i.qty, batch: i.batch || '',
      serialCount: serialCounts ? serialCounts[k] || 0 : (i.serials || []).length, passed: r.inspection ? i.passed || 0 : null, damaged: r.inspection ? i.damaged || 0 : null,
    })),
  };
}

async function namesFor(ctx, rows) {
  const [orders, vendors] = await Promise.all([
    PurchaseOrder.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(rows.map((r) => String(r.orderId)))] } }).select('number vendorSnapshot').lean(),
    Vendor.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(rows.map((r) => String(r.vendorId)))] } }).select('name').lean(),
  ]);
  return { order: new Map(orders.map((o) => [String(o._id), o])), vendor: new Map(vendors.map((v) => [String(v._id), v])) };
}

/** Goods receipts, newest first: those waiting for inspection, or done, or of one order. */
export async function listReceipts(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId, ...(q.state ? { state: q.state } : {}), ...(q.orderId ? { orderId: q.orderId } : {}) };
  const limit = q.limit || 25;
  const skip = ((q.page || 1) - 1) * limit;
  const [rows, total, waiting] = await Promise.all([
    GoodsReceipt.find(f).sort({ receivedAt: -1, _id: -1 }).skip(skip).limit(limit).select('-items.serials').lean(),
    GoodsReceipt.countDocuments(f),
    GoodsReceipt.countDocuments({ tenantId: ctx.tenantId, state: 'inspecting' }),
  ]);
  // The serials are left out of the rows (thousands a receipt): counted here, for these receipts only.
  const [n, sizes] = await Promise.all([
    namesFor(ctx, rows),
    rows.length ? GoodsReceipt.aggregate([
      { $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), _id: { $in: rows.map((r) => r._id) } } },
      { $project: { n: { $map: { input: '$items', as: 'i', in: { $size: { $ifNull: ['$$i.serials', []] } } } } } },
    ]) : [],
  ]);
  const size = new Map(sizes.map((x) => [String(x._id), x.n]));
  return { items: rows.map((r) => receiptRow(r, { order: n.order.get(String(r.orderId)), vendor: n.vendor.get(String(r.vendorId)), serialCounts: size.get(String(r._id)) || [] })), total, page: q.page || 1, limit, waiting };
}

/**
 * One receipt with each unit's serial and result, what was missing or unexpected, the photos and its
 * steps; the claims raised on it (procure/claims.js), the claim it is the replacement for, what the
 * vendor's dispatch said of each order line (when it was chosen) and which line each missing serial is.
 */
export async function getReceipt(ctx, grnId) {
  const r = await GoodsReceipt.findOne({ tenantId: ctx.tenantId, _id: assertId(String(grnId)) }).lean();
  if (!r) throw ApiError.notFound('Goods receipt not found');
  const [n, units, claims, po, gone] = await Promise.all([
    namesFor(ctx, [r]),
    SerialUnit.find({ tenantId: ctx.tenantId, receiptId: r._id }).select('serial status quality batch ownerId').lean(),
    VendorClaim.find({ tenantId: ctx.tenantId, receiptId: r._id, state: { $ne: 'cancelled' } }).select('number kind state lines.lineId lines.qty lines.serials').sort({ createdAt: 1 }).lean(),
    r.shipmentId || r.missing?.length ? PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: r.orderId }).select('items._id items.name shipments._id shipments.lines').lean() : null,
    r.missing?.length ? DispatchSerial.find({ tenantId: ctx.tenantId, orderId: r.orderId, serial: { $in: r.missing } }).select('serial lineId').lean() : [],
  ]);
  const lineName = (id) => po?.items.find((x) => same(x._id, id))?.name || '';
  const sent = (r.shipmentId && (po?.shipments || []).find((x) => same(x._id, r.shipmentId))?.lines) || [];
  const goneBy = new Map();
  for (const x of gone) goneBy.set(String(x.lineId), [...(goneBy.get(String(x.lineId)) || []), x.serial]);
  const unit = new Map(units.map((u) => [u.serial, u]));
  const wrong = new Set(r.unexpected || []);
  // Photos of the units this reply carries only (a receipt of thousands is read page by page).
  const shown = new Set(r.items.flatMap((i) => (i.serials || []).slice(0, UNIT_CAP)));
  const fileIds = [...new Set([...r.items.flatMap((i) => i.fileIds || []), ...units.filter((u) => shown.has(u.serial)).flatMap((u) => u.quality?.fileIds || [])].map(String))].map((x) => new mongoose.Types.ObjectId(x));
  const files = await loadFiles(ctx, fileIds);
  const fileOf = new Map(files.map((f) => [String(f.id), { id: String(f.id), name: f.name, mime: f.mime, url: f.url }]));
  const pick = (ids) => (ids || []).map((x) => fileOf.get(String(x))).filter(Boolean);
  const order = n.order.get(String(r.orderId));
  const row = receiptRow(r, { order, vendor: n.vendor.get(String(r.vendorId)) });
  return {
    ...row,
    shipmentId: r.shipmentId ? String(r.shipmentId) : null, claimId: r.claimId ? String(r.claimId) : null,
    claims: claims.map((c) => ({ id: String(c._id), number: c.number, kind: c.kind, state: c.state, lines: c.lines.map((l) => ({ lineId: String(l.lineId), qty: l.qty, serials: l.serials || [] })) })),
    missingSerials: (r.missing || []).slice(0, 200), unexpectedSerials: (r.unexpected || []).slice(0, 200),
    // How the goods compare with the vendor's list and with inspection (the whole receipt, whatever a page shows).
    check: {
      serials: units.length, correct: units.length - wrong.size, wrong: wrong.size, missing: (r.missing || []).length,
      waiting: units.filter((u) => u.quality?.state === 'pending').length, waitingWrong: units.filter((u) => u.quality?.state === 'pending' && wrong.has(u.serial)).length, passed: units.filter((u) => u.quality?.state === 'passed').length, damaged: units.filter((u) => u.quality?.state === 'damaged').length,
    },
    dispatch: sent.map((l) => ({ lineId: String(l.lineId), name: lineName(l.lineId), qty: l.qty, serialCount: l.serialCount || 0 })),
    missingByLine: [...goneBy].map(([lineId, serials]) => ({ lineId, name: lineName(lineId), serials })),
    inspections: (r.inspections || []).map((s) => ({ at: s.at, byName: s.byName || '', passed: s.passed || 0, damaged: s.damaged || 0, note: s.note || '' })),
    items: row.items.map((it, k) => {
      const i = r.items[k];
      return {
        ...it, reason: i.reason || '', files: pick(i.fileIds),
        units: (i.serials || []).slice(0, UNIT_CAP).map((s) => {
          const u = unit.get(s);
          // With the company, or gone on: an inspected unit keeps its result whatever happens to it later.
          return { serial: s, status: u?.status || null, result: u?.quality?.state || null, reason: u?.quality?.reason || '', files: pick(u?.quality?.fileIds), at: u?.quality?.at || null, byName: u?.quality?.byName || '', withUs: u ? u.ownerId == null : false, notListed: wrong.has(s) };
        }),
      };
    }),
  };
}
