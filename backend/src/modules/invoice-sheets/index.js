import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { sheetLimiter } from '../../utils/sheet-limit.js';
import { fields } from '../../validators/index.js';
import * as S from './service.js';

const idParam = z.object({ id: fields.id });

/**
 * The supplier-format invoice of the company's own documents (design B.4 source A): the neutral sheet that the PDF and the screen both
 * draw. Staff with Billing access only (the partner portal has its own routes, modules/partner-invoices).
 *   GET /billing/docs/:id/sheet   an invoice, a challan or a credit note; a purchase bill is a 404, a quotation or a pro forma a 409
 */
export default {
  key: 'invoice-sheets',
  feature: 'billing',
  paths: ['/billing/docs'],
  routes(r) {
    r.get('/billing/docs/:id/sheet', P('billing.view'), sheetLimiter, validate({ params: idParam }), async (req, res) => ok(res, await S.docSheet(req.ctx, req.params.id)));
  },
};
