import * as leads from '../services/lead.service.js';
import * as customers from '../services/customer.service.js';
import * as services from '../services/service.service.js';
import * as tasks from '../services/task.service.js';
import * as billing from '../services/billing.service.js';
import { ok } from '../utils/errors.js';
import { lookupGstin } from '../modules/serviceops/gstin.js';
import { ApiError } from '../utils/errors.js';
import { isRealDay } from '../validators/index.js';

const csv = (res, name, body) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('﻿' + body);
};
const sent = (res, r, status = 200) => (r && r.data !== undefined ? res.status(status).json(r) : ok(res, r, undefined, status));

export const lead = {
  list: async (req, res) => sent(res, await leads.list(req.ctx, req.valid.query)),
  stats: async (req, res) => ok(res, await leads.stats(req.ctx)),
  get: async (req, res) => ok(res, await leads.get(req.ctx, req.params.id)),
  create: async (req, res) => ok(res, await leads.create(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await leads.update(req.ctx, req.params.id, req.body)),
  stage: async (req, res) => ok(res, await leads.changeStage(req.ctx, req.params.id, req.body)),
  note: async (req, res) => ok(res, await leads.addNote(req.ctx, req.params.id, req.body.text), undefined, 201),
  pinSite: async (req, res) => ok(res, await leads.pinSite(req.ctx, req.params.id, req.body)),
  clearSite: async (req, res) => ok(res, await leads.clearSite(req.ctx, req.params.id)),
  remove: async (req, res) => { await leads.remove(req.ctx, req.params.id); res.status(204).end(); },
  bulk: async (req, res) => ok(res, await leads.bulk(req.ctx, req.body)),
  convert: async (req, res) => ok(res, await leads.convert(req.ctx, req.params.id, req.body)),
  customer: async (req, res) => {
    const r = await leads.ensureCustomer(req.ctx, req.params.id);
    return ok(res, r.customer, undefined, r.created ? 201 : 200);
  },
  duplicates: async (req, res) => ok(res, await leads.findDuplicates(req.ctx, { phone: req.query.phone, email: req.query.email, excludeId: req.query.excludeId })),
  exportCsv: async (req, res) => csv(res, 'leads', await leads.exportCsv(req.ctx, req.valid.query)),
  importCsv: async (req, res) => {
    const text = req.file ? req.file.buffer.toString('utf8') : req.body?.csv;
    if (!text) throw ApiError.badRequest('Upload a CSV file');
    return ok(res, await leads.importCsv(req.ctx, text));
  },
};

export const customer = {
  list: async (req, res) => sent(res, await customers.list(req.ctx, req.query)),
  pick: async (req, res) => ok(res, await customers.picker(req.ctx, req.query.q)),
  get: async (req, res) => ok(res, await customers.get(req.ctx, req.params.id)),
  full: async (req, res) => ok(res, await customers.full(req.ctx, req.params.id)),
  create: async (req, res) => ok(res, await customers.create(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await customers.update(req.ctx, req.params.id, req.body)),
  remove: async (req, res) => { await customers.remove(req.ctx, req.params.id); res.status(204).end(); },
  merge: async (req, res) => ok(res, await customers.merge(req.ctx, req.params.id, req.body.sourceId)),
  note: async (req, res) => ok(res, await customers.addNote(req.ctx, req.params.id, req.body.text), undefined, 201),
  exportCsv: async (req, res) => csv(res, 'customers', await customers.exportCsv(req.ctx, req.query)),
  /** GSTIN check and its state; name and address only from a configured GST data provider. */
  gstin: async (req, res) => ok(res, await lookupGstin(req.params.gstin)),
};

export const service = {
  list: async (req, res) => sent(res, await services.list(req.ctx, req.query)),
  counts: async (req, res) => ok(res, await services.counts(req.ctx, req.query)),
  pipeline: async (req, res) => ok(res, await services.pipeline(req.ctx, req.query)),
  issueTypes: async (req, res) => ok(res, await services.issueTypes(req.ctx)),
  tabs: async (_req, res) => ok(res, services.TABS.map(({ key, label }) => ({ key, label }))),
  technicians: async (req, res) => ok(res, await services.technicians(req.ctx)),
  get: async (req, res) => ok(res, await services.get(req.ctx, req.params.id)),
  create: async (req, res) => ok(res, await services.create(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await services.update(req.ctx, req.params.id, req.body)),
  assign: async (req, res) => ok(res, await services.assign(req.ctx, req.params.id, req.body)),
  status: async (req, res) => ok(res, await services.changeStatus(req.ctx, req.params.id, req.body)),
  note: async (req, res) => ok(res, await services.addNote(req.ctx, req.params.id, req.body.text), undefined, 201),
  remove: async (req, res) => { await services.remove(req.ctx, req.params.id); res.status(204).end(); },
};

export const task = {
  day: async (req, res) => ok(res, await tasks.day(req.ctx, req.query)),
  days: async (req, res) => {
    const { from, to, userId } = req.query;
    if (!isRealDay(from) || !isRealDay(to)) throw ApiError.badRequest('from and to are required (YYYY-MM-DD)');
    return ok(res, await tasks.days(req.ctx, { from, to, userId }));
  },
  create: async (req, res) => ok(res, await tasks.create(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await tasks.update(req.ctx, req.params.id, req.body)),
  remove: async (req, res) => { await tasks.remove(req.ctx, req.params.id); res.status(204).end(); },
};

export const bill = {
  products: async (req, res) => sent(res, await billing.listProducts(req.ctx, req.query)),
  productByBarcode: async (req, res) => ok(res, await billing.productByBarcode(req.ctx, (req.valid?.query || req.query).code)),
  createProduct: async (req, res) => ok(res, (await billing.productsOut(req.ctx, [await billing.createProduct(req.ctx, req.body)]))[0], undefined, 201),
  updateProduct: async (req, res) => ok(res, (await billing.productsOut(req.ctx, [await billing.updateProduct(req.ctx, req.params.id, req.body)]))[0]),
  removeProduct: async (req, res) => { await billing.removeProduct(req.ctx, req.params.id); res.status(204).end(); },
  docs: async (req, res) => sent(res, await billing.listDocs(req.ctx, req.query)),
  counts: async (req, res) => ok(res, await billing.docCounts(req.ctx)),
  doc: async (req, res) => ok(res, await billing.getDoc(req.ctx, req.params.id)),
  // Invoices made through the API go through customer credit control.
  createDoc: async (req, res) => ok(res, await billing.createDoc(req.ctx, req.body, { creditCheck: req.body.type === 'invoice' }), undefined, 201),
  updateDoc: async (req, res) => ok(res, await billing.updateDoc(req.ctx, req.params.id, req.body)),
  status: async (req, res) => ok(res, await billing.setDocStatus(req.ctx, req.params.id, req.body)),
  convert: async (req, res) => ok(res, await billing.convertDoc(req.ctx, req.params.id, req.body, { creditCheck: req.body.to === 'invoice' }), undefined, 201),
  removeDoc: async (req, res) => { await billing.removeDoc(req.ctx, req.params.id); res.status(204).end(); },
  exportCsv: async (req, res) => csv(res, 'billing', await billing.exportDocsCsv(req.ctx, req.query)),
  payments: async (req, res) => sent(res, await billing.listPayments(req.ctx, req.query)),
  pay: async (req, res) => ok(res, await billing.recordPayment(req.ctx, req.body), undefined, 201),
  removePayment: async (req, res) => { await billing.removePayment(req.ctx, req.params.id); res.status(204).end(); },
};
