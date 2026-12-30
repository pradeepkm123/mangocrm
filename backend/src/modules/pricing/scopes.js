import { partnerScope } from '../../models/plugins.js';

/**
 * What a partner's portal request may touch of the price lists (see partners/scopes.js for the rule):
 * a distributor reads and keeps its own lists for its dealers. Nobody reads another seller's lists in
 * the portal: the prices a partner is given come worked out by the server (pricing/engine.js).
 */
const same = (a, b) => a != null && b != null && String(a) === String(b);
const own = (p) => (p.kind === 'distributor' ? { ownerId: p.id } : null);
partnerScope('PriceList', {
  read: own,
  write: own,
  save: (p, doc) => p.kind === 'distributor' && same(doc.ownerId, p.id) && (doc.isNew || !doc.isModified('ownerId')),
});
