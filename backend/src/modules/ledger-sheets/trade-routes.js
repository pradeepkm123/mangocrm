import { z } from 'zod';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { sendPdf } from '../../utils/pdf-reply.js';
import { sheetLimiter } from '../../utils/sheet-limit.js';
import { fields } from '../../validators/index.js';
import { me } from '../partners/common.js';
import { tradePdf, tradeSheet } from './trade.js';
import { portalPdfQuery, portalSheetQuery } from './validators.js';

/** Only a distributor's or a dealer's own login (the company's staff, a vendor and every other login are refused: the words of the rest of the trade portal). */
const tradeOnly = (req, _res, next) => {
  try { me(req.ctx, 'distributor', 'dealer'); next(); } catch (e) { next(e); }
};

/**
 * `with` names the other side of the account: `company` (the default) or the id of one partner the caller has an active trade link with.
 * An id that is not well formed is a 422 like every other id; a well formed one that is no linked partner is a 404 (trade.js).
 */
const withParam = z.union([z.literal('company'), fields.id]).optional();
const tradeSheetQuery = portalSheetQuery.safeExtend({ with: withParam });
const tradePdfQuery = portalPdfQuery.safeExtend({ with: withParam });

/**
 * The partner's own ledger (design B.9), called once by index.js with the module's router:
 *   GET /portal/trade/ledger/sheet   the account as a LedgerSheet (tally layout, picture 91): `{ data: sheet }`
 *   GET /portal/trade/ledger/pdf     the same sheet as a PDF (`download=1` for an attachment)
 * The query is the period (`month`, `fy`, `from`/`to`, `all`, default this financial year) and `with=company|<partnerId>`: a distributor's
 * own account with the company or with one of its dealers, a dealer's with the company or with its distributor. The style is fixed by the
 * route; money.view is the rule in partners/staff.js (`trade/ledger/(sheet|pdf)`); the months list under `/portal/trade/ledger/months` is the
 * partners module's and not matched here.
 */
export function mountTradeRoutes(r) {
  r.get('/portal/trade/ledger/sheet', tradeOnly, sheetLimiter, validate({ query: tradeSheetQuery }), async (req, res) => ok(res, await tradeSheet(req.ctx, req.valid.query)));
  r.get('/portal/trade/ledger/pdf', tradeOnly, sheetLimiter, validate({ query: tradePdfQuery }), async (req, res) => {
    const { buffer, name } = await tradePdf(req.ctx, req.valid.query);
    sendPdf(res, buffer, name, { download: req.valid.query.download });
  });
}
