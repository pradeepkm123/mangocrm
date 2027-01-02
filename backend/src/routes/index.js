import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import mongoose from 'mongoose';
import env from '../config/env.js';
import { requireAuth, requirePerm, requireSuperAdmin, requireFeature } from '../middleware/auth.js';
import { validate } from '../middleware/common.js';
import { passwordSignInLimit, codeSignInLimit } from '../middleware/signInLimit.js';
import { forgotPasswordLimit } from '../middleware/recoveryLimit.js';
import { ApiError } from '../utils/errors.js';
import * as V from '../validators/index.js';
import * as A from '../controllers/auth.controller.js';
import { lead, customer, service, task, bill } from '../controllers/crm.controller.js';
import { users, roles, misc, platform } from '../controllers/admin.controller.js';
import * as Files from '../controllers/files.controller.js';
import { MAX_FILE_BYTES } from '../services/files.service.js';
import { modules } from '../modules/index.js';
import { portalGuard } from '../modules/partners/staff.js';
import { noStore } from '../modules/hrms/no-store.js';

const r = Router();
const P = requirePerm;
/** Any one of the permissions (P needs all of them). */
const anyOf = (...perms) => {
  const mw = (req, _res, next) => {
    if (!req.ctx) return next(ApiError.unauthorized());
    return perms.some((p) => req.ctx.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`));
  };
  mw.permissions = perms;
  return mw;
};

// CSV uploads: memory storage, 5 MB, CSV mime/extension only.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => (/\.csv$/i.test(file.originalname) && /csv|text\/plain|excel/.test(file.mimetype) ? cb(null, true) : cb(ApiError.badRequest('Only .csv files are accepted'))),
});

// General uploads (photos, voice notes, documents): memory storage, one file, type checked by the files service.
const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
const uploadLimiter = rateLimit({ windowMs: 60_000, limit: env.isTest ? 10000 : 60, standardHeaders: 'draft-7', legacyHeaders: false });

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: env.isTest ? 1000 : 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait a few minutes.' } } });

/** Refresh/logout use the cookie; require a custom header so cross-site forms cannot trigger them (CSRF). */
const csrfHeader = (req, _res, next) => (req.get('x-requested-with') === 'crm' ? next() : next(ApiError.forbidden('Missing CSRF header')));

// Every answer under /portal is a partner's own money, orders, stock and people: `private, no-store`, so a shared computer keeps none of it
// in the browser's cache after sign-out (modules/hrms/no-store.js says why). Mounted once, ahead of every module's /portal route and of the
// sign-in check (a refusal carries it too); PDFs and files set their own header afterwards. (A function of its own: /hrms has its one mount.)
r.use('/portal', (req, res, next) => noStore(req, res, next));

// ---------- Health ----------
r.get('/health', (_req, res) => res.json({ status: 'ok', db: mongoose.connection.readyState === 1 ? 'up' : 'down', time: new Date().toISOString() }));

// ---------- Auth ----------
r.get('/auth/options', A.options);
r.post('/auth/register', authLimiter, A.signupGate, validate({ body: V.auth.register }), A.register);
// Signing in is limited by failed attempts, per email and address and per address, with a ceiling that only slows (middleware/signInLimit.js). The reset mail has its own
// per-address and per-email counters (middleware/recoveryLimit.js), apart from signing in. The other routes below count every attempt per address: sign-up mails an email once (a second try is refused as taken), and verification, reset and invitation take a random one-time token, not an email.
r.post('/auth/login', ...passwordSignInLimit, validate({ body: V.auth.login }), A.login);
r.post('/auth/refresh', csrfHeader, A.refresh);
r.post('/auth/logout', csrfHeader, A.logout);
r.post('/auth/verify-email', authLimiter, validate({ body: V.auth.verify }), A.verifyEmail);
r.post('/auth/forgot-password', ...forgotPasswordLimit, validate({ body: V.auth.forgot }), A.forgot);
r.post('/auth/reset-password', authLimiter, validate({ body: V.auth.reset }), A.reset);
r.post('/auth/accept-invite', authLimiter, validate({ body: V.auth.reset }), A.acceptInvite);
// The second step of a sign-in with two-factor on: the challenge from /auth/login and a code.
r.post('/auth/login/two-factor', ...codeSignInLimit, validate({ body: V.auth.loginCode }), A.loginCode);

// Signed file downloads: the HMAC signature in the URL is the capability (no session needed for <img>/<audio>).
r.get('/files/:id/raw', Files.raw);

// Module routes that must work without a session (provider webhooks, device ingestion with their own tokens).
for (const m of modules) m.publicRoutes?.(r);

r.use(requireAuth); // ---- everything below needs a valid access token ----

// A vendor's or dealer's portal login reaches the portal, its own account and its notifications;
// every other route is closed to it, whatever the route's own checks say.
const PARTNER_ROUTES = [/^\/portal(\/|$)/, /^\/auth\/(me|logout-all|change-password|sessions|two-factor(\/[\w-]+)?)\/?$/, /^\/notifications(\/|$)/];
// Old Data (modules/olddata) does not exist for them: the same answer as a route that is not there (404), not "closed" (403).
const PARTNER_HIDDEN = [/^\/old-data(\/|$)/];
r.use((req, _res, next) => (!req.ctx?.tradePartnerId || PARTNER_ROUTES.some((re) => re.test(req.path))
  ? next()
  : next(PARTNER_HIDDEN.some((re) => re.test(req.path)) ? ApiError.notFound('Route not found') : ApiError.forbidden('Not available in the partner portal'))));

// Someone the company requires to use two-factor sign-in who has not set it up reaches only that set-up
// and their own account until they do (services/twofactor.service.js).
const SETUP_ROUTES = [/^\/auth\/(me|logout-all|two-factor(\/[\w-]+)?)\/?$/];
r.use((req, _res, next) => (!req.ctx?.twoFactorSetup || SETUP_ROUTES.some((re) => re.test(req.path))
  ? next()
  : next(new ApiError(403, 'TWO_FACTOR_SETUP', 'Your company requires two-factor sign-in. Set it up to continue.'))));

// A partner's own people: every portal route needs the area's permission of the login's role
// (modules/partners/staff.js RULES); its business administrator may do everything.
r.use(portalGuard);

// Plan gating for core modules (the reference's PLAN_MENU): leads, service desk, billing.
r.use('/leads', requireFeature('leads'));
r.use('/services', requireFeature('service'));
r.use('/billing', requireFeature('billing'));

// ---------- Files ----------
r.post('/files', uploadLimiter, fileUpload.single('file'), Files.upload);
r.get('/files/:id', Files.meta);
r.delete('/files/:id', Files.remove);

r.get('/auth/me', A.me);
r.post('/auth/logout-all', A.logoutAll);
r.post('/auth/resend-verification', A.resendVerification);
r.post('/auth/change-password', validate({ body: V.auth.changePassword }), A.changePassword);
r.get('/auth/sessions', A.sessions);
r.get('/auth/login-history', A.loginHistory);
// Two-factor sign-in: one's own (any login, portal logins included).
r.get('/auth/two-factor', A.twoFactor);
r.post('/auth/two-factor/setup', A.twoFactorSetup);
r.post('/auth/two-factor/enable', validate({ body: V.auth.code }), A.twoFactorEnable);
r.post('/auth/two-factor/disable', validate({ body: V.auth.disableTwoFactor }), A.twoFactorDisable);
r.post('/auth/two-factor/recovery-codes', validate({ body: V.auth.code }), A.twoFactorRecovery);
r.patch('/users/me', validate({ body: V.user.me }), users.updateMe);

// ---------- Dashboard, reports, search, notifications ----------
r.get('/dashboard', P('dashboard.view'), validate({ query: V.range }), misc.dashboard);
r.get('/reports', P('reports.view'), validate({ query: V.range }), misc.reports);
r.get('/reports/performance', P('reports.view'), validate({ query: V.range }), users.performance);
r.get('/search', misc.search);
r.get('/notifications', misc.notifications);
r.post('/notifications/read', misc.readNotification);
r.post('/notifications/:id/read', misc.readNotification);

// ---------- Leads ----------
r.get('/leads', P('leads.view'), validate({ query: V.lead.list }), lead.list);
r.get('/leads/stats', P('leads.view'), lead.stats);
r.get('/leads/duplicates', P('leads.view'), lead.duplicates);
r.get('/leads/export', P('leads.export'), validate({ query: V.lead.list }), lead.exportCsv);
r.post('/leads/import', P('leads.import'), upload.single('file'), lead.importCsv);
r.post('/leads/bulk', P('leads.edit'), validate({ body: V.lead.bulk }), lead.bulk);
r.post('/leads', P('leads.create'), validate({ body: V.lead.create }), lead.create);
r.get('/leads/:id', P('leads.view'), lead.get);
r.patch('/leads/:id', P('leads.edit'), validate({ body: V.lead.update }), lead.update);
r.post('/leads/:id/stage', P('leads.edit'), validate({ body: V.lead.stage }), lead.stage);
r.post('/leads/:id/notes', P('leads.edit'), validate({ body: V.lead.note }), lead.note);
r.post('/leads/:id/convert', P('leads.edit', 'customers.create'), validate({ body: V.lead.convert }), lead.convert);
// Find or create the lead's customer (by phone / email, like convert) without changing its stage.
r.post('/leads/:id/customer', P('leads.edit', 'customers.create'), lead.customer);
r.delete('/leads/:id', P('leads.delete'), lead.remove);
r.put('/leads/:id/site', P('leads.edit'), validate({ body: V.lead.site }), lead.pinSite);
r.delete('/leads/:id/site', P('leads.edit'), lead.clearSite);

// ---------- Customers ----------
r.get('/customers', P('customers.view'), customer.list);
r.get('/customers/pick', P('customers.view'), customer.pick);
r.get('/customers/export', P('customers.export'), customer.exportCsv);
r.get('/customers/gstin/:gstin', anyOf('customers.create', 'customers.edit'), validate({ params: V.customer.gstin }), customer.gstin);
r.post('/customers', P('customers.create'), validate({ body: V.customer.create }), customer.create);
r.get('/customers/:id', P('customers.view'), customer.get);
r.get('/customers/:id/full', P('customers.view'), customer.full);
r.patch('/customers/:id', P('customers.edit'), validate({ body: V.customer.update }), customer.update);
r.post('/customers/:id/merge', P('customers.edit', 'customers.delete'), validate({ body: V.customer.merge }), customer.merge);
r.post('/customers/:id/notes', P('customers.edit'), validate({ body: V.lead.note }), customer.note);
r.delete('/customers/:id', P('customers.delete'), customer.remove);

// ---------- Services (service desk) ----------
r.get('/services', P('services.view'), service.list);
r.get('/services/counts', P('services.view'), service.counts);
r.get('/services/pipeline', P('services.view'), service.pipeline);
r.get('/services/issue-types', P('services.view'), service.issueTypes);
r.get('/services/tabs', P('services.view'), service.tabs);
r.get('/services/technicians', P('services.view'), service.technicians);
r.post('/services', P('services.create'), validate({ body: V.service.create }), service.create);
r.get('/services/:id', P('services.view'), service.get);
r.patch('/services/:id', P('services.edit'), validate({ body: V.service.update }), service.update);
r.post('/services/:id/assign', P('services.assign'), validate({ body: V.service.assign }), service.assign);
r.post('/services/:id/status', P('services.edit'), validate({ body: V.service.status }), service.status);
r.post('/services/:id/notes', P('services.edit'), validate({ body: V.service.note }), service.note);
r.delete('/services/:id', P('services.delete'), service.remove);

// ---------- Tasks / To-do ----------
r.get('/tasks', P('tasks.view'), task.day);
r.get('/tasks/days', P('tasks.view'), task.days);
r.post('/tasks', P('tasks.create'), validate({ body: V.task.create }), task.create);
r.patch('/tasks/:id', P('tasks.edit'), validate({ body: V.task.update }), task.update);
r.delete('/tasks/:id', P('tasks.delete'), task.remove);

// ---------- Products, billing documents, payments ----------
r.get('/products', P('products.view'), bill.products);
// The product a scanned barcode belongs to (404 when none has it).
r.get('/products/barcode', P('products.view'), validate({ query: V.product.barcode }), bill.productByBarcode);
r.post('/products', P('products.create'), validate({ body: V.product.create }), bill.createProduct);
r.patch('/products/:id', P('products.edit'), validate({ body: V.product.update }), bill.updateProduct);
r.delete('/products/:id', P('products.delete'), bill.removeProduct);

r.get('/billing/docs', P('billing.view'), bill.docs);
r.get('/billing/counts', P('billing.view'), bill.counts);
r.get('/billing/export', P('billing.export'), bill.exportCsv);
r.post('/billing/docs', P('billing.create'), validate({ body: V.billing.create }), bill.createDoc);
r.get('/billing/docs/:id', P('billing.view'), bill.doc);
r.patch('/billing/docs/:id', P('billing.edit'), validate({ body: V.billing.update }), bill.updateDoc);
r.post('/billing/docs/:id/status', P('billing.edit'), validate({ body: V.billing.status }), bill.status);
r.post('/billing/docs/:id/convert', P('billing.create'), validate({ body: V.billing.convert }), bill.convert);
r.delete('/billing/docs/:id', P('billing.delete'), bill.removeDoc);

r.get('/payments', P('payments.view'), bill.payments);
r.post('/payments', P('payments.create'), validate({ body: V.payment.create }), bill.pay);
r.delete('/payments/:id', P('payments.delete'), bill.removePayment);

// ---------- Team, roles, settings, audit ----------
r.get('/users/people', users.people);
r.get('/users', P('team.view'), users.list);
r.get('/users/hierarchy', P('team.view'), users.hierarchy);
r.get('/users/logins', P('team.view'), users.logins);
r.post('/users', P('team.create'), validate({ body: V.user.create }), users.create);
r.patch('/users/:id', P('team.edit'), validate({ body: V.user.update }), users.update);
r.post('/users/:id/reset-password', P('team.edit'), users.resetPassword);
r.get('/users/:id/features', P('team.view', 'roles.manage'), roles.memberFeatures);
r.put('/users/:id/features', P('team.view', 'roles.manage'), validate({ body: V.role.memberFeatures }), roles.setMemberFeatures);
r.post('/users/:id/resend-invite', P('team.create'), users.resendInvite);
// A lost phone: the Super Admin resets a person's two-factor sign-in (staff or portal login).
r.post('/users/:id/two-factor/reset', P('team.edit'), A.twoFactorReset);
r.delete('/users/:id', P('team.delete'), users.remove);

r.get('/roles', P('team.view'), roles.list);
r.put('/roles', P('roles.manage'), validate({ body: V.role.bulk }), roles.saveAll);
r.post('/roles', P('roles.manage'), validate({ body: V.role.create }), roles.create);
r.put('/roles/:id', P('roles.manage'), validate({ body: V.role.update }), roles.update);
r.delete('/roles/:id', P('roles.manage'), roles.remove);

r.get('/settings/organization', misc.org);
r.patch('/settings/organization', P('settings.manage'), validate({ body: V.settings.org }), misc.updateOrg);
// Who must use two-factor sign-in, and how many have it on (set by the Super Admin only).
r.get('/settings/security', P('settings.manage'), A.security);
r.put('/settings/security', P('settings.manage'), validate({ body: V.settings.security }), A.setSecurity);
r.get('/audit-logs', P('audit.view'), misc.audit);

// ---------- Feature modules (src/modules/*) ----------
for (const m of modules) {
  if (m.feature && m.paths?.length) r.use(m.paths, requireFeature(m.feature));
  m.routes?.(r);
}

// ---------- Platform super admin ----------
r.get('/platform/tenants', requireSuperAdmin, platform.tenants);
r.patch('/platform/tenants/:id', requireSuperAdmin, validate({ body: V.platform.updateTenant }), platform.updateTenant);

export default r;
