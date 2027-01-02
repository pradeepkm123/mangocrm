import { z } from 'zod';
import mongoose from 'mongoose';
import { Vendor } from '../billing-plus/model.js';
import { SerialUnit } from '../partners/model.js';
import { addEvents } from '../partners/common.js';
import { tellPartner, rs } from '../partners/notices.js';
import { DispatchSerial, GoodsReceipt, PurchaseOrder, VendorClaim } from './models.js';
import { inspectReceipt } from './inspect.js';
import { claimedOn } from './claims.js';
import { number } from './service.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { withTxn } from '../../services/billing.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { withLease } from '../../jobs/lease.js';
import { emitToTenant } from '../../realtime/socket.js';

/**
 * Receiving a big delivery, and telling the vendor at once what is wrong with it
 * (docs/VENDOR_SCM_PLAN.md, phase 4b).
 *
 *  - unitsPage: the units of one receipt a page at a time, by what became of them (waiting, passed,
 *    damaged, not on the vendor's list, missing), so a receipt of thousands of serial numbers never
 *    has to be read, drawn or sent whole.
 *  - reportPreview / reportNow: "Report to vendor now". One press raises the claim for every unit that
 *    is damaged, every serial that is not on the vendor's list (rejected with the damaged ones), and every
 *    serial the vendor listed that did not come; records the damaged and wrong units as sent back; and
 *    tells the vendor in its portal, with the numbers, the serials, the reasons and the photos.
 *    It is safe to press twice, or for two people to press at once: what is claimed is claimed once.
 *
 * Shortage and damage settle differently (goods that did not come were never billed; damaged goods can
 * be debited), so the press raises one claim of each kind that is needed, in one transaction, with one
 * notice to the vendor and one "report" id that joins them. Nothing is said to have been emailed: the
 * vendor is told in its portal (and live); this code sends no email.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const r3 = (n) => Math.round(n * 1000) / 1000;
const same = (a, b) => a != null && b != null && String(a) === String(b);
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'billing' });
/** Why a serial the vendor did not list is sent back (shown to the vendor in the claim). */
export const WRONG_SERIAL = 'Serial number is not on your dispatch list';
const FEW = 20;
const few = (arr, n = FEW) => arr.slice(0, n);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const portalLink = (c) => `/portal/claims/${c._id}`;

export const RV = {
  units: z.object({
    filter: z.enum(['all', 'waiting', 'passed', 'damaged', 'wrong', 'missing']).optional(),
    q: z.string().trim().max(80).optional(),
    page: z.coerce.number().int().min(1).max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  }),
  report: z.object({
    // A receipt that did not name the vendor's dispatch can name it now: what it listed and did not send is then missing.
    shipmentId: id.optional(),
    // Serials that are not on the vendor's list and are still waiting for inspection go back with the damaged ones (the default).
    rejectWrong: z.boolean().optional(),
    note: z.string().trim().max(1000).optional(),
    carrier: z.string().trim().max(80).optional(),
    trackingNo: z.string().trim().max(80).optional(),
    fileIds: z.array(id).max(10).optional(),
  }),
};

// ------------------------------------------------------------------------------------------------
// Reading a receipt's units a page at a time

/** What became of each unit of a receipt, as a filter of the page. */
const FILTERS = {
  waiting: { status: 'inspection', 'quality.state': 'pending' },
  passed: { 'quality.state': 'passed' },
  damaged: { 'quality.state': 'damaged' },
};

export async function unitsPage(ctx, grnId, q = {}) {
  const t = { tenantId: ctx.tenantId };
  const grn = await GoodsReceipt.findOne({ ...t, _id: assertId(String(grnId)) }).select('number orderId items.lineId items.name items.serials missing unexpected').lean();
  if (!grn) throw ApiError.notFound('Goods receipt not found');
  const filter = q.filter || 'all';
  const limit = q.limit || 50;
  const skip = ((q.page || 1) - 1) * limit;
  const needle = (q.q || '').toUpperCase().replace(/\s+/g, '');
  const itemOf = new Map(grn.items.flatMap((i) => (i.serials || []).map((s) => [s, i])));
  const wrong = new Set(grn.unexpected || []);
  const has = (s) => !needle || s.includes(needle);

  const [byState, total] = await Promise.all([
    SerialUnit.aggregate([{ $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), receiptId: grn._id } }, { $group: { _id: { s: '$status', q: '$quality.state' }, n: { $sum: 1 } } }]),
    SerialUnit.countDocuments({ ...t, receiptId: grn._id }),
  ]);
  const counts = { all: total, waiting: 0, passed: 0, damaged: 0, wrong: wrong.size, missing: (grn.missing || []).length };
  for (const g of byState) {
    if (g._id.q === 'pending') counts.waiting += g.n;
    else if (g._id.q === 'passed') counts.passed += g.n;
    else if (g._id.q === 'damaged') counts.damaged += g.n;
  }

  if (filter === 'missing') {
    const all = (grn.missing || []).filter(has);
    const slice = all.slice(skip, skip + limit);
    const lines = slice.length ? await DispatchSerial.find({ ...t, orderId: grn.orderId, serial: { $in: slice } }).select('serial lineId name').lean() : [];
    const by = new Map(lines.map((x) => [x.serial, x]));
    return {
      counts, total: all.length, page: q.page || 1, limit,
      items: slice.map((s) => ({ serial: s, lineId: by.get(s) ? String(by.get(s).lineId) : null, name: by.get(s)?.name || '', status: 'missing', result: null, reason: '', files: [], at: null, byName: '', withUs: false, notListed: false })),
    };
  }

  const where = { ...t, receiptId: grn._id, ...(FILTERS[filter] || {}), ...(filter === 'wrong' ? { serial: { $in: [...wrong] } } : {}) };
  if (needle) where.serial = filter === 'wrong' ? { $in: [...wrong].filter(has) } : { $regex: esc(needle) };
  const [units, n] = await Promise.all([
    SerialUnit.find(where).sort({ serial: 1 }).skip(skip).limit(limit).select('serial status quality ownerId').lean(),
    SerialUnit.countDocuments(where),
  ]);
  const files = await loadFiles(ctx, [...new Set(units.flatMap((u) => (u.quality?.fileIds || []).map(String)))].map((x) => new mongoose.Types.ObjectId(x)));
  const fileOf = new Map(files.map((f) => [String(f.id), { id: String(f.id), name: f.name, mime: f.mime, url: f.url }]));
  return {
    counts, total: n, page: q.page || 1, limit,
    items: units.map((u) => ({
      serial: u.serial, lineId: itemOf.get(u.serial) ? String(itemOf.get(u.serial).lineId) : null, name: itemOf.get(u.serial)?.name || '',
      status: u.status, result: u.quality?.state || null, reason: u.quality?.reason || '',
      files: (u.quality?.fileIds || []).map((x) => fileOf.get(String(x))).filter(Boolean), at: u.quality?.at || null, byName: u.quality?.byName || '',
      withUs: u.ownerId == null, notListed: wrong.has(u.serial),
    })),
  };
}

// ------------------------------------------------------------------------------------------------
// Report to vendor now

const valueOf = (lines) => lines.reduce((a, l) => {
  const base = Math.round(l.qty * (l.unitPrice || 0));
  return a + base + Math.round((base * (l.gstRate ?? 18)) / 100);
}, 0);

/** The distinct reasons with how many units each, most first. */
const tallyReasons = (list) => {
  const m = new Map();
  for (const r of list) m.set(r || 'Damaged', (m.get(r || 'Damaged') || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count }));
};

/**
 * What a report on this receipt would claim right now, and what it already has. Read-only (inside `session`
 * when given). Each group is by order line, as a claim's lines are.
 */
async function gather(ctx, grn, po, session) {
  const t = { tenantId: ctx.tenantId };
  const s = session || null;
  const [{ serials: claimedHere, qtyOf }, orderClaims, units, listed, sameDispatch] = await Promise.all([
    claimedOn(ctx, grn._id, s),
    VendorClaim.find({ ...t, orderId: po._id, kind: 'shortage', state: { $ne: 'cancelled' } }).select('lines.lineId lines.qty lines.serials').session(s).lean(),
    SerialUnit.find({ ...t, receiptId: grn._id }).select('serial status quality.state quality.reason').session(s).lean(),
    grn.shipmentId ? DispatchSerial.find({ ...t, orderId: po._id, shipmentId: grn.shipmentId, status: { $in: ['expected', 'missing'] } }).select('serial lineId status').session(s).lean() : [],
    grn.shipmentId ? GoodsReceipt.find({ ...t, orderId: po._id, shipmentId: grn.shipmentId }).select('items.lineId items.qty partial receivedAt').session(s).lean() : [],
  ]);
  const itemOf = new Map(grn.items.flatMap((i) => (i.serials || []).map((x) => [x, i])));
  const orderLine = (lineId) => po.items.find((i) => same(i._id, lineId));
  const wrong = new Set(grn.unexpected || []);

  // Damaged units (in quarantine), not claimed yet.
  const damagedBy = new Map();
  for (const u of units) {
    if (u.status !== 'quarantined' || claimedHere.damage.has(u.serial)) continue;
    const item = itemOf.get(u.serial);
    if (!item) continue;
    const k = String(item.lineId);
    const cur = damagedBy.get(k) || { lineId: item.lineId, name: item.name, serials: [], reasons: [] };
    cur.serials.push(u.serial);
    cur.reasons.push(u.quality?.reason || (wrong.has(u.serial) ? WRONG_SERIAL : ''));
    damagedBy.set(k, cur);
  }
  // Damaged quantity of goods without serials.
  const damagedQty = [];
  if (grn.inspection) {
    for (const i of grn.items) {
      if (i.serials?.length) continue;
      const left = r3((i.damaged || 0) - (qtyOf.damage.get(String(i.lineId)) || 0));
      if (left > 0) damagedQty.push({ lineId: i.lineId, name: i.name, qty: left, reason: i.reason || '' });
    }
  }
  // While the last sitting of this dispatch said more is still to be scanned, what was listed and not scanned yet is not missing.
  const last = [...sameDispatch].sort((a, b) => +new Date(b.receivedAt) - +new Date(a.receivedAt) || String(b._id).localeCompare(String(a._id)))[0];
  const scanning = Boolean(grn.shipmentId) && Boolean(last?.partial);
  // Serial numbers of the vendor's dispatch that did not come, not claimed on this order already.
  const claimedMissing = new Set(orderClaims.flatMap((c) => c.lines.flatMap((l) => l.serials || [])));
  const missingBy = new Map();
  for (const x of scanning ? [] : listed) {
    if (claimedMissing.has(x.serial)) continue;
    const k = String(x.lineId);
    const cur = missingBy.get(k) || { lineId: x.lineId, name: orderLine(x.lineId)?.name || '', rows: [] };
    cur.rows.push(x);
    missingBy.set(k, cur);
  }
  // Less than the dispatch said, for goods the vendor listed no serials for.
  const shipment = grn.shipmentId ? (po.shipments || []).find((x) => same(x._id, grn.shipmentId)) : null;
  const shortQty = [];
  for (const l of scanning ? [] : shipment?.lines || []) {
    if (l.serialCount > 0) continue;
    const came = sameDispatch.flatMap((g) => g.items).filter((i) => same(i.lineId, l.lineId)).reduce((a, i) => a + i.qty, 0);
    const claimed = orderClaims.flatMap((c) => c.lines).filter((x) => same(x.lineId, l.lineId) && !x.serials?.length).reduce((a, x) => a + x.qty, 0);
    const left = r3(l.qty - came - claimed);
    if (left > 0) shortQty.push({ lineId: l.lineId, name: orderLine(l.lineId)?.name || '', qty: left });
  }
  // Not on the vendor's list, still waiting for inspection: they are rejected with the damaged units.
  const wrongPending = grn.state === 'inspecting' ? units.filter((u) => wrong.has(u.serial) && u.status === 'inspection' && u.quality?.state === 'pending').map((u) => u.serial) : [];
  const wrongKept = units.filter((u) => wrong.has(u.serial) && !['inspection', 'quarantined', 'vendor_returned'].includes(u.status)).length;
  const waiting = units.filter((u) => u.status === 'inspection' && u.quality?.state === 'pending').length;
  return { units, damagedBy, damagedQty, missingBy, shortQty, wrongPending, wrongKept, waiting, itemOf, scanning };
}

/** The receipt, its order and the dispatches the report can be about. */
async function load(ctx, grnId, session) {
  const t = { tenantId: ctx.tenantId };
  const grn = await GoodsReceipt.findOne({ ...t, _id: assertId(String(grnId)) }).session(session || null).lean();
  if (!grn) throw ApiError.notFound('Goods receipt not found');
  const po = await PurchaseOrder.findOne({ ...t, _id: grn.orderId }).session(session || null).lean();
  if (!po) throw ApiError.notFound('Purchase order not found');
  return { grn, po };
}

/** The dispatches of an order that listed serial numbers, with how many are not received. */
async function dispatchChoices(ctx, po) {
  const listed = (po.shipments || []).filter((s) => s.lines?.some((l) => l.serialCount > 0));
  if (!listed.length) return [];
  const rows = await DispatchSerial.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), orderId: po._id, shipmentId: { $in: listed.map((s) => s._id) } } },
    { $group: { _id: { s: '$shipmentId', st: '$status' }, n: { $sum: 1 } } },
  ]);
  return listed.map((s) => {
    const of = (st) => rows.filter((r) => same(r._id.s, s._id) && r._id.st === st).reduce((a, r) => a + r.n, 0);
    return { id: String(s._id), carrier: s.carrier || '', trackingNo: s.trackingNo || '', dispatchedOn: s.dispatchedOn || null, listed: of('expected') + of('received') + of('missing'), notReceived: of('expected') + of('missing') };
  });
}

export async function reportPreview(ctx, grnId) {
  const { grn, po } = await load(ctx, grnId);
  const [vendor, g, claims, choices] = await Promise.all([
    Vendor.findOne({ tenantId: ctx.tenantId, _id: grn.vendorId }).select('name').lean(),
    gather(ctx, grn, po),
    VendorClaim.find({ tenantId: ctx.tenantId, receiptId: grn._id, state: { $ne: 'cancelled' } }).select('number kind state reportId').sort({ seq: 1 }).lean(),
    dispatchChoices(ctx, po),
  ]);
  const damaged = [...g.damagedBy.values()].map((d) => ({ lineId: String(d.lineId), name: d.name, count: d.serials.length, serials: few(d.serials), reasons: tallyReasons(d.reasons) }));
  const missing = [...g.missingBy.values()].map((m) => ({ lineId: String(m.lineId), name: m.name, count: m.rows.length, serials: few(m.rows.map((r) => r.serial)) }));
  const wrongPending = g.wrongPending;
  const totals = {
    damaged: damaged.reduce((a, d) => a + d.count, 0) + g.damagedQty.reduce((a, d) => a + d.qty, 0),
    wrong: wrongPending.length,
    missing: missing.reduce((a, m) => a + m.count, 0) + g.shortQty.reduce((a, m) => a + m.qty, 0),
  };
  return {
    receiptId: String(grn._id), number: grn.number, orderNumber: po.number, vendor: vendor?.name || '', state: grn.state || 'done', inspection: Boolean(grn.inspection),
    shipmentId: grn.shipmentId ? String(grn.shipmentId) : null,
    // Choose it to say what the vendor listed and did not send: the receipt did not name its dispatch.
    dispatches: grn.shipmentId ? [] : choices,
    damaged, damagedQty: g.damagedQty.map((d) => ({ lineId: String(d.lineId), name: d.name, qty: d.qty, reason: d.reason })),
    wrong: { count: wrongPending.length, serials: few(wrongPending), kept: g.wrongKept },
    missing, shortQty: g.shortQty.map((d) => ({ lineId: String(d.lineId), name: d.name, qty: d.qty })),
    totals, waiting: g.waiting,
    // More of this delivery is still to be scanned: what the vendor listed and has not been scanned yet is not reported as missing.
    scanning: g.scanning,
    reported: claims.map((c) => ({ id: String(c._id), number: c.number, kind: c.kind, state: c.state })),
    canReport: totals.damaged + totals.wrong + totals.missing > 0,
  };
}

/**
 * "Report to vendor now": see the module's comment. Returns the claims raised, the units sent back and
 * how many of the vendor's logins were told.
 */
export async function reportNow(ctx, grnId, input = {}) {
  const files = input.fileIds?.length ? await assertFiles(ctx, input.fileIds, { purpose: 'grn.' }) : [];
  if (files.some((f) => !/^image\//.test(f.mime))) throw ApiError.badRequest('Attach photos (JPEG, PNG or WebP)');
  const r = await withLease(`procure.report:${ctx.tenantId}:${assertId(String(grnId))}`, 120_000, () => run(ctx, grnId, input, files));
  if (!r.ran) throw ApiError.conflict('A report on this receipt is being made right now: open it again in a moment');
  return r.result;
}

async function run(ctx, grnId, input, files) {
  const t = { tenantId: ctx.tenantId };
  let { grn, po } = await load(ctx, grnId);
  if (input.shipmentId && !grn.shipmentId) {
    if (!(po.shipments || []).some((s) => same(s._id, input.shipmentId))) throw ApiError.badRequest('That dispatch is not on this order');
    await GoodsReceipt.updateOne({ ...t, _id: grn._id, shipmentId: null }, { $set: { shipmentId: assertId(input.shipmentId) } }, { timestamps: false });
    grn = { ...grn, shipmentId: assertId(input.shipmentId) };
  }
  // Serials that are not on the vendor's list go back with the damaged ones: rejected through the inspection, which
  // keeps the receipt's counts, its stock and every unit's history right.
  let pre = await gather(ctx, grn, po);
  let rejected = 0;
  if (input.rejectWrong !== false && pre.wrongPending.length) {
    rejected = pre.wrongPending.length;
    await inspectReceipt(ctx, grnId, { units: pre.wrongPending.map((serial) => ({ serial, result: 'damaged' })), reason: WRONG_SERIAL });
    ({ grn, po } = await load(ctx, grnId));
    pre = await gather(ctx, grn, po);
  }
  const nothing = (g) => !g.damagedBy.size && !g.damagedQty.length && !g.missingBy.size && !g.shortQty.length;
  const explain = async () => {
    const done = await VendorClaim.find({ ...t, receiptId: grn._id, state: { $ne: 'cancelled' } }).select('number').sort({ seq: 1 }).lean();
    return ApiError.conflict(done.length
      ? `Everything to report on ${grn.number} is reported already: ${done.map((c) => c.number).join(', ')}`
      : `Nothing to report on ${grn.number}: no unit is damaged or missing, and no serial number is wrong`);
  };
  if (nothing(pre)) throw await explain();
  // The numbers, taken before the transaction (as raiseClaim does): one claim of each kind that is needed.
  const needsDamage = pre.damagedBy.size > 0 || pre.damagedQty.length > 0;
  const needsShort = pre.missingBy.size > 0 || pre.shortQty.length > 0;
  const nums = {};
  if (needsDamage) nums.damage = await number(ctx.tenantId, 'VC');
  if (needsShort) nums.shortage = await number(ctx.tenantId, 'VC');
  const reportId = new mongoose.Types.ObjectId();
  const now = new Date();
  const out = await withTxn(async (session) => {
    // Touch the receipt first: two reports at once on one receipt wait for each other.
    const fresh = await GoodsReceipt.findOneAndUpdate({ ...t, _id: grn._id }, { $set: { updatedAt: new Date() } }, { session, timestamps: false, returnDocument: 'after' }).lean();
    const order = await PurchaseOrder.findOne({ ...t, _id: fresh.orderId }).session(session).lean();
    const g = await gather(ctx, fresh, order, session);
    if (nothing(g)) throw await explain();
    if ((g.damagedBy.size || g.damagedQty.length) && !nums.damage) throw ApiError.conflict(`${fresh.number} changed a moment ago: press the button again`);
    if ((g.missingBy.size || g.shortQty.length) && !nums.shortage) throw ApiError.conflict(`${fresh.number} changed a moment ago: press the button again`);
    const priceOf = (lineId) => order.items.find((i) => same(i._id, lineId));
    const line = (lineId, name, qty, serials, reason, returned = 0) => ({ lineId, productId: priceOf(lineId)?.productId || null, name, qty, serials: serials?.length ? serials : undefined, unitPrice: priceOf(lineId)?.unitPrice || 0, gstRate: priceOf(lineId)?.gstRate ?? 18, reason: (reason || '').slice(0, 300) || undefined, returned });
    const made = [];
    const sentBack = [];
    const docs = [];
    const base = { tenantId: ctx.tenantId, vendorId: order.vendorId, orderId: order._id, receiptId: fresh._id, reportId, createdBy: ctx.userId, createdByName: ctx.userName, fileIds: files.map((f) => f._id), branchId: fresh.branchId || null };
    if (g.damagedBy.size || g.damagedQty.length) {
      const lines = [
        ...[...g.damagedBy.values()].map((d) => line(d.lineId, d.name, d.serials.length, d.serials, tallyReasons(d.reasons).map((x) => x.reason).join('; '), d.serials.length)),
        ...g.damagedQty.map((d) => line(d.lineId, d.name, d.qty, null, d.reason, d.qty)),
      ];
      const ser = lines.flatMap((l) => l.serials || []);
      docs.push({
        ...base, number: nums.damage.number, seq: nums.damage.seq, kind: 'damage', lines, amount: valueOf(lines),
        note: input.note || undefined, // the claim's view names the claim raised with it (reportId)
        returnedAt: now, returnInfo: { carrier: input.carrier || '', trackingNo: input.trackingNo, note: undefined },
        history: [
          { by: 'company', byName: ctx.userName, action: 'raised', note: 'Reported to the vendor from the goods receipt' },
          { by: 'company', byName: ctx.userName, action: 'goods sent back', note: [input.carrier, input.trackingNo && `tracking ${input.trackingNo}`].filter(Boolean).join(' · ') || 'Recorded as sent back' },
        ],
      });
      sentBack.push(...ser);
    }
    if (g.missingBy.size || g.shortQty.length) {
      const lines = [
        ...[...g.missingBy.values()].map((m) => line(m.lineId, m.name, m.rows.length, m.rows.map((r) => r.serial), 'Listed on your dispatch and did not arrive')),
        ...g.shortQty.map((d) => line(d.lineId, d.name, d.qty, null, 'Less than your dispatch said')),
      ];
      docs.push({
        ...base, number: nums.shortage.number, seq: nums.shortage.seq, kind: 'shortage', lines, amount: valueOf(lines),
        note: input.note || undefined,
        history: [{ by: 'company', byName: ctx.userName, action: 'raised', note: 'Reported to the vendor from the goods receipt' }],
      });
    }
    const created = await VendorClaim.create(docs, { session, ordered: true });
    for (const c of created) made.push(c);

    // The damaged and wrong units leave quarantine: sent back to the vendor.
    if (sentBack.length) {
      const ids = new Map(g.units.filter((u) => u.status === 'quarantined').map((u) => [u.serial, u._id]));
      const res = await SerialUnit.updateMany({ ...t, receiptId: fresh._id, serial: { $in: sentBack }, status: 'quarantined' }, { $set: { status: 'vendor_returned' } }, { session });
      if (res.modifiedCount !== sentBack.length) throw ApiError.conflict('Some of these units are no longer in quarantine: open the receipt again');
      const dmg = created.find((c) => c.kind === 'damage');
      const how = [input.carrier, input.trackingNo].filter(Boolean).join(', ');
      await addEvents(sentBack.flatMap((serial) => [
        { tenantId: ctx.tenantId, unitId: ids.get(serial), serial, kind: 'vendor_claim', partnerId: null, otherId: null, ref: { kind: 'VendorClaim', id: dmg._id, number: dmg.number }, note: 'Damage claimed from the vendor', by: ctx.userId },
        { tenantId: ctx.tenantId, unitId: ids.get(serial), serial, kind: 'returned_to_vendor', partnerId: null, otherId: null, ref: { kind: 'VendorClaim', id: dmg._id, number: dmg.number }, note: how || 'Sent back to the vendor', by: ctx.userId },
      ]), session);
    }
    // What the vendor listed and did not send is missing now (its listing is free), on this receipt's list.
    if (g.missingBy.size) {
      const rows = [...g.missingBy.values()].flatMap((m) => m.rows);
      const expected = rows.filter((r) => r.status === 'expected').map((r) => r._id);
      if (expected.length) await DispatchSerial.updateMany({ ...t, _id: { $in: expected }, status: 'expected' }, { $set: { status: 'missing', live: false, receiptId: fresh._id } }, { session });
      await GoodsReceipt.updateOne({ ...t, _id: fresh._id }, { $addToSet: { missing: { $each: rows.map((r) => r.serial) } } }, { session, timestamps: false });
    }
    return { made, fresh, order, counts: { damaged: sentBack.length + g.damagedQty.reduce((a, d) => a + d.qty, 0), missing: [...g.missingBy.values()].reduce((a, m) => a + m.rows.length, 0) + g.shortQty.reduce((a, d) => a + d.qty, 0), wrong: rejected }, serialsOut: { damaged: sentBack, missing: [...g.missingBy.values()].flatMap((m) => m.rows.map((r) => r.serial)) } };
  });
  if (files.length) await linkFiles(ctx, files, { kind: 'VendorClaim', id: out.made[0]._id });
  const list = out.made.map((c) => `${c.number} (${c.kind === 'damage' ? 'damaged' : 'did not arrive'})`).join(' and ');
  await audit(ctx, 'purchase.claim.report', {
    entity: 'VendorClaim', entityId: out.made[0]._id,
    summary: `Reported to the vendor on ${out.fresh.number} (${out.order.number}): ${out.counts.damaged ? `${out.counts.damaged} damaged or wrong, sent back` : ''}${out.counts.damaged && out.counts.missing ? '; ' : ''}${out.counts.missing ? `${out.counts.missing} did not arrive` : ''}. Claims ${list}`,
  });
  const parts = [out.counts.damaged && `${out.counts.damaged} damaged or wrong`, out.counts.missing && `${out.counts.missing} did not arrive`].filter(Boolean);
  const sample = (arr) => `${few(arr, 5).join(', ')}${arr.length > 5 ? ` and ${arr.length - 5} more` : ''}`;
  const told = await tellPartner(ctx.tenantId, { vendorId: out.order.vendorId }, {
    type: 'portal.claim', title: `${out.fresh.number} from ${ctx.tenantName}: ${parts.join(', ')}`,
    body: [
      `On ${out.order.number}: ${out.made.map((c) => `claim ${c.number} (${c.kind === 'damage' ? `${out.counts.damaged} damaged or wrong, sent back` : `${out.counts.missing} did not arrive`}, ${rs(c.amount)})`).join('; ')}.`,
      out.serialsOut.damaged.length && `Sent back: ${sample(out.serialsOut.damaged)}.`,
      out.serialsOut.missing.length && `Not received: ${sample(out.serialsOut.missing)}.`,
      'Open it to agree or say why not.',
    ].filter(Boolean).join(' '),
    link: portalLink(out.made[0]),
  });
  changed(ctx.tenantId);
  return {
    reportId: String(reportId), receipt: out.fresh.number, order: out.order.number, told,
    sentBack: out.serialsOut.damaged.length, missing: out.counts.missing, damaged: out.counts.damaged, wrong: out.counts.wrong,
    claims: out.made.map((c) => ({ id: String(c._id), number: c.number, kind: c.kind, amount: c.amount, units: c.lines.reduce((a, l) => a + l.qty, 0) })),
  };
}
