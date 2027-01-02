import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { AuditLog, Notification } from '../src/models/index.js';
import { Vendor } from '../src/modules/billing-plus/model.js';
import { remindExpiring, updateDoc } from '../src/modules/billing-plus/vendor-docs.js';
import router from '../src/routes/index.js';
import { ruleFor } from '../src/modules/partners/staff.js';
import { runWithTenant, tenantStore } from '../src/utils/tenantContext.js';

/**
 * Phase L1, vendor side, end to end through the API: the vendor's own profile page in the portal (its
 * record read only, never another vendor's, never the company's own fields, the bank account masked, the
 * documents without files and a cancelled cheque without its number), and a cancelled cheque that can no
 * longer be re-labelled to show its number and file to staff who only read vendors.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const day = (n, from = Date.now()) => new Date(from + 5.5 * 36e5 + n * DAY).toISOString().slice(0, 10); // a day in India
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || '';
const fieldErrors = (r) => r.body.error?.details?.fieldErrors || {};
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let seq = 0;
/** A member with a role of exactly these permissions, signed in. */
async function member(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: `${name} ${seq}`, scope: 'all', permissions }), 201);
  seq += 1;
  const email = `phasel${seq}-${Date.now()}@example.com`;
  const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: made.user.id, auth: bearer(login.accessToken) };
}
const accept = async (link) => {
  const token = new URL(link).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
/** A portal login for a vendor (a business administrator), signed in through its invitation. */
async function vendorLogin(org, vendorId, name) {
  seq += 1;
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email }), 201);
  return { auth: await accept(add.devInviteLink) };
}
/** Someone in a built-in role (or a role of its own, by id) of the portal's own team. */
async function hire(admin, roleKey, name) {
  const roles = ok(await api.get(`${V}/portal/team`).set(admin.auth)).roles;
  seq += 1;
  const add = ok(await api.post(`${V}/portal/team`).set(admin.auth).send({ name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Date.now()}@example.com`, roleId: roles.find((r) => r.key === roleKey).id }), 201);
  return { auth: await accept(add.devInviteLink) };
}
const upload = (who, { name = 'paper.png', type = 'image/png' } = {}) => api.post(`${V}/files`).set(who.auth).field('purpose', 'vendor.document').attach('file', PNG, { filename: name, contentType: type });
const addDoc = async (who, vendorId, body) => {
  const { fileName, ...rest } = body;
  const f = ok(await upload(who, { name: fileName || 'paper.png' }), 201);
  const list = ok(await api.post(`${V}/billing/vendors/${vendorId}/documents`).set(who.auth).send({ ...rest, fileId: f.id }), 201);
  return { file: f, list };
};

// ------------------------------------------------------------------------------------------------
describe('L1 the vendor’s own profile in the portal', () => {
  let org, tenantId, editor, A, B, a, b, held, fileIds;
  const ACCOUNT = '123456789012';
  const CHEQUE_NO = '000111222333';
  const base = Date.now();

  beforeAll(async () => {
    org = await newOrg('Vendor profile page org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    editor = await member(org, 'Profile editor', ['vendors.view', 'vendors.edit']);
    A = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({
      name: 'Alpha Supplies', company: 'Alpha Supplies Pvt Ltd', contactPerson: 'Asha Rao', phone: '9840088001', email: 'accounts@alpha.example',
      gstin: '29ABCDE1234F1Z5', pan: 'ABCDE1234F', address: '12 Mount Road', city: 'Chennai', state: 'Tamil Nadu', brands: ['Hikvision', 'Dahua'],
      openingBalance: 1234.56, creditDays: 30, creditLimit: 250000, warrantyMonths: 18, notes: 'INTERNAL: slow payer, ask for 5% off',
      bank: { holder: 'Alpha Supplies Pvt Ltd', accountNo: ACCOUNT, ifsc: 'HDFC0001234', bankName: 'HDFC Bank', branch: 'Mount Road', upiId: 'alpha@hdfc' },
    }), 201);
    B = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({
      name: 'Beta Traders', contactPerson: 'Bala Menon', phone: '9840088002', gstin: '27PQRSX6789K1Z2', pan: 'PQRSX6789K', city: 'Mumbai',
      creditDays: 15, notes: 'INTERNAL: beta notes', bank: { holder: 'Beta Traders', accountNo: '998877665544', ifsc: 'ICIC0000123' },
    }), 201);
    const docs = [];
    docs.push(await addDoc(editor, A.id, { kind: 'gst', number: '29ABCDE1234F1Z5', expiresOn: day(10, base) }));
    docs.push(await addDoc(editor, A.id, { kind: 'agreement', expiresOn: day(-3, base), note: 'Signed by the owner' }));
    docs.push(await addDoc(editor, A.id, { kind: 'msme', number: 'UDYAM-TN-00-1234567', expiresOn: day(90, base) }));
    docs.push(await addDoc(editor, A.id, { kind: 'pan' }));
    docs.push(await addDoc(editor, A.id, { kind: 'cheque', number: CHEQUE_NO, fileName: `cheque-${ACCOUNT}.png` }));
    await addDoc(editor, B.id, { kind: 'gst', number: '27PQRSX6789K1Z2' });
    fileIds = docs.map((d) => d.file.id);
    a = await vendorLogin(org, A.id, 'Person at Alpha');
    b = await vendorLogin(org, B.id, 'Person at Beta');
    held = ok(await api.post(`${V}/billing/vendors/${A.id}/status`).set(org.auth).send({ status: 'on_hold', reason: 'Late deliveries' }));
  });

  it('shows the vendor its own record: details, standing (never the staff’s reason), credit terms, the bank account masked, and its documents', async () => {
    expect(held.statusByName).toMatch(/^Admin/);
    const r = await api.get(`${V}/portal/vendor/profile`).set(a.auth);
    const p = ok(r);
    // Every field is listed: nothing of the company's own leaves, whatever the record holds.
    expect(Object.keys(p).sort()).toEqual(['address', 'bank', 'brands', 'city', 'company', 'contactPerson', 'credit', 'documents', 'email', 'gstin', 'id', 'name', 'pan', 'phone', 'state', 'status']);
    expect(p).toMatchObject({
      id: A.id, name: 'Alpha Supplies', company: 'Alpha Supplies Pvt Ltd', contactPerson: 'Asha Rao', phone: '9840088001', email: 'accounts@alpha.example',
      address: '12 Mount Road', city: 'Chennai', state: 'Tamil Nadu', gstin: '29ABCDE1234F1Z5', pan: 'ABCDE1234F', brands: ['Hikvision', 'Dahua'],
      status: 'on_hold', credit: { days: 30, limit: 250000 * 100 },
    });
    expect(p.bank).toEqual({ holder: 'Alpha Supplies Pvt Ltd', accountMasked: 'XXXX9012', ifsc: 'HDFC0001234', bankName: 'HDFC Bank', branch: 'Mount Road', upiId: 'alpha@hdfc' });
    // The company's own fields, who changed the status, the whole account number, files: nowhere in the reply.
    const text = JSON.stringify(r.body);
    for (const secret of ['INTERNAL', 'statusReason', 'Late deliveries', 'openingBalance','notes', 'warrantyMonths', 'statusBy', 'statusAt', 'accountEnc', 'last4', ACCOUNT, CHEQUE_NO, 'Signed by the owner', org.user.name, 'Profile editor', 'sig=', '/files/', 'fileId', 'addedBy', ...fileIds]) {
      expect(text, `the reply holds ${secret}`).not.toContain(secret);
    }
    expect(r.headers['cache-control'] || '').not.toMatch(/public/);
  });

  it('lists its documents with kind, number, expiry and how each stands, without files, and a cancelled cheque without its number', async () => {
    const docs = ok(await api.get(`${V}/portal/vendor/profile`).set(a.auth)).documents;
    expect(docs).toHaveLength(5);
    for (const d of docs) expect(Object.keys(d).sort()).toEqual(['daysLeft', 'expiresOn', 'guarded', 'id', 'kind', 'label', 'number', 'state']);
    const by = Object.fromEntries(docs.map((d) => [d.kind, d]));
    expect(by.gst).toMatchObject({ label: 'GST certificate', number: '29ABCDE1234F1Z5', state: 'expiring', daysLeft: 10, expiresOn: day(10, base), guarded: false });
    expect(by.agreement).toMatchObject({ number: '', state: 'expired', daysLeft: -3 });
    expect(by.msme).toMatchObject({ number: 'UDYAM-TN-00-1234567', state: 'valid', daysLeft: 90 });
    expect(by.pan).toMatchObject({ state: 'no_expiry', expiresOn: null, daysLeft: null });
    expect(by.cheque).toMatchObject({ label: 'Cancelled cheque', number: '', guarded: true, state: 'no_expiry' });
  });

  it('never shows another vendor’s record, whatever the request says; and no company field', async () => {
    const mine = ok(await api.get(`${V}/portal/vendor/profile`).query({ vendorId: B.id, id: B.id }).set(a.auth));
    expect(mine.id).toBe(A.id);
    const theirs = await api.get(`${V}/portal/vendor/profile`).set(b.auth);
    expect(ok(theirs)).toMatchObject({ id: B.id, name: 'Beta Traders', gstin: '27PQRSX6789K1Z2', credit: { days: 15, limit: 50_000_000, isDefault: true }, status: 'active' }); // no limit of its own: the company's default (Rs 5,00,000) is what it is given
    expect(ok(theirs).bank).toMatchObject({ accountMasked: 'XXXX5544', holder: 'Beta Traders' });
    expect(ok(theirs).documents.map((d) => d.kind)).toEqual(['gst']);
    expect(JSON.stringify(theirs.body)).not.toMatch(/Alpha|ABCDE1234F|HDFC|XXXX9012|INTERNAL/);
    expect(JSON.stringify(await api.get(`${V}/portal/vendor/profile`).set(a.auth).then((x) => x.body))).not.toMatch(/Beta|PQRSX6789K|ICIC|XXXX5544/);

    // The partner guard holds the read itself: another vendor's record is not reachable, nor writable, from vendor A's request.
    const tp = { id: new mongoose.Types.ObjectId(), kind: 'vendor', vendorId: A.id, customerId: null, userId: new mongoose.Types.ObjectId() };
    await tenantStore.run({ tenantId, partner: tp }, async () => {
      expect(await Vendor.findOne({ tenantId, _id: B.id }).lean()).toBeNull();
      expect((await Vendor.find({ tenantId }).lean()).map((v) => String(v._id))).toEqual([A.id]);
      await expect(Vendor.updateOne({ tenantId, _id: A.id }, { $set: { name: 'Hijacked' } })).rejects.toThrow(/Not available in the partner portal/);
      await expect(Vendor.updateOne({ tenantId, _id: B.id }, { $set: { name: 'Hijacked' } })).rejects.toThrow(/Not available in the partner portal/);
    });
    expect((await Vendor.findOne({ tenantId, _id: B.id }).lean()).name).toBe('Beta Traders');
  });

  it('is read only: there is one route, a GET, and nothing a vendor sends changes the record', async () => {
    const routes = router.stack.filter((l) => l.route && String(l.route.path).startsWith('/portal/vendor/profile'));
    expect(routes.map((l) => [l.route.path, Object.keys(l.route.methods)])).toEqual([['/portal/vendor/profile', ['get']]]);
    for (const method of ['post', 'put', 'patch', 'delete']) {
      const r = await api[method](`${V}/portal/vendor/profile`).set(a.auth).send({ name: 'Hijacked', gstin: '29ZZZZZ9999Z1Z1', creditLimit: 1, bank: null });
      expect(r.status, `${method} on the profile`).toBe(404);
    }
    expect((await api.patch(`${V}/portal/me`).set(a.auth).send({ name: 'Person at Alpha' })).status).toBe(200); // its own login, as before
    const kept = await Vendor.findOne({ tenantId, _id: A.id }).select('+bank.accountEnc').lean();
    expect(kept).toMatchObject({ name: 'Alpha Supplies', gstin: '29ABCDE1234F1Z5', creditLimit: 250000 * 100, bank: { last4: '9012' } });
  });

  it('is open to every vendor role, like the overview and the account page: credit and bank only with “Money: see”', async () => {
    expect(ruleFor('GET', '/portal/vendor/profile')).toMatchObject({ need: 'open' });
    expect(ruleFor('POST', '/portal/vendor/profile')).toBeNull();
    const warehouse = await hire(a, 'warehouse', 'Warehouse at Alpha'); // orders and messages: no money
    const technician = await hire(a, 'technician', 'Technician at Alpha'); // claims and messages: no money
    const accountant = await hire(a, 'accountant', 'Accountant at Alpha'); // money: see
    const nothing = ok(await api.post(`${V}/portal/team/roles`).set(a.auth).send({ name: 'Nothing at all', permissions: [] }), 201);
    const bare = await (async () => {
      seq += 1;
      const add = ok(await api.post(`${V}/portal/team`).set(a.auth).send({ name: 'Bare at Alpha', email: `bare.${seq}.${Date.now()}@example.com`, roleId: nothing.id }), 201);
      return { auth: await accept(add.devInviteLink) };
    })();
    for (const who of [warehouse, technician]) {
      const p = ok(await api.get(`${V}/portal/vendor/profile`).set(who.auth));
      expect(p).toMatchObject({ id: A.id, name: 'Alpha Supplies', gstin: '29ABCDE1234F1Z5', status: 'on_hold', credit: null, bank: null });
      expect(p.documents).toHaveLength(5);
      expect(JSON.stringify(p)).not.toMatch(/XXXX9012|HDFC|25000000/);
    }
    expect(ok(await api.get(`${V}/portal/vendor/profile`).set(bare.auth))).toMatchObject({ id: A.id, credit: null, bank: null });
    expect(ok(await api.get(`${V}/portal/vendor/profile`).set(accountant.auth))).toMatchObject({ credit: { days: 30, limit: 250000 * 100 }, bank: { accountMasked: 'XXXX9012' } });
    // They read it and nothing else of what they have no role for.
    expect((await api.get(`${V}/portal/vendor/bills`).set(warehouse.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/credit`).set(technician.auth)).status).toBe(403);
  });

  it('is closed to everyone who is not a vendor’s login: staff, a distributor, nobody', async () => {
    expect((await api.get(`${V}/portal/vendor/profile`).set(org.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/profile`)).status).toBe(401);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Profile Distributor', phone: '9840088003', company: 'Profile Distributor' }), 201);
    const d = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    seq += 1;
    const add = ok(await api.post(`${V}/partners/network/${d.id}/logins`).set(org.auth).send({ name: 'Distributor Owner', email: `dist.${seq}.${Date.now()}@example.com` }), 201);
    const dist = { auth: await accept(add.devInviteLink) };
    const r = await api.get(`${V}/portal/vendor/profile`).set(dist.auth);
    expect(r.status).toBe(403);
    expect(msg(r)).toBe('Not available for your account');
  });

  it('shows the standing as the company sets it, and never the reason staff wrote, nor who or when', async () => {
    // The "Why" box of the staff dialog is a note for staff and says nothing of the vendor reading it.
    ok(await api.post(`${V}/billing/vendors/${B.id}/status`).set(org.auth).send({ status: 'blocked', reason: 'Fake invoices' }));
    const blocked = await api.get(`${V}/portal/vendor/profile`).set(b.auth);
    expect(ok(blocked)).toMatchObject({ status: 'blocked' });
    expect(ok(blocked)).not.toHaveProperty('statusReason');
    expect(JSON.stringify(blocked.body)).not.toMatch(/Fake invoices|statusReason|statusBy|statusAt|Admin/);
    // Staff still read it: the reason is kept for them.
    expect(ok(await api.get(`${V}/billing/vendors/${B.id}`).set(org.auth))).toMatchObject({ status: 'blocked', statusReason: 'Fake invoices' });
    ok(await api.post(`${V}/billing/vendors/${B.id}/status`).set(org.auth).send({ status: 'active' }));
    const active = ok(await api.get(`${V}/portal/vendor/profile`).set(b.auth));
    expect(active).toMatchObject({ status: 'active' });
    expect(active).not.toHaveProperty('statusReason');
  });
});

// ------------------------------------------------------------------------------------------------
describe('L1 a cancelled cheque keeps its kind, and its number and file go only to staff who edit vendors', () => {
  let org, tenantId, vendor, editor, viewer;
  const CHEQUE_NO = '555566667777';
  const OTHER_NO = 'REF-2024-0077'; // a paper's number before it is given the cheque kind stays in its earlier audit lines: it was not secret then
  const ACCOUNT = '112233445566';
  const GST_NO = '29ABCDE1234F1Z5';
  const base = Date.now();
  const run = (n) => runWithTenant(tenantId, () => remindExpiring({ tenantId, now: new Date(base + n * DAY) }));
  const docsOf = async (who) => ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(who.auth));
  const patch = (who, docId, body) => api.patch(`${V}/billing/vendors/${vendor.id}/documents/${docId}`).set(who.auth).send(body);
  const everything = async () => JSON.stringify([
    await AuditLog.find({ tenantId, entityId: vendor.id }).lean(),
    await Notification.find({ tenantId }).lean(),
  ]);

  beforeAll(async () => {
    org = await newOrg('Cheque kind org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Guard Vendor' }), 201);
    editor = await member(org, 'Guard editor', ['vendors.view', 'vendors.edit']);
    viewer = await member(org, 'Guard viewer', ['vendors.view']);
  });

  it('a cheque cannot be given another kind by anyone: refused with 422 and the same words, nothing changes or is audited', async () => {
    const { list } = await addDoc(editor, vendor.id, { kind: 'cheque', number: CHEQUE_NO });
    const cheque = list.find((d) => d.kind === 'cheque');
    const audits = () => AuditLog.countDocuments({ tenantId, entityId: vendor.id, action: 'vendor.document.update' });
    const before = await audits();
    for (const [who, kind] of [[editor, 'other'], [org, 'gst'], [editor, 'pan'], [org, 'agreement'], [editor, 'msme']]) {
      const r = await patch(who, cheque.id, { kind });
      expect(r.status).toBe(422);
      expect(msg(r)).toBe('Remove this cheque and add the document again');
      expect(fieldErrors(r).kind).toBe('Remove this cheque and add the document again');
    }
    expect(await audits()).toBe(before);
    expect(ok(await patch(editor, cheque.id, { kind: 'cheque', note: 'Axis account' })).find((d) => d.id === cheque.id)).toMatchObject({ kind: 'cheque', note: 'Axis account', guarded: true, number: CHEQUE_NO }); // the same kind sent again is no change of kind
    // Whoever only reads vendors changes nothing at all.
    expect((await patch(viewer, cheque.id, { kind: 'other' })).status).toBe(403);
    expect((await Vendor.findOne({ tenantId, _id: vendor.id }).lean()).documents.find((d) => String(d._id) === cheque.id)).toMatchObject({ kind: 'cheque', guarded: true });
    // Remove it and add the document again: the way to another kind.
    ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}`).set(editor.auth));
    expect((await docsOf(editor)).find((d) => d.id === cheque.id)).toBeUndefined();
  });

  it('another paper is given the cheque kind only by staff who edit vendors, and is guarded from then on', async () => {
    const { list, file } = await addDoc(editor, vendor.id, { kind: 'other', number: OTHER_NO, fileName: 'scan.png' });
    const paper = list.find((d) => d.kind === 'other');
    expect(await docsOf(viewer)).toContainEqual(expect.objectContaining({ id: paper.id, guarded: false, number: OTHER_NO, file: expect.objectContaining({ id: file.id }) }));
    // Not by someone who only reads vendors (the route), nor by a caller of the service without the permission.
    expect((await patch(viewer, paper.id, { kind: 'cheque' })).status).toBe(403);
    const reader = { tenantId, userId: viewer.id, userName: 'Guard viewer', permissions: new Set(['vendors.view']) };
    await expect(runWithTenant(tenantId, () => updateDoc(reader, vendor.id, paper.id, { kind: 'cheque' }))).rejects.toMatchObject({ status: 403 });
    expect((await docsOf(viewer)).find((d) => d.id === paper.id).kind).toBe('other');
    // A vendor editor may.
    const given = ok(await patch(editor, paper.id, { kind: 'cheque' }));
    expect(given.find((d) => d.id === paper.id)).toMatchObject({ kind: 'cheque', guarded: true, number: OTHER_NO, file: null });
    // From then on: its number and file are not in what the viewer gets, nor can its file be opened.
    const seen = await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth);
    expect(ok(seen).find((d) => d.id === paper.id)).toMatchObject({ kind: 'cheque', guarded: true, number: '', file: null });
    expect(JSON.stringify(seen.body)).not.toMatch(new RegExp(`${OTHER_NO}|${file.id}|sig=`));
    expect((await api.get(`${V}/billing/vendors/${vendor.id}/documents/${paper.id}/file`).set(viewer.auth)).status).toBe(403);
    expect((await api.get(`${V}/files/${file.id}`).set(viewer.auth)).status).toBe(403);
    // And it cannot be given another kind again.
    const back = await patch(editor, paper.id, { kind: 'other' });
    expect(back.status).toBe(422);
    expect(msg(back)).toBe('Remove this cheque and add the document again');
    expect((await Vendor.findOne({ tenantId, _id: vendor.id }).lean()).documents.find((d) => String(d._id) === paper.id)).toMatchObject({ kind: 'cheque', guarded: true });
    // The audit says it became a cheque, without its number.
    const log = await AuditLog.findOne({ tenantId, entityId: vendor.id, action: 'vendor.document.update', 'changes.kind.to': 'cheque' }).lean();
    expect(log.summary).toBe('Changed the Cancelled cheque of Guard Vendor');
    expect(log.changes).toEqual({ kind: { from: 'other', to: 'cheque' } });
    // A vendor editor opens the file, one look at a time, audited without the number.
    const opened = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents/${paper.id}/file`).set(editor.auth));
    expect(opened.id).toBe(file.id);
    expect((await AuditLog.findOne({ tenantId, entityId: vendor.id, action: 'vendor.document.view' }).lean()).summary).toBe('Opened the Cancelled cheque of Guard Vendor');
    ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${paper.id}`).set(editor.auth));
  });

  it('papers that are not guarded still change kind among themselves', async () => {
    const { list } = await addDoc(editor, vendor.id, { kind: 'gst', number: GST_NO });
    const gst = list.find((d) => d.kind === 'gst');
    expect(ok(await patch(editor, gst.id, { kind: 'agreement' })).find((d) => d.id === gst.id)).toMatchObject({ kind: 'agreement', guarded: false, number: GST_NO });
    expect(ok(await patch(editor, gst.id, { kind: 'pan' })).find((d) => d.id === gst.id)).toMatchObject({ kind: 'pan', guarded: false });
    ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${gst.id}`).set(editor.auth));
  });

  it('no path shows a cheque’s number or file’s name to anyone else: the audit of a new number or file, and the expiry notices', async () => {
    const { list } = await addDoc(editor, vendor.id, { kind: 'cheque', number: CHEQUE_NO, expiresOn: day(5, base), fileName: `first-${ACCOUNT}.png` });
    const cheque = list.find((d) => d.kind === 'cheque');
    // A new number and a new file (named with the account number): audited as changed, never as what.
    const next = ok(await upload(editor, { name: `second-${ACCOUNT}.png` }), 201);
    ok(await patch(editor, cheque.id, { number: '999988887777', fileId: next.id }));
    ok(await patch(editor, cheque.id, { number: '' }));
    const logs = await AuditLog.find({ tenantId, entityId: vendor.id, action: 'vendor.document.update' }).sort({ createdAt: 1 }).lean();
    const last = logs.filter((l) => l.changes?.file);
    expect(last).toHaveLength(1);
    expect(last[0].summary).toBe('Replaced the Cancelled cheque of Guard Vendor');
    expect(last[0].changes).toEqual({ number: { from: 'a number', to: 'a new number' }, file: { from: 'earlier file', to: 'a new file' } });
    // Its expiry is told to the staff who edit vendors, without the number.
    expect(await run(0)).toMatchObject({ ran: true });
    const told = await Notification.find({ tenantId, type: 'vendor.document' }).lean();
    expect(told.length).toBeGreaterThan(0);
    for (const n of told) expect(n.title).toMatch(/^Guard Vendor: Cancelled cheque expires on .+ \(in 5 days\)$/);
    // Nowhere in the audit trail or a notice: no number, no account number, no file name.
    const all = await everything();
    for (const secret of [CHEQUE_NO, '999988887777', ACCOUNT, 'first-', 'second-']) expect(all, `the trail holds ${secret}`).not.toContain(secret);
    // Nor in what whoever reads vendors gets, or in a signed link they could be handed.
    const seen = await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth);
    expect(JSON.stringify(seen.body)).not.toMatch(new RegExp(`${CHEQUE_NO}|999988887777|${ACCOUNT}|${next.id}|sig=`));
    ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}`).set(editor.auth));
  });
});

// ------------------------------------------------------------------------------------------------
describe('L1 papers saved before the cheque mark existed: a cheque once re-labelled stays guarded, whatever kind it was left with', () => {
  let org, tenantId, vendor, editor, viewer, login, relabelled, cheque, pan;
  const CHEQUE_NO = '314159265358';
  const GST_NO = '29ABCDE1234F1Z5';
  const PAN_NO = 'ABCDE1234F';
  const base = Date.now();
  const raw = async () => (await Vendor.findOne({ tenantId, _id: vendor.id }).lean()).documents;

  beforeAll(async () => {
    org = await newOrg('Legacy cheque org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Legacy Vendor' }), 201);
    editor = await member(org, 'Legacy editor', ['vendors.view', 'vendors.edit']);
    viewer = await member(org, 'Legacy viewer', ['vendors.view']);
    login = await vendorLogin(org, vendor.id, 'Person at Legacy');
    relabelled = (await addDoc(editor, vendor.id, { kind: 'gst', number: GST_NO, expiresOn: day(5, base) })).list.find((d) => d.kind === 'gst');
    cheque = (await addDoc(editor, vendor.id, { kind: 'cheque', number: CHEQUE_NO })).list.find((d) => d.kind === 'cheque');
    pan = (await addDoc(editor, vendor.id, { kind: 'pan', number: PAN_NO })).list.find((d) => d.kind === 'pan');
    // As the data was before: no mark on any paper, and the audit trail says a cheque was given the kind of the GST certificate.
    await Vendor.collection.updateOne({ _id: new mongoose.Types.ObjectId(vendor.id) }, { $unset: { 'documents.$[].guarded': '' } });
    await AuditLog.create({
      tenantId, userId: editor.id, userName: 'Legacy editor', action: 'vendor.document.update', entity: 'Vendor', entityId: vendor.id,
      summary: 'Changed the GST certificate of Legacy Vendor', changes: { kind: { from: 'cheque', to: 'gst' } },
    });
  });

  it('the daily notice names it without its number, and settles the marks', async () => {
    expect((await raw()).every((d) => d.guarded == null)).toBe(true);
    expect(await runWithTenant(tenantId, () => remindExpiring({ tenantId, now: new Date(base) }))).toMatchObject({ told: 1, ran: true });
    const told = await Notification.find({ tenantId, type: 'vendor.document' }).lean();
    // Told to each of the two who edit vendors (the Super Admin and the editor), once.
    expect(told).toHaveLength(2);
    for (const n of told) expect(n.title).toMatch(/^Legacy Vendor: GST certificate expires on .+ \(in 5 days\)$/);
    expect(JSON.stringify(told)).not.toContain(GST_NO);
    const marks = Object.fromEntries((await raw()).map((d) => [d.kind, d.guarded]));
    expect(marks).toEqual({ gst: true, cheque: true, pan: false });
  });

  it('the vendor’s own page shows neither number, and keeps the one that was never a cheque', async () => {
    const docs = ok(await api.get(`${V}/portal/vendor/profile`).set(login.auth)).documents;
    const by = Object.fromEntries(docs.map((d) => [d.kind, d]));
    expect(by.gst).toMatchObject({ number: '', guarded: true });
    expect(by.cheque).toMatchObject({ number: '', guarded: true });
    expect(by.pan).toMatchObject({ number: PAN_NO, guarded: false });
  });

  it('staff who only read vendors get no number and no file of it, and cannot open it; vendor editors can', async () => {
    const seen = await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth);
    const by = Object.fromEntries(ok(seen).map((d) => [d.kind, d]));
    expect(by.gst).toMatchObject({ guarded: true, number: '', file: null });
    expect(by.cheque).toMatchObject({ guarded: true, number: '', file: null });
    expect(by.pan).toMatchObject({ guarded: false, number: PAN_NO, file: { id: expect.any(String) } });
    expect(JSON.stringify(seen.body)).not.toContain(GST_NO);
    expect((await api.get(`${V}/billing/vendors/${vendor.id}/documents/${relabelled.id}/file`).set(viewer.auth)).status).toBe(403);
    expect((await api.get(`${V}/billing/vendors/${vendor.id}/documents/${pan.id}/file`).set(viewer.auth)).status).toBe(200);
    const mine = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth)).find((d) => d.kind === 'gst');
    expect(mine).toMatchObject({ guarded: true, number: GST_NO, file: null });
    expect((await api.get(`${V}/billing/vendors/${vendor.id}/documents/${relabelled.id}/file`).set(editor.auth)).status).toBe(200);
    // It cannot be given another kind now either.
    const r = await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${relabelled.id}`).set(editor.auth).send({ kind: 'agreement' });
    expect(r.status).toBe(422);
    expect(msg(r)).toBe('Remove this cheque and add the document again');
    expect(cheque.id).toBeTruthy();
  });

  it('a paper whose kind no cheque was ever given is left open', async () => {
    // Another vendor with the same kinds and no such audit entry: nothing is guarded but the cheque.
    const other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Plain Vendor' }), 201);
    await addDoc(editor, other.id, { kind: 'gst', number: GST_NO });
    await addDoc(editor, other.id, { kind: 'cheque', number: CHEQUE_NO });
    await Vendor.collection.updateOne({ _id: new mongoose.Types.ObjectId(other.id) }, { $unset: { 'documents.$[].guarded': '' } });
    const seen = ok(await api.get(`${V}/billing/vendors/${other.id}/documents`).set(viewer.auth));
    expect(seen.find((d) => d.kind === 'gst')).toMatchObject({ guarded: false, number: GST_NO });
    expect(seen.find((d) => d.kind === 'cheque')).toMatchObject({ guarded: true, number: '' });
  });

  it('removing such a paper straight away (no list, open or update first) leaves its number out of the audit trail', async () => {
    const stale = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Stale Vendor' }), 201);
    const NO = '271828182845';
    const paper = (await addDoc(editor, stale.id, { kind: 'gst', number: NO })).list.find((d) => d.kind === 'gst');
    // As the data was before the mark: none on the paper, and the audit trail says a cheque was given its kind.
    await Vendor.collection.updateOne({ _id: new mongoose.Types.ObjectId(stale.id) }, { $unset: { 'documents.$[].guarded': '' } });
    await AuditLog.create({
      tenantId, userId: editor.id, userName: 'Legacy editor', action: 'vendor.document.update', entity: 'Vendor', entityId: stale.id,
      summary: 'Changed the GST certificate of Stale Vendor', changes: { kind: { from: 'cheque', to: 'gst' } },
    });
    expect((await Vendor.findOne({ tenantId, _id: stale.id }).lean()).documents[0].guarded).toBeUndefined();
    // The delete is the first call that reaches the vendor: it settles the mark itself.
    ok(await api.delete(`${V}/billing/vendors/${stale.id}/documents/${paper.id}`).set(editor.auth));
    const removed = await AuditLog.findOne({ tenantId, entityId: stale.id, action: 'vendor.document.remove' }).lean();
    expect(removed.summary).toBe('Removed the GST certificate of Stale Vendor');
    expect(JSON.stringify(removed)).not.toContain(NO);
    // A paper that was never a cheque is still named with its number when it is removed.
    const plain = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Plain Remove Vendor' }), 201);
    const open = (await addDoc(editor, plain.id, { kind: 'gst', number: NO })).list.find((d) => d.kind === 'gst');
    await Vendor.collection.updateOne({ _id: new mongoose.Types.ObjectId(plain.id) }, { $unset: { 'documents.$[].guarded': '' } });
    ok(await api.delete(`${V}/billing/vendors/${plain.id}/documents/${open.id}`).set(editor.auth));
    expect((await AuditLog.findOne({ tenantId, entityId: plain.id, action: 'vendor.document.remove' }).lean()).summary).toBe(`Removed the GST certificate ${NO} of Plain Remove Vendor`);
  });
});
