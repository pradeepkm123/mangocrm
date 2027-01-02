import { VendorInvoice } from '../procure/models.js';
import { logger } from '../../utils/logger.js';

/**
 * The rule "one invoice for one dispatch" is a unique index (`one_invoice_per_dispatch`, procure/models.js). MongoDB refuses to build a
 * unique index over rows that already break the rule, and Mongoose then swallows that refusal: the server starts and runs, with no such
 * index and nothing said. So a refusal is said here, in the log, with the dispatches that hold two invoices, for a person to settle.
 * Until then the rule is still kept by the write itself (vendor-invoices/service.js: the invoice is created together with the order's
 * own update, which only one of two makers of the same dispatch can win).
 */

const INDEX = 'one_invoice_per_dispatch';

/**
 * The dispatches that hold more than one invoice: [{ tenantId, shipmentId, numbers: [...] }], at most `limit` of them. A read only,
 * across companies (the native driver, so the company guard of the models is not involved).
 */
export async function findDuplicateDispatchInvoices(limit = 20) {
  const groups = await VendorInvoice.collection.aggregate([
    { $match: { shipmentId: { $exists: true } } },
    { $group: { _id: { tenantId: '$tenantId', shipmentId: '$shipmentId' }, n: { $sum: 1 }, numbers: { $push: '$number' } } },
    { $match: { n: { $gt: 1 } } },
    { $limit: limit },
  ]).toArray();
  return groups.map((g) => ({ tenantId: String(g._id.tenantId), shipmentId: String(g._id.shipmentId), numbers: g.numbers }));
}

/**
 * Says in the log when the unique index of a dispatch could not be built because of rows that already share a dispatch. Called once when
 * the module loads, before the database is connected; the model tells it when its indexes are done.
 */
export function watchDispatchIndex() {
  VendorInvoice.on('index', (err) => {
    if (!err) return;
    if (!String(err.message).includes(INDEX)) {
      logger.error({ err: err.message }, 'An index of the vendor invoices could not be built');
      return;
    }
    findDuplicateDispatchInvoices().then(
      (duplicates) => logger.error(
        { err: err.message, duplicates },
        'Two vendor invoices were made for one dispatch, so the rule "one invoice for one dispatch" is not enforced by the database yet: keep the right one of each pair (delete or move the other) and restart the server',
      ),
      (e) => logger.error({ err: e?.message }, 'The index of one invoice for one dispatch could not be built, and the dispatches with two invoices could not be listed'),
    );
  });
}
