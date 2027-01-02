import { z } from 'zod';
import { fields } from '../../validators/index.js';
import mongoose from 'mongoose';
import { Vendor, Purchase } from '../billing-plus/model.js';
import { SerialUnit } from '../partners/model.js';
import { addEvents, tellStaff } from '../partners/common.js';
import { tellPartner, rs } from '../partners/notices.js';
import { DispatchSerial, GoodsReceipt, PurchaseOrder, VendorClaim, VendorNote } from './models.js';
import { serialKey } from './dispatch.js';
import { receiveLine } from './inspect.js';
import { number, receiveGoods, settleOrderStatus } from './service.js';
import { createNote } from './credit.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { withTxn } from '../../services/billing.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';

/**
 * Shortage and damage claims to vendors (docs/VENDOR_SCM_PLAN.md, phase 5; CHANNEL_NETWORK_PLAN
 * phase E2), raised from a goods receipt:
 *  - shortage: serials the vendor listed that did not come (the receipt's missing list), or, for goods
 *    without serials, less than its dispatch said;
 *  - damage: units in quarantine from the receipt, or a damaged quantity, with the photos.
 * The vendor acknowledges or disputes it in its portal. Staff settle it by a replacement (received
 * against the claim, and inspected like any receipt), by a debit note (damage only: it settles when
 * approved), or, for a shortage, as not coming: bills are made from what arrived, so it was never
 * billed. Damaged goods sent back to the vendor are recorded, and those units can never be sent to a
 * partner. Money is integer paise; every step is in the claim's history.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const serial = z.string().trim().min(1).max(80);
const qty = z.coerce.number().positive().max(1e6);
const r3 = (n) => Math.round(n * 1000) / 1000;
const same = (a, b) => a != null && b != null && String(a) === String(b);
const list = (arr, n = 10) => `${arr.slice(0, n).join(', ')}${arr.length > n ? ` and ${arr.length - n} more` : ''}`;
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'billing' });
const ACTIVE = ['open', 'acknowledged', 'disputed'];
const KIND = { shortage: 'Shortage', damage: 'Damage' };
const portalLink = (c) => `/portal/claims/${c._id}`;

export const CL = {
  raise: z.object({
    receiptId: id,
    kind: z.enum(['shortage', 'damage']),
    lines: z.array(z.object({ lineId: id, qty: qty.optional(), serials: z.array(serial).max(2000).optional() })).min(1).max(100),
    note: z.string().trim().max(1000).optional(),
    fileIds: z.array(id).max(10).optional(),
  }),
  list: z.object({
    state: z.enum(['active', 'open', 'acknowledged', 'disputed', 'settled', 'cancelled']).optional(),
    vendorId: id.optional(),
    receiptId: id.optional(),
    page: z.coerce.number().int().min(1).max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
  replacement: z.object({
    items: z.array(z.object({ lineId: id, qty, ...receiveLine })).min(1).max(100),
    inspection: z.boolean().optional(),
    challanNo: z.string().trim().max(60).optional(),
    note: z.string().trim().max(500).optional(),
    receivedAt: fields.when.optional(),
  }),
  // The debit note: the claim's value with GST, unless another amount (rupees, with GST) is agreed.
  debitNote: z.object({
    amount: z.coerce.number().positive().max(1e9).transform((v) => Math.round(v * 100)).optional(),
    reason: z.string().trim().max(500).optional(),
  }),
  short: z.object({ note: z.string().trim().min(3, 'Say what was agreed').max(500) }),
  returned: z.object({ carrier: z.string().trim().min(1, 'How it was sent').max(80), trackingNo: z.string().trim().max(80).optional(), note: z.string().trim().max(500).optional() }),
  cancel: z.object({ note: z.string().trim().min(3, 'Say why').max(500) }),
  answer: z.object({ answer: z.enum(['acknowledged', 'disputed']), note: z.string().trim().max(500).optional() })
    .refine((v) => v.answer !== 'disputed' || (v.note || '').length >= 3, { message: 'Say why you dispute it', path: ['note'] }),
};

const valueOf = (lines) => lines.reduce((a, l) => {
  const base = Math.round(l.qty * (l.unitPrice || 0));
  return a + base + Math.round((base * (l.gstRate ?? 18)) / 100);
}, 0);

// ------------------------------------------------------------------------------------------------
// Raising

/** What of a receipt is claimed already (claims not cancelled): serials, and quantities per line. */
export async function claimedOn(ctx, receiptId, session) {
  const rows = await VendorClaim.find({ tenantId: ctx.tenantId, receiptId, state: { $ne: 'cancelled' } }).select('kind lines').session(session).lean();
  const serials = { shortage: new Set(), damage: new Set() };
  const qtyOf = { shortage: new Map(), damage: new Map() };
  for (const c of rows) {
    for (const l of c.lines) {
      for (const s of l.serials || []) serials[c.kind].add(s);
      if (!l.serials?.length) qtyOf[c.kind].set(String(l.lineId), r3((qtyOf[c.kind].get(String(l.lineId)) || 0) + l.qty));
    }
  }
  return { serials, qtyOf };
}

/** The claim's lines, checked against the receipt and what is claimed on it already. */
async function linesOf(ctx, { grn, po, input, session }) {
  const kind = input.kind;
  const { serials: claimedSerials, qtyOf } = await claimedOn(ctx, grn._id, session);
  const shipment = grn.shipmentId ? (po.shipments || []).find((s) => same(s._id, grn.shipmentId)) : null;
  const lines = [];
  for (const l of input.lines) {
    const orderLine = po.items.find((i) => same(i._id, l.lineId));
    if (!orderLine) throw ApiError.badRequest('That line is not on this order');
    if (lines.some((x) => same(x.lineId, l.lineId))) throw ApiError.badRequest(`${orderLine.name} is listed twice: put it on one line`);
    const item = grn.items.find((i) => same(i.lineId, l.lineId));
    const serials = [...new Set((l.serials || []).map(serialKey).filter(Boolean))];
    let q;
    if (serials.length) {
      if (l.qty && Math.abs(l.qty - serials.length) > 1e-9) throw ApiError.badRequest(`${orderLine.name}: ${l.qty} but ${serials.length} serial numbers`);
      if (kind === 'shortage') {
        const notMissing = serials.filter((s) => !(grn.missing || []).includes(s));
        if (notMissing.length) throw ApiError.badRequest(`Not missing on ${grn.number}: ${list(notMissing)}`);
        const rows = await DispatchSerial.find({ tenantId: ctx.tenantId, orderId: po._id, serial: { $in: serials } }).select('serial lineId').session(session).lean();
        const other = rows.filter((x) => !same(x.lineId, l.lineId)).map((x) => x.serial);
        if (other.length) throw ApiError.badRequest(`Listed for another line, not ${orderLine.name}: ${list(other)}`);
      } else {
        const notHere = serials.filter((s) => !(item?.serials || []).includes(s));
        if (notHere.length) throw ApiError.badRequest(`Not received as ${orderLine.name} on ${grn.number}: ${list(notHere)}`);
        const units = await SerialUnit.find({ tenantId: ctx.tenantId, receiptId: grn._id, serial: { $in: serials } }).select('serial status').session(session).lean();
        const fine = serials.filter((s) => units.find((u) => u.serial === s)?.status !== 'quarantined');
        if (fine.length) throw ApiError.badRequest(`Not in quarantine: ${list(fine)}. Inspect them and mark them damaged first.`);
      }
      const again = serials.filter((s) => claimedSerials[kind].has(s));
      if (again.length) throw ApiError.conflict(`Claimed already: ${list(again)}`);
      q = serials.length;
    } else {
      if (!l.qty) throw ApiError.badRequest(`${orderLine.name}: enter the quantity, or the serial numbers`);
      let avail;
      if (kind === 'damage') {
        if (item?.serials?.length) throw ApiError.badRequest(`${orderLine.name} has serial numbers: claim the units in quarantine`);
        if (!grn.inspection || !item) throw ApiError.badRequest(`Nothing of ${orderLine.name} was marked damaged on ${grn.number}`);
        avail = r3((item.damaged || 0) - (qtyOf.damage.get(String(l.lineId)) || 0));
      } else {
        // Less than the vendor's dispatch said: only with the dispatch chosen at the receipt.
        const sent = shipment?.lines?.find((x) => same(x.lineId, l.lineId));
        if (!sent) throw ApiError.badRequest(`${orderLine.name}: choose the vendor's dispatch at the receipt to claim a shortage by quantity`);
        if (sent.serialCount > 0) throw ApiError.badRequest(`${orderLine.name}: the vendor listed its serial numbers, so claim the missing ones`);
        avail = r3(sent.qty - (item?.qty || 0) - (qtyOf.shortage.get(String(l.lineId)) || 0));
      }
      if (l.qty > avail + 1e-9) throw ApiError.badRequest(avail > 0 ? `${orderLine.name}: up to ${avail} to claim` : `${orderLine.name}: nothing left to claim`);
      q = r3(l.qty);
    }
    lines.push({ lineId: orderLine._id, productId: orderLine.productId || null, name: orderLine.name, qty: q, serials: serials.length ? serials : undefined, unitPrice: orderLine.unitPrice || 0, gstRate: orderLine.gstRate ?? 18 });
  }
  return lines;
}

/**
 * Raises a claim on a receipt. One claim per unit (or per quantity): checked in the transaction, which
 * touches the receipt first, so two claims raised at once on one receipt cannot both claim the same goods.
 */
export async function raiseClaim(ctx, input) {
  const files = input.fileIds?.length ? await assertFiles(ctx, input.fileIds, { purpose: 'grn.' }) : [];
  if (files.some((f) => !/^image\//.test(f.mime))) throw ApiError.badRequest('Attach photos (JPEG, PNG or WebP)');
  const kind = input.kind;
  const { seq, number: num } = await number(ctx.tenantId, 'VC');
  const { c, grn, po, lines, amount } = await withTxn(async (session) => {
    const grn = await GoodsReceipt.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: assertId(input.receiptId) },
      { $set: { updatedAt: new Date() } },
      { session, timestamps: false, returnDocument: 'after' },
    ).lean();
    if (!grn) throw ApiError.notFound('Goods receipt not found');
    const po = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: grn.orderId }).session(session).lean();
    if (!po) throw ApiError.notFound('Purchase order not found');
    const lines = await linesOf(ctx, { grn, po, input, session });
    const amount = valueOf(lines);
    const [doc] = await VendorClaim.create([{
      tenantId: ctx.tenantId, number: num, seq, kind, vendorId: po.vendorId, orderId: po._id, receiptId: grn._id, lines, amount,
      note: input.note, fileIds: files.map((f) => f._id), branchId: grn.branchId || null,
      history: [{ by: 'company', byName: ctx.userName, action: 'raised', note: input.note }],
      createdBy: ctx.userId, createdByName: ctx.userName,
    }], { session });
    if (kind === 'damage') {
      const all = lines.flatMap((l) => l.serials || []);
      if (all.length) {
        const units = await SerialUnit.find({ tenantId: ctx.tenantId, receiptId: grn._id, serial: { $in: all } }).select('serial').session(session).lean();
        await addEvents(units.map((u) => ({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'vendor_claim', partnerId: null, otherId: null, ref: { kind: 'VendorClaim', id: doc._id, number: num }, note: 'Damage claimed from the vendor', by: ctx.userId })), session);
      }
    }
    return { c: doc, grn, po, lines, amount };
  });
  if (files.length) await linkFiles(ctx, files, { kind: 'VendorClaim', id: c._id });
  const units = lines.reduce((a, l) => a + l.qty, 0);
  await audit(ctx, 'purchase.claim.raise', { entity: 'VendorClaim', entityId: c._id, summary: `Raised ${kind} claim ${num} on ${grn.number} (${po.number}): ${units} unit${units === 1 ? '' : 's'}, ${rs(amount)}` });
  await tellPartner(ctx.tenantId, { vendorId: po.vendorId }, {
    type: 'portal.claim', title: `${KIND[kind]} claim ${num} from ${ctx.tenantName}`,
    body: `On ${po.number}: ${lines.map((l) => `${l.qty} ${l.name}`).join(', ')} (${rs(amount)}). Open it to acknowledge it or say why not.`,
    link: portalLink(c),
  });
  changed(ctx.tenantId);
  return getClaim(ctx, c._id);
}

// ------------------------------------------------------------------------------------------------
// Reading

/**
 * The photos of a claim: its own, and the inspection's photos of the units and quantities it claims.
 * Read as the company: the caller has checked the claim is the reader's (staff, or its own vendor),
 * and a vendor may not read the serial register or the files themselves.
 */
const photosOf = (ctx, c) => asCompany(async () => {
  const ids = [...(c.fileIds || [])];
  if (c.kind === 'damage') {
    const all = c.lines.flatMap((l) => l.serials || []);
    const [units, grn] = await Promise.all([
      all.length ? SerialUnit.find({ tenantId: ctx.tenantId, receiptId: c.receiptId, serial: { $in: all } }).select('quality.fileIds').lean() : [],
      GoodsReceipt.findOne({ tenantId: ctx.tenantId, _id: c.receiptId }).select('items.lineId items.fileIds').lean(),
    ]);
    ids.push(...units.flatMap((u) => u.quality?.fileIds || []));
    for (const l of c.lines) if (!l.serials?.length) ids.push(...(grn?.items.find((i) => same(i.lineId, l.lineId))?.fileIds || []));
  }
  const unique = [...new Set(ids.map(String))].map((x) => new mongoose.Types.ObjectId(x));
  const files = await loadFiles(ctx, unique);
  return files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, url: f.url }));
});

async function claimView(ctx, c, { portal = false } = {}) {
  const [order, grn, vendor, note, replacements, files, together] = await Promise.all([
    PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: c.orderId }).select('number').lean(),
    GoodsReceipt.findOne({ tenantId: ctx.tenantId, _id: c.receiptId }).select('number receivedAt').lean(),
    portal ? null : Vendor.findOne({ tenantId: ctx.tenantId, _id: c.vendorId }).select('name').lean(),
    c.noteId ? VendorNote.findOne({ tenantId: ctx.tenantId, _id: c.noteId }).select('number status amount').lean() : null,
    c.receiptIds?.length ? GoodsReceipt.find({ tenantId: ctx.tenantId, _id: { $in: c.receiptIds } }).select('number receivedAt state inspection').sort({ receivedAt: 1 }).lean() : [],
    photosOf(ctx, c),
    // The other claims raised by the same 'Report to vendor now' press (procure/receiving.js).
    c.reportId ? VendorClaim.find({ tenantId: ctx.tenantId, receiptId: c.receiptId, reportId: c.reportId, _id: { $ne: c._id } }).select('number kind').sort({ seq: 1 }).lean() : [],
  ]);
  return {
    id: String(c._id), number: c.number, kind: c.kind, state: c.state, answer: c.answer || null, vendorNote: c.vendorNote || '', answeredAt: c.answeredAt || null,
    orderId: String(c.orderId), orderNumber: order?.number || '', receiptId: String(c.receiptId), receiptNumber: grn?.number || '', receivedAt: grn?.receivedAt || null,
    ...(portal ? {} : { vendorId: String(c.vendorId), vendor: vendor?.name || '' }),
    lines: c.lines.map((l) => ({ lineId: String(l.lineId), name: l.name, qty: l.qty, serials: l.serials || [], unitPrice: l.unitPrice || 0, gstRate: l.gstRate ?? 18, replaced: l.replaced || 0, returned: l.returned || 0, reason: l.reason || '' })),
    together: together.map((x) => ({ id: String(x._id), number: x.number, kind: x.kind })),
    amount: c.amount || 0, note: c.note || '', files,
    settledBy: c.settledBy || null, settledAt: c.settledAt || null,
    debitNote: note ? { id: String(note._id), number: note.number, status: note.status, amount: note.amount } : null,
    replacements: replacements.map((r) => ({ id: String(r._id), number: r.number, receivedAt: r.receivedAt, state: r.state || 'done', inspection: Boolean(r.inspection) })),
    returnedAt: c.returnedAt || null, returnInfo: c.returnedAt ? { carrier: c.returnInfo?.carrier || '', trackingNo: c.returnInfo?.trackingNo || '', note: c.returnInfo?.note || '' } : null,
    // The vendor is not told who at the company did what: only that the company did.
    history: (c.history || []).map((h) => ({ at: h.at, by: h.by, byName: portal && h.by !== 'vendor' ? '' : h.byName || '', action: h.action, note: h.note || '' })),
    createdAt: c.createdAt, createdByName: portal ? '' : c.createdByName || '',
  };
}

/** A claim as a row in a list. */
const claimRow = (c, names) => ({
  id: String(c._id), number: c.number, kind: c.kind, state: c.state, answer: c.answer || null, amount: c.amount || 0, createdAt: c.createdAt,
  orderNumber: names.order.get(String(c.orderId)) || '', receiptNumber: names.receipt.get(String(c.receiptId)) || '', vendor: names.vendor?.get(String(c.vendorId)) || '',
  units: r3(c.lines.reduce((a, l) => a + l.qty, 0)), lines: c.lines.map((l) => ({ name: l.name, qty: l.qty })),
  settledBy: c.settledBy || null, waitingNote: Boolean(c.noteId) && c.state !== 'settled', returnedAt: c.returnedAt || null,
});

async function rows(ctx, f, q, { portal = false } = {}) {
  const limit = q.limit || 25;
  const skip = ((q.page || 1) - 1) * limit;
  const [list, total] = await Promise.all([VendorClaim.find(f).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(), VendorClaim.countDocuments(f)]);
  const [orders, receipts, vendors] = await Promise.all([
    PurchaseOrder.find({ tenantId: ctx.tenantId, _id: { $in: list.map((c) => c.orderId) } }).select('number').lean(),
    GoodsReceipt.find({ tenantId: ctx.tenantId, _id: { $in: list.map((c) => c.receiptId) } }).select('number').lean(),
    portal ? [] : Vendor.find({ tenantId: ctx.tenantId, _id: { $in: list.map((c) => c.vendorId) } }).select('name').lean(),
  ]);
  const names = {
    order: new Map(orders.map((o) => [String(o._id), o.number])),
    receipt: new Map(receipts.map((r) => [String(r._id), r.number])),
    vendor: portal ? null : new Map(vendors.map((v) => [String(v._id), v.name])),
  };
  return { items: list.map((c) => claimRow(c, names)), total, page: q.page || 1, limit };
}

const stateFilter = (s) => (s === 'active' ? { state: { $in: ACTIVE } } : s ? { state: s } : {});

export async function listClaims(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId, ...stateFilter(q.state), ...(q.vendorId ? { vendorId: q.vendorId } : {}), ...(q.receiptId ? { receiptId: q.receiptId } : {}) };
  const [out, active] = await Promise.all([rows(ctx, f, q), VendorClaim.countDocuments({ tenantId: ctx.tenantId, state: { $in: ACTIVE } })]);
  return { ...out, active };
}

async function claimOf(ctx, claimId) {
  const c = await VendorClaim.findOne({ tenantId: ctx.tenantId, _id: assertId(String(claimId)) }).lean();
  if (!c) throw ApiError.notFound('Claim not found');
  return c;
}

export async function getClaim(ctx, claimId) {
  return claimView(ctx, await claimOf(ctx, claimId));
}

// ------------------------------------------------------------------------------------------------
// Settling

const tellVendor = (ctx, c, title, body) => tellPartner(ctx.tenantId, { vendorId: c.vendorId }, { type: 'portal.claim', title, body, link: portalLink(c) });

/**
 * The vendor's replacement, received against the claim (a goods receipt with serials and, if chosen,
 * inspection). A shortage's replacement is goods still to come on the order; a damage claim's is free
 * (not billed again). Settled when every line is replaced.
 */
export async function receiveReplacement(ctx, claimId, input) {
  const c = await claimOf(ctx, claimId);
  if (!ACTIVE.includes(c.state)) throw ApiError.conflict(`${c.number} is ${c.state}`);
  if (c.noteId) throw ApiError.conflict(`A debit note is settling ${c.number}`);
  let settled = false;
  const { grn } = await receiveGoods(ctx, c.orderId, input, {
    claim: c,
    inTxn: async (receipt, items, session) => {
      const fresh = await VendorClaim.findOne({ tenantId: ctx.tenantId, _id: c._id }).session(session);
      if (!ACTIVE.includes(fresh.state) || fresh.noteId) throw ApiError.conflict(`${c.number} changed a moment ago: open it again`);
      for (const i of items) {
        const l = fresh.lines.find((x) => same(x.lineId, i.lineId));
        if (!l) throw ApiError.badRequest(`${i.name} is not on ${c.number}`);
        const left = r3(l.qty - (l.replaced || 0));
        if (i.qty > left + 1e-9) throw ApiError.badRequest(left > 0 ? `${i.name}: ${left} left to replace on ${c.number}` : `${i.name} is replaced already`);
        l.replaced = r3((l.replaced || 0) + i.qty);
      }
      fresh.receiptIds.push(receipt._id);
      settled = fresh.lines.every((l) => (l.replaced || 0) >= l.qty - 1e-9);
      fresh.history.push({ by: 'company', byName: ctx.userName, action: settled ? 'settled by replacement' : 'replacement received', note: `${receipt.number}: ${items.map((i) => `${i.qty} ${i.name}`).join(', ')}` });
      if (settled) fresh.set({ state: 'settled', settledBy: 'replacement', settledAt: new Date() });
      await fresh.save({ session });
    },
  });
  await tellVendor(ctx, c, settled ? `${c.number} settled: replacement received` : `Replacement received on ${c.number}`, `${ctx.tenantName} received ${grn.items.map((i) => `${i.qty} ${i.name}`).join(', ')} (${grn.number}).`);
  return getClaim(ctx, c._id);
}

/**
 * A debit note for a damage claim: the claim's value with GST (or the amount agreed), against the
 * order's bill when it is large enough, else on account. It settles the claim when it is approved
 * (at once for the Super Admin). Goods that did not come were never billed, so a shortage is not
 * settled this way.
 */
export async function settleByNote(ctx, claimId, input) {
  const c = await claimOf(ctx, claimId);
  if (c.kind !== 'damage') throw ApiError.badRequest('Goods that did not come were never billed (bills are made from what arrived): settle a shortage by its replacement, or as not coming');
  if (!ACTIVE.includes(c.state)) throw ApiError.conflict(`${c.number} is ${c.state}`);
  if (c.noteId) throw ApiError.conflict(`A debit note is already on ${c.number}`);
  if (c.receiptIds?.length) throw ApiError.conflict(`A replacement was received on ${c.number}: receive the rest of it`);
  const total = input.amount ?? c.amount;
  if (!(total > 0)) throw ApiError.badRequest('Enter the amount of the debit note', { fieldErrors: { amount: 'The amount' } });
  // One GST rate on the note: the claim's own (the lines' weighted rate if they differ).
  const base = c.lines.reduce((a, l) => a + Math.round(l.qty * (l.unitPrice || 0)), 0);
  const tax = c.lines.reduce((a, l) => a + Math.round((Math.round(l.qty * (l.unitPrice || 0)) * (l.gstRate ?? 18)) / 100), 0);
  const gstRate = base > 0 ? Math.round((tax / base) * 10000) / 100 : 18;
  const taxable = Math.round(total / (1 + gstRate / 100));
  const bills = await Purchase.find({ tenantId: ctx.tenantId, orderId: c.orderId, status: { $ne: 'Cancelled' } }).sort({ date: -1 }).select('totals').lean();
  const bill = bills.find((b) => (b.totals?.grandTotal || 0) >= taxable + Math.round((taxable * gstRate) / 100));
  const noteId = new mongoose.Types.ObjectId();
  const reserved = await VendorClaim.updateOne(
    { tenantId: ctx.tenantId, _id: c._id, state: { $in: ACTIVE }, noteId: null, receiptIds: { $size: 0 } },
    { $set: { noteId }, $push: { history: { by: 'company', byName: ctx.userName, action: 'debit note recorded', note: `${rs(total)}${input.reason ? `: ${input.reason}` : ''}` } } },
  );
  if (!reserved.modifiedCount) throw ApiError.conflict(`${c.number} changed a moment ago: open it again`);
  let note;
  try {
    note = await createNote(ctx, {
      kind: 'debit_note', vendorId: String(c.vendorId), purchaseId: bill ? String(bill._id) : undefined, taxable, gstRate,
      reason: input.reason || `Damage claim ${c.number}: ${c.lines.map((l) => `${l.qty} ${l.name}`).join(', ')}`.slice(0, 500),
    }, { claim: c, noteId });
  } catch (e) {
    await VendorClaim.updateOne({ tenantId: ctx.tenantId, _id: c._id, noteId }, { $set: { noteId: null }, $push: { history: { by: 'company', byName: ctx.userName, action: 'debit note not recorded', note: e?.message?.slice(0, 300) } } });
    throw e;
  }
  await audit(ctx, 'purchase.claim.note', { entity: 'VendorClaim', entityId: c._id, summary: `Debit note ${note.number} (${rs(note.amount)}) for claim ${c.number}${note.status === 'approved' ? ', approved' : ', waiting for approval'}` });
  if (note.status === 'approved') await tellVendor(ctx, c, `${c.number} settled by debit note ${note.number}`, `${ctx.tenantName} recorded debit note ${note.number} of ${rs(note.amount)} for this claim.`);
  changed(ctx.tenantId);
  return getClaim(ctx, c._id);
}

/** A shortage that will not come: agreed with the vendor, nothing to bill (bills are made from what arrived). */
export async function closeShort(ctx, claimId, { note }) {
  const c = await claimOf(ctx, claimId);
  if (c.kind !== 'shortage') throw ApiError.badRequest('Only a shortage is closed as not coming');
  const r = await VendorClaim.updateOne(
    { tenantId: ctx.tenantId, _id: c._id, state: { $in: ACTIVE }, noteId: null },
    { $set: { state: 'settled', settledBy: 'short', settledAt: new Date() }, $push: { history: { by: 'company', byName: ctx.userName, action: 'settled: not coming', note } } },
  );
  if (!r.modifiedCount) throw ApiError.conflict(`${c.number} is not open`);
  // Nothing else to come on the order: it is received (or billed), as its journey says. The claim is settled
  // already, so an order too busy to settle its status now does not fail this (settleOrderStatus).
  await settleOrderStatus(ctx, c.orderId);
  await audit(ctx, 'purchase.claim.short', { entity: 'VendorClaim', entityId: c._id, summary: `Closed shortage claim ${c.number} as not coming: ${note}` });
  await tellVendor(ctx, c, `${c.number} closed: not coming`, `${ctx.tenantName}: ${note}. It is not billed.`);
  changed(ctx.tenantId);
  return getClaim(ctx, c._id);
}

/** Damaged goods sent back to the vendor: they leave quarantine and can never be sent to a partner. */
export async function returnToVendor(ctx, claimId, input) {
  const c = await claimOf(ctx, claimId);
  if (c.kind !== 'damage') throw ApiError.badRequest('Only damaged goods are sent back');
  if (c.state === 'cancelled') throw ApiError.conflict(`${c.number} is cancelled`);
  if (c.returnedAt && c.returnInfo?.carrier) throw ApiError.conflict(`The goods of ${c.number} were sent back already`);
  // Recorded as sent back when it was reported (receiving.js) without saying how: the courier is added now.
  if (c.returnedAt) {
    const r = await VendorClaim.updateOne(
      { tenantId: ctx.tenantId, _id: c._id, returnedAt: { $ne: null }, 'returnInfo.carrier': { $in: [null, ''] } },
      { $set: { returnInfo: { carrier: input.carrier, trackingNo: input.trackingNo, note: input.note } }, $push: { history: { by: 'company', byName: ctx.userName, action: 'courier added', note: [input.carrier, input.trackingNo && `tracking ${input.trackingNo}`, input.note].filter(Boolean).join(' · ') } } },
    );
    if (!r.modifiedCount) throw ApiError.conflict(`${c.number} changed a moment ago: open it again`);
    await audit(ctx, 'purchase.claim.return', { entity: 'VendorClaim', entityId: c._id, summary: `Named the courier for the damaged goods of ${c.number}: ${input.carrier}${input.trackingNo ? ` (${input.trackingNo})` : ''}` });
    await tellVendor(ctx, c, `Courier for the goods sent back on ${c.number}`, `By ${input.carrier}${input.trackingNo ? `, tracking ${input.trackingNo}` : ''}${input.note ? `. ${input.note}` : ''}.`);
    changed(ctx.tenantId);
    return getClaim(ctx, c._id);
  }
  const now = new Date();
  await withTxn(async (session) => {
    const fresh = await VendorClaim.findOne({ tenantId: ctx.tenantId, _id: c._id, returnedAt: null, state: { $ne: 'cancelled' } }).session(session);
    if (!fresh) throw ApiError.conflict(`${c.number} changed a moment ago: open it again`);
    const all = fresh.lines.flatMap((l) => l.serials || []);
    if (all.length) {
      const units = await SerialUnit.find({ tenantId: ctx.tenantId, receiptId: c.receiptId, serial: { $in: all }, status: 'quarantined' }).select('serial').session(session).lean();
      if (units.length !== all.length) throw ApiError.conflict('Some of these units are no longer in quarantine: open the claim again');
      await SerialUnit.updateMany({ tenantId: ctx.tenantId, _id: { $in: units.map((u) => u._id) }, status: 'quarantined' }, { $set: { status: 'vendor_returned' } }, { session });
      await addEvents(units.map((u) => ({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'returned_to_vendor', partnerId: null, otherId: null, ref: { kind: 'VendorClaim', id: c._id, number: c.number }, note: [input.carrier, input.trackingNo].filter(Boolean).join(', '), by: ctx.userId })), session);
    }
    for (const l of fresh.lines) l.returned = l.qty;
    fresh.set({ returnedAt: now, returnInfo: { carrier: input.carrier, trackingNo: input.trackingNo, note: input.note } });
    fresh.history.push({ by: 'company', byName: ctx.userName, action: 'goods sent back', note: [input.carrier, input.trackingNo && `tracking ${input.trackingNo}`, input.note].filter(Boolean).join(' · ') });
    await fresh.save({ session });
  });
  await audit(ctx, 'purchase.claim.return', { entity: 'VendorClaim', entityId: c._id, summary: `Sent the damaged goods of ${c.number} back by ${input.carrier}${input.trackingNo ? ` (${input.trackingNo})` : ''}` });
  await tellVendor(ctx, c, `Damaged goods of ${c.number} sent back`, `By ${input.carrier}${input.trackingNo ? `, tracking ${input.trackingNo}` : ''}${input.note ? `. ${input.note}` : ''}.`);
  changed(ctx.tenantId);
  return getClaim(ctx, c._id);
}

/** Withdrawn by the company: only while nothing has settled any of it. */
export async function cancelClaim(ctx, claimId, { note }) {
  const c = await claimOf(ctx, claimId);
  if (c.noteId) throw ApiError.conflict(`Cancel the debit note on ${c.number} first`);
  if (c.receiptIds?.length) throw ApiError.conflict(`A replacement was received on ${c.number}: it cannot be cancelled`);
  if (c.returnedAt) throw ApiError.conflict(`The goods of ${c.number} were sent back to the vendor: it cannot be cancelled`);
  const r = await VendorClaim.updateOne(
    { tenantId: ctx.tenantId, _id: c._id, state: { $in: ACTIVE }, noteId: null, receiptIds: { $size: 0 }, returnedAt: null },
    { $set: { state: 'cancelled' }, $push: { history: { by: 'company', byName: ctx.userName, action: 'cancelled', note } } },
  );
  if (!r.modifiedCount) throw ApiError.conflict(`${c.number} is not open`);
  await audit(ctx, 'purchase.claim.cancel', { entity: 'VendorClaim', entityId: c._id, summary: `Cancelled claim ${c.number}: ${note}` });
  await tellVendor(ctx, c, `${c.number} withdrawn`, `${ctx.tenantName}: ${note}.`);
  changed(ctx.tenantId);
  return getClaim(ctx, c._id);
}

// ------------------------------------------------------------------------------------------------
// The vendor's portal

const vendorOfCtx = (ctx) => {
  if (ctx.partner?.kind !== 'vendor' || !ctx.partner.vendorId) throw ApiError.forbidden('Not available for your account');
  return ctx.partner.vendorId;
};

export async function portalClaims(ctx, q = {}) {
  const vid = vendorOfCtx(ctx);
  const f = { tenantId: ctx.tenantId, vendorId: vid, ...stateFilter(q.state) };
  const [out, active] = await Promise.all([rows(ctx, f, q, { portal: true }), VendorClaim.countDocuments({ tenantId: ctx.tenantId, vendorId: vid, state: 'open' })]);
  return { ...out, waiting: active };
}

export async function portalClaim(ctx, claimId) {
  const vid = vendorOfCtx(ctx);
  const c = await VendorClaim.findOne({ tenantId: ctx.tenantId, _id: assertId(claimId), vendorId: vid }).lean();
  if (!c) throw ApiError.notFound('Claim not found');
  return claimView(ctx, c, { portal: true });
}

/** The vendor acknowledges the claim, or disputes it with the reason; it may change its answer until the claim is settled. */
export async function answerClaim(ctx, claimId, input) {
  const vid = vendorOfCtx(ctx);
  const c = await VendorClaim.findOne({ tenantId: ctx.tenantId, _id: assertId(claimId), vendorId: vid }).lean();
  if (!c) throw ApiError.notFound('Claim not found');
  const r = await VendorClaim.updateOne(
    { tenantId: ctx.tenantId, _id: c._id, vendorId: vid, state: { $in: ACTIVE } },
    {
      $set: { state: input.answer, answer: input.answer, vendorNote: input.note || '', answeredAt: new Date() },
      $push: { history: { by: 'vendor', byName: `${ctx.userName || ''}${ctx.partner?.name ? ` (${ctx.partner.name})` : ''}`.trim(), action: input.answer, note: input.note } },
    },
  );
  if (!r.modifiedCount) throw ApiError.conflict(`${c.number} is ${c.state}: it cannot be answered`);
  const word = input.answer === 'acknowledged' ? 'acknowledged' : 'disputed';
  await audit(ctx, 'portal.claim.answer', { entity: 'VendorClaim', entityId: c._id, summary: `${ctx.partner.name} ${word} claim ${c.number}${input.note ? `: ${input.note}` : ''}` });
  await tellStaff(ctx.tenantId, 'purchases.edit', {
    type: 'vendor.claim', title: `${ctx.partner.name} ${word} claim ${c.number}`,
    body: input.note || (word === 'acknowledged' ? 'Settle it by its replacement or a debit note.' : 'Open it to see why.'),
    link: `/billing?tab=buying&claim=${c._id}`,
    ...(c.branchId ? { branchId: c.branchId } : {}), // the claim's branch: the buyers of another branch are not told
  });
  changed(ctx.tenantId);
  return portalClaim(ctx, c._id);
}
