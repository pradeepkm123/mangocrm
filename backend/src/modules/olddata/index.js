import { rateLimit } from 'express-rate-limit';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import * as V from './validators.js';
import * as S from './service.js';
import * as F from './files.js';
import * as I from './importer.js';
import * as R from './records.js';
import { RATE_CAPS } from './catalog.js';
import { backupFilters } from './backup.js';
import { OldUpload, LegacyRecord, OldImport } from './models.js';

/**
 * Old Data (docs/modules/olddata.md): every staff login can send in old papers and spreadsheets (payment receipts, invoices,
 * customer and vendor details, ledgers) as PDF, Excel, CSV, Word, picture files; only Finance and the Super Admin handle them.
 * Plan feature `billing`.
 *  - olddata.upload: every staff login. Sends files in, sees only their own uploads and where each stands, can withdraw one
 *    until Finance starts on it. Never reads a file back, never sees what it became.
 *  - olddata.manage: Finance and the Super Admin only (ROLE_ONLY: the Roles and Team pages cannot grant it). The inbox, opening a
 *    file (audited), returning an upload, filing papers in the archive, reading spreadsheets into the system, the register.
 * Vendor, distributor and dealer logins and customers never see it: for them every route here is a 404 (routes/index.js).
 * The files are sent through POST /files with the purpose olddata.file (services/file-guards.js), then named in POST /old-data.
 */

/** Calls per minute and person, by what the route does. The cap is read on every call (catalog.js RATE_CAPS). */
const perPerson = (name, message) => rateLimit({
  windowMs: 60_000,
  limit: () => RATE_CAPS[name],
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `olddata:${name}:${req.ctx.tenantId}:${req.ctx.userId}`,
  handler: (_req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message } }),
});
const limit = {
  create: perPerson('create', 'You sent a lot of old data just now. Wait a minute and try again.'),
  read: perPerson('read', 'Too many requests. Wait a minute and try again.'),
  open: perPerson('open', 'You opened a lot of files just now. Wait a minute and try again.'),
  file: perPerson('file', 'Too many changes just now. Wait a minute and try again.'),
  preview: perPerson('preview', 'You read a lot of spreadsheets just now. Wait a minute and try again.'),
  commit: perPerson('commit', 'You read a lot of spreadsheets into the system just now. Wait a minute and try again.'),
  export: perPerson('export', 'You downloaded the register a few times just now. Wait a minute and try again.'),
};

const page = (res, r) => ok(res, r.data, r.meta);

export default {
  key: 'olddata',
  feature: 'billing',
  paths: ['/old-data'],
  routes(r) {
    const upload = P('olddata.upload');
    const manage = P('olddata.manage');

    // ---------- Every staff login: send, and see what was sent ----------
    r.get('/old-data/meta', upload, async (req, res) => ok(res, S.meta(req.ctx)));
    r.get('/old-data/mine', upload, limit.read, validate({ query: V.mineQuery }), async (req, res) => page(res, await S.mine(req.ctx, req.valid.query)));
    r.post('/old-data', upload, limit.create, validate({ body: V.createUpload }), async (req, res) => ok(res, await S.create(req.ctx, req.body), undefined, 201));

    // ---------- Finance and the Super Admin: fixed paths first, so that they are never read as an upload id ----------
    r.get('/old-data/archive', manage, limit.read, validate({ query: V.archiveQuery }), async (req, res) => page(res, await F.archive(req.ctx, req.valid.query)));
    r.get('/old-data/records', manage, limit.read, validate({ query: V.recordsQuery }), async (req, res) => page(res, await R.list(req.ctx, req.valid.query)));
    r.get('/old-data/records/export', manage, limit.export, validate({ query: V.exportQuery }), async (req, res) => {
      const out = await R.exportCsv(req.ctx, req.valid.query);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(out.text);
    });
    r.get('/old-data', manage, limit.read, validate({ query: V.inboxQuery }), async (req, res) => page(res, await S.inbox(req.ctx, req.valid.query)));

    // ---------- The sender takes an upload back (their own, while it is only received) ----------
    r.post('/old-data/:id/withdraw', upload, limit.create, async (req, res) => ok(res, await S.withdraw(req.ctx, req.params.id)));

    // ---------- One upload ----------
    r.get('/old-data/:id', manage, limit.read, async (req, res) => ok(res, await S.detail(req.ctx, req.params.id)));
    r.post('/old-data/:id/status', manage, limit.file, validate({ body: V.statusBody }), async (req, res) => ok(res, await S.setStatus(req.ctx, req.params.id, req.body)));
    r.delete('/old-data/:id', manage, limit.file, async (req, res) => { await S.remove(req.ctx, req.params.id); res.status(204).end(); });

    // ---------- One file of an upload ----------
    r.get('/old-data/:id/files/:fileId/open', manage, limit.open, async (req, res) => {
      const data = await F.open(req.ctx, req.params.id, req.params.fileId);
      res.setHeader('Cache-Control', 'private, no-store');
      ok(res, data);
    });
    r.post('/old-data/:id/files/:fileId/file', manage, limit.file, validate({ body: V.fileBody }), async (req, res) => ok(res, await F.file(req.ctx, req.params.id, req.params.fileId, req.body)));
    r.delete('/old-data/:id/files/:fileId/file', manage, limit.file, async (req, res) => ok(res, await F.unfile(req.ctx, req.params.id, req.params.fileId)));

    // ---------- Reading a spreadsheet into the system ----------
    r.get('/old-data/:id/files/:fileId/sheets', manage, limit.preview, async (req, res) => ok(res, await I.sheets(req.ctx, req.params.id, req.params.fileId)));
    r.post('/old-data/:id/files/:fileId/import/preview', manage, limit.preview, validate({ body: V.importBody }), async (req, res) => ok(res, await I.preview(req.ctx, req.params.id, req.params.fileId, req.body)));
    r.post('/old-data/:id/files/:fileId/import/commit', manage, limit.commit, validate({ body: V.importBody }), async (req, res) => ok(res, await I.commit(req.ctx, req.params.id, req.params.fileId, req.body)));
    r.delete('/old-data/:id/import/:batchId', manage, limit.file, async (req, res) => ok(res, await I.undo(req.ctx, req.params.id, req.params.batchId)));
  },
  // "Delete old data" (Settings): the uploads, the archive and the register of old records go, with their files (files whose record is an OldUpload).
  wipe: [{ key: 'olddata', label: 'Old data: uploaded papers, the archive and the register of old records', models: [OldUpload.modelName, LegacyRecord.modelName, OldImport.modelName] }],
  backupFilters,
};
