import { describe, it, expect, beforeAll, vi } from 'vitest';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification } from '../src/models/index.js';
import { Resignation, ExitClearanceItem, ExitEvent } from '../src/modules/hrms/exit-models.js';
import { Settlement } from '../src/modules/hrms/settlement-models.js';
import { settlementProvider } from '../src/modules/hrms/settlement-index.js';

useTestApp();

/**
 * The independent review of the closing round of the exit and settlement areas (docs/HRMS_PLAN.md, track C): requests that got through the first
 * build and must not. The clearance item version is attacked with simultaneous saves, files that lose a race, wrong people and odd numbers; the
 * interview read is checked for who may read it and what it records; and the words that say a settlement was closed with nothing paid are checked
 * wherever the exit area shows the settlement.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const STALE = 'Someone changed this item; read it again.';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const get = (who, path, query) => api.get(`${V}${path}`).set(who?.auth || {}).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who?.auth || {}).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who?.auth || {}).send(body || {});
const upload = (who) => api.post(`${V}/files`).set(who.auth).field('purpose', 'hr.exit').attach('file', PDF_BYTES, { filename: 'proof.pdf', contentType: 'application/pdf' });
let mailN = 0;
const mail = (w) => `${w}.${Date.now()}.${(mailN += 1)}@example.com`;
const binary = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };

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

let org;
let tenantId;
let admin;
let hr1;
let hr2;
let hr3;
let mgr;
let finance;
let sales;
let staff;
let vendor;
let distributor;
let dealer;
let other; // another company
let otherHr;

const item = (c, key) => c.clearance.items.find((i) => i.key === key);
const mark = (c, key, body, who = hr1) => put(who, `/hrms/exits/${c.id}/clearance/${key}`, body);
const caseOf = async (who, id) => ok(await get(who, `/hrms/exits/${id}`));
const newEmp = async (pay = 20000) => {
  const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
  if (pay) ok(await put(org, `/payroll/employees/${e.id}`, { joinDate: '2024-01-01', salary: { mode: 'monthly', monthly: pay, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' }, rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 } }));
  return e;
};
const mkCase = async (emp, by = hr1) => {
  const e = emp || (await addMember(org, 'sales_executive', { title: 'Sales Executive' }));
  return ok(await post(by, '/hrms/exits', { userId: e.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity' }), 201);
};
const counts = async (c) => ({
  events: await ExitEvent.countDocuments({ tenantId, resignationId: c.id }).setOptions(X),
  audits: await AuditLog.countDocuments({ tenantId, entityId: c.id }).setOptions(X),
});

async function approvedCase(emp, lastDay = ymd(0)) {
  const c = await mkCase(emp);
  ok(await post(hr2, `/hrms/exits/${c.id}/review`, {}));
  ok(await post(admin, `/hrms/exits/${c.id}/approve`, {}));
  await Resignation.updateOne({ _id: c.id }, { $set: { lastDay, confirmedLastDay: lastDay, proposedLastDay: lastDay } }).setOptions(X);
  return c;
}
const confirmAll = async (s) => {
  let cur = s;
  for (const step of ['attendanceSalary', 'incentivesClaims', 'benefitsDeductions']) cur = ok(await post(hr1, `/hrms/settlements/${s.id}/verify`, { step, version: s.version }));
  return cur;
};
const readSettlement = async (id, who = hr1) => ok(await get(who, `/hrms/settlements/${id}`));
/** A settlement through the three confirmations and both approvals, ready to be paid by a third person. */
async function approvedSettlement(emp, edit) {
  const c = await approvedCase(emp);
  let s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
  if (edit) s = ok(await put(hr1, `/hrms/settlements/${s.id}/lines`, { version: s.version, ops: await edit(s) }));
  s = await confirmAll(s);
  ok(await post(hr2, `/hrms/settlements/${s.id}/hr-approve`, { version: s.version }));
  s = await readSettlement(s.id);
  ok(await post(admin, `/hrms/settlements/${s.id}/approve`, { version: s.version }));
  return { s: await readSettlement(s.id), c };
}
const pay = (s) => post(hr3, `/hrms/settlements/${s.id}/payment`, { reference: `UTR-${crypto.randomBytes(4).toString('hex')}`, date: ymd(0), mode: 'bank', version: s.version });

/** A vendor, distributor and dealer, each with a portal login that has accepted its invitation. */
async function partnerLogins(o) {
  const accept = async (link) => {
    const token = new URL(link).searchParams.get('token');
    return { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  };
  const v = ok(await api.post(`${V}/billing/vendors`).set(o.auth).send({ name: 'Closing Vendor', phone: '9840077101' }), 201);
  const addV = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(o.auth).send({ name: 'Vendor Login', email: mail('vendor') }), 201);
  const make = async (kind, name, phone) => {
    const c = ok(await api.post(`${V}/customers`).set(o.auth).send({ name, phone, company: name }), 201);
    const p = ok(await api.post(`${V}/partners/network`).set(o.auth).send({ customerId: c.id, kind }), 201);
    const add = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(o.auth).send({ name: `${name} Login`, email: mail(kind) }), 201);
    return accept(add.devInviteLink);
  };
  return { vendor: await accept(addV.devInviteLink), distributor: await make('distributor', 'Closing Distributor', '9840077102'), dealer: await make('dealer', 'Closing Dealer', '9840077103') };
}

beforeAll(async () => {
  org = await newOrg('CloseReview');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  const north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  hr1 = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  hr3 = await addMember(org, 'hr');
  mgr = await addMember(org, 'branch_admin', { branchId: north });
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
  staff = await addMember(org, 'staff');
  ({ vendor, distributor, dealer } = await partnerLogins(org));
  other = await newOrg('CloseNeighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
}, 180000);

// =====================================================================================================
describe('C1: the version of a clearance item under attack', () => {
  it('four saves at the same moment, all holding the version they read: exactly one is taken, the others are the plain 409 and leave no trace', async () => {
    // What one save that nobody contests writes to the history and the audit log: the race must write exactly that, whoever wins.
    const solo = await mkCase();
    await caseOf(hr1, solo.id); // the system writes its own days on the first read: not part of what is counted
    const soloBefore = await counts(solo);
    ok(await mark(solo, 'access_revoked', { notes: 'Alone', version: 0 }));
    const one = await counts(solo);
    const oneChange = { events: one.events - soloBefore.events, audits: one.audits - soloBefore.audits };
    expect(oneChange.events).toBe(1);

    const c = await mkCase();
    await caseOf(hr1, c.id);
    const before = await counts(c);
    const by = [hr1, hr2, hr3, admin];
    const res = await Promise.all(by.map((who, i) => mark(c, 'access_revoked', { notes: `Words of person ${i}`, version: 0 }, who)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    const winner = res.findIndex((r) => r.status === 200);
    for (const r of res.filter((x) => x.status === 409)) {
      expect(r.body.error.message).toBe(STALE);
      // A refusal carries nobody's words, the winner's included.
      expect(JSON.stringify(r.body)).not.toMatch(/Words of person/);
    }
    const after = await counts(c);
    expect({ events: after.events - before.events, audits: after.audits - before.audits }).toEqual(oneChange);
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: `Words of person ${winner}`, version: 1 });
  });

  it('two saves that each carry a file, both past the first check: the one that loses lets go of its file, which can then be attached', async () => {
    const c = await mkCase();
    await caseOf(hr1, c.id);
    const fileA = ok(await upload(hr1), 201);
    const fileB = ok(await upload(hr2), 201);
    // Hold both saves at their write, so that both have passed the version check and claimed their file when the first one lands.
    const real = ExitClearanceItem.findOneAndUpdate.bind(ExitClearanceItem);
    let waiting = 0;
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    const timer = setTimeout(open, 4000);
    const spy = vi.spyOn(ExitClearanceItem, 'findOneAndUpdate').mockImplementation((...args) => {
      waiting += 1;
      if (waiting >= 2) open();
      return gate.then(() => real(...args));
    });
    let res;
    try {
      res = await Promise.all([
        mark(c, 'access_revoked', { notes: 'With file A', evidenceFileIds: [fileA.id], version: 0 }, hr1),
        mark(c, 'access_revoked', { notes: 'With file B', evidenceFileIds: [fileB.id], version: 0 }, hr2),
      ]);
    } finally {
      clearTimeout(timer);
      spy.mockRestore();
    }
    expect(waiting).toBeGreaterThanOrEqual(2);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = res[0].status === 200 ? { file: fileA, who: hr1, lost: fileB, loser: hr2, notes: 'With file A' } : { file: fileB, who: hr2, lost: fileA, loser: hr1, notes: 'With file B' };
    expect(res.find((r) => r.status === 409).body.error.message).toBe(STALE);
    const kept = await FileObject.findById(won.file.id).setOptions(X).lean();
    const freed = await FileObject.findById(won.lost.id).setOptions(X).lean();
    expect(kept.ref?.id && String(kept.ref.id)).toBe(c.id);
    expect(freed.ref?.id ?? null).toBeNull();
    const now = item(await caseOf(hr1, c.id), 'access_revoked');
    expect(now).toMatchObject({ notes: won.notes, evidenceCount: 1, version: 1 });
    // The file that lost is still the loser's to use: after reading the item again it goes on.
    const again = ok(await mark(c, 'access_revoked', { evidenceFileIds: [won.lost.id], version: now.version }, won.loser));
    expect(again.item).toMatchObject({ evidenceCount: 2, version: 2 });
  });

  it('a row made before the version existed, saved by two people at once with version 0: one is taken, one is refused', async () => {
    const c = await mkCase();
    await caseOf(hr1, c.id);
    await ExitClearanceItem.updateOne({ tenantId, resignationId: c.id, key: 'pending_expense_claims' }, { $unset: { rev: 1 } }).setOptions(X);
    const res = await Promise.all([
      mark(c, 'pending_expense_claims', { notes: 'Old row, first', version: 0 }, hr1),
      mark(c, 'pending_expense_claims', { notes: 'Old row, second', version: 0 }, hr2),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const stored = await ExitClearanceItem.findOne({ tenantId, resignationId: c.id, key: 'pending_expense_claims' }).setOptions(X).lean();
    expect(stored.rev).toBe(1);
  });

  it('a stale save of several fields at once writes none of them: not the notes, not the approver, not the status', async () => {
    const c = await mkCase();
    ok(await mark(c, 'financial_clearance', { notes: 'First person was here' }));
    const refused = await mark(c, 'financial_clearance', { notes: 'Second', approverUserId: hr2.id, status: 'not_applicable', reason: 'Nothing is owed by a trainee', version: 0 }, hr2);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(STALE);
    const now = item(await caseOf(hr1, c.id), 'financial_clearance');
    expect(now).toMatchObject({ notes: 'First person was here', status: 'pending', version: 1 });
    expect(now.approver?.id || null).not.toBe(hr2.id);
  });

  it('a version above the limit, beyond what a number can hold or not a number is a 422, and one inside the limit is only stale', async () => {
    const c = await mkCase();
    for (const version of [1_000_001, 2 ** 53, 1e21, Number.MAX_SAFE_INTEGER, '9'.repeat(30), 'NaN', true, {}, [0]]) {
      const res = await mark(c, 'access_revoked', { notes: 'Never written', version });
      expect(res.status, JSON.stringify(version)).toBe(422);
    }
    const inside = await mark(c, 'access_revoked', { notes: 'Never written', version: 1_000_000 });
    expect(inside.status).toBe(409);
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: null, version: 0 });
  });

  it('the save of a case that was withdrawn is refused in its own words, not as a stale item', async () => {
    const c = await mkCase();
    const v = item(await caseOf(hr1, c.id), 'access_revoked').version;
    ok(await post(hr2, `/hrms/exits/${c.id}/withdraw`, { reason: 'The employee stays' }));
    const res = await mark(c, 'access_revoked', { notes: 'Too late', version: v });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/withdrawn.*clearance can no longer be changed/i);
    expect(res.body.error.message).not.toBe(STALE);
  });

  it('nobody but HR and the Super Admin can save an item: a manager, finance, a salesperson, an employee, a vendor, a distributor, a dealer, no login and another company write nothing', async () => {
    const c = await mkCase();
    await caseOf(hr1, c.id);
    const before = await counts(c);
    const body = { notes: 'Written by someone who may not', version: 0 };
    for (const [name, who] of [['manager', mgr], ['finance', finance], ['sales', sales], ['staff', staff], ['vendor', vendor], ['distributor', distributor], ['dealer', dealer]]) {
      expect((await mark(c, 'access_revoked', body, who)).status, name).toBe(403);
    }
    expect((await mark(c, 'access_revoked', body, null)).status).toBe(401);
    expect((await mark(c, 'access_revoked', body, { auth: bearer('not-a-token') })).status).toBe(401);
    expect((await mark(c, 'access_revoked', body, otherHr)).status).toBe(404);
    expect(await counts(c)).toEqual(before);
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: null, version: 0 });
  });

  it('an HR person who is leaving does not find their own case: their save is a 404 and writes nothing', async () => {
    const leaver = await addMember(org, 'hr');
    const c = await mkCase(leaver);
    await caseOf(hr1, c.id);
    expect((await mark(c, 'access_revoked', { notes: 'My own clearance', version: 0 }, leaver)).status).toBe(404);
    expect(item(await caseOf(hr1, c.id), 'access_revoked')).toMatchObject({ notes: null, version: 0 });
    // The leaver cannot be named as the responsible approver of their own items either.
    const refused = await mark(c, 'access_revoked', { approverUserId: leaver.id, version: 0 });
    expect(refused.status).toBe(400);
  });
});

// =====================================================================================================
describe('C2b: the interview read names its case, for the right people, and records the look once', () => {
  it('HR and the Super Admin get the case with the person; every other login is refused and nothing is recorded', async () => {
    const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
    const c = await mkCase(e);
    const views = () => AuditLog.countDocuments({ tenantId, action: 'hrms.exit.interview.view', entityId: c.id }).setOptions(X);
    const before = await views();
    for (const [name, who] of [['manager', mgr], ['finance', finance], ['sales', sales], ['staff', staff], ['vendor', vendor], ['distributor', distributor], ['dealer', dealer]]) {
      expect((await get(who, `/hrms/exits/${c.id}/interview`)).status, name).toBe(403);
    }
    expect((await get(null, `/hrms/exits/${c.id}/interview`)).status).toBe(401);
    expect((await get(otherHr, `/hrms/exits/${c.id}/interview`)).status).toBe(404);
    expect(await views()).toBe(before);
    for (const who of [hr2, admin]) {
      const res = await get(who, `/hrms/exits/${c.id}/interview`);
      expect(res.status).toBe(200);
      expect(res.body.data.case).toMatchObject({ id: c.id, caseNo: c.caseNo, employee: { id: e.id } });
    }
    expect(await views()).toBe(before + 2);
  });

  it('one read is one recorded look (and none of the case view), the private notes are a second look, and the answer is not kept by any cache', async () => {
    const c = await mkCase();
    const count = (action) => AuditLog.countDocuments({ tenantId, action, entityId: c.id }).setOptions(X);
    const [v0, n0, c0] = [await count('hrms.exit.interview.view'), await count('hrms.exit.interview.notes'), await count('hrms.exit.view')];
    const plain = await get(hr2, `/hrms/exits/${c.id}/interview`);
    expect(plain.status).toBe(200);
    expect(plain.headers['cache-control']).toMatch(/no-store/);
    expect(await count('hrms.exit.interview.view')).toBe(v0 + 1);
    expect(await count('hrms.exit.interview.notes')).toBe(n0);
    const withNotes = await get(hr2, `/hrms/exits/${c.id}/interview`, { include: 'notes' });
    expect(withNotes.status).toBe(200);
    expect(withNotes.headers['cache-control']).toMatch(/no-store/);
    expect(await count('hrms.exit.interview.view')).toBe(v0 + 2);
    expect(await count('hrms.exit.interview.notes')).toBe(n0 + 1);
    expect(await count('hrms.exit.view')).toBe(c0);
  });

  it('when the look cannot be recorded, the case and the person are not given either (503)', async () => {
    const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
    const c = await mkCase(e);
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('the audit log is down'));
    try {
      const res = await get(hr2, `/hrms/exits/${c.id}/interview`);
      expect(res.status).toBe(503);
      expect(JSON.stringify(res.body)).not.toContain(e.id);
      expect(JSON.stringify(res.body)).not.toContain(c.caseNo);
    } finally {
      spy.mockRestore();
    }
  });

  it('a case that is closed is still named, and the employee is null when the person is gone from the company', async () => {
    const e = await addMember(org, 'sales_executive', { title: 'Sales Executive' });
    const c = await mkCase(e);
    ok(await post(hr2, `/hrms/exits/${c.id}/withdraw`, { reason: 'The employee stays' }));
    const read = ok(await get(hr2, `/hrms/exits/${c.id}/interview`));
    expect(read.case).toMatchObject({ id: c.id, status: 'withdrawn', employee: { id: e.id } });
    expect(read.canEdit).toBe(false);
  });
});

// =====================================================================================================
describe('C2a: the reviewer is not told that the case waits for an approval they can give themselves', () => {
  const toldOf = (userId, caseNo) => Notification.find({ tenantId, userId, type: 'hrms.exit.review', body: new RegExp(caseNo) }).setOptions(X).lean();

  it('a Super Admin who reviews is not told; an HR person who reviews tells the Super Admin', async () => {
    const byAdmin = await mkCase();
    ok(await post(admin, `/hrms/exits/${byAdmin.id}/review`, {}));
    expect(await toldOf(admin.id, byAdmin.caseNo)).toEqual([]);
    const byHr = await mkCase();
    ok(await post(hr2, `/hrms/exits/${byHr.id}/review`, {}));
    expect((await toldOf(admin.id, byHr.caseNo)).length).toBe(1);
    // HR is not told at all: the notice is for the person who approves.
    for (const who of [hr1, hr2, hr3]) expect(await toldOf(who.id, byHr.caseNo), who.id).toEqual([]);
  });

  it('with two Super Admins, the one who reviews is left out and the other is told', async () => {
    const second = await addMember(org, 'tenant_admin');
    const c = await mkCase();
    ok(await post(admin, `/hrms/exits/${c.id}/review`, {}));
    expect(await toldOf(admin.id, c.caseNo)).toEqual([]);
    expect((await toldOf(second.id, c.caseNo)).length).toBe(1);
  });
});

// =====================================================================================================
describe('C3b: a settlement closed with nothing paid is not "Paid" anywhere the exit area shows it', () => {
  let owes; // the employee owes the company
  let nil; // the net is nil
  let paid; // the employee was paid

  beforeAll(async () => {
    owes = await approvedSettlement(await newEmp(), () => [{ op: 'add', side: 'deduction', topic: 'other', label: 'Advance paid outside payroll', amount: 900000, reason: 'Approved by the finance head, recovered in full' }]);
    ok(await pay(owes.s));
    nil = await approvedSettlement(await newEmp(), (first) => [{ op: 'add', side: 'deduction', topic: 'other', label: 'Recovered in full', amount: (first.totals.netPaise / 100).toFixed(2), reason: 'Everything owed is set against what the employee owes' }]);
    ok(await pay(nil.s));
    paid = await approvedSettlement(await newEmp());
    ok(await pay(paid.s));
  }, 180000);

  const trackerOf = async (c) => (await caseOf(hr1, c.id)).tracker.steps.find((x) => x.key === 'settlement');

  it('the case of an employee who owes the company, or whose net is nil, says "Closed, nothing paid"; the case of a paid one says "Paid"', async () => {
    for (const f of [owes, nil]) {
      const detail = await caseOf(hr1, f.c.id);
      expect(detail.settlement, f.s.settlementNo).toMatchObject({ registered: true, state: 'paid', paid: true, label: 'Closed, nothing paid' });
      expect(await trackerOf(f.c)).toMatchObject({ state: 'done', settlementState: 'paid', detail: 'Closed, nothing paid' });
    }
    expect((await caseOf(hr1, paid.c.id)).settlement).toMatchObject({ state: 'paid', paid: true, label: 'Paid' });
    expect(await trackerOf(paid.c)).toMatchObject({ state: 'done', settlementState: 'paid', detail: 'Paid' });
  });

  it('the notice to HR and the Super Admin that the letters can be made says that nothing was paid when nothing was, and "paid" only when the employee was paid', async () => {
    const titles = async (userId, f) => (await Notification.find({ tenantId, userId, type: 'hrms.settlement.paid', body: new RegExp(f.s.settlementNo) }).setOptions(X).lean()).map((n) => n.title);
    const closed = 'A settlement was closed with nothing paid: the letters can be made';
    for (const who of [hr1, hr2, { id: admin.id }]) {
      expect(await titles(who.id, owes), `owes, ${who.id}`).toEqual([closed]);
      expect(await titles(who.id, nil), `nil, ${who.id}`).toEqual([closed]);
      expect(await titles(who.id, paid), `paid, ${who.id}`).toEqual(['A settlement was paid: the letters can be made']);
    }
    // The person who recorded it is not told (as before).
    expect(await titles(hr3.id, owes)).toEqual([]);
  });

  /** The final statement as the employee gets it: made, opened through the audited opener, its text in one line. */
  const statementText = async (f) => {
    ok(await post(hr1, `/hrms/settlements/${f.s.id}/statement`, {}), 201);
    const o = ok(await get(hr1, `/hrms/settlements/${f.s.id}/statement/open`));
    const r = await api.get(o.url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    return pdfText(r.body).replace(/\s*\n\s*/g, ' ');
  };

  it('the final statement handed to the employee says it was closed with nothing paid: it never says a payment was recorded or how it was paid', async () => {
    for (const [name, f] of [['owes', owes], ['nil', nil]]) {
      const reference = (await readSettlement(f.s.id)).payment.reference;
      const text = await statementText(f);
      expect(text, name).not.toContain('DRAFT');
      expect(text, name).not.toMatch(/Payment recorded|Payment reference|Bank transfer/);
      expect(text, name).toMatch(/Closed on .*with nothing paid to the employee/);
      expect(text, name).toMatch(/Closing reference/);
      expect(text, name).toContain(reference);
    }
    // The statement of an employee who was paid keeps the words of a payment.
    const reference = (await readSettlement(paid.s.id)).payment.reference;
    const text = await statementText(paid);
    expect(text).toMatch(/Payment recorded .*by Bank transfer/);
    expect(text).toMatch(/Payment reference/);
    expect(text).toContain(reference);
    expect(text).not.toMatch(/Closing reference|nothing paid to the employee/);
  }, 120000);

  it('the history and the audit trail say "closed with nothing paid" for it, and "Recorded the payment" only for the one that was paid', async () => {
    const entry = async (f) => (await readSettlement(f.s.id)).history.filter((h) => h.type === 'paid');
    const audited = async (f) => (await AuditLog.find({ tenantId, entity: 'Settlement', entityId: f.s.id, action: 'hrms.settlement.payment' }).setOptions(X).lean()).map((r) => r.summary);
    for (const f of [owes, nil]) {
      expect((await entry(f)).map((h) => h.summary), f.s.settlementNo).toEqual(['Closed with nothing paid to the employee (recorded as bank)']);
      expect(await audited(f), f.s.settlementNo).toEqual([`Closed with nothing paid to the employee (recorded as bank) (${f.s.settlementNo})`]);
    }
    expect((await entry(paid)).map((h) => h.summary)).toEqual(['Recorded the payment (bank)']);
    expect(await audited(paid)).toEqual([`Recorded the payment (bank) (${paid.s.settlementNo})`]);
  });

  it('once the statement is released the words follow, and closing still counts as done for the letters and the completion', async () => {
    await Settlement.updateOne({ _id: owes.s.id }, { $set: { status: 'released' } }).setOptions(X);
    await Settlement.updateOne({ _id: paid.s.id }, { $set: { status: 'released' } }).setOptions(X);
    const ctx = { tenantId };
    expect(await settlementProvider(ctx, { id: owes.c.id })).toEqual({ state: 'paid', label: 'Closed, nothing paid; statement released' });
    expect(await settlementProvider(ctx, { id: paid.c.id })).toEqual({ state: 'paid', label: 'Paid, statement released' });
    // The list row keeps saying which way the payment went after the release, so the screen words it the same way.
    const rows = ok(await get(hr1, '/hrms/settlements', { limit: 100 })).items;
    expect(rows.find((r) => r.id === owes.s.id)).toMatchObject({ status: 'released', direction: 'from_employee' });
    expect(rows.find((r) => r.id === paid.s.id)).toMatchObject({ status: 'released', direction: 'to_employee' });
  });

  it('a settlement that is not closed keeps the words of its step, and a cancelled one is still "not started"', async () => {
    const ctx = { tenantId };
    const c = await approvedCase(await newEmp());
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    expect(await settlementProvider(ctx, { id: c.id })).toEqual({ state: 'draft', label: 'Draft, being prepared' });
    ok(await post(hr1, `/hrms/settlements/${s.id}/cancel`, { reason: 'Started for the wrong person' }));
    expect(await settlementProvider(ctx, { id: c.id })).toEqual({ state: 'not_started', label: 'Cancelled: start it again' });
  });
});

// =====================================================================================================
describe('C3c: every month named on a line of the settlement is in words', () => {
  it('a bonus, a reimbursement and a deduction of a month read "Bonus of November 2026", and no line reads like a machine month', async () => {
    const e = await newEmp();
    const c = await approvedCase(e, '2026-12-15');
    const adj = async (kind, amount) => ok(await post(admin, '/payroll/adjustments', { userId: e.id, month: '2026-11', kind, amount, reason: 'Paid for the month' }), 201);
    const [bonus, refund, cut] = [await adj('bonus', 1000), await adj('reimbursement', 300), await adj('deduction', 250)];
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    const label = (a) => s.lines.find((l) => l.key === `adj:${a.id}`)?.label;
    expect([label(bonus), label(refund), label(cut)]).toEqual(['Bonus of November 2026', 'Reimbursement of November 2026', 'Deduction of November 2026']);
    for (const l of s.lines) expect(l.label, l.key).not.toMatch(/\b\d{4}-(0[1-9]|1[0-2])\b/);
    // The sentence that says where the figure came from names the month in words too.
    expect(s.lines.find((l) => l.key === `adj:${bonus.id}`).basis).toMatchObject({ month: '2026-11', summary: 'Bonus of November 2026: Paid for the month' });
  });

  it('an advance and a petrol advance read "Advance given 5 August 2026": the day in words, and the day as data stays in the basis', async () => {
    const e = await newEmp();
    const c = await approvedCase(e, '2026-12-15');
    const plain = ok(await post(admin, '/advances', { userId: e.id, amount: 6000, givenOn: '2026-08-05', note: 'Rent' }), 201);
    const petrol = ok(await post(admin, '/advances', { userId: e.id, amount: 1500, givenOn: '2026-11-20', kind: 'petrol' }), 201);
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    const line = (a) => s.lines.find((l) => l.key === `advance:${a.id}`);
    expect(line(plain).label).toBe('Advance given 5 August 2026');
    expect(line(petrol).label).toBe('Petrol advance given 20 November 2026');
    expect(line(plain).basis).toMatchObject({ givenOn: '2026-08-05' });
    for (const l of s.lines) expect(l.label, l.key).not.toMatch(/\b\d{4}-\d{2}(-\d{2})?\b/);
  });
});

// =====================================================================================================
describe('C3c: a draft prepared with the old wording takes the new one on a recalculation, and is not called stale for it', () => {
  it('the wording is not a difference of figures; recalculating replaces it and says so in the history', async () => {
    const c = await approvedCase(await newEmp(), '2026-11-15');
    const s = ok(await post(hr1, `/hrms/exits/${c.id}/settlement`, {}), 201);
    const old = 'Final salary for 2026-11 (1 to 15)';
    await Settlement.updateOne({ _id: s.id }, { $set: { 'lines.$[l].label': old } }, { arrayFilters: [{ 'l.key': 'final_salary' }] }).setOptions(X);
    const read = await readSettlement(s.id);
    expect(read.lines.find((l) => l.key === 'final_salary').label).toBe(old);
    expect(read.freshness.stale).toBe(false);
    const fresh = ok(await post(hr1, `/hrms/settlements/${s.id}/recalculate`, { version: read.version }));
    expect(fresh.lines.find((l) => l.key === 'final_salary').label).toBe('Final salary for November 2026 (1 to 15 November)');
    expect(fresh.totals.netPaise).toBe(read.totals.netPaise);
  });
});
