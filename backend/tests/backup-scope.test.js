import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { backupRefusal } from '../src/modules/backup/service.js';
import { BackupLog } from '../src/modules/backup/model.js';
import { Service } from '../src/models/index.js';
import { MaterialIssue } from '../src/modules/serviceops/model.js';
import { modules } from '../src/modules/index.js';

useTestApp();
// A backup reads every table: on a busy machine one download takes longer than the default 30 seconds.
vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 });

/**
 * What a company backup holds, for each kind of person who may download one (settings.manage):
 *  (a) the whole company, even when the Super Admin has one branch open in the switcher; never for someone held to one branch;
 *  (b) a salary cut for missing material is blanked in the material issue and the ticket's history unless they may give advances;
 *  (c) every payroll and advance table only for the person who holds the matching permission (payroll.manage, advances.manage).
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const grant = async (o, who, ...perms) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(o.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(o.auth).send({ permissions: [...new Set([...base.effective, ...perms])] }));
};
const download = async (who, { branch, files = false } = {}) => {
  const req = api.get(`${V}/backup/download${files ? '?files=1' : ''}`).set(who.auth);
  if (branch) req.set('X-Branch', branch);
  const r = await req.buffer(true).parse(binary);
  if (r.status !== 200) return { status: r.status, body: r.body };
  return { status: 200, z: unzipSync(new Uint8Array(r.body)) };
};
const table = (z, name) => JSON.parse(strFromU8(z[`data/${name}.json`]));
/** A number as the backup writes it (exact extended JSON: {"$numberInt": "55500"}). */
const num = (v) => Number(v?.$numberInt ?? v?.$numberDouble ?? v?.$numberLong ?? v);
const text = (z) => Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])).join('\n');
const PAY_TABLES = ['hrprofiles', 'payslips', 'payrollruns', 'payadjustments'];
const X = { crossTenant: true };

const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const thisMonth = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 7);
const prevMonth = shiftMonth(thisMonth, -1);
const today = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);

describe('what a backup holds, by who downloads it', () => {
  let org, tenantId, heaven, gmedia, ana, keeper, advKeeper, payKeeper, finance, hr, branchHolder;

  beforeAll(async () => {
    org = await newOrg('Backup scope');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    heaven = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Heaven' })).body.data.id;
    gmedia = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'G Media' })).body.data.id;
    const lead = (name, branch) => {
      const r = api.post(`${V}/leads`).set(org.auth);
      if (branch) r.set('X-Branch', branch);
      return r.send({ firstName: name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
    };
    for (const [name, b] of [['Heaven lead', heaven], ['G lead', gmedia], ['Shared lead', null]]) expect((await lead(name, b)).status).toBe(201);

    ana = await addMember(org, 'staff', { title: 'Clerk' });
    keeper = await addMember(org, 'sales_executive'); // settings.manage and nothing else
    advKeeper = await addMember(org, 'sales_executive'); // settings.manage and "give salary advances"
    payKeeper = await addMember(org, 'sales_executive'); // settings.manage and payroll
    finance = await addMember(org, 'finance'); // payroll.manage and advances.manage
    hr = await addMember(org, 'hr');
    branchHolder = await addMember(org, 'branch_admin', { branchId: heaven });
    await grant(org, keeper, 'settings.manage');
    await grant(org, advKeeper, 'settings.manage', 'advances.manage');
    await grant(org, payKeeper, 'settings.manage', 'payroll.manage');
    await grant(org, finance, 'settings.manage');
    await grant(org, hr, 'settings.manage');
    await grant(org, branchHolder, 'settings.manage');

    // Pay: a salary profile with a bank account, a bonus, an advance, a finalised month and the notice that went out.
    ok(await api.put(`${V}/payroll/employees/${ana.id}`).set(org.auth).send({
      employeeCode: 'BKP-7', joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 23456, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' },
      bank: { accountName: 'Ana Plover', bankName: 'Plover Savings Bank', ifsc: 'PLOV0001234', accountNumber: '998877665544' },
    }));
    ok(await api.post(`${V}/payroll/adjustments`).set(org.auth).send({ userId: ana.id, month: prevMonth, kind: 'bonus', amount: 1000, reason: 'Backup bonus reason' }), 201);
    ok(await api.post(`${V}/advances`).set(org.auth).send({ userId: ana.id, amount: 777, givenOn: today, note: 'Backup advance note' }), 201);
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(org.auth));
    ok(await api.post(`${V}/payroll/runs/${prevMonth}/notify`).set(org.auth));

    // A salary cut for missing material, as the Issues page writes it (the issue, and the ticket's history).
    const cutBy = new mongoose.Types.ObjectId(ana.id);
    await MaterialIssue.collection.insertOne({
      tenantId, serviceId: new mongoose.Types.ObjectId(), ticketNo: 4242, lineId: new mongoose.Types.ObjectId(), name: 'Cable drum', qty: 3, receivedQty: 1, status: 'closed', outcome: 'deducted',
      deductions: [{ userId: cutBy, name: 'Ana Plover', amount: 55500, advanceId: new mongoose.Types.ObjectId() }],
      decisionNote: 'Closed after the count', closedAt: new Date(), deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
      history: [{ text: 'Marked done with 2 missing', byName: 'Tech', at: new Date() }, { text: 'Salary cut: Ana Plover Rs 555.00', byName: 'Manager', at: new Date() }],
    });
    await MaterialIssue.collection.insertOne({
      tenantId, serviceId: new mongoose.Types.ObjectId(), ticketNo: 4243, lineId: new mongoose.Types.ObjectId(), name: 'Tape', qty: 2, receivedQty: 1, status: 'closed', outcome: 'written_off',
      deductions: [], closedAt: new Date(), deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
      history: [{ text: 'Approved without a salary cut — worn out', byName: 'Manager', at: new Date() }],
    });
    await Service.collection.insertOne({
      tenantId, ticketNo: 4242, title: 'Cable job', status: 'Resolved', deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
      history: [{ from: 'Resolved', to: 'Resolved', byName: 'Manager', at: new Date(), note: 'Material issue closed: Cable drum × 2 missing — salary cut: Ana Plover Rs 555.00' }, { from: 'New', to: 'Resolved', byName: 'Tech', at: new Date(), note: 'Done on site' }],
    });
  }, 120000);

  // ------------------------------------------------------------------ (a) branches

  it('(a) the Super Admin gets the whole company even with one branch open in the switcher', async () => {
    const all = await download(org);
    const named = (z) => table(z, 'leads').map((l) => l.firstName).sort();
    expect(named(all.z)).toEqual(['G lead', 'Heaven lead', 'Shared lead']);
    const viewing = await download(org, { branch: heaven });
    expect(viewing.status).toBe(200);
    expect(named(viewing.z)).toEqual(['G lead', 'Heaven lead', 'Shared lead']);
  });

  it('(a) someone held to one branch is refused with a plain message, and nothing is recorded as downloaded', async () => {
    const before = await BackupLog.countDocuments({ tenantId }).setOptions(X);
    const refused = await download(branchHolder);
    expect(refused.status).toBe(403);
    expect(refused.body.toString()).toMatch(/every branch/);
    expect((await api.get(`${V}/backup/download?files=1`).set(branchHolder.auth)).status).toBe(403);
    expect(await BackupLog.countDocuments({ tenantId }).setOptions(X)).toBe(before);
    // The status says so up front, and is unchanged for everyone else.
    const status = ok(await api.get(`${V}/backup/status`).set(branchHolder.auth));
    expect(status).toMatchObject({ allowed: false, refusal: expect.stringMatching(/Ask your Super Admin/) });
    expect(ok(await api.get(`${V}/backup/status`).set(org.auth))).toMatchObject({ allowed: true, refusal: null });
    expect(backupRefusal({ branchLocked: false })).toBeNull();
    expect(backupRefusal({ branchLocked: true })).toMatchObject({ status: 403 });
  });

  // ------------------------------------------------------------------ (b) salary cuts in other tables

  it('(b) a salary cut written into a material issue and a ticket is blanked for someone who may not give advances', async () => {
    const z = (await download(keeper)).z;
    const issues = table(z, 'materialissues');
    const cut = issues.find((i) => i.name === 'Cable drum');
    expect(cut.deductions).toEqual([]);
    expect(cut.history.map((h) => h.text)).toEqual(['Marked done with 2 missing', 'Salary cut (who and how much: with payroll)']);
    // What is not a pay figure stays: the fact that it was closed with a cut, the name of the material, the quantities, the decision note.
    expect(cut).toMatchObject({ name: 'Cable drum', outcome: 'deducted', decisionNote: 'Closed after the count' });
    expect(num(cut.qty)).toBe(3);
    // A decision with no cut keeps its words.
    expect(issues.find((i) => i.name === 'Tape').history[0].text).toBe('Approved without a salary cut — worn out');
    const ticket = table(z, 'services').find((s) => s.title === 'Cable job');
    expect(ticket.history.map((h) => h.note)).toEqual(['Material issue closed: Cable drum × 2 missing — salary cut (who and how much: with payroll)', 'Done on site']);
    const all = text(z);
    for (const marker of ['Ana Plover', '55500', '555.00']) expect(all, marker).not.toContain(marker);
  });

  it('(b) and shown whole to someone who may give advances (Finance, HR, the Super Admin, and a holder of the advances permission)', async () => {
    for (const who of [finance, hr, org, advKeeper]) {
      const z = (await download(who)).z;
      const cut = table(z, 'materialissues').find((i) => i.name === 'Cable drum');
      expect(cut.deductions).toHaveLength(1);
      expect(cut.deductions[0].name).toBe('Ana Plover');
      expect(num(cut.deductions[0].amount)).toBe(55500);
      expect(cut.history.at(-1).text).toBe('Salary cut: Ana Plover Rs 555.00');
      expect(table(z, 'services').find((s) => s.title === 'Cable job').history[0].note).toMatch(/salary cut: Ana Plover Rs 555\.00$/);
    }
  });

  it('(b) the workbook of the backup carries the same blanked text as the tables', async () => {
    const z = (await download(keeper)).z;
    const book = unzipSync(z['backup.xlsx']);
    const sheets = Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])).join('\n');
    const strings = book['xl/sharedStrings.xml'] ? strFromU8(book['xl/sharedStrings.xml']) : '';
    expect(sheets + strings).not.toContain('Ana Plover');
    expect(sheets + strings).not.toContain('555.00');
  });

  // ------------------------------------------------------------------ (c) payroll and advances

  it('(c) settings.manage alone: no payroll table, no advance table, no pay notice, no pay trace', async () => {
    const z = (await download(keeper, { files: true })).z;
    for (const name of [...PAY_TABLES, 'advances']) expect(table(z, name), name).toEqual([]);
    const all = text(z);
    for (const marker of ['BKP-7', 'Plover Savings Bank', 'PLOV0001234', 'Backup advance note', 'Backup bonus reason']) expect(all, marker).not.toContain(marker);
    expect(table(z, 'notifications').filter((n) => /^(payroll|advance)\./.test(n.type))).toEqual([]);
    expect(table(z, 'auditlogs').filter((a) => /^(payroll|advances)\./.test(a.action) || ['HrProfile', 'PayrollRun', 'Payslip', 'Advance', 'PayAdjustment'].includes(a.entity))).toEqual([]);
    expect(strFromU8(z['README.txt'])).toMatch(/table by table/);
  });

  it('(c) the advances permission alone gets the advances and the notices and traces of advances, and none of payroll', async () => {
    const z = (await download(advKeeper)).z;
    expect(table(z, 'advances').length).toBeGreaterThan(0);
    expect(text(z)).toContain('Backup advance note');
    for (const name of PAY_TABLES) expect(table(z, name), name).toEqual([]);
    expect(text(z)).not.toContain('Plover Savings Bank');
    expect(text(z)).not.toContain('Backup bonus reason');
    const kinds = table(z, 'notifications').map((n) => n.type);
    expect(kinds.some((t) => /^advance\./.test(t))).toBe(true);
    expect(kinds.some((t) => /^payroll\./.test(t))).toBe(false);
    const actions = table(z, 'auditlogs').map((a) => a.action);
    expect(actions.some((a) => /^advances\./.test(a))).toBe(true);
    expect(actions.some((a) => /^payroll\./.test(a))).toBe(false);
  });

  it('(c) the payroll permission alone gets the payroll tables and none of the advances', async () => {
    const z = (await download(payKeeper)).z;
    for (const name of PAY_TABLES) expect(table(z, name).length, name).toBeGreaterThan(0);
    expect(text(z)).toContain('BKP-7');
    expect(text(z)).toContain('Plover Savings Bank');
    expect(text(z)).not.toContain('accountEnc');
    expect(text(z)).not.toContain('998877665544');
    expect(table(z, 'advances')).toEqual([]);
    expect(text(z)).not.toContain('Backup advance note');
    const kinds = table(z, 'notifications').map((n) => n.type);
    expect(kinds.some((t) => /^payroll\./.test(t))).toBe(true);
    expect(kinds.some((t) => /^advance\./.test(t))).toBe(false);
    const actions = table(z, 'auditlogs').map((a) => a.action);
    expect(actions.some((a) => /^payroll\./.test(a))).toBe(true);
    expect(actions.some((a) => /^advances\./.test(a))).toBe(false);
    // A salary cut is an advance: the payroll permission does not show it either.
    expect(table(z, 'materialissues').find((i) => i.name === 'Cable drum').deductions).toEqual([]);
  });

  it('(c) Finance, HR and the Super Admin hold both and get every pay table', async () => {
    for (const who of [finance, hr, org]) {
      const z = (await download(who)).z;
      for (const name of [...PAY_TABLES, 'advances']) expect(table(z, name).length, name).toBeGreaterThan(0);
      expect(text(z)).not.toContain('accountEnc');
      expect(table(z, 'notifications').some((n) => n.type === 'payroll.slip')).toBe(true);
    }
  });

  it('(c) the rules are declared by the modules that own the tables (a new module can add its own)', () => {
    const owners = (field) => modules.filter((m) => m[field]).map((m) => m.key);
    expect(owners('backupFilters')).toEqual(expect.arrayContaining(['hr', 'hrms']));
    expect(owners('backupRedactions')).toContain('serviceops');
  });
});
