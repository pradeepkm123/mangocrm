import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ApiError, ok } from '../../utils/errors.js';
import { sendPdf } from '../../utils/pdf-reply.js';
import { sheetLimiter } from '../../utils/sheet-limit.js';
import { me } from '../partners/common.js';
import * as S from './service.js';
import { mountTradeRoutes } from './trade-routes.js';
import { customerPdfQuery, customerSheetQuery, idParam, portalPdfQuery, portalSheetQuery, vendorPdfQuery, vendorSheetQuery } from './validators.js';

/** Only a vendor's own login (the company's staff and the other partners get 403, the same answer as the rest of the vendor's portal). */
const vendorOnly = (req, _res, next) => {
  try { me(req.ctx, 'vendor'); next(); } catch (e) { next(e); }
};

/**
 * A vendor's login reads ITS OWN account only: the vendor is the one the login belongs to, never a query value. Nothing in the query schema names a vendor,
 * so a request that names one (`vendorId` or `id`) is either its own id (fine) or somebody else's, which is answered as if that vendor did not exist.
 */
const ownVendorOnly = (req, _res, next) => {
  try {
    const own = String(me(req.ctx, 'vendor').vendorId || '');
    for (const key of ['vendorId', 'id']) {
      const asked = req.query[key];
      if (asked !== undefined && String(asked) !== own) throw ApiError.notFound('Vendor not found');
    }
    next();
  } catch (e) { next(e); }
};

/**
 * The ledger of one account as a neutral sheet (design B.3) and as a PDF of the same sheet, for the company's staff and for a vendor's own login:
 *   GET /billing/ledger/customer/:id/sheet|pdf   a distributor's or dealer's account, tally style by default   (Billing: see)
 *   GET /billing/ledger/vendor/:id/sheet|pdf     a vendor's account, account style, the company's books or `books=vendor`   (Vendors: see)
 *   GET /portal/vendor/statement/sheet|pdf       the vendor's own account in the vendor's books, account style   (Money: see, rule in partners/staff.js)
 * The period is a month, a financial year, From and To, or all (default: this financial year). The older JSON ledgers
 * (GET /billing/ledger/customer/:id, .../vendor/:id) are untouched. The partner's own trade-ledger routes are in trade-routes.js.
 */
export default {
  key: 'ledger-sheets',
  feature: 'billing',
  paths: ['/billing/ledger', '/portal/vendor/statement', '/portal/trade/ledger'],
  routes(r) {
    r.get('/billing/ledger/customer/:id/sheet', P('billing.view'), sheetLimiter, validate({ params: idParam, query: customerSheetQuery }), async (req, res) => ok(res, await S.customerSheet(req.ctx, req.params.id, req.valid.query)));
    r.get('/billing/ledger/customer/:id/pdf', P('billing.view'), sheetLimiter, validate({ params: idParam, query: customerPdfQuery }), async (req, res) => {
      const { buffer, name } = await S.customerPdf(req.ctx, req.params.id, req.valid.query);
      sendPdf(res, buffer, name, { download: req.valid.query.download });
    });

    r.get('/billing/ledger/vendor/:id/sheet', P('vendors.view'), sheetLimiter, validate({ params: idParam, query: vendorSheetQuery }), async (req, res) => ok(res, await S.vendorSheet(req.ctx, req.params.id, req.valid.query)));
    r.get('/billing/ledger/vendor/:id/pdf', P('vendors.view'), sheetLimiter, validate({ params: idParam, query: vendorPdfQuery }), async (req, res) => {
      const { buffer, name } = await S.vendorPdf(req.ctx, req.params.id, req.valid.query);
      sendPdf(res, buffer, name, { download: req.valid.query.download });
    });

    r.get('/portal/vendor/statement/sheet', vendorOnly, ownVendorOnly, sheetLimiter, validate({ query: portalSheetQuery }), async (req, res) => ok(res, await S.vendorPortalSheet(req.ctx, req.valid.query)));
    r.get('/portal/vendor/statement/pdf', vendorOnly, ownVendorOnly, sheetLimiter, validate({ query: portalPdfQuery }), async (req, res) => {
      const { buffer, name } = await S.vendorPortalPdf(req.ctx, req.valid.query);
      sendPdf(res, buffer, name, { download: req.valid.query.download });
    });

    mountTradeRoutes(r);
  },
};
