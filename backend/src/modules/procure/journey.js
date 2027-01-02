import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { Purchase, VendorPayment } from '../billing-plus/model.js';
import { PurchaseRequest, PurchaseOrder, GoodsReceipt, VendorInvoice, VendorQuote, VendorClaim, VendorNote } from './models.js';
import { stepLabel } from './courier.js';
import { moneyOf, orderReads, progressOf } from './payments.js';
import { dayText, rupees } from './words.js';
import { branchLocked } from '../../utils/tenantContext.js';

/**
 * One purchase order's whole journey on one page (docs/CHANNEL_NETWORK_PLAN.md J1; the brief's 4):
 * the requests it came from, the quotes asked for it, the order and the vendor's answer, each
 * dispatch and its invoice, each receipt and inspection, the shortage and damage claims, the bills
 * and every payment, in the order they happened. The stages say how far it has gone. Read only:
 * every step is recorded where it happens, and each links there.
 */
const QUOTE_WORD = { sent: 'asked', quoted: 'quoted', accepted: 'accepted', not_chosen: 'not chosen', rejected: 'turned down', declined: 'declined by the vendor', cancelled: 'withdrawn' };
const CLAIM_WORD = { shortage: 'Shortage claim', damage: 'Damage claim' };
const qtyOf = (items) => items.reduce((a, i) => a + (i.qty || 0), 0);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export async function orderJourney(ctx, id) {
  const t = { tenantId: ctx.tenantId };
  const po = await PurchaseOrder.findOne({ ...t, _id: assertId(id) }).lean();
  if (!po) throw ApiError.notFound('Purchase order not found');
  // The order's own records whichever branch the Super Admin is viewing (the order was read by its id,
  // which crosses branches). Someone held to a branch reads its own and the shared ones only: an order
  // with no branch can have records filed under another branch (the receiver's).
  const all = orderReads();
  // Its bills (and the shortages closed as not coming) in every branch, for how far it has gone: the
  // goods billed in another branch are billed, as billing them again is refused. Someone held to a
  // branch sees such a bill only as "billed in another branch", without its number, amount or link of its
  // own; the order's money below is the same for every reader, so its totals count that bill.
  const every = { allBranches: true };
  const locked = branchLocked();
  const [reqs, quote, receipts, claims, bills, invoices, maker, seenBills, shortClaims] = await Promise.all([
    po.requestIds?.length ? PurchaseRequest.find({ ...t, _id: { $in: po.requestIds } }).lean() : [],
    po.quoteId ? VendorQuote.findOne({ ...t, _id: po.quoteId }).lean() : null,
    GoodsReceipt.find({ ...t, orderId: po._id }).setOptions(all).sort({ receivedAt: 1 }).lean(),
    VendorClaim.find({ ...t, orderId: po._id }).setOptions(all).sort({ createdAt: 1 }).lean(),
    Purchase.find({ ...t, orderId: po._id }).setOptions(every).sort({ date: 1 }).lean(),
    VendorInvoice.find({ ...t, orderId: po._id }).lean(),
    po.createdBy ? User.findOne({ ...t, _id: po.createdBy }).select('name').lean() : null,
    locked ? Purchase.find({ ...t, orderId: po._id }).setOptions(all).select('_id').lean() : null,
    locked ? VendorClaim.find({ ...t, orderId: po._id, kind: 'shortage', state: 'settled', settledBy: 'short' }).setOptions(every).lean() : null,
  ]);
  const seen = seenBills ? new Set(seenBills.map((b) => String(b._id))) : null;
  const shownBills = seen ? bills.filter((b) => seen.has(String(b._id))) : bills;
  // The other vendors asked for the same request (in any round), or at the same time without one, as
  // the Quotes page groups them: not this order's own vendor (asked in an earlier round), nor a quote
  // that became another order (one cancelled before this round, or a later one). And the payments on
  // the order or its bills.
  const peers = quote?.requestId ? { requestId: quote.requestId } : quote?.batchId ? { batchId: quote.batchId } : null;
  const [batch, payments, notes] = await Promise.all([
    peers ? VendorQuote.find({ ...t, ...peers, _id: { $ne: quote._id }, vendorId: { $ne: quote.vendorId }, orderId: { $in: [null, po._id] } }).sort({ createdAt: 1 }).select('number vendorSnapshot status').lean() : [],
    VendorPayment.find({ ...t, $or: [{ orderId: po._id }, ...(shownBills.length ? [{ purchaseId: { $in: shownBills.map((b) => b._id) } }] : [])] }).setOptions(all).sort({ paidAt: 1 }).lean(),
    claims.some((c) => c.noteId) ? VendorNote.find({ ...t, _id: { $in: claims.map((c) => c.noteId).filter(Boolean) } }).lean() : [],
  ]);

  const events = [];
  const add = (at, kind, title, detail = '', link = null, by = '') => at && events.push({ at: new Date(at), kind, title, detail, link, by });
  const lineNames = (items) => items.map((i) => `${i.qty} ${i.name}`).join(', ');

  for (const r of reqs) {
    add(r.createdAt, 'request', `Purchase request ${r.number}`, lineNames(r.items) + (r.reason ? ` · ${r.reason}` : ''), `/billing?tab=buying&pr=${r._id}`, r.source === 'rule' ? 'A reorder rule' : r.requestedByName || '');
    if (r.decidedAt && r.status !== 'cancelled') add(r.decidedAt, 'request', `${r.number} ${r.status === 'rejected' ? 'turned down' : 'approved'}`, r.decisionNote || '', null, r.decidedByName || '');
  }
  if (quote) {
    add(quote.createdAt, 'quote', `Quotation asked: ${quote.number}`, batch.length ? `Also asked: ${batch.map((q) => `${q.vendorSnapshot?.name || 'a vendor'} (${QUOTE_WORD[q.status] || q.status})`).join(', ')}` : '', `/billing?tab=buying&rfq=${quote._id}`, quote.createdByName || '');
    if (quote.quotedAt) add(quote.quotedAt, 'quote', `${po.vendorSnapshot?.name || 'The vendor'} quoted${quote.revision ? ` (revision ${quote.revision})` : ''}`, [quote.totals?.grandTotal != null && `${rupees(quote.totals.grandTotal)} with GST`, quote.deliveryDays != null && `delivery in ${plural(quote.deliveryDays, 'day')}`, quote.validUntil && `valid until ${dayText(quote.validUntil)}`].filter(Boolean).join(' · '), null, quote.quotedByName || '');
    if (quote.decidedAt) add(quote.decidedAt, 'quote', `Quote ${quote.number} accepted`, quote.decisionNote || '', null, quote.decidedByName || '');
  }
  add(po.createdAt, 'order', `Purchase order ${po.number} sent`, `${lineNames(po.items)} · ${rupees(po.totals?.grandTotal)} with GST · ${po.terms === 'advance' ? 'full payment in advance' : po.terms === 'on_delivery' ? 'full payment on delivery' : `on credit, ${po.creditDays || 0} days`}`, null, maker?.name || '');
  if (po.acceptedAt) add(po.acceptedAt, 'vendor', `${po.vendorSnapshot?.name || 'The vendor'} approved the order`, '', null, po.acceptedByName || '');
  if (po.declinedAt) add(po.declinedAt, 'vendor', `${po.vendorSnapshot?.name || 'The vendor'} declined the order`, po.vendorNote || '');
  const invoiceOf = new Map(invoices.map((i) => [String(i._id), i]));
  for (const s of po.shipments || []) {
    const inv = s.invoiceId ? invoiceOf.get(String(s.invoiceId)) : null;
    const qty = (s.lines || []).reduce((a, l) => a + (l.qty || 0), 0);
    add(s.at, 'dispatch', `Dispatched by ${s.carrier}${s.trackingNo ? `, ${s.trackingNo}` : ''}`, [qty && plural(qty, 'item'), s.dispatchedOn && `sent ${dayText(s.dispatchedOn)}`, s.expectedOn && `expected ${dayText(s.expectedOn)}`, inv && `invoice ${inv.number}${inv.amount != null ? ` (${rupees(inv.amount)})` : ''}`, s.note].filter(Boolean).join(' · '), null, s.byName || '');
    // Each courier step after it, as the vendor or the company recorded it (procure/courier.js): the person's own word, never read from a courier.
    // The step a goods receipt made on its own is that receipt (below), so it is not said twice.
    const byReceipt = (t) => t.status === 'received' && receipts.some((g) => String(g.shipmentId || '') === String(s._id));
    for (const t of (s.trail || []).filter((x) => !byReceipt(x))) add(t.at, 'dispatch', `${stepLabel(t.status)}: ${s.carrier}${s.trackingNo ? `, ${s.trackingNo}` : ''}`, [t.by === 'vendor' ? 'Updated by the vendor' : 'Recorded by us', t.note].filter(Boolean).join(' · '), null, t.byName || '');
  }
  for (const g of receipts) {
    const extra = [g.challanNo && `challan ${g.challanNo}`, g.missing?.length && `${g.missing.length} listed but not in the goods`, g.unexpected?.length && `${g.unexpected.length} not on the vendor's list`, g.inspection && (g.state === 'inspecting' ? 'being inspected' : 'inspected')].filter(Boolean);
    const forClaim = g.claimId ? claims.find((c) => String(c._id) === String(g.claimId)) : null;
    add(g.receivedAt, 'receipt', `${forClaim ? `Replacement for ${forClaim.number} received` : 'Goods received'}: ${g.number}`, [lineNames(g.items), ...extra].join(' · '), `/billing?tab=buying&grn=${g._id}`, g.receivedByName || '');
    for (const step of g.inspections || []) add(step.at, 'inspection', `Inspected on ${g.number}`, [step.passed && `${step.passed} passed`, step.damaged && `${step.damaged} damaged`, step.note].filter(Boolean).join(' · '), null, step.byName || '');
  }
  for (const c of claims) {
    add(c.createdAt, 'claim', `${CLAIM_WORD[c.kind]} ${c.number}`, `${plural(qtyOf(c.lines), 'item')}${c.amount ? ` · ${rupees(c.amount)}` : ''}${c.note ? ` · ${c.note}` : ''}`, `/billing?tab=buying&claim=${c._id}`, c.createdByName || '');
    for (const h of (c.history || []).slice(1)) add(h.at, 'claim', `${c.number}: ${h.action}`, h.note || '', null, h.byName || (h.by === 'vendor' ? po.vendorSnapshot?.name : '') || '');
  }
  for (const n of notes) if (n.approvedAt) add(n.approvedAt, 'note', `Debit note ${n.number} approved`, n.amount ? rupees(n.amount) : '');
  for (const b of bills) {
    if (seen && !seen.has(String(b._id))) add(b.createdAt || b.date, 'bill', 'Billed in another branch', b.status === 'Cancelled' ? 'cancelled' : '');
    else add(b.createdAt || b.date, 'bill', `Bill ${b.number} recorded`, [b.billNo && `vendor's bill ${b.billNo}`, rupees(b.totals?.grandTotal), b.status === 'Cancelled' && 'cancelled'].filter(Boolean).join(' · '), `/billing/purchases/${b._id}`);
  }
  for (const p of payments) {
    const bill = p.purchaseId ? shownBills.find((b) => String(b._id) === String(p.purchaseId)) : null;
    add(p.paidAt, 'payment', p.kind === 'note' ? `Settled by a ${p.mode === 'Credit note' ? 'credit' : 'debit'} note` : `Paid ${rupees(p.amount)}`, [p.kind === 'note' && rupees(p.amount), p.kind !== 'note' && p.mode, p.reference, bill ? `on ${bill.number}` : p.purchaseId ? 'on a bill in another branch' : 'as advance on the order'].filter(Boolean).join(' · '));
  }
  events.sort((a, b) => a.at - b.at);

  // Line by line, rounded as the quantities are kept (payments.js progressOf, which orderMoney also
  // uses for what is owed): a shortage closed as not coming is no longer expected, so the order is all
  // in once the rest has come; billed is what its bills (not cancelled) took of its lines.
  const pr = progressOf(po, shortClaims || claims, bills);
  const { received, ordered, short } = pr;
  const cancelled = po.status === 'cancelled';
  const allIn = !cancelled && pr.allIn;
  // What it owes is worked out once for every reader (orderMoney): all in and billed owes its bills, and
  // all in with goods not coming owes what has come, billed or not. The order's own totals, from its bills
  // in every branch, as its stages count them.
  const money = await moneyOf(ctx.tenantId, po, { all: true });
  // A cancelled order stops every stage it had not reached.
  const step = (key, label, done, at, current = false, note = '') => ({ key, label, state: done ? 'done' : cancelled ? 'stopped' : current ? 'current' : 'waiting', at: at || null, note });
  const firstOf = (kind) => events.find((e) => e.kind === kind)?.at || null;
  const lastOf = (kind) => [...events].reverse().find((e) => e.kind === kind)?.at || null;
  const receivedNote = received > 0 && received < ordered ? [`${received} of ${ordered}`, short && `${short} not coming`].filter(Boolean).join(', ') : '';
  // Nothing more will come on it (cancelled, or all in, the rest closed as not coming) so what it is owed
  // is final (its bills, and what has arrived and is not billed yet: orderMoney), and more was paid than
  // that (an advance): the vendor owes the rest back. Worked out once for every reader, in orderMoney.
  const toRecover = money?.toRecover || 0;
  const stages = [
    ...(reqs.length ? [step('request', 'Requested', true, firstOf('request'))] : []),
    ...(quote ? [step('quote', 'Quoted', Boolean(quote.quotedAt), quote.quotedAt)] : []),
    step('order', 'Ordered', true, po.createdAt),
    step('accepted', 'Approved by the vendor', Boolean(po.acceptedAt) || po.vendorState === 'dispatched' || received > 0, po.acceptedAt, po.vendorState === 'sent', po.declinedAt ? 'Declined' : ''),
    step('dispatched', 'Dispatched', (po.shipments || []).length > 0 || received > 0, firstOf('dispatch'), po.vendorState === 'accepted' && !received),
    step('received', 'Received', allIn, lastOf('receipt'), received > 0 && !pr.allIn, receivedNote),
    // Billing is under way once anything received is not billed yet.
    step('billed', 'Billed', pr.billed > 0 && pr.billedAll && allIn, lastOf('bill'), received > 0 && !pr.billedAll),
    step('paid', 'Paid', !cancelled && money?.state === 'paid', lastOf('payment'), (money?.paid || 0) > 0 && money?.state !== 'paid',
      toRecover ? `${rupees(toRecover)} paid ahead, to recover from the vendor` : money?.state === 'overdue' ? 'Overdue' : ''),
  ];
  const openClaims = claims.filter((c) => ['open', 'acknowledged', 'disputed'].includes(c.state)).length;
  return {
    order: { id: String(po._id), number: po.number, status: po.status, vendor: po.vendorSnapshot?.name || '', date: po.date },
    stages, money: money || null, toRecover, openClaims,
    events: events.map((e) => ({ ...e, at: e.at.toISOString() })),
  };
}
