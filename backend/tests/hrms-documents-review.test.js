import { describe, it, expect, beforeAll } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { Notification } from '../src/models/index.js';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { HrProfile } from '../src/modules/hr/models.js';
import { AuditLog } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';

useTestApp();

/**
 * The adversarial review of phase H3 (employee documents, templates, payslip files, the directory): requests that
 * got through the first build and must stay refused. Every word that must not leak carries a marker, and the
 * tests look for the markers where they must not be.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const grant = async (o, who, perm) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(o.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(o.auth).send({ permissions: [...base.effective, perm] }));
};
const downloadBackup = async (who, files = true) => {
  const r = await api.get(`${V}/backup/download${files ? '?files=1' : ''}`).set(who.auth).buffer(true).parse(binary);
  expect(r.status).toBe(200);
  return unzipSync(new Uint8Array(r.body));
};
/** Everything in the backup that is text: the tables, the workbook's sheets and the names of the files. */
const everything = (z) => {
  const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
  return [
    Object.keys(z).join('\n'),
    ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
    ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
  ].join('\n');
};

/** A company with letters ready to be made: a signatory, an approved NDA template, and an employee with a code. */
async function company(name) {
  const org = await newOrg(name);
  await setOrgPlan(org, 'enterprise');
  const t = { org, tenantId: org.user.tenantId };
  t.hr = await addMember(org, 'hr');
  t.hr2 = await addMember(org, 'hr');
  t.finance = await addMember(org, 'finance');
  t.sales = await addMember(org, 'sales_executive');
  t.keeper = await addMember(org, 'sales_executive');
  await grant(org, t.keeper, 'settings.manage');
  t.auditor = await addMember(org, 'sales_executive');
  await grant(org, t.auditor, 'audit.view');
  t.ana = await addMember(org, 'staff', { title: 'Clerk' });
  t.ben = await addMember(org, 'staff', { title: 'Peon' });
  ok(await api.put(`${V}/hrms/letters/settings`).set(t.hr.auth).send({ signatoryName: 'Meena Iyer', signatoryTitle: 'Director' }));
  ok(await api.post(`${V}/hrms/templates/defaults`).set(t.hr.auth).send({}), 201);
  const nda = ok(await api.get(`${V}/hrms/templates`).set(t.hr.auth)).items.find((x) => x.type === 'nda');
  ok(await api.post(`${V}/hrms/templates/${nda.id}/approve`).set(t.hr2.auth).send());
  ok(await api.patch(`${V}/hrms/employees/${t.ana.id}/profile`).set(t.hr.auth).send({ employeeCode: 'EMP-001' }));
  ok(await api.patch(`${V}/hrms/employees/${t.ben.id}/profile`).set(t.hr.auth).send({ employeeCode: 'EMP-002' }));
  return t;
}
const makeLetter = async (t, who = t.ana, title = 'NDA') => ok(await api.post(`${V}/hrms/documents/generate`).set(t.hr.auth).send({ userId: who.id, type: 'nda', title }), 201);

// ======================================================================================================
// A backup is a copy of every table: it must not be a way round "HR and the Super Admin only"
// ======================================================================================================

describe('a backup holds no vault, template or access log for someone who is not HR', () => {
  let T, doc;
  beforeAll(async () => {
    T = await company('BackupVault');
    doc = await makeLetter(T, T.ana, 'Kestrel NDA');
    ok(await api.post(`${V}/hrms/documents/${doc.id}/approve`).set(T.hr2.auth).send());
    ok(await api.post(`${V}/hrms/documents/${doc.id}/release`).set(T.hr2.auth).send({}));
    ok(await api.post(`${V}/hrms/documents/${doc.id}/revoke`).set(T.hr2.auth).send({ reason: 'Plover issued to the wrong person' }));
    ok(await api.get(`${V}/hrms/documents/${doc.id}/open`).set(T.hr.auth));
  });

  it('a person who may manage the settings but is not HR gets none of it: no document row, no template text, no access log, no trace, no file', async () => {
    const z = await downloadBackup(T.keeper);
    const all = everything(z);
    expect(all).not.toContain('Kestrel NDA');
    expect(all).not.toContain('Plover issued');
    expect(all).not.toContain(doc.referenceNo);
    expect(all).not.toContain('Standard non-disclosure agreement');
    expect(all).not.toContain('What the employee agrees');
    expect(all).not.toMatch(/hrms\.document\./);
    expect(all).not.toMatch(/A document is ready with HR/);
    for (const table of ['employeedocuments', 'documenttemplates', 'documentaccesslogs', 'documentcounters']) {
      expect(z[`data/${table}.json`], table).toBeTruthy();
      expect(JSON.parse(strFromU8(z[`data/${table}.json`])), table).toEqual([]);
    }
    expect(Object.keys(z).filter((k) => k.startsWith('files/') && /\.pdf$/i.test(k))).toEqual([]);
  });

  it('HR gets the vault in the backup (so the rule is not simply "never")', async () => {
    const keeper = await addMember(T.org, 'hr');
    await grant(T.org, keeper, 'settings.manage');
    const z = await downloadBackup(keeper);
    const all = everything(z);
    expect(all).toContain('Kestrel NDA');
    expect(all).toContain(doc.referenceNo);
  });
});

// ======================================================================================================
// The feeds of the audit log: the dashboard's activity, the audit log viewer
// ======================================================================================================

describe('the audit feeds outside HR leave out the traces of employee papers', () => {
  let T, doc;
  beforeAll(async () => {
    T = await company('AuditFeeds');
    doc = await makeLetter(T, T.ana, 'Osprey NDA');
    ok(await api.get(`${V}/hrms/employees/${T.ana.id}`).query({ include: 'pay' }).set(T.hr.auth));
    ok(await api.post(`${V}/hrms/documents/${doc.id}/revoke`).set(T.hr2.auth).send({ reason: 'Falcon warning about conduct' }));
  });

  it('the dashboard activity of Finance (who sees every branch) shows none of it', async () => {
    const d = ok(await api.get(`${V}/dashboard`).set(T.finance.auth));
    const rows = d.activity || [];
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/Osprey|Falcon|salary and bank|Made nda|hrms\.(document|employee|template)/i);
  });

  it('the same goes for an area built later: an HRMS action nobody listed is private, and so are the news and the events (closing round A5: tests/hrms-audit-news.test.js)', async () => {
    const base = { tenantId: T.tenantId, userId: T.hr.id, userName: 'hr', entity: 'Thing', ip: '127.0.0.1' };
    await AuditLog.create([
      { ...base, action: 'hrms.settlement.pay', summary: 'Paid the Heron settlement of Rs. 91,000' },
      { ...base, action: 'hrms.announcement.publish', summary: 'Published the Curlew circular' },
    ]);
    const d = JSON.stringify(ok(await api.get(`${V}/dashboard`).set(T.finance.auth)).activity);
    expect(d).not.toContain('Heron');
    expect(d).not.toContain('Curlew');
    const v = JSON.stringify(ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(T.auditor.auth)));
    expect(v).not.toContain('Heron');
    expect(v).not.toContain('Curlew');
    const whole = JSON.stringify(ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(T.org.auth)));
    expect(whole).toContain('Heron');
    expect(whole).toContain('Curlew');
  });

  it('the audit log viewer shows none of it to someone who holds the audit log but not HR', async () => {
    const r = ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(T.auditor.auth));
    expect(JSON.stringify(r)).not.toMatch(/Osprey|Falcon|salary and bank|hrms\.(document|employee|template)/i);
    // The Super Admin and HR still read all of it, in their own history.
    const own = ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(T.org.auth));
    expect(JSON.stringify(own)).toMatch(/Osprey/);
    const hist = await api.get(`${V}/hrms/audit`).query({ limit: 100 }).set(T.hr.auth);
    expect(JSON.stringify(hist.body.data)).toMatch(/Falcon/);
  });
});


// ======================================================================================================
// Two requests at once
// ======================================================================================================

describe('two requests at the same moment', () => {
  let T;
  beforeAll(async () => { T = await company('Races'); });
  const profile = (who, id, body) => api.patch(`${V}/hrms/employees/${id}/profile`).set(who.auth).send(body);

  it('two letters of one type for one person made together: one draft, the other refused', async () => {
    const calls = [T.hr, T.hr2].map((h) => api.post(`${V}/hrms/documents/generate`).set(h.auth).send({ userId: T.ben.id, type: 'nda' }));
    const res = await Promise.all(calls);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await EmployeeDocument.countDocuments({ tenantId: T.tenantId, userId: T.ben.id, type: 'nda', status: 'draft' }).setOptions(X)).toBe(1);
  });

  it('one employee code asked for by two people at once goes to one of them', async () => {
    const res = await Promise.all([profile(T.hr, T.ana.id, { employeeCode: 'EMP-777' }), profile(T.hr2, T.ben.id, { employeeCode: 'emp-777' })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const rows = await HrProfile.find({ tenantId: T.tenantId, employeeCode: /^emp-777$/i }).setOptions(X).lean();
    expect(rows).toHaveLength(1);
  });

  it('the standard templates pressed twice at once are installed once', async () => {
    const org = await newOrg('RaceDefaults');
    await setOrgPlan(org, 'enterprise');
    const o = { hr: await addMember(org, 'hr'), hr2: await addMember(org, 'hr') };
    const res = await Promise.all([o.hr, o.hr2].map((h) => api.post(`${V}/hrms/templates/defaults`).set(h.auth).send({})));
    expect(res.every((r) => r.status < 300)).toBe(true);
    const after = ok(await api.get(`${V}/hrms/templates`).set(o.hr.auth)).items;
    expect(after).toHaveLength(7);
    expect(new Set(after.filter((t) => t.isDefault).map((t) => t.type)).size).toBe(after.filter((t) => t.isDefault).length);
  });

  it('a letter approved twice and released twice at once is approved once and released once', async () => {
    const o = await company('RaceFlow');
    const d = await makeLetter(o, o.ana, 'Flow NDA');
    const a = await Promise.all([o.hr2, o.org].map((h) => api.post(`${V}/hrms/documents/${d.id}/approve`).set(h.auth).send()));
    expect(a.map((r) => r.status).sort()).toEqual([200, 409]);
    const r = await Promise.all([o.hr2, o.hr].map((h) => api.post(`${V}/hrms/documents/${d.id}/release`).set(h.auth).send({})));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    const n = await Notification.countDocuments({ tenantId: o.tenantId, userId: o.ana.id, type: 'hrms.document.ready' }).setOptions(X);
    expect(n).toBe(1);
  });
});

// ======================================================================================================
// What a body may not set, what a search word may not do, what a letter may not print
// ======================================================================================================

describe('the request body sets only what the route offers', () => {
  let T, doc;
  const pdf = (who, name = 'scan.pdf') => api.post(`${V}/files`).set(who.auth).field('purpose', 'hr.doc').attach('file', Buffer.from('%PDF-1.4 scan'), { filename: name, contentType: 'application/pdf' });
  beforeAll(async () => { T = await company('MassAssign'); });

  it('a letter is made as a draft with its own number and maker, whatever the body says', async () => {
    const r = await api.post(`${V}/hrms/documents/generate`).set(T.hr.auth).send({
      userId: T.ana.id, type: 'nda', status: 'released', referenceNo: 'FAKE/1', createdBy: T.hr2.id, approvedBy: T.hr2.id, approvedAt: new Date(), releasedAt: new Date(), currentVersion: 9, versions: [{ n: 1 }], source: 'uploaded', tenantId: '507f1f77bcf86cd799439011',
    });
    doc = ok(r, 201);
    expect(doc).toMatchObject({ status: 'draft', source: 'generated', currentVersion: 1, createdBy: { id: T.hr.id }, approvedBy: null, releasedAt: null });
    expect(doc.referenceNo).toMatch(/^NDA\//);
    const row = await EmployeeDocument.findById(doc.id).setOptions(X).lean();
    expect(String(row.tenantId)).toBe(String(T.tenantId));
    expect(row.versions).toHaveLength(1);
  });

  it('a change of a document moves only its title (and a filed paper’s last day)', async () => {
    const r = await api.patch(`${V}/hrms/documents/${doc.id}`).set(T.hr.auth).send({ status: 'released', title: 'Renamed', userId: T.ben.id, referenceNo: 'X/1', type: 'other' });
    const d = ok(r);
    expect(d).toMatchObject({ title: 'Renamed', status: 'draft', userId: T.ana.id, type: 'nda', referenceNo: doc.referenceNo });
    const only = await api.patch(`${V}/hrms/documents/${doc.id}`).set(T.hr.auth).send({ status: 'released' });
    expect(only.status).toBe(400);
  });

  it('a filed paper is approved at once but never generated or numbered, whatever the body says', async () => {
    const f = ok(await pdf(T.hr), 201);
    const r = ok(await api.post(`${V}/hrms/documents`).set(T.hr.auth).send({ userId: T.ben.id, type: 'personal_verification', title: 'Aadhaar copy', fileId: f.id, status: 'released', source: 'generated', referenceNo: 'FAKE/2', currentVersion: 5, createdBy: T.hr2.id }), 201);
    expect(r).toMatchObject({ status: 'approved', source: 'uploaded', referenceNo: null, currentVersion: 1, createdBy: { id: T.hr.id } });
  });

  it('a template starts as a draft of version 1 and is approved only by the approve route', async () => {
    const r = ok(await api.post(`${V}/hrms/templates`).set(T.hr.auth).send({ type: 'nda', name: 'My NDA', body: 'This agreement is for {{employee_name}}.', status: 'approved', version: 9, isDefault: true, approvedBy: T.hr2.id, approvedVersion: 9 }), 201);
    expect(r).toMatchObject({ status: 'draft', version: 1, isDefault: false, approvedBy: null, approvedVersion: null });
    const edit = await api.patch(`${V}/hrms/templates/${r.id}`).set(T.hr.auth).send({ name: 'My NDA two', status: 'approved', type: 'offer_letter', version: 40 });
    expect(ok(edit)).toMatchObject({ status: 'draft', type: 'nda', version: 2 });
    const keep = await api.patch(`${V}/hrms/templates/${r.id}`).set(T.hr.auth).send({ status: 'approved' });
    expect(keep.status).toBe(400);
  });

  it('the profile of an employee takes its four fields and nothing else', async () => {
    const r = ok(await api.patch(`${V}/hrms/employees/${T.ben.id}/profile`).set(T.hr.auth).send({ department: 'Stores', userId: T.ana.id, salary: { gross: 99999999 }, bank: { bankName: 'X' }, tenantId: '507f1f77bcf86cd799439011' }));
    expect(r.profile.department).toBe('Stores');
    const row = await HrProfile.findOne({ tenantId: T.tenantId, userId: T.ben.id }).setOptions(X).lean();
    expect(row.salary?.gross || 0).toBe(0);
    expect(row.bank?.bankName).toBeUndefined();
  });
});

describe('search words and what a letter may print', () => {
  let T;
  beforeAll(async () => { T = await company('Words'); });

  it('a search word with a null character is refused, not a server error', async () => {
    for (const path of ['/hrms/documents', '/hrms/documents/missing', '/hrms/employees', '/hrms/payslips']) {
      const r = await api.get(`${V}${path}`).query({ q: 'a\u0000b', month: '2026-01' }).set(T.hr.auth);
      expect(r.status, path).toBe(422);
    }
    expect((await api.get(`${V}/hrms/employees`).query({ department: 'a\u0000b' }).set(T.hr.auth)).status).toBe(422);
  });

  it('a person paid one monthly salary has no basic, HRA or allowances on a letter: those belong to an old structure', async () => {
    const t = ok(await api.post(`${V}/hrms/templates`).set(T.hr.auth).send({ type: 'offer_letter', name: 'Basic offer', body: 'Dear {{employee_name}}, your basic is {{salary_basic}} and your gross is {{salary_monthly}}.' }), 201);
    ok(await api.post(`${V}/hrms/templates/${t.id}/approve`).set(T.hr2.auth).send());
    ok(await api.patch(`${V}/hrms/employees/${T.ana.id}/profile`).set(T.hr.auth).send({ joinDate: '2026-01-01' }));
    ok(await api.put(`${V}/payroll/employees/${T.ana.id}`).set(T.org.auth).send({ salary: { mode: 'structured', basic: 15000, hra: 6000, allowances: 4000 } }));
    // Structured: the basic is the person's.
    const first = ok(await api.post(`${V}/hrms/documents/generate`).set(T.hr.auth).send({ userId: T.ana.id, type: 'offer_letter' }), 201);
    const data = ok(await api.get(`${V}/hrms/documents/${first.id}`).query({ include: 'data' }).set(T.hr.auth));
    expect(data.data.values).toMatchObject({ salary_basic: 'Rs. 15,000.00', salary_monthly: 'Rs. 25,000.00' });
    ok(await api.post(`${V}/hrms/documents/${first.id}/revoke`).set(T.hr.auth).send({ reason: 'Made for the test' }));
    // Now one monthly salary: the old basic is still on the profile, and must not be printed as if it were pay.
    ok(await api.put(`${V}/payroll/employees/${T.ana.id}`).set(T.org.auth).send({ salary: { mode: 'monthly', monthly: 30000 } }));
    const r = await api.post(`${V}/hrms/documents/generate`).set(T.hr.auth).send({ userId: T.ana.id, type: 'offer_letter' });
    expect(r.status).toBe(422);
    expect(r.body.error.details.missing.map((m) => m.key)).toEqual(['salary_basic']);
    expect(JSON.stringify(r.body)).not.toMatch(/15,000/);
  });
});
