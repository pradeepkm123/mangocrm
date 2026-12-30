import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ok, ApiError } from '../../utils/errors.js';
import env from '../../config/env.js';
import { MAX_FILE_BYTES } from '../../services/files.service.js';
import { requirePartner } from '../partners/service.js';
import './model.js';
import './scopes.js';
import * as S from './service.js';
import * as B from './statement.js';
import { V } from './validators.js';

const proofUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
const statementUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const portalUploads = rateLimit({ windowMs: 60_000, limit: env.isTest ? 10000 : 30, standardHeaders: 'draft-7', legacyHeaders: false });
const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
/** Any one of these permissions (requirePerm needs all of its own). */
const ANY = (...perms) => (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`)));
const VERIFY = P('payments.verify');
// Whoever records money: the payment dialogs check a reference as it is typed (it names the other
// payment, so office roles only) and show the proof rule (a technician collecting on site too).
const RECORDS = ANY('payments.verify', 'payments.create', 'purchases.create');
const RULES = ANY('payments.verify', 'payments.create', 'purchases.create', 'services.edit');
const TRADE = requirePartner('distributor', 'dealer');
const DIST = requirePartner('distributor');

/**
 * Proof of payment and transaction checks (docs/CHANNEL_NETWORK_PLAN.md, phase B).
 * - Billing › Payment checks (/payment-checks, payments.verify): every receipt and vendor payment
 *   with its proof, reference and flags; partners' reports; verify, reject (reverses the money),
 *   add proof; bank statements matched line by line; the Super Admin's rules and Razorpay keys.
 * - The partner portal (/portal/trade): a distributor or dealer uploads proof, reports a payment it
 *   made to the company or (a dealer) to its distributor, and a distributor decides those made to it.
 * The proof itself is attached where the money is recorded (proofFileIds on every payment form).
 */
export default {
  key: 'payproof',
  feature: 'billing',
  paths: ['/payment-checks'],
  routes(r) {
    r.get('/payment-checks', VERIFY, validate({ query: V.list }), async (req, res) => ok(res, await S.listChecks(req.ctx, q(req))));
    r.get('/payment-checks/settings', RULES, async (req, res) => ok(res, await S.getSettings(req.ctx)));
    r.put('/payment-checks/settings', VERIFY, validate({ body: V.settings }), async (req, res) => ok(res, await S.updateSettings(req.ctx, req.body)));
    r.get('/payment-checks/reference', RECORDS, validate({ query: V.reference }), async (req, res) => ok(res, await S.checkReference(req.ctx, q(req))));
    // Bank statements
    r.get('/payment-checks/statements', VERIFY, validate({ query: V.statements }), async (req, res) => ok(res, await B.listStatements(req.ctx, q(req))));
    r.post('/payment-checks/statements', VERIFY, statementUpload.single('file'), validate({ body: V.statementBody }), async (req, res) => created(res, await B.uploadStatement(req.ctx, req.file, req.body)));
    r.get('/payment-checks/statements/:id', VERIFY, validate({ params: V.idParam }), async (req, res) => ok(res, await B.getStatement(req.ctx, req.params.id)));
    r.put('/payment-checks/statements/:id/columns', VERIFY, validate({ params: V.idParam, body: V.columns }), async (req, res) => ok(res, await B.setColumns(req.ctx, req.params.id, req.body)));
    r.post('/payment-checks/statements/:id/verify', VERIFY, validate({ params: V.idParam, body: V.statementVerify }), async (req, res) => ok(res, await B.verifyFromStatement(req.ctx, req.params.id, req.body, S.verifyCheck)));
    r.delete('/payment-checks/statements/:id', VERIFY, validate({ params: V.idParam }), async (req, res) => { await B.removeStatement(req.ctx, req.params.id); res.status(204).end(); });
    // One payment
    r.get('/payment-checks/:id', VERIFY, validate({ params: V.idParam }), async (req, res) => ok(res, await S.getCheck(req.ctx, req.params.id)));
    r.post('/payment-checks/:id/verify', VERIFY, validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await S.verifyCheck(req.ctx, req.params.id, req.body)));
    r.post('/payment-checks/:id/reject', VERIFY, validate({ params: V.idParam, body: V.reject }), async (req, res) => ok(res, await S.rejectCheck(req.ctx, req.params.id, req.body)));
    r.post('/payment-checks/:id/proof', VERIFY, validate({ params: V.idParam, body: V.proof }), async (req, res) => ok(res, await S.attachProof(req.ctx, req.params.id, req.body)));

    // ---------------------------------------------------------------- the partner portal
    r.post('/portal/trade/files', TRADE, portalUploads, proofUpload.single('file'), async (req, res) => created(res, await S.uploadPortalProof(req.ctx, req.file)));
    r.get('/portal/trade/payment-checks', TRADE, validate({ query: V.portalList }), async (req, res) => ok(res, await S.portalChecks(req.ctx, q(req))));
    r.post('/portal/trade/payment-reports', TRADE, validate({ body: V.report }), async (req, res) => created(res, await S.reportPayment(req.ctx, req.body)));
    r.get('/portal/trade/payment-checks/:id', TRADE, validate({ params: V.idParam }), async (req, res) => ok(res, await S.getPortalCheck(req.ctx, req.params.id)));
    r.post('/portal/trade/payment-checks/:id/proof', TRADE, validate({ params: V.idParam, body: V.proof }), async (req, res) => ok(res, await S.portalProof(req.ctx, req.params.id, req.body)));
    r.post('/portal/trade/payment-checks/:id/verify', DIST, validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await S.portalVerify(req.ctx, req.params.id, req.body)));
    r.post('/portal/trade/payment-checks/:id/reject', DIST, validate({ params: V.idParam, body: V.reject }), async (req, res) => ok(res, await S.portalReject(req.ctx, req.params.id, req.body)));
  },
  // The checks, the reference register and the statements go with the billing data.
  wipe: [{ key: 'billing', models: ['PaymentCheck', 'PaymentReference', 'BankStatement'] }],
};
