import { Lead, Tenant } from '../../models/index.js';
import { tidy } from './util.js';

/**
 * Demo data: the "Interested in" list is built from what the demo leads are interested in, so
 * the lead form offers the same choices the seeded leads already use.
 */
export async function seedLists({ tenant }) {
  const t = await Tenant.findById(tenant._id).select('settings.interests');
  if (t?.settings?.interests?.length) return;
  const used = (await Lead.distinct('interest', { tenantId: tenant._id, interest: { $nin: [null, ''] } })).sort();
  if (!used.length) return;
  await Tenant.updateOne({ _id: tenant._id }, { $set: { 'settings.interests': tidy([...used, 'Other']) } });
}
