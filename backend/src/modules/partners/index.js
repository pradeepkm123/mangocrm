import { validate } from '../../middleware/common.js';
import { requirePerm as P, assertId } from '../../middleware/auth.js';
import { ok, ApiError } from '../../utils/errors.js';
import './scopes.js'; // what a partner's portal request may touch (the partner guard)
import './model.js';
import * as S from './service.js';
import * as N from './network.js';
import * as T from './trade.js';
import * as K from './track.js';
import * as ML from './monthly-ledger.js';
import * as O from './orders.js';
import * as R from './retail.js';
import { remindDues } from './dues.js';
import * as W from './warranty.js';
import * as PT from './portal.js';
import * as PP from './product-pages.js';
import * as DL from './dealers.js';
import * as DS from './downstream.js';
import * as SL from './stock-levels.js';
import * as DR from './dealer-sales.js';
import * as TM from './staff.js';
import * as VP from './vendor-profile.js';
import * as VD from './vendor-dashboard.js';
import { V } from './validators.js';
import { seed } from './seed.js';
import { networkDashboard } from './dashboard.js';
import { range as rangeQuery } from '../../validators/index.js';
import * as Q from '../procure/quotes.js';
import * as C from '../procure/credit.js';
import * as D from '../procure/dispatch.js';
import * as CC from '../procure/courier.js';
import * as CL from '../procure/claims.js';
import * as ST from '../procure/sales.js';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import env from '../../config/env.js';
import { MAX_FILE_BYTES } from '../../services/files.service.js';

const invoiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
const portalUploads = rateLimit({ windowMs: 60_000, limit: env.isTest ? 10000 : 30, standardHeaders: 'draft-7', legacyHeaders: false });

const VS = S.S;
const q = (req) => req.valid?.query || req.query;
const pdfOut = (res, name, buf, download) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${name.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
};
const VENDOR = S.requirePartner('vendor');
const PARTNER = S.requirePartner();
const TRADE = S.requirePartner('distributor', 'dealer');
const DIST = S.requirePartner('distributor');
const DEALER = S.requirePartner('dealer');
/** Any one of these permissions (requirePerm needs all of its own). */
const ANY = (...perms) => (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`)));
const pid = (req) => req.ctx.partner.id;
const created = (res, data) => ok(res, data, undefined, 201);

/**
 * The partner network (docs/PARTNER_NETWORK_PLAN.md).
 * - Phase 1: vendors sign in to a portal of their own (the Portal access card on a vendor's page).
 * - Phases 3 to 8: distributors and dealers. Staff (/partners) see the network, send stock to it, take
 *   its orders, returns and warranty claims, search a serial number's history and (the Super Admin)
 *   change who is in it and the warranty rules. A distributor's or dealer's login (/portal/trade)
 *   buys, receives, sells, bills its customers, pays and raises claims, its own records only.
 * A staff login is refused on /portal, a portal login everywhere else (routes/index.js), and the
 * partner guard holds every query of a portal request to the partner's own records.
 */
export default {
  key: 'partners',
  feature: 'billing',
  paths: ['/partners', '/portal'],
  publicRoutes(r) {
    // A product's shared link (product-pages.js): open to anyone who has it.
    const perIp = rateLimit({ windowMs: 60_000, limit: env.isTest ? 100000 : 120, standardHeaders: 'draft-7', legacyHeaders: false });
    r.get('/public/products/:token', perIp, async (req, res) => ok(res, await PP.sharedProduct(req.params.token)));
  },
  routes(r) {
    // ---------------------------------------------------------------- staff: the dashboard's network figures (CHANNEL_NETWORK_PLAN phase D)
    r.get('/partners/dashboard', P('dashboard.view'), ANY('customers.view', 'vendors.view', 'billing.view', 'purchases.view', 'inventory.view', 'warranty.view', 'payments.verify', 'rewards.view'), validate({ query: rangeQuery }),
      async (req, res) => ok(res, await networkDashboard(req.ctx, q(req))));

    // ---------------------------------------------------------------- staff: vendors' portal access (phase 1)
    r.get('/partners/vendors', P('vendors.view'), validate({ query: VS.vendors }), async (req, res) => ok(res, await S.listVendorPartners(req.ctx, q(req))));
    r.get('/partners/vendor/:vendorId', P('vendors.view'), validate({ params: VS.vendorParam }), async (req, res) => ok(res, await S.vendorAccess(req.ctx, req.params.vendorId)));
    r.patch('/partners/vendor/:vendorId', P('vendors.edit'), validate({ params: VS.vendorParam, body: VS.status }), async (req, res) => ok(res, await S.setPartnerStatus(req.ctx, req.params.vendorId, req.body)));
    r.post('/partners/vendor/:vendorId/logins', P('vendors.edit'), validate({ params: VS.vendorParam, body: VS.login }), async (req, res) => created(res, await S.addVendorLogin(req.ctx, req.params.vendorId, req.body)));
    r.patch('/partners/vendor/:vendorId/logins/:userId', P('vendors.edit'), validate({ params: VS.loginParam, body: VS.status }), async (req, res) => ok(res, await S.setLoginStatus(req.ctx, req.params.vendorId, req.params.userId, req.body)));
    r.post('/partners/vendor/:vendorId/logins/:userId/invite', P('vendors.edit'), validate({ params: VS.loginParam }), async (req, res) => ok(res, await S.resendVendorInvite(req.ctx, req.params.vendorId, req.params.userId)));

    // ---------------------------------------------------------------- staff: the network (who, logins, links)
    r.get('/partners/network', P('customers.view'), validate({ query: V.network }), async (req, res) => ok(res, await N.listNetwork(req.ctx, q(req))));
    r.post('/partners/network', P('customers.view'), validate({ body: V.addPartner }), async (req, res) => created(res, await N.addPartner(req.ctx, req.body)));
    r.get('/partners/network/:id', P('customers.view'), validate({ params: V.idParam }), async (req, res) => ok(res, await N.getPartner(req.ctx, req.params.id)));
    r.patch('/partners/network/:id', P('customers.view'), validate({ params: V.idParam, body: V.status }), async (req, res) => ok(res, await N.setNetworkStatus(req.ctx, req.params.id, req.body)));
    r.post('/partners/network/:id/logins', P('customers.view'), validate({ params: V.idParam, body: V.login }), async (req, res) => created(res, await N.addNetworkLogin(req.ctx, req.params.id, req.body)));
    r.patch('/partners/network/:id/logins/:userId', P('customers.view'), validate({ params: V.loginParam, body: V.status }), async (req, res) => ok(res, await N.setNetworkLogin(req.ctx, req.params.id, req.params.userId, req.body)));
    r.post('/partners/network/:id/logins/:userId/invite', P('customers.view'), validate({ params: V.loginParam }), async (req, res) => ok(res, await N.resendNetworkInvite(req.ctx, req.params.id, req.params.userId)));
    r.get('/partners/candidates', P('customers.view'), validate({ query: V.candidates }), async (req, res) => ok(res, await N.candidateCustomers(req.ctx, q(req))));
    r.get('/partners/choices', P('customers.view'), async (req, res) => ok(res, await O.partnerChoices(req.ctx)));
    r.post('/partners/links', P('customers.view'), validate({ body: V.link }), async (req, res) => created(res, await N.addLink(req.ctx, req.body)));
    r.patch('/partners/links/:id', P('customers.view'), validate({ params: V.idParam, body: V.linkUpdate }), async (req, res) => ok(res, await N.updateLink(req.ctx, req.params.id, req.body)));
    // Moving a dealer to another distributor (or to none): what is open first, then the move (Super Admin).
    r.get('/partners/network/:id/reassign', P('customers.view'), validate({ params: V.idParam }), async (req, res) => ok(res, await N.reassignReview(req.ctx, req.params.id)));
    r.post('/partners/network/:id/reassign', P('customers.view'), validate({ params: V.idParam, body: V.reassign }), async (req, res) => ok(res, await N.reassignDealer(req.ctx, req.params.id, req.body)));

    // ---------------------------------------------------------------- staff: stock sent, orders, returns
    // The ledger of every distributor and vendor, month by month (worked out from their statements; monthly-ledger.js).
    r.get('/partners/ledger/months', P('billing.view'), validate({ query: V.ledgerMonths }), async (req, res) => ok(res, await ML.listMonthly(req.ctx, q(req))));
    r.get('/partners/ledger/months/:kind/:id', P('billing.view'), validate({ params: V.ledgerParty, query: V.ledgerOwn }), async (req, res) => ok(res, await ML.partyMonths(req.ctx, req.params.kind, req.params.id, q(req))));
    r.get('/partners/ledger/months/:kind/:id/:month', P('billing.view'), validate({ params: V.ledgerParty }), async (req, res) => ok(res, await ML.partyMonth(req.ctx, req.params.kind, req.params.id, req.params.month)));
    r.get('/partners/transfers', P('billing.view'), validate({ query: V.transfers }), async (req, res) => {
      const x = q(req);
      // seller=company: the company's own sales; seller=<id>: that distributor's; none: every sale in the network ("All in the network" on the Stock sent screen),
      // as a partner's own purchases list reads it (portal.js purchases).
      ok(res, await T.listTransfers(req.ctx, { ...(x.seller === 'company' ? { sellerId: null } : x.seller ? { sellerId: assertId(x.seller) } : {}), ...(x.buyer ? { buyerId: assertId(x.buyer) } : {}) }, x));
    });
    r.post('/partners/transfers', P('billing.create'), validate({ body: V.companySale }), async (req, res) => created(res, await T.sendFromCompany(req.ctx, req.body)));
    r.get('/partners/transfers/:id', P('billing.view'), validate({ params: V.idParam }), async (req, res) => ok(res, await T.getTransfer(req.ctx, req.params.id, {})));
    r.post('/partners/transfers/:id/dispatch', P('billing.edit'), validate({ params: V.idParam, body: V.dispatch }), async (req, res) => ok(res, await T.dispatchTransfer(req.ctx, req.params.id, req.body)));
    // The courier's steps on a dispatched sale of the company's own (track.js): entered by staff, never read from a courier.
    r.post('/partners/transfers/:id/track', P('billing.edit'), validate({ params: V.idParam, body: K.TRACK.step }), async (req, res) => {
      await K.recordStep(req.ctx, req.params.id, req.body);
      ok(res, await T.getTransfer(req.ctx, req.params.id, {}));
    });
    r.post('/partners/transfers/:id/cancel', P('billing.edit'), validate({ params: V.idParam }), async (req, res) => ok(res, await T.cancelTransfer(req.ctx, req.params.id)));
    r.get('/partners/orders', P('billing.view'), validate({ query: V.list }), async (req, res) => ok(res, await O.listOrders(req.ctx, { sellerId: null }, q(req))));
    r.post('/partners/orders/:id/decline', P('billing.create'), validate({ params: V.idParam, body: V.decline }), async (req, res) => ok(res, await O.declineOrder(req.ctx, req.params.id, req.body)));
    r.get('/partners/returns', P('billing.view'), validate({ query: V.list }), async (req, res) => ok(res, await O.listReturns(req.ctx, { sellerId: null }, q(req))));
    // Accepting a company return issues a credit note: the same permission as making one.
    r.post('/partners/returns/:id/decide', P('billing.edit', 'billing.create'), validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await O.decideReturn(req.ctx, req.params.id, req.body)));

    // ---------------------------------------------------------------- staff: downstream sales (CHANNEL_NETWORK_PLAN H2)
    r.get('/partners/downstream', P('billing.view'), validate({ query: V.downstream }), async (req, res) => ok(res, await DS.downstream(req.ctx, q(req))));
    r.get('/partners/downstream/products', P('billing.view'), validate({ query: V.downstream }), async (req, res) => ok(res, await DS.downstreamProducts(req.ctx, q(req))));
    r.get('/partners/downstream/bills', P('billing.view'), validate({ query: V.downBills }), async (req, res) => ok(res, await DS.downstreamBills(req.ctx, q(req))));
    r.get('/partners/downstream/retail', P('billing.view'), validate({ query: V.downRetail }), async (req, res) => ok(res, await DS.downstreamRetail(req.ctx, q(req))));
    r.get('/partners/downstream/stock/:id', P('billing.view'), validate({ params: V.idParam, query: V.downStock }), async (req, res) => ok(res, await DS.downstreamStock(req.ctx, req.params.id, q(req))));

    // ---------------------------------------------------------------- staff: serials, warranty rules, claims
    r.get('/partners/serials/:serial', ANY('billing.view', 'warranty.view'), validate({ params: V.serialParam }), async (req, res) => ok(res, await W.serialSearch(req.ctx, req.params.serial)));
    r.get('/partners/policies', ANY('billing.view', 'warranty.view'), async (req, res) => ok(res, await W.listPolicies(req.ctx)));
    r.put('/partners/policies', P('customers.view'), validate({ body: V.policy }), async (req, res) => ok(res, await W.savePolicy(req.ctx, req.body)));
    r.delete('/partners/policies/:id', P('customers.view'), validate({ params: V.idParam }), async (req, res) => ok(res, await W.removePolicy(req.ctx, req.params.id)));
    r.get('/partners/claims', P('warranty.view'), validate({ query: V.claims }), async (req, res) => {
      const x = q(req);
      ok(res, await W.listClaims(req.ctx, x.side === 'to_me' ? { withId: null } : {}, x, { staff: true }));
    });
    // Accepting opens a warranty case: the same permission as opening one.
    r.post('/partners/claims/:id/accept', P('warranty.edit', 'warranty.create'), validate({ params: V.idParam, body: V.claimAccept }), async (req, res) => ok(res, await W.acceptClaim(req.ctx, req.params.id, req.body)));
    r.post('/partners/claims/:id/reject', P('warranty.edit'), validate({ params: V.idParam, body: V.claimReject }), async (req, res) => ok(res, await W.rejectClaim(req.ctx, req.params.id, req.body)));
    r.post('/partners/claims/:id/resolve', P('warranty.edit'), validate({ params: V.idParam, body: V.claimResolve }), async (req, res) => ok(res, await W.resolveClaim(req.ctx, req.params.id, req.body)));

    // ---------------------------------------------------------------- portal: every partner
    r.get('/portal/me', PARTNER, async (req, res) => ok(res, await S.portalMe(req.ctx)));
    r.patch('/portal/me', PARTNER, validate({ body: VS.me }), async (req, res) => ok(res, await S.updatePortalMe(req.ctx, req.body)));
    // Its own people and their roles (staff.js; users.manage, checked by the portal guard).
    r.get('/portal/team', PARTNER, async (req, res) => ok(res, await TM.team(req.ctx)));
    r.post('/portal/team', PARTNER, validate({ body: TM.TS.member }), async (req, res) => created(res, await TM.addMember(req.ctx, req.body)));
    r.post('/portal/team/roles', PARTNER, validate({ body: TM.TS.role }), async (req, res) => created(res, await TM.createRole(req.ctx, req.body)));
    r.patch('/portal/team/roles/:id', PARTNER, validate({ params: TM.TS.idParam, body: TM.TS.roleUpdate }), async (req, res) => ok(res, await TM.updateRole(req.ctx, req.params.id, req.body)));
    r.delete('/portal/team/roles/:id', PARTNER, validate({ params: TM.TS.idParam }), async (req, res) => ok(res, await TM.removeRole(req.ctx, req.params.id)));
    r.patch('/portal/team/:userId', PARTNER, validate({ params: TM.TS.userParam, body: TM.TS.memberUpdate }), async (req, res) => ok(res, await TM.updateMember(req.ctx, req.params.userId, req.body)));
    r.post('/portal/team/:userId/invite', PARTNER, validate({ params: TM.TS.userParam }), async (req, res) => ok(res, await TM.reinvite(req.ctx, req.params.userId)));

    // ---------------------------------------------------------------- portal: a vendor (phase 1)
    r.get('/portal/vendor/summary', VENDOR, async (req, res) => ok(res, TM.trimVendorSummary(req.ctx, await S.vendorSummary(req.ctx))));
    // The whole overview in one reply: money, orders, dispatches, stock, claims, sales-through and what waits for the login. Each block is
    // worked out and sent only when the login's role may open its page (vendor-dashboard.js); the vendor is the login's own.
    r.get('/portal/vendor/dashboard', VENDOR, async (req, res) => ok(res, await VD.vendorDashboard(req.ctx)));
    // Its own record, read only (no route changes it): details, standing, credit terms, masked bank account, documents.
    r.get('/portal/vendor/profile', VENDOR, async (req, res) => ok(res, await VP.vendorProfile(req.ctx)));
    r.get('/portal/vendor/orders', VENDOR, validate({ query: VS.list }), async (req, res) => ok(res, TM.trimVendorOrders(req.ctx, await S.vendorOrders(req.ctx, q(req)))));
    r.get('/portal/vendor/orders/:id', VENDOR, validate({ params: VS.idParam }), async (req, res) => ok(res, TM.trimVendorOrder(req.ctx, await S.vendorOrder(req.ctx, req.params.id))));
    r.post('/portal/vendor/orders/:id/accept', VENDOR, validate({ params: VS.idParam }), async (req, res) => ok(res, TM.trimVendorOrder(req.ctx, await S.acceptVendorOrder(req.ctx, req.params.id))));
    r.post('/portal/vendor/orders/:id/decline', VENDOR, validate({ params: VS.idParam, body: VS.decline }), async (req, res) => ok(res, TM.trimVendorOrder(req.ctx, await S.declineVendorOrder(req.ctx, req.params.id, req.body))));
    // The vendor's invoice file for a dispatch (PDF or photo, kept in GridFS), sent with the dispatch by its id.
    r.post('/portal/vendor/files', VENDOR, portalUploads, invoiceUpload.single('file'), async (req, res) => created(res, await D.uploadInvoiceFile(req.ctx, req.file)));
    r.post('/portal/vendor/orders/:id/dispatch', VENDOR, validate({ params: VS.idParam, body: VS.dispatch }), async (req, res) => ok(res, TM.trimVendorOrder(req.ctx, await S.dispatchVendorOrder(req.ctx, req.params.id, req.body))));
    // The courier's steps on one of its dispatches (picked up, in transit, out for delivery, delivered): entered by the vendor, never read from a courier.
    r.post('/portal/vendor/orders/:id/shipments/:shipmentId/status', VENDOR, validate({ params: CC.CR.param, body: CC.CR.step }), async (req, res) => {
      await CC.vendorRecords(req.ctx, req.params.id, req.params.shipmentId, req.body);
      ok(res, TM.trimVendorOrder(req.ctx, await S.vendorOrder(req.ctx, req.params.id)));
    });
    // Requests for quotation sent to this vendor: it quotes (and may revise) or declines.
    r.get('/portal/vendor/quotes', VENDOR, validate({ query: Q.QS.page }), async (req, res) => ok(res, await Q.vendorQuotes(req.ctx, q(req))));
    r.get('/portal/vendor/quotes/:id', VENDOR, validate({ params: VS.idParam }), async (req, res) => ok(res, await Q.vendorQuote(req.ctx, req.params.id)));
    r.post('/portal/vendor/quotes/:id/answer', VENDOR, validate({ params: VS.idParam, body: Q.QS.answer }), async (req, res) => ok(res, await Q.answerQuote(req.ctx, req.params.id, req.body)));
    r.post('/portal/vendor/quotes/:id/decline', VENDOR, validate({ params: VS.idParam, body: Q.QS.decline }), async (req, res) => ok(res, await Q.declineQuote(req.ctx, req.params.id, req.body)));
    // Its goods the company sent into its network, and where each unit is now (never the buyer or the price).
    // The company's stock of the products it supplies: balance, available, low and out.
    r.get('/portal/vendor/stock', VENDOR, validate({ query: V.vendorStock }), async (req, res) => ok(res, await SL.vendorStock(req.ctx, q(req))));
    r.get('/portal/vendor/sales-through', VENDOR, validate({ query: ST.ST.list }), async (req, res) => ok(res, await ST.portalSalesThrough(req.ctx, q(req))));
    // Shortage and damage claims from the company: the vendor acknowledges or disputes each.
    r.get('/portal/vendor/claims', VENDOR, validate({ query: CL.CL.list }), async (req, res) => ok(res, await CL.portalClaims(req.ctx, q(req))));
    r.get('/portal/vendor/claims/:id', VENDOR, validate({ params: VS.idParam }), async (req, res) => ok(res, await CL.portalClaim(req.ctx, req.params.id)));
    r.post('/portal/vendor/claims/:id/answer', VENDOR, validate({ params: VS.idParam, body: CL.CL.answer }), async (req, res) => ok(res, await CL.answerClaim(req.ctx, req.params.id, req.body)));
    // The credit it gives the company: its account, the company's requests for more (it decides them) and the notes.
    r.get('/portal/vendor/credit', VENDOR, async (req, res) => ok(res, await C.portalCredit(req.ctx)));
    r.post('/portal/vendor/credit-requests/:id/decide', VENDOR, validate({ params: VS.idParam, body: C.CS.decide }), async (req, res) => ok(res, await C.decideCreditRequest(req.ctx, req.params.id, req.body)));
    r.get('/portal/vendor/bills', VENDOR, validate({ query: VS.bills }), async (req, res) => ok(res, await S.vendorBills(req.ctx, q(req))));
    r.get('/portal/vendor/bills/:id', VENDOR, validate({ params: VS.idParam }), async (req, res) => ok(res, await S.vendorBill(req.ctx, req.params.id)));
    r.get('/portal/vendor/bills/:id/pdf', VENDOR, validate({ params: VS.idParam, query: VS.pdf }), async (req, res) => {
      const { name, buf } = await S.vendorBillPdf(req.ctx, req.params.id);
      pdfOut(res, name, buf, q(req).download === '1');
    });
    r.get('/portal/vendor/payments', VENDOR, validate({ query: VS.list }), async (req, res) => ok(res, await S.vendorPayments(req.ctx, q(req))));
    r.get('/portal/vendor/ledger/months', VENDOR, validate({ query: V.ledgerOwn }), async (req, res) => ok(res, await ML.portalVendorMonths(req.ctx, q(req))));
    r.get('/portal/vendor/ledger/months/:month', VENDOR, validate({ params: V.ledgerMonth }), async (req, res) => ok(res, await ML.portalVendorMonth(req.ctx, req.params.month)));
    r.get('/portal/vendor/statement', VENDOR, validate({ query: VS.statement }), async (req, res) => ok(res, await S.vendorStatement(req.ctx, q(req))));

    // ---------------------------------------------------------------- portal: a distributor or dealer
    r.get('/portal/trade/summary', TRADE, async (req, res) => ok(res, TM.trimTradeSummary(req.ctx, await PT.tradeSummary(req.ctx))));
    r.get('/portal/trade/reports', TRADE, validate({ query: V.reports }), async (req, res) => ok(res, await PT.reports(req.ctx, q(req))));
    // Buying
    r.get('/portal/trade/purchases', TRADE, validate({ query: V.transfers }), async (req, res) => ok(res, await PT.purchases(req.ctx, q(req))));
    r.get('/portal/trade/transfers/:id', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await T.getTransfer(req.ctx, req.params.id, { $or: [{ sellerId: pid(req) }, { buyerId: pid(req) }] })));
    r.post('/portal/trade/transfers/:id/receive', TRADE, validate({ params: V.idParam, body: V.receive }), async (req, res) => ok(res, await T.receiveTransfer(req.ctx, req.params.id, req.body)));
    // The courier's steps on a shipment this partner is a side of (track.js), as the seller or as the buyer.
    r.post('/portal/trade/transfers/:id/track', TRADE, validate({ params: V.idParam, body: K.TRACK.step }), async (req, res) => {
      await K.recordStep(req.ctx, req.params.id, req.body);
      ok(res, await T.getTransfer(req.ctx, req.params.id, { $or: [{ sellerId: pid(req) }, { buyerId: pid(req) }] }));
    });
    r.get('/portal/trade/bills', TRADE, validate({ query: V.bills }), async (req, res) => ok(res, await PT.companyBills(req.ctx, q(req))));
    r.get('/portal/trade/bills/:id/pdf', TRADE, validate({ params: V.idParam, query: V.pdf }), async (req, res) => {
      const { name, buf } = await PT.companyBillPdf(req.ctx, req.params.id);
      pdfOut(res, name, buf, q(req).download === '1');
    });
    r.get('/portal/trade/suppliers', TRADE, async (req, res) => ok(res, await PT.suppliers(req.ctx)));
    r.get('/portal/trade/catalog', TRADE, validate({ query: V.catalog }), async (req, res) => ok(res, await PT.catalog(req.ctx, q(req))));
    r.get('/portal/trade/catalog/:id', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await PP.productPage(req.ctx, req.params.id)));
    r.get('/portal/trade/shelves', TRADE, validate({ query: V.catalog }), async (req, res) => ok(res, await PP.shelves(req.ctx, q(req))));
    r.post('/portal/trade/catalog/:id/favourite', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await PP.setFavourite(req.ctx, req.params.id, true)));
    r.delete('/portal/trade/catalog/:id/favourite', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await PP.setFavourite(req.ctx, req.params.id, false)));
    r.get('/portal/trade/orders', TRADE, validate({ query: V.list }), async (req, res) => {
      const x = q(req);
      if (x.side === 'to_me' && req.ctx.partner.kind !== 'distributor') throw ApiError.forbidden('Not available for your account');
      ok(res, await O.listOrders(req.ctx, x.side === 'to_me' ? { sellerId: pid(req) } : { buyerId: pid(req) }, x));
    });
    r.post('/portal/trade/orders', TRADE, validate({ body: V.order }), async (req, res) => created(res, await O.createOrder(req.ctx, req.body)));
    r.post('/portal/trade/orders/:id/cancel', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await O.cancelOrder(req.ctx, req.params.id)));
    r.post('/portal/trade/orders/:id/decline', DIST, validate({ params: V.idParam, body: V.decline }), async (req, res) => ok(res, await O.declineOrder(req.ctx, req.params.id, req.body)));
    r.get('/portal/trade/returns', TRADE, validate({ query: V.list }), async (req, res) => {
      const x = q(req);
      if (x.side === 'to_me' && req.ctx.partner.kind !== 'distributor') throw ApiError.forbidden('Not available for your account');
      ok(res, await O.listReturns(req.ctx, x.side === 'to_me' ? { sellerId: pid(req) } : { buyerId: pid(req) }, x));
    });
    r.post('/portal/trade/returns', TRADE, validate({ body: V.returnReq }), async (req, res) => created(res, await O.requestReturn(req.ctx, req.body)));
    r.post('/portal/trade/returns/:id/decide', DIST, validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await O.decideReturn(req.ctx, req.params.id, req.body)));
    // Stock
    r.get('/portal/trade/stock', TRADE, validate({ query: V.stock }), async (req, res) => ok(res, await PT.stock(req.ctx, q(req))));
    r.patch('/portal/trade/stock/:productId', TRADE, validate({ params: V.productParam, body: V.lowAt }), async (req, res) => ok(res, await PT.setLowAt(req.ctx, req.params.productId, req.body)));
    r.get('/portal/trade/units', TRADE, validate({ query: V.units }), async (req, res) => ok(res, await W.portalUnits(req.ctx, q(req))));
    // Selling: a distributor to its dealers
    r.get('/portal/trade/dealers', DIST, async (req, res) => ok(res, await PT.dealers(req.ctx)));
    // A distributor adds its own dealers: check the details, then register a new one or ask an unassigned one.
    r.get('/portal/trade/dealers/check', DIST, validate({ query: V.dealerCheck }), async (req, res) => ok(res, await DL.checkDealer(req.ctx, q(req))));
    r.post('/portal/trade/dealers', DIST, validate({ body: V.dealerRegister }), async (req, res) => created(res, await DL.registerDealer(req.ctx, req.body)));
    // What a dealer holds now (balance and available, low and out), and the bills it makes to its customers: the distributor that supplies it only.
    r.get('/portal/trade/dealers/:id/stock', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await SL.dealerStock(req.ctx, req.params.id)));
    r.get('/portal/trade/dealer-retail', DIST, validate({ query: V.dealerRetail }), async (req, res) => ok(res, await DR.listDealerRetail(req.ctx, q(req))));
    r.get('/portal/trade/dealer-retail/:id', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await DR.getDealerRetail(req.ctx, req.params.id)));
    r.get('/portal/trade/dealers/:id/logins', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await DL.dealerLogins(req.ctx, req.params.id)));
    r.post('/portal/trade/dealers/:id/logins', DIST, validate({ params: V.idParam, body: V.login }), async (req, res) => created(res, await DL.addDealerLogin(req.ctx, req.params.id, req.body)));
    r.post('/portal/trade/dealers/:id/logins/:userId/invite', DIST, validate({ params: V.loginParam }), async (req, res) => ok(res, await DL.resendDealerInvite(req.ctx, req.params.id, req.params.userId)));
    r.patch('/portal/trade/dealers/:id', DIST, validate({ params: V.idParam, body: V.terms }), async (req, res) => ok(res, await PT.setDealerTerms(req.ctx, req.params.id, req.body)));
    r.get('/portal/trade/dealer-invites', TRADE, async (req, res) => ok(res, await DL.listInvites(req.ctx)));
    r.post('/portal/trade/dealer-invites', DIST, validate({ body: V.dealerInvite }), async (req, res) => created(res, await DL.inviteDealer(req.ctx, req.body)));
    r.post('/portal/trade/dealer-invites/:id/withdraw', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await DL.withdrawInvite(req.ctx, req.params.id)));
    r.post('/portal/trade/dealer-invites/:id/decide', DEALER, validate({ params: V.idParam, body: V.inviteDecide }), async (req, res) => ok(res, await DL.decideInvite(req.ctx, req.params.id, req.body)));
    r.get('/portal/trade/sales', DIST, validate({ query: V.transfers }), async (req, res) => ok(res, await PT.sales(req.ctx, q(req))));
    r.post('/portal/trade/sales', DIST, validate({ body: V.dealerSale }), async (req, res) => created(res, await T.sellToDealer(req.ctx, req.body)));
    r.post('/portal/trade/sales/:id/dispatch', DIST, validate({ params: V.idParam, body: V.dispatch }), async (req, res) => ok(res, await T.dispatchTransfer(req.ctx, req.params.id, req.body)));
    r.post('/portal/trade/sales/:id/cancel', DIST, validate({ params: V.idParam }), async (req, res) => ok(res, await T.cancelTransfer(req.ctx, req.params.id)));
    // Selling: a dealer to its customers
    r.get('/portal/trade/retail', DEALER, validate({ query: V.retailList }), async (req, res) => ok(res, await R.listRetail(req.ctx, q(req))));
    r.post('/portal/trade/retail', DEALER, validate({ body: V.retail }), async (req, res) => created(res, await R.createRetailSale(req.ctx, req.body)));
    r.get('/portal/trade/retail/:id', DEALER, validate({ params: V.idParam }), async (req, res) => ok(res, await R.getRetail(req.ctx, req.params.id)));
    r.get('/portal/trade/customers', DEALER, validate({ query: V.candidates }), async (req, res) => ok(res, await R.retailCustomers(req.ctx, q(req))));
    // Money
    r.get('/portal/trade/payments', TRADE, validate({ query: V.list }), async (req, res) => ok(res, await PT.payments(req.ctx, q(req))));
    r.post('/portal/trade/payments', DIST, validate({ body: V.payment }), async (req, res) => created(res, await T.recordTradePayment(req.ctx, req.body)));
    r.get('/portal/trade/ledger/months', TRADE, validate({ query: V.ledgerOwn }), async (req, res) => ok(res, await ML.portalTradeMonths(req.ctx, q(req))));
    r.get('/portal/trade/ledger/months/:month', TRADE, validate({ params: V.ledgerMonth }), async (req, res) => ok(res, await ML.portalTradeMonth(req.ctx, req.params.month)));
    r.get('/portal/trade/statement', TRADE, validate({ query: V.statement }), async (req, res) => ok(res, await PT.statement(req.ctx, q(req))));
    // Warranty
    r.get('/portal/trade/serials/:serial', TRADE, validate({ params: V.serialParam }), async (req, res) => ok(res, await W.portalSerial(req.ctx, req.params.serial)));
    r.get('/portal/trade/claims', TRADE, validate({ query: V.claims }), async (req, res) => {
      const x = q(req);
      if (x.side === 'to_me' && req.ctx.partner.kind !== 'distributor') throw ApiError.forbidden('Not available for your account');
      ok(res, await W.listClaims(req.ctx, x.side === 'to_me' ? { supplierId: pid(req) } : { partnerId: pid(req) }, x));
    });
    r.post('/portal/trade/claims', TRADE, validate({ body: V.claim }), async (req, res) => created(res, await W.raiseClaim(req.ctx, req.body)));
    r.post('/portal/trade/claims/:id/forward', DIST, validate({ params: V.idParam, body: V.claimNote }), async (req, res) => ok(res, await W.forwardClaim(req.ctx, req.params.id, req.body)));
    r.post('/portal/trade/claims/:id/reject', DIST, validate({ params: V.idParam, body: V.claimReject }), async (req, res) => ok(res, await W.rejectClaim(req.ctx, req.params.id, req.body)));
  },
  jobs: [
    // A dealer's unsold units start their warranty when the grace period ends (Option A).
    { name: 'partners.warranty', everyMs: 6 * 60 * 60_000, run: ({ tenantId, now }) => W.activateDue({ tenantId, now }) },
    // A bill the buyer owes: told 7, 3 and 1 day(s) before it falls due, on the day, and every week while it is overdue, each step once (19.1; dues.js).
    { name: 'partners.dues', everyMs: 6 * 60 * 60_000, run: ({ tenantId, now }) => remindDues({ tenantId, now }) },
    // From the 1st: each distributor and vendor is told how the month that has just closed ended, once (monthly-ledger.js).
    // Out of stock and low stock: a vendor (the company's stock of its products), the company (a distributor's) and a distributor (a dealer's) are told (stock-levels.js).
    { name: 'partners.stock-levels', everyMs: 15 * 60_000, run: ({ tenantId, now }) => SL.remindStockLevels({ tenantId, now }) },
    { name: 'partners.ledger-months', everyMs: 6 * 60 * 60_000, run: ({ tenantId, now }) => ML.tellMonthEnd({ tenantId, now }) },
  ],
  // The network goes with the billing data when the Super Admin deletes it.
  wipe: [{
    key: 'billing',
    models: ['TradePartner', 'TradeLink', 'DealerInvite', 'StockBalance', 'TradeTransfer', 'TradeOrder', 'TradePayment', 'ReturnNote', 'RetailSale', 'SerialUnit', 'SerialEvent', 'WarrantyPolicy', 'WarrantyClaim'],
  }],
  seed,
};
