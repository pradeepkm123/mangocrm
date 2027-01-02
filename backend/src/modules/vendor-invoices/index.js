import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { sheetLimiter } from '../../utils/sheet-limit.js';
import { me } from '../partners/common.js';
import { invoiceBody, invoiceParams, pdfQuery } from './validators.js';
import { watchDispatchIndex } from './duplicates.js';
import { getInvoice, saveInvoice, sendInvoicePdf, staffInvoicePdf, vendorInvoicePdf } from './service.js';

// Says in the log, with the dispatches concerned, when the database could not build its one-invoice-per-dispatch rule (duplicates already there).
watchDispatchIndex();

/** Only a vendor's own login (the same answer as the rest of the vendor's portal: the company's staff and other partners get 403). */
const vendorOnly = (req, _res, next) => {
  try { me(req.ctx, 'vendor'); next(); } catch (e) { next(e); }
};

/**
 * The vendor's own tax invoice for a dispatch (design B.6, B.9; modules/vendor-invoices/service.js).
 * The permission of each portal route is its rule in modules/partners/staff.js RULES (the portal guard runs before any route):
 * PUT needs Orders: change (orders.manage), GET and the PDF need Orders: see (orders.view). The company's buyers print it with purchases.view.
 */
export default {
  key: 'vendor-invoices',
  feature: 'billing',
  paths: ['/portal/vendor/orders', '/procure/orders'],
  routes(r) {
    const path = '/portal/vendor/orders/:id/shipments/:shipmentId/invoice';
    r.get(path, vendorOnly, sheetLimiter, validate({ params: invoiceParams }), async (req, res) => ok(res, await getInvoice(req.ctx, req.params.id, req.params.shipmentId)));
    r.put(path, vendorOnly, validate({ params: invoiceParams, body: invoiceBody }), async (req, res) => ok(res, await saveInvoice(req.ctx, req.params.id, req.params.shipmentId, req.body)));
    r.get(`${path}/pdf`, vendorOnly, sheetLimiter, validate({ params: invoiceParams, query: pdfQuery }), async (req, res) => {
      sendInvoicePdf(res, await vendorInvoicePdf(req.ctx, req.params.id, req.params.shipmentId), req.valid.query.download === '1');
    });
    // The company's buyers print a vendor's invoice from the order (the invoice file itself is guarded by services/file-guards.js).
    r.get('/procure/orders/:id/shipments/:shipmentId/invoice/pdf', P('purchases.view'), sheetLimiter, validate({ params: invoiceParams, query: pdfQuery }), async (req, res) => {
      sendInvoicePdf(res, await staffInvoicePdf(req.ctx, req.params.id, req.params.shipmentId), req.valid.query.download === '1');
    });
  },
};
