import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { sendPdf } from '../../utils/pdf-reply.js';
import { sheetLimiter } from '../../utils/sheet-limit.js';
import { fields } from '../../validators/index.js';
import { me } from '../partners/common.js';
import * as S from './service.js';

const idParam = z.object({ id: fields.id });
const pdfQuery = z.object({ download: z.enum(['0', '1']).optional() });
const q = (req) => req.valid?.query || req.query;

/** Only a distributor's or a dealer's own login (staff, vendors and every other login are refused: the same words as the rest of the trade portal). */
const tradeOnly = (req, _res, next) => {
  try { me(req.ctx, 'distributor', 'dealer'); next(); } catch (e) { next(e); }
};
const pdfReply = (res, { name, buf }, req) => sendPdf(res, buf, name, { download: q(req).download === '1' });

/**
 * The partner's copy of the company's invoice (design B.8): when the company sells to a distributor or a dealer, the buyer sees, prints and
 * downloads the same supplier-format invoice (pictures 88/89) inside its portal, with the company as the seller and its own details as billed-to.
 * The permission of each /portal route is its rule in modules/partners/staff.js RULES (the portal guard runs before any route): a sale's
 * invoice and PDF need Buying, Selling, Stock or Money: see; a bill's invoice needs Money: see. The old GET /portal/trade/bills/:id/pdf
 * (modules/partners) now draws this same paper (partners/portal.js companyBillPdf).
 *   GET /portal/trade/transfers/:id/invoice   { sheet, pdf }   the invoice of a company sale (another partner's, a cancelled one and a
 *   GET /portal/trade/transfers/:id/pdf       the PDF         sale between two partners are 404)
 *   GET /portal/trade/bills/:id/invoice       { sheet, pdf }   an invoice or credit note of the company to this partner (no sale behind it needed)
 *   GET /partners/transfers/:id/invoice       the company's staff (Billing: see) see the partner's copy of a sale exactly as the partner does
 *   GET /partners/transfers/:id/pdf
 */
export default {
  key: 'partner-invoices',
  feature: 'billing',
  paths: ['/portal/trade/transfers', '/portal/trade/bills', '/partners/transfers'],
  routes(r) {
    r.get('/portal/trade/transfers/:id/invoice', tradeOnly, sheetLimiter, validate({ params: idParam }), async (req, res) => ok(res, await S.transferInvoice(req.ctx, req.params.id)));
    r.get('/portal/trade/transfers/:id/pdf', tradeOnly, sheetLimiter, validate({ params: idParam, query: pdfQuery }), async (req, res) => pdfReply(res, await S.transferPdf(req.ctx, req.params.id), req));
    r.get('/portal/trade/bills/:id/invoice', tradeOnly, sheetLimiter, validate({ params: idParam }), async (req, res) => ok(res, await S.billInvoice(req.ctx, req.params.id)));
    r.get('/partners/transfers/:id/invoice', P('billing.view'), sheetLimiter, validate({ params: idParam }), async (req, res) => ok(res, await S.staffTransferInvoice(req.ctx, req.params.id)));
    r.get('/partners/transfers/:id/pdf', P('billing.view'), sheetLimiter, validate({ params: idParam, query: pdfQuery }), async (req, res) => pdfReply(res, await S.staffTransferPdf(req.ctx, req.params.id), req));
  },
};
