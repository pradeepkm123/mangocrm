import { describe, it, expect, beforeAll, vi } from 'vitest';
import zlib from 'node:zlib';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification, User } from '../src/models/index.js';
import { HrProfile, Payslip } from '../src/modules/hr/models.js';
import { EmployeeDocument, DocumentTemplate, DocumentAccessLog, DocumentCounter } from '../src/modules/hrms/documents-models.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { signedUrl } from '../src/utils/fileUrl.js';
import router from '../src/routes/index.js';
import * as docs from '../src/modules/hrms/documents.js';
import { payslipModel, paymentDateOf, snapshotHash } from '../src/modules/hrms/payslips.js';
import { parsePlaceholders, templateProblems, renderText } from '../src/modules/hrms/documents-templates.js';
import { formatProblem, formatReference } from '../src/modules/hrms/documents-settings.js';
import { unsupportedChars, printable } from '../src/modules/hrms/documents-pdf.js';

// A switch the mail tests below flip: whether the (mocked) mailer is set up. The mocked sender checks the attachments with the real rules (checkAttachments) and keeps what it was asked to send.
const mail = vi.hoisted(() => ({ configured: false, sent: [] }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  return {
    ...real,
    mailConfigured: () => mail.configured,
    sendMail: async (m) => { real.checkAttachments(m.attachments); if (!mail.configured) return { delivered: false, reason: 'SMTP_NOT_CONFIGURED' }; mail.sent.push(m); return { delivered: true }; },
  };
});

useTestApp();

/**
 * Phase H3 of the HRMS (docs/HRMS_PLAN.md): employee documents, letter templates, payslip files and the employee
 * directory. HR and the Super Admin run all of it; nobody else, and no partner login, reaches any of it.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const NOBODY = '507f1f77bcf86cd799439011';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const thisYear = ymd().slice(0, 4);
const month = ymd().slice(0, 7);
const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const prevMonth = shiftMonth(month, -1);
const daysIn = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).getUTCDate(); };
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const workingDays = (m) => Array.from({ length: daysIn(m) }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`).filter((d) => dow(d) !== 0);

/** The text of a PDF made by pdfkit: every shown string of every page, one per line. */
function pdfText(buf) {
  const s = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    let body;
    try { body = zlib.inflateSync(buf.subarray(start, end)).toString('latin1'); } catch { continue; }
    for (const t of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      let line = '';
      for (const h of t[1].matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], 'hex').toString('latin1');
      out.push(line);
    }
  }
  return out.join('\n');
}
const binary = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const fetchUrl = (url) => api.get(url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse(binary);

let org, admin, hr, hr2, mgr, sales, staff, finance, granted, plain, vendor, other, otherHr, tenantId, north, ana, ben, cara, p1, p2, p3;
const as = async (who) => buildContext(who.token);
const inTenant = (ctx, fn) => tenantStore.run({ tenantId: ctx.tenantId }, fn);

const memberOf = async (o, roleId, name) => {
  const email = `${name}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}@example.com`;
  const created = ok(await api.post(`${V}/users`).set(o.auth).send({ name, email, roleId, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: created.user.id, email, auth: bearer(login.accessToken), token: login.accessToken };
};
const upload = (who, { purpose = 'hr.doc', type = 'application/pdf', name = 'paper.pdf', data = Buffer.from('%PDF-1.4 scan') } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });

const settings = (body, who = hr) => api.put(`${V}/hrms/letters/settings`).set(who.auth).send(body);
const profile = (who, id, body) => api.patch(`${V}/hrms/employees/${id}/profile`).set(who.auth).send(body);
const generate = (who, body) => api.post(`${V}/hrms/documents/generate`).set(who.auth).send(body);
const approveTemplates = async (types) => {
  await api.post(`${V}/hrms/templates/defaults`).set(hr.auth).send({});
  const all = ok(await api.get(`${V}/hrms/templates`).set(hr.auth)).items;
  for (const t of all.filter((x) => types.includes(x.type) && x.status === 'draft')) ok(await api.post(`${V}/hrms/templates/${t.id}/approve`).set(hr2.auth).send());
};
/** The bytes of a version of a document, opened the way HR does: the audited opener, then the short link. */
const pdfOf = async (who, id, query = {}) => {
  const opened = ok(await api.get(`${V}/hrms/documents/${id}/open`).query(query).set(who.auth));
  const got = await fetchUrl(opened.url);
  expect(got.status).toBe(200);
  return got.body;
};

beforeAll(async () => {
  org = await newOrg('Docs');
  await setOrgPlan(org, 'enterprise');
  tenantId = org.user.tenantId;
  admin = { ...org, id: org.user.id };
  north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  hr = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  mgr = await addMember(org, 'branch_admin', { branchId: north });
  sales = await addMember(org, 'sales_executive');
  staff = await addMember(org, 'staff');
  finance = await addMember(org, 'finance');
  granted = await addMember(org, 'sales_executive');
  const base = ok(await api.get(`${V}/users/${granted.id}/features`).set(org.auth));
  ok(await api.put(`${V}/users/${granted.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'hrms.manage'] }));
  const plainRole = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'payroll.manage'] }), 201);
  plain = await memberOf(org, plainRole.id, 'plainrole');
  // The people the letters are for.
  ana = await addMember(org, 'sales_executive', { branchId: north, title: 'Sales Executive' });
  ben = await addMember(org, 'technician', { title: 'Field Technician' });
  cara = await addMember(org, 'staff');
  other = await newOrg('Neighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
  // A vendor's portal login.
  const accept = async (link) => bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(link).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
  const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Docs Vendor', phone: '9840077001' }), 201);
  const lg = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
  vendor = { auth: await accept(lg.devInviteLink) };
});

describe('letter templates: a strict whitelist, drafts until approved', () => {
  it('reads placeholders strictly and names every one that is not allowed', () => {
    expect(parsePlaceholders('Dear {{ employee_name }}, joined {{join_date}} {{extra.last_day}}').keys).toEqual(['employee_name', 'join_date', 'extra.last_day']);
    const probs = templateProblems('nda', { body: 'Hi {{employee_name}} {{ssn}} {{extra.Bad}}' });
    expect(probs).toEqual(['In the body: {{extra.Bad}} is not a placeholder', 'Unknown placeholder {{ssn}}']);
    expect(templateProblems('nda', { body: '{{ssn}}' })).toEqual(['Unknown placeholder {{ssn}}']);
    expect(templateProblems('nda', { body: '{{salary_monthly}}' })[0]).toMatch(/not allowed in non-disclosure agreement/);
    expect(templateProblems('offer_letter', { body: '{{salary_monthly}} {{extra.start_day}}' })).toEqual([]);
    expect(templateProblems('nda', { body: 'Open {{employee_name' })[0]).toMatch(/not closed/);
    expect(templateProblems('nda', { subject: '{{pan_number}}', body: 'x' })[0]).toBe('Unknown placeholder {{pan_number}}');
    // A value is never read as a placeholder again.
    expect(renderText('Hello {{employee_name}}', { employee_name: '{{salary_monthly}}', salary_monthly: 'Rs. 1' })).toBe('Hello {{salary_monthly}}');
    expect(formatProblem('OFR/{year}/{seq:4}')).toBeNull();
    expect(formatProblem('OFR/{year}')).toMatch(/exactly one \{seq\}/);
    expect(formatProblem('OFR/{month}/{seq}')).toMatch(/not a token/);
    expect(formatProblem('<b>{seq}')).toMatch(/letters, digits/);
    expect(formatReference('REL-{yy}-{seq:3}', { year: 2027, seq: 7 })).toBe('REL-27-007');
    expect(unsupportedChars('Ana Raman, Rs. 5 – ok’s')).toEqual([]);
    expect(unsupportedChars('த')).toEqual(['த']);
    expect(printable('₹500', { strict: true }).text).toBe('Rs. 500');
    expect(() => printable('த', { strict: true, what: 'The name' })).toThrow(/The name has letters the PDF font cannot print/);
    expect(printable('a த b', { strict: false })).toEqual({ text: 'a ? b', lost: 1 });
  });

  it('the standard set is installed once, as drafts that make no letter', async () => {
    const first = ok(await api.post(`${V}/hrms/templates/defaults`).set(hr.auth).send({}), 201);
    expect(first.created.map((t) => t.type).sort()).toEqual(['appointment_letter', 'employment_agreement', 'experience_certificate', 'nda', 'offer_letter', 'relieving_letter', 'salary_revision']);
    for (const t of first.created) expect(t).toMatchObject({ status: 'draft', version: 1, isDefault: true, notice: expect.stringMatching(/review/i) });
    expect(first.notice).toMatch(/adviser review/);
    const again = ok(await api.post(`${V}/hrms/templates/defaults`).set(hr.auth).send({}));
    expect(again.created).toEqual([]);
    expect(again.skipped).toHaveLength(7);
    expect(await DocumentTemplate.countDocuments({ tenantId }).setOptions(X)).toBe(7);
    const list = ok(await api.get(`${V}/hrms/templates`).set(hr.auth));
    expect(list.approved.offer_letter).toBe(0);
    expect(list.placeholders.map((p) => p.key)).toContain('employee_name');
    expect(list.placeholders.find((p) => p.key === 'salary_monthly').salary).toBe(true);
    expect(list.types.find((t) => t.key === 'offer_letter').salary).toBe(true);
    const offer = first.created.find((t) => t.type === 'offer_letter');
    const full = ok(await api.get(`${V}/hrms/templates/${offer.id}`).set(hr.auth));
    expect(full.body).toContain('{{employee_name}}');
    expect(full.extras).toEqual([]);
    expect(first.created.find((t) => t.type === 'relieving_letter').extras).toEqual(['last_working_day']);
    // A draft template makes nothing.
    await settings({ signatoryName: 'Meena Iyer', signatoryTitle: 'Director' });
    const r = await generate(hr, { userId: ana.id, type: 'offer_letter' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/no approved template/);
    expect(await EmployeeDocument.countDocuments({ tenantId }).setOptions(X)).toBe(0);
  });

  it('refuses a template naming the placeholder that is not allowed; an edit is a new version that needs approving again', async () => {
    const bad = await api.post(`${V}/hrms/templates`).set(hr.auth).send({ type: 'nda', name: 'Bad NDA', body: 'Dear {{employee_name}}, your id is {{aadhaar}}.' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toBe('Unknown placeholder {{aadhaar}}');
    expect(bad.body.error.details.fieldErrors.body).toEqual(['Unknown placeholder {{aadhaar}}']);
    const salary = await api.post(`${V}/hrms/templates`).set(hr.auth).send({ type: 'nda', name: 'Salary NDA', body: 'You earn {{salary_monthly}}.' });
    expect(salary.status).toBe(422);
    expect(salary.body.error.message).toMatch(/\{\{salary_monthly\}\} is not allowed in non-disclosure agreement/);
    // HTML is not markup: it is text.
    const html = ok(await api.post(`${V}/hrms/templates`).set(hr.auth).send({ type: 'nda', name: 'Html NDA', body: '<script>alert(1)</script> Dear {{employee_name}}' }), 201);
    expect(html.status).toBe('draft');
    const t = ok(await api.post(`${V}/hrms/templates`).set(hr.auth).send({ type: 'nda', name: 'Short NDA', subject: 'NDA', body: 'Dear {{employee_name}}, please keep our work private.' }), 201);
    const approved = ok(await api.post(`${V}/hrms/templates/${t.id}/approve`).set(hr2.auth).send());
    expect(approved).toMatchObject({ status: 'approved', version: 1, approvedVersion: 1 });
    expect((await api.post(`${V}/hrms/templates/${t.id}/approve`).set(hr2.auth).send()).status).toBe(409);
    const edited = ok(await api.patch(`${V}/hrms/templates/${t.id}`).set(hr.auth).send({ body: 'Dear {{employee_name}}, please keep our work private and safe.' }));
    expect(edited).toMatchObject({ status: 'draft', version: 2, approvedAt: null, approvedVersion: null });
    expect(edited.revisions).toEqual([expect.objectContaining({ version: 1, body: 'Dear {{employee_name}}, please keep our work private.' })]);
    expect((await api.patch(`${V}/hrms/templates/${t.id}`).set(hr.auth).send({ body: 'Dear {{employee_name}}, please keep our work private and safe.' })).status).toBe(400);
    expect((await api.patch(`${V}/hrms/templates/${t.id}`).set(hr.auth).send({ body: 'Dear {{nope}}' })).status).toBe(422);
    const audit = (await AuditLog.find({ tenantId, entityId: t.id }).setOptions(X).sort({ createdAt: 1 }).lean());
    expect(audit.map((a) => a.action)).toEqual(['hrms.template.create', 'hrms.template.approve', 'hrms.template.update']);
    expect(audit[2].changes).toEqual({ body: 'changed' });
    await DocumentTemplate.deleteMany({ tenantId, name: { $in: ['Html NDA', 'Short NDA'] } }).setOptions(X);
  });
});

const dateText = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
let offer;

describe('letters: made from approved templates, previewed, approved by someone else, released, versioned', () => {
  it('will not make a letter until the company says who signs', async () => {
    const o = await newOrg('NoSignatory');
    await setOrgPlan(o, 'enterprise');
    const h = await addMember(o, 'hr');
    const w = await addMember(o, 'staff');
    ok(await api.post(`${V}/hrms/templates/defaults`).set(h.auth).send({}), 201);
    const t = ok(await api.get(`${V}/hrms/templates`).set(h.auth)).items.find((x) => x.type === 'nda');
    ok(await api.post(`${V}/hrms/templates/${t.id}/approve`).set(o.auth).send());
    const r = await generate(h, { userId: w.id, type: 'nda' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('LETTER_SETTINGS_MISSING');
    expect(await DocumentCounter.countDocuments({ tenantId: o.user.tenantId }).setOptions(X)).toBe(0);
  });

  it('names what an employee lacks instead of printing a blank', async () => {
    await approveTemplates(['offer_letter', 'nda', 'relieving_letter', 'appointment_letter', 'salary_revision']);
    const r = await generate(hr, { userId: ana.id, type: 'offer_letter' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('MISSING_DETAILS');
    expect(r.body.error.details.missing.map((m) => m.key)).toEqual(['join_date', 'salary_monthly']);
    expect(r.body.error.message).toMatch(/joining date, gross monthly salary/);
    expect(await DocumentCounter.countDocuments({ tenantId }).setOptions(X)).toBe(0);
    // The letter's own extras are asked for too.
    ok(await profile(hr, ana.id, { employeeCode: 'EMP-001', department: 'Sales', joinDate: ymd(10) }));
    ok(await api.put(`${V}/payroll/employees/${ana.id}`).set(org.auth).send({ salary: { mode: 'structured', basic: 15000, hra: 6000, allowances: 4000 } }));
    const noExtra = await generate(hr, { userId: ana.id, type: 'relieving_letter' });
    expect(noExtra.status).toBe(422);
    expect(noExtra.body.error.details.missing).toEqual([expect.objectContaining({ key: 'extra.last_working_day' })]);
    // A value that could pass for a placeholder is refused, a salary is not printed for a type that may not.
    expect((await generate(hr, { userId: ana.id, type: 'relieving_letter', extra: { last_working_day: '{{employee_name}}' } })).status).toBe(422);
    expect((await generate(hr, { userId: ana.id, type: 'relieving_letter', extra: { 'bad key': 'x' } })).status).toBe(422);
    expect((await generate(hr, { userId: ana.id, type: 'payslip' })).status).toBe(422);
    expect((await generate(hr, { userId: ana.id, type: 'personal_verification' })).status).toBe(422);
    expect((await generate(hr, { userId: NOBODY, type: 'nda' })).status).toBe(404);
  });

  it('makes a draft with a reference number, the letterhead and a DRAFT watermark; the numbers run on without gaps', async () => {
    offer = ok(await generate(hr, { userId: ana.id, type: 'offer_letter' }), 201);
    expect(offer).toMatchObject({
      type: 'offer_letter', typeLabel: 'Offer letter', title: 'Offer letter', status: 'draft', source: 'generated', currentVersion: 1,
      referenceNo: `OFR/${thisYear}/0001`, employee: { id: ana.id, employeeCode: 'EMP-001' }, createdBy: { id: hr.id },
    });
    expect(offer.versions).toEqual([expect.objectContaining({ n: 1, current: true, final: false, mime: 'application/pdf', createdBy: expect.objectContaining({ id: hr.id }), templateVersion: 1 })]);
    const bytes = await pdfOf(hr, offer.id);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(bytes);
    expect(text).toContain(`Ref: ${offer.referenceNo}`);
    expect(text).toContain('Dear ');
    expect(text).toContain('Sales Executive');
    expect(text).toContain('Rs. 25,000.00');
    expect(text).toContain(dateText(ymd(10)));
    expect(text).toContain('Meena Iyer');
    expect(text).toContain('Director');
    expect(text).toContain('DRAFT');
    expect(text).toContain('Page 1 of 1');
    expect(text).not.toMatch(/\{\{|\}\}/);
    // Merged data is kept per version, with the salary figures it printed, and read only when asked for (audited).
    const plain1 = ok(await api.get(`${V}/hrms/documents/${offer.id}`).set(hr.auth));
    expect(JSON.stringify(plain1)).not.toMatch(/Rs\. 25,000|salary_monthly/);
    const data = ok(await api.get(`${V}/hrms/documents/${offer.id}`).query({ include: 'data' }).set(hr.auth));
    expect(data.data.values).toMatchObject({ employee_name: expect.any(String), salary_monthly: 'Rs. 25,000.00', job_title: 'Sales Executive' });
    expect(data.data.text).toContain('Rs. 25,000.00');
    expect((await AuditLog.find({ tenantId, entityId: offer.id, action: 'hrms.document.view_data' }).setOptions(X)).length).toBe(1);
    // Numbers run on per type, and three made at once get three different ones.
    ok(await profile(hr, ben.id, { employeeCode: 'EMP-002' }));
    ok(await profile(hr, cara.id, { employeeCode: 'EMP-003' }));
    const made = await Promise.all([ana, ben, cara].map((w) => generate(hr, { userId: w.id, type: 'nda' })));
    const refs = made.map((r) => ok(r, 201).referenceNo).sort();
    expect(refs).toEqual([1, 2, 3].map((n) => `NDA/${thisYear}/000${n}`));
    // Same person, same type, while a draft is waiting: not a second one.
    const dup = await generate(hr, { userId: ana.id, type: 'nda' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/already has a draft/);
    expect(await DocumentCounter.findOne({ tenantId, type: 'nda' }).setOptions(X).lean().then((c) => c.seq)).toBe(3);
  });

  it('every look is audited first and written to the document’s own log; the link lasts five minutes and is never cached', async () => {
    const f = (await EmployeeDocument.findById(offer.id).setOptions(X).lean()).versions[0];
    const before = await AuditLog.countDocuments({ tenantId, entityId: offer.id, action: 'hrms.document.open' }).setOptions(X);
    const t0 = Date.now();
    const opened = ok(await api.get(`${V}/hrms/documents/${offer.id}/open`).set(hr.auth));
    expect(opened).toMatchObject({ purpose: 'hr.doc', mime: 'application/pdf', expiresInSeconds: 300, document: { id: offer.id, version: 1, status: 'draft', preview: true } });
    const exp = Number(new URL(opened.url, 'http://x').searchParams.get('exp')) * 1000;
    expect(exp - t0).toBeLessThanOrEqual(5 * 60_000 + 2000);
    const got = await fetchUrl(opened.url);
    expect(got.headers['cache-control']).toBe('private, no-store');
    expect(got.headers['content-type']).toBe('application/pdf');
    // The request itself is not cached either.
    expect((await api.get(`${V}/hrms/documents/${offer.id}/open`).set(hr.auth)).headers['cache-control']).toBe('private, no-store');
    // A long link to the same file is refused, and so is the file by its id.
    const file = await FileObject.findById(f.fileId).setOptions(X);
    expect((await fetchUrl(signedUrl(file))).status).toBe(403);
    expect((await api.get(`${V}/files/${f.fileId}`).set(hr.auth)).status).toBe(403);
    expect((await api.delete(`${V}/files/${f.fileId}`).set(hr.auth)).status).toBe(403);
    expect((await api.get(`${V}/files/${f.fileId}`).set(admin.auth)).status).toBe(403);
    expect(await AuditLog.countDocuments({ tenantId, entityId: offer.id, action: 'hrms.document.open' }).setOptions(X)).toBe(before + 2);
    const download = ok(await api.get(`${V}/hrms/documents/${offer.id}/open`).query({ mode: 'download' }).set(hr2.auth));
    expect(download.expiresInSeconds).toBe(300);
    const log = ok(await api.get(`${V}/hrms/documents/${offer.id}/access-log`).set(hr.auth));
    expect(log.items.map((a) => a.action).reverse()).toEqual(expect.arrayContaining(['generate', 'view', 'download']));
    expect(log.items[0]).toMatchObject({ action: 'download', userId: hr2.id, versionN: 1, ip: expect.any(String) });
    expect(log.items.filter((a) => a.action === 'view').every((a) => a.userId === hr.id)).toBe(true);
    expect(log.document).toMatchObject({ id: offer.id, referenceNo: offer.referenceNo });
    // The audit history shows the opens to HR.
    const history = ok(await api.get(`${V}/hrms/audit`).query({ action: 'hrms.document' }).set(hr.auth)).items.map((a) => a.action);
    expect(history).toEqual(expect.arrayContaining(['hrms.document.open', 'hrms.document.download', 'hrms.document.generate']));
    // If the look cannot be written down, nothing is handed out.
    const spy = vi.spyOn(DocumentAccessLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused = await api.get(`${V}/hrms/documents/${offer.id}/open`).set(hr.auth);
    spy.mockRestore();
    expect(refused.status).toBe(503);
    expect(JSON.stringify(refused.body)).not.toMatch(/sig=/);
    // And the audit entry first: if that cannot be written, nothing is opened.
    const spy2 = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused2 = await api.get(`${V}/hrms/documents/${offer.id}/open`).set(hr.auth);
    spy2.mockRestore();
    expect(refused2.status).toBe(503);
    expect(refused2.body.error.code).toBe('AUDIT_UNAVAILABLE');
  });

  it('lists carry metadata only: no file, no link, no salary', async () => {
    const list = ok(await api.get(`${V}/hrms/documents`).set(hr.auth));
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.counts.draft).toBeGreaterThan(0);
    const vault = ok(await api.get(`${V}/hrms/employees/${ana.id}/documents`).set(hr.auth));
    const one = ok(await api.get(`${V}/hrms/documents/${offer.id}`).set(hr.auth));
    for (const body of [list, vault, one]) {
      const json = JSON.stringify(body);
      expect(json).not.toMatch(/"fileId"|"gridId"|"url"|sig=|exp=|Rs\. 25,000/);
    }
    expect(ok(await api.get(`${V}/hrms/documents`).query({ q: 'OFR/' }).set(hr.auth)).items.map((d) => d.id)).toEqual([offer.id]);
    expect(ok(await api.get(`${V}/hrms/documents`).query({ type: 'nda', status: 'draft' }).set(hr.auth)).items).toHaveLength(3);
    expect(ok(await api.get(`${V}/hrms/documents`).query({ userId: ana.id }).set(hr.auth)).items.map((d) => d.type).sort()).toEqual(['nda', 'offer_letter']);
    const page = await api.get(`${V}/hrms/documents`).query({ limit: 2 }).set(hr.auth);
    expect(page.body.data.items).toHaveLength(2);
    expect(page.body.meta).toMatchObject({ limit: 2, page: 1 });
  });

  it('the one who made a letter cannot approve it; another HR person or the Super Admin can, and the approved copy has no watermark', async () => {
    const draft = Buffer.from(await pdfOf(hr, offer.id));
    expect((await api.post(`${V}/hrms/documents/${offer.id}/approve`).set(hr.auth)).status).toBe(403);
    expect((await api.post(`${V}/hrms/documents/${offer.id}/release`).set(hr2.auth).send({})).status).toBe(409);
    const approved = ok(await api.post(`${V}/hrms/documents/${offer.id}/approve`).set(hr2.auth));
    expect(approved).toMatchObject({ status: 'approved', approvedBy: { id: hr2.id }, currentVersion: 1 });
    expect(approved.versions[0]).toMatchObject({ final: true, approvedBy: { id: hr2.id } });
    const final = await pdfOf(hr, offer.id);
    const text = pdfText(final);
    expect(text).not.toContain('DRAFT');
    expect(text).toContain(`Ref: ${offer.referenceNo}`);
    expect(text).toContain('Rs. 25,000.00');
    expect(Buffer.compare(final, draft)).not.toBe(0);
    expect(approved.versions[0].sha256).not.toBe(offer.versions[0].sha256);
    expect((await api.post(`${V}/hrms/documents/${offer.id}/approve`).set(hr2.auth)).status).toBe(409);
    // The old preview file is gone; the version points at the clean one only.
    expect(await FileObject.countDocuments({ tenantId, 'ref.id': offer.id, purpose: 'hr.doc' }).setOptions(X)).toBe(1);
    // The Super Admin may approve what they made themselves.
    ok(await profile(hr, ben.id, { joinDate: ymd(20), department: 'Field' }));
    ok(await api.put(`${V}/payroll/employees/${ben.id}`).set(org.auth).send({ salary: { mode: 'monthly', monthly: 18000 } }));
    const own = ok(await generate(admin, { userId: ben.id, type: 'offer_letter' }), 201);
    expect(own.referenceNo).toBe(`OFR/${thisYear}/0002`);
    expect(ok(await api.post(`${V}/hrms/documents/${own.id}/approve`).set(admin.auth))).toMatchObject({ status: 'approved', approvedBy: { id: admin.id } });
    expect(pdfText(await pdfOf(admin, own.id))).toContain('Rs. 18,000.00');
  });
});

describe('release, versions and revocation', () => {
  it('releasing needs an approval, freezes the version and tells the employee in the app (they have no page for it)', async () => {
    const rel = ok(await api.post(`${V}/hrms/documents/${offer.id}/release`).set(hr.auth).send({}));
    expect(rel).toMatchObject({ notified: true, email: { requested: false, delivered: false, status: 'not requested' }, document: { status: 'released', releasedBy: { id: hr.id }, currentVersion: 1 } });
    expect(rel.document.versions[0]).toMatchObject({ releasedBy: { id: hr.id }, final: true });
    const note = await Notification.find({ tenantId, userId: ana.id, type: 'hrms.document.ready' }).setOptions(X).lean();
    expect(note).toHaveLength(1);
    expect(note[0]).toMatchObject({ title: 'A document is ready with HR', body: expect.stringContaining('Offer letter') });
    expect(note[0].link).toBeUndefined();
    expect(JSON.stringify(note[0])).not.toContain(offer.referenceNo);
    // Employees have no document page: the employee gets 403 on every document route, for their own document too.
    for (const path of [`/hrms/documents/${offer.id}`, `/hrms/documents/${offer.id}/open`, `/hrms/documents`, `/hrms/employees/${ana.id}/documents`]) {
      expect((await api.get(`${V}${path}`).set(ana.auth)).status, path).toBe(403);
    }
    expect((await api.post(`${V}/hrms/documents/${offer.id}/release`).set(hr.auth).send({})).status).toBe(409);
    const audit = await AuditLog.findOne({ tenantId, entityId: offer.id, action: 'hrms.document.release' }).setOptions(X).lean();
    expect(audit.summary).toMatch(/Released Offer letter OFR\/\d{4}\/0001 version 1 to .* \(no email\)/);
  });

  it('says plainly whether the email was delivered: mail not configured, or the PDF attached', async () => {
    // Ben's offer letter (approved by the Super Admin before): mail is not set up at all.
    const benOffer = (await EmployeeDocument.findOne({ tenantId, userId: ben.id, type: 'offer_letter' }).setOptions(X).lean())._id.toString();
    mail.configured = false;
    const none = ok(await api.post(`${V}/hrms/documents/${benOffer}/release`).set(hr.auth).send({ emailEmployee: true }));
    expect(none.email).toMatchObject({ requested: true, delivered: false, status: 'mail not configured', reason: 'mail not configured', attached: false });
    expect(mail.sent).toHaveLength(0);
    expect(none.document.status).toBe('released');
    // Mail is set up: the PDF goes with it (the mailer carries attachments now; tests/hrms-hardening-payroll.test.js covers the other outcomes).
    const benNda = (await EmployeeDocument.findOne({ tenantId, userId: ben.id, type: 'nda' }).setOptions(X).lean())._id.toString();
    ok(await api.post(`${V}/hrms/documents/${benNda}/approve`).set(hr2.auth));
    mail.configured = true;
    const first = ok(await api.post(`${V}/hrms/documents/${benNda}/release`).set(hr.auth).send({ emailEmployee: true }));
    expect(first.email).toMatchObject({ requested: true, delivered: true, status: 'delivered', attached: true, note: null });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments).toHaveLength(1);
    const caraNda = (await EmployeeDocument.findOne({ tenantId, userId: cara.id, type: 'nda' }).setOptions(X).lean())._id.toString();
    ok(await api.post(`${V}/hrms/documents/${caraNda}/approve`).set(hr2.auth));
    const attached = ok(await api.post(`${V}/hrms/documents/${caraNda}/release`).set(hr.auth).send({ emailEmployee: true }));
    expect(attached.email).toMatchObject({ requested: true, delivered: true, status: 'delivered', attached: true, note: null });
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1]).toMatchObject({ to: cara.email, subject: expect.stringContaining('Non-disclosure') });
    expect(mail.sent[1].text).toMatch(/attached to this email/);
    expect(mail.sent[1].attachments[0]).toMatchObject({ contentType: 'application/pdf', filename: `${attached.document.referenceNo.replaceAll('/', '-')}.pdf` });
    expect(mail.sent[1].attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfText(mail.sent[1].attachments[0].content)).not.toContain('DRAFT');
    // No release goes to anyone else's address.
    expect(mail.sent.map((m) => m.to)).toEqual([ben.email, cara.email]);
    mail.configured = false;
    mail.sent.length = 0;
  });

  it('making a released letter again adds version 2 and puts it back to draft; every version stays and opens', async () => {
    const v2 = ok(await api.post(`${V}/hrms/documents/${offer.id}/regenerate`).set(hr.auth).send({ note: 'Joining date moved' }));
    expect(v2).toMatchObject({ status: 'draft', currentVersion: 2, referenceNo: offer.referenceNo, approvedAt: null, releasedAt: null, approvedBy: null, releasedBy: null });
    expect(v2.versions.map((v) => [v.n, v.final, v.current])).toEqual([[1, true, false], [2, false, true]]);
    expect(v2.versions[0]).toMatchObject({ releasedBy: { id: hr.id }, approvedBy: { id: hr2.id } });
    expect(v2.versions[1].note).toBe('Joining date moved');
    const t1 = pdfText(await pdfOf(hr, offer.id, { version: 1 }));
    const t2 = pdfText(await pdfOf(hr, offer.id));
    expect(t1).not.toContain('DRAFT');
    expect(t2).toContain('DRAFT');
    expect(t2).toContain(`Ref: ${offer.referenceNo}`);
    expect((await api.get(`${V}/hrms/documents/${offer.id}/open`).query({ version: 9 }).set(hr.auth)).status).toBe(404);
    const log = ok(await api.get(`${V}/hrms/documents/${offer.id}/access-log`).set(hr.auth)).items;
    expect(log.map((a) => a.action)).toEqual(expect.arrayContaining(['generate', 'approve', 'release', 'view']));
    expect(log.filter((a) => a.action === 'generate').map((a) => a.versionN).sort()).toEqual([1, 2]);
    // Approving v2 twice at once: one wins, the other is told the document moved on.
    const both = await Promise.all([hr2, admin].map((who) => api.post(`${V}/hrms/documents/${offer.id}/approve`).set(who.auth)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await EmployeeDocument.findById(offer.id).setOptions(X).then((d) => [d.status, d.currentVersion, d.versions[1].final])).toEqual(['approved', 2, true]);
  });

  it('extra values fill the template’s own placeholders; a letter with letters the font cannot print is refused and uses no number', async () => {
    const rel = ok(await generate(hr, { userId: ben.id, type: 'relieving_letter', extra: { last_working_day: '31 Mar   2027\n' } }), 201);
    expect(rel.referenceNo).toBe(`REL/${thisYear}/0001`);
    const text = pdfText(await pdfOf(hr, rel.id));
    expect(text).toContain('relieved of the duties on 31 Mar 2027');
    const dev = await addMember(org, 'staff');
    await User.updateOne({ _id: dev.id }, { $set: { name: 'தமிழ்' } }).setOptions(X);
    ok(await profile(hr, dev.id, { employeeCode: 'EMP-009' }));
    const used = (await DocumentCounter.findOne({ tenantId, type: 'nda' }).setOptions(X).lean()).seq;
    const r = await generate(hr, { userId: dev.id, type: 'nda' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/employee name has letters the PDF font cannot print/i);
    expect((await DocumentCounter.findOne({ tenantId, type: 'nda' }).setOptions(X).lean()).seq).toBe(used);
  });

  it('a revoked document keeps its record and cannot be changed; the reason is required and audited', async () => {
    const d = (await EmployeeDocument.findOne({ tenantId, userId: ben.id, type: 'relieving_letter' }).setOptions(X).lean())._id.toString();
    expect((await api.post(`${V}/hrms/documents/${d}/revoke`).set(hr.auth).send({ reason: '' })).status).toBe(422);
    const revoked = ok(await api.post(`${V}/hrms/documents/${d}/revoke`).set(hr.auth).send({ reason: 'Issued before clearance' }));
    expect(revoked).toMatchObject({ status: 'revoked', revokedReason: 'Issued before clearance', revokedBy: { id: hr.id } });
    expect((await api.post(`${V}/hrms/documents/${d}/revoke`).set(hr.auth).send({ reason: 'again' })).status).toBe(409);
    expect((await api.post(`${V}/hrms/documents/${d}/regenerate`).set(hr.auth).send({ extra: { last_working_day: 'x' } })).status).toBe(409);
    expect((await api.post(`${V}/hrms/documents/${d}/approve`).set(hr2.auth)).status).toBe(409);
    expect((await api.patch(`${V}/hrms/documents/${d}`).set(hr.auth).send({ title: 'New title' })).status).toBe(409);
    expect(pdfText(await pdfOf(hr, d))).toContain('DRAFT');
    const audit = await AuditLog.findOne({ tenantId, entityId: d, action: 'hrms.document.revoke' }).setOptions(X).lean();
    expect(audit).toMatchObject({ summary: expect.stringContaining('Issued before clearance'), changes: { status: { from: 'draft', to: 'revoked' } } });
    expect((await DocumentAccessLog.findOne({ docId: d, action: 'revoke' }).setOptions(X).lean()).note).toBe('Issued before clearance');
    // A revoked letter does not stand in for a missing one.
    expect(ok(await api.get(`${V}/hrms/employees/${ben.id}/documents`).set(hr.auth)).documents.find((x) => x.id === d).status).toBe('revoked');
  });
});

describe('filed papers: a scan in the vault, with a last day', () => {
  let paper;
  it('files only your own, unattached PDF or picture of the right purpose whose bytes are what its type says', async () => {
    const up = ok(await upload(hr), 201);
    const body = { userId: cara.id, type: 'personal_verification', title: 'Verification form', fileId: up.id, validUntil: ymd(-3) };
    paper = ok(await api.post(`${V}/hrms/documents`).set(hr.auth).send(body), 201);
    expect(paper).toMatchObject({ type: 'personal_verification', source: 'uploaded', status: 'approved', currentVersion: 1, validUntil: ymd(-3), expiry: 'expired', title: 'Verification form' });
    expect(paper.referenceNo ?? null).toBeNull();
    expect(paper.versions[0]).toMatchObject({ n: 1, mime: 'application/pdf', final: true, createdBy: expect.objectContaining({ id: hr.id }) });
    const file = await FileObject.findById(up.id).setOptions(X).lean();
    expect(String(file.ref.id)).toBe(paper.id);
    expect((await api.get(`${V}/files/${up.id}`).set(hr.auth)).status).toBe(403);
    // The same file cannot be filed twice.
    const twice = await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, type: 'other', title: 'Again' });
    expect(twice.status).toBe(400);
    expect(twice.body.error.message).toMatch(/already attached/);
    // Another person's upload, another company's upload, another purpose, another kind of file, bytes that are not a PDF.
    const theirs = ok(await upload(hr2), 201);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, fileId: theirs.id })).status).toBe(400);
    const foreign = ok(await upload(otherHr), 201);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, fileId: foreign.id })).status).toBe(400);
    const wrongPurpose = ok(await upload(hr, { purpose: 'hr.complaint' }), 201);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, fileId: wrongPurpose.id })).status).toBe(400);
    const lookalike = ok(await upload(hr, { purpose: 'hr.docs' }), 201);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, fileId: lookalike.id })).status).toBe(400);
    const text = ok(await upload(hr, { type: 'text/plain', name: 'a.txt', data: Buffer.from('hello') }), 201);
    const wrongKind = await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, fileId: text.id });
    expect(wrongKind.status).toBe(400);
    expect(wrongKind.body.error.message).toMatch(/PDF or a picture/);
    const fake = ok(await upload(hr, { data: Buffer.from('MZ this is not a pdf at all') }), 201);
    const fakeRes = await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, fileId: fake.id });
    expect(fakeRes.status).toBe(400);
    expect(fakeRes.body.error.message).toMatch(/not what its type says/);
    expect((await FileObject.findById(fake.id).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    // A picture is fine when it really is one.
    const pic = ok(await upload(hr, { type: 'image/png', name: 'id.png', data: PNG }), 201);
    const png = ok(await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, type: 'other', title: 'Photo of the card', fileId: pic.id, validUntil: undefined }), 201);
    expect(png.versions[0].mime).toBe('image/png');
    expect(png.expiry).toBeNull();
    // Nothing of a refused filing was created.
    expect(await EmployeeDocument.countDocuments({ tenantId, userId: cara.id, source: 'uploaded' }).setOptions(X)).toBe(2);
  });

  it('refuses a type the system makes, a person who is not an employee of this company, an absurd last day, and anyone but HR', async () => {
    const f = ok(await upload(hr), 201);
    const body = { userId: ben.id, type: 'other', title: 'Memo', fileId: f.id };
    for (const type of ['payslip', 'fnf_statement']) expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, type })).status, type).toBe(422);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, userId: NOBODY })).status).toBe(404);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, userId: otherHr.id })).status).toBe(404);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, validUntil: '2999-01-01' })).status).toBe(422);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, validUntil: '2027-02-30' })).status).toBe(422);
    expect((await api.post(`${V}/hrms/documents`).set(hr.auth).send({ ...body, title: 'x' })).status).toBe(422);
    expect((await api.post(`${V}/hrms/documents`).set(ana.auth).send(body)).status).toBe(403);
    expect((await FileObject.findById(f.id).setOptions(X).lean()).ref?.id ?? null).toBeNull();
    expect(ok(await api.post(`${V}/hrms/documents`).set(hr.auth).send(body), 201)).toMatchObject({ type: 'other', status: 'approved' });
  });

  it('flags a paper that has run out or will soon; a new scan is a new version of the same paper; the last day can be moved', async () => {
    const expired = ok(await api.get(`${V}/hrms/documents`).query({ expiry: 'expired' }).set(hr.auth)).items;
    expect(expired.map((d) => d.id)).toEqual([paper.id]);
    expect(ok(await api.get(`${V}/hrms/documents`).query({ expiry: 'expiring' }).set(hr.auth)).items).toEqual([]);
    const vault = ok(await api.get(`${V}/hrms/employees/${cara.id}/documents`).set(hr.auth));
    expect(vault.expired).toEqual([expect.objectContaining({ id: paper.id, type: 'personal_verification', validUntil: ymd(-3) })]);
    // A fresh scan keeps the number of the paper and adds version 2.
    const fresh = ok(await upload(hr, { type: 'image/jpeg', name: 'card.jpg', data: JPEG }), 201);
    const v2 = ok(await api.post(`${V}/hrms/documents/${paper.id}/versions`).set(hr.auth).send({ fileId: fresh.id, note: 'Renewed card' }), 201);
    expect(v2).toMatchObject({ id: paper.id, currentVersion: 2, status: 'approved' });
    expect(v2.versions.map((v) => [v.n, v.current])).toEqual([[1, false], [2, true]]);
    expect(v2.versions[1]).toMatchObject({ note: 'Renewed card', mime: 'image/jpeg' });
    expect((await pdfOf(hr, paper.id, { version: 1 })).toString()).toBe('%PDF-1.4 scan');
    expect((await api.post(`${V}/hrms/documents/${paper.id}/versions`).set(hr.auth).send({ fileId: fresh.id })).status).toBe(400);
    // A made letter does not take a scan; only a paper takes a new one.
    const another = ok(await upload(hr), 201);
    expect((await api.post(`${V}/hrms/documents/${offer.id}/versions`).set(hr.auth).send({ fileId: another.id })).status).toBe(409);
    // Moving the last day: warning window, then clearing it.
    const soon = ok(await api.patch(`${V}/hrms/documents/${paper.id}`).set(hr.auth).send({ validUntil: ymd(10) }));
    expect(soon).toMatchObject({ validUntil: ymd(10), expiry: 'expiring' });
    expect(ok(await api.get(`${V}/hrms/documents`).query({ expiry: 'expiring' }).set(hr.auth)).items.map((d) => d.id)).toEqual([paper.id]);
    ok(await settings({ expiryWarnDays: 5 }));
    expect(ok(await api.get(`${V}/hrms/documents/${paper.id}`).set(hr.auth)).expiry).toBe('valid');
    ok(await settings({ expiryWarnDays: 30 }));
    const retitled = ok(await api.patch(`${V}/hrms/documents/${paper.id}`).set(hr.auth).send({ title: 'Verification form (renewed)', validUntil: null }));
    expect(retitled).toMatchObject({ title: 'Verification form (renewed)', validUntil: null, expiry: null });
    expect((await api.patch(`${V}/hrms/documents/${paper.id}`).set(hr.auth).send({})).status).toBe(400);
    // A letter has no last day.
    expect((await api.patch(`${V}/hrms/documents/${offer.id}`).set(hr.auth).send({ validUntil: ymd(10) })).status).toBe(400);
    const a = await AuditLog.find({ tenantId, entityId: paper.id }).setOptions(X).sort({ createdAt: 1 }).lean();
    expect(a.map((x) => x.action)).toEqual(['hrms.document.upload', 'hrms.document.version', 'hrms.document.open', 'hrms.document.update', 'hrms.document.update']);
    expect(a[3].changes).toEqual({ validUntil: { from: ymd(-3), to: ymd(10) } });
  });
});

describe('what is missing: the papers the company requires', () => {
  it('lists, per person, which required papers are not yet approved or released; a draft or a revoked one does not count', async () => {
    const name = ok(await api.get(`${V}/hrms/employees/${cara.id}/documents`).set(hr.auth)).employee.name;
    const rows = async (query) => ok(await api.get(`${V}/hrms/documents/missing`).query(query).set(hr.auth));
    // Cara has a released NDA and a filed verification paper only.
    let r = await rows({ q: name });
    expect(r.required.map((t) => t.type)).toEqual(['offer_letter', 'appointment_letter', 'nda', 'employment_agreement', 'personal_verification']);
    const me = r.items.find((x) => x.employee.id === cara.id);
    expect(me.missing.map((t) => t.type)).toEqual(['offer_letter', 'appointment_letter', 'employment_agreement']);
    expect(me.have).toBeGreaterThanOrEqual(3);
    expect(r.summary.employees).toBe(r.items.length);
    // Ana: a draft NDA does not count, a released offer letter with a newer draft version does not either (the status is the document's).
    const anaVault = ok(await api.get(`${V}/hrms/employees/${ana.id}/documents`).set(hr.auth));
    expect(anaVault.missing.map((t) => t.type)).toEqual(expect.arrayContaining(['nda', 'appointment_letter', 'employment_agreement', 'personal_verification']));
    // Filter by type and by branch, and page.
    r = await rows({ type: 'nda' });
    expect(r.items.every((x) => x.missing.length === 1 && x.missing[0].type === 'nda')).toBe(true);
    expect(r.items.find((x) => x.employee.id === cara.id)).toBeUndefined();
    expect(r.items.find((x) => x.employee.id === ana.id)).toBeTruthy();
    r = await rows({ branchId: north });
    expect(r.items.map((x) => x.employee.id).sort()).toEqual([ana.id, mgr.id].sort());
    expect(r.items.find((x) => x.employee.id === ana.id).employee).toMatchObject({ branch: 'North', employeeCode: 'EMP-001', department: 'Sales' });
    const page1 = await api.get(`${V}/hrms/documents/missing`).query({ limit: 2 }).set(hr.auth);
    expect(page1.body.data.items).toHaveLength(2);
    expect(page1.body.meta).toMatchObject({ limit: 2, page: 1 });
    expect(page1.body.meta.total).toBeGreaterThan(2);
    // Another company's people are never in it, nor a vendor's login.
    const all = (await rows({ limit: 100 })).items.map((x) => x.employee.id);
    expect(all).not.toContain(otherHr.id);
    expect((await api.get(`${V}/hrms/documents/missing`).query({ type: 'payslip' }).set(hr.auth)).status).toBe(422);
  });

  it('follows the company’s own list of required papers, and never shows another company’s', async () => {
    ok(await settings({ requiredTypes: ['nda'] }));
    const r = ok(await api.get(`${V}/hrms/documents/missing`).set(hr.auth));
    expect(r.required.map((t) => t.type)).toEqual(['nda']);
    expect(r.items.find((x) => x.employee.id === ana.id).missing.map((t) => t.type)).toEqual(['nda']);
    expect(r.items.find((x) => x.employee.id === cara.id)).toBeUndefined();
    expect((await api.put(`${V}/hrms/letters/settings`).set(hr.auth).send({ requiredTypes: ['payslip'] })).status).toBe(422);
    const view = ok(await api.get(`${V}/hrms/letters/settings`).set(hr.auth));
    expect(view).toMatchObject({ signatoryName: 'Meena Iyer', requiredTypes: ['nda'], expiryWarnDays: 30, signatureAvailable: false });
    expect(view.tokens).toEqual(expect.arrayContaining(['{year}', '{seq}']));
    const otherView = ok(await api.get(`${V}/hrms/letters/settings`).set(otherHr.auth));
    expect(otherView.signatoryName).toBe('');
    expect(otherView.requiredTypes).toEqual(['offer_letter', 'appointment_letter', 'nda', 'employment_agreement', 'personal_verification']);
    ok(await settings({ requiredTypes: ['offer_letter', 'appointment_letter', 'nda', 'employment_agreement', 'personal_verification'] }));
  });

  it('a changed reference format takes effect for the next letter only, and a bad one is refused with the reason', async () => {
    const bad = await api.put(`${V}/hrms/letters/settings`).set(hr.auth).send({ referenceFormats: { nda: 'NDA/{year}' } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toMatch(/Non-disclosure agreement \(NDA\): .*exactly one \{seq\}/);
    expect((await api.put(`${V}/hrms/letters/settings`).set(hr.auth).send({ referenceFormats: { payslip: 'PAY/{seq}' } })).status).toBe(400);
    const view = ok(await settings({ referenceFormats: { appointment_letter: 'APPT-{yy}-{seq:3}' } }));
    expect(view.referenceFormats.appointment_letter).toBe('APPT-{yy}-{seq:3}');
    expect(view.examples.appointment_letter).toMatch(/^APPT-\d\d-001$/);
    expect(view.referenceFormats.nda).toBe('NDA/{year}/{seq:4}');
    const appt = ok(await generate(hr, { userId: ana.id, type: 'appointment_letter' }), 201);
    expect(appt.referenceNo).toBe(`APPT-${thisYear.slice(2)}-001`);
    // An earlier number is never changed by a new format.
    expect(ok(await api.get(`${V}/hrms/documents/${offer.id}`).set(hr.auth)).referenceNo).toBe(offer.referenceNo);
    ok(await settings({ referenceFormats: { appointment_letter: '' } }));
    expect(ok(await api.get(`${V}/hrms/letters/settings`).set(hr.auth)).referenceFormats.appointment_letter).toBe('APT/{year}/{seq:4}');
  });

  it('a number already used is never handed out again, even when the format changes in the middle of a year', async () => {
    const used = (await EmployeeDocument.find({ tenantId, type: 'nda', referenceNo: { $ne: null } }).select('referenceNo').setOptions(X).lean()).map((d) => d.referenceNo).sort();
    expect(used).toEqual([1, 2, 3].map((n) => `NDA/${thisYear}/000${n}`));
    // A format with the year written out has a counter of its own that starts again at 1: the numbers taken are skipped.
    ok(await settings({ referenceFormats: { nda: `NDA/${thisYear}/{seq:4}` } }));
    expect(ok(await generate(hr, { userId: cara.id, type: 'nda' }), 201).referenceNo).toBe(`NDA/${thisYear}/0004`);
    // And back to the standard format: its own counter stands at 3, and 4 is taken too.
    ok(await settings({ referenceFormats: { nda: '' } }));
    expect(ok(await generate(hr, { userId: ben.id, type: 'nda' }), 201).referenceNo).toBe(`NDA/${thisYear}/0005`);
    const all = (await EmployeeDocument.find({ tenantId, referenceNo: { $ne: null } }).select('referenceNo').setOptions(X).lean()).map((d) => d.referenceNo);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('payslip rules: what is printed, and when a file is made again', () => {
  const slip = (over = {}) => ({
    month: '2026-12', userId: 'u1', employee: { name: 'A B', title: 'Engineer', employeeCode: 'E1', joinDate: '2026-01-01', branchName: 'HQ' },
    attendance: { daysInMonth: 31, paidDays: 30, lopDays: 1 },
    earnings: [{ key: 'basic', label: 'Basic', amount: 1500000 }, { key: 'hra', label: 'HRA', amount: 600000 }, { key: 'allowances', label: 'Allowances', amount: 400000 }, { key: 'bonus', label: 'Bonus', amount: 100000 }],
    deductions: [{ key: 'pf', label: 'PF', amount: 180000 }, { key: 'tds', label: 'TDS', amount: 30000 }, { key: 'cuts', label: 'Cuts', amount: 50000 }],
    adjustments: [{ kind: 'bonus', amount: 100000, reason: 'Festival' }], earned: 2500000, additions: 100000, totalDeductions: 260000, net: 2340000, bank: { bankName: 'Test Bank', last4: '9012' }, ...over,
  });

  it('maps the snapshot to the brief’s lines and prints a total only when the lines add up to the stored one', () => {
    const m = payslipModel(slip(), {});
    expect(m.earnings.map((l) => [l.key, l.label, l.amount, l.incentive])).toEqual([
      ['basic', 'Basic salary', 1500000, false], ['hra', 'House rent allowance (HRA)', 600000, false], ['allowances', 'Other allowances', 400000, false], ['bonus', 'Bonus', 100000, true],
    ]);
    expect(m.grossEarnings).toBe(2600000);
    expect(m.statutory).toEqual({ lines: [expect.objectContaining({ key: 'pf' }), expect.objectContaining({ key: 'tds' })], total: 210000 });
    expect(m.additional).toEqual({ lines: [expect.objectContaining({ key: 'cuts' })], total: 50000 });
    expect(m).toMatchObject({ totalDeductions: 260000, net: 2340000, bank: { bankName: 'Test Bank', masked: 'XXXX9012' }, paymentDate: null, employee: { name: 'A B', code: 'E1', branch: 'HQ' } });
    // Lines that do not add up to the stored totals: no gross, no subtotals (nothing is guessed).
    const odd = payslipModel(slip({ earned: 2400000, totalDeductions: 999 }), {});
    expect(odd.grossEarnings).toBeNull();
    expect(odd.statutory.total).toBeNull();
    expect(odd.additional.total).toBeNull();
    expect(odd.totalDeductions).toBe(999);
    // A figure the snapshot lacks is not printed or invented.
    const bare = payslipModel(slip({ earnings: [{ key: 'basic', label: 'Basic', amount: 1 }, { key: 'junk', label: 'x', amount: null }], bank: undefined, net: undefined, attendance: {} }), {});
    expect(bare.earnings).toHaveLength(1);
    expect(bare.net).toBeNull();
    expect(bare.bank).toBeNull();
    expect(bare.attendance).toEqual({ daysInMonth: null, paidDays: null, lopDays: null });
  });

  it('reads a payment date only when payroll recorded a real one', () => {
    expect(paymentDateOf({})).toBeNull();
    expect(paymentDateOf(null)).toBeNull();
    expect(paymentDateOf({ paidOn: '5 Jan' })).toBeNull();
    expect(paymentDateOf({ paidOn: '2027-01-05' })).toBe('2027-01-05');
    expect(payslipModel(slip(), { paidOn: '2027-01-05' }).paymentDate).toBe('2027-01-05');
  });

  it('the same snapshot gives the same hash; a changed figure, adjustment or bank gives another; unprinted fields do not', () => {
    const h = snapshotHash(slip(), {});
    expect(snapshotHash(slip(), {})).toBe(h);
    expect(snapshotHash(slip({ calc: { statutory: { x: 1 } }, updatedAt: new Date() }), {})).toBe(h);
    expect(snapshotHash(slip({ net: 2340001 }), {})).not.toBe(h);
    expect(snapshotHash(slip({ adjustments: [] }), {})).not.toBe(h);
    expect(snapshotHash(slip({ bank: { bankName: 'Test Bank', last4: '9013' } }), {})).not.toBe(h);
    expect(snapshotHash(slip(), { paidOn: '2027-01-05' })).not.toBe(h);
    expect(snapshotHash(slip({ employee: { name: 'A B', title: 'Lead', employeeCode: 'E1', joinDate: '2026-01-01', branchName: 'HQ' } }), {})).not.toBe(h);
  });
});

describe('payslip files: made from a finalised payroll month, nothing recalculated', () => {
  const rs = (p) => `Rs. ${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const figures = (text) => [...text.matchAll(/Rs\. [\d,]+\.\d{2}/g)].map((m) => m[0]);
  const gen = (who = hr, m = prevMonth) => api.post(`${V}/hrms/payslips/generate`).set(who.auth).send({ month: m });
  const slipsOf = () => Payslip.find({ tenantId, month: prevMonth }).setOptions(X).lean();
  const payDoc = (userId) => EmployeeDocument.findOne({ tenantId, userId, type: 'payslip', period: prevMonth }).setOptions(X).lean();
  const mark = (userId, date, status) => api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId, date, status, reason: 'Test register' });

  it('is refused until payroll for the month is finalised, and for a month that has not started', async () => {
    const early = await gen();
    expect(early.status).toBe(409);
    expect(early.body.error.message).toMatch(/not finalised/);
    expect((await gen(hr, shiftMonth(month, 1))).status).toBe(400);
    expect((await gen(hr, '2027-13')).status).toBe(422);
    const state = ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(hr.auth));
    expect(state).toMatchObject({ finalised: false, canGenerate: false, items: [], summary: { employees: 0 } });
    expect((await api.get(`${V}/hrms/payslips`).set(hr.auth)).status).toBe(422);
    expect(await EmployeeDocument.countDocuments({ tenantId, type: 'payslip' }).setOptions(X)).toBe(0);
  });

  it('makes one PDF per employee whose every figure is the stored snapshot’s, with the bank masked and no payment date', async () => {
    p1 = await addMember(org, 'staff', { title: 'Accounts Executive' });
    p2 = await addMember(org, 'staff', { title: 'Store Keeper' });
    p3 = await addMember(org, 'staff', { title: 'Helper' });
    const flags = { pfEnabled: true, pfCapped: true, esiEnabled: false, ptEnabled: true, tdsMode: 'fixed', tds: 300 };
    ok(await api.put(`${V}/payroll/employees/${p1.id}`).set(org.auth).send({ employeeCode: 'PAY-01', joinDate: `${prevMonth}-01`, salary: { mode: 'structured', basic: 15000, hra: 6000, allowances: 4000, ...flags }, bank: { accountName: 'P One', bankName: 'Test Bank', accountNumber: '123456789012' } }));
    ok(await api.put(`${V}/payroll/employees/${p2.id}`).set(org.auth).send({ employeeCode: 'PAY-02', joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 22000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' } }));
    ok(await api.put(`${V}/payroll/employees/${p3.id}`).set(org.auth).send({ employeeCode: 'PAY-03', joinDate: `${prevMonth}-16`, salary: { mode: 'monthly', monthly: 12000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' } }));
    const [leaveDay, halfDay, ...rest] = workingDays(prevMonth);
    expect((await mark(p1.id, leaveDay, 'leave')).status).toBe(200);
    expect((await mark(p1.id, halfDay, 'half')).status).toBe(200);
    for (const d of rest) expect((await mark(p1.id, d, 'present')).status).toBe(200);
    ok(await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: p1.id, month: prevMonth, kind: 'bonus', amount: 1000, reason: 'Festival bonus' }), 201);
    ok(await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: p1.id, month: prevMonth, kind: 'deduction', amount: 250, reason: 'Damaged tool' }), 201);
    expect((await gen()).status).toBe(409);
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(org.auth));

    const before = ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(hr.auth));
    expect(before).toMatchObject({ finalised: true, canGenerate: true, label: expect.stringContaining(prevMonth.slice(0, 4)) });
    expect(before.summary).toMatchObject({ none: before.summary.employees, current: 0 });
    const files0 = await FileObject.countDocuments({ tenantId, purpose: 'hr.doc' }).setOptions(X);

    const made = ok(await gen());
    const slips = await slipsOf();
    expect(slips.map((s) => String(s.userId)).sort()).toEqual([p1.id, p2.id, p3.id].sort());
    expect(made).toMatchObject({ month: prevMonth, created: slips.length, newVersions: 0, unchanged: 0, failed: [] });
    expect(made.items.every((i) => i.status === 'created' && i.version === 1)).toBe(true);
    expect(await FileObject.countDocuments({ tenantId, purpose: 'hr.doc' }).setOptions(X)).toBe(files0 + slips.length);

    const STATUTORY = ['pf', 'esi', 'pt', 'tds'];
    for (const s of slips) {
      const d = await payDoc(s.userId);
      expect(d).toMatchObject({ status: 'approved', source: 'payslip', title: expect.stringContaining('Payslip'), currentVersion: 1 });
      expect(d.referenceNo ?? null).toBeNull();
      const text = pdfText(await pdfOf(hr, d._id));
      const stat = s.deductions.filter((l) => STATUTORY.includes(l.key)).reduce((t, l) => t + l.amount, 0);
      const extra = s.deductions.filter((l) => !STATUTORY.includes(l.key)).reduce((t, l) => t + l.amount, 0);
      const allowed = new Set([...s.earnings, ...s.deductions].map((l) => rs(l.amount)).concat([s.net, s.totalDeductions, s.earned + s.additions, stat, extra].map(rs)));
      const printed = figures(text);
      expect(printed.length).toBeGreaterThan(0);
      for (const f of printed) expect(allowed.has(f), `${s.employee.name}: ${f} is not in the snapshot`).toBe(true);
      for (const l of [...s.earnings, ...s.deductions]) expect(text).toContain(rs(l.amount));
      expect(text).toContain(rs(s.net));
      expect(text).toContain(rs(s.totalDeductions));
      expect(text).toContain(s.employee.name);
      expect(text).toContain('Net salary');
      expect(text).not.toMatch(/Payment date/);
      expect(text).not.toContain('DRAFT');
      expect(text).not.toMatch(/\{\{|NaN|undefined|null/);
    }
    // The first employee: structured pay, the bonus and the deduction of the month, a masked bank.
    const s1 = slips.find((s) => String(s.userId) === p1.id);
    const t1 = pdfText(await pdfOf(hr, (await payDoc(p1.id))._id));
    expect(t1).toContain(rs(s1.earnings.find((l) => l.key === 'basic').amount));
    expect(t1).toContain(rs(s1.earnings.find((l) => l.key === 'hra').amount));
    expect(t1).toContain('Festival bonus');
    expect(t1).toContain('Rs. 1,000.00');
    expect(t1).toContain('Damaged tool');
    expect(t1).toContain('Rs. 250.00');
    expect(t1).toContain('XXXX9012');
    expect(t1).not.toContain('123456789012');
    expect(s1.net).toBeGreaterThan(0);
    // It is audited, in the document's log, and the list states it plainly.
    expect((await AuditLog.findOne({ tenantId, action: 'hrms.payslip.generate' }).setOptions(X).lean()).summary).toMatch(new RegExp(`${slips.length} new, 0 new versions, 0 unchanged`));
    const after = ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(hr.auth));
    expect(after.summary).toMatchObject({ employees: slips.length, none: 0, current: slips.length, outdated: 0, revoked: 0 });
    expect(JSON.stringify(after)).not.toMatch(/net|amount|salary|"fileId"|sig=/);
    const one = after.items.find((i) => i.userId === p1.id);
    expect(one).toMatchObject({ name: expect.any(String), employeeCode: 'PAY-01', state: 'current', documentStatus: 'approved', version: 1 });
  });

  it('pressing it again changes nothing: no new file, no new version', async () => {
    const files = await FileObject.countDocuments({ tenantId, purpose: 'hr.doc' }).setOptions(X);
    const again = ok(await gen(hr2));
    expect(again).toMatchObject({ created: 0, newVersions: 0, failed: [] });
    expect(again.unchanged).toBe((await slipsOf()).length);
    expect(await FileObject.countDocuments({ tenantId, purpose: 'hr.doc' }).setOptions(X)).toBe(files);
    // Two at once: still one document per person and month.
    const both = await Promise.all([gen(hr), gen(hr2)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await EmployeeDocument.countDocuments({ tenantId, type: 'payslip', period: prevMonth }).setOptions(X)).toBe((await slipsOf()).length);
    expect(await FileObject.countDocuments({ tenantId, purpose: 'hr.doc' }).setOptions(X)).toBe(files);
  });

  it('a reopened and finalised month with a changed payslip adds a version for that person only; the old version stays', async () => {
    const d2 = await payDoc(p2.id);
    const oldNet = (await slipsOf()).find((s) => String(s.userId) === p2.id).net;
    const oldText = pdfText(await pdfOf(hr, d2._id));
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/reopen`).set(org.auth));
    ok(await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: p2.id, month: prevMonth, kind: 'bonus', amount: 500, reason: 'Late correction' }), 201);
    // While the month is open again nothing is made from it: payslips are read only from a finalised run.
    const open = await gen();
    expect(open.status).toBe(409);
    expect(open.body.error.message).toMatch(/not finalised/);
    expect(ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(hr.auth))).toMatchObject({ finalised: false, canGenerate: false, items: [] });
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(org.auth));
    const stale = ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(hr.auth));
    expect(stale.items.filter((i) => i.state === 'outdated').map((i) => i.userId)).toEqual([p2.id]);
    expect(stale.summary.outdated).toBe(1);
    const r = ok(await gen());
    expect(r).toMatchObject({ created: 0, newVersions: 1, failed: [] });
    expect(r.unchanged).toBe(stale.summary.employees - 1);
    expect(r.items.find((i) => i.status === 'new_version')).toMatchObject({ userId: p2.id, version: 2 });
    const newNet = (await slipsOf()).find((s) => String(s.userId) === p2.id).net;
    expect(newNet).toBe(oldNet + 50000);
    const doc = ok(await api.get(`${V}/hrms/documents/${d2._id}`).set(hr.auth));
    expect(doc).toMatchObject({ currentVersion: 2, status: 'approved' });
    expect(doc.versions.map((v) => v.n)).toEqual([1, 2]);
    expect(pdfText(await pdfOf(hr, d2._id, { version: 1 }))).toBe(oldText);
    expect(pdfText(await pdfOf(hr, d2._id))).toContain(rs(newNet));
    expect(pdfText(await pdfOf(hr, d2._id))).not.toBe(oldText);
    // A payslip someone revoked is put back by making it again.
    const d3 = await payDoc(p3.id);
    ok(await api.post(`${V}/hrms/documents/${d3._id}/revoke`).set(hr.auth).send({ reason: 'Wrong bank shown' }));
    expect(ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth, status: 'revoked' }).set(hr.auth)).items.map((i) => i.userId)).toEqual([p3.id]);
    const back = ok(await gen());
    expect(back.items.find((i) => i.userId === p3.id)).toMatchObject({ status: 'new_version', version: 2 });
    expect((await payDoc(p3.id))).toMatchObject({ status: 'approved', currentVersion: 2 });
    expect(ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth, q: 'PAY-0' }).set(hr.auth)).items.map((i) => i.employeeCode).sort()).toEqual(['PAY-01', 'PAY-02', 'PAY-03']);
  });

  it('is closed to Finance and everyone else, and another company’s payroll is never seen', async () => {
    const d1 = await payDoc(p1.id);
    for (const who of [finance, plain, mgr, sales, staff, p1, vendor]) {
      expect((await gen(who)).status, 'generate').toBe(403);
      expect((await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(who.auth)).status, 'list').toBe(403);
      expect((await api.get(`${V}/hrms/documents/${d1._id}/open`).set(who.auth)).status, 'open').toBe(403);
    }
    expect((await api.post(`${V}/hrms/payslips/generate`).send({ month: prevMonth })).status).toBe(401);
    // Finance runs payroll and sees the salary slips there; that is its own module.
    expect((await api.get(`${V}/payroll/months/${prevMonth}`).set(finance.auth)).status).toBe(200);
    // The other company has no payroll: nothing, and no way to the first company's files.
    const theirs = ok(await api.get(`${V}/hrms/payslips`).query({ month: prevMonth }).set(otherHr.auth));
    expect(theirs).toMatchObject({ finalised: false, items: [] });
    expect((await gen(otherHr)).status).toBe(409);
    expect((await api.get(`${V}/hrms/documents/${d1._id}`).set(otherHr.auth)).status).toBe(404);
    expect((await api.get(`${V}/hrms/documents/${d1._id}/open`).set(otherHr.auth)).status).toBe(404);
    // The payslip file is confidential: no long link, no file route.
    const f = (await EmployeeDocument.findById(d1._id).setOptions(X).lean()).versions[0].fileId;
    expect((await api.get(`${V}/files/${f}`).set(hr.auth)).status).toBe(403);
    // Someone outside HR is told the file does not exist (404): a 403 would confirm the id.
    expect((await api.get(`${V}/files/${f}`).set(finance.auth)).status).toBe(404);
  });
});

describe('employee directory', () => {
  const keysOf = (v, out = []) => {
    if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); keysOf(x, out); }
    return out;
  };
  const list = async (query = {}, who = hr) => ok(await api.get(`${V}/hrms/employees`).query(query).set(who.auth));
  const PAYISH = /salary|bank|ifsc|account|upi|\bpan\b|aadhaar|pay$|^pay|tds|gross|basic/i;

  it('lists the people with the fields HR owns and how complete their papers are, and carries no pay or bank', async () => {
    const r = await list({ limit: 100 });
    const a = r.items.find((x) => x.id === ana.id);
    expect(a).toMatchObject({ name: expect.any(String), email: ana.email, title: 'Sales Executive', status: 'active', branch: { name: 'North' }, employeeCode: 'EMP-001', department: 'Sales', joinDate: ymd(10) });
    expect(a.documentCount).toBeGreaterThanOrEqual(2);
    expect(a.missing).toEqual(expect.arrayContaining(['employment_agreement']));
    expect(a.missingCount).toBe(a.missing.length);
    expect(a.expiredCount).toBe(0);
    const cara1 = r.items.find((x) => x.id === cara.id);
    expect(cara1).toMatchObject({ employeeCode: 'EMP-003', expiredCount: 0 });
    expect(r.filters.departments).toEqual(expect.arrayContaining(['Field', 'Sales']));
    expect(keysOf(r).filter((k) => PAYISH.test(k))).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/123456789012|XXXX9012/);
    // The people of this company only; no partner login; no one from another company.
    const ids = r.items.map((x) => x.id);
    for (const id of [otherHr.id]) expect(ids).not.toContain(id);
    expect((await list({ q: 'Vendor Login' })).items).toEqual([]);
  });

  it('filters by status, branch, department, name, email and code, and pages', async () => {
    expect((await list({ branchId: north })).items.map((x) => x.id).sort()).toEqual([ana.id, mgr.id].sort());
    expect((await list({ department: 'sales' })).items.map((x) => x.id)).toEqual([ana.id]);
    expect((await list({ department: 'Sal' })).items).toEqual([]);
    expect((await list({ q: 'EMP-002' })).items.map((x) => x.id)).toEqual([ben.id]);
    expect((await list({ q: ana.email.split('@')[0] })).items.map((x) => x.id)).toEqual([ana.id]);
    expect((await list({ q: '(' })).items).toEqual([]);
    expect((await list({ status: 'disabled' })).items).toEqual([]);
    expect((await list({ status: 'active', limit: 3 })).items).toHaveLength(3);
    const page2 = await api.get(`${V}/hrms/employees`).query({ limit: 3, page: 2 }).set(hr.auth);
    expect(page2.body.meta).toMatchObject({ limit: 3, page: 2 });
    expect(page2.body.meta.total).toBeGreaterThan(6);
    const p1 = ok(await api.get(`${V}/hrms/employees`).query({ limit: 3, page: 1 }).set(hr.auth)).items.map((x) => x.id);
    expect(page2.body.data.items.map((x) => x.id).filter((id) => p1.includes(id))).toEqual([]);
    expect((await api.get(`${V}/hrms/employees`).query({ status: 'gone' }).set(hr.auth)).status).toBe(422);
    expect((await api.get(`${V}/hrms/employees`).query({ limit: 500 }).set(hr.auth)).status).toBe(422);
    expect((await list({}, otherHr)).items.map((x) => x.id)).not.toContain(ana.id);
  });

  it('one employee: no pay unless asked; pay is audited first, shows the account masked, and is refused if the look cannot be recorded', async () => {
    const one = ok(await api.get(`${V}/hrms/employees/${p1.id}`).set(hr.auth));
    expect(one).toMatchObject({ id: p1.id, email: p1.email, title: 'Accounts Executive', role: expect.any(String), profile: { employeeCode: 'PAY-01', joinDate: `${prevMonth}-01` }, documents: { count: 1 } });
    expect(one.documents.missing.map((t) => t.type)).toContain('nda');
    expect(one.pay).toBeUndefined();
    expect(keysOf(one).filter((k) => PAYISH.test(k))).toEqual([]);
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.employee.view' }).setOptions(X)).toBe(0);
    const withPay = ok(await api.get(`${V}/hrms/employees/${p1.id}`).query({ include: 'pay' }).set(hr.auth));
    expect(withPay.pay.salary).toBeTruthy();
    expect(withPay.pay.bank).toMatchObject({ accountName: 'P One', bankName: 'Test Bank', accountMasked: 'XXXX9012' });
    expect(JSON.stringify(withPay)).not.toMatch(/123456789012|accountEnc/);
    const looks = await AuditLog.find({ tenantId, action: 'hrms.employee.view' }).setOptions(X).lean();
    expect(looks).toHaveLength(1);
    expect(looks[0]).toMatchObject({ entityId: expect.anything(), userId: expect.anything(), summary: expect.stringContaining('salary and bank details') });
    // A person with no salary or bank on record: pay is empty, not invented.
    const none = ok(await api.get(`${V}/hrms/employees/${cara.id}`).query({ include: 'pay' }).set(hr.auth));
    expect(none.pay.bank?.accountMasked ?? null).toBeNull();
    // Looks that cannot be written down show nothing.
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
    const refused = await api.get(`${V}/hrms/employees/${p1.id}`).query({ include: 'pay' }).set(hr.auth);
    spy.mockRestore();
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(JSON.stringify(refused.body)).not.toMatch(/Test Bank|XXXX/);
    // Finance, with payroll.manage, has its own pay pages and no look at this one.
    for (const who of [finance, plain, ana, vendor]) expect((await api.get(`${V}/hrms/employees/${p1.id}`).query({ include: 'pay' }).set(who.auth)).status).toBe(403);
    expect((await api.get(`${V}/hrms/employees/${p1.id}`).query({ include: 'everything' }).set(hr.auth)).status).toBe(422);
  });

  it('knows nobody who is not an employee of the company', async () => {
    const partnerUser = await User.findOne({ tenantId, tradePartnerId: { $ne: null } }).setOptions(X).lean();
    expect(partnerUser).toBeTruthy();
    for (const id of [NOBODY, String(partnerUser._id), otherHr.id]) {
      expect((await api.get(`${V}/hrms/employees/${id}`).set(hr.auth)).status, id).toBe(404);
      expect((await api.get(`${V}/hrms/employees/${id}/documents`).set(hr.auth)).status, id).toBe(404);
      expect((await profile(hr, id, { department: 'Field' })).status, id).toBe(404);
      expect((await generate(hr, { userId: id, type: 'nda' })).status, id).toBe(404);
    }
    expect((await api.get(`${V}/hrms/employees/not-an-id`).set(hr.auth)).status).toBe(404);
  });

  it('changes the profile fields HR owns: a code is one person’s, dates must be real, every change is audited with before and after', async () => {
    const clash = await profile(hr, ben.id, { employeeCode: 'emp-001' });
    expect(clash.status).toBe(409);
    expect(clash.body.error.message).toMatch(/EMP-001|emp-001/);
    expect(clash.body.error.message).toMatch(/already used by/);
    expect((await HrProfile.findOne({ tenantId, userId: ben.id }).setOptions(X).lean()).employeeCode).toBe('EMP-002');
    // Keeping your own code, with other letters in the case, is not a clash.
    const same = ok(await profile(hr, ben.id, { employeeCode: 'emp-002', dob: '1990-05-17' }));
    expect(same.profile).toMatchObject({ employeeCode: 'emp-002', dob: '1990-05-17', department: 'Field' });
    ok(await profile(hr, ben.id, { employeeCode: 'EMP-002' }));
    for (const bad of [{ joinDate: '2027-02-30' }, { joinDate: '1940-01-01' }, { joinDate: '2040-01-01' }, { dob: ymd(5) }, { dob: '1800-01-01' }, { employeeCode: 'bad code!' }, { employeeCode: 'x'.repeat(40) }, { department: 'x'.repeat(100) }]) {
      expect((await profile(hr, ben.id, bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect((await profile(hr, ben.id, {})).status).toBe(400);
    expect((await profile(hr, ben.id, { department: 'Field' })).status).toBe(400);
    const moved = ok(await profile(hr, ben.id, { department: 'Service' }));
    expect(moved.profile.department).toBe('Service');
    const cleared = ok(await profile(hr, ben.id, { department: '' }));
    expect(cleared.profile.department).toBeNull();
    const trail = await AuditLog.find({ tenantId, action: 'hrms.employee.update' }).setOptions(X).sort({ createdAt: 1 }).lean();
    const last = trail.at(-2);
    expect(last.changes).toEqual({ department: { from: 'Field', to: 'Service' } });
    expect(trail.at(-1).changes).toEqual({ department: { from: 'Service', to: null } });
    expect(last.summary).toMatch(/Changed the HR details of .* \(department\)/);
    // The payroll page shows the code HR set.
    expect(ok(await api.get(`${V}/payroll/employees/${ben.id}`).set(org.auth)).profile.employeeCode).toBe('EMP-002');
    // Employees, Finance and the rest cannot change it.
    for (const who of [ana, finance, plain, mgr]) expect((await profile(who, cara.id, { department: 'Sales' })).status).toBe(403);
    expect((await HrProfile.findOne({ tenantId, userId: cara.id }).setOptions(X).lean()).department ?? null).toBeNull();
    // A person with no profile yet gets one.
    const fresh = await addMember(org, 'staff');
    expect(await HrProfile.countDocuments({ tenantId, userId: fresh.id }).setOptions(X)).toBe(0);
    expect(ok(await profile(hr, fresh.id, { department: 'Stores', employeeCode: 'EMP-777' })).profile).toMatchObject({ department: 'Stores', employeeCode: 'EMP-777' });
  });
});

describe('services the other phases call', () => {
  const run = async (who, fn) => { const ctx = await as(who); return inTenant(ctx, () => fn(ctx)); };
  const pdfBytes = (what) => Buffer.from(`%PDF-1.4\n% ${what}\n%%EOF\n`);
  let fnf;

  it('numbers come from the same atomic series as the letters; a type without a series has none', async () => {
    expect(await run(hr, (c) => docs.allocateReference(c, 'fnf_statement'))).toBe(`FNF/${thisYear}/0001`);
    expect(await run(hr, (c) => docs.allocateReference(c, 'fnf_statement'))).toBe(`FNF/${thisYear}/0002`);
    const ten = await Promise.all(Array.from({ length: 10 }, () => run(hr, (c) => docs.allocateReference(c, 'fnf_statement'))));
    expect(new Set(ten).size).toBe(10);
    await expect(run(hr, (c) => docs.allocateReference(c, 'other'))).rejects.toMatchObject({ status: 400 });
    expect(docs.expiryOf('2027-01-10', '2027-01-01', 30)).toBe('expiring');
    expect(docs.expiryOf('2026-12-31', '2027-01-01', 30)).toBe('expired');
    expect(docs.expiryOf('2027-01-01', '2027-01-01', 30)).toBe('expiring');
    expect(docs.expiryOf('2028-01-01', '2027-01-01', 30)).toBe('valid');
    expect(docs.expiryOf(null)).toBeNull();
  });

  it('stores a PDF another phase made, as a draft, adds versions to it, and holds it to the same approval and release', async () => {
    const referenceNo = await run(hr, (c) => docs.allocateReference(c, 'fnf_statement'));
    const bytes = pdfBytes('full and final');
    fnf = await run(hr, (c) => docs.saveGeneratedPdf(c, { userId: ben.id, type: 'fnf_statement', title: 'Full and final statement', buffer: bytes, referenceNo }));
    expect(fnf).toMatchObject({ type: 'fnf_statement', status: 'draft', source: 'generated', referenceNo, currentVersion: 1, employee: { id: ben.id } });
    expect(Buffer.compare(await pdfOf(hr, fnf.id), bytes)).toBe(0);
    const v2 = await run(hr, (c) => docs.saveGeneratedPdf(c, { userId: ben.id, type: 'fnf_statement', title: 'Full and final statement', buffer: pdfBytes('corrected'), documentId: fnf.id, note: 'Notice pay corrected' }));
    expect(v2).toMatchObject({ currentVersion: 2, status: 'draft', referenceNo });
    expect(Buffer.compare(await pdfOf(hr, fnf.id, { version: 1 }), bytes)).toBe(0);
    // The person who stored it cannot approve it; someone else can, then release.
    await expect(run(hr, (c) => docs.approve(c, fnf.id))).rejects.toMatchObject({ status: 403 });
    const approved = await run(hr2, (c) => docs.approve(c, fnf.id));
    expect(approved).toMatchObject({ status: 'approved', approvedBy: { id: hr2.id } });
    const released = await run(hr, (c) => docs.release(c, fnf.id));
    expect(released).toMatchObject({ document: { status: 'released' }, notified: true, email: { status: 'not requested' } });
    // It appears in the vault and the list; the audit trail has every step.
    expect(ok(await api.get(`${V}/hrms/employees/${ben.id}/documents`).set(hr.auth)).documents.map((d) => d.type)).toContain('fnf_statement');
    expect((await AuditLog.find({ tenantId, entityId: fnf.id }).setOptions(X).sort({ createdAt: 1 }).lean()).map((a) => a.action).filter((a) => !a.endsWith('.open'))).toEqual(['hrms.document.generate', 'hrms.document.generate', 'hrms.document.approve', 'hrms.document.release']);
  });

  it('refuses what is not right: not a PDF, an unknown type, a stranger, another person’s document, a revoked one, a second of the same payslip month', async () => {
    const base = { userId: cara.id, type: 'fnf_statement', title: 'Statement', buffer: pdfBytes('x'), referenceNo: await run(hr, (c) => docs.allocateReference(c, 'fnf_statement')) };
    const save = (over) => run(hr, (c) => docs.saveGeneratedPdf(c, { ...base, ...over }));
    await expect(save({ buffer: Buffer.from('plain text') })).rejects.toMatchObject({ status: 400 });
    await expect(save({ buffer: 'not a buffer' })).rejects.toMatchObject({ status: 400 });
    await expect(save({ type: 'passport' })).rejects.toMatchObject({ status: 400 });
    await expect(save({ source: 'uploaded' })).rejects.toMatchObject({ status: 400 });
    await expect(save({ status: 'released' })).rejects.toMatchObject({ status: 400 });
    await expect(save({ userId: NOBODY })).rejects.toMatchObject({ status: 404 });
    await expect(save({ userId: otherHr.id })).rejects.toMatchObject({ status: 404 });
    await expect(save({ documentId: fnf.id })).rejects.toMatchObject({ status: 400 });
    await expect(save({ documentId: NOBODY })).rejects.toMatchObject({ status: 404 });
    await expect(run(hr, (c) => docs.saveGeneratedPdf(c, { ...base, userId: ben.id, referenceNo: fnf.referenceNo }))).rejects.toMatchObject({ status: 409 });
    expect(await EmployeeDocument.countDocuments({ tenantId, userId: cara.id, type: 'fnf_statement' }).setOptions(X)).toBe(0);
    const pay = { userId: cara.id, type: 'payslip', source: 'payslip', status: 'approved', title: 'Payslip - November', buffer: pdfBytes('slip'), period: shiftMonth(prevMonth, -1) };
    expect(await run(hr, (c) => docs.saveGeneratedPdf(c, pay))).toMatchObject({ type: 'payslip', source: 'payslip', status: 'approved' });
    await expect(run(hr, (c) => docs.saveGeneratedPdf(c, pay))).rejects.toMatchObject({ status: 409 });
    const stale = await run(hr, (c) => docs.revoke(c, fnf.id, { reason: 'Superseded' }));
    expect(stale.status).toBe('revoked');
    await expect(run(hr, (c) => docs.saveGeneratedPdf(c, { userId: ben.id, type: 'fnf_statement', title: 'Statement', buffer: pdfBytes('y'), documentId: fnf.id }))).rejects.toMatchObject({ status: 409 });
    // A refused call leaves no file behind: every live file on the vault points at a document that exists.
    const live = await FileObject.find({ tenantId, purpose: 'hr.doc', 'ref.id': { $ne: null } }).setOptions(X).lean();
    const docIds = new Set((await EmployeeDocument.find({ tenantId }).select('_id').setOptions(X).lean()).map((d) => String(d._id)));
    expect(live.filter((f) => !docIds.has(String(f.ref.id)))).toEqual([]);
  });

  it('makes a letter for another phase (a relieving letter with its own values), and another company cannot reach any of it', async () => {
    const d = await run(hr, (c) => docs.generateForEmployee(c, { userId: ben.id, type: 'relieving_letter', extra: { last_working_day: '31 Mar 2027' } }));
    expect(d).toMatchObject({ type: 'relieving_letter', status: 'draft', referenceNo: expect.stringMatching(new RegExp(`^REL/${thisYear}/000\\d$`)) });
    expect(pdfText(await pdfOf(hr, d.id))).toContain('31 Mar 2027');
    for (const fn of [(c) => docs.approve(c, d.id), (c) => docs.release(c, d.id), (c) => docs.regenerate(c, d.id), (c) => docs.revoke(c, d.id, { reason: 'No' }), (c) => docs.get(c, d.id), (c) => docs.openVersion(c, d.id)]) {
      await expect(run(otherHr, fn)).rejects.toMatchObject({ status: 404 });
    }
    expect((await EmployeeDocument.findById(d.id).setOptions(X).lean()).status).toBe('draft');
  });
});

describe('the whole area is HR and the Super Admin only', () => {
  const mine = router.stack
    .filter((l) => l.route && typeof l.route.path === 'string' && /^\/hrms\/(documents|templates|letters|payslips|employees)(?!\/:id\/assets$)/.test(l.route.path))
    .flatMap((l) => Object.keys(l.route.methods).map((m) => ({ method: m.toUpperCase(), path: l.route.path, perms: l.route.stack.flatMap((s) => s.handle.permissions || []) })));
  let tplId;
  const bodyOf = (m, p) => {
    if (p.endsWith('/versions')) return { fileId: NOBODY };
    if (p.endsWith('/revoke')) return { reason: 'Issued in error' };
    if (m === 'PATCH' && p === '/hrms/templates/:id') return { name: 'A new name' };
    return {};
  };
  const hit = (who, { method, path }, id) => {
    const req = api[method.toLowerCase()](`${V}${path.replace(':id', id)}`);
    if (who) req.set(who.auth);
    return ['GET', 'DELETE'].includes(method) ? req : req.send(bodyOf(method, path));
  };
  const idFor = (path) => (path.includes('/templates') ? tplId : path.includes('/employees') ? ana.id : offer.id);

  it('has every route behind hrms.manage and nothing else', () => {
    expect(mine).toHaveLength(27);
    for (const r of mine) expect(r.perms, `${r.method} ${r.path}`).toEqual(['hrms.manage']);
  });

  it('gives every other employee, a personal grant, a custom role with hrms.manage and a partner login 403 on each route; no sign-in is 401', async () => {
    tplId = ok(await api.get(`${V}/hrms/templates`).set(hr.auth)).items[0].id;
    const before = { doc: await EmployeeDocument.findById(offer.id).setOptions(X).lean(), tpl: await DocumentTemplate.findById(tplId).setOptions(X).lean() };
    for (const who of [mgr, sales, staff, finance, granted, plain, ana]) {
      for (const r of mine) {
        const res = await hit(who, r, idFor(r.path));
        expect(res.status, `${r.method} ${r.path}`).toBe(403);
        expect(res.body.error.message).toMatch(/hrms\.manage/);
      }
    }
    for (const r of mine) {
      const res = await hit(vendor, r, idFor(r.path));
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      expect(res.body.error.message).toMatch(/partner portal/i);
      expect((await hit(null, r, idFor(r.path))).status, `${r.method} ${r.path}`).toBe(401);
    }
    // Nothing moved while they tried.
    const after = { doc: await EmployeeDocument.findById(offer.id).setOptions(X).lean(), tpl: await DocumentTemplate.findById(tplId).setOptions(X).lean() };
    expect(after.doc.updatedAt).toEqual(before.doc.updatedAt);
    expect(after.doc.status).toBe(before.doc.status);
    expect(after.tpl.updatedAt).toEqual(before.tpl.updatedAt);
    expect(after.tpl.name).not.toBe('A new name');
  });

  it('shows another company nothing of ours: 404 on a record of ours, empty lists, and its own settings are its own', async () => {
    for (const r of mine.filter((x) => x.path.includes(':id'))) {
      const res = await hit(otherHr, r, idFor(r.path));
      expect(res.status, `${r.method} ${r.path}`).toBe(404);
    }
    expect(ok(await api.get(`${V}/hrms/documents`).set(otherHr.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/hrms/templates`).set(otherHr.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/hrms/documents/missing`).set(otherHr.auth)).items.map((x) => x.employee.id)).not.toContain(ana.id);
    const theirs = ok(await api.get(`${V}/hrms/documents`).set(otherHr.auth));
    expect(theirs.counts).toEqual({ draft: 0, approved: 0, released: 0, revoked: 0 });
    expect(await DocumentCounter.countDocuments({ tenantId: other.user.tenantId }).setOptions(X)).toBe(0);
  });
});

describe('the document models are closed to partner logins', () => {
  it('every model refuses a read or a write made for a trade partner', async () => {
    const partner = { id: new mongoose.Types.ObjectId(), kind: 'vendor', vendorId: new mongoose.Types.ObjectId(), customerId: null, userId: new mongoose.Types.ObjectId() };
    const inPortal = (fn) => tenantStore.run({ tenantId, partner }, async () => await fn());
    for (const M of [EmployeeDocument, DocumentTemplate, DocumentAccessLog, DocumentCounter]) {
      await expect(inPortal(() => M.find({ tenantId }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.countDocuments({ tenantId }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.updateMany({ tenantId }, { $set: { updatedAt: new Date() } }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.aggregate([{ $match: { tenantId } }]))).rejects.toThrow(/partner portal/);
    }
    await expect(inPortal(() => EmployeeDocument.create({ tenantId, userId: new mongoose.Types.ObjectId(), type: 'other', title: 'x', source: 'generated', status: 'draft', currentVersion: 1, versions: [{ n: 1, fileId: new mongoose.Types.ObjectId(), mime: 'application/pdf', size: 1, sha256: 'x' }] }))).rejects.toThrow(/partner portal/);
    expect(await tenantStore.run({ tenantId }, () => EmployeeDocument.countDocuments({ tenantId }))).toBeGreaterThan(0);
  });
});
