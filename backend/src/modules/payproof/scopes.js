import { partnerScope } from '../../models/plugins.js';

/**
 * The partner guard for payment checks (see modules/partners/scopes.js). The server reads and writes
 * checks as the company (asCompany) once it has checked the partner's side of the payment; a query
 * made as the partner sees only payments it made or, a distributor, was paid. References, settings
 * and bank statements have no rule: a partner's request never touches them.
 */
partnerScope('PaymentCheck', { read: (p) => (p.kind === 'vendor' ? null : { $or: [{ buyerId: p.id }, { sellerId: p.id }] }) });
