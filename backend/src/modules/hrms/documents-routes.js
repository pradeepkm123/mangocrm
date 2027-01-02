import * as V from './documents-validators.js';
import * as D from './documents.js';
import * as T from './templates.js';
import * as S from './payslips.js';
import * as E from './directory.js';
import { lettersSettingsView, saveLettersSettings } from './documents-settings.js';
import { sendConfidential } from './confidential.js';
import { assertOutsideOpenExit, assertExitLetterMayGoOn } from './documents-exit-gate.js';

/**
 * The routes of the employee documents area (docs/HRMS_PLAN.md H3): the vault and its letters, templates, the
 * letter settings, payslip files and the employee directory. Every one is `hrms.manage` (HR and the Super Admin
 * only): employees have no page for their documents, and Finance's payroll.manage gives no access here.
 * `h` is what the module's index.js shares: { manage, validate, ok, page }.
 */
export function registerDocumentRoutes(r, { manage, validate, ok, page }) {
  // ---------- Documents ----------
  r.get('/hrms/documents', manage, validate({ query: V.docList }), async (req, res) => page(res, await D.list(req.ctx, req.valid.query)));
  r.get('/hrms/documents/missing', manage, validate({ query: V.missingQuery }), async (req, res) => page(res, await D.missingReport(req.ctx, req.valid.query)));
  // A relieving letter or experience certificate of someone whose exit is open is made from the exit area, where the exit's gates apply (documents-exit-gate.js).
  r.post('/hrms/documents/generate', manage, validate({ body: V.generateBody }), async (req, res) => {
    await assertOutsideOpenExit(req.ctx, req.body);
    ok(res, await D.generateForEmployee(req.ctx, req.body), undefined, 201);
  });
  // A scan of one is refused the same way; a letter that already exists moves on (made again, approved, released) only when the exit area would make it.
  r.post('/hrms/documents', manage, validate({ body: V.uploadBody }), async (req, res) => {
    await assertOutsideOpenExit(req.ctx, req.body);
    ok(res, await D.upload(req.ctx, req.body), undefined, 201);
  });
  r.get('/hrms/documents/:id', manage, validate({ query: V.docQuery }), async (req, res) => ok(res, await D.get(req.ctx, req.params.id, req.valid.query)));
  r.patch('/hrms/documents/:id', manage, validate({ body: V.patchDoc }), async (req, res) => ok(res, await D.update(req.ctx, req.params.id, req.body)));
  // Made again: held by the same rule as approve and release (assertExitLetterMayGoOn), not refused like generate, because the exit area itself makes a letter
  // only when that rule holds. It only ever makes a DRAFT (DRAFT watermark, not approved, not released, nobody told): approving and releasing it wait for the exit again.
  r.post('/hrms/documents/:id/regenerate', manage, validate({ body: V.regenerateBody }), async (req, res) => {
    await assertExitLetterMayGoOn(req.ctx, req.params.id);
    ok(res, await D.regenerate(req.ctx, req.params.id, req.body));
  });
  r.post('/hrms/documents/:id/versions', manage, validate({ body: V.versionBody }), async (req, res) => ok(res, await D.addScan(req.ctx, req.params.id, req.body), undefined, 201));
  r.post('/hrms/documents/:id/approve', manage, async (req, res) => {
    await assertExitLetterMayGoOn(req.ctx, req.params.id);
    ok(res, await D.approve(req.ctx, req.params.id));
  });
  r.post('/hrms/documents/:id/release', manage, validate({ body: V.releaseBody }), async (req, res) => {
    await assertExitLetterMayGoOn(req.ctx, req.params.id);
    ok(res, await D.release(req.ctx, req.params.id, req.body));
  });
  r.post('/hrms/documents/:id/revoke', manage, validate({ body: V.revokeBody }), async (req, res) => ok(res, await D.revoke(req.ctx, req.params.id, req.body)));
  // The only way to a document's file: audited, a link that lasts five minutes, never cached.
  r.get('/hrms/documents/:id/open', manage, validate({ query: V.openQuery }), async (req, res) => sendConfidential(res, await D.openVersion(req.ctx, req.params.id, req.valid.query)));
  r.get('/hrms/documents/:id/access-log', manage, validate({ query: V.logQuery }), async (req, res) => page(res, await D.accessLog(req.ctx, req.params.id, req.valid.query)));

  // ---------- Templates ----------
  r.get('/hrms/templates', manage, validate({ query: V.templateList }), async (req, res) => ok(res, await T.list(req.ctx, req.valid.query)));
  r.post('/hrms/templates', manage, validate({ body: V.createTemplate }), async (req, res) => ok(res, await T.create(req.ctx, req.body), undefined, 201));
  r.post('/hrms/templates/defaults', manage, async (req, res) => { const out = await T.installDefaults(req.ctx); ok(res, out, undefined, out.created.length ? 201 : 200); });
  r.get('/hrms/templates/:id', manage, async (req, res) => ok(res, await T.get(req.ctx, req.params.id)));
  r.patch('/hrms/templates/:id', manage, validate({ body: V.patchTemplate }), async (req, res) => ok(res, await T.update(req.ctx, req.params.id, req.body)));
  r.post('/hrms/templates/:id/approve', manage, async (req, res) => ok(res, await T.approve(req.ctx, req.params.id)));

  // ---------- Letter settings ----------
  r.get('/hrms/letters/settings', manage, async (req, res) => ok(res, await lettersSettingsView(req.ctx)));
  r.put('/hrms/letters/settings', manage, validate({ body: V.lettersSettings }), async (req, res) => ok(res, await saveLettersSettings(req.ctx, req.body)));

  // ---------- Payslip files ----------
  r.post('/hrms/payslips/generate', manage, validate({ body: V.payslipGenerate }), async (req, res) => ok(res, await S.generate(req.ctx, req.body)));
  r.get('/hrms/payslips', manage, validate({ query: V.payslipList }), async (req, res) => page(res, await S.list(req.ctx, req.valid.query)));

  // ---------- Employee directory ----------
  r.get('/hrms/employees', manage, validate({ query: V.employeeList }), async (req, res) => page(res, await E.list(req.ctx, req.valid.query)));
  r.get('/hrms/employees/:id', manage, validate({ query: V.employeeQuery }), async (req, res) => ok(res, await E.get(req.ctx, req.params.id, req.valid.query)));
  r.patch('/hrms/employees/:id/profile', manage, validate({ body: V.profilePatch }), async (req, res) => ok(res, await E.updateProfile(req.ctx, req.params.id, req.body)));
  r.get('/hrms/employees/:id/documents', manage, async (req, res) => ok(res, await D.vault(req.ctx, req.params.id)));
}
