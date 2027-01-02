import { describe, it, expect, beforeAll } from 'vitest';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { unzipSync, strFromU8 } from 'fflate';
import env from '../src/config/env.js';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification, User } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { Asset, AssetAssignment, AssetRepair, AssetAudit, AssetEvent } from '../src/modules/hrms/assets-models.js';
import { CATEGORIES, CLEARANCE_GROUPS, CATEGORY_KEYS } from '../src/modules/hrms/assets-catalog.js';
import { bookValueOf, warrantyOf, daysBetween } from '../src/modules/hrms/assets-calc.js';
import { runWarrantyAlerts } from '../src/modules/hrms/assets-jobs.js';
import { seedAssets } from '../src/modules/hrms/assets-seed.js';
import * as assetApi from '../src/modules/hrms/assets-api.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * Phase H6 of the HRMS (docs/HRMS_PLAN.md): company assets. HR and the Super Admin run all of it; nobody else, and
 * no partner login, reaches any of it. Every figure the reports show is computed from the records.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = '507f1f77bcf86cd799439011';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const runId = Date.now().toString(36).toUpperCase();
let sn = 0;
const serial = (p = 'SN') => `${p}-${runId}-${(sn += 1)}`;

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

const call = (who, method, path, body) => {
  const req = api[method](`${V}${path}`).set(who.auth);
  return method === 'get' || method === 'delete' ? req.query(body || {}) : req.send(body || {});
};
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const upload = (who, { purpose = 'hr.asset', type = 'image/png', name = 'pic.png', data = PNG } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });

/** A company of its own: an HR pair, the Super Admin and a few employees. */
async function company(name, people = 3) {
  const o = await newOrg(name);
  await setOrgPlan(o, 'enterprise');
  const c = { org: o, admin: { ...o, id: o.user.id }, tenantId: o.user.tenantId, emps: [] };
  c.hr = await addMember(o, 'hr');
  c.hr2 = await addMember(o, 'hr');
  for (let i = 0; i < people; i += 1) c.emps.push(await addMember(o, i % 2 ? 'technician' : 'sales_executive'));
  return c;
}

const mk = async (who, extra = {}) => ok(await post(who, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: serial('LT'), ...extra }), 201);
const holds = async (who, asset, user, body = {}) => ok(await post(who, `/hrms/assets/${asset.id}/assign`, { userId: user.id, ...body }), 201);
const record = (who, a, body) => post(who, `/hrms/assets/assignments/${a.id}/return`, body);
const getAsset = async (who, id) => ok(await get(who, `/hrms/assets/${id}`));
const getAssignment = async (who, id) => ok(await get(who, `/hrms/assets/assignments/${id}`));
const history = async (who, id, query) => ok(await get(who, `/hrms/assets/${id}/history`, query));
const setStatus = (who, asset, to, note = 'Because it is needed') => post(who, `/hrms/assets/${asset.id}/status`, { to, note });
/** A repair from request to the end: for the reports. `cost` is in rupees. */
async function repairCycle(who, asset, { cost, condition = 'good' }) {
  const r = ok(await post(who, `/hrms/assets/${asset.id}/repairs`, { issue: 'Something is wrong with it' }), 201);
  ok(await post(who, `/hrms/assets/repairs/${r.id}/start`, { provider: 'Repair shop' }));
  return ok(await post(who, `/hrms/assets/repairs/${r.id}/complete`, { conditionAfter: condition, ...(cost !== undefined ? { cost } : {}) }));
}

let A; // the main company
let other, otherHr, vendor, finance, mgr, granted, plain, north, partnerUserId, dan;
const emp = () => A.emps;
const ctxOf = (who) => buildContext(who.token);
const inTenant = (c, fn) => tenantStore.run({ tenantId: c.tenantId }, fn);

beforeAll(async () => {
  A = await company('Assets', 4);
  const o = A.org;
  north = ok(await post(o, '/branches', { name: 'North' }), 201).id;
  mgr = await addMember(o, 'branch_admin', { branchId: north });
  finance = await addMember(o, 'finance');
  granted = await addMember(o, 'sales_executive');
  const base = ok(await get(o, `/users/${granted.id}/features`));
  ok(await put(o, `/users/${granted.id}/features`, { permissions: [...base.effective, 'hrms.manage'] }));
  const plainRole = ok(await post(o, '/roles', { name: 'Helpers', worksLike: 'staff', permissions: ['hrms.self', 'hrms.manage', 'payroll.manage'] }), 201);
  const email = `plain.${Date.now()}@example.com`;
  const created = ok(await post(o, '/users', { name: 'Plain Role', email, roleId: plainRole.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  plain = { id: created.user.id, auth: { Authorization: `Bearer ${login.accessToken}` }, token: login.accessToken };
  dan = await addMember(o, 'staff');
  other = await newOrg('Neighbour');
  await setOrgPlan(other, 'enterprise');
  otherHr = await addMember(other, 'hr');
  // A vendor's portal login.
  const v = ok(await post(o, '/billing/vendors', { name: 'Assets Vendor', phone: '9840077001' }), 201);
  const lg = ok(await post(o, `/partners/vendor/${v.id}/logins`, { name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
  const token = new URL(lg.devInviteLink).searchParams.get('token');
  vendor = { auth: { Authorization: `Bearer ${ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken}` } };
  partnerUserId = String((await User.findOne({ tenantId: A.tenantId, tradePartnerId: { $ne: null } }).setOptions(X).lean())._id);
});

// =====================================================================================================
// Access
// =====================================================================================================

describe('who may use the assets area', () => {
  it('HR and the Super Admin register, read and move assets; every other person gets 403 (employees have no asset page)', async () => {
    const asset = await mk(A.hr);
    const byAdmin = ok(await post(A.admin, '/hrms/assets', { category: 'mobile', brand: 'Samsung', model: 'A34' }), 201);
    expect(byAdmin.tag).toMatch(/^AST-MOB-\d{3}$/);
    const probes = [
      ['get', '/hrms/assets'], ['post', '/hrms/assets'], ['get', `/hrms/assets/${asset.id}`], ['patch', `/hrms/assets/${asset.id}`], ['post', `/hrms/assets/${asset.id}/assign`],
      ['post', `/hrms/assets/${asset.id}/status`], ['get', `/hrms/assets/${asset.id}/history`], ['get', '/hrms/assets/dashboard'], ['get', '/hrms/assets/settings'], ['put', '/hrms/assets/settings'],
      ['get', '/hrms/assets/warranty'], ['get', '/hrms/assets/replacement-plan'], ['get', '/hrms/assets/book-value'], ['get', '/hrms/assets/condition-report'], ['get', '/hrms/assets/audits'],
      ['post', '/hrms/assets/audits'], ['get', '/hrms/assets/assignments'], ['get', '/hrms/assets/repairs'], ['get', `/hrms/employees/${emp()[0].id}/assets`],
    ];
    const people = { employee: emp()[0], 'branch admin': mgr, 'finance with payroll.manage': finance, 'personal grant of hrms.manage': granted, 'custom role listing hrms.manage': plain };
    for (const [label, who] of Object.entries(people)) {
      for (const [method, path] of probes) {
        const r = await call(who, method, path);
        expect(r.status, `${label} ${method} ${path}`).toBe(403);
        expect(r.body.error.message).toMatch(/hrms\.manage/);
      }
    }
    expect((await get(A.hr, '/hrms/assets')).status).toBe(200);
    expect((await get(A.admin, '/hrms/assets')).status).toBe(200);
    expect(await Asset.countDocuments({ tenantId: A.tenantId }).setOptions(X)).toBeGreaterThanOrEqual(2);
  });

  it('a vendor login, a request with no sign-in and an end-customer token are refused', async () => {
    const asset = await mk(A.hr);
    for (const [method, path] of [['get', '/hrms/assets'], ['post', '/hrms/assets'], ['get', `/hrms/assets/${asset.id}`], ['post', `/hrms/assets/${asset.id}/assign`], ['get', '/hrms/assets/dashboard']]) {
      const r = await call(vendor, method, path);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body.error.message).toMatch(/partner portal/i);
      expect((await api[method](`${V}${path}`)).status).toBe(401);
    }
    // The token an end customer gets from the customer pages is signed with its own key: it is never a staff session.
    const key = crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update('mangoflo:end-customer-pages').digest();
    const token = jwt.sign({ sub: String(partnerUserId), tid: String(A.tenantId), v: 0 }, key, { algorithm: 'HS256', audience: 'end-customer', expiresIn: '1h' });
    for (const path of ['/hrms/assets', `/hrms/assets/${asset.id}`, '/hrms/assets/dashboard']) {
      expect((await api.get(`${V}${path}`).set({ Authorization: `Bearer ${token}` })).status, path).toBe(401);
    }
  });

  it('another company finds nothing of ours, and numbers its own tags from the start', async () => {
    const ours = await mk(A.hr);
    const lone = await company('Lone', 1);
    const first = await mk(lone.hr);
    expect(first.tag).toBe('AST-LAP-001');
    for (const who of [otherHr, other]) {
      expect((await get(who, `/hrms/assets/${ours.id}`)).status).toBe(404);
      expect((await post(who, `/hrms/assets/${ours.id}/assign`, { userId: otherHr.id })).status).toBe(404);
      expect((await patch(who, `/hrms/assets/${ours.id}`, { notes: 'x' })).status).toBe(404);
      expect((await post(who, `/hrms/assets/${ours.id}/status`, { to: 'retired', note: 'gone' })).status).toBe(404);
      expect((await get(who, `/hrms/assets/${ours.id}/history`)).status).toBe(404);
      expect((await post(who, `/hrms/assets/${ours.id}/repairs`, { issue: 'Broken screen' })).status).toBe(404);
    }
    expect(ok(await get(otherHr, '/hrms/assets')).items).toEqual([]);
    expect(ok(await get(otherHr, '/hrms/assets/dashboard')).counts.total).toBe(0);
    // Our employee is a stranger to their HR, and theirs to ours.
    const mine = await mk(A.hr);
    expect((await post(A.hr, `/hrms/assets/${mine.id}/assign`, { userId: otherHr.id })).status).toBe(404);
    const theirs = await mk(otherHr);
    expect((await post(otherHr, `/hrms/assets/${theirs.id}/assign`, { userId: emp()[0].id })).status).toBe(404);
    expect((await get(A.hr, `/hrms/employees/${otherHr.id}/assets`)).status).toBe(404);
  });
});

describe('the asset models are closed to partner logins', () => {
  it('every model refuses a read or a write made for a trade partner', async () => {
    const tenantId = A.tenantId;
    const partner = { id: new mongoose.Types.ObjectId(), kind: 'vendor', vendorId: new mongoose.Types.ObjectId(), customerId: null, userId: new mongoose.Types.ObjectId() };
    const inPortal = (fn) => tenantStore.run({ tenantId, partner }, async () => await fn());
    for (const M of [Asset, AssetAssignment, AssetRepair, AssetAudit, AssetEvent]) {
      await expect(inPortal(() => M.find({ tenantId }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.countDocuments({ tenantId }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.updateMany({ tenantId }, { $set: { updatedAt: new Date() } }))).rejects.toThrow(/partner portal/);
      await expect(inPortal(() => M.aggregate([{ $match: { tenantId } }]))).rejects.toThrow(/partner portal/);
    }
    await expect(inPortal(() => Asset.create({ tenantId, assetTag: 'AST-X-1', category: 'laptop' }))).rejects.toThrow(/partner portal/);
    expect(await tenantStore.run({ tenantId }, () => Asset.countDocuments({ tenantId }))).toBeGreaterThan(0);
  });
});

// =====================================================================================================
// The register: tags, serials
// =====================================================================================================

describe('registering assets', () => {
  it('numbers tags per category from one series, also when requests race', async () => {
    const c = await company('Series', 1);
    const l1 = await mk(c.hr);
    const l2 = await mk(c.hr);
    const m1 = ok(await post(c.hr, '/hrms/assets', { category: 'mobile', brand: 'Redmi', model: 'Note' }), 201);
    expect([l1.tag, l2.tag, m1.tag]).toEqual(['AST-LAP-001', 'AST-LAP-002', 'AST-MOB-001']);
    const batch = await Promise.all(Array.from({ length: 10 }, () => post(c.hr, '/hrms/assets', { category: 'vehicle', name: 'Van', serial: serial('VAN') })));
    expect(batch.map((r) => r.status)).toEqual(Array(10).fill(201));
    const tags = batch.map((r) => r.body.data.tag).sort();
    expect(new Set(tags).size).toBe(10);
    expect(tags).toEqual(Array.from({ length: 10 }, (_, i) => `AST-VEH-${String(i + 1).padStart(3, '0')}`));
    expect(l1).toMatchObject({ status: 'available', condition: 'good', categoryLabel: 'Laptop', sample: false });
  });

  it('knows thirteen categories, each with its own code, and an accessory needs a serial number', async () => {
    expect(CATEGORIES).toHaveLength(13);
    expect(new Set(CATEGORIES.map((c) => c.code)).size).toBe(13);
    expect(Object.fromEntries(CATEGORIES.map((c) => [c.key, c.code]))).toMatchObject({ laptop: 'LAP', desktop: 'DSK', mobile: 'MOB', id_card: 'IDC', access_card: 'ACC', accessory: 'ACS', sim_card: 'SIM', vehicle: 'VEH', tool: 'TOL', furniture: 'FUR', software_licence: 'LIC', office_key: 'KEY', testing_equipment: 'TST' });
    const noSerial = await post(A.hr, '/hrms/assets', { category: 'accessory', name: 'Mouse' });
    expect(noSerial.status).toBe(400);
    expect(noSerial.body.error.message).toMatch(/needs a serial number/);
    expect((await post(A.hr, '/hrms/assets', { category: 'toaster', name: 'x' })).status).toBe(422);
    expect((await post(A.hr, '/hrms/assets', { category: 'tool' })).status).toBe(400); // nothing to tell it apart by
    expect((await post(A.hr, '/hrms/assets', { category: 'tool', name: 'Drill', purchaseDate: ymd(1) })).status).toBe(422);
    expect((await post(A.hr, '/hrms/assets', { category: 'tool', name: 'Drill', purchaseDate: ymd(-10), warrantyExpiry: ymd(-20) })).status).toBe(400);
    expect((await post(A.hr, '/hrms/assets', { category: 'tool', name: 'Drill', branchId: NOBODY })).status).toBe(400);
    const priced = ok(await post(A.hr, '/hrms/assets', { category: 'tool', name: 'Priced drill', purchaseValue: 1234.5 }), 201);
    expect(priced.purchaseValuePaise).toBe(123450); // integer paise
  });

  it('refuses a serial number used before, whatever its spacing or case, and lets another company use it', async () => {
    const s = serial('DUP');
    const first = await mk(A.hr, { serial: s });
    for (const again of [s, s.toLowerCase(), `${s.slice(0, 5)} ${s.slice(5)}`]) {
      const dup = await post(A.hr, '/hrms/assets', { category: 'mobile', brand: 'X', model: 'Y', serial: again });
      expect(dup.status, again).toBe(409);
      expect(dup.body.error.message).toContain(first.tag);
    }
    const second = await mk(A.hr);
    const edit = await patch(A.hr, `/hrms/assets/${second.id}`, { serial: s });
    expect(edit.status).toBe(409);
    expect((await patch(A.hr, `/hrms/assets/${first.id}`, { serial: s, notes: 'Same serial, same asset' })).status).toBe(200);
    // Six requests with one new serial: one wins.
    const fresh = serial('RACE');
    const race = await Promise.all(Array.from({ length: 6 }, () => post(A.hr, '/hrms/assets', { category: 'laptop', brand: 'HP', model: 'Race', serial: fresh })));
    expect(race.filter((r) => r.status === 201)).toHaveLength(1);
    expect(race.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await Asset.countDocuments({ tenantId: A.tenantId, serialKey: fresh.toLowerCase() }).setOptions(X)).toBe(1);
    // Another company may use the same serial; two assets with none at all are fine.
    expect((await post(otherHr, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: s })).status).toBe(201);
    expect((await post(A.hr, '/hrms/assets', { category: 'mobile', name: 'Phone one' })).status).toBe(201);
    expect((await post(A.hr, '/hrms/assets', { category: 'mobile', name: 'Phone two' })).status).toBe(201);
  });

  it('edits the details of an asset, never its category, status or holder; a retired asset is frozen', async () => {
    const a = await mk(A.hr, { condition: 'good', warrantyExpiry: ymd(100) });
    expect((await patch(A.hr, `/hrms/assets/${a.id}`, {})).status).toBe(400);
    const saved = ok(await patch(A.hr, `/hrms/assets/${a.id}`, { location: 'Store room', condition: 'fair', purchaseValue: 500 }));
    expect(saved).toMatchObject({ location: 'Store room', condition: 'fair', purchaseValuePaise: 50000, category: 'laptop', status: 'available' });
    const hist = await history(A.hr, a.id);
    expect(hist.items.map((e) => e.type)).toEqual(expect.arrayContaining(['condition_changed', 'edited', 'registered']));
    const extra = ok(await patch(A.hr, `/hrms/assets/${a.id}`, { category: 'mobile', status: 'retired', assignedTo: emp()[0].id, notes: 'Just a note' }));
    expect(extra).toMatchObject({ category: 'laptop', status: 'available', assignedTo: null, notes: 'Just a note' });
    ok(await setStatus(A.hr, a, 'retired', 'Sold for scrap'));
    const frozen = await patch(A.hr, `/hrms/assets/${a.id}`, { notes: 'Late edit' });
    expect(frozen.status).toBe(409);
    expect(frozen.body.error.message).toMatch(/retired/);
  });

  it('lists with filters, a search and a count of every status', async () => {
    const c = await company('Lists', 2);
    const a = await mk(c.hr, { brand: 'Lenovo', model: 'ThinkPad X1', condition: 'poor', location: 'Pune' });
    const b = ok(await post(c.hr, '/hrms/assets', { category: 'mobile', brand: 'Samsung', model: 'Galaxy', serial: serial('MB'), warrantyExpiry: ymd(20) }), 201);
    await holds(c.hr, b, c.emps[0]);
    const all = ok(await get(c.hr, '/hrms/assets'));
    expect(all.items.map((i) => i.tag)).toEqual([a.tag, b.tag]);
    expect(all.counts).toMatchObject({ available: 1, assigned: 1, total: 2 });
    expect(all.options.categories).toHaveLength(13);
    expect(ok(await get(c.hr, '/hrms/assets', { q: 'thinkpad' })).items.map((i) => i.id)).toEqual([a.id]);
    expect(ok(await get(c.hr, '/hrms/assets', { status: 'assigned' })).items.map((i) => i.id)).toEqual([b.id]);
    expect(ok(await get(c.hr, '/hrms/assets', { category: 'laptop' })).items.map((i) => i.id)).toEqual([a.id]);
    expect(ok(await get(c.hr, '/hrms/assets', { condition: 'poor' })).items.map((i) => i.id)).toEqual([a.id]);
    expect(ok(await get(c.hr, '/hrms/assets', { assigneeId: c.emps[0].id })).items.map((i) => i.id)).toEqual([b.id]);
    expect(ok(await get(c.hr, '/hrms/assets', { warranty: 'expiring' })).items.map((i) => i.id)).toEqual([b.id]);
    expect((await get(c.hr, '/hrms/assets', { status: 'sold' })).status).toBe(422);
    const paged = await get(c.hr, '/hrms/assets', { limit: 1, page: 2 });
    expect(paged.body.data.items.map((i) => i.id)).toEqual([b.id]);
    expect(paged.body.meta).toMatchObject({ total: 2, page: 2, limit: 1, pages: 2 });
  });
});

// =====================================================================================================
// Assigning
// =====================================================================================================

describe('assigning an asset', () => {
  it('hands an available asset to an active employee, atomically, with a handover form in their vault', async () => {
    const a = await mk(A.hr);
    const e = emp()[0];
    const loan = await holds(A.hr, a, e, { accessories: ['Charger', 'charger', ' Laptop bag '], conditionOut: 'good', expectedReturn: ymd(30), note: 'For the site visits' });
    expect(loan).toMatchObject({ status: 'active', open: true, conditionOut: 'good', accessoriesOut: ['Charger', 'Laptop bag'], expectedReturn: ymd(30), note: 'For the site visits' });
    expect(loan.asset).toMatchObject({ id: a.id, tag: a.tag });
    expect(loan.employee.id).toBe(e.id);
    expect(loan.handoverForm).toMatchObject({ stored: true, version: 1 });
    expect(loan.handover).toMatchObject({ formStored: true });
    expect(loan.acknowledgement.acknowledged).toBe(false);
    const after = await getAsset(A.hr, a.id);
    expect(after).toMatchObject({ status: 'assigned' });
    expect(after.assignedTo.id).toBe(e.id);
    expect(after.currentAssignment.id).toBe(loan.id);
    // The form is in the employee's vault, as a document of type "other", approved and not released to the employee.
    const doc = await EmployeeDocument.findOne({ tenantId: A.tenantId, userId: e.id, title: `Asset handover ${a.tag}` }).setOptions(X).lean();
    expect(doc).toMatchObject({ type: 'other', source: 'generated', status: 'approved', currentVersion: 1 });
    expect(String(doc._id)).toBe(String(loan.handover.documentId));
    expect(doc.releasedAt || null).toBeNull();
  });

  it('makes a real PDF with the tag, the employee and two signature lines, opened through the audited opener', async () => {
    const a = await mk(A.hr, { brand: 'Dell', model: 'Latitude 5440' });
    const e = emp()[1];
    const loan = await holds(A.hr, a, e, { accessories: ['Charger'] });
    const opened = ok(await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`));
    expect(opened.url).toMatch(/^\/api\/v1\/files\/\w+\/raw\?exp=\d+&sig=/);
    expect(opened.expiresInSeconds).toBeLessThanOrEqual(300);
    const raw = await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`);
    expect(raw.headers['cache-control']).toMatch(/no-store/);
    const bytes = (await fetchUrl(opened.url)).body;
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const text = pdfText(bytes);
    for (const needle of [a.tag, 'Asset Handover Form', 'Latitude 5440', 'Charger', 'Employee signature (received by)', 'HR signature (issued by)']) expect(text).toContain(needle);
    const who = await User.findById(e.id).setOptions(X).lean();
    expect(text).toContain(who.name);
    expect(text).toContain('belongs to the company');
    // The look is written to the audit log.
    expect(await AuditLog.countDocuments({ tenantId: A.tenantId, action: 'hrms.document.open', summary: new RegExp(`Asset handover ${a.tag}`) }).setOptions(X)).toBeGreaterThanOrEqual(1);
    // Making it again adds a version; the opener gives the newest.
    const again = ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/handover`), 201);
    expect(again.form).toMatchObject({ stored: true, version: 2 });
    const doc = await EmployeeDocument.findOne({ tenantId: A.tenantId, userId: e.id, title: `Asset handover ${a.tag}` }).setOptions(X).lean();
    expect(doc.currentVersion).toBe(2);
    // The return form does not exist until a return is recorded.
    expect((await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`, { stage: 'return' })).status).toBe(404);
    expect((await post(A.hr, `/hrms/assets/assignments/${loan.id}/handover`, {}).query({ stage: 'return' })).status).toBe(409);
    // The company's own terms replace the standard ones.
    ok(await put(A.hr, '/hrms/assets/settings', { handoverTerms: 'These custom terms are the company own wording.' }));
    ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/handover`), 201);
    const custom = pdfText((await fetchUrl(ok(await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`)).url)).body);
    expect(custom).toContain('custom terms are the company own wording');
    expect(custom).not.toContain('belongs to the company');
    ok(await put(A.hr, '/hrms/assets/settings', { handoverTerms: '' }));
  });

  it('records the assignment even when the form cannot be made (a name the PDF font cannot print)', async () => {
    const tamil = await addMember(A.org, 'staff');
    await User.updateOne({ _id: tamil.id }, { $set: { name: 'த Kumar' } }).setOptions(X);
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, tamil);
    expect(loan.handoverForm.stored).toBe(false);
    expect(loan.handoverForm.reason).toMatch(/letters the PDF font cannot print/);
    expect(loan.handover.formStored).toBe(false);
    expect((await getAsset(A.hr, a.id)).status).toBe('assigned');
    expect((await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`)).status).toBe(404);
  });

  it('lets exactly one of several simultaneous assignments win', async () => {
    const a = await mk(A.hr);
    const people = [...emp(), dan];
    const res = await Promise.all(people.map((p) => post(A.hr, `/hrms/assets/${a.id}/assign`, { userId: p.id })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    const losers = res.filter((r) => r.status !== 201);
    expect(losers.map((r) => r.status)).toEqual(Array(people.length - 1).fill(409));
    for (const r of losers) expect(r.body.error.message).toMatch(/already assigned/);
    const winner = people[res.findIndex((r) => r.status === 201)];
    const asset = await Asset.findById(a.id).setOptions(X).lean();
    expect(String(asset.assignedTo)).toBe(winner.id);
    expect(await AssetAssignment.countDocuments({ tenantId: A.tenantId, assetId: a.id }).setOptions(X)).toBe(1);
    expect(await AssetAssignment.countDocuments({ tenantId: A.tenantId, assetId: a.id, open: true }).setOptions(X)).toBe(1);
  });

  it('refuses an asset that is not available, and a person who is not an active employee of this company', async () => {
    const e = emp()[0];
    const held = await mk(A.hr);
    await holds(A.hr, held, e);
    const second = await post(A.hr, `/hrms/assets/${held.id}/assign`, { userId: emp()[1].id });
    expect(second.status).toBe(409);
    expect(second.body.error.message).toMatch(/already assigned to/);
    const states = {};
    for (const to of ['retired', 'quarantine', 'missing']) {
      states[to] = await mk(A.hr);
      ok(await setStatus(A.hr, states[to], to));
    }
    states.under_repair = await mk(A.hr);
    ok(await post(A.hr, `/hrms/assets/${states.under_repair.id}/repairs`, { issue: 'Does not switch on' }), 201);
    const why = { retired: /retired asset can never be assigned/, quarantine: /quarantine/, missing: /marked missing/, under_repair: /under repair/ };
    for (const [state, a] of Object.entries(states)) {
      const r = await post(A.hr, `/hrms/assets/${a.id}/assign`, { userId: e.id });
      expect(r.status, state).toBe(409);
      expect(r.body.error.message, state).toMatch(why[state]);
      expect((await getAsset(A.hr, a.id)).status, state).toBe(state);
    }
    // People: a partner login and another company's person are strangers; a disabled employee is refused.
    const free = await mk(A.hr);
    for (const id of [partnerUserId, otherHr.id, NOBODY]) expect((await post(A.hr, `/hrms/assets/${free.id}/assign`, { userId: id })).status, id).toBe(404);
    await User.updateOne({ _id: dan.id }, { $set: { status: 'disabled' } }).setOptions(X);
    const gone = await post(A.hr, `/hrms/assets/${free.id}/assign`, { userId: dan.id });
    expect(gone.status).toBe(400);
    expect(gone.body.error.message).toMatch(/not an active employee/);
    await User.updateOne({ _id: dan.id }, { $set: { status: 'active' } }).setOptions(X);
    expect((await post(A.hr, `/hrms/assets/${free.id}/assign`, { userId: emp()[0].id, expectedReturn: ymd(-1) })).status).toBe(422);
    expect((await getAsset(A.hr, free.id)).status).toBe('available');
    expect(await AssetAssignment.countDocuments({ tenantId: A.tenantId, assetId: free.id }).setOptions(X)).toBe(0);
  });

  it('puts the asset back when a step after the flip fails (a photograph that is not for assets)', async () => {
    const a = await mk(A.hr);
    const wrong = ok(await upload(A.hr, { purpose: 'hr.doc' }), 201);
    const r = await post(A.hr, `/hrms/assets/${a.id}/assign`, { userId: emp()[0].id, photos: [wrong.id] });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/not uploaded for this purpose/);
    expect((await getAsset(A.hr, a.id)).status).toBe('available');
    expect(await AssetAssignment.countDocuments({ tenantId: A.tenantId, assetId: a.id }).setOptions(X)).toBe(0);
    expect((await FileObject.findById(wrong.id).setOptions(X).lean()).ref?.id || null).toBeNull();
  });

  it('an assigned asset leaves its holder only by a return, a repair or by being marked missing', async () => {
    const a = await mk(A.hr);
    await holds(A.hr, a, emp()[0]);
    for (const to of ['available', 'quarantine', 'retired']) {
      const r = await setStatus(A.hr, a, to);
      expect(r.status, to).toBe(409);
      expect(r.body.error.message).toMatch(/recording its return/);
    }
    expect((await getAsset(A.hr, a.id)).status).toBe('assigned');
    const lost = await setStatus(A.hr, a, 'missing', 'The employee cannot find it');
    expect(lost.status).toBe(200);
    expect(lost.body.data).toMatchObject({ status: 'missing' });
    expect(lost.body.data.lastAssignedTo.id).toBe(emp()[0].id);
    expect(lost.body.data.assignedTo).toBeNull();
    // The loan is closed as lost and still names the holder.
    const loan = await AssetAssignment.findOne({ tenantId: A.tenantId, assetId: a.id }).setOptions(X).lean();
    expect(loan).toMatchObject({ status: 'closed', open: false, closedReason: 'missing' });
    // Found again: available, and the history says so.
    ok(await setStatus(A.hr, a, 'available', 'Found in the car'));
    expect(ok(await get(A.hr, `/hrms/assets/${a.id}/history`, { type: 'found' })).items).toHaveLength(1);
  });
});

// =====================================================================================================
// The signed copy
// =====================================================================================================

describe('acknowledging the handover and return forms', () => {
  it('takes the signed scan as the HR person own upload, once, and checks the file', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    const ack = (body) => post(A.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'handover', ...body });
    expect((await ack({})).status).toBe(400); // neither a scan nor a note
    expect((await ack({ note: 'x' })).status).toBe(400);
    const wrongPurpose = ok(await upload(A.hr, { purpose: 'hr.doc', type: 'application/pdf', name: 'a.pdf', data: PDF_BYTES }), 201);
    const r1 = await ack({ fileId: wrongPurpose.id });
    expect(r1.status).toBe(400);
    expect(r1.body.error.message).toMatch(/not uploaded for this purpose/);
    const theirs = ok(await upload(A.hr2, { purpose: 'hr.asset', type: 'application/pdf', name: 'b.pdf', data: PDF_BYTES }), 201);
    const r2 = await ack({ fileId: theirs.id });
    expect(r2.status).toBe(400);
    expect(r2.body.error.message).toMatch(/uploaded/);
    const text = ok(await upload(A.hr, { purpose: 'hr.asset', type: 'text/plain', name: 'c.txt', data: Buffer.from('plain') }), 201);
    expect((await ack({ fileId: text.id })).status).toBe(400);
    const liar = ok(await upload(A.hr, { purpose: 'hr.asset', type: 'application/pdf', name: 'd.pdf', data: Buffer.from('this is not a pdf at all') }), 201);
    const r3 = await ack({ fileId: liar.id });
    expect(r3.status).toBe(400);
    expect(r3.body.error.message).toMatch(/not what its type says/);
    expect((await FileObject.findById(liar.id).setOptions(X).lean()).ref?.id || null).toBeNull();
    // A good scan.
    const scan = ok(await upload(A.hr, { purpose: 'hr.asset', type: 'application/pdf', name: 'signed.pdf', data: PDF_BYTES }), 201);
    const done = ok(await ack({ fileId: scan.id }));
    expect(done.acknowledgement).toMatchObject({ acknowledged: true, mode: 'signed_copy', hasScan: true });
    expect(done.files.signedCopy).toMatchObject({ id: scan.id, name: 'signed.pdf', mime: 'application/pdf' });
    expect(JSON.stringify(done.files)).not.toMatch(/url|sig=/);
    const f = await FileObject.findById(scan.id).setOptions(X).lean();
    expect(f.ref).toMatchObject({ kind: 'AssetAssignment' });
    expect(String(f.ref.id)).toBe(loan.id);
    // Once only: a second scan is refused and stays unattached.
    const another = ok(await upload(A.hr, { purpose: 'hr.asset', type: 'application/pdf', name: 'e.pdf', data: PDF_BYTES }), 201);
    expect((await ack({ fileId: another.id })).status).toBe(409);
    expect((await FileObject.findById(another.id).setOptions(X).lean()).ref?.id || null).toBeNull();
    // A file already on a record cannot be used again for another assignment.
    const b = await mk(A.hr);
    const loan2 = await holds(A.hr, b, emp()[1]);
    const reuse = await post(A.hr, `/hrms/assets/assignments/${loan2.id}/acknowledge`, { stage: 'handover', fileId: scan.id });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error.message).toMatch(/already attached/);
    // The return form cannot be acknowledged before a return is recorded.
    expect((await post(A.hr, `/hrms/assets/assignments/${loan2.id}/acknowledge`, { stage: 'return', note: 'Signed on return' })).status).toBe(409);
  });

  it('records an acknowledgment without a scan only with a note, and says so in the audit', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    const done = ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'handover', note: 'The employee is on leave and signs on return' }));
    expect(done.acknowledgement).toMatchObject({ acknowledged: true, mode: 'recorded', hasScan: false, note: 'The employee is on leave and signs on return' });
    const row = await AuditLog.findOne({ tenantId: A.tenantId, action: 'hrms.asset.acknowledge', entityId: a.id }).setOptions(X).lean();
    expect(row.summary).toMatch(/WITHOUT a signed copy/);
    // The return form is acknowledged the same way once the return is recorded, separately.
    ok(await record(A.hr, loan, { conditionIn: 'good', serialSeen: a.serial, outcome: 'available' }), 201);
    const ret = ok(await post(A.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'return', note: 'Signed at the desk' }));
    expect(ret.return.acknowledgement).toMatchObject({ acknowledged: true, mode: 'recorded' });
    expect(ret.acknowledgement.note).toBe('The employee is on leave and signs on return');
    expect((await post(A.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'return', note: 'Again' })).status).toBe(409);
  });
});

// =====================================================================================================
// Returning
// =====================================================================================================

describe('returning an asset', () => {
  it('records the inspection against the handover condition and waits for a second person', async () => {
    const s = serial('RET');
    const a = await mk(A.hr, { serial: s });
    const e = emp()[0];
    const loan = await holds(A.hr, a, e, { accessories: ['Charger', 'Laptop bag'], conditionOut: 'new' });
    const rec = (body) => record(A.hr, loan, { outcome: 'available', ...body });
    const noNote = await rec({ conditionIn: 'fair', accessoriesReturned: ['Charger'], serialSeen: s });
    expect(noNote.status).toBe(400);
    expect(noNote.body.error.message).toMatch(/Say what changed/);
    const unknown = await rec({ conditionIn: 'fair', accessoriesReturned: ['Charger', 'Mouse'], serialSeen: s, note: 'x notes' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.message).toMatch(/Not on the handover list: Mouse/);
    const noSerial = await rec({ conditionIn: 'new', accessoriesReturned: ['Charger', 'Laptop bag'] });
    expect(noSerial.status).toBe(400);
    expect(noSerial.body.error.message).toMatch(/serial number/);
    expect((await rec({ accessoriesReturned: ['Charger'], serialSeen: s })).status).toBe(400); // no condition
    const done = ok(await rec({ conditionIn: 'fair', accessoriesReturned: ['charger'], serialSeen: s.toLowerCase(), note: 'Scratches on the lid; the bag was not returned' }), 201);
    expect(done.status).toBe('return_pending');
    expect(done.return).toMatchObject({
      conditionIn: 'fair', accessoriesReturned: ['Charger'], missing: ['Laptop bag'], serialVerified: true, outcome: 'available',
      comparison: { conditionOut: 'new', conditionIn: 'fair', change: 'worse', worse: true },
    });
    expect(done.return.recordedBy.id).toBe(A.hr.id);
    expect(done.returnForm).toMatchObject({ stored: true });
    // The asset is still with the employee until the return is approved.
    expect(await getAsset(A.hr, a.id)).toMatchObject({ status: 'assigned' });
    expect((await rec({ conditionIn: 'fair', serialSeen: s, note: 'Again please' })).status).toBe(409);
    const doc = await EmployeeDocument.findOne({ tenantId: A.tenantId, userId: e.id, title: `Asset return ${a.tag}` }).setOptions(X).lean();
    expect(doc).toMatchObject({ type: 'other', status: 'approved' });
    const text = pdfText((await fetchUrl(ok(await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`, { stage: 'return' })).url)).body);
    for (const needle of [a.tag, 'Asset Return Form', 'Laptop bag', 'Scratches on the lid', 'HR signature (received and inspected by)']) expect(text).toContain(needle);
    // A second person approves; the person who recorded it cannot.
    const own = await post(A.hr, `/hrms/assets/assignments/${loan.id}/approve-return`);
    expect(own.status).toBe(403);
    expect(own.body.error.message).toMatch(/cannot approve/);
    const approved = ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`, { note: 'Checked at the desk' }));
    expect(approved).toMatchObject({ status: 'closed', open: false, assetStatus: { status: 'available' } });
    expect(approved.return.approvedBy.id).toBe(A.hr2.id);
    const asset = await getAsset(A.hr, a.id);
    expect(asset).toMatchObject({ status: 'available', condition: 'fair', assignedTo: null });
    expect(asset.lastAssignedTo.id).toBe(e.id);
    expect((await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`)).status).toBe(409);
    expect((await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: s })).status).toBe(409);
    // HR was not told about their own recording; the other HR people were; the employee was told nothing.
    const told = async (user) => Notification.countDocuments({ tenantId: A.tenantId, userId: user.id, type: 'hrms.asset.return' }).setOptions(X);
    expect(await told(A.hr)).toBe(0);
    expect(await told(A.hr2)).toBeGreaterThanOrEqual(1);
    expect(await told(A.admin)).toBeGreaterThanOrEqual(1);
  });

  it('lets the Super Admin approve a return they recorded themselves', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[1]);
    ok(await record(A.admin, loan, { conditionIn: 'good', serialSeen: a.serial, outcome: 'available' }), 201);
    expect((await post(A.admin, `/hrms/assets/assignments/${loan.id}/approve-return`)).status).toBe(200);
    expect((await getAsset(A.hr, a.id)).status).toBe('available');
  });

  it('moves the asset to the outcome the approval gives, and keeps the last holder', async () => {
    const e = emp()[0];
    const make = async (body) => {
      const a = await mk(A.hr);
      const loan = await holds(A.hr, a, e);
      ok(await record(A.hr, loan, { serialSeen: a.serial, note: 'As inspected', ...body }), 201);
      return { a, loan };
    };
    const approve = async (loan, body = {}) => ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`, body));
    // available
    let x = await make({ conditionIn: 'good', outcome: 'available' });
    await approve(x.loan);
    expect(await getAsset(A.hr, x.a.id)).toMatchObject({ status: 'available', condition: 'good' });
    // repair: a repair request is opened, the asset is under repair
    x = await make({ conditionIn: 'poor', outcome: 'repair' });
    const rep = await approve(x.loan);
    expect(rep.assetStatus.status).toBe('under_repair');
    expect(rep.repairId).toBeTruthy();
    const repair = ok(await get(A.hr, `/hrms/assets/repairs/${rep.repairId}`));
    expect(repair).toMatchObject({ status: 'requested', open: true, previousStatus: 'available' });
    expect(repair.issue).toMatch(/Returned by/);
    ok(await post(A.hr, `/hrms/assets/repairs/${rep.repairId}/start`, { provider: 'Service centre' }));
    ok(await post(A.hr, `/hrms/assets/repairs/${rep.repairId}/complete`, { conditionAfter: 'good' }));
    expect(await getAsset(A.hr, x.a.id)).toMatchObject({ status: 'available', condition: 'good' });
    // quarantine, and the approver may change what was proposed, saying why (a note of 5 letters, checked on the server: see hrms-hardening-rules.test.js)
    x = await make({ conditionIn: 'fair', outcome: 'available' });
    expect((await post(A.hr2, `/hrms/assets/assignments/${x.loan.id}/approve-return`, { outcome: 'quarantine' })).status).toBe(422);
    expect((await approve(x.loan, { outcome: 'quarantine', note: 'Battery looks swollen' })).assetStatus.status).toBe('quarantine');
    // retired
    x = await make({ conditionIn: 'damaged', outcome: 'retired' });
    await approve(x.loan);
    const retired = await getAsset(A.hr, x.a.id);
    expect(retired).toMatchObject({ status: 'retired' });
    expect(retired.retiredAt).toBeTruthy();
    expect((await post(A.hr, `/hrms/assets/${x.a.id}/assign`, { userId: e.id })).status).toBe(409);
    // missing: no inspection is possible, the holder stays on record
    const lostAsset = await mk(A.hr);
    const lostLoan = await holds(A.hr, lostAsset, e, { accessories: ['Charger'] });
    expect((await record(A.hr, lostLoan, { outcome: 'missing' })).status).toBe(400); // say how it was lost
    ok(await record(A.hr, lostLoan, { outcome: 'missing', note: 'Lost on a site visit' }), 201);
    const lost = await approve(lostLoan);
    expect(lost.assetStatus.status).toBe('missing');
    const lostNow = await getAsset(A.hr, lostAsset.id);
    expect(lostNow).toMatchObject({ status: 'missing', assignedTo: null });
    expect(lostNow.lastAssignedTo.id).toBe(e.id);
    expect((await AssetAssignment.findById(lostLoan.id).setOptions(X).lean()).closedReason).toBe('missing');
    // A damaged asset cannot go straight back to stock.
    const dmg = await mk(A.hr);
    const dmgLoan = await holds(A.hr, dmg, e);
    const refused = await record(A.hr, dmgLoan, { conditionIn: 'damaged', outcome: 'available', serialSeen: dmg.serial, note: 'Dropped' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/damaged asset cannot go straight back/);
    const withParts = await record(A.hr, dmgLoan, { conditionIn: 'good', damaged: ['Screen'], outcome: 'available', serialSeen: dmg.serial, note: 'Screen cracked' });
    expect(withParts.status).toBe(400);
  });

  it('refuses an approval of an outcome that was changed to available for a damaged asset, and needs a note for a serial that does not match', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    ok(await record(A.hr, loan, { conditionIn: 'damaged', outcome: 'repair', serialSeen: a.serial, note: 'Dropped in the rain' }), 201);
    const bad = await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`, { outcome: 'available' });
    expect(bad.status).toBe(400);
    const b = await mk(A.hr);
    const loan2 = await holds(A.hr, b, emp()[0]);
    const mismatch = ok(await record(A.hr, loan2, { conditionIn: 'good', outcome: 'available', serialSeen: 'SOMETHING-ELSE', note: 'The sticker looks different' }), 201);
    expect(mismatch.return.serialVerified).toBe(false);
    expect((await post(A.hr2, `/hrms/assets/assignments/${loan2.id}/approve-return`)).status).toBe(400);
    expect((await post(A.hr2, `/hrms/assets/assignments/${loan2.id}/approve-return`, { note: 'Checked: the sticker was replaced' })).status).toBe(200);
  });

  it('tells the screen how many letters an approver\'s note needs when the outcome is changed, and refuses a shorter one', async () => {
    const { limits } = ok(await get(A.hr, '/hrms/assets', { limit: 1 })).options;
    expect(limits).toMatchObject({ approvalNoteChanged: 5, approvalNoteMismatch: 3 });
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial, note: 'As inspected' }), 201);
    const approveAs = (body) => post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`, body);
    const short = await approveAs({ outcome: 'quarantine', note: 'x'.repeat(limits.approvalNoteChanged - 1) });
    expect(short.status).toBe(422);
    expect(short.body.error.message).toContain(`at least ${limits.approvalNoteChanged} letters`);
    expect((await approveAs({ outcome: 'quarantine', note: 'y'.repeat(limits.approvalNoteChanged) })).status).toBe(200);
  });

  it('sends a return back for another inspection', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial }), 201);
    expect((await post(A.hr2, `/hrms/assets/assignments/${loan.id}/reject-return`, { reason: '' })).status).toBe(422);
    const back = ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/reject-return`, { reason: 'The charger was not checked' }));
    expect(back).toMatchObject({ status: 'active', open: true, return: null });
    expect(back.rejections).toHaveLength(1);
    expect(back.rejections[0]).toMatchObject({ reason: 'The charger was not checked' });
    expect(await getAsset(A.hr, a.id)).toMatchObject({ status: 'assigned' });
    expect((await post(A.hr2, `/hrms/assets/assignments/${loan.id}/reject-return`, { reason: 'Again' })).status).toBe(409);
    ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial }), 201);
    ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    expect((await getAsset(A.hr, a.id)).status).toBe('available');
  });

  it('lets only one of two simultaneous approvals through', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial }), 201);
    const res = await Promise.all([post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`), post(A.admin, `/hrms/assets/assignments/${loan.id}/approve-return`)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await AssetEvent.countDocuments({ tenantId: A.tenantId, assetId: a.id, type: 'return_approved' }).setOptions(X)).toBe(1);
  });

  it('does not record a return while the asset is away for repair, and does not repair it while a return waits', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    const r = ok(await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Keyboard keys are stuck' }), 201);
    const blocked = await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/under repair/);
    ok(await post(A.hr, `/hrms/assets/repairs/${r.id}/cancel`, { reason: 'It works after a clean' }));
    ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial }), 201);
    const waiting = await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Again' });
    expect(waiting.status).toBe(409);
    expect(waiting.body.error.message).toMatch(/waiting for approval/);
  });

  it('lists assignments with counts and filters', async () => {
    const c = await company('Loans', 2);
    const a = await mk(c.hr);
    const b = await mk(c.hr);
    const l1 = await holds(c.hr, a, c.emps[0], { expectedReturn: ymd(5) });
    const l2 = await holds(c.hr, b, c.emps[1]);
    await AssetAssignment.updateOne({ _id: l1.id }, { $set: { expectedReturn: ymd(-3) } }).setOptions(X);
    ok(await record(c.hr, l2, { conditionIn: 'good', outcome: 'available', serialSeen: b.serial }), 201);
    const all = ok(await get(c.hr, '/hrms/assets/assignments'));
    expect(all.items).toHaveLength(2);
    expect(all.counts).toEqual({ holding: 2, returnPending: 1, unacknowledged: 2, overdue: 1 });
    expect(ok(await get(c.hr, '/hrms/assets/assignments', { overdue: true })).items.map((i) => i.id)).toEqual([l1.id]);
    expect(ok(await get(c.hr, '/hrms/assets/assignments', { status: 'return_pending' })).items.map((i) => i.id)).toEqual([l2.id]);
    expect(ok(await get(c.hr, '/hrms/assets/assignments', { userId: c.emps[0].id })).items.map((i) => i.id)).toEqual([l1.id]);
    expect(ok(await get(c.hr, '/hrms/assets/assignments', { q: b.tag })).items.map((i) => i.id)).toEqual([l2.id]);
    expect(ok(await get(c.hr, '/hrms/assets/assignments')).items.find((i) => i.id === l1.id).overdue).toBe(true);
    // Only handovers still open and not acknowledged count: one acknowledged, the other closed without.
    ok(await post(c.hr, `/hrms/assets/assignments/${l1.id}/acknowledge`, { stage: 'handover', note: 'Signed on paper' }));
    expect(ok(await get(c.hr, '/hrms/assets/assignments', { unacknowledged: true })).items.map((i) => i.id)).toEqual([l2.id]);
    ok(await post(c.hr2, `/hrms/assets/assignments/${l2.id}/approve-return`));
    const after = ok(await get(c.hr, '/hrms/assets/assignments'));
    expect(after.counts).toEqual({ holding: 1, returnPending: 0, unacknowledged: 0, overdue: 1 });
    expect(ok(await get(c.hr, '/hrms/assets/assignments', { unacknowledged: true })).items).toEqual([]);
  });
});

// =====================================================================================================
// Repairs
// =====================================================================================================

describe('repair and maintenance', () => {
  it('runs a repair from request to completion with a temporary replacement, and gives the asset back to its holder', async () => {
    const e = emp()[0];
    const a = await mk(A.hr, { warrantyExpiry: ymd(60) });
    const loan = await holds(A.hr, a, e, { accessories: ['Charger'] });
    const spare = await mk(A.hr);
    const raised = ok(await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'The screen is cracked', warrantyService: true }), 201);
    expect(raised).toMatchObject({ status: 'requested', open: true, previousStatus: 'assigned', underWarranty: true, warrantyService: true });
    expect(raised.heldBy.id).toBe(e.id);
    expect(await getAsset(A.hr, a.id)).toMatchObject({ status: 'under_repair' });
    expect((await getAssignment(A.hr, loan.id)).status).toBe('active'); // it is still theirs
    const again = await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Twice' });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/already under repair/);
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/complete`, { conditionAfter: 'good' })).body.error.message).toMatch(/Start the repair first/);
    const started = ok(await post(A.hr, `/hrms/assets/repairs/${raised.id}/start`, { provider: 'Authorised service centre', expectedBack: ymd(7) }));
    expect(started).toMatchObject({ status: 'in_repair', provider: 'Authorised service centre', expectedBack: ymd(7) });
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/start`, { provider: 'Again' })).status).toBe(409);
    // A replacement that is not available is refused, and the repair is left free for another.
    const busy = await mk(A.hr);
    await holds(A.hr, busy, emp()[1]);
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/replacement`, { assetId: busy.id })).status).toBe(409);
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/replacement`, { assetId: a.id })).status).toBe(400);
    expect((await AssetRepair.findById(raised.id).setOptions(X).lean()).temporaryReplacementAssetId || null).toBeNull();
    const temp = ok(await post(A.hr, `/hrms/assets/repairs/${raised.id}/replacement`, { assetId: spare.id, expectedReturn: ymd(10) }), 201);
    expect(temp).toMatchObject({ status: 'active', expectedReturn: ymd(10) });
    expect(temp.employee.id).toBe(e.id);
    expect(temp.note).toBe(`Temporary replacement for ${a.tag}`);
    expect(await getAsset(A.hr, spare.id)).toMatchObject({ status: 'assigned' });
    const spare2 = await mk(A.hr);
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/replacement`, { assetId: spare2.id })).status).toBe(409);
    expect(ok(await get(A.hr, `/hrms/assets/repairs/${raised.id}`))).toMatchObject({ temporaryReplacementAssetId: spare.id, temporaryAssignmentId: temp.id });
    const done = ok(await post(A.hr, `/hrms/assets/repairs/${raised.id}/complete`, { conditionAfter: 'good', cost: 1250.5, note: 'New panel fitted' }));
    expect(done).toMatchObject({ status: 'completed', open: false, costPaise: 125050, conditionAfter: 'good' });
    expect(done.returnedTo.id).toBe(e.id);
    expect(done.temporaryReplacementStillOut).toMatchObject({ tag: spare.tag });
    expect(await getAsset(A.hr, a.id)).toMatchObject({ status: 'assigned', condition: 'good' });
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/complete`, { conditionAfter: 'good' })).status).toBe(409);
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/cancel`, { reason: 'Too late now' })).status).toBe(409);
    const list = ok(await get(A.hr, '/hrms/assets/repairs', { q: a.tag }));
    expect(list.items.map((r) => r.id)).toEqual([raised.id]);
    expect(list.completedCostPaise).toBeGreaterThanOrEqual(125050);
    const events = (await history(A.hr, a.id)).items.map((x) => x.type);
    expect(events).toEqual(expect.arrayContaining(['repair_requested', 'repair_started', 'repair_completed']));
    expect((await post(A.hr, `/hrms/assets/repairs/${raised.id}/complete`, { conditionAfter: 'good', cost: -5 })).status).toBe(422);
  });

  it('cancels a repair and puts the asset back exactly as it was; a quarantined one is mended to available', async () => {
    const a = await mk(A.hr);
    const r = ok(await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Does not charge', provider: 'Local shop' }), 201);
    expect(r.provider).toBe('Local shop');
    expect(ok(await post(A.hr, `/hrms/assets/repairs/${r.id}/cancel`, { reason: 'The charger was faulty' })).status).toBe('cancelled');
    expect((await getAsset(A.hr, a.id)).status).toBe('available');
    const q = await mk(A.hr);
    ok(await setStatus(A.hr, q, 'quarantine'));
    const rq = ok(await post(A.hr, `/hrms/assets/${q.id}/repairs`, { issue: 'Reads wrongly' }), 201);
    ok(await post(A.hr, `/hrms/assets/repairs/${rq.id}/cancel`, { reason: 'Not worth it' }));
    expect((await getAsset(A.hr, q.id)).status).toBe('quarantine');
    const rq2 = ok(await post(A.hr, `/hrms/assets/${q.id}/repairs`, { issue: 'Reads wrongly' }), 201);
    ok(await post(A.hr, `/hrms/assets/repairs/${rq2.id}/start`, { provider: 'Calibration lab' }));
    ok(await post(A.hr, `/hrms/assets/repairs/${rq2.id}/complete`, { conditionAfter: 'good' }));
    expect((await getAsset(A.hr, q.id)).status).toBe('available');
    // An asset nobody holds has nobody to give a replacement to; a retired or missing one is not repaired.
    const lone = ok(await post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Again' }), 201);
    const spare = await mk(A.hr);
    expect((await post(A.hr, `/hrms/assets/repairs/${lone.id}/replacement`, { assetId: spare.id })).body.error.message).toMatch(/nobody to give a replacement to/);
    const gone = await mk(A.hr);
    ok(await setStatus(A.hr, gone, 'retired'));
    expect((await post(A.hr, `/hrms/assets/${gone.id}/repairs`, { issue: 'Old' })).status).toBe(409);
    const lost = await mk(A.hr);
    ok(await setStatus(A.hr, lost, 'missing'));
    expect((await post(A.hr, `/hrms/assets/${lost.id}/repairs`, { issue: 'Lost' })).body.error.message).toMatch(/missing asset cannot be repaired/);
  });

  it('lets only one of two simultaneous repair requests through', async () => {
    const a = await mk(A.hr);
    const res = await Promise.all([post(A.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'One' }), post(A.hr2, `/hrms/assets/${a.id}/repairs`, { issue: 'Two' })]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await AssetRepair.countDocuments({ tenantId: A.tenantId, assetId: a.id, open: true }).setOptions(X)).toBe(1);
  });
});

// =====================================================================================================
// History and the audit trail
// =====================================================================================================

describe('history', () => {
  it('writes an entry and an audit row for every state change, newest first', async () => {
    const a = await mk(A.hr);
    const loan = await holds(A.hr, a, emp()[0]);
    await post(A.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'handover', note: 'Signed on paper' });
    ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', serialSeen: a.serial }), 201);
    ok(await post(A.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    ok(await setStatus(A.hr, a, 'quarantine'));
    const h = await history(A.hr, a.id);
    expect(h.items.map((e) => e.type)).toEqual(['moved', 'return_approved', 'return_recorded', 'acknowledged', 'assigned', 'registered']);
    const times = h.items.map((e) => Date.parse(e.at));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    expect(h.items.find((e) => e.type === 'assigned').user.id).toBe(emp()[0].id);
    expect(h.asset).toMatchObject({ id: a.id, tag: a.tag, status: 'quarantine' });
    expect(ok(await get(A.hr, `/hrms/assets/${a.id}/history`, { type: 'assigned' })).items).toHaveLength(1);
    expect((await get(A.hr, `/hrms/assets/${a.id}/history`, { type: 'nonsense' })).status).toBe(422);
    const rows = await AuditLog.find({ tenantId: A.tenantId, entityId: a.id }).setOptions(X).lean();
    expect(rows.map((r) => r.action).sort()).toEqual(['hrms.asset.acknowledge', 'hrms.asset.assign', 'hrms.asset.move', 'hrms.asset.register', 'hrms.asset.return.approve', 'hrms.asset.return.record']);
    const detail = await getAsset(A.hr, a.id);
    expect(detail.historyTotal).toBe(6);
    expect(detail.assignments).toHaveLength(1);
  });
});

// =====================================================================================================
// Files
// =====================================================================================================

describe('photographs and the files of an asset', () => {
  it('keeps them confidential: metadata in lists, one audited opener with a five-minute link', async () => {
    const photo = ok(await upload(A.hr, {}), 201);
    const a = await mk(A.hr, { photos: [photo.id] });
    const detail = await getAsset(A.hr, a.id);
    expect(detail.photos).toEqual([expect.objectContaining({ id: photo.id, mime: 'image/png' })]);
    expect(JSON.stringify(detail)).not.toMatch(/"url"|sig=/);
    expect(JSON.stringify(ok(await get(A.hr, '/hrms/assets', { q: a.tag }))).includes('sig=')).toBe(false);
    expect(ok(await get(A.hr, '/hrms/assets', { q: a.tag })).items.find((i) => i.id === a.id).photoCount).toBe(1);
    // The generic file route never gives a link to a confidential file, to HR or anybody else.
    // HR and the Super Admin are sent to the asset's own route (403); an ordinary employee is told it does not exist (404), so ids are not confirmed.
    for (const who of [A.hr, A.admin]) expect((await get(who, `/files/${photo.id}`)).status).toBe(403);
    expect((await get(emp()[0], `/files/${photo.id}`)).status).toBe(404);
    const opened = await get(A.hr, `/hrms/assets/${a.id}/files/${photo.id}`);
    expect(opened.status).toBe(200);
    expect(opened.headers['cache-control']).toMatch(/no-store/);
    expect(opened.body.data.expiresInSeconds).toBeLessThanOrEqual(300);
    expect((await fetchUrl(opened.body.data.url)).status).toBe(200);
    expect(await AuditLog.countDocuments({ tenantId: A.tenantId, action: 'hrms.asset.file', entityId: a.id }).setOptions(X)).toBe(1);
    expect((await get(emp()[0], `/hrms/assets/${a.id}/files/${photo.id}`)).status).toBe(403);
    expect((await get(otherHr, `/hrms/assets/${a.id}/files/${photo.id}`)).status).toBe(404);
    // A file of another asset is not found through this one.
    const b = await mk(A.hr);
    expect((await get(A.hr, `/hrms/assets/${b.id}/files/${photo.id}`)).status).toBe(404);
  });

  it('adds and removes photographs with the same checks as every other upload', async () => {
    const a = await mk(A.hr);
    const good = ok(await upload(A.hr, {}), 201);
    const wrongPurpose = ok(await upload(A.hr, { purpose: 'hr.doc' }), 201);
    const pdf = ok(await upload(A.hr, { type: 'application/pdf', name: 'x.pdf', data: PDF_BYTES }), 201);
    const others = ok(await upload(A.hr2, {}), 201);
    expect((await post(A.hr, `/hrms/assets/${a.id}/photos`, { fileIds: [wrongPurpose.id] })).status).toBe(400);
    expect((await post(A.hr, `/hrms/assets/${a.id}/photos`, { fileIds: [pdf.id] })).status).toBe(400);
    expect((await post(A.hr, `/hrms/assets/${a.id}/photos`, { fileIds: [others.id] })).status).toBe(400);
    expect((await post(A.hr, `/hrms/assets/${a.id}/photos`, { fileIds: [NOBODY] })).status).toBe(400);
    const added = ok(await post(A.hr, `/hrms/assets/${a.id}/photos`, { fileIds: [good.id] }), 201);
    expect(added.photos).toHaveLength(1);
    // Already attached: refused, for this or any other asset.
    const b = await mk(A.hr);
    expect((await post(A.hr, `/hrms/assets/${b.id}/photos`, { fileIds: [good.id] })).status).toBe(400);
    const removed = ok(await call(A.hr, 'delete', `/hrms/assets/${a.id}/photos/${good.id}`));
    expect(removed.photos).toEqual([]);
    expect((await FileObject.findById(good.id).setOptions({ crossTenant: true, withDeleted: true }).lean()).deletedAt).toBeTruthy();
    expect((await call(A.hr, 'delete', `/hrms/assets/${a.id}/photos/${good.id}`)).status).toBe(404);
    expect((await get(A.hr, `/hrms/assets/${a.id}/files/${good.id}`)).status).toBe(404);
  });
});

// =====================================================================================================
// Settings
// =====================================================================================================

describe('settings', () => {
  it('start from the defaults, are the company own once saved, and are audited', async () => {
    const c = await company('Settings', 1);
    const first = ok(await get(c.hr, '/hrms/assets/settings'));
    expect(first).toMatchObject({ salvagePercent: 5, warrantyAlertDays: [60, 30, 7], repairCostPercent: 50, repeatRepairCount: 3, handoverTerms: '' });
    expect(first.usefulLifeYears).toMatchObject({ laptop: 4, mobile: 3, id_card: null });
    expect(first.own).toMatchObject({ salvagePercent: false, warrantyAlertDays: false });
    expect(first.standardTerms.length).toBeGreaterThan(2);
    expect(first.categories).toHaveLength(13);
    for (const bad of [{ warrantyAlertDays: [0] }, { warrantyAlertDays: [400] }, { warrantyAlertDays: [] }, { salvagePercent: 101 }, { usefulLifeYears: { laptop: 0 } }, { usefulLifeYears: { toaster: 3 } }, { repairCostPercent: 0 }, { repeatRepairCount: 1 }, { warrantyAlertDays: [1, 2, 3, 4, 5, 6] }]) {
      expect((await put(c.hr, '/hrms/assets/settings', bad)).status, JSON.stringify(bad)).toBe(422);
    }
    const unprintable = await put(c.hr, '/hrms/assets/settings', { handoverTerms: 'Terms with த letters' });
    expect(unprintable.status).toBe(422);
    expect(unprintable.body.error.message).toMatch(/letters the printed form cannot show/);
    const saved = ok(await put(c.hr, '/hrms/assets/settings', { salvagePercent: 10, warrantyAlertDays: [15, 90], usefulLifeYears: { laptop: 3, id_card: 2 }, repairCostPercent: 40, repeatRepairCount: 4 }));
    expect(saved).toMatchObject({ salvagePercent: 10, warrantyAlertDays: [90, 15], repairCostPercent: 40, repeatRepairCount: 4 });
    expect(saved.usefulLifeYears).toMatchObject({ laptop: 3, id_card: 2, mobile: 3 });
    expect(saved.own).toMatchObject({ salvagePercent: true, warrantyAlertDays: true });
    // A later save of one thing keeps the rest; null puts a category back to its default.
    const more = ok(await put(c.hr, '/hrms/assets/settings', { usefulLifeYears: { laptop: null } }));
    expect(more.usefulLifeYears.laptop).toBe(4);
    expect(more.salvagePercent).toBe(10);
    expect(await AuditLog.countDocuments({ tenantId: c.tenantId, action: 'hrms.assets.settings' }).setOptions(X)).toBe(2);
    expect((await put(c.hr2, '/hrms/assets/settings', { salvagePercent: 7 })).status).toBe(200);
    expect((await put(emp()[0], '/hrms/assets/settings', { salvagePercent: 7 })).status).toBe(403);
  });
});

// =====================================================================================================
// Warranty
// =====================================================================================================

describe('warranty alerts', () => {
  it('tells HR once per asset per window, never the employee, and starts over when the date changes', async () => {
    const c = await company('Warranty', 2);
    const near = await mk(c.hr, { warrantyExpiry: ymd(25), purchaseDate: ymd(-300) });
    await mk(c.hr, { warrantyExpiry: ymd(100) });
    await mk(c.hr, { warrantyExpiry: ymd(-3) });
    const retired = await mk(c.hr, { warrantyExpiry: ymd(10) });
    ok(await setStatus(c.hr, retired, 'retired'));
    await holds(c.hr, near, c.emps[0]); // held by an employee: they are still told nothing
    const tenantId = new mongoose.Types.ObjectId(c.tenantId);
    const run = (now) => tenantStore.run({ tenantId }, () => runWarrantyAlerts({ tenantId, now }));
    const told = (who, extra = {}) => Notification.find({ tenantId, userId: who.id, type: 'hrms.asset.warranty', ...extra }).setOptions(X).lean();

    const first = await run(new Date());
    expect(first).toEqual({ assets: 1, notified: 1 });
    for (const who of [c.hr, c.hr2, c.admin]) {
      const rows = await told(who);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ link: `/hrms/assets?asset=${near.id}` });
      expect(rows[0].title).toContain(near.tag);
      expect(rows[0].body).toMatch(/in 25 days/);
    }
    expect(await told(c.emps[0])).toHaveLength(0);
    expect(await told(c.emps[1])).toHaveLength(0);
    // Run again, and again: nothing more.
    expect(await run(new Date())).toEqual({ assets: 1, notified: 0 });
    expect(await run(new Date(Date.now() + 3_600_000))).toEqual({ assets: 1, notified: 0 });
    expect(await told(c.hr)).toHaveLength(1);
    // Twenty days later it is inside the 7-day window: one more notice, once.
    const later = new Date(Date.now() + 20 * 864e5);
    expect(await run(later)).toEqual({ assets: 1, notified: 1 });
    expect(await run(later)).toEqual({ assets: 1, notified: 0 });
    expect(await told(c.hr)).toHaveLength(2);
    expect((await Asset.findById(near.id).setOptions(X).lean()).warrantyNotified).toMatchObject({ window: 7, expiry: ymd(25) });
    // A new date starts the windows over.
    ok(await patch(c.hr, `/hrms/assets/${near.id}`, { warrantyExpiry: ymd(28) }));
    expect(await run(new Date())).toEqual({ assets: 1, notified: 1 });
    expect(await told(c.hr)).toHaveLength(3);
    // No employee ever sees a notification about assets, and nobody is told about a retired one.
    expect(await Notification.countDocuments({ tenantId, userId: { $in: c.emps.map((e) => e.id) }, type: /^hrms\.asset/ }).setOptions(X)).toBe(0);
    expect(await Notification.countDocuments({ tenantId, type: 'hrms.asset.warranty', body: new RegExp(retired.tag) }).setOptions(X)).toBe(0);
  });

  it('follows the windows the company sets, and says nothing when nobody holds hrms.manage to tell', async () => {
    const c = await company('Windows', 1);
    const soon = await mk(c.hr, { warrantyExpiry: ymd(8) });
    ok(await put(c.hr, '/hrms/assets/settings', { warrantyAlertDays: [10] }));
    const tenantId = new mongoose.Types.ObjectId(c.tenantId);
    const run = (now) => tenantStore.run({ tenantId }, () => runWarrantyAlerts({ tenantId, now }));
    expect((await run(new Date())).notified).toBe(1);
    const farther = await mk(c.hr, { warrantyExpiry: ymd(25) });
    expect((await run(new Date())).notified).toBe(0); // 25 days is outside the only window, 10
    ok(await put(c.hr, '/hrms/assets/settings', { warrantyAlertDays: [30] }));
    expect((await run(new Date())).notified).toBe(1);
    const rows = await Notification.find({ tenantId, userId: c.hr.id, type: 'hrms.asset.warranty' }).setOptions(X).lean();
    expect(rows.map((r) => r.link).sort()).toEqual([`/hrms/assets?asset=${soon.id}`, `/hrms/assets?asset=${farther.id}`].sort());
    // The report and the dashboard use the same windows.
    const dash = ok(await get(c.hr, '/hrms/assets/dashboard'));
    expect(dash.warranty.windows).toEqual([{ days: 30, within: 2 }]);
    expect(warrantyOf(ymd(8), ymd(), [30]).window).toBe(30);
    expect(warrantyOf(ymd(40), ymd(), [30])).toMatchObject({ state: 'valid', window: null, daysLeft: 40 });
    expect(warrantyOf(null, ymd(), [30])).toMatchObject({ state: 'none' });
  });
});

// =====================================================================================================
// Reports
// =====================================================================================================

describe('the dashboard, the reconciliation and the physical audit', () => {
  let D;
  let d;
  beforeAll(async () => {
    D = await company('Dashboard', 3);
    d = {};
    d.d1 = await mk(D.hr, { warrantyExpiry: ymd(20) });
    d.d2 = await mk(D.hr);
    d.d3 = await mk(D.hr);
    d.d4 = ok(await post(D.hr, '/hrms/assets', { category: 'mobile', brand: 'Samsung', model: 'A34', serial: serial('MB') }), 201);
    d.d5 = ok(await post(D.hr, '/hrms/assets', { category: 'mobile', brand: 'Redmi', model: 'Note', serial: serial('MB') }), 201);
    d.d6 = ok(await post(D.hr, '/hrms/assets', { category: 'tool', name: 'Crimping tool' }), 201);
    d.d7 = ok(await post(D.hr, '/hrms/assets', { category: 'tool', name: 'Old drill' }), 201);
    d.d8 = ok(await post(D.hr, '/hrms/assets', { category: 'testing_equipment', name: 'Multimeter', serial: serial('TS') }), 201);
    d.d9 = await mk(D.hr, { warrantyExpiry: ymd(-5) });
    d.loan3 = await holds(D.hr, d.d3, D.emps[0], { expectedReturn: ymd(2) });
    await AssetAssignment.updateOne({ _id: d.loan3.id }, { $set: { expectedReturn: ymd(-4) } }).setOptions(X);
    d.loan4 = await holds(D.hr, d.d4, D.emps[1]);
    ok(await record(D.hr, d.loan4, { conditionIn: 'good', outcome: 'available', serialSeen: d.d4.serial }), 201);
    ok(await post(D.hr, `/hrms/assets/${d.d5.id}/repairs`, { issue: 'Does not switch on' }), 201);
    ok(await setStatus(D.hr, d.d6, 'missing'));
    ok(await setStatus(D.hr, d.d7, 'retired'));
    ok(await setStatus(D.hr, d.d8, 'quarantine'));
  });

  it('shows counts that equal the data', async () => {
    const dash = ok(await get(D.hr, '/hrms/assets/dashboard'));
    expect(dash.counts).toEqual({ available: 3, assigned: 2, under_repair: 1, missing: 1, quarantine: 1, retired: 1, total: 9 });
    expect(dash.byCategory.map((c) => [c.key, c.total])).toEqual([['laptop', 4], ['mobile', 2], ['tool', 2], ['testing_equipment', 1]]);
    expect(dash.attention).toMatchObject({ openRepairs: 1, returnsWaitingApproval: 1, overdueReturns: 1, handoversNotAcknowledged: 2, openAudits: 0, missing: 1, quarantine: 1 });
    expect(dash.warranty).toMatchObject({ expiring: 1, expired: 1 });
    expect(dash.warranty.windows).toEqual([{ days: 7, within: 0 }, { days: 30, within: 1 }, { days: 60, within: 1 }]);
    expect(dash.holding).toBe(2);
    // The same numbers, straight from the database.
    for (const [status, n] of Object.entries(dash.counts).filter(([k]) => k !== 'total')) {
      expect(await Asset.countDocuments({ tenantId: D.tenantId, status }).setOptions(X), status).toBe(n);
    }
    expect(await AssetAssignment.countDocuments({ tenantId: D.tenantId, open: true }).setOptions(X)).toBe(dash.holding);
    // Acknowledging a handover changes the number.
    ok(await post(D.hr, `/hrms/assets/assignments/${d.loan3.id}/acknowledge`, { stage: 'handover', note: 'Signed on paper' }));
    expect(ok(await get(D.hr, '/hrms/assets/dashboard')).attention.handoversNotAcknowledged).toBe(1);
    // One branch only: nothing is in a branch, so nothing.
    const branch = ok(await post(D.org, '/branches', { name: 'East' }), 201).id;
    expect(ok(await get(D.hr, '/hrms/assets/dashboard', { branchId: branch })).counts.total).toBe(0);
  });

  it('reports condition, warranty and the assets of one employee', async () => {
    const cond = ok(await get(D.hr, '/hrms/assets/condition-report'));
    expect(cond.total).toBe(8); // the retired one is out of use
    expect(cond.totals).toMatchObject({ good: 8, poor: 0 });
    expect(cond.byCategory.find((c) => c.key === 'laptop')).toMatchObject({ total: 4, byCondition: { good: 4 } });
    const w = await get(D.hr, '/hrms/assets/warranty');
    expect(w.body.data.items.map((i) => i.id)).toEqual([d.d9.id, d.d1.id]);
    expect(w.body.data.items.map((i) => i.warranty.state)).toEqual(['expired', 'expiring']);
    expect(w.body.data.items[1].warranty).toMatchObject({ daysLeft: 20, window: 30 });
    expect(w.body.data.counts).toEqual({ expiring: 1, expired: 1 });
    expect(ok(await get(D.hr, '/hrms/assets/warranty', { state: 'expired' })).items.map((i) => i.id)).toEqual([d.d9.id]);
    expect(ok(await get(D.hr, '/hrms/assets/warranty', { state: 'expiring', within: 10 })).items).toEqual([]);
    const mine = ok(await get(D.hr, `/hrms/employees/${D.emps[0].id}/assets`));
    expect(mine.current.map((a) => a.asset.id)).toEqual([d.d3.id]);
    expect(mine.counts).toEqual({ holding: 1, missing: 0, returned: 0 });
    expect(mine.employee.id).toBe(D.emps[0].id);
  });

  it('reconciles what the system says an employee holds, and audits the look', async () => {
    const r = ok(await get(D.hr, '/hrms/assets/reconcile', { userId: D.emps[0].id }));
    expect(r.holds).toHaveLength(1);
    expect(r.holds[0]).toMatchObject({ asset: { id: d.d3.id, serial: d.d3.serial }, overdue: true, assignmentStatus: 'active' });
    expect(r.missing).toEqual([]);
    expect(r.note).toMatch(/compare the serial numbers/);
    expect(await AuditLog.countDocuments({ tenantId: D.tenantId, action: 'hrms.asset.reconcile' }).setOptions(X)).toBe(1);
    expect((await get(D.hr, '/hrms/assets/reconcile', { userId: partnerUserId })).status).toBe(404);
    expect((await get(D.hr, '/hrms/assets/reconcile')).status).toBe(422);
  });

  it('runs a physical audit: marks, a closing summary, and a missing flip only when HR asks for it', async () => {
    const empty = await post(D.hr, '/hrms/assets/audits', { scope: 'category', category: 'vehicle' });
    expect(empty.status).toBe(409);
    expect((await post(D.hr, '/hrms/assets/audits', { scope: 'category' })).status).toBe(400);
    expect((await post(D.hr, '/hrms/assets/audits', { scope: 'branch' })).status).toBe(400);
    const run = ok(await post(D.hr, '/hrms/assets/audits', { scope: 'all', title: 'Year end count' }), 201);
    expect(run).toMatchObject({ title: 'Year end count', status: 'open', scope: 'all' });
    expect(run.counts).toMatchObject({ total: 8, notChecked: 8 }); // the retired asset is not counted
    expect(run.lines.find((l) => l.assetId === d.d3.id)).toMatchObject({ expectedStatus: 'assigned', expectedAssignee: { id: D.emps[0].id } });
    const marks = (list) => put(D.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: list });
    expect((await marks([{ assetId: d.d7.id, result: 'found' }])).status).toBe(400); // not part of this audit
    expect((await marks([{ assetId: NOBODY, result: 'found' }])).status).toBe(400);
    expect((await marks([{ assetId: d.d8.id, result: 'wrong_place' }])).status).toBe(400); // say where
    expect((await marks([{ assetId: d.d9.id, result: 'damaged', note: ' ' }])).status).toBe(400);
    expect((await marks([{ assetId: d.d1.id, result: 'broken' }])).status).toBe(422);
    const marked = ok(await marks([
      { assetId: d.d1.id, result: 'found' }, { assetId: d.d2.id, result: 'missing' }, { assetId: d.d3.id, result: 'missing', note: 'Not at the desk' },
      { assetId: d.d5.id, result: 'missing' }, { assetId: d.d6.id, result: 'found', note: 'In the van' },
      { assetId: d.d8.id, result: 'wrong_place', note: 'Found in the store room' }, { assetId: d.d9.id, result: 'damaged', note: 'Cracked case' },
    ]));
    expect(marked.counts).toMatchObject({ found: 2, missing: 3, wrongPlace: 1, damaged: 1, notChecked: 1 });
    expect(marked.progress).toMatchObject({ checked: 7, percent: 88 });
    // Nothing about any asset changed yet.
    expect((await getAsset(D.hr, d.d2.id)).status).toBe('available');
    // Two people marking at the same moment: both marks are kept.
    const two = await Promise.all([marks([{ assetId: d.d1.id, result: 'damaged', note: 'A dent' }]), put(D.hr2, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: d.d4.id, result: 'found' }] })]);
    expect(two.map((r) => r.status)).toEqual([200, 200]);
    const lines = ok(await get(D.hr, `/hrms/assets/audits/${run.id}`, { limit: 200 })).lines;
    expect(lines.find((l) => l.assetId === d.d1.id).result).toBe('damaged');
    expect(lines.find((l) => l.assetId === d.d4.id).result).toBe('found');
    expect(ok(await get(D.hr, `/hrms/assets/audits/${run.id}`, { result: 'missing' })).lines).toHaveLength(3);
    expect(ok(await get(D.hr, `/hrms/assets/audits/${run.id}`, { q: d.d6.tag })).lines).toHaveLength(1);
    ok(await marks([{ assetId: d.d1.id, result: 'found' }]));
    // Close, and apply.
    const closed = ok(await post(D.hr, `/hrms/assets/audits/${run.id}/close`, { applyMissing: true, applyFound: true }));
    expect(closed).toMatchObject({ status: 'closed', summary: { total: 8, found: 3, missing: 3, wrongPlace: 1, damaged: 1, notChecked: 0 } });
    expect(closed.applied.missing.sort()).toEqual([d.d2.tag, d.d3.tag].sort());
    expect(closed.applied.found).toEqual([d.d6.tag]);
    expect(closed.applied.skipped).toEqual([{ tag: d.d5.tag, reason: expect.stringMatching(/under repair/) }]);
    expect(await getAsset(D.hr, d.d2.id)).toMatchObject({ status: 'missing' });
    const lost = await getAsset(D.hr, d.d3.id); // an assigned asset: the holder stays on record
    expect(lost).toMatchObject({ status: 'missing', assignedTo: null });
    expect(lost.lastAssignedTo.id).toBe(D.emps[0].id);
    expect((await AssetAssignment.findById(d.loan3.id).setOptions(X).lean())).toMatchObject({ status: 'closed', open: false, closedReason: 'missing' });
    expect((await getAsset(D.hr, d.d6.id)).status).toBe('available'); // found again
    expect((await getAsset(D.hr, d.d5.id)).status).toBe('under_repair');
    expect((await history(D.hr, d.d2.id)).items.map((e) => e.type)).toEqual(expect.arrayContaining(['audited', 'marked_missing']));
    expect((await history(D.hr, d.d6.id)).items.map((e) => e.type)).toEqual(expect.arrayContaining(['audited', 'found']));
    expect(await AuditLog.countDocuments({ tenantId: D.tenantId, action: 'hrms.asset.audit.close' }).setOptions(X)).toBe(1);
    // A closed run is final.
    expect((await marks([{ assetId: d.d1.id, result: 'missing' }])).status).toBe(409);
    expect((await post(D.hr, `/hrms/assets/audits/${run.id}/close`, {})).status).toBe(409);
    expect(ok(await get(D.hr, '/hrms/assets/dashboard')).attention.openAudits).toBe(0);
    // The employee's reconciliation now lists it as missing.
    expect(ok(await get(D.hr, '/hrms/assets/reconcile', { userId: D.emps[0].id })).missing.map((m) => m.id)).toEqual([d.d3.id]);
  });

  it('closes a run without changing any asset unless asked, scoped to a category, and lists the runs', async () => {
    const run = ok(await post(D.hr, '/hrms/assets/audits', { scope: 'category', category: 'tool' }), 201);
    expect(run.counts.total).toBe(1); // the retired drill is not part of it
    expect(run.title).toMatch(/Asset audit of tool/);
    const open = ok(await get(D.hr, '/hrms/assets/audits'));
    expect(open.open).toBe(1);
    expect(open.items[0]).toMatchObject({ id: run.id, status: 'open', progress: { total: 1, checked: 0 } });
    ok(await put(D.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: d.d6.id, result: 'missing' }] }));
    ok(await post(D.hr, `/hrms/assets/audits/${run.id}/close`, {}));
    expect((await getAsset(D.hr, d.d6.id)).status).toBe('available');
    const all = ok(await get(D.hr, '/hrms/assets/audits'));
    expect(all.items).toHaveLength(2);
    expect(all.items.every((i) => i.status === 'closed')).toBe(true);
    expect(ok(await get(D.hr, '/hrms/assets/audits', { status: 'open' })).items).toEqual([]);
    expect((await get(otherHr, `/hrms/assets/audits/${run.id}`)).status).toBe(404);
    expect((await put(otherHr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: d.d6.id, result: 'found' }] })).status).toBe(404);
    expect((await post(otherHr, `/hrms/assets/audits/${run.id}/close`, {})).status).toBe(404);
  });
});

describe('book value, the replacement plan and the service API', () => {
  let R;
  const r = {};
  beforeAll(async () => {
    R = await company('Plan', 3);
    // Two years old, 1,00,000 rupees, a laptop (four years of useful life by default).
    r.l1 = await mk(R.hr, { purchaseDate: ymd(-730), purchaseValue: 100000 });
    r.l2 = await mk(R.hr, { purchaseDate: ymd(-730), purchaseValue: 100000, usefulLifeYears: 2 });
    r.m1 = ok(await post(R.hr, '/hrms/assets', { category: 'mobile', brand: 'Redmi', model: 'Note' }), 201);
    r.c1 = ok(await post(R.hr, '/hrms/assets', { category: 'id_card', name: 'ID card', purchaseDate: ymd(-30), purchaseValue: 80 }), 201);
    r.old = await mk(R.hr, { purchaseDate: ymd(-1700), purchaseValue: 50000 });
    r.poor = ok(await post(R.hr, '/hrms/assets', { category: 'mobile', brand: 'Samsung', model: 'Old', condition: 'poor', purchaseDate: ymd(-100), purchaseValue: 15000 }), 201);
    r.oldPoor = await mk(R.hr, { purchaseDate: ymd(-1700), purchaseValue: 40000, condition: 'damaged' });
    r.often = ok(await post(R.hr, '/hrms/assets', { category: 'desktop', brand: 'Dell', model: 'OptiPlex', serial: serial('DK'), purchaseDate: ymd(-200), purchaseValue: 10000 }), 201);
    for (let i = 0; i < 3; i += 1) await repairCycle(R.hr, r.often, { cost: 100 });
    r.costly = ok(await post(R.hr, '/hrms/assets', { category: 'tool', name: 'Power tool', purchaseDate: ymd(-100), purchaseValue: 1000 }), 201);
    await repairCycle(R.hr, r.costly, { cost: 600 });
    r.gone = await mk(R.hr, { purchaseDate: ymd(-3000), purchaseValue: 30000, condition: 'poor' });
    ok(await setStatus(R.hr, r.gone, 'retired', 'Scrapped'));
    r.fine = await mk(R.hr, { purchaseDate: ymd(-30), purchaseValue: 90000 });
  });

  it('works the book value out as a straight-line estimate, by hand-checkable arithmetic', async () => {
    const detail = await getAsset(R.hr, r.l1.id);
    // 1,00,000 rupees = 10,000,000 paise; salvage 5% = 500,000; depreciable 9,500,000 over 1,460 days; 730 days used: half.
    expect(detail.bookValue).toMatchObject({
      estimate: true, method: 'straight_line', valuePaise: 5_250_000, salvagePaise: 500_000, depreciationPaise: 4_750_000, usefulLifeYears: 4, elapsedDays: 730, lifeDays: 1460, fullyDepreciated: false,
    });
    expect((await getAsset(R.hr, r.l2.id)).bookValue).toMatchObject({ valuePaise: 500_000, depreciationPaise: 9_500_000, fullyDepreciated: true, usefulLifeYears: 2 });
    expect((await getAsset(R.hr, r.m1.id)).bookValue).toMatchObject({ valuePaise: null, reason: 'No purchase value is recorded' });
    expect((await getAsset(R.hr, r.c1.id)).bookValue).toMatchObject({ valuePaise: null, reason: 'No useful life is set for this category' });
    const rep = ok(await get(R.hr, '/hrms/assets/book-value'));
    expect(rep).toMatchObject({ estimate: true, method: 'straight_line' });
    expect(rep.note).toMatch(/not posted to the accounts/);
    expect(rep.totals.assets).toBe(10); // everything but the retired asset
    const bv = rep.items.find((i) => i.id === r.l1.id).bookValue;
    expect(bv.valuePaise).toBe(5_250_000);
    const laptops = rep.byCategory.find((c) => c.key === 'laptop');
    expect(laptops.estimated).toBeGreaterThanOrEqual(2);
    // The pure function, with the company's own salvage percent: 10% of 10,000,000 is 1,000,000; (9,000,000 / 2) is 4,500,000.
    const settings = { usefulLifeYears: { laptop: 4 }, salvagePercent: 10 };
    expect(bookValueOf({ category: 'laptop', purchaseDate: ymd(-730), purchaseValuePaise: 10_000_000 }, ymd(), settings)).toMatchObject({ valuePaise: 5_500_000 });
    expect(bookValueOf({ category: 'laptop', purchaseDate: ymd(5), purchaseValuePaise: 10_000_000 }, ymd(), settings)).toMatchObject({ valuePaise: 10_000_000, elapsedDays: 0 });
    expect(daysBetween('2027-01-01', '2027-03-01')).toBe(59);
    // The company's settings change the number.
    ok(await put(R.hr, '/hrms/assets/settings', { salvagePercent: 10 }));
    expect((await getAsset(R.hr, r.l1.id)).bookValue.valuePaise).toBe(5_500_000);
    ok(await put(R.hr, '/hrms/assets/settings', { salvagePercent: 5 }));
  });

  it('says why each asset is in the replacement plan, from the records and the thresholds', async () => {
    const plan = ok(await get(R.hr, '/hrms/assets/replacement-plan'));
    expect(plan.estimate).toBe(true);
    expect(plan.thresholds).toMatchObject({ repeatRepairCount: 3, repairCostPercent: 50 });
    const reasons = Object.fromEntries(plan.items.map((i) => [i.id, i.reasons.map((x) => x.key)]));
    expect(reasons[r.old.id]).toEqual(['past_useful_life']);
    expect(reasons[r.poor.id]).toEqual(['poor_condition']);
    expect(reasons[r.oldPoor.id]).toEqual(['past_useful_life', 'poor_condition']);
    expect(reasons[r.l2.id]).toEqual(['past_useful_life']); // exactly its two years: the useful life has ended
    expect(reasons[r.often.id]).toEqual(['repeated_repairs']);
    expect(reasons[r.costly.id]).toEqual(['repair_cost']);
    for (const id of [r.l1.id, r.fine.id, r.gone.id, r.m1.id, r.c1.id]) expect(reasons[id], id).toBeUndefined();
    expect(plan.items[0].id).toBe(r.oldPoor.id); // two reasons first
    expect(plan.items.find((i) => i.id === r.often.id).reasons[0].text).toMatch(/Repaired 3 times/);
    expect(plan.items.find((i) => i.id === r.costly.id).reasons[0].text).toMatch(/60% of its purchase value.*above 50%/);
    expect(plan.items.find((i) => i.id === r.old.id).reasons[0].text).toMatch(/useful life of 4 years has ended/);
    // The reasons are read on the screen as worded here: the rupee sign and a day like 12 Mar 2024, not "Rs." and 2024-03-12 (the screens use the first everywhere else).
    const day = new Date(`${ymd(-1700)}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const oldText = plan.items.find((i) => i.id === r.old.id).reasons[0].text;
    expect(oldText).toMatch(new RegExp(`^Bought on ${day}, \\d+(\\.\\d)? years ago: `));
    expect(oldText).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    const costText = plan.items.find((i) => i.id === r.costly.id).reasons[0].text;
    expect(costText).toBe('Repairs have cost ₹600.00, 60% of its purchase value of ₹1,000.00 (flagged above 50%)');
    expect(costText).not.toMatch(/Rs\./);
    expect(plan.items.find((i) => i.id === r.often.id).repairs).toEqual({ count: 3, costPaise: 30_000 });
    expect(plan.counts).toEqual({ total: 6, past_useful_life: 3, poor_condition: 2, repeated_repairs: 1, repair_cost: 1 });
    expect(ok(await get(R.hr, '/hrms/assets/replacement-plan', { reason: 'poor_condition' })).items.map((i) => i.id).sort()).toEqual([r.poor.id, r.oldPoor.id].sort());
    expect(ok(await get(R.hr, '/hrms/assets/replacement-plan', { category: 'tool' })).items.map((i) => i.id)).toEqual([r.costly.id]);
    // The thresholds are the company's: three repairs is not enough once the rule says four.
    ok(await put(R.hr, '/hrms/assets/settings', { repeatRepairCount: 4 }));
    expect(ok(await get(R.hr, '/hrms/assets/replacement-plan')).items.find((i) => i.id === r.often.id)).toBeUndefined();
    ok(await put(R.hr, '/hrms/assets/settings', { repeatRepairCount: 3 }));
  });

  it('gives the exit phase what an employee holds, never turning a purchase value into a recovery', async () => {
    const e = R.emps[0];
    const ctx = await ctxOf(R.hr);
    const kept = await mk(R.hr, { purchaseValue: 45000 });
    const lostOne = await mk(R.hr, { purchaseValue: 12000 });
    const damaged = ok(await post(R.hr, '/hrms/assets', { category: 'mobile', brand: 'Moto', model: 'G', serial: serial('MG'), purchaseValue: 9000 }), 201);
    const noValue = ok(await post(R.hr, '/hrms/assets', { category: 'office_key', name: 'Store key' }), 201);
    await holds(R.hr, kept, e);
    const loanLost = await holds(R.hr, lostOne, e, { accessories: ['Charger'] });
    const loanDamaged = await holds(R.hr, damaged, e);
    await holds(R.hr, noValue, e);
    ok(await record(R.hr, loanLost, { outcome: 'missing', note: 'Lost on a site visit' }), 201);
    ok(await post(R.hr2, `/hrms/assets/assignments/${loanLost.id}/approve-return`));
    ok(await record(R.hr, loanDamaged, { conditionIn: 'damaged', damaged: ['Screen'], outcome: 'repair', serialSeen: damaged.serial, note: 'Dropped' }), 201);
    ok(await post(R.hr2, `/hrms/assets/assignments/${loanDamaged.id}/approve-return`));

    const outstanding = await inTenant(R, () => assetApi.outstandingForUser(ctx, e.id));
    expect(outstanding.map((o) => o.tag).sort()).toEqual([kept.tag, noValue.tag].sort());
    expect(outstanding[0]).toEqual({
      id: expect.any(String), assignmentId: expect.any(String), tag: expect.any(String), category: expect.any(String), categoryLabel: expect.any(String), name: expect.any(String),
      since: ymd(), expectedReturn: null, status: 'assigned',
    });
    const rows = await inTenant(R, () => assetApi.unreturnedOrDamagedForUser(ctx, e.id));
    const by = (tag) => rows.filter((x) => x.tag === tag);
    expect(by(kept.tag)).toEqual([expect.objectContaining({ state: 'unreturned', purchaseValuePaise: 4_500_000 })]);
    expect(by(noValue.tag)).toEqual([expect.objectContaining({ state: 'unreturned', purchaseValuePaise: null })]);
    expect(by(lostOne.tag)).toEqual([expect.objectContaining({ state: 'missing', purchaseValuePaise: 1_200_000 })]);
    expect(by(damaged.tag)).toEqual([expect.objectContaining({ state: 'damaged', purchaseValuePaise: 900_000 })]);
    expect(by(damaged.tag)[0].note).toMatch(/Screen/);
    // Information only: no row carries an amount to recover, and the note says so.
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['assignmentId', 'category', 'categoryLabel', 'id', 'name', 'note', 'purchaseValuePaise', 'state', 'tag']);
      expect(row.note).toMatch(/information only/);
    }
    expect(assetApi.RECOVERY_NOTICE).toMatch(/never an automatic recovery amount/);
    // Nothing was created anywhere: no advance, no deduction, no payroll record from reading it.
    expect(mongoose.models.Advance ? await mongoose.models.Advance.countDocuments({ tenantId: R.tenantId }).setOptions(X) : 0).toBe(0);
    // A person of another company, or nobody, holds nothing here.
    expect(await inTenant(R, () => assetApi.outstandingForUser(ctx, otherHr.id))).toEqual([]);
    expect(await inTenant(R, () => assetApi.unreturnedOrDamagedForUser(ctx, NOBODY))).toEqual([]);
    // The four clearance groups cover every category exactly once.
    expect(Object.keys(CLEARANCE_GROUPS)).toEqual(['laptop', 'mobile', 'id_card', 'keys_accessories']);
    expect(assetApi.CLEARANCE_GROUPS).toBe(CLEARANCE_GROUPS);
    expect(Object.values(CLEARANCE_GROUPS).flat().sort()).toEqual([...CATEGORY_KEYS].sort());
  });
});

// =====================================================================================================
// No leak to employees, and the demo seed
// =====================================================================================================

describe('what an employee never sees', () => {
  it('sends no notification about assets to the employee, whatever happens to their assets', async () => {
    const c = await company('Quiet', 2);
    const e = c.emps[0];
    const a = await mk(c.hr, { warrantyExpiry: ymd(5) });
    const loan = await holds(c.hr, a, e);
    ok(await post(c.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'Not working' }), 201);
    const tenantId = new mongoose.Types.ObjectId(c.tenantId);
    await tenantStore.run({ tenantId }, () => runWarrantyAlerts({ tenantId, now: new Date() }));
    const b = await mk(c.hr);
    const loanB = await holds(c.hr, b, e);
    ok(await record(c.hr, loanB, { conditionIn: 'good', outcome: 'missing', note: 'Lost' }), 201);
    ok(await post(c.hr2, `/hrms/assets/assignments/${loanB.id}/approve-return`));
    expect(loan.id).toBeTruthy();
    const mine = ok(await api.get(`${V}/notifications`).set(e.auth));
    expect(mine.items.filter((n) => /asset/i.test(`${n.type} ${n.title} ${n.body}`))).toEqual([]);
    expect(await Notification.countDocuments({ tenantId, userId: e.id }).setOptions(X)).toBe(0);
    // HR was told (the other HR person about the recorded return, and everyone about the warranty).
    expect(await Notification.countDocuments({ tenantId, userId: c.hr2.id, type: { $in: ['hrms.asset.return', 'hrms.asset.warranty'] } }).setOptions(X)).toBe(2);
    // The employee has no asset route at all, not even to read their own.
    for (const path of ['/hrms/assets', `/hrms/assets/${a.id}`, `/hrms/employees/${e.id}/assets`, '/hrms/assets/assignments']) expect((await get(e, path)).status, path).toBe(403);
  });
});

describe('the demo seed', () => {
  it('builds assets in every state once, all flagged as samples, through the same services', async () => {
    const c = await company('Seed', 0);
    const keys = ['hr', 'manager', 'sales', 'tech', 'staff', 'support'];
    const team = [];
    const tokens = new Map();
    for (const k of keys) {
      const m = k === 'hr' ? c.hr : await addMember(c.org, k === 'sales' ? 'sales_executive' : k === 'tech' ? 'technician' : 'staff');
      await User.updateOne({ _id: m.id }, { $set: { email: `${k}@demo.local` } }).setOptions(X);
      team.push({ _id: m.id, email: `${k}@demo.local` });
      tokens.set(String(m.id), m.token);
    }
    tokens.set(String(c.admin.id), c.admin.token);
    const users = { admin: { _id: c.admin.id, email: 'admin@demo.local' }, team };
    const ctxFor = (u) => buildContext(tokens.get(String(u._id)));
    await seedAssets({ users, ctxFor });
    const rows = await Asset.find({ tenantId: c.tenantId }).setOptions(X).lean();
    expect(rows.length).toBeGreaterThanOrEqual(12);
    expect(rows.every((a) => a.sample === true)).toBe(true);
    const status = (s) => rows.filter((a) => a.status === s).length;
    for (const s of ['available', 'assigned', 'under_repair', 'missing', 'quarantine', 'retired']) expect(status(s), s).toBeGreaterThanOrEqual(1);
    expect(new Set(rows.map((a) => a.category)).size).toBeGreaterThanOrEqual(10);
    for (const M of [AssetAssignment, AssetRepair, AssetEvent]) {
      const all = await M.find({ tenantId: c.tenantId }).setOptions(X).lean();
      expect(all.length).toBeGreaterThan(0);
      expect(all.every((x) => x.sample === true), M.modelName).toBe(true);
    }
    // One warranty ends within the month, one return waits, one loan is overdue, one handover is acknowledged.
    const dash = ok(await get(c.hr, '/hrms/assets/dashboard'));
    expect(dash.warranty.windows.find((w) => w.days === 30).within).toBeGreaterThanOrEqual(1);
    expect(dash.attention.returnsWaitingApproval).toBeGreaterThanOrEqual(1);
    expect(dash.attention.overdueReturns).toBeGreaterThanOrEqual(1);
    expect(await AssetAssignment.countDocuments({ tenantId: c.tenantId, acknowledgedAt: { $ne: null } }).setOptions(X)).toBeGreaterThanOrEqual(1);
    expect(await AssetRepair.countDocuments({ tenantId: c.tenantId, status: 'completed' }).setOptions(X)).toBeGreaterThanOrEqual(3);
    expect(ok(await get(c.hr, '/hrms/assets/replacement-plan')).counts.total).toBeGreaterThanOrEqual(1);
    // Run again: nothing is added.
    await seedAssets({ users, ctxFor });
    expect(await Asset.countDocuments({ tenantId: c.tenantId }).setOptions(X)).toBe(rows.length);
  });
});

describe('the one-open-record rules hold in the database itself', () => {
  it('refuses a second open assignment or a second open repair for an asset', async () => {
    const a = await mk(A.hr);
    await holds(A.hr, a, emp()[0]);
    await expect(AssetAssignment.create({
      tenantId: A.tenantId, assetId: a.id, assetTag: a.tag, userId: emp()[1].id, assignedOn: ymd(), assignedBy: A.hr.id, conditionOut: 'good', status: 'active', open: true,
    })).rejects.toMatchObject({ code: 11000 });
    const b = await mk(A.hr);
    ok(await post(A.hr, `/hrms/assets/${b.id}/repairs`, { issue: 'One' }), 201);
    await expect(AssetRepair.create({ tenantId: A.tenantId, assetId: b.id, assetTag: b.tag, previousStatus: 'available', raisedBy: A.hr.id, issue: 'Two', status: 'requested', open: true })).rejects.toMatchObject({ code: 11000 });
    await expect(Asset.create({ tenantId: A.tenantId, assetTag: a.tag, category: 'laptop', name: 'Same tag' })).rejects.toMatchObject({ code: 11000 });
  });
});

// =====================================================================================================
// Adversarial: what must not leak, and what a request may not set
// =====================================================================================================

describe('a backup and the older audit readers show nothing of the assets to someone who is not HR', () => {
  let T;
  const grant = async (o, who, perm) => {
    const base = ok(await get(o, `/users/${who.id}/features`));
    ok(await put(o, `/users/${who.id}/features`, { permissions: [...base.effective, perm] }));
  };
  const download = async (who) => {
    const r = await api.get(`${V}/backup/download`).set(who.auth).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    const z = unzipSync(new Uint8Array(r.body));
    const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
    return [
      Object.keys(z).join('\n'),
      ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
      ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
    ].join('\n');
  };
  beforeAll(async () => {
    T = await company('AssetLeaks', 2);
    T.finance = await addMember(T.org, 'finance');
    T.keeper = await addMember(T.org, 'sales_executive');
    await grant(T.org, T.keeper, 'settings.manage');
    T.auditor = await addMember(T.org, 'sales_executive');
    await grant(T.org, T.auditor, 'audit.view');
    const a = await mk(T.hr, { name: 'Kestrelbook', warrantyExpiry: ymd(5), notes: 'Plover sticker on the lid' });
    const loan = await holds(T.hr, a, T.emps[0]);
    ok(await record(T.hr, loan, { conditionIn: 'fair', outcome: 'repair', serialSeen: a.serial, note: 'Osprey scratch on the screen' }), 201);
    const rep = ok(await post(T.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    ok(await post(T.hr, `/hrms/assets/repairs/${rep.repairId}/start`, { provider: 'Falcon Services' }));
    const run = ok(await post(T.hr, '/hrms/assets/audits', { scope: 'all', title: 'Heron count' }), 201);
    ok(await post(T.hr, `/hrms/assets/audits/${run.id}/close`, {}));
    const tenantId = new mongoose.Types.ObjectId(T.tenantId);
    await tenantStore.run({ tenantId }, () => runWarrantyAlerts({ tenantId, now: new Date() }));
  });

  it('leaves the asset tables, the traces and the notices out of a backup for a downloader who is not HR', async () => {
    const markers = /Kestrelbook|Plover|Osprey|Falcon|Heron|hrms\.asset/;
    expect(await download(T.keeper)).not.toMatch(markers);
    const own = await download(T.admin);
    for (const word of ['Kestrelbook', 'Osprey', 'Falcon', 'Heron']) expect(own, word).toContain(word);
    // HR does not hold the backup permission, so the Super Admin's copy is the one to compare with: all of it is there.
    expect(await Notification.countDocuments({ tenantId: T.tenantId, type: 'hrms.asset.warranty' }).setOptions(X)).toBeGreaterThan(0);
  });

  it('keeps the traces out of the dashboard activity and the audit log viewer, and leaves them to the Super Admin', async () => {
    const dash = JSON.stringify(ok(await get(T.finance, '/dashboard')).activity);
    expect(dash).not.toMatch(/Kestrelbook|Osprey|hrms\.asset/);
    const viewer = JSON.stringify(ok(await get(T.auditor, '/audit-logs', { limit: 100 })));
    expect(viewer).not.toMatch(/Kestrelbook|Osprey|Heron|hrms\.asset/);
    const own = JSON.stringify(ok(await get(T.admin, '/audit-logs', { limit: 100 })));
    expect(own).toMatch(/Kestrelbook/);
    expect(JSON.stringify(ok(await get(T.hr, '/hrms/audit', { limit: 100 })))).toMatch(/Kestrelbook/);
  });
});

describe('a request sets only what the route offers, and a bad word or id is refused, never a server error', () => {
  it('ignores a status, a tag, a holder and a tenant in the body of a register or an assign', async () => {
    const r = ok(await post(A.hr, '/hrms/assets', {
      category: 'tool', name: 'Mass assigned', status: 'retired', assetTag: 'AST-HACK-001', assignedTo: emp()[0].id, currentAssignmentId: NOBODY, sample: true, tenantId: NOBODY,
      purchaseValuePaise: 1, serialKey: 'hack', createdBy: NOBODY, warrantyNotified: { window: 7, expiry: ymd(3) },
    }), 201);
    expect(r).toMatchObject({ status: 'available', assignedTo: null, sample: false, purchaseValuePaise: null });
    expect(r.tag).toMatch(/^AST-TOL-\d{3}$/);
    const row = await Asset.findById(r.id).setOptions(X).lean();
    expect(String(row.tenantId)).toBe(String(A.tenantId));
    expect(row.serialKey).toBeUndefined();
    expect(row.warrantyNotified?.window ?? null).toBeNull();
    const loan = ok(await post(A.hr, `/hrms/assets/${r.id}/assign`, {
      userId: emp()[0].id, status: 'closed', open: false, assignedBy: NOBODY, assignedAt: '2000-01-01', handoverDocumentId: NOBODY, return: { outcome: 'retired' }, acknowledgedAt: new Date(), tenantId: NOBODY,
    }), 201);
    expect(loan).toMatchObject({ status: 'active', open: true, return: null });
    expect(loan.acknowledgement.acknowledged).toBe(false);
    expect(loan.assignedBy.id).toBe(A.hr.id);
    expect(Date.parse(loan.assignedAt)).toBeGreaterThan(Date.now() - 60_000);
    const back = ok(await record(A.hr, loan, { conditionIn: 'good', outcome: 'available', status: 'closed', approvedBy: A.hr2.id, approvedAt: new Date(), recordedBy: A.hr2.id }), 201);
    expect(back.status).toBe('return_pending');
    expect(back.return.recordedBy.id).toBe(A.hr.id);
    expect(back.return.approvedBy).toBeNull();
    expect((await post(A.hr, `/hrms/assets/assignments/${loan.id}/approve-return`)).status).toBe(403); // still not by the recorder
  });

  it('refuses a search with a null character, a pattern or an operator in a filter, and an id that is not one', async () => {
    for (const q of ['a\u0000b', '.*', '(', '[a-', '$ne']) expect((await get(A.hr, '/hrms/assets', { q })).status, q).toBeLessThan(500);
    expect((await get(A.hr, '/hrms/assets', { q: 'a\u0000b' })).status).toBe(422);
    for (const path of ['/hrms/assets?status[$ne]=x', '/hrms/assets?assigneeId[$ne]=1', '/hrms/assets?category[$regex]=.', '/hrms/assets/assignments?userId[$gt]=', '/hrms/assets/warranty?within[$gt]=1']) {
      // The query string is read as plain text (an operator in a key is just an unknown key, dropped): never an error, never a filter.
      const r = await api.get(`${V}${path}`).set(A.hr.auth);
      expect([200, 422], path).toContain(r.status);
      if (r.status === 200 && path.startsWith('/hrms/assets?')) expect(r.body.meta.total, path).toBe(ok(await get(A.hr, '/hrms/assets')).counts.total);
    }
    for (const path of ['/hrms/assets/not-an-id', '/hrms/assets/not-an-id/history', '/hrms/assets/assignments/xyz', '/hrms/assets/repairs/xyz', '/hrms/assets/audits/xyz', '/hrms/employees/xyz/assets']) {
      expect((await get(A.hr, path)).status, path).toBe(404);
    }
    expect((await post(A.hr, '/hrms/assets/not-an-id/assign', { userId: emp()[0].id })).status).toBe(404);
    expect((await post(A.hr, `/hrms/assets/${NOBODY}/assign`, { userId: { $ne: null } })).status).toBe(422);
    expect((await get(A.hr, '/hrms/assets/reconcile', { userId: 'xyz' })).status).toBe(422);
  });

  it('limits the lists a form can carry, and still makes the form when an accessory has letters the font lacks', async () => {
    const a = await mk(A.hr);
    expect((await post(A.hr, `/hrms/assets/${a.id}/assign`, { userId: emp()[0].id, accessories: Array.from({ length: 21 }, (_, i) => `Item ${i}`) })).status).toBe(422);
    expect((await post(A.hr, `/hrms/assets/${a.id}/assign`, { userId: emp()[0].id, accessories: ['x'.repeat(61)] })).status).toBe(422);
    const loan = await holds(A.hr, a, emp()[0], { accessories: ['த Charger', '<b>Bag</b>'] });
    expect(loan.handoverForm.stored).toBe(true);
    const text = pdfText((await fetchUrl(ok(await get(A.hr, `/hrms/assets/assignments/${loan.id}/handover`)).url)).body);
    expect(text).toContain('? Charger');
    expect(text).toContain('<b>Bag</b>'); // text, never markup
  });
});
