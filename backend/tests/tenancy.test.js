import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Lead } from '../src/models/index.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

describe('cross-tenant isolation', () => {
  let A, B, ids;
  beforeAll(async () => {
    A = await newOrg('Alpha');
    B = await newOrg('Beta');
    const lead = await api.post('/api/v1/leads').set(A.auth).send({ firstName: 'Secret', lastName: 'Lead', phone: '9000000001', value: 50000 });
    const cust = await api.post('/api/v1/customers').set(A.auth).send({ name: 'Secret Customer', phone: '9000000002' });
    const svc = await api.post('/api/v1/services').set(A.auth).send({ customerId: cust.body.data.id, issueType: 'Repair' });
    const doc = await api.post('/api/v1/billing/docs').set(A.auth).send({ type: 'invoice', customerId: cust.body.data.id, items: [{ name: 'Item', qty: 1, unitPrice: 100, gstRate: 18 }] });
    ids = { lead: lead.body.data.id, cust: cust.body.data.id, svc: svc.body.data.id, doc: doc.body.data.id };
    expect(Object.values(ids).every(Boolean)).toBe(true);
  });

  it('returns 404 when another tenant reads records by id', async () => {
    expect((await api.get(`/api/v1/leads/${ids.lead}`).set(B.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/customers/${ids.cust}/full`).set(B.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/services/${ids.svc}`).set(B.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/billing/docs/${ids.doc}`).set(B.auth)).status).toBe(404);
  });

  it('cannot modify or delete another tenant’s records', async () => {
    expect((await api.patch(`/api/v1/leads/${ids.lead}`).set(B.auth).send({ firstName: 'Hacked' })).status).toBe(404);
    expect((await api.delete(`/api/v1/leads/${ids.lead}`).set(B.auth)).status).toBe(404);
    expect((await api.post(`/api/v1/leads/bulk`).set(B.auth).send({ ids: [ids.lead], action: 'delete' })).body.data.updated).toBe(0);
    const still = await api.get(`/api/v1/leads/${ids.lead}`).set(A.auth);
    expect(still.body.data.firstName).toBe('Secret');
  });

  it('cannot reference another tenant’s records when creating', async () => {
    const svc = await api.post('/api/v1/services').set(B.auth).send({ customerId: ids.cust });
    expect(svc.status).toBe(400);
    const pay = await api.post('/api/v1/payments').set(B.auth).send({ docId: ids.doc, amount: 10 });
    expect(pay.status).toBe(400);
    const task = await api.post('/api/v1/tasks').set(B.auth).send({ title: 'x', date: '2026-01-01', related: { kind: 'lead', id: ids.lead } });
    expect(task.status).toBe(400);
  });

  it('ignores a client-supplied tenantId', async () => {
    const r = await api.post('/api/v1/leads').set(B.auth).send({ firstName: 'Sneaky', tenantId: A.user.tenantId });
    expect(r.status).toBe(201);
    expect(r.body.data.tenantId).toBe(B.user.tenantId);
  });

  it('excludes other tenants from lists, search, dashboard and exports', async () => {
    const list = await api.get('/api/v1/leads').set(B.auth);
    expect(list.body.data.some((l) => l.firstName === 'Secret')).toBe(false);
    const search = await api.get('/api/v1/search?q=Secret').set(B.auth);
    expect(search.body.data).toEqual([]);
    const csv = await api.get('/api/v1/leads/export').set(B.auth);
    expect(csv.text).not.toContain('Secret');
    const dash = await api.get('/api/v1/dashboard').set(B.auth);
    expect(dash.body.data.revenue.billed).toBe(0);
  });

  it('cannot assign records to users of another tenant', async () => {
    const r = await api.post('/api/v1/leads').set(B.auth).send({ firstName: 'X', assigneeId: A.user.id });
    expect(r.status).toBe(400);
  });

  it('model guard refuses queries without tenant context', async () => {
    await expect(Lead.find({}).exec()).rejects.toThrow(/Tenant guard/);
    await expect(Lead.aggregate([{ $match: {} }])).rejects.toThrow(/Tenant guard/);
    // Inside a tenant context, unscoped queries are confined to that tenant.
    const scoped = await runWithTenant(new mongoose.Types.ObjectId(B.user.tenantId), () => Lead.find({ firstName: 'Secret' }).exec());
    expect(scoped).toHaveLength(0);
    await expect(runWithTenant(new mongoose.Types.ObjectId(B.user.tenantId), () => Lead.find({ tenantId: new mongoose.Types.ObjectId(A.user.tenantId) }).exec())).rejects.toThrow(/foreign tenant/);
  });

  it('platform endpoints are super-admin only', async () => {
    expect((await api.get('/api/v1/platform/tenants').set(A.auth)).status).toBe(403);
  });
});

describe('role permissions and record scope', () => {
  let org, exec, exec2, tech;
  beforeAll(async () => {
    org = await newOrg('Perm');
    exec = await addMember(org, 'sales_executive');
    exec2 = await addMember(org, 'sales_executive');
    tech = await addMember(org, 'technician');
  });

  it('sales executive sees only their own leads', async () => {
    await api.post('/api/v1/leads').set(exec.auth).send({ firstName: 'Mine' });
    await api.post('/api/v1/leads').set(exec2.auth).send({ firstName: 'Theirs' });
    const r = await api.get('/api/v1/leads').set(exec.auth);
    const names = r.body.data.map((l) => l.firstName);
    expect(names).toContain('Mine');
    expect(names).not.toContain('Theirs');
    const all = await api.get('/api/v1/leads').set(org.auth);
    expect(all.body.data.map((l) => l.firstName)).toEqual(expect.arrayContaining(['Mine', 'Theirs']));
  });

  it('sales executive cannot delete, export, import or manage team', async () => {
    const l = await api.post('/api/v1/leads').set(exec.auth).send({ firstName: 'Keep' });
    expect((await api.delete(`/api/v1/leads/${l.body.data.id}`).set(exec.auth)).status).toBe(403);
    expect((await api.get('/api/v1/leads/export').set(exec.auth)).status).toBe(403);
    expect((await api.post('/api/v1/leads/import').set(exec.auth).send({ csv: 'name\nX' })).status).toBe(403);
    expect((await api.get('/api/v1/users').set(exec.auth)).status).toBe(403);
    expect((await api.patch('/api/v1/settings/organization').set(exec.auth).send({ name: 'Hijack' })).status).toBe(403);
  });

  it('sales executive cannot reassign leads to someone else', async () => {
    const l = await api.post('/api/v1/leads').set(exec.auth).send({ firstName: 'Assign me', assigneeId: exec2.id });
    expect(l.body.data.assigneeId.id ?? l.body.data.assigneeId).toBe(exec.id);
  });

  it('technician cannot see leads or billing', async () => {
    expect((await api.get('/api/v1/leads').set(tech.auth)).status).toBe(403);
    expect((await api.get('/api/v1/billing/docs').set(tech.auth)).status).toBe(403);
    expect((await api.get('/api/v1/dashboard').set(tech.auth)).status).toBe(403);
  });

  it('custom role permissions take effect immediately', async () => {
    const role = await api.post('/api/v1/roles').set(org.auth).send({ name: 'Viewer', scope: 'all', permissions: ['leads.view'] });
    expect(role.status).toBe(201);
    const u = await api.post('/api/v1/users').set(org.auth).send({ name: 'Vic Viewer', email: `vic${Date.now()}@example.com`, roleId: role.body.data.id, password: 'Passw0rd!' });
    const login = await api.post('/api/v1/auth/login').send({ email: u.body.data.user.email, password: 'Passw0rd!' });
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    expect((await api.get('/api/v1/leads').set(auth)).status).toBe(200);
    expect((await api.post('/api/v1/leads').set(auth).send({ firstName: 'No' })).status).toBe(403);
    await api.put(`/api/v1/roles/${role.body.data.id}`).set(org.auth).send({ name: 'Viewer', scope: 'all', permissions: [] });
    expect((await api.get('/api/v1/leads').set(auth)).status).toBe(403);
  });

  it('enforces the plan user limit', async () => {
    const r = await api.post('/api/v1/users').set(org.auth).send({ name: 'One Too Many', email: `extra${Date.now()}@example.com`, roleId: (await api.get('/api/v1/roles').set(org.auth)).body.data.roles[0].id, password: 'Passw0rd!' });
    expect(r.status).toBe(403);
    expect(r.body.error.message).toMatch(/plan allows 5 users/);
  });

  it('disabled users lose access immediately', async () => {
    const org2 = await newOrg('Disable');
    const m = await addMember(org2, 'support_executive');
    expect((await api.get('/api/v1/auth/me').set(m.auth)).status).toBe(200);
    await api.patch(`/api/v1/users/${m.id}`).set(org2.auth).send({ status: 'disabled' });
    expect((await api.get('/api/v1/auth/me').set(m.auth)).status).toBe(401);
  });

  it('the last admin cannot be disabled or demoted', async () => {
    const r = await api.patch(`/api/v1/users/${org.user.id}`).set(org.auth).send({ status: 'disabled' });
    expect(r.status).toBe(400);
  });
});
