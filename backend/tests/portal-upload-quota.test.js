import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import env from '../src/config/env.js';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { FileObject } from '../src/models/index.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { savePortalFile, portalQuota } from '../src/services/portal-uploads.js';
import { upload as customerUpload } from '../src/modules/mypages/service.js';

useTestApp();

/**
 * Uploads from the portals and the customer pages have a quota of their own (services/portal-uploads.js): files and bytes in a
 * rolling 24 hours for ONE partner or ONE end customer, and for all of one company's portals together. Another partner, another
 * customer and another company are never slowed by it. The numbers come from the environment (config/env.js).
 */
const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const accept = async (link) => {
  const token = new URL(link).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
/** A portal login gives a picture or a PDF to one of the portal upload routes. */
const send = (who, path = 'trade', bytes = PNG) => api.post(`${V}/portal/${path}/files`).set(who.auth).attach('file', bytes, { filename: 'proof.png', contentType: 'image/png' });
const X = { crossTenant: true };

const saved = { ...env };
afterEach(() => {
  for (const k of ['PORTAL_UPLOAD_FILES_PER_DAY', 'PORTAL_UPLOAD_MB_PER_DAY', 'PORTAL_UPLOAD_TENANT_FILES_PER_DAY', 'PORTAL_UPLOAD_TENANT_MB_PER_DAY']) env[k] = saved[k];
});

describe('the quota of portal and customer uploads', () => {
  let org, other, tenantId, otherTenantId, dealer1, dealer2, dist, vendor, otherDealer, D1, D2, DI, VE, OD;

  const make = async (o, customerName, phone, kind) => {
    const c = ok(await api.post(`${V}/customers`).set(o.auth).send({ name: customerName, phone, company: customerName }), 201);
    return ok(await api.post(`${V}/partners/network`).set(o.auth).send({ customerId: c.id, kind }), 201);
  };
  const login = async (o, partnerId, name) => {
    const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(o.auth).send({ name, email: mail('login') }), 201);
    return { id: add.login.id, auth: await accept(add.devInviteLink) };
  };

  beforeAll(async () => {
    org = await newOrg('Portal quota');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    other = await newOrg('Portal quota other company');
    await setOrgPlan(other, 'enterprise');
    otherTenantId = new mongoose.Types.ObjectId(String(other.user.tenantId));
    dist = await make(org, 'PQ Distributor', '9840095001', 'distributor');
    dealer1 = await make(org, 'PQ Dealer One', '9840095002', 'dealer');
    dealer2 = await make(org, 'PQ Dealer Two', '9840095003', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer1.id }), 201);
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'PQ Vendor' }), 201);
    const addV = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'PQ Vendor Owner', email: mail('vendor') }), 201);
    VE = { id: addV.login.id, auth: await accept(addV.devInviteLink) };
    [DI, D1, D2] = [await login(org, dist.id, 'PQ Dist Owner'), await login(org, dealer1.id, 'PQ Dealer One Owner'), await login(org, dealer2.id, 'PQ Dealer Two Owner')];
    otherDealer = await make(other, 'PQ Other Dealer', '9840095004', 'dealer');
    OD = await login(other, otherDealer.id, 'PQ Other Dealer Owner');
    vendor = v;
  }, 90000);

  it('has safe defaults that the environment can change', () => {
    const q = portalQuota();
    expect(q.owner.files).toBeGreaterThan(0);
    expect(q.owner.bytes).toBeGreaterThan(q.owner.files * 1024); // megabytes, not bytes
    expect(q.tenant.files).toBeGreaterThan(q.owner.files);
    env.PORTAL_UPLOAD_FILES_PER_DAY = 7;
    env.PORTAL_UPLOAD_MB_PER_DAY = 3;
    expect(portalQuota().owner).toEqual({ files: 7, bytes: 3 * 1024 * 1024 });
  });

  it('refuses at the limit with a plain 429, and nothing is stored for the refused one', async () => {
    env.PORTAL_UPLOAD_FILES_PER_DAY = 3;
    for (let i = 0; i < 3; i += 1) ok(await send(D1), 201);
    const before = await FileObject.countDocuments({ tenantId, 'origin.kind': 'partner', 'origin.id': dealer1.id }).setOptions(X);
    expect(before).toBe(3);
    const refused = await send(D1);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatchObject({ code: 'UPLOAD_LIMIT', message: expect.stringMatching(/as many files as is allowed in the last 24 hours \(3 a day\)\. Please try again tomorrow/) });
    expect(await FileObject.countDocuments({ tenantId, 'origin.id': dealer1.id }).setOptions(X)).toBe(3);
    // Every portal upload route is held, not only one.
    expect((await send(D1, 'finance')).status).toBe(429);
    expect((await api.post(`${V}/portal/messages/files`).set(D1.auth).attach('file', PNG, { filename: 'm.png', contentType: 'image/png' })).status).toBe(429);
  });

  it('a partner under the limit is not slowed: another partner of the same company, a vendor, and another company', async () => {
    env.PORTAL_UPLOAD_FILES_PER_DAY = 3;
    // dealer1 is at its limit from the test above.
    expect((await send(D1)).status).toBe(429);
    ok(await send(D2), 201);
    ok(await send(DI), 201);
    ok(await send(VE, 'vendor'), 201);
    ok(await send(OD), 201);
    // And a partner's limit is its own, across its logins' routes: dealer2 now has 1 of 3.
    ok(await send(D2, 'trade'), 201);
    ok(await send(D2, 'trade'), 201);
    expect((await send(D2, 'trade')).status).toBe(429);
    expect(vendor.id).toBeTruthy();
  });

  it('counts bytes too: a partner that has sent as many megabytes as allowed is refused, with its own message', async () => {
    env.PORTAL_UPLOAD_MB_PER_DAY = 0.01; // about 10 KB
    const big = Buffer.concat([PNG, Buffer.alloc(6000, 1)]);
    // The other company's dealer has sent a few small files so far.
    ok(await send(OD, 'trade', big), 201); // about 6 KB plus the small ones, under 10 KB
    const refused = await send(OD, 'trade', big);
    expect(refused.status).toBe(429);
    expect(refused.body.error.message).toMatch(/as much as is allowed in the last 24 hours \(0\.01 MB a day\)\. Please try again tomorrow, or send smaller files\./);
  });

  it('a company has a ceiling over all its portals together; another company is not affected', async () => {
    const files = await FileObject.countDocuments({ tenantId, 'origin.id': { $exists: true }, deletedAt: null }).setOptions(X);
    env.PORTAL_UPLOAD_FILES_PER_DAY = 1000;
    env.PORTAL_UPLOAD_TENANT_FILES_PER_DAY = files + 1;
    ok(await send(DI), 201); // the last one the company's portals may send today
    const refused = await send(D2);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatchObject({ code: 'UPLOAD_LIMIT', message: expect.stringMatching(/Too many files have been uploaded here today\. Please try again later\./) });
    // Another company's portals have their own count.
    ok(await send(OD), 201);
  });

  it('counts a rolling 24 hours: files older than a day no longer count', async () => {
    env.PORTAL_UPLOAD_FILES_PER_DAY = 3;
    env.PORTAL_UPLOAD_TENANT_FILES_PER_DAY = 1000;
    expect((await send(D1)).status).toBe(429);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await FileObject.collection.updateMany({ tenantId, 'origin.id': new mongoose.Types.ObjectId(dealer1.id) }, { $set: { createdAt: old } }); // the driver: createdAt is immutable in the model
    ok(await send(D1), 201);
  });

  it('uploads that arrive together never leave more than the limit stored', async () => {
    env.PORTAL_UPLOAD_FILES_PER_DAY = 4;
    const racer = await login(org, dealer2.id, 'PQ Racer');
    await FileObject.collection.updateMany({ tenantId, 'origin.id': new mongoose.Types.ObjectId(dealer2.id) }, { $set: { createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000) } });
    const results = await Promise.all(Array.from({ length: 8 }, () => send(racer)));
    const stored = await FileObject.countDocuments({ tenantId, 'origin.id': dealer2.id, deletedAt: null, createdAt: { $gte: new Date(Date.now() - 60_000) } }).setOptions(X);
    const statuses = results.map((r) => r.status);
    expect(statuses.every((s) => s === 201 || s === 429)).toBe(true);
    expect(stored).toBeLessThanOrEqual(4);
    expect(statuses.filter((s) => s === 201).length).toBe(stored); // every answer "stored" is really stored, every "refused" is gone
    // The refused ones left no bytes behind: their records are closed and purged.
    const closed = await FileObject.find({ tenantId, 'origin.id': dealer2.id, deletedAt: { $ne: null }, createdAt: { $gte: new Date(Date.now() - 60_000) } }).setOptions({ ...X, withDeleted: true }).lean();
    for (const f of closed) expect(f.purgedAt).toBeTruthy();
  }, 60000);

  it('an end customer has their own limit, and the files of another customer and another company do not count', async () => {
    env.PORTAL_UPLOAD_FILES_PER_DAY = 2;
    env.PORTAL_UPLOAD_TENANT_FILES_PER_DAY = 1000;
    const asCustomer = (t, customerId, fn) => tenantStore.run({ tenantId: t }, () => fn({ tenant: { _id: t }, customer: { _id: customerId }, ctx: { tenantId: t, tenantName: 'Co', userId: null, userName: 'Customer pages', permissions: new Set() } }));
    const png = { buffer: PNG, originalname: 'fault.png', mimetype: 'image/png' };
    const [c1, c2, c3] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    await asCustomer(tenantId, c1, (cust) => customerUpload(cust, png));
    await asCustomer(tenantId, c1, (cust) => customerUpload(cust, png));
    await expect(asCustomer(tenantId, c1, (cust) => customerUpload(cust, png))).rejects.toMatchObject({ status: 429, code: 'UPLOAD_LIMIT', message: expect.stringMatching(/as many files as is allowed/) });
    // Another customer of the same company, and the same customer id in another company: unaffected.
    await asCustomer(tenantId, c2, (cust) => customerUpload(cust, png));
    await asCustomer(otherTenantId, c1, (cust) => customerUpload(cust, png));
    // Three customers' files are in the company's count, a partner's too: the ceiling is over all of them.
    env.PORTAL_UPLOAD_TENANT_FILES_PER_DAY = (await FileObject.countDocuments({ tenantId, 'origin.id': { $exists: true }, deletedAt: null, createdAt: { $gte: new Date(Date.now() - 86_400_000) } }).setOptions(X));
    await expect(asCustomer(tenantId, c3, (cust) => customerUpload(cust, png))).rejects.toMatchObject({ status: 429 });
    // A refused upload stored nothing for that customer.
    expect(await FileObject.countDocuments({ tenantId, 'origin.kind': 'customer', 'origin.id': c3 }).setOptions({ ...X, withDeleted: true })).toBe(0);
  });

  it('the files keep who sent them, and a file with no origin (a company person) is not counted by it', async () => {
    const f = await FileObject.findOne({ tenantId, 'origin.id': dealer2.id }).setOptions(X).lean();
    expect(f.origin).toMatchObject({ kind: 'partner' });
    expect(String(f.ownerId)).toBeTruthy();
    // savePortalFile with no origin stores as any file is stored.
    const ctx = { tenantId, userId: new mongoose.Types.ObjectId(), userName: 'x' };
    const plain = await tenantStore.run({ tenantId }, () => savePortalFile(ctx, null, { buffer: PNG, name: 'a.png', mime: 'image/png', purpose: 'test.plain' }));
    expect(plain.origin?.id).toBeUndefined();
  });
});
