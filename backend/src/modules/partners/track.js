import { z } from 'zod';
import { TradeTransfer } from './model.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { emitToTenant } from '../../realtime/socket.js';
import { sameId, tellStaff } from './common.js';
import { tellPartner } from './notices.js';

/**
 * How a shipment between two sides of the network is coming: the courier's steps, on a sale that has been dispatched
 * (the company to a distributor or dealer, a distributor to one of its dealers).
 *  - The steps are Dispatched, Picked up by the courier, In transit, Out for delivery and Delivered. Either side may
 *    enter one (the seller from the courier's messages, the buyer after ringing the courier); the buyer's receipt
 *    (receiveTransfer) ends the trail with "Received". A step never goes back, and a step said twice needs a note.
 *  - Nothing here calls a courier. MangoFlo does not track a parcel: a step is what a person on either side entered,
 *    and every screen says so. For a well-known courier the screen also gets a plain link to that courier's own page.
 *  - Who sees it: the two sides of the sale, and the company's staff (they see every sale of the network). No other
 *    distributor, dealer or vendor: the steps are on the sale, which every reader is already held to
 *    (the partner scope on TradeTransfer; getTransfer; the routes). A person's name is shown to their own side only
 *    (and to the company's staff): the other side is told "the seller" or "the buyer".
 */

/** The steps in order. `received` is never entered by hand: the buyer's receipt records it. */
export const STEPS = [
  { key: 'dispatched', label: 'Dispatched' },
  { key: 'picked_up', label: 'Picked up by the courier' },
  { key: 'in_transit', label: 'In transit' },
  { key: 'out_for_delivery', label: 'Out for delivery' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'received', label: 'Received by the buyer' },
];
export const STEP_KEYS = STEPS.map((s) => s.key);
const ENTERED = STEP_KEYS.filter((k) => k !== 'received');
const at = (key) => Math.max(0, STEP_KEYS.indexOf(key || 'dispatched'));
const labelOf = (key) => STEPS[at(key)].label;

export const TRACK = {
  step: z.object({ status: z.enum(ENTERED), note: z.string().trim().max(300).optional() }),
};

// A courier's own public tracking page. Only the couriers below get a link; some pages take the number in the
// address, the rest are opened and the number is pasted (the screen offers a copy).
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

/** The courier's own tracking page for this shipment, or null: { courier, label, url, withNumber }. */
export function courierLink(courier, docket) {
  const c = COURIERS.find((x) => x.match.test(String(courier || '')));
  if (!c) return null;
  const n = encodeURIComponent(String(docket || '').trim().replace(/\s+/g, ''));
  const deep = c.link && n ? c.link(n) : null;
  return { courier: c.name, label: `Open ${c.name}'s tracking page`, url: deep || c.page, withNumber: Boolean(deep) };
}

/** Which side of the sale a reader is on: 'seller', 'buyer', or 'staff' (the company's own people). */
export const sideOf = (ctx, t) => (ctx.partner ? (sameId(t.buyerId, ctx.partner.id) ? 'buyer' : 'seller') : 'staff');

/**
 * The shipment's courier state as `viewer` sees it, or null before the dispatch: the step it is at, the whole trail
 * (a shipment dispatched before steps existed starts at Dispatched), the link to the courier's page, whether it is late,
 * and the steps this reader may record next.
 */
export function trackingOf(t, viewer, { today = localDate('Asia/Kolkata') } = {}) {
  const s = t.shipment || {};
  if (!s.dispatchedAt) return null;
  const status = STEP_KEYS.includes(s.status) ? s.status : s.receivedAt ? 'received' : 'dispatched';
  const shown = (by, name) => (viewer === 'staff' || viewer === by ? name || '' : '');
  const trail = [
    { status: 'dispatched', at: s.dispatchedAt, by: 'seller', byName: '', note: '' },
    ...(s.trail || []).map((x) => ({ status: x.status, at: x.at, by: x.by, byName: x.byName || '', note: x.note || '' })),
  ].map((x) => ({ ...x, label: labelOf(x.status), byName: shown(x.by, x.byName) }));
  const last = trail[trail.length - 1];
  const done = at(status) >= at('delivered');
  // Staff record steps only on the company's own sales; a partner on a sale it is a side of.
  const mayRecord = t.state === 'dispatched' && (viewer !== 'staff' || !t.sellerId);
  return {
    viewer, status, statusLabel: labelOf(status), trail,
    updatedAt: last.at, updatedBy: last.by,
    late: Boolean(s.expectedAt && localDate('Asia/Kolkata', new Date(s.expectedAt)) < today && !done),
    track: courierLink(s.courier, s.docket),
    next: mayRecord ? STEPS.filter((x) => ENTERED.includes(x.key) && at(x.key) > at(status)).map((x) => ({ key: x.key, label: x.label })) : [],
  };
}

/** The sale a step is recorded on: a side of it for a partner, the company's own sale for its staff. */
async function saleFor(ctx, id) {
  const base = { tenantId: ctx.tenantId, _id: assertId(id) };
  const t = await TradeTransfer.findOne(ctx.partner ? { ...base, $or: [{ sellerId: ctx.partner.id }, { buyerId: ctx.partner.id }] } : { ...base, sellerId: null });
  if (!t) throw ApiError.notFound('Shipment not found');
  return t;
}

/** The statuses a shipment may be at for `to` to be recorded: any earlier one, or (with a note) the same one. An unset status is Dispatched. */
function fromStates(to, withNote) {
  const list = ENTERED.filter((k) => at(k) < at(to) || (withNote && k === to));
  return list.includes('dispatched') ? [...list, null] : list;
}

/**
 * One side records a step on a dispatched shipment; the other side is told at once. One conditional update, so two
 * clicks at once cannot both win, and a step cannot go back.
 */
export async function recordStep(ctx, id, input) {
  const t = await saleFor(ctx, id);
  if (t.state === 'packed') throw ApiError.conflict('This has not been dispatched yet');
  if (t.state === 'received') throw ApiError.conflict('The buyer has received this shipment');
  if (t.state !== 'dispatched') throw ApiError.conflict(`This sale is ${t.state}`);
  const by = ctx.partner ? sideOf(ctx, t) : 'seller';
  const current = STEP_KEYS.includes(t.shipment?.status) ? t.shipment.status : 'dispatched';
  const { status, note } = input;
  if (at(status) < at(current)) throw ApiError.conflict(`This shipment is already at “${labelOf(current)}”: a step cannot go back`);
  if (status === current && !note) throw ApiError.conflict(`This shipment is already at “${labelOf(current)}”: add a note to say more`);
  const entry = { status, at: new Date(), by, byName: ctx.userName || '', ...(note ? { note } : {}) };
  const r = await TradeTransfer.updateOne(
    { tenantId: ctx.tenantId, _id: t._id, state: 'dispatched', 'shipment.status': { $in: fromStates(status, Boolean(note)) } },
    { $set: { 'shipment.status': status }, $push: { 'shipment.trail': entry } },
    { timestamps: false },
  );
  if (!r.modifiedCount) throw ApiError.conflict('This shipment changed a moment ago: open it again');
  const how = `${t.shipment?.courier || 'the courier'}${t.shipment?.docket ? `, ${t.shipment.docket}` : ''}`;
  const label = labelOf(status);
  await audit(ctx, 'partner.courier', { entity: 'TradeTransfer', entityId: t._id, summary: `Recorded on ${t.number} (${how}): ${label}${note ? `. ${note}` : ''}` });
  const body = `The shipment ${t.number} (${how}) is now: ${label.toLowerCase()}${note ? `. ${note}` : ''}. Entered by the ${by}, not read from the courier.`;
  if (by === 'seller') {
    await tellPartner(ctx.tenantId, { _id: t.buyerId }, { type: 'portal.courier', title: `${t.number}: ${label}`, body, link: `/portal/buying/${t._id}` });
  } else if (t.sellerId) {
    await tellPartner(ctx.tenantId, { _id: t.sellerId }, { type: 'portal.courier', title: `${t.number}: ${label}`, body, link: `/portal/selling/${t._id}` });
  } else {
    await tellStaff(ctx.tenantId, 'billing.view', { type: 'partner.courier', title: `${t.number}: ${label}`, body, link: '/partners' }, { about: t.buyerId });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });
  return t._id;
}
