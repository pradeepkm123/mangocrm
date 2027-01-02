import { ok, ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { nextNumber, setDelivery } from '../../services/billing.service.js';
import { BillingDoc } from '../../models/index.js';
import { findScoped } from '../../services/helpers.js';
import * as parties from './parties.js';
import * as vendorDocs from './vendor-docs.js';
import * as purchases from './purchases.js';
import * as expenses from './expenses.js';
import * as accounts from './accounts.js';
import * as money from './money.js';
import * as inventory from './inventory.js';
import * as reports from './reports.js';
import * as overview from './overview.js';
import { insights } from './insights.js';
import * as credit from './credit.js';
import * as pdf from './pdf.js';
import * as csv from './csv.js';
import * as productDetail from './product-detail.js';
import { getBillingSettingsPublic, saveBillingSettings } from './settings.js';
import { BillingAccount } from './model.js';

const sent = (res, r, status = 200) => (r && r.data !== undefined ? res.status(status).json(r) : ok(res, r, undefined, status));
const csvOut = (res, name, body) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send('﻿' + body);
};
const pdfOut = (res, name, buf, download) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${name.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
};
const q = (req) => req.valid?.query || req.query;
const noContent = (res) => res.status(204).end();

export const C = {
  overview: async (req, res) => ok(res, await overview.overview(req.ctx)),
  insights: async (req, res) => ok(res, await insights(req.ctx, q(req))),
  tabCounts: async (req, res) => ok(res, await overview.tabCounts(req.ctx)),

  // documents
  docPdf: async (req, res) => {
    const d = await findScoped(BillingDoc, req.ctx, req.params.id);
    pdfOut(res, d.number, await pdf.renderPdf(req.ctx, req.params.id, { template: q(req).template }), req.query.download === '1');
  },
  printData: async (req, res) => ok(res, await pdf.printData(req.ctx, req.params.id)),
  nextNumber: async (req, res) => ok(res, await nextNumber(req.ctx, q(req))),
  // Bank accounts a document can print (last 4 digits only; the print view shows the full number).
  docBanks: async (req, res) => ok(res, (await BillingAccount.find({ tenantId: req.ctx.tenantId, kind: 'bank', active: true }).sort({ isDefault: -1, name: 1 }).select('name bankName accountNo isDefault'))
    .map((a) => ({ id: String(a._id), name: a.name, bankName: a.bankName || '', last4: String(a.accountNo || '').slice(-4), isDefault: !!a.isDefault }))),
  delivery: async (req, res) => ok(res, await setDelivery(req.ctx, req.params.id, req.body)),

  // credit control
  creditCheck: async (req, res) => ok(res, await credit.creditCheck(req.ctx, q(req).customerId, Math.round((Number(q(req).amount) || 0) * 100))),
  approvals: async (req, res) => ok(res, await credit.listApprovals(req.ctx, q(req))),
  requestApproval: async (req, res) => ok(res, await credit.requestApproval(req.ctx, req.body), undefined, 201),
  decideApproval: async (req, res) => ok(res, await credit.decideApproval(req.ctx, req.params.id, req.body)),

  // settings
  settings: async (req, res) => ok(res, await getBillingSettingsPublic(req.ctx)),
  saveSettings: async (req, res) => ok(res, await saveBillingSettings(req.ctx, req.body)),

  // customers & vendors
  customers: async (req, res) => sent(res, await parties.listCustomers(req.ctx, q(req))),
  profile: async (req, res) => ok(res, await parties.getProfile(req.ctx, req.params.id)),
  setProfile: async (req, res) => ok(res, await parties.setProfile(req.ctx, req.params.id, req.body)),
  customerLedger: async (req, res) => ok(res, await parties.customerLedger(req.ctx, req.params.id, q(req), { withArchived: true })),
  vendors: async (req, res) => sent(res, await parties.listVendors(req.ctx, q(req))),
  vendor: async (req, res) => ok(res, await parties.getVendor(req.ctx, req.params.id)),
  createVendor: async (req, res) => ok(res, parties.vendorView(await parties.createVendor(req.ctx, req.body)), undefined, 201),
  updateVendor: async (req, res) => ok(res, parties.vendorView(await parties.updateVendor(req.ctx, req.params.id, req.body))),
  vendorStatus: async (req, res) => ok(res, await parties.setVendorStatus(req.ctx, req.params.id, req.body)),
  vendorBrands: async (req, res) => ok(res, await parties.productBrands(req.ctx)),
  // The whole bank account number: never cached anywhere on the way.
  vendorAccount: async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); ok(res, await parties.revealBankAccount(req.ctx, req.params.id)); },
  vendorDocs: async (req, res) => sent(res, await vendorDocs.listDocs(req.ctx, req.params.id)),
  openVendorDoc: async (req, res) => { res.setHeader('Cache-Control', 'private, no-store'); ok(res, await vendorDocs.openDoc(req.ctx, req.params.id, req.params.docId)); },
  addVendorDoc: async (req, res) => sent(res, await vendorDocs.addDoc(req.ctx, req.params.id, req.body), 201),
  updateVendorDoc: async (req, res) => sent(res, await vendorDocs.updateDoc(req.ctx, req.params.id, req.params.docId, req.body)),
  removeVendorDoc: async (req, res) => sent(res, await vendorDocs.removeDoc(req.ctx, req.params.id, req.params.docId)),
  removeVendor: async (req, res) => { await parties.removeVendor(req.ctx, req.params.id); noContent(res); },
  vendorLedger: async (req, res) => ok(res, await parties.vendorLedger(req.ctx, req.params.id, q(req), { withArchived: true })),

  // purchases
  purchases: async (req, res) => sent(res, await purchases.listPurchases(req.ctx, q(req))),
  purchase: async (req, res) => ok(res, await purchases.getPurchase(req.ctx, req.params.id)),
  createPurchase: async (req, res) => {
    const p = await purchases.createPurchase(req.ctx, req.body);
    // Past 80% of the vendor's credit limit now: said with the bill (a bill that would pass the limit is refused, procure/credit.js).
    const alert = p.$locals?.creditAlert;
    ok(res, alert ? { ...p.toJSON(), creditAlert: alert } : p, undefined, 201);
  },
  updatePurchase: async (req, res) => {
    const p = await purchases.updatePurchase(req.ctx, req.params.id, req.body);
    const alert = p.$locals?.creditAlert;
    ok(res, alert ? { ...p.toJSON(), creditAlert: alert } : p);
  },
  cancelPurchase: async (req, res) => ok(res, await purchases.cancelPurchase(req.ctx, req.params.id)),
  removePurchase: async (req, res) => { await purchases.removePurchase(req.ctx, req.params.id); noContent(res); },
  purchasePdf: async (req, res) => {
    const p = await purchases.getPurchase(req.ctx, req.params.id);
    pdfOut(res, p.number, await pdf.renderPdf(req.ctx, req.params.id, { template: q(req).template, kind: 'purchase' }), req.query.download === '1');
  },
  payPurchase: async (req, res) => ok(res, await purchases.payVendor(req.ctx, { ...req.body, purchaseId: req.params.id }), undefined, 201),
  vendorPayments: async (req, res) => sent(res, await purchases.listVendorPayments(req.ctx, q(req))),
  payVendor: async (req, res) => ok(res, await purchases.payVendor(req.ctx, req.body), undefined, 201),
  removeVendorPayment: async (req, res) => { await purchases.removeVendorPayment(req.ctx, req.params.id); noContent(res); },

  // expenses
  expenses: async (req, res) => sent(res, await expenses.listExpenses(req.ctx, q(req))),
  createExpense: async (req, res) => ok(res, await expenses.createExpense(req.ctx, req.body), undefined, 201),
  updateExpense: async (req, res) => ok(res, await expenses.updateExpense(req.ctx, req.params.id, req.body)),
  removeExpense: async (req, res) => { await expenses.removeExpense(req.ctx, req.params.id); noContent(res); },
  categories: async (req, res) => ok(res, await expenses.getCategories(req.ctx)),
  setCategories: async (req, res) => ok(res, await expenses.setCategories(req.ctx, req.body)),

  // accounts
  accounts: async (req, res) => ok(res, await accounts.listAccounts(req.ctx)),
  pickAccounts: async (req, res) => ok(res, await BillingAccount.find({ tenantId: req.ctx.tenantId, active: true }).sort({ kind: 1, isDefault: -1, name: 1 }).select('name kind isDefault')),
  createAccount: async (req, res) => ok(res, await accounts.createAccount(req.ctx, req.body), undefined, 201),
  updateAccount: async (req, res) => ok(res, await accounts.updateAccount(req.ctx, req.params.id, req.body)),
  removeAccount: async (req, res) => { await accounts.removeAccount(req.ctx, req.params.id); noContent(res); },
  statement: async (req, res) => ok(res, await accounts.statement(req.ctx, req.params.id, q(req))),
  addEntry: async (req, res) => ok(res, await accounts.addEntry(req.ctx, req.body), undefined, 201),
  removeEntry: async (req, res) => { await accounts.removeEntry(req.ctx, req.params.id); noContent(res); },
  timeline: async (req, res) => sent(res, await money.timeline(req.ctx, q(req))),
  timelineCsv: async (req, res) => { const r = await money.timelineCsv(req.ctx, q(req)); csvOut(res, r.name, r.csv); },
  fileAccount: async (req, res) => ok(res, await money.setAccount(req.ctx, req.params.source, req.params.id, req.body.accountId)),

  // inventory
  inventory: async (req, res) => ok(res, await inventory.inventory(req.ctx, q(req))),
  stockLog: async (req, res) => ok(res, await inventory.stockLog(req.ctx, req.params.id, req.query)),
  adjust: async (req, res) => ok(res, await inventory.adjust(req.ctx, req.body)),
  bulk: async (req, res) => ok(res, await inventory.bulkSet(req.ctx, req.body)),
  stockTimeline: async (req, res) => ok(res, await productDetail.stockTimeline(req.ctx, q(req))),
  productDetail: async (req, res) => ok(res, await productDetail.productDetail(req.ctx, req.params.id, q(req))),
  productFacets: async (req, res) => ok(res, await productDetail.productFacets(req.ctx, q(req))),

  // reports
  reportList: async (req, res) => ok(res, reports.allowedReports(req.ctx)),
  report: async (req, res) => {
    const query = q(req);
    if (query.format === 'csv' && !can(req.ctx, 'reports.export')) throw ApiError.forbidden('Missing permission: reports.export');
    const r = await reports.runReport(req.ctx, req.params.key, query);
    if (query.format === 'csv') return csvOut(res, `${r.key}-${r.from}-to-${r.to}`, reports.reportCsv(r));
    return ok(res, r);
  },

  // import / export
  importTemplate: async (req, res) => csvOut(res, `${req.params.kind}-template`, csv.template(req.params.kind)),
  importPreview: async (req, res) => ok(res, await csv.preview(req.ctx, req.params.kind, req.body.csv, req.body)),
  importCommit: async (req, res) => ok(res, await csv.commit(req.ctx, req.params.kind, req.body.csv, req.body)),
  exportKind: (kind) => async (req, res) => csvOut(res, `${kind}-${new Date().toISOString().slice(0, 10)}`, await csv.exportCsv(req.ctx, kind)),
};
