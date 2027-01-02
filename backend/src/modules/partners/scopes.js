import { partnerScope } from '../../models/plugins.js';

/**
 * Everything a trade partner's portal request may touch, in one place. In a partner request
 * (middleware/auth.js puts the partner in the request store) every query on a model listed here is
 * narrowed to the filter below; a model that is not listed is refused, reads and writes alike, and
 * so is any write a model does not allow. Portal code that needs a company-level record (print
 * settings for a PDF, the warranty policy, the other side's stock) reads or writes it through
 * asCompany (utils/tenantContext.js), for that one record, after checking the partner's own record.
 *
 * p = { id, kind, vendorId, customerId, userId }
 */
const same = (a, b) => a != null && b != null && String(a) === String(b);
const ownUser = (p) => ({ _id: p.userId });
const ownRows = (p) => ({ userId: p.userId });
const vendorRows = (p) => (p.vendorId ? { vendorId: p.vendorId } : null);
/** Distributors and dealers only: a vendor's request is refused. */
const trade = (fn) => (p) => (p.kind === 'vendor' ? null : fn(p));
const tradeSave = (fn) => (p, doc) => p.kind !== 'vendor' && Boolean(fn(p, doc));
/** An existing record keeps its two sides: a partner never moves one to someone else. */
const sidesKept = (doc, ...paths) => doc.isNew || paths.every((k) => !doc.isModified(k));
const eitherSide = (a, b) => (p) => ({ $or: [{ [a]: p.id }, { [b]: p.id }] });

// Their own partner record and their own login.
partnerScope('TradePartner', { read: (p) => ({ _id: p.id }) });
// Its own roles for its own people (staff.js): read and changed by its users.manage holders only.
partnerScope('PartnerRole', { read: (p) => ({ partnerId: p.id }), write: (p) => ({ partnerId: p.id }), save: (p, doc) => same(doc.partnerId, p.id) });
partnerScope('User', { read: ownUser, write: ownUser, save: (p, doc) => !doc.isNew && same(doc._id, p.userId) });
// End customers' service requests to the dealer that sold the unit (modules/mypages): read and moved
// on by that dealer only, never made or passed to anyone else by it.
partnerScope('ServiceRequest', {
  read: (p) => (p.kind === 'dealer' ? { dealerId: p.id } : null),
  write: (p) => (p.kind === 'dealer' ? { dealerId: p.id } : null),
  save: (p, doc) => p.kind === 'dealer' && !doc.isNew && same(doc.dealerId, p.id) && sidesKept(doc, 'dealerId', 'customerId', 'unitId'),
});
// Conversations it is a side of (modules/conversations): read, counted and marked read by its logins;
// messages added as its own only. Conversations themselves are opened by the server (asCompany) once
// the pair is allowed.
const inConversation = (p) => ({ partnerIds: p.id });
const onSide = (doc, p) => (doc.partnerIds || []).some((x) => same(x, p.id));
partnerScope('Conversation', { read: inConversation, write: inConversation, save: (p, doc) => !doc.isNew && onSide(doc, p) && sidesKept(doc, 'partnerIds', 'customerId', 'company', 'pairKey') });
partnerScope('ConversationMessage', { read: inConversation, save: (p, doc) => doc.isNew && onSide(doc, p) && same(doc.author?.partnerId, p.id) && doc.author?.side === `p${p.id}` });
// Their own sessions (signed-in devices) and notifications.
partnerScope('Session', { read: ownRows, write: ownRows, save: (p, doc) => same(doc.userId, p.userId) });
partnerScope('Notification', { read: ownRows, write: ownRows });
// What they do is written to the company's audit log (never read back).
partnerScope('AuditLog', { save: (p, doc) => doc.isNew && same(doc.userId, p.userId) });
// Numbers for their own documents (their sales, orders, returns, retail bills): their own series only.
partnerScope('Counter', { read: (p) => ({ key: { $regex: `^p:${p.id}:` } }), write: (p) => ({ key: { $regex: `^p:${p.id}:` } }) });

// A vendor: its own vendor record, the purchase orders to it, the goods received from it, its bills
// and the payments made to it. Read only, but for the purchase orders below.
partnerScope('Vendor', { read: (p) => (p.vendorId ? { _id: p.vendorId } : null) });
// It accepts, declines and reports dispatches of its own orders (updates only, never its owner fields).
partnerScope('PurchaseOrder', { read: vendorRows, write: vendorRows });
// The requests for quotation sent to it: it answers or declines them (updates only).
partnerScope('VendorQuote', { read: vendorRows, write: vendorRows });
// The company's requests for more credit: it decides them (updates only; the limit itself is changed by the server).
partnerScope('CreditLimitRequest', { read: vendorRows, write: vendorRows });
// Debit and credit notes once approved (read only).
partnerScope('VendorNote', { read: (p) => (p.vendorId ? { vendorId: p.vendorId, status: 'approved' } : null) });
// What it lists on a dispatch: the serial numbers coming and its invoice (added with the dispatch only).
partnerScope('DispatchSerial', { read: vendorRows, save: (p, doc) => doc.isNew && p.kind === 'vendor' && same(doc.vendorId, p.vendorId) });
// Its own tax invoice (modules/vendor-invoices) is made with the dispatch or after it, and changed until the company bills it: a new one is its own,
// an existing one is saved only while unbilled, with the same orders and dispatch (the update itself is held to the unbilled rows by the route).
partnerScope('VendorInvoice', {
  read: vendorRows,
  write: vendorRows,
  save: (p, doc) => p.kind === 'vendor' && same(doc.vendorId, p.vendorId)
    && (doc.isNew || (!doc.purchaseId && !doc.isModified('purchaseId') && sidesKept(doc, 'vendorId', 'orderId', 'shipmentId'))),
});
// Files it uploads from the portal (its invoices): its own uploads only. Files of its own orders are
// shown to it by the server (asCompany) after checking the order is its own.
partnerScope('FileObject', { read: (p) => ({ ownerId: p.userId }), save: (p, doc) => doc.isNew && same(doc.ownerId, p.userId) && /^portal\./.test(doc.purpose || '') });
partnerScope('GoodsReceipt', { read: vendorRows });
// Shortage and damage claims on its goods: it acknowledges or disputes them (updates only, by the server's filter).
partnerScope('VendorClaim', { read: vendorRows, write: vendorRows });
// Sales-through: its goods the company sent on (read only; the record holds no buyer or price).
partnerScope('SalesThrough', { read: vendorRows });
partnerScope('Purchase', { read: vendorRows });
partnerScope('VendorPayment', { read: vendorRows });

// A distributor or dealer, as the company's customer: the company's invoices and credit notes to it
// (issued ones), its payments to the company and its credit terms with the company. Read only.
const customerRows = trade((p) => (p.customerId ? { customerId: p.customerId } : null));
partnerScope('BillingDoc', { read: trade((p) => (p.customerId ? { customerId: p.customerId, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Draft', 'Cancelled'] } } : null)) });
partnerScope('Payment', { read: customerRows });
partnerScope('BillingProfile', { read: customerRows });
// The product catalogue (the service picks the fields: never cost prices).
partnerScope('Product', { read: trade(() => ({ active: true })) });

// The network, for distributors and dealers: each record is seen by its two sides only.
partnerScope('TradeLink', {
  read: trade(eitherSide('distributorId', 'dealerId')),
  // A distributor sets the credit terms it gives its dealer.
  write: trade((p) => ({ distributorId: p.id })),
  save: tradeSave((p, doc) => !doc.isNew && same(doc.distributorId, p.id) && sidesKept(doc, 'distributorId', 'dealerId')),
});
// A distributor's request to a dealer with no distributor: seen by its two sides; made by the
// distributor, answered by the dealer (the link itself is written by the server as the company).
partnerScope('DealerInvite', {
  read: trade(eitherSide('distributorId', 'dealerId')),
  write: trade(eitherSide('distributorId', 'dealerId')),
  save: tradeSave((p, doc) => (doc.isNew ? p.kind === 'distributor' && same(doc.distributorId, p.id) : (same(doc.distributorId, p.id) || same(doc.dealerId, p.id)) && sidesKept(doc, 'distributorId', 'dealerId'))),
});
partnerScope('StockBalance', {
  read: trade((p) => ({ partnerId: p.id })),
  write: trade((p) => ({ partnerId: p.id })),
  save: tradeSave((p, doc) => same(doc.partnerId, p.id) && sidesKept(doc, 'partnerId')),
});
partnerScope('TradeTransfer', {
  read: trade(eitherSide('sellerId', 'buyerId')),
  write: trade(eitherSide('sellerId', 'buyerId')),
  // A new sale is a distributor's own (a dealer sells to end customers only); after that either side
  // moves it on (dispatch, receive).
  save: tradeSave((p, doc) => (doc.isNew ? p.kind === 'distributor' && same(doc.sellerId, p.id) : (same(doc.sellerId, p.id) || same(doc.buyerId, p.id)) && sidesKept(doc, 'sellerId', 'buyerId', 'invoiceId'))),
});
partnerScope('TradeOrder', {
  read: trade(eitherSide('buyerId', 'sellerId')),
  write: trade(eitherSide('buyerId', 'sellerId')),
  save: tradeSave((p, doc) => (doc.isNew ? same(doc.buyerId, p.id) : (same(doc.buyerId, p.id) || same(doc.sellerId, p.id)) && sidesKept(doc, 'buyerId', 'sellerId'))),
});
partnerScope('TradePayment', {
  read: trade(eitherSide('sellerId', 'buyerId')),
  // Recorded by the distributor that was paid.
  save: tradeSave((p, doc) => doc.isNew && p.kind === 'distributor' && same(doc.sellerId, p.id)),
});
partnerScope('ReturnNote', {
  read: trade(eitherSide('buyerId', 'sellerId')),
  write: trade(eitherSide('buyerId', 'sellerId')),
  save: tradeSave((p, doc) => (doc.isNew ? same(doc.buyerId, p.id) : (same(doc.buyerId, p.id) || same(doc.sellerId, p.id)) && sidesKept(doc, 'buyerId', 'sellerId'))),
});
// The products a distributor or dealer marked: its own only.
partnerScope('ProductFavourite', {
  read: trade((p) => ({ partnerId: p.id })),
  write: trade((p) => ({ partnerId: p.id })),
  save: tradeSave((p, doc) => doc.isNew && same(doc.partnerId, p.id)),
});
partnerScope('RetailSale', {
  read: trade((p) => (p.kind === 'dealer' ? { dealerId: p.id } : null)),
  save: tradeSave((p, doc) => p.kind === 'dealer' && doc.isNew && same(doc.dealerId, p.id)),
});
// A unit: seen by whoever holds it, is getting it, or held it before (the service shows each only
// its own part); changed only by whoever holds it, and never handed to anyone by a partner's own
// save: a change of holder (received, returned) is made by the server for the sale it checked.
partnerScope('SerialUnit', {
  read: trade((p) => ({ $or: [{ ownerId: p.id }, { toId: p.id }, { trail: p.id }] })),
  write: trade((p) => ({ ownerId: p.id })),
  save: tradeSave((p, doc) => !doc.isNew && same(doc.ownerId, p.id) && !doc.isModified('ownerId')),
});
partnerScope('SerialEvent', {
  read: trade(eitherSide('partnerId', 'otherId')),
  save: tradeSave((p, doc) => doc.isNew && same(doc.partnerId, p.id)),
});
partnerScope('WarrantyClaim', {
  read: trade(eitherSide('partnerId', 'supplierId')),
  write: trade(eitherSide('partnerId', 'supplierId')),
  save: tradeSave((p, doc) => (doc.isNew ? same(doc.partnerId, p.id) : (same(doc.partnerId, p.id) || same(doc.supplierId, p.id)) && sidesKept(doc, 'partnerId', 'supplierId'))),
});
