import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Tenant, User, Lead, FileObject, Notification } from '../src/models/index.js';
import { purgeExpired } from '../src/modules/data/service.js';

useTestApp();

const X = { crossTenant: true };
const PW = 'Passw0rd!';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const login = (email, password = PW) => api.post('/api/v1/auth/login').send({ email, password });

async function owner() {
  const o = await newOrg('Platform');
  await User.updateOne({ _id: o.user.id }, { $set: { platformRole: 'superadmin' } }).setOptions(X);
  return o;
}

describe('delete my account', () => {
  it('erases the person but keeps their work, and tells the admins', async () => {
    const a = await newOrg('SelfDelete');
    const sales = await addMember(a, 'sales_executive');
    const lead = await api.post('/api/v1/leads').set(sales.auth).send({ firstName: 'Kept lead', phone: '9876511111' });
    const up = await api.post('/api/v1/files').set(sales.auth).field('purpose', 'user.photo').attach('file', PNG, { filename: 'me.png', contentType: 'image/png' });
    expect((await api.put('/api/v1/users/me/photo').set(sales.auth).send({ fileId: up.body.data.id })).status).toBe(200);

    expect((await api.post('/api/v1/account/delete').set(sales.auth).send({ password: 'wrong-pass1' })).status).toBe(400);
    const r = await api.post('/api/v1/account/delete').set(sales.auth).send({ password: PW });
    expect(r.status).toBe(200);

    expect((await login(sales.email)).status).toBe(401);
    const u = await User.findById(sales.id).setOptions({ ...X, withDeleted: true });
    expect(u).toMatchObject({ name: 'Deleted user', status: 'disabled', photoFileId: null });
    expect(u.email).toMatch(/@deleted\.invalid$/);
    expect(u.passwordHash).toBeUndefined();
    expect(u.phone).toBeUndefined();
    expect(await FileObject.exists({ _id: up.body.data.id }).setOptions({ ...X, withDeleted: true })).toBeNull();
    expect(await Lead.exists({ _id: lead.body.data.id }).setOptions(X)).toBeTruthy();
    expect((await Notification.find({ userId: a.user.id }).setOptions(X)).some((n) => /deleted their account/.test(n.title))).toBe(true);
  });

  it('refuses the only Tenant Admin', async () => {
    const a = await newOrg('LastAdmin');
    const r = await api.post('/api/v1/account/delete').set(a.auth).send({ password: PW });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/only Tenant Admin/);
  });
});

describe('delete old data', () => {
  it('deletes only the chosen categories, for Tenant Admins with password and DELETE', async () => {
    const a = await newOrg('Wipe');
    const b = await newOrg('WipeOther');
    const sales = await addMember(a, 'sales_executive');
    await api.post('/api/v1/leads').set(a.auth).send({ firstName: 'Old lead', phone: '9876522222' });
    await api.post('/api/v1/leads').set(b.auth).send({ firstName: 'Other org lead', phone: '9876533333' });
    await api.post('/api/v1/customers').set(a.auth).send({ name: 'Kept customer', phone: '9876544444' });

    const cats = await api.get('/api/v1/data/wipe').set(a.auth);
    expect(cats.body.data.find((c) => c.key === 'leads').count).toBe(1);
    expect((await api.get('/api/v1/data/wipe').set(sales.auth)).status).toBe(403);
    expect((await api.post('/api/v1/data/wipe').set(sales.auth).send({ what: ['leads'], password: PW, confirm: 'DELETE' })).status).toBe(403);
    expect((await api.post('/api/v1/data/wipe').set(a.auth).send({ what: ['leads'], password: PW, confirm: 'delete' })).status).toBe(422);
    expect((await api.post('/api/v1/data/wipe').set(a.auth).send({ what: ['leads'], password: 'nope-nope1', confirm: 'DELETE' })).status).toBe(400);

    const r = await api.post('/api/v1/data/wipe').set(a.auth).send({ what: ['leads', 'users'], password: PW, confirm: 'DELETE' });
    expect(r.status).toBe(200);
    expect(r.body.data.removed).toMatchObject({ Lead: 1, users: 1 });
    expect((await api.get('/api/v1/leads').set(a.auth)).body.data).toHaveLength(0);
    expect((await api.get('/api/v1/customers').set(a.auth)).body.data).toHaveLength(1);
    expect((await api.get('/api/v1/leads').set(b.auth)).body.data).toHaveLength(1);
    expect((await login(sales.email)).status).toBe(401);
    expect((await login(a.email)).status).toBe(200);
  });
});

describe('delete the organization', () => {
  it('stops every login at once; the owner can restore it or delete it for good', async () => {
    const o = await owner();
    const a = await newOrg('Closing');
    const sales = await addMember(a, 'sales_executive');
    await api.post('/api/v1/leads').set(a.auth).send({ firstName: 'Lead', phone: '9876555555' });
    expect((await api.post('/api/v1/data/delete-organization').set(sales.auth).send({ password: PW, confirm: 'x' })).status).toBe(403);
    expect((await api.post('/api/v1/data/delete-organization').set(a.auth).send({ password: PW, confirm: 'Wrong name' })).status).toBe(400);
    const name = (await Tenant.findById(a.user.tenantId)).name;
    expect((await api.post('/api/v1/data/delete-organization').set(a.auth).send({ password: PW, confirm: name.toUpperCase() })).status).toBe(200);

    const denied = await login(a.email);
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toBe('This organization has been deleted');
    expect((await api.get('/api/v1/leads').set(sales.auth)).status).toBe(403);

    expect((await api.post(`/api/v1/platform/tenants/${a.user.tenantId}/restore`).set(o.auth)).body.data.status).toBe('active');
    expect((await login(a.email)).status).toBe(200);

    const again = await login(a.email);
    await api.post('/api/v1/data/delete-organization').set({ Authorization: `Bearer ${again.body.data.accessToken}` }).send({ password: PW, confirm: name });
    expect((await api.post(`/api/v1/platform/tenants/${a.user.tenantId}/purge`).set(o.auth).send({ confirm: 'nope' })).status).toBe(400);
    expect((await api.post(`/api/v1/platform/tenants/${a.user.tenantId}/purge`).set(a.auth).send({ confirm: name })).status).toBe(403);
    expect((await api.post(`/api/v1/platform/tenants/${a.user.tenantId}/purge`).set(o.auth).send({ confirm: name })).status).toBe(200);
    expect(await Tenant.exists({ _id: a.user.tenantId })).toBeNull();
    expect(await User.countDocuments({ tenantId: a.user.tenantId }).setOptions({ ...X, withDeleted: true })).toBe(0);
    expect(await Lead.countDocuments({ tenantId: a.user.tenantId }).setOptions({ ...X, withDeleted: true })).toBe(0);
  });

  it('purges automatically 30 days after the request, not before', async () => {
    const a = await newOrg('Expire');
    await Tenant.updateOne({ _id: a.user.tenantId }, { $set: { status: 'deletion_requested', deletionRequestedAt: new Date(Date.now() - 10 * 864e5) } });
    await purgeExpired(a.user.tenantId);
    expect(await Tenant.exists({ _id: a.user.tenantId })).toBeTruthy();
    await Tenant.updateOne({ _id: a.user.tenantId }, { $set: { deletionRequestedAt: new Date(Date.now() - 31 * 864e5) } });
    await purgeExpired(a.user.tenantId);
    expect(await Tenant.exists({ _id: a.user.tenantId })).toBeNull();
  });

  it('never deletes the platform organization', async () => {
    const o = await owner();
    expect((await api.post('/api/v1/data/delete-organization').set(o.auth).send({ password: PW, confirm: 'x' })).status).toBe(400);
  });
});

describe('platform owner: new company', () => {
  it('creates an organization whose admin can sign in', async () => {
    const o = await owner();
    const email = `newco-${Date.now()}@example.com`;
    const r = await api.post('/api/v1/platform/tenants').set(o.auth).send({ name: 'New Co', ownerName: 'Meena', email, password: 'Start1234' });
    expect(r.status).toBe(201);
    const l = await login(email, 'Start1234');
    expect(l.status).toBe(200);
    expect((await api.get('/api/v1/auth/me').set({ Authorization: `Bearer ${l.body.data.accessToken}` })).body.data).toMatchObject({ tenant: { name: 'New Co' }, role: { key: 'tenant_admin' }, subscription: { kind: 'trial' } });
    expect((await api.post('/api/v1/platform/tenants').set(o.auth).send({ name: 'Dup', ownerName: 'Meena', email, password: 'Start1234' })).status).toBe(409);
    const a = await newOrg('NotOwner');
    expect((await api.post('/api/v1/platform/tenants').set(a.auth).send({ name: 'X', ownerName: 'Y', email: 'x@example.com', password: 'Start1234' })).status).toBe(403);
  });
});
