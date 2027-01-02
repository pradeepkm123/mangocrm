import rateLimit from 'express-rate-limit';
import env from '../../config/env.js';
import { requirePerm as P, requireFeature } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { statusGuards } from '../../services/service.service.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { anyPerm } from './common.js';
import { statusGuard } from './materials.service.js';
import { billingGuard } from './jobs.service.js';
import { overdueDigest } from './warranty.service.js';
import { seed, seedPeople } from './seed.js';
import { backupRedactions } from './backup.js';

// A ticket cannot be resolved while it has an open material issue, nor lose track of issued stock.
if (!statusGuards.includes(statusGuard)) statusGuards.push(statusGuard);
// A ticket sent for office billing waits for its bill before it can resolve.
if (!statusGuards.includes(billingGuard)) statusGuards.push(billingGuard);

/** The public report page is opened by customers; keep guessing and scraping slow. */
const reportLimiter = rateLimit({
  windowMs: 60_000, limit: env.isTest ? 10000 : 30, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute.' } },
});

/**
 * Service operations: technician dashboard and My Jobs, the job workflow on a ticket (start with
 * GPS, photos, materials, extra charges, discount approval, signature, work done, collection,
 * work bill), material issues, warranty & service cases with W&S vendors (ServicePartner), crew stats and field
 * collections. Ticket sub-routes live under /services (already gated by the `service` feature).
 */
export default {
  key: 'serviceops',
  // A backup blanks the salary cuts written into material issues and ticket histories unless the downloader may give advances (backup.js).
  backupRedactions,
  wipe: [
    { key: 'services', models: ['MaterialIssue', 'FieldCollection'] }, // with "Tickets, jobs & customers"
    { key: 'warranty', label: 'Warranty & service — cases, partners and their payments', models: ['WarrantyCase', 'ServicePartner', 'PartnerPayment'] },
  ],
  feature: 'service',
  paths: ['/tech', '/mat-requests', '/svc-products', '/svc-accounts', '/mat-issues', '/discount-requests', '/warranty', '/service-config', '/crew', '/collections'],
  publicRoutes(r) {
    // The customer's service report: no login, the signed token in the link is the capability.
    r.get('/public/service-report/:token', reportLimiter, C.report.public);
  },
  routes(r) {
    // Technician dashboard and My Jobs
    r.get('/tech/dashboard', P('services.view'), C.jobs.dashboard);
    r.get('/tech/jobs', P('services.view'), validate({ query: V.job.jobs }), C.jobs.list);

    // Job workflow on a ticket
    r.get('/services/:id/job', P('services.view'), C.jobs.detail);
    r.get('/services/:id/previous', P('services.view'), C.jobs.previous);
    r.get('/services/:id/visits/:visitId', P('services.view'), C.jobs.visit);
    r.get('/services/:id/crew-options', P('services.assign'), C.jobs.crewOptions);
    r.post('/services/:id/reallocate', P('services.assign'), validate({ body: V.job.reallocate }), C.jobs.reallocate);
    r.patch('/services/:id/customer', P('services.view', 'customers.edit'), validate({ body: V.job.customer }), C.jobs.editCustomer);
    r.post('/services/:id/voice', P('services.edit'), validate({ body: V.job.voice }), C.jobs.addVoice);
    r.delete('/services/:id/voice/:fileId', P('services.edit'), C.jobs.removeVoice);
    r.post('/services/:id/review/approve', P('services.assign'), validate({ body: V.job.reviewApprove }), C.jobs.approveReview);
    r.post('/services/:id/report-link', P('services.assign'), C.jobs.rotateReport);
    r.post('/services/:id/start', P('services.edit'), validate({ body: V.job.start }), C.jobs.start);
    r.post('/services/:id/location', P('services.edit'), validate({ body: V.job.location }), C.jobs.location);
    r.post('/services/:id/photos', P('services.edit'), validate({ body: V.job.photos }), C.jobs.addPhotos);
    r.delete('/services/:id/photos/:fileId', P('services.edit'), C.jobs.removePhoto);
    r.post('/services/:id/extras', P('services.edit'), validate({ body: V.job.extra }), C.jobs.addExtra);
    r.delete('/services/:id/extras/:eid', P('services.edit'), C.jobs.removeExtra);
    r.post('/services/:id/discount-request', P('services.edit'), validate({ body: V.job.discountRequest }), C.jobs.requestDiscount);
    r.delete('/services/:id/discount-request', P('services.edit'), C.jobs.withdrawDiscount);
    r.post('/services/:id/discount-decision', P('services.assign'), validate({ body: V.job.discountDecision }), C.jobs.decideDiscount);
    r.post('/services/:id/signature', P('services.edit'), validate({ body: V.job.signature }), C.jobs.sign);
    r.post('/services/:id/done', P('services.edit'), validate({ body: V.job.done }), C.jobs.done);
    r.post('/services/:id/pending', P('services.edit'), validate({ body: V.job.pending }), C.jobs.pending);
    r.post('/services/:id/review', P('services.edit'), validate({ body: V.job.review }), C.jobs.review);
    r.post('/services/:id/settle', anyPerm('services.edit', 'payments.create'), validate({ body: V.job.settle }), C.jobs.settle);
    r.post('/services/:id/workbill', requireFeature('billing'), P('billing.create'), validate({ body: V.job.workbill }), C.jobs.workbill);
    r.put('/services/:id/quote', anyPerm('services.assign', 'billing.create'), validate({ body: V.job.quote }), C.jobs.saveQuote);
    r.post('/services/:id/bill', anyPerm('services.assign', 'billing.create'), validate({ body: V.job.quote }), C.jobs.makeBill);
    r.get('/discount-requests', P('services.assign'), C.jobs.pendingDiscounts);

    // Materials on a ticket
    r.post('/services/:id/materials/request', P('materials.use'), validate({ body: V.material.request }), C.materials.request);
    r.post('/services/:id/materials/usage', P('services.edit'), validate({ body: V.material.usage }), C.materials.usage);
    r.post('/services/:id/materials/return', P('materials.approve'), validate({ body: V.material.returns }), C.materials.returns);
    r.post('/services/:id/materials', P('materials.approve'), validate({ body: V.material.issue }), C.materials.issue);
    r.post('/services/:id/materials/:mid/approve', P('materials.approve'), validate({ body: V.material.approve }), C.materials.approve);
    r.post('/services/:id/materials/:mid/reject', P('materials.approve'), validate({ body: V.material.reject }), C.materials.reject);
    r.patch('/services/:id/materials/:mid', anyPerm('materials.approve', 'services.assign'), validate({ body: V.material.price }), C.materials.price);
    r.delete('/services/:id/materials/:mid', anyPerm('materials.use', 'materials.approve'), C.materials.cancel);
    r.get('/mat-requests', P('materials.approve'), C.materials.pending);
    r.get('/svc-products', anyPerm('materials.use', 'materials.approve'), validate({ query: V.material.products }), C.materials.products);

    // Material issues
    r.get('/mat-issues', anyPerm('materials.use', 'materials.approve'), validate({ query: V.issue.list }), C.materials.issues);
    r.post('/mat-issues/:id/reason', anyPerm('materials.use', 'materials.approve'), validate({ body: V.issue.reason }), C.materials.reason);
    r.post('/mat-issues/:id/receive', P('materials.approve'), validate({ body: V.issue.receive }), C.materials.receive);
    r.post('/mat-issues/:id/decide', P('materials.approve'), validate({ body: V.issue.decide }), C.materials.decide);

    // Warranty & service cases
    r.get('/warranty/cases', P('warranty.view'), validate({ query: V.warranty.list }), C.warranty.list);
    r.post('/warranty/cases', P('warranty.create'), validate({ body: V.warranty.create }), C.warranty.create);
    r.get('/warranty/cases/:id', P('warranty.view'), C.warranty.get);
    r.patch('/warranty/cases/:id', P('warranty.edit'), validate({ body: V.warranty.update }), C.warranty.update);
    r.delete('/warranty/cases/:id', P('warranty.delete'), C.warranty.remove);
    r.post('/warranty/cases/:id/status', P('warranty.edit'), validate({ body: V.warranty.status }), C.warranty.status);
    r.post('/warranty/cases/:id/notes', P('warranty.view'), validate({ body: V.warranty.note }), C.warranty.note);
    r.post('/warranty/cases/:id/transport', P('warranty.edit'), validate({ body: V.warranty.transport }), C.warranty.transport);
    r.patch('/warranty/cases/:id/transport/:tid', P('warranty.edit'), validate({ body: V.warranty.transport }), C.warranty.updateTransport);
    r.delete('/warranty/cases/:id/transport/:tid', P('warranty.edit'), C.warranty.removeTransport);
    r.post('/warranty/cases/:id/photos', P('warranty.view'), validate({ body: V.warranty.photos }), C.warranty.photos);
    r.delete('/warranty/cases/:id/photos/:fileId', P('warranty.edit'), C.warranty.removePhoto);
    r.post('/warranty/cases/:id/voice', P('warranty.view'), validate({ body: V.warranty.voice }), C.warranty.voice);
    r.delete('/warranty/cases/:id/voice/:fileId', P('warranty.edit'), C.warranty.removeVoice);
    r.post('/warranty/cases/:id/payments', P('warranty.edit', 'payments.create'), validate({ body: V.warranty.customerPayment }), C.warranty.customerPayment);
    r.post('/warranty/cases/:id/convert', P('warranty.edit', 'services.create'), C.warranty.convert);
    r.get('/warranty/partners', P('warranty.view'), C.warranty.partners);
    r.get('/warranty/engineers', anyPerm('warranty.create', 'warranty.edit'), C.warranty.engineers);
    r.get('/warranty/gstin/:gstin', anyPerm('warranty.create', 'warranty.edit'), validate({ params: V.warranty.gstin }), C.warranty.gstin);
    r.post('/warranty/partners', P('warranty.create'), validate({ body: V.warranty.partner.create }), C.warranty.createPartner);
    r.get('/warranty/partners/:id', P('warranty.view'), C.warranty.partner);
    r.patch('/warranty/partners/:id', P('warranty.edit'), validate({ body: V.warranty.partner.update }), C.warranty.updatePartner);
    r.post('/warranty/partners/:id/payments', P('warranty.edit', 'payments.create'), validate({ body: V.warranty.partnerPayment }), C.warranty.payPartner);
    r.delete('/warranty/partner-payments/:id', P('warranty.edit', 'payments.delete'), C.warranty.removePartnerPayment);

    // Settings lists, crew stats, field collections
    r.get('/service-config', P('services.view'), C.ops.config);
    r.put('/service-config', P('settings.manage'), validate({ body: V.ops.settings }), C.ops.setConfig);
    // Profile → Issue / Job types: whoever creates services may add a missing choice; only Organization settings removes one.
    r.post('/service-config/types/:kind', P('services.create'), validate({ params: V.ops.typeKind, body: V.ops.typeName }), C.ops.addType);
    r.delete('/service-config/types/:kind', P('settings.manage'), validate({ params: V.ops.typeKind, query: V.ops.typeName }), C.ops.removeType);
    r.get('/service-config/report', P('settings.manage'), C.report.settings);
    r.put('/service-config/report', P('settings.manage'), validate({ body: V.ops.report }), C.report.save);
    r.get('/svc-accounts', anyPerm('services.edit', 'payments.create', 'warranty.edit'), C.ops.accounts);
    r.get('/crew/stats', P('services.assign'), validate({ query: V.ops.crew }), C.ops.crew);
    r.get('/crew/engineers', P('services.assign'), C.ops.engineers);
    r.get('/collections', P('payments.view'), C.ops.collections);
    r.post('/collections/confirm', P('payments.create'), validate({ body: V.ops.confirm }), C.ops.confirm);
  },
  jobs: [{ name: 'warranty.overdue', everyMs: 6 * 60 * 60 * 1000, run: overdueDigest }],
  seedPeople,
  seed,
};
