import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ApiError, ok } from '../../utils/errors.js';
import { billing as coreBilling } from '../../validators/index.js';
import { receiveAcross, payAcross } from './spread.js';
import { C } from './controller.js';
import * as V from './validators.js';
import { KINDS } from './csv.js';
import { seed } from './seed.js';
import { remindExpiring } from './vendor-docs.js';
import { keyProducts } from '../../services/barcode-keys.service.js';

/** Any one of the permissions (e.g. account picker used by several payment forms). */
const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};
/** CSV import permission follows the kind: products.create / customers.create / vendors.create. */
const importPerm = (req, _res, next) => {
  const kind = req.params.kind;
  if (!KINDS.includes(kind)) return next(ApiError.notFound('Unknown import type'));
  const perm = `${kind}.create`;
  return req.ctx?.permissions.has(perm) ? next() : next(ApiError.forbidden(`Missing permission: ${perm}`));
};

/**
 * Billing & inventory: purchases, vendors, expenses, cash/bank accounts, stock, ledgers,
 * credit control, reports, print templates and PDFs. Core documents (quotations, invoices,
 * challans, credit notes) and payments stay in services/billing.service.js.
 */
export default {
  key: 'billing-plus',
  feature: 'billing',
  paths: ['/billing'],
  routes(r) {
    r.get('/billing/overview', P('billing.view'), C.overview);
    r.get('/billing/insights', P('billing.view'), validate({ query: V.insightsQuery }), C.insights);
    r.get('/billing/tab-counts', P('billing.view'), C.tabCounts);

    // Documents: PDF, print extras (logo, bank, UPI QR), delivery details
    r.get('/billing/docs/:id/pdf', P('billing.view'), validate({ query: V.pdfQuery }), C.docPdf);
    r.get('/billing/docs/:id/print-data', P('billing.view'), C.printData);
    // Document editor: the next number (preview only, taken on save) and the bank accounts it can print.
    r.get('/billing/next-number', P('billing.create'), validate({ query: coreBilling.nextNumber }), C.nextNumber);
    r.get('/billing/doc-banks', anyOf('billing.create', 'billing.edit'), C.docBanks);
    r.post('/billing/docs/:id/delivery', P('billing.edit'), validate({ body: coreBilling.delivery }), C.delivery);

    // Credit control
    r.get('/billing/credit-check', P('billing.create'), validate({ query: V.credit.check }), C.creditCheck);
    r.get('/billing/credit-approvals', P('billing.view'), validate({ query: V.credit.list }), C.approvals);
    r.post('/billing/credit-approvals', P('billing.create'), validate({ body: V.credit.request }), C.requestApproval);
    r.post('/billing/credit-approvals/:id/decide', P('billing.approve'), validate({ body: V.credit.decide }), C.decideApproval);

    // Settings
    r.get('/billing/settings', P('billing.view'), C.settings);
    r.put('/billing/settings', P('settings.manage'), validate({ body: V.settings }), C.saveSettings);

    // Customers (billing view), credit terms, ledgers
    r.get('/billing/customers', P('billing.view', 'customers.view'), validate({ query: V.listQuery }), C.customers);
    r.get('/billing/customers/export', P('customers.export'), C.exportKind('customers'));
    r.get('/billing/customers/:id/profile', P('billing.view'), C.profile);
    r.put('/billing/customers/:id/profile', P('customers.edit', 'billing.approve'), validate({ body: V.profile }), C.setProfile);
    r.get('/billing/ledger/customer/:id', P('billing.view'), validate({ query: V.range }), C.customerLedger);
    // One payment from a customer over several open invoices (oldest due first, or the ones chosen).
    r.post('/billing/customers/:id/receive', P('payments.create'), validate({ params: V.idParam, body: V.spread }), async (req, res) => ok(res, await receiveAcross(req.ctx, req.params.id, req.body), undefined, 201));

    // Vendors
    r.get('/billing/vendors', P('vendors.view'), validate({ query: V.vendorListQuery }), C.vendors);
    r.get('/billing/vendors/export', P('vendors.view', 'billing.export'), C.exportKind('vendors'));
    // The brands the products carry, offered when typing a vendor's brands.
    r.get('/billing/vendors/brands', P('vendors.view'), C.vendorBrands);
    r.post('/billing/vendors', P('vendors.create'), validate({ body: V.vendor.create }), C.createVendor);
    r.get('/billing/vendors/:id', P('vendors.view'), C.vendor);
    r.patch('/billing/vendors/:id', P('vendors.edit'), validate({ body: V.vendor.update }), C.updateVendor);
    // Active, on hold or blocked (with the reason); the whole bank account number (audited); the documents.
    r.post('/billing/vendors/:id/status', P('vendors.edit'), validate({ params: V.idParam, body: V.vendor.status }), C.vendorStatus);
    r.get('/billing/vendors/:id/bank-account', P('vendors.edit'), validate({ params: V.idParam }), C.vendorAccount);
    r.get('/billing/vendors/:id/documents', P('vendors.view'), validate({ params: V.idParam }), C.vendorDocs);
    // A cancelled cheque's file: staff who edit vendors only, each look audited (vendor-docs.js openDoc).
    r.get('/billing/vendors/:id/documents/:docId/file', P('vendors.view'), validate({ params: V.vendor.doc.params }), C.openVendorDoc);
    r.post('/billing/vendors/:id/documents', P('vendors.edit'), validate({ params: V.idParam, body: V.vendor.doc.add }), C.addVendorDoc);
    r.patch('/billing/vendors/:id/documents/:docId', P('vendors.edit'), validate({ params: V.vendor.doc.params, body: V.vendor.doc.update }), C.updateVendorDoc);
    r.delete('/billing/vendors/:id/documents/:docId', P('vendors.edit'), validate({ params: V.vendor.doc.params }), C.removeVendorDoc);
    r.delete('/billing/vendors/:id', P('vendors.delete'), C.removeVendor);
    r.get('/billing/ledger/vendor/:id', P('vendors.view'), validate({ query: V.range }), C.vendorLedger);
    // One payment to a vendor over several open bills.
    r.post('/billing/vendors/:id/pay', P('purchases.edit'), validate({ params: V.idParam, body: V.spread }), async (req, res) => ok(res, await payAcross(req.ctx, req.params.id, req.body), undefined, 201));

    // Purchases and payments to vendors
    r.get('/billing/purchases', P('purchases.view'), validate({ query: V.purchaseListQuery }), C.purchases);
    r.post('/billing/purchases', P('purchases.create'), validate({ body: V.purchase.create }), C.createPurchase);
    r.get('/billing/purchases/:id', P('purchases.view'), C.purchase);
    r.get('/billing/purchases/:id/pdf', P('purchases.view'), validate({ query: V.pdfQuery }), C.purchasePdf);
    r.patch('/billing/purchases/:id', P('purchases.edit'), validate({ body: V.purchase.update }), C.updatePurchase);
    r.post('/billing/purchases/:id/cancel', P('purchases.edit'), C.cancelPurchase);
    r.delete('/billing/purchases/:id', P('purchases.delete'), C.removePurchase);
    r.post('/billing/purchases/:id/payments', P('purchases.edit'), validate({ body: V.purchase.pay }), C.payPurchase);
    r.get('/billing/vendor-payments', P('purchases.view'), validate({ query: V.listQuery }), C.vendorPayments);
    r.post('/billing/vendor-payments', P('purchases.edit'), validate({ body: V.vendorPay }), C.payVendor);
    r.delete('/billing/vendor-payments/:id', P('purchases.edit'), C.removeVendorPayment);

    // Expenses
    r.get('/billing/expenses', P('expenses.view'), validate({ query: V.listQuery }), C.expenses);
    r.post('/billing/expenses', P('expenses.create'), validate({ body: V.expense.create }), C.createExpense);
    r.patch('/billing/expenses/:id', P('expenses.edit'), validate({ body: V.expense.update }), C.updateExpense);
    r.delete('/billing/expenses/:id', P('expenses.delete'), C.removeExpense);
    r.get('/billing/expense-categories', P('expenses.view'), C.categories);
    r.put('/billing/expense-categories', P('expenses.edit'), validate({ body: V.categories }), C.setCategories);

    // Cash & bank accounts
    r.get('/billing/accounts', P('accounts.view'), C.accounts);
    r.get('/billing/accounts/pick', anyOf('accounts.view', 'payments.create', 'purchases.edit', 'expenses.create', 'expenses.edit'), C.pickAccounts);
    r.post('/billing/accounts', P('accounts.manage'), validate({ body: V.account.create }), C.createAccount);
    r.patch('/billing/accounts/:id', P('accounts.manage'), validate({ body: V.account.update }), C.updateAccount);
    r.delete('/billing/accounts/:id', P('accounts.manage'), C.removeAccount);
    r.get('/billing/accounts/:id/statement', P('accounts.view'), validate({ query: V.range }), C.statement);
    r.post('/billing/account-entries', P('accounts.manage'), validate({ body: V.account.entry }), C.addEntry);
    r.delete('/billing/account-entries/:id', P('accounts.manage'), C.removeEntry);
    // Money timeline: everything in and out across accounts; each kind follows its own view permission (see money.js).
    const seeMoney = anyOf('payments.view', 'accounts.view', 'purchases.view', 'expenses.view');
    r.get('/billing/timeline', seeMoney, validate({ query: V.timelineQuery }), C.timeline);
    r.get('/billing/timeline/export', seeMoney, validate({ query: V.timelineQuery }), C.timelineCsv);
    // File a payment / vendor payment / expense saved without an account (permission checked per kind).
    r.patch('/billing/timeline/:source/:id/account', anyOf('payments.create', 'purchases.edit', 'expenses.edit', 'accounts.manage'), validate({ body: V.fileAccount }), C.fileAccount);

    // Inventory
    r.get('/billing/inventory', P('inventory.view'), validate({ query: V.inventory.list }), C.inventory);
    r.get('/billing/inventory/timeline', P('inventory.view'), validate({ query: V.inventory.timeline }), C.stockTimeline);
    r.get('/billing/products/facets', P('products.view'), validate({ query: V.inventory.facets }), C.productFacets);
    r.get('/billing/products/:id/detail', P('products.view'), validate({ query: V.inventory.detail }), C.productDetail);
    r.get('/billing/inventory/:id/log', P('inventory.view'), C.stockLog);
    r.post('/billing/inventory/adjust', P('inventory.adjust'), validate({ body: V.inventory.adjust }), C.adjust);
    r.post('/billing/inventory/bulk', P('inventory.adjust'), validate({ body: V.inventory.bulk }), C.bulk);

    // Reports
    r.get('/billing/reports', P('reports.view'), C.reportList);
    r.get('/billing/reports/:key', P('reports.view'), validate({ query: V.reportQuery }), C.report);

    // CSV import / export
    r.get('/billing/products/export', P('products.view', 'billing.export'), C.exportKind('products'));
    r.get('/billing/import/:kind/template', importPerm, C.importTemplate);
    r.post('/billing/import/:kind/preview', importPerm, validate({ body: V.csvBody }), C.importPreview);
    r.post('/billing/import/:kind/commit', importPerm, validate({ body: V.csvBody }), C.importCommit);
  },
  jobs: [
    // Vendor documents near or past their expiry, told to the staff who edit vendors (once a day).
    { name: 'billing.vendorDocs', everyMs: 3 * 3600_000, run: ({ tenantId, now }) => remindExpiring({ tenantId, now }) },
    // Products written without their barcode keys (by a server older than the keys, still running when a new
    // one started, or while the start-up pass failed) are keyed without waiting for a restart.
    { name: 'billing.barcodeKeys', everyMs: 6 * 3600_000, run: ({ tenantId }) => keyProducts({ tenantId }) },
  ],
  seed,
};
