import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ApiError, ok } from '../../utils/errors.js';
import { S, billOrder, cancelOrder, cancelRequest, createOrder, createRequest, decideRequest, getOrder, listOrders, listRequests, payOrder, receive, refreshShortOrders, reorderList } from './service.js';
import { QS, acceptQuote, askQuotes, closeQuote, getQuote, listQuotes, quoteVendors, sendRequestToVendor } from './quotes.js';
import { IS, getReceipt, inspectReceipt, listReceipts } from './inspect.js';
import { RV, reportNow, reportPreview, unitsPage } from './receiving.js';
import { CS, applyCreditToBills, approveNote, cancelNote, createNote, getNote, listNotes, raiseCreditRequest, vendorCredit, withdrawCreditRequest } from './credit.js';
import { vendorStockFlow } from './sales.js';
import { CL, cancelClaim, closeShort, getClaim, listClaims, raiseClaim, receiveReplacement, returnToVendor, settleByNote } from './claims.js';
import { orderJourney } from './journey.js';
import { CR, companyRecords } from './courier.js';

const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};
const ASK = anyOf('purchases.create', 'materials.use', 'inventory.adjust');

/**
 * Buying: purchase requests (anyone who uses or keeps stock asks; a buyer approves), purchase
 * orders to vendors, goods receipts that bring the stock in (with serials scanned, and inspection
 * before stock when chosen), and the vendor's bill made from the order (an ordinary purchase in Billing). Also the reorder list: products at their low-stock level
 * with what is already on order.
 */
export default {
  key: 'procure',
  feature: 'billing',
  paths: ['/procure'],
  routes(r) {
    r.get('/procure/requests', anyOf('purchases.view', 'purchases.create', 'materials.use', 'inventory.adjust'), validate({ query: S.list }), async (req, res) => ok(res, await listRequests(req.ctx, req.valid.query)));
    r.post('/procure/requests', ASK, validate({ body: S.request }), async (req, res) => {
      const send = req.body.askVendor && req.body.vendorId;
      // Straight to the vendor is for whoever approves their own requests and orders (the Super Admin).
      if (send && !['settings.manage', 'purchases.create'].every((p) => req.ctx.permissions.has(p))) throw ApiError.forbidden('Only the Super Admin sends a request straight to a vendor');
      const pr = await createRequest(req.ctx, req.body);
      ok(res, send ? await sendRequestToVendor(req.ctx, pr) : pr, undefined, 201);
    });
    r.post('/procure/requests/:id/decide', P('purchases.edit'), validate({ params: S.idParam, body: S.decide }), async (req, res) => ok(res, await decideRequest(req.ctx, req.params.id, req.body)));
    r.post('/procure/requests/:id/cancel', ASK, validate({ params: S.idParam }), async (req, res) => ok(res, await cancelRequest(req.ctx, req.params.id)));

    r.get('/procure/orders', P('purchases.view'), validate({ query: S.list }), async (req, res) => ok(res, await listOrders(req.ctx, req.valid.query)));
    r.post('/procure/orders', P('purchases.create'), validate({ body: S.order }), async (req, res) => ok(res, await createOrder(req.ctx, req.body), undefined, 201));
    r.get('/procure/orders/:id/journey', P('purchases.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await orderJourney(req.ctx, req.params.id)));
    r.get('/procure/orders/:id', P('purchases.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await getOrder(req.ctx, req.params.id)));
    r.post('/procure/orders/:id/cancel', P('purchases.edit'), validate({ params: S.idParam }), async (req, res) => ok(res, await cancelOrder(req.ctx, req.params.id)));
    // The courier's steps on one of the vendor's dispatches, recorded by the company (after ringing the courier, or when the goods reached us).
    r.post('/procure/orders/:id/shipments/:shipmentId/status', anyOf('purchases.edit', 'purchases.create', 'inventory.adjust'), validate({ params: CR.param, body: CR.step }), async (req, res) => {
      await companyRecords(req.ctx, req.params.id, req.params.shipmentId, req.body);
      ok(res, await getOrder(req.ctx, req.params.id));
    });
    r.post('/procure/orders/:id/receive', anyOf('purchases.create', 'inventory.adjust'), validate({ params: S.idParam, body: S.receive }), async (req, res) => ok(res, await receive(req.ctx, req.params.id, req.body)));
    r.post('/procure/orders/:id/bill', P('purchases.create'), validate({ params: S.idParam, body: S.bill }), async (req, res) => ok(res, await billOrder(req.ctx, req.params.id, req.body), undefined, 201));
    // Goods receipts: those waiting for inspection, one receipt's units, and passing or marking damaged.
    r.get('/procure/receipts', anyOf('purchases.view', 'inventory.view'), validate({ query: IS.list }), async (req, res) => ok(res, await listReceipts(req.ctx, req.valid.query)));
    r.get('/procure/receipts/:id', anyOf('purchases.view', 'inventory.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await getReceipt(req.ctx, req.params.id)));
    r.post('/procure/receipts/:id/inspect', anyOf('purchases.create', 'inventory.adjust'), validate({ params: S.idParam, body: IS.inspect }), async (req, res) => ok(res, await inspectReceipt(req.ctx, req.params.id, req.body)));
    // A big receipt a page at a time, and 'Report to vendor now': the claims for what is damaged, wrong or missing, in one press.
    r.get('/procure/receipts/:id/units', anyOf('purchases.view', 'inventory.view'), validate({ params: S.idParam, query: RV.units }), async (req, res) => ok(res, await unitsPage(req.ctx, req.params.id, req.valid.query)));
    r.get('/procure/receipts/:id/report', anyOf('purchases.view', 'inventory.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await reportPreview(req.ctx, req.params.id)));
    r.post('/procure/receipts/:id/report', anyOf('purchases.edit', 'purchases.create', 'inventory.adjust'), validate({ params: S.idParam, body: RV.report }), async (req, res) => ok(res, await reportNow(req.ctx, req.params.id, req.body), undefined, 201));
    // Shortage and damage claims to the vendor, raised from a receipt and settled by a replacement
    // (received like any goods), a debit note (damage), or as not coming (a shortage: never billed).
    r.get('/procure/claims', P('purchases.view'), validate({ query: CL.list }), async (req, res) => ok(res, await listClaims(req.ctx, req.valid.query)));
    r.post('/procure/claims', P('purchases.edit'), validate({ body: CL.raise }), async (req, res) => ok(res, await raiseClaim(req.ctx, req.body), undefined, 201));
    r.get('/procure/claims/:id', P('purchases.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await getClaim(req.ctx, req.params.id)));
    r.post('/procure/claims/:id/replacement', anyOf('purchases.create', 'inventory.adjust'), validate({ params: S.idParam, body: CL.replacement }), async (req, res) => ok(res, await receiveReplacement(req.ctx, req.params.id, req.body)));
    r.post('/procure/claims/:id/debit-note', P('purchases.edit'), validate({ params: S.idParam, body: CL.debitNote }), async (req, res) => ok(res, await settleByNote(req.ctx, req.params.id, req.body)));
    r.post('/procure/claims/:id/short', P('purchases.edit'), validate({ params: S.idParam, body: CL.short }), async (req, res) => ok(res, await closeShort(req.ctx, req.params.id, req.body)));
    r.post('/procure/claims/:id/return', anyOf('purchases.edit', 'inventory.adjust'), validate({ params: S.idParam, body: CL.returned }), async (req, res) => ok(res, await returnToVendor(req.ctx, req.params.id, req.body)));
    r.post('/procure/claims/:id/cancel', P('purchases.edit'), validate({ params: S.idParam, body: CL.cancel }), async (req, res) => ok(res, await cancelClaim(req.ctx, req.params.id, req.body)));
    // Money against the order (advance, on delivery, or towards its bills), as Vendors › Pay needs purchases.edit.
    r.post('/procure/orders/:id/pay', P('purchases.edit'), validate({ params: S.idParam, body: S.pay }), async (req, res) => ok(res, await payOrder(req.ctx, req.params.id, req.body), undefined, 201));

    // Requests for quotation: ask vendors, compare, accept one (it makes the order) or close it.
    r.get('/procure/quotes', P('purchases.view'), validate({ query: QS.list }), async (req, res) => ok(res, await listQuotes(req.ctx, req.valid.query)));
    r.post('/procure/quotes', P('purchases.create'), validate({ body: QS.ask }), async (req, res) => ok(res, await askQuotes(req.ctx, req.body), undefined, 201));
    // Whom to ask: vendors that carry the products' brands first; blocked ones left out.
    r.get('/procure/quote-vendors', P('purchases.create'), validate({ query: QS.vendors }), async (req, res) => ok(res, await quoteVendors(req.ctx, req.valid.query)));
    r.get('/procure/quotes/:id', P('purchases.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await getQuote(req.ctx, req.params.id)));
    r.post('/procure/quotes/:id/accept', P('purchases.create'), validate({ params: S.idParam, body: QS.accept }), async (req, res) => ok(res, await acceptQuote(req.ctx, req.params.id, req.body)));
    r.post('/procure/quotes/:id/close', P('purchases.edit'), validate({ params: S.idParam, body: QS.close }), async (req, res) => ok(res, await closeQuote(req.ctx, req.params.id, req.body)));

    // The credit each vendor gives: its account, requests for more credit (the vendor decides them),
    // money on account put onto bills, and debit and credit notes (settings.manage approves them).
    // The vendor's units received on orders, per product: inspected, in stock, sent into the network and sold.
    r.get('/procure/vendors/:id/stock-flow', anyOf('purchases.view', 'inventory.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await vendorStockFlow(req.ctx, req.params.id)));
    r.get('/procure/vendors/:id/credit', P('vendors.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await vendorCredit(req.ctx, req.params.id)));
    r.post('/procure/vendors/:id/credit-requests', P('vendors.edit'), validate({ params: S.idParam, body: CS.request }), async (req, res) => ok(res, await raiseCreditRequest(req.ctx, req.params.id, req.body), undefined, 201));
    r.post('/procure/credit-requests/:id/withdraw', P('vendors.edit'), validate({ params: S.idParam }), async (req, res) => ok(res, await withdrawCreditRequest(req.ctx, req.params.id)));
    r.post('/procure/vendors/:id/apply-credit', P('purchases.edit'), validate({ params: S.idParam, body: CS.apply }), async (req, res) => ok(res, await applyCreditToBills(req.ctx, req.params.id, req.body)));
    r.get('/procure/vendor-notes', P('purchases.view'), validate({ query: CS.notes }), async (req, res) => ok(res, await listNotes(req.ctx, req.valid.query)));
    r.post('/procure/vendor-notes', P('purchases.edit'), validate({ body: CS.note }), async (req, res) => ok(res, await createNote(req.ctx, req.body), undefined, 201));
    r.get('/procure/vendor-notes/:id', P('purchases.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await getNote(req.ctx, req.params.id)));
    r.post('/procure/vendor-notes/:id/approve', P('settings.manage'), validate({ params: S.idParam }), async (req, res) => ok(res, await approveNote(req.ctx, req.params.id)));
    r.post('/procure/vendor-notes/:id/cancel', P('purchases.edit'), validate({ params: S.idParam, body: CS.cancel }), async (req, res) => ok(res, await cancelNote(req.ctx, req.params.id, req.body)));

    r.get('/procure/reorder', anyOf('purchases.view', 'inventory.view'), async (req, res) => ok(res, await reorderList(req.ctx)));
  },
  // Orders left partly received with nothing more to come (a shortage closed as not coming before the
  // status counted it) are put right.
  jobs: [{ name: 'procure.shortOrders', everyMs: 6 * 3600_000, run: ({ tenantId }) => refreshShortOrders({ tenantId }) }],
};
