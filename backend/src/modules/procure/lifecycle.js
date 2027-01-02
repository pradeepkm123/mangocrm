import { Vendor } from '../billing-plus/model.js';
import { SerialUnit } from '../partners/model.js';
import { DispatchSerial, GoodsReceipt, PurchaseOrder } from './models.js';

/**
 * A unit's life before the company held it, and the vendor's warranty on it (docs/VENDOR_SCM_PLAN.md
 * phase 7; CHANNEL_NETWORK_PLAN E4). For staff only: the serial search (partners/warranty.js) puts
 * these steps before the unit's own history, and a warranty claim shows whether the vendor's warranty
 * still covers the unit. Partners never see them: they are worked out here, not stored as events.
 */
const same = (a, b) => a != null && b != null && String(a) === String(b);

/** Where the vendor's warranty stands on a day: covered until its end, ended, or none set. */
export function vendorWarrantyState(u, at = new Date()) {
  const w = u?.vendorWarranty;
  if (!w?.endsAt) return { state: 'none', months: null, endsAt: null };
  return { state: new Date(w.endsAt) < new Date(at) ? 'ended' : 'covered', months: w.months || null, endsAt: w.endsAt };
}

/** A claim or case on a unit: the vendor's warranty now, and whether it still ran on the day it was raised. */
export function vendorCover(u, vendorName, raisedAt) {
  const w = vendorWarrantyState(u);
  return { vendor: vendorName || '', ...w, coveredWhenRaised: Boolean(w.endsAt) && new Date(w.endsAt) >= new Date(raisedAt || Date.now()) };
}

/** For the warranty desk: the vendor's warranty on the unit with this serial, when it was bought on a purchase order. */
export async function vendorCoverOf(ctx, serial, raisedAt) {
  const s = String(serial || '').trim().toUpperCase();
  if (s.length < 3) return null;
  const u = await SerialUnit.findOne({ tenantId: ctx.tenantId, serial: { $in: [...new Set([s, s.replace(/\s+/g, '')])] }, vendorId: { $ne: null } }).select('vendorId vendorWarranty').lean();
  if (!u) return null;
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: u.vendorId }).select('name').lean();
  return vendorCover(u, v?.name, raisedAt);
}

/**
 * For a unit bought on a purchase order: the vendor, the order (made, confirmed by the vendor), the
 * vendor's dispatch that listed the serial, the goods receipt, the batch and the inspection; and those
 * steps as history entries ({ at, kind, by, ref, note }) to merge with the unit's own.
 */
export async function vendorLife(ctx, u) {
  if (!u?.vendorId) return { source: null, steps: [] };
  const t = { tenantId: ctx.tenantId };
  const [vendor, po, grn, listed] = await Promise.all([
    Vendor.findOne({ ...t, _id: u.vendorId }).select('name').lean(),
    u.orderId ? PurchaseOrder.findOne({ ...t, _id: u.orderId }).select('number date acceptedAt shipments').lean() : null,
    u.receiptId ? GoodsReceipt.findOne({ ...t, _id: u.receiptId }).select('number receivedAt receivedByName').lean() : null,
    u.orderId ? DispatchSerial.findOne({ ...t, orderId: u.orderId, serial: u.serial }).sort({ createdAt: 1 }).select('shipmentId createdAt').lean() : null,
  ]);
  // The courier and its tracking number are the buyers' (purchases.view): a login that reads the serial search for
  // billing or warranty sees that the vendor listed the unit, not how the parcel travelled.
  const ship = listed && po && ctx.permissions?.has('purchases.view') ? (po.shipments || []).find((s) => same(s._id, listed.shipmentId)) : null;
  const name = vendor?.name || 'The vendor';
  const steps = [
    po && { at: po.date, kind: 'ordered', by: ctx.tenantName || 'The company', ref: po.number, note: '' },
    po?.acceptedAt && { at: po.acceptedAt, kind: 'vendor_confirmed', by: name, ref: po.number, note: '' },
    listed && { at: listed.createdAt, kind: 'vendor_listed', by: name, ref: po?.number || '', note: ship ? [ship.carrier, ship.trackingNo && `tracking ${ship.trackingNo}`].filter(Boolean).join(', ') : '' },
  ].filter(Boolean);
  return {
    source: {
      vendorId: String(u.vendorId), vendor: vendor?.name || '',
      order: po ? { id: String(po._id), number: po.number, date: po.date, confirmedAt: po.acceptedAt || null } : null,
      dispatch: ship ? { carrier: ship.carrier, trackingNo: ship.trackingNo || '', dispatchedOn: ship.dispatchedOn || null, listedAt: listed.createdAt } : null,
      receipt: grn ? { id: String(grn._id), number: grn.number, receivedAt: grn.receivedAt, receivedByName: grn.receivedByName || '' } : null,
      batch: u.batch || '',
      inspection: u.quality?.state ? { state: u.quality.state, reason: u.quality.reason || '', at: u.quality.at || null, byName: u.quality.byName || '' } : null,
      warranty: vendorWarrantyState(u),
    },
    steps,
  };
}
