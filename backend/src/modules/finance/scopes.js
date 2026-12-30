import { partnerScope } from '../../models/plugins.js';

/**
 * What a partner's portal request may touch of Finance (see partners/scopes.js for the rule).
 * A request for credit is seen by its two sides: made by the one asking, withdrawn by it, decided by
 * the distributor it is to (a request to the company is decided by staff). The history of changes is
 * read only: the server writes it as the company.
 */
const same = (a, b) => a != null && b != null && String(a) === String(b);
const trade = (fn) => (p) => (p.kind === 'vendor' ? null : fn(p));
const sides = (p) => ({ $or: [{ buyerId: p.id }, { providerId: p.id }] });
const kept = (doc) => doc.isNew || (!doc.isModified('buyerId') && !doc.isModified('providerId') && !doc.isModified('linkId') && !doc.isModified('customerId'));

partnerScope('PartnerCreditRequest', {
  read: trade(sides),
  write: trade(sides),
  save: (p, doc) => p.kind !== 'vendor' && (doc.isNew ? same(doc.buyerId, p.id) : (same(doc.buyerId, p.id) || same(doc.providerId, p.id)) && kept(doc)),
});
partnerScope('CreditChange', {
  read: (p) => (p.kind === 'vendor'
    ? (p.vendorId ? { kind: 'vendor', vendorId: p.vendorId } : null)
    : { kind: { $in: ['company', 'network'] }, $or: [{ partnerId: p.id }, { providerId: p.id }] }),
});
