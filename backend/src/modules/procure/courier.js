import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { PurchaseOrder } from './models.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { emitToTenant } from '../../realtime/socket.js';
import { tellStaff } from '../partners/common.js';
import { tellPartner } from '../partners/notices.js';

/**
 * How a dispatch is coming: the courier's steps (docs/VENDOR_SCM_PLAN.md, the vendor's sale to the
 * company; the owner's words: picked up, in transit, out for delivery, delivered).
 *  - The vendor updates the steps in its portal; the company's buyers can record a step too (for
 *    instance after ringing the courier) and record that the goods reached the warehouse. Each change
 *    is a line in the dispatch's trail (who, when, what), never edited afterwards.
 *  - Nothing here calls a courier. MangoFlo does not track a parcel: the status is what a person on
 *    either side entered, and every screen says so ("updated by the vendor, <time>"). For a well-known
 *    courier the screen also gets a plain link to that courier's own public tracking page.
 *  - Who sees it: the vendor the order belongs to and the company's staff who may see purchasing
 *    (purchases.view). No other vendor, distributor, dealer or customer: the data is on the order, which
 *    every reader of it is held to (partner scope PurchaseOrder; the order routes).
 * Each step is one conditional update of the dispatch, so two clicks at once cannot both win, and
 * a step cannot go back.
 */

/** The steps in order. `side`: who may record it ('vendor' steps may be recorded by either side). */
export const STEPS = [
  { key: 'dispatched', label: 'Dispatched', side: 'vendor' },
  { key: 'picked_up', label: 'Picked up by the courier', side: 'vendor' },
  { key: 'in_transit', label: 'In transit', side: 'vendor' },
  { key: 'out_for_delivery', label: 'Out for delivery', side: 'vendor' },
  { key: 'delivered', label: 'Delivered', side: 'vendor' },
  { key: 'received', label: 'Received by the company', side: 'company' },
];
export const STEP_KEYS = STEPS.map((s) => s.key);
const at = (key) => Math.max(0, STEP_KEYS.indexOf(key || 'dispatched'));
const labelOf = (key) => STEPS[at(key)].label;
export const stepLabel = labelOf;

export const CR = {
  param: z.object({ id: fields.id, shipmentId: fields.id }),
  step: z.object({ status: z.enum(STEP_KEYS), note: z.string().trim().max(300).optional() }),
};

// ---------------------------------------------------------------------------------------------
// Tracking links: each courier's own public page, and only for the couriers below. Some pages take
// the number in the address; the rest are opened and the number is pasted (the screen offers a copy).
// A courier not listed here gets no link.
// ---------------------------------------------------------------------------------------------
const COURIERS = [
  { name: 'Blue Dart', match: /blue\s*-?\s*dart/i, page: 'https://www.bluedart.com/tracking' },
  { name: 'Delhivery', match: /delhivery/i, page: 'https://www.delhivery.com/tracking' },
  { name: 'DTDC', match: /\bdtdc\b/i, page: 'https://www.dtdc.com/in/' },
  { name: 'India Post', match: /india\s*post|speed\s*post/i, page: 'https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx' },
  { name: 'Xpressbees', match: /xpress\s*-?\s*bees/i, page: 'https://www.xpressbees.com/shipment/tracking' },
  { name: 'FedEx', match: /fed\s*-?\s*ex/i, page: 'https://www.fedex.com/fedextrack/', link: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
  { name: 'DHL', match: /\bdhl\b/i, page: 'https://www.dhl.com/in-en/home/tracking.html', link: (n) => `https://www.dhl.com/in-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}` },
  { name: 'UPS', match: /\bups\b|united\s+parcel/i, page: 'https://www.ups.com/track?loc=en_IN', link: (n) => `https://www.ups.com/track?loc=en_IN&tracknum=${n}` },
];
export const COURIER_PAGES = COURIERS.map((c) => ({ name: c.name, page: c.page }));

/** The courier's own tracking page for this dispatch, or null: { label, url, withNumber } (withNumber: the number is already in the link). */
export function trackingLink(carrier, trackingNo) {
  const c = COURIERS.find((x) => x.match.test(String(carrier || '')));
  if (!c) return null;
  const n = encodeURIComponent(String(trackingNo || '').trim().replace(/\s+/g, ''));
  const deep = c.link && n ? c.link(n) : null;
  return { courier: c.name, label: `Open ${c.name}'s tracking page`, url: deep || c.page, withNumber: Boolean(deep) };
}

// ---------------------------------------------------------------------------------------------
// What a reader is shown
// ---------------------------------------------------------------------------------------------

/**
 * The dispatch's courier state as `viewer` ('vendor' or 'company') sees it: the current step, the whole
 * trail (a dispatch made before steps existed starts at Dispatched), when and by whom it was last
 * updated, the link to the courier's page, and the steps the viewer may record next.
 * The vendor is not told which person at the company recorded a step: only that the company did.
 */
export function courierOf(s, viewer, { today = localDate('Asia/Kolkata') } = {}) {
  const status = STEP_KEYS.includes(s.status) ? s.status : 'dispatched';
  const trail = [
    { status: 'dispatched', at: s.at, by: 'vendor', byName: s.byName || '', note: '' },
    ...(s.trail || []).map((t) => ({ status: t.status, at: t.at, by: t.by, byName: t.byName || '', note: t.note || '' })),
  ].map((t) => ({ ...t, label: labelOf(t.status), byName: viewer === 'vendor' && t.by === 'company' ? '' : t.byName }));
  const last = trail[trail.length - 1];
  const done = at(status) >= at('delivered');
  const link = trackingLink(s.carrier, s.trackingNo);
  return {
    status, statusLabel: labelOf(status), trail,
    updatedAt: last.at, updatedBy: last.by,
    // Expected on a day that has passed and not delivered: the screen says it is late.
    late: Boolean(s.expectedOn && s.expectedOn < today && !done),
    track: link,
    next: nextSteps(status, viewer),
  };
}

/** The steps this side may record now: later ones only (the company may also record its own receipt). */
function nextSteps(status, viewer) {
  if (status === 'received') return [];
  return STEPS.filter((x) => at(x.key) > at(status) && (viewer === 'company' || x.side === 'vendor')).map((x) => ({ key: x.key, label: x.label }));
}

// ---------------------------------------------------------------------------------------------
// Recording a step
// ---------------------------------------------------------------------------------------------

const same = (a, b) => a != null && b != null && String(a) === String(b);
const ORDER_LINK = (o) => `/billing?tab=buying&po=${o._id}`;

/** The statuses from which `to` may be recorded: any earlier one, or (with a note) the same one. A dispatch with no status yet is at Dispatched. */
function fromStates(to, withNote) {
  const list = STEP_KEYS.filter((k) => at(k) < at(to) || (withNote && k === to));
  return list.includes('dispatched') ? [...list, null] : list;
}

async function apply(ctx, o, shipment, { by, status, note }) {
  const current = STEP_KEYS.includes(shipment.status) ? shipment.status : 'dispatched';
  const step = STEPS[at(status)];
  if (by === 'vendor' && step.side === 'company') throw ApiError.forbidden('Only the company can record that it received the goods');
  if (by === 'vendor' && current === 'received') throw ApiError.conflict('The company has recorded that it received this dispatch');
  const same_ = status === current;
  if (at(status) < at(current)) throw ApiError.conflict(`This dispatch is already at “${labelOf(current)}”: a step cannot go back`);
  if (same_ && !note) throw ApiError.conflict(`This dispatch is already at “${labelOf(current)}”: add a note to say more`);
  const entry = { status, at: new Date(), by, byName: ctx.userName || '', ...(note ? { note } : {}) };
  const r = await PurchaseOrder.updateOne(
    {
      tenantId: ctx.tenantId, _id: o._id, vendorId: o.vendorId,
      shipments: { $elemMatch: { _id: shipment._id, status: { $in: fromStates(status, Boolean(note)) } } },
    },
    { $set: { 'shipments.$[s].status': status }, $push: { 'shipments.$[s].trail': entry } },
    // Not an edit of the order itself: its own "changed a moment ago" checks (a dispatch, an answer) stay as they were.
    { arrayFilters: [{ 's._id': shipment._id }], timestamps: false },
  );
  if (!r.modifiedCount) throw ApiError.conflict('This dispatch changed a moment ago: open it again');
  return { step, entry, current };
}

async function find(ctx, orderId, shipmentId, extra = {}) {
  const o = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(orderId), ...extra }).lean();
  if (!o) throw ApiError.notFound('Purchase order not found');
  const s = (o.shipments || []).find((x) => same(x._id, shipmentId));
  if (!s) throw ApiError.notFound('Dispatch not found');
  return { o, s };
}

const how = (s) => `${s.carrier}${s.trackingNo ? `, ${s.trackingNo}` : ''}`;

/** The vendor records a step on one of its own dispatches; the company's buyers are told at once. */
export async function vendorRecords(ctx, orderId, shipmentId, input) {
  if (ctx.partner?.kind !== 'vendor' || !ctx.partner.vendorId) throw ApiError.forbidden('Not available for your account');
  const { o, s } = await find(ctx, orderId, shipmentId, { vendorId: ctx.partner.vendorId });
  const { step } = await apply(ctx, o, s, { by: 'vendor', status: input.status, note: input.note });
  await audit(ctx, 'portal.order.courier', { entity: 'PurchaseOrder', entityId: o._id, summary: `${ctx.partner.name} updated the dispatch of ${o.number} (${how(s)}): ${step.label}${input.note ? `. ${input.note}` : ''}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  await tellStaff(ctx.tenantId, 'purchases.view', {
    type: 'purchase.courier', title: `${o.number}: ${step.label}`,
    body: `${ctx.partner.name} says the parcel (${how(s)}) is now: ${step.label.toLowerCase()}${input.note ? `. ${input.note}` : ''}. Updated by the vendor, not read from the courier.`,
    link: ORDER_LINK(o),
    ...(o.branchId ? { branchId: o.branchId } : {}), // the order's branch: the buyers of another branch are not told
  });
}

/** The company records a step (the vendor is told): after ringing the courier, or that the goods reached the warehouse. */
export async function companyRecords(ctx, orderId, shipmentId, input) {
  const { o, s } = await find(ctx, orderId, shipmentId);
  const { step } = await apply(ctx, o, s, { by: 'company', status: input.status, note: input.note });
  await audit(ctx, 'purchase.order.courier', { entity: 'PurchaseOrder', entityId: o._id, summary: `Recorded on ${o.number} (${how(s)}): ${step.label}${input.note ? `. ${input.note}` : ''}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  await tellPartner(ctx.tenantId, { vendorId: o.vendorId }, {
    type: 'portal.courier', title: `${o.number}: ${step.label}`,
    body: `${ctx.tenantName} recorded that your dispatch (${how(s)}) is now: ${step.label.toLowerCase()}${input.note ? `. ${input.note}` : ''}.`,
    link: `/portal/orders/${o._id}`,
  });
  return o._id;
}

/**
 * Goods were received against this dispatch (a goods receipt names it): it has reached the warehouse.
 * Never fails what it is called from; a dispatch already received stays as it is.
 */
export async function markReceived(ctx, orderId, shipmentId, receiptNumber) {
  try {
    if (!shipmentId) return;
    const { o, s } = await find(ctx, orderId, shipmentId);
    if (s.status === 'received') return;
    await apply(ctx, o, s, { by: 'company', status: 'received', note: receiptNumber ? `Goods receipt ${receiptNumber}` : undefined });
    await tellPartner(ctx.tenantId, { vendorId: o.vendorId }, {
      type: 'portal.courier', title: `${o.number}: ${labelOf('received')}`,
      body: `${ctx.tenantName} received your dispatch (${how(s)})${receiptNumber ? `: goods receipt ${receiptNumber}` : ''}.`,
      link: `/portal/orders/${o._id}`,
    });
  } catch {
    // The receipt is the record that matters; the courier line is a convenience.
  }
}
