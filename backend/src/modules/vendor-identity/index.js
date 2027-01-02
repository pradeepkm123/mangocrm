import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { vendorSelfEdit } from '../billing-plus/identity-fields.js';
import { me } from '../partners/common.js';
import { getInvoiceDetails, onlyTheseDetails, updateInvoiceDetails } from './service.js';

/** Only a vendor's own login (the same answer as the rest of the vendor's portal: the company's staff and other partners get 403). */
const vendorOnly = (req, _res, next) => {
  try { me(req.ctx, 'vendor'); next(); } catch (e) { next(e); }
};

/**
 * The details a vendor prints on its own invoices and ledger, changed by the vendor's business administrator (modules/vendor-identity/service.js).
 * The permission of each route is its rule in modules/partners/staff.js RULES (the portal guard runs before any route): GET needs Orders: see or
 * Money: see, PATCH needs Team: create and change. The read-only profile (GET /portal/vendor/profile, partners/vendor-profile.js) is not changed.
 */
export default {
  key: 'vendor-identity',
  feature: 'billing',
  paths: ['/portal/vendor/invoice-details'],
  routes(r) {
    r.get('/portal/vendor/invoice-details', vendorOnly, async (req, res) => ok(res, await getInvoiceDetails(req.ctx)));
    // A body with a key outside the list (gstin, bank, credit...) is refused before the schema would drop it; an empty body is refused by the service.
    r.patch('/portal/vendor/invoice-details', vendorOnly, onlyTheseDetails, validate({ body: vendorSelfEdit }), async (req, res) => ok(res, await updateInvoiceDetails(req.ctx, req.body)));
  },
};
