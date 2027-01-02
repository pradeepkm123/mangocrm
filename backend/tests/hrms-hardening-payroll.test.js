import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification, User } from '../src/models/index.js';
import { HrProfile } from '../src/modules/hr/models.js';
import { DocumentAccessLog, DocumentCounter, EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import * as socket from '../src/realtime/socket.js';

// The mailer is the real one (its attachment checks included) over nodemailer's JSON transport: a message is written
// out and kept here instead of being sent. `configured` says whether mail is set up at all; `fail` and `reject` make
// the transport refuse.
const mail = vi.hoisted(() => ({ configured: false, fail: null, reject: false, sent: [] }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  const { default: nodemailer } = await import('nodemailer');
  const json = nodemailer.createTransport({ jsonTransport: true });
  const transport = {
    sendMail: async (m) => {
      if (mail.fail) throw mail.fail;
      const info = await json.sendMail(m);
      mail.sent.push(JSON.parse(info.message));
      return { ...info, rejected: mail.reject ? [m.to] : [] };
    },
  };
  const live = real.createMailer(transport);
  const none = real.createMailer(null);
  return { ...real, mailConfigured: () => mail.configured, sendMail: (m) => (mail.configured ? live : none).sendMail(m) };
});

useTestApp();

/**
 * Hardening of the payroll, backup, mail and live-refresh edges of the HRMS (docs/modules/hrms.md "Hardening: payroll,
 * backup, mail attachments and live refresh"): the pay tables in a backup, one employee-code rule for both routes that
 * set a code, the PDF that goes with a released document, and who is told that HR changed something.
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
const downloadBackup = async (who, files = false) => {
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
const table = (z, name) => JSON.parse(strFromU8(z[`data/${name}.json`]));

const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const thisMonth = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 7);
const prevMonth = shiftMonth(thisMonth, -1);
const today = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);

const profile = (who, id, body) => api.patch(`${V}/hrms/employees/${id}/profile`).set(who.auth).send(body);
const pay = (who, id, body) => api.put(`${V}/payroll/employees/${id}`).set(who.auth).send(body);
const generate = (who, body) => api.post(`${V}/hrms/documents/generate`).set(who.auth).send(body);
const upload = (who, { type = 'application/pdf', name = 'paper.pdf', data = Buffer.from('%PDF-1.4 scan') } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', 'hr.doc').attach('file', data, { filename: name, contentType: type });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

let T;
/** A company with people of every kind of access, pay set up for two employees and a finalised month. */
async function company() {
  const org = await newOrg('HardenPay');
  await setOrgPlan(org, 'enterprise');
  const t = { org, admin: org, tenantId: org.user.tenantId };
  t.hr = await addMember(org, 'hr');
  t.hr2 = await addMember(org, 'hr');
  t.finance = await addMember(org, 'finance');
  t.keeper = await addMember(org, 'sales_executive'); // may manage the settings (so may download a backup), nothing else
  await grant(org, t.keeper, 'settings.manage');
  t.payKeeper = await addMember(org, 'finance'); // settings + payroll.manage
  await grant(org, t.payKeeper, 'settings.manage');
  t.hrKeeper = await addMember(org, 'hr'); // settings + hrms.manage
  await grant(org, t.hrKeeper, 'settings.manage');
  t.ana = await addMember(org, 'staff', { title: 'Clerk' });
  t.ben = await addMember(org, 'staff', { title: 'Peon' });
  t.cara = await addMember(org, 'staff', { title: 'Driver' });
  return t;
}

beforeAll(async () => {
  T = await company();
});

// ======================================================================================================
// (a) The pay tables are in a backup only for someone who runs payroll or HR
// ======================================================================================================

describe('a backup holds the pay tables only for payroll and HR', () => {
  const MARKERS = ['KESTREL-7', 'Plover Savings Bank', 'PLOV0001234', 'Marker advance note', 'Ana Kestrel'];
  const PAY_TABLES = ['hrprofiles', 'payslips', 'payrollruns', 'advances', 'payadjustments'];

  beforeAll(async () => {
    const { org, ana, ben } = T;
    ok(await pay(org, ana.id, {
      employeeCode: 'KESTREL-7', joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 23456, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' },
      bank: { accountName: 'Ana Kestrel', bankName: 'Plover Savings Bank', ifsc: 'PLOV0001234', accountNumber: '998877665544' },
    }));
    ok(await pay(org, ben.id, { employeeCode: 'KESTREL-8', joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 19000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' } }));
    ok(await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: ana.id, month: prevMonth, kind: 'bonus', amount: 1000, reason: 'Marker bonus reason' }), 201);
    ok(await api.post(`${V}/advances`).set(org.auth).send({ userId: ana.id, amount: 777, givenOn: today, note: 'Marker advance note' }), 201);
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(org.auth));
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/notify`).set(org.auth));
    // A code set through the HR directory takes the short company lock (a row of DocumentCounter).
    ok(await profile(T.hr, T.cara.id, { employeeCode: 'LOCKED-1' }));
  });

  it('someone who may manage the settings (so may download a backup) but not payroll or HR gets no pay table, no bank detail, no pay notice and no trace of pay', async () => {
    const z = await downloadBackup(T.keeper, true);
    const all = everything(z);
    for (const name of PAY_TABLES) {
      expect(z[`data/${name}.json`], name).toBeTruthy(); // the table is in the backup, empty
      expect(table(z, name), name).toEqual([]);
    }
    for (const m of MARKERS) expect(all, m).not.toContain(m);
    expect(all).not.toContain('Marker bonus reason');
    expect(table(z, 'notifications').filter((n) => /^(payroll|advance)\./.test(n.type))).toEqual([]);
    expect(table(z, 'auditlogs').filter((a) => /^(payroll|advances)\./.test(a.action) || ['HrProfile', 'PayrollRun', 'Payslip', 'Advance', 'PayAdjustment'].includes(a.entity))).toEqual([]);
    expect(table(z, 'documentcounters')).toEqual([]); // the employee-code lock rows
    // The rule is about pay, not "nothing": the rest of the company is there.
    expect(table(z, 'users').map((u) => u.email)).toEqual(expect.arrayContaining([T.ana.email, T.ben.email]));
    // ...and a backup of the people who hold no pay rights says nothing false about what it holds.
    expect(strFromU8(z['README.txt'])).toMatch(/Salary and pay .* only if the person who made this backup runs payroll or HR/s);
  });

  it('a payroll manager (Finance) gets the salary profiles, the runs, the slips, the advances and the adjustments, and never the encrypted account number', async () => {
    const z = await downloadBackup(T.payKeeper);
    for (const name of PAY_TABLES) expect(table(z, name).length, name).toBeGreaterThan(0);
    const all = everything(z);
    expect(all).toContain('KESTREL-7');
    expect(all).toContain('Plover Savings Bank');
    expect(all).toContain('Marker advance note');
    expect(all).not.toContain('accountEnc');
    expect(all).not.toContain('998877665544');
    expect(table(z, 'notifications').some((n) => n.type === 'payroll.slip')).toBe(true);
    expect(table(z, 'auditlogs').some((a) => a.action === 'payroll.finalise')).toBe(true);
    // Payroll is not HR: the employee papers and the code lock stay out for them.
    expect(table(z, 'employeedocuments')).toEqual([]);
    expect(table(z, 'documentcounters')).toEqual([]);
  });

  it('HR and the Super Admin get the pay tables too', async () => {
    for (const who of [T.hrKeeper, T.admin]) {
      const z = await downloadBackup(who);
      for (const name of PAY_TABLES) expect(table(z, name).length, name).toBeGreaterThan(0);
      expect(everything(z)).toContain('Plover Savings Bank');
      expect(everything(z)).not.toContain('accountEnc');
    }
    expect(table(await downloadBackup(T.hrKeeper), 'documentcounters').some((c) => c.type === 'lock:employee-code')).toBe(true);
  });
});

// ======================================================================================================
// (b) One employee-code rule for the HR directory and the payroll screen
// ======================================================================================================

describe('an employee code is one person’s, whichever screen sets it', () => {
  it('the payroll screen refuses a code another person has (whatever the letters’ case), with the directory’s words, and changes nothing', async () => {
    ok(await pay(T.finance, T.ana.id, { employeeCode: 'CODE-100' }));
    const clash = await pay(T.finance, T.ben.id, { employeeCode: 'code-100', dob: '1991-02-03' });
    expect(clash.status).toBe(409);
    const anaName = (await User.findById(T.ana.id).setOptions(X).lean()).name;
    expect(clash.body.error.message).toBe(`The employee code code-100 is already used by ${anaName}.`);
    expect(clash.body.error.details).toEqual({ field: 'employeeCode' });
    // The directory says the same thing, in the same words.
    const viaDirectory = await profile(T.hr, T.ben.id, { employeeCode: 'code-100' });
    expect(viaDirectory.status).toBe(409);
    expect(viaDirectory.body.error.message).toBe(clash.body.error.message);
    // Nothing of the refused request was saved: not the code, not the date of birth.
    const ben = await HrProfile.findOne({ tenantId: T.tenantId, userId: T.ben.id }).setOptions(X).lean();
    expect(ben.employeeCode).toBe('KESTREL-8');
    expect(ben.dob ?? null).toBeNull();
  });

  it('keeping your own code (in other letters), saving pay without touching the code, and clearing a code are not clashes', async () => {
    ok(await pay(T.finance, T.ana.id, { employeeCode: 'code-100' }));
    expect((await HrProfile.findOne({ tenantId: T.tenantId, userId: T.ana.id }).setOptions(X).lean()).employeeCode).toBe('code-100');
    ok(await pay(T.finance, T.ana.id, { salary: { mode: 'monthly', monthly: 24000 } }));
    // Two people who already share a code (older data) can still have their pay edited: only CHANGING a code is checked.
    await HrProfile.updateOne({ tenantId: T.tenantId, userId: T.ben.id }, { $set: { employeeCode: 'CODE-100' } }).setOptions(X);
    ok(await pay(T.finance, T.ben.id, { salary: { mode: 'monthly', monthly: 19500 } }));
    ok(await pay(T.finance, T.ben.id, { employeeCode: 'CODE-100' })); // unchanged: not checked
    await HrProfile.updateOne({ tenantId: T.tenantId, userId: T.ben.id }, { $set: { employeeCode: 'KESTREL-8' } }).setOptions(X);
    ok(await pay(T.finance, T.ben.id, { employeeCode: '' }));
    expect((await HrProfile.findOne({ tenantId: T.tenantId, userId: T.ben.id }).setOptions(X).lean()).employeeCode || '').toBe('');
    ok(await pay(T.finance, T.ben.id, { employeeCode: 'KESTREL-8' }));
  });

  it('a code change through payroll is in the audit trail with before and after', async () => {
    ok(await pay(T.finance, T.ben.id, { employeeCode: 'BEN-2' }));
    const row = await AuditLog.findOne({ tenantId: T.tenantId, action: 'payroll.employee_update', entityId: (await HrProfile.findOne({ tenantId: T.tenantId, userId: T.ben.id }).setOptions(X).lean())._id }).sort({ createdAt: -1 }).setOptions(X).lean();
    expect(row.changes.employeeCode).toEqual({ from: 'KESTREL-8', to: 'BEN-2' });
    ok(await pay(T.finance, T.ben.id, { employeeCode: 'KESTREL-8' }));
  });

  it('two requests for one code at the same moment: one gets it, the other is told it is taken (payroll with payroll, and payroll with the directory)', async () => {
    for (const [i, [a, b]] of [
      [() => pay(T.finance, T.ana.id, { employeeCode: 'RACE-A' }), () => pay(T.org, T.ben.id, { employeeCode: 'race-a' })],
      [() => pay(T.finance, T.ana.id, { employeeCode: 'RACE-B' }), () => profile(T.hr, T.ben.id, { employeeCode: 'race-b' })],
      [() => profile(T.hr, T.ben.id, { employeeCode: 'RACE-C' }), () => pay(T.finance, T.ana.id, { employeeCode: 'race-c' })],
      [() => pay(T.finance, T.ana.id, { employeeCode: 'RACE-D' }), () => pay(T.org, T.cara.id, { employeeCode: 'Race-D' })],
    ].entries()) {
      const res = await Promise.all([a(), b()]);
      expect(res.map((r) => r.status).sort(), `race ${i}`).toEqual([200, 409]);
      const holders = await HrProfile.find({ tenantId: T.tenantId, employeeCode: new RegExp(`^race-${'abcd'[i]}$`, 'i') }).setOptions(X).lean();
      expect(holders, `race ${i}`).toHaveLength(1);
    }
  });
});

// ======================================================================================================
// (c) A released document can be emailed WITH its PDF, and the answer says exactly what happened
// ======================================================================================================

describe('releasing a document with "also email the PDF"', () => {
  let n = 0;
  const staff = [];
  /** A new employee with a code and an approved NDA ready to release. */
  async function ready() {
    n += 1;
    const e = await addMember(T.org, 'staff', { title: 'Mail test' });
    ok(await profile(T.hr, e.id, { employeeCode: `MAIL-${n}` }));
    const d = ok(await generate(T.hr, { userId: e.id, type: 'nda' }), 201);
    ok(await api.post(`${V}/hrms/documents/${d.id}/approve`).set(T.hr2.auth));
    staff.push(e);
    return { e, d };
  }
  const release = (d, body = { emailEmployee: true }, who = T.hr2) => api.post(`${V}/hrms/documents/${d.id}/release`).set(who.auth).send(body);
  const emailAudits = async () => AuditLog.find({ tenantId: T.tenantId, action: { $in: ['hrms.document.email', 'hrms.document.release'] } }).setOptions(X).lean();

  beforeAll(async () => {
    ok(await api.put(`${V}/hrms/letters/settings`).set(T.hr.auth).send({ signatoryName: 'Meena Iyer', signatoryTitle: 'Director' }));
    ok(await api.post(`${V}/hrms/templates/defaults`).set(T.hr.auth).send({}), 201);
    const nda = ok(await api.get(`${V}/hrms/templates`).set(T.hr.auth)).items.find((x) => x.type === 'nda');
    ok(await api.post(`${V}/hrms/templates/${nda.id}/approve`).set(T.hr2.auth).send());
  });
  afterEach(() => {
    mail.configured = false;
    mail.fail = null;
    mail.reject = false;
    mail.sent.length = 0;
    vi.restoreAllMocks();
  });

  it('mail set up: the PDF of the released version goes to the employee’s own address as an attachment, and the answer says so', async () => {
    mail.configured = true;
    const { e, d } = await ready();
    const out = ok(await release(d));
    expect(out.email).toEqual({ requested: true, delivered: true, status: 'delivered', attached: true, reason: null, note: null });
    expect(out.document.status).toBe('released');
    expect(mail.sent).toHaveLength(1);
    const sent = mail.sent[0];
    expect(sent.to).toEqual([expect.objectContaining({ address: e.email })]);
    expect(sent.attachments).toHaveLength(1);
    const [a] = sent.attachments;
    expect(a).toMatchObject({ contentType: 'application/pdf', filename: `${out.document.referenceNo.replaceAll('/', '-')}.pdf` });
    const bytes = Buffer.from(a.content, 'base64');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    // It is the approved, final file of the version (no DRAFT watermark), byte for byte the one HR can open.
    const cur = (await EmployeeDocument.findById(d.id).setOptions(X).lean()).versions[0];
    expect(bytes.length).toBe(cur.size);
    expect(sent.text).toMatch(/attached to this email/);
    expect(sent.text).not.toMatch(/ask HR for your copy/);
  });

  it('what is asked is what is done: no email is sent unless the box was ticked', async () => {
    mail.configured = true;
    const { d } = await ready();
    const out = ok(await release(d, {}));
    expect(out.email).toMatchObject({ requested: false, delivered: false, status: 'not requested', attached: false });
    expect(mail.sent).toHaveLength(0);
    const { d: d2 } = await ready();
    expect(ok(await release(d2, { emailEmployee: false })).email.requested).toBe(false);
    expect(mail.sent).toHaveLength(0);
  });

  it('mail not set up: nothing is sent, nothing is claimed, and the send is not even recorded as attempted', async () => {
    mail.configured = false;
    const { d } = await ready();
    const out = ok(await release(d));
    expect(out.email).toMatchObject({ requested: true, delivered: false, status: 'mail not configured', reason: 'mail not configured', attached: false, note: expect.stringMatching(/nothing was emailed/i) });
    expect(out.document.status).toBe('released');
    expect(mail.sent).toHaveLength(0);
    expect(await AuditLog.countDocuments({ tenantId: T.tenantId, action: 'hrms.document.email', entityId: d.id }).setOptions(X)).toBe(0);
  });

  it('the mail server takes the message but refuses the address, or fails: "not delivered", and the reason is stated', async () => {
    mail.configured = true;
    mail.reject = true;
    const { d } = await ready();
    const refused = ok(await release(d));
    expect(refused.email).toMatchObject({ requested: true, delivered: false, status: 'not delivered', attached: false, reason: 'the mail server refused the address' });
    expect(refused.document.status).toBe('released');
    expect(mail.sent).toHaveLength(1); // the server was asked; it did not take the address, and the answer did not say it was delivered
    mail.sent.length = 0;
    mail.reject = false;
    mail.fail = new Error('connect ECONNREFUSED 10.0.0.9:587');
    const { d: d2 } = await ready();
    const failed = ok(await release(d2));
    expect(failed.email).toMatchObject({ requested: true, delivered: false, status: 'not delivered', attached: false, reason: 'the mail could not be sent' });
    expect(JSON.stringify(failed.email)).not.toMatch(/ECONNREFUSED|10\.0\.0\.9/); // the mail system's own words are not handed to the screen
    expect(mail.sent).toHaveLength(0);
  });

  it('only a PDF is emailed: a picture scan is not, a PDF over the cap is not, and both are said plainly', async () => {
    mail.configured = true;
    const ana = await addMember(T.org, 'staff');
    const picture = ok(await upload(T.hr, { type: 'image/jpeg', name: 'scan.jpg', data: JPEG }), 201);
    const scan = ok(await api.post(`${V}/hrms/documents`).set(T.hr.auth).send({ userId: ana.id, type: 'personal_verification', title: 'Aadhaar scan', fileId: picture.id }), 201);
    const a = ok(await release(scan));
    expect(a.email).toMatchObject({ requested: true, delivered: false, status: 'not delivered', attached: false, reason: 'only PDF files are emailed' });
    const big = ok(await upload(T.hr, { name: 'big.pdf', data: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(6 * 1024 * 1024, 0x20)]) }), 201);
    const bigDoc = ok(await api.post(`${V}/hrms/documents`).set(T.hr.auth).send({ userId: ana.id, type: 'performance', title: 'Big review', fileId: big.id }), 201);
    const b = ok(await release(bigDoc));
    expect(b.email).toMatchObject({ requested: true, delivered: false, status: 'not delivered', attached: false, reason: 'the PDF cannot be emailed', note: expect.stringMatching(/larger than 5 MB/) });
    expect(mail.sent).toHaveLength(0);
  });

  it('the send is written down BEFORE the file leaves: if it cannot be, nothing is sent', async () => {
    mail.configured = true;
    const { d } = await ready();
    const real = AuditLog.create.bind(AuditLog);
    vi.spyOn(AuditLog, 'create').mockImplementation((doc, ...rest) => (doc?.action === 'hrms.document.email' ? Promise.reject(new Error('the audit store is down')) : real(doc, ...rest)));
    const out = ok(await release(d));
    expect(out.email).toMatchObject({ requested: true, delivered: false, status: 'not delivered', attached: false, reason: 'the send could not be recorded' });
    expect(mail.sent).toHaveLength(0);
    expect(out.document.status).toBe('released');
  });

  it('the audit entries and the access log name the employee by id and carry no address and no text of the mail', async () => {
    mail.configured = true;
    const { e, d } = await ready();
    ok(await release(d));
    const rows = (await emailAudits()).filter((a) => String(a.entityId) === d.id);
    expect(rows.map((a) => a.action).sort()).toEqual(['hrms.document.email', 'hrms.document.release']);
    const emailRow = rows.find((a) => a.action === 'hrms.document.email');
    expect(emailRow.summary).toBe(`Emailing version 1 of document ${d.id} as a PDF to employee ${e.id}`);
    for (const row of rows) {
      expect(row.summary).not.toContain(e.email);
      expect(row.summary).not.toContain('@');
    }
    const log = await DocumentAccessLog.find({ tenantId: T.tenantId, docId: d.id }).setOptions(X).lean();
    expect(JSON.stringify(log)).not.toContain(e.email);
    // Nobody but the employee is told: the only notices about the document go to the employee.
    const notes = await Notification.find({ tenantId: T.tenantId, type: 'hrms.document.ready' }).setOptions(X).lean();
    expect(notes.filter((x) => String(x.userId) === String(e.id))).toHaveLength(1);
    // The mail went to one address: the employee's.
    expect(mail.sent.flatMap((m) => m.to.map((x) => x.address))).toEqual([e.email]);
  });
});

// ======================================================================================================
// (d) Who is told that HR changed something: the people who work HR, never every connected employee
// ======================================================================================================

describe('the live refresh of HR-only changes', () => {
  const holders = () => [T.admin, T.hr, T.hr2, T.hrKeeper].map((u) => String(u.user?.id || u.id));
  const outsiders = () => [T.finance, T.keeper, T.payKeeper, T.ana, T.ben, T.cara].map((u) => String(u.id));
  /** Spies on both emitters; `told()` is who was sent a "changed" for HRMS pages, `wide()` the company-wide ones. */
  function watch() {
    const toTenant = vi.spyOn(socket, 'emitToTenant');
    const toUser = vi.spyOn(socket, 'emitToUser');
    return {
      wide: () => toTenant.mock.calls.filter(([, event, payload]) => event === 'changed' && payload?.entity === 'hrms'),
      calls: () => toUser.mock.calls.filter(([, event, payload]) => event === 'changed' && payload?.entity === 'hrms').map(([id]) => String(id)),
      told: () => new Set(toUser.mock.calls.filter(([, event, payload]) => event === 'changed' && payload?.entity === 'hrms').map(([id]) => String(id))),
    };
  }
  const onlyHr = (w) => {
    expect(w.wide()).toEqual([]);
    const told = w.told();
    for (const id of holders()) expect(told.has(id), `holder ${id}`).toBe(true);
    for (const id of outsiders()) expect(told.has(id), `outsider ${id}`).toBe(false);
  };
  afterEach(() => vi.restoreAllMocks());

  it('a letter made, approved, released and revoked tells HR only', async () => {
    const e = await addMember(T.org, 'staff');
    ok(await profile(T.hr, e.id, { employeeCode: 'LIVE-1' }));
    const w = watch();
    const d = ok(await generate(T.hr, { userId: e.id, type: 'nda' }), 201);
    ok(await api.post(`${V}/hrms/documents/${d.id}/approve`).set(T.hr2.auth));
    ok(await api.post(`${V}/hrms/documents/${d.id}/release`).set(T.hr2.auth).send({}));
    ok(await api.post(`${V}/hrms/documents/${d.id}/revoke`).set(T.hr2.auth).send({ reason: 'Wrong person' }));
    onlyHr(w);
    expect(w.told().has(e.id)).toBe(false); // the person the letter is about is told in the app (a notification), not by a page refresh
  });

  it('a scanned paper filed, given a new scan and renamed tells HR only', async () => {
    const e = await addMember(T.org, 'staff');
    const f1 = ok(await upload(T.hr), 201);
    const f2 = ok(await upload(T.hr), 201);
    const w = watch();
    const d = ok(await api.post(`${V}/hrms/documents`).set(T.hr.auth).send({ userId: e.id, type: 'other', title: 'A paper', fileId: f1.id }), 201);
    ok(await api.post(`${V}/hrms/documents/${d.id}/versions`).set(T.hr.auth).send({ fileId: f2.id }), 201);
    ok(await api.patch(`${V}/hrms/documents/${d.id}`).set(T.hr.auth).send({ title: 'A renamed paper' }));
    onlyHr(w);
  });

  it('templates, the letter settings and an employee’s HR details tell HR only', async () => {
    const e = await addMember(T.org, 'staff');
    const w = watch();
    ok(await profile(T.hr, e.id, { department: 'Stores' }));
    ok(await api.put(`${V}/hrms/letters/settings`).set(T.hr.auth).send({ signatoryName: 'Meena Iyer', signatoryTitle: 'Managing Director' }));
    const t = ok(await api.post(`${V}/hrms/templates`).set(T.hr.auth).send({ type: 'nda', name: 'Live template', subject: 'A subject', body: 'Dear {{employee_name}}, welcome to {{company_name}}.' }), 201);
    ok(await api.post(`${V}/hrms/templates/${t.id}/approve`).set(T.hr2.auth).send());
    onlyHr(w);
  });

  it('a company asset registered tells HR only', async () => {
    const w = watch();
    ok(await api.post(`${V}/hrms/assets`).set(T.hr.auth).send({ category: 'mobile', brand: 'Samsung', model: 'A34' }), 201);
    onlyHr(w);
  });

  it('the payslip run is ONE event to each HR person at its end, not one per file, and none to the company', async () => {
    const files = await EmployeeDocument.countDocuments({ tenantId: T.tenantId, type: 'payslip' }).setOptions(X);
    expect(files).toBe(0);
    const w = watch();
    const made = ok(await api.post(`${V}/hrms/payslips/generate`).set(T.hr.auth).send({ month: prevMonth }));
    expect(made.created).toBeGreaterThanOrEqual(2);
    onlyHr(w);
    const calls = w.calls();
    expect(calls).toHaveLength(holders().length); // one each, however many files were made
    expect(new Set(calls).size).toBe(calls.length);
    // Pressing it again changes nothing, and still says so once.
    const again = watch();
    const second = ok(await api.post(`${V}/hrms/payslips/generate`).set(T.hr.auth).send({ month: prevMonth }));
    expect(second).toMatchObject({ created: 0, unchanged: made.created });
    expect(again.wide()).toEqual([]);
  });

  it('what every employee reads is still told to everyone: a published news post', async () => {
    const w = watch();
    const post = ok(await api.post(`${V}/hrms/announcements`).set(T.hr.auth).send({ title: 'Diwali holiday', body: 'The office is closed on Friday.', category: 'holiday', publish: 'now' }), 201);
    expect(post.status).toBe('published');
    expect(w.wide().length).toBeGreaterThan(0);
  });
});

// (counters) the lock rows of the employee codes are HR's, whoever downloads
it('the code lock rows exist only as the short locks of HR: no pay screen leaves a number behind', async () => {
  const rows = await DocumentCounter.find({ tenantId: T.tenantId, type: 'lock:employee-code' }).setOptions(X).lean();
  expect(rows).toHaveLength(1);
  expect(rows[0].lockedUntil).toBeNull(); // released after every change
});
