import { Tenant, Setting } from '../models/index.js';
import { SETTINGS_KEY } from '../modules/billing-plus/settings.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.service.js';

const X = { crossTenant: true };

/** The print format version a company is brought to: 1 = invoices, challans and credit notes print as a tax invoice ("GST" format) by default. */
export const INVOICE_FORMAT = 1;

/**
 * One-time move of the companies that already exist to the tax invoice format.
 *
 * A company made before the tax invoice became the default has the plain "Classic" layout saved in its Billing settings, only because it
 * was the default then. At start-up each such company (one that has not been brought to INVOICE_FORMAT yet) is switched from Classic to
 * the tax invoice ("gst") and marked (`settings.invoiceFormat` on the company), so:
 *  - it happens once: a company that later chooses Classic again keeps Classic, and the next start does not touch it;
 *  - Modern and Thermal are a company's own choice and are never changed (the company is only marked);
 *  - a company with no saved billing settings already gets the tax invoice from the defaults (it is only marked);
 *  - a company made after this change starts marked (the schema default), so nothing is done to it.
 * Each company that is switched gets one line in its audit log. The switch comes first and the mark after it, so a company whose start-up
 * was interrupted between the two is simply looked at again (the switch only matches Classic, so it is never done twice). One company that
 * fails is logged and left for the next start; it never stops the others, and the caller (server.js) never lets it stop the server.
 * Returns how many companies were looked at and how many were switched.
 */
export async function useTaxInvoiceFormat() {
  // Raw read: the schema default (1) would hide the companies that have no mark.
  const pending = await Tenant.collection.find({ 'settings.invoiceFormat': { $exists: false } }, { projection: { _id: 1 } }).toArray();
  let switched = 0;
  for (const { _id: tenantId } of pending) {
    try {
      const res = await Setting.updateOne(
        { tenantId, key: SETTINGS_KEY, userId: null, 'value.template': 'classic' },
        { $set: { 'value.template': 'gst' } },
      ).setOptions(X);
      if (res.modifiedCount) {
        switched += 1;
        await audit({ tenantId, userName: 'System' }, 'billing.settings', {
          entity: 'Setting',
          summary: 'Invoices, challans and credit notes now print as a tax invoice (GST format). Choose another print format in Billing settings to change it.',
        });
      }
      await Tenant.updateOne({ _id: tenantId, 'settings.invoiceFormat': { $exists: false } }, { $set: { 'settings.invoiceFormat': INVOICE_FORMAT } }).setOptions(X);
    } catch (err) {
      logger.error({ err, tenant: String(tenantId) }, 'The tax invoice format could not be made the default for a company');
    }
  }
  if (switched) logger.info({ companies: pending.length, switched }, 'Companies moved to the tax invoice print format');
  return { companies: pending.length, switched };
}
