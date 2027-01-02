import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { ipKeyGenerator } from 'express-rate-limit';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { User } from '../src/models/index.js';
import { HrProfile } from '../src/modules/hr/models.js';
import * as socket from '../src/realtime/socket.js';
import { signInLimits, signInLimiters, SIGN_IN_LIMITS, SLOW_DOWN, createSignInLimiters } from '../src/middleware/signInLimit.js';

// The mailer is the real one over nodemailer's JSON transport (the message as data) and its stream transport (the message
// as it would go on the wire): both are written out and kept here.
const mail = vi.hoisted(() => ({ configured: false, sent: [], raw: [] }));
vi.mock('../src/utils/mailer.js', async (orig) => {
  const real = await orig();
  const { default: nodemailer } = await import('nodemailer');
  const json = nodemailer.createTransport({ jsonTransport: true });
  const wire = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const transport = {
    sendMail: async (m) => {
      const info = await json.sendMail(m);
      mail.sent.push(JSON.parse(info.message));
      mail.raw.push((await wire.sendMail(m)).message.toString('utf8'));
      return { ...info, rejected: [] };
    },
  };
  const live = real.createMailer(transport);
  const none = real.createMailer(null);
  return { ...real, mailConfigured: () => mail.configured, sendMail: (m) => (mail.configured ? live : none).sendMail(m) };
});

useTestApp();

/**
 * The adversarial pass over the hardening of payroll, backup, mail attachments, live refresh and the sign-in limits
 * (docs/modules/hrms.md "Hardening: payroll, backup, mail attachments and live refresh", and its review). What the first
 * pass left open, proved by real requests: the form of an employee code is one rule for both routes that set one, the
 * whole assets area tells HR only, a release with the email box ticked mails once, the payslip files are not in the
 * backup of someone who is not HR, and the sign-in limits at the numbers of the app.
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
const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const thisMonth = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 7);
const prevMonth = shiftMonth(thisMonth, -1);

const pay = (who, id, body) => api.put(`${V}/payroll/employees/${id}`).set(who.auth).send(body);
const profile = (who, id, body) => api.patch(`${V}/hrms/employees/${id}/profile`).set(who.auth).send(body);
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const upload = (who, { purpose = 'hr.doc', type = 'application/pdf', name = 'paper.pdf', data = Buffer.from('%PDF-1.4 scan') } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const runId = Date.now().toString(36).toUpperCase();
let sn = 0;
const serial = () => `RV-${runId}-${(sn += 1)}`;

let T;
beforeAll(async () => {
  const org = await newOrg('HardenPayReview');
  await setOrgPlan(org, 'enterprise');
  T = { org, admin: org, tenantId: org.user.tenantId };
  T.hr = await addMember(org, 'hr');
  T.hr2 = await addMember(org, 'hr');
  T.finance = await addMember(org, 'finance');
  T.keeper = await addMember(org, 'sales_executive'); // settings.manage and nothing else
  await grant(org, T.keeper, 'settings.manage');
  T.payKeeper = await addMember(org, 'finance'); // settings + payroll.manage
  await grant(org, T.payKeeper, 'settings.manage');
  T.hrKeeper = await addMember(org, 'hr'); // settings + hrms.manage
  await grant(org, T.hrKeeper, 'settings.manage');
  T.ana = await addMember(org, 'staff', { title: 'Clerk' });
  T.ben = await addMember(org, 'staff', { title: 'Peon' });
  T.cara = await addMember(org, 'staff', { title: 'Driver' });
});

// ======================================================================================================
// An employee code has one FORM, whichever screen sets it (employee-code.js)
// ======================================================================================================

describe('an employee code has one form, whichever screen sets it', () => {
  const held = async (userId) => (await HrProfile.findOne({ tenantId: T.tenantId, userId }).setOptions(X).lean()) || {};
  // What the payroll screen took and the directory refused: a lookalike of an existing code (a zero-width space), a picture letter,
  // a letter the company's printed forms cannot show, a lead dash, markup, a line break, a null character, a slash-only path.
  const FORBIDDEN = ['FORM-1\u200b', 'FORM\u00a01', '😀-9', 'Ünï-1', '-lead', '<b>x</b>', 'A\nB', 'A\u0000B', 'A\tB', '%41', 'A;B', 'EMP#1'];

  it('the payroll screen refuses every code the directory refuses, with the same field error, and saves nothing of the request', async () => {
    ok(await pay(T.finance, T.ana.id, { employeeCode: 'FORM-1' }));
    for (const code of FORBIDDEN) {
      const viaPay = await pay(T.finance, T.ben.id, { employeeCode: code, dob: '1990-01-02' });
      const viaDirectory = await profile(T.hr, T.ben.id, { employeeCode: code });
      expect(viaDirectory.status, `directory ${JSON.stringify(code)}`).toBe(422);
      expect(viaPay.status, `payroll ${JSON.stringify(code)}`).toBe(422);
      expect(viaPay.body.error.code).toBe('VALIDATION_ERROR');
      expect(viaPay.body.error.details.fieldErrors.employeeCode, JSON.stringify(code)).toEqual(viaDirectory.body.error.details.fieldErrors.employeeCode);
    }
    const ben = await held(T.ben.id);
    expect(ben.employeeCode ?? null).toBeNull();
    expect(ben.dob ?? null).toBeNull(); // the date of birth of a refused request is not saved either
  });

  it('a lookalike cannot become a second holder of a code', async () => {
    const res = await pay(T.finance, T.ben.id, { employeeCode: 'FORM-1\u200b' });
    expect(res.status).toBe(422);
    const holders = await HrProfile.find({ tenantId: T.tenantId, employeeCode: /^FORM-1/i }).setOptions(X).lean();
    expect(holders.map((h) => String(h.userId))).toEqual([String(T.ana.id)]);
  });

  it('what both screens have always taken is still taken: letters, digits, spaces and . _ / -', async () => {
    let n = 0;
    for (const code of ['EMP 001', 'a/b-c.d_e', 'X', '7', 'Ab1 2.3_4/5-6', 'z'.repeat(30)]) {
      n += 1;
      const who = [T.ben, T.cara][n % 2];
      ok(await pay(T.finance, who.id, { employeeCode: code }));
      expect((await held(who.id)).employeeCode).toBe(code);
      ok(await profile(T.hr, who.id, { employeeCode: `${code.slice(0, 20)}-${n}` }));
    }
    expect((await pay(T.finance, T.ben.id, { employeeCode: 'z'.repeat(31) })).status).toBe(422);
  });

  it('only a CHANGED code is checked: a person whose older code has a form the rule refuses can still have their pay saved, and can keep the code', async () => {
    await HrProfile.updateOne({ tenantId: T.tenantId, userId: T.cara.id }, { $set: { employeeCode: 'Old#Code' } }).setOptions(X);
    ok(await pay(T.finance, T.cara.id, { salary: { mode: 'monthly', monthly: 20000 } }));
    ok(await pay(T.finance, T.cara.id, { employeeCode: 'Old#Code', salary: { mode: 'monthly', monthly: 21000 } })); // the screen sends the whole form back
    expect((await pay(T.finance, T.cara.id, { employeeCode: 'Other#Code' })).status).toBe(422);
    expect((await held(T.cara.id)).employeeCode).toBe('Old#Code');
    ok(await pay(T.finance, T.cara.id, { employeeCode: 'Cara-1' })); // and it moves to a code of the right form
  });
});

// ======================================================================================================
// Who holds a code is named only to someone who may see that person
// ======================================================================================================

describe('the name of the person who holds a code', () => {
  let north; let south; let held; let northEmp; let northOther; let southEmp; let noBranch;
  beforeAll(async () => {
    north = ok(await post(T.org, '/branches', { name: 'Code North' }), 201).id;
    south = ok(await post(T.org, '/branches', { name: 'Code South' }), 201).id;
    // A role that works like Admin staff (held to one branch) and runs payroll: its people are the branch's.
    const role = ok(await post(T.org, '/roles', { name: 'Branch accountant', worksLike: 'branch_admin', permissions: ['payroll.manage', 'team.view'] }), 201);
    const email = `accountant.${Date.now()}@example.com`;
    const made = ok(await post(T.org, '/users', { name: 'Branch Accountant', email, roleId: role.id, password: 'Passw0rd!', branchId: north }), 201);
    const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
    held = { id: made.user.id, auth: { Authorization: `Bearer ${login.accessToken}` } };
    northEmp = await addMember(T.org, 'staff', { branchId: north });
    northOther = await addMember(T.org, 'staff', { branchId: north });
    southEmp = await addMember(T.org, 'staff', { branchId: south });
    noBranch = await addMember(T.org, 'staff');
    ok(await pay(T.org, northOther.id, { employeeCode: 'NORTH-5' }));
    ok(await pay(T.org, southEmp.id, { employeeCode: 'SOUTH-77' }));
    ok(await pay(T.org, noBranch.id, { employeeCode: 'HEAD-1' }));
  });
  const nameOf = async (id) => (await User.findById(id).setOptions(X).lean()).name;

  it('someone held to one branch is told the holder is "another employee" when that person is of another branch: the clash, not the name', async () => {
    const clash = await pay(held, northEmp.id, { employeeCode: 'south-77' });
    expect(clash.status).toBe(409);
    expect(clash.body.error.message).toBe('The employee code south-77 is already used by another employee.');
    expect(clash.body.error.details).toEqual({ field: 'employeeCode' });
    expect(JSON.stringify(clash.body)).not.toContain(await nameOf(southEmp.id));
  });

  it('...and is told the name of a holder of their own branch, or of no branch, as before', async () => {
    const own = await pay(held, northEmp.id, { employeeCode: 'north-5' });
    expect(own.status).toBe(409);
    expect(own.body.error.message).toBe(`The employee code north-5 is already used by ${await nameOf(northOther.id)}.`);
    const shared = await pay(held, northEmp.id, { employeeCode: 'head-1' });
    expect(shared.status).toBe(409);
    expect(shared.body.error.message).toBe(`The employee code head-1 is already used by ${await nameOf(noBranch.id)}.`);
  });

  it('a person who sees every branch (payroll, HR, the Super Admin) is told the name whatever the branch', async () => {
    for (const who of [T.finance, T.admin]) {
      const clash = await pay(who, northEmp.id, { employeeCode: 'south-77' });
      expect(clash.status).toBe(409);
      expect(clash.body.error.message).toBe(`The employee code south-77 is already used by ${await nameOf(southEmp.id)}.`);
    }
    const viaDirectory = await profile(T.hr, northEmp.id, { employeeCode: 'south-77' });
    expect(viaDirectory.body.error.message).toBe(`The employee code south-77 is already used by ${await nameOf(southEmp.id)}.`);
  });
});

// ======================================================================================================
// Every change of the assets area tells HR's pages only
// ======================================================================================================

describe('every change in the assets area tells the HR pages only', () => {
  const holders = () => [T.admin.user.id, T.hr.id, T.hr2.id, T.hrKeeper.id].map(String);
  const outsiders = () => [T.finance, T.keeper, T.payKeeper, T.ana, T.ben, T.cara].map((u) => String(u.id));
  afterEach(() => vi.restoreAllMocks());

  /** Runs one step and says who was told that "hrms" changed. */
  async function step(label, run) {
    const toTenant = vi.spyOn(socket, 'emitToTenant');
    const toUser = vi.spyOn(socket, 'emitToUser');
    const out = await run();
    const wide = toTenant.mock.calls.filter(([, event, payload]) => event === 'changed' && payload?.entity === 'hrms');
    const told = new Set(toUser.mock.calls.filter(([, event, payload]) => event === 'changed' && payload?.entity === 'hrms').map(([id]) => String(id)));
    toTenant.mockRestore();
    toUser.mockRestore();
    expect(wide, `${label}: the whole company was told`).toEqual([]);
    for (const id of holders()) expect(told.has(id), `${label}: HR person ${id} not told`).toBe(true);
    for (const id of outsiders()) expect(told.has(id), `${label}: outsider ${id} told`).toBe(false);
    return out;
  }

  it('register, edit, status, assign, handover form, acknowledge, return, reject, approve, repair, audit, settings and photos', async () => {
    const a = await step('register', async () => ok(await post(T.hr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: serial() }), 201));
    await step('edit', async () => ok(await api.patch(`${V}/hrms/assets/${a.id}`).set(T.hr.auth).send({ notes: 'Second floor' })));
    const photo = ok(await upload(T.hr, { purpose: 'hr.asset', type: 'image/png', name: 'pic.png', data: PNG }), 201);
    await step('add a photo', async () => ok(await post(T.hr, `/hrms/assets/${a.id}/photos`, { fileIds: [photo.id] }), 201));
    await step('remove a photo', async () => ok(await api.delete(`${V}/hrms/assets/${a.id}/photos/${photo.id}`).set(T.hr.auth)));
    await step('quarantine', async () => ok(await post(T.hr, `/hrms/assets/${a.id}/status`, { to: 'quarantine', note: 'Waiting for a check' })));
    await step('back to available', async () => ok(await post(T.hr, `/hrms/assets/${a.id}/status`, { to: 'available', note: 'Checked' })));
    const loan = await step('assign', async () => ok(await post(T.hr, `/hrms/assets/${a.id}/assign`, { userId: T.ana.id }), 201));
    await step('handover form', async () => ok(await post(T.hr, `/hrms/assets/assignments/${loan.id}/handover`), 201));
    await step('acknowledge', async () => ok(await post(T.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'handover', note: 'Signed on paper' })));
    const back = { conditionIn: 'good', serialSeen: a.serial, outcome: 'available' };
    await step('record a return', async () => ok(await post(T.hr, `/hrms/assets/assignments/${loan.id}/return`, back), 201));
    await step('reject the return', async () => ok(await post(T.hr2, `/hrms/assets/assignments/${loan.id}/reject-return`, { reason: 'The charger was not checked' })));
    await step('record it again', async () => ok(await post(T.hr, `/hrms/assets/assignments/${loan.id}/return`, back), 201));
    await step('approve the return', async () => ok(await post(T.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`, {})));
    const repair = await step('raise a repair', async () => ok(await post(T.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'The hinge is loose' }), 201));
    await step('start the repair', async () => ok(await post(T.hr, `/hrms/assets/repairs/${repair.id}/start`, { provider: 'Repair shop' })));
    await step('complete the repair', async () => ok(await post(T.hr, `/hrms/assets/repairs/${repair.id}/complete`, { conditionAfter: 'good' })));
    const again = ok(await post(T.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'It is fine after all' }), 201);
    await step('cancel a repair', async () => ok(await post(T.hr, `/hrms/assets/repairs/${again.id}/cancel`, { reason: 'It works after a clean' })));
    const audit = await step('open an audit', async () => ok(await post(T.hr, '/hrms/assets/audits', { scope: 'all' }), 201));
    await step('mark the audit', async () => ok(await api.put(`${V}/hrms/assets/audits/${audit.id}/lines`).set(T.hr.auth).send({ marks: [{ assetId: a.id, result: 'found' }] })));
    await step('close the audit', async () => ok(await post(T.hr, `/hrms/assets/audits/${audit.id}/close`, {})));
    await step('the asset settings', async () => ok(await api.put(`${V}/hrms/assets/settings`).set(T.hr.auth).send({ salvagePercent: 7 })));
  });
});

// ======================================================================================================
// A release with the email box ticked mails once
// ======================================================================================================

describe('a release that asks for the email', () => {
  afterEach(() => { mail.configured = false; mail.sent.length = 0; mail.raw.length = 0; });

  it('two releases of one document at the same moment: one wins, the other is told it is done, and ONE mail goes', async () => {
    mail.configured = true;
    const e = await addMember(T.org, 'staff');
    const file = ok(await upload(T.hr), 201);
    const doc = ok(await post(T.hr, '/hrms/documents', { userId: e.id, type: 'other', title: 'A scanned paper', fileId: file.id }), 201);
    const res = await Promise.all([
      post(T.hr2, `/hrms/documents/${doc.id}/release`, { emailEmployee: true }),
      post(T.admin, `/hrms/documents/${doc.id}/release`, { emailEmployee: true }),
      post(T.hr2, `/hrms/documents/${doc.id}/release`, { emailEmployee: true }),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to.map((x) => x.address)).toEqual([e.email]);
  });

  it('a title with a line break in it does not start a header of the message', async () => {
    mail.configured = true;
    const e = await addMember(T.org, 'staff');
    const file = ok(await upload(T.hr), 201);
    const doc = ok(await post(T.hr, '/hrms/documents', { userId: e.id, type: 'other', title: 'Paper\r\nBcc: evil@example.com', fileId: file.id }), 201);
    ok(await post(T.hr2, `/hrms/documents/${doc.id}/release`, { emailEmployee: true }));
    expect(mail.raw).toHaveLength(1);
    // The message as it goes on the wire: its header block (up to the first empty line) has no Bcc, and the subject is one line.
    const head = mail.raw[0].split(/\r?\n\r?\n/)[0];
    expect(head).not.toMatch(/^bcc:/im);
    expect(head.match(/^subject:/gim)).toHaveLength(1);
    expect(head).toMatch(/^Subject: A document is ready with HR: Paper Bcc: evil@example\.com\s*$/m);
    expect(head.match(/^to:/gim)).toHaveLength(1);
    expect(head).toContain(e.email);
    expect(head).not.toContain('evil@example.com\r\nTo');
  });
});

// ======================================================================================================
// The payslip files are not in the backup of someone who is not HR
// ======================================================================================================

describe('a backup with files', () => {
  it('holds the payslip PDFs for HR only: not for someone who manages the settings, and not for payroll either', async () => {
    const { org, ana, ben } = T;
    ok(await pay(org, ana.id, { employeeCode: 'BKP-1', joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 23456, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' } }));
    ok(await pay(org, ben.id, { employeeCode: 'BKP-2', joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 19000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' } }));
    ok(await post(org, `/payroll/runs/${prevMonth}/finalise`));
    const made = ok(await post(T.hr, '/hrms/payslips/generate', { month: prevMonth }));
    expect(made.created).toBeGreaterThanOrEqual(2);
    const pdfs = (z) => Object.keys(z).filter((k) => k.startsWith('files/') && /payslip-/.test(k));
    expect(pdfs(await downloadBackup(T.keeper, true))).toEqual([]);
    expect(pdfs(await downloadBackup(T.payKeeper, true))).toEqual([]);
    expect(pdfs(await downloadBackup(T.hrKeeper, true)).length).toBeGreaterThanOrEqual(2);
    expect(pdfs(await downloadBackup(T.admin, true)).length).toBeGreaterThanOrEqual(2);
  });
});

// ======================================================================================================
// The sign-in limits at the numbers of the app
// ======================================================================================================

describe('the sign-in limits at the numbers of the app', () => {
  const restore = { ...signInLimits };
  const addressKeys = ['::ffff:127.0.0.1', '127.0.0.1', '::1'].map((ip) => ipKeyGenerator(ip));
  afterEach(() => {
    Object.assign(signInLimits, restore);
    for (const k of addressKeys) signInLimiters.byAddress.resetKey(k);
  });
  const login = (email, password, headers = {}) => api.post(`${V}/auth/login`).set(headers).send({ email, password });
  const tally = (list) => list.reduce((c, r) => ({ ...c, [r.status]: (c[r.status] || 0) + 1 }), {});

  it('the limiters built from the app’s own numbers stop the 11th failure of an email from one address and the 31st of an address', async () => {
    expect(SIGN_IN_LIMITS).toEqual({ address: 30, pair: 10, ceiling: 100 });
    const { byPair, byAddress } = createSignInLimiters({ ...SIGN_IN_LIMITS, ...SLOW_DOWN });
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.post('/login', byPair, byAddress, (_req, res) => res.status(401).json({ error: { code: 'UNAUTHORIZED' } }));
    const http = request(app);
    const fail = (email, ip = '203.0.113.5') => http.post('/login').set('X-Forwarded-For', ip).send({ email, password: 'x' });
    for (let i = 0; i < 10; i += 1) expect((await fail('one@example.com')).status, `failure ${i + 1} of one email`).toBe(401);
    expect((await fail('one@example.com')).status).toBe(429);
    for (let i = 0; i < 20; i += 1) expect((await fail(`other${i}@example.com`)).status, `failure ${i + 11} of one address`).toBe(401);
    expect((await fail('another@example.com')).status).toBe(429);
    expect((await fail('another@example.com', '198.51.100.9')).status).toBe(401); // another address is another count
  });

  it('through the real route with the app’s numbers on: ten wrong passwords for an email with no account, and the eleventh is turned away', async () => {
    Object.assign(signInLimits, SIGN_IN_LIMITS);
    // The fifth wrong password locks that email for this address, as it does for an email with an account (the answer never tells which it is); the limit follows at the eleventh.
    for (let i = 0; i < 10; i += 1) expect((await login('ghost@example.com', 'wrong-pass1')).status, `attempt ${i + 1}`).toBe(i < 5 ? 401 : 423);
    const blocked = await login('ghost@example.com', 'wrong-pass1');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect((await login('ghost2@example.com', 'wrong-pass1')).status).toBe(401); // a colleague's mistake is not held against anyone else
  });

  it('guesses that all arrive at the same moment are counted when they arrive: no more than the limit get an answer from the password check', async () => {
    const org = await newOrg('SignInBurst');
    signInLimits.pair = 4;
    const burst = await Promise.all(Array.from({ length: 16 }, () => login(org.email, 'wrong-pass1')));
    const c = tally(burst);
    expect(c[429]).toBe(12);
    expect(Object.entries(c).filter(([s]) => s !== '429').reduce((n, [, k]) => n + k, 0)).toBe(4);
    // ...and the right password, at once, is turned away too (the email's allowance is used).
    expect((await login(org.email, 'Passw0rd!')).status).toBe(429);
  });
});
