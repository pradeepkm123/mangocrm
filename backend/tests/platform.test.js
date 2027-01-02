import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('files', () => {
  it('uploads, serves via a signed URL, and isolates tenants', async () => {
    const a = await newOrg('FilesA');
    const b = await newOrg('FilesB');
    const up = await api.post('/api/v1/files').set(a.auth).field('purpose', 'test.photo').attach('file', PNG, { filename: 'dot.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    expect(up.body.data).toMatchObject({ name: 'dot.png', mime: 'image/png', size: PNG.length });
    const { id, url } = up.body.data;

    const raw = await api.get(url);
    expect(raw.status).toBe(200);
    expect(raw.headers['content-type']).toBe('image/png');
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(raw.body, PNG)).toBe(0);

    // Tampered or unsigned links are refused.
    expect((await api.get(url.replace(/sig=[^&]+/, 'sig=forged'))).status).toBe(403);
    expect((await api.get(`/api/v1/files/${id}/raw`)).status).toBe(403);
    // Another tenant cannot read the metadata.
    expect((await api.get(`/api/v1/files/${id}`).set(b.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/files/${id}`).set(a.auth)).status).toBe(200);
  });

  it('rejects disallowed types and missing purpose', async () => {
    const a = await newOrg('FilesC');
    const html = await api.post('/api/v1/files').set(a.auth).field('purpose', 'test.doc').attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'x.html', contentType: 'text/html' });
    expect(html.status).toBe(400);
    const noPurpose = await api.post('/api/v1/files').set(a.auth).attach('file', PNG, { filename: 'dot.png', contentType: 'image/png' });
    expect(noPurpose.status).toBe(400);
  });

  it('only the uploader or an admin can delete a file', async () => {
    const a = await newOrg('FilesD');
    const sales = await addMember(a, 'sales_executive');
    const up = await api.post('/api/v1/files').set(a.auth).field('purpose', 'test.photo').attach('file', PNG, { filename: 'dot.png', contentType: 'image/png' });
    // A colleague is told it is not found (404, not 403: ids are not confirmed); this changed on purpose with the by-id file
    // guards (services/file-guards.js, tests/file-guards.test.js): a file of a purpose nobody is named for is its uploader's alone.
    expect((await api.delete(`/api/v1/files/${up.body.data.id}`).set(sales.auth)).status).toBe(404);
    expect((await api.delete(`/api/v1/files/${up.body.data.id}`).set(a.auth)).status).toBe(204);
    expect((await api.get(up.body.data.url)).status).toBe(404);
  });
});

describe('plans and roles', () => {
  it('exposes plan features and the Staff role with self-service permissions', async () => {
    const a = await newOrg('Plans');
    const me = await api.get('/api/v1/auth/me').set(a.auth);
    expect(me.body.data.features).toEqual(expect.arrayContaining(['leads', 'service', 'billing', 'attendance']));
    const roles = (await api.get('/api/v1/roles').set(a.auth)).body.data.roles;
    const staff = roles.find((r) => r.key === 'staff');
    // Self-service, plus the Price List, Job Vacancies and the employee pages of Company Updates (hrms.self, since the HRMS phase H1) that every role has (and, since Old Data, sending old data: olddata.upload).
    expect(staff.permissions.sort()).toEqual(['attendance.mark', 'chat.use', 'holidays.view', 'hrms.self', 'leave.apply', 'olddata.upload', 'payroll.self', 'price_list.view', 'vacancies.view']);
    const admin = roles.find((r) => r.key === 'tenant_admin');
    expect(admin.permissions).toContain('accounts.manage');
  });

  it('blocks a module the plan does not include with 402', async () => {
    const a = await newOrg('Starter');
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: a.user.tenantId }, { $set: { plan: 'starter' } }).setOptions({ crossTenant: true });
    const login = await api.post('/api/v1/auth/login').send({ email: a.email, password: 'Passw0rd!' });
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    expect((await api.get('/api/v1/leads').set(auth)).status).toBe(200);
    const me = await api.get('/api/v1/auth/me').set(auth);
    expect(me.body.data.features).not.toContain('attendance');
    // Take leads out of the plan: the API refuses with 402 and an upgrade code.
    const { PLANS } = await import('../src/config/permissions.js');
    const before = PLANS.starter.modules;
    PLANS.starter.modules = before.filter((f) => f !== 'leads');
    try {
      const res = await api.get('/api/v1/leads').set(auth);
      expect(res.status).toBe(402);
      expect(res.body.error.code).toBe('PLAN_UPGRADE_REQUIRED');
    } finally {
      PLANS.starter.modules = before;
    }
  });

  it('upgrades system roles of organizations created on an older catalogue', async () => {
    const a = await newOrg('Legacy');
    const { Tenant, Role } = await import('../src/models/index.js');
    const tid = a.user.tenantId;
    const X = { crossTenant: true };
    // Simulate a v1 organization: no staff role, no new permissions, an admin customisation to keep.
    await Role.deleteOne({ tenantId: tid, key: 'staff' }).setOptions(X);
    await Role.updateOne({ tenantId: tid, key: 'technician' }, { $set: { permissions: ['services.view', 'customers.view', 'custom.keep'] } }).setOptions(X);
    await Tenant.collection.updateOne({ _id: Tenant.castObject({ _id: tid })._id }, { $unset: { 'settings.permVersion': 1 } });

    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const tech = await Role.findOne({ tenantId: tid, key: 'technician' }).setOptions(X);
    expect(tech.permissions).toEqual(expect.arrayContaining(['custom.keep', 'attendance.mark', 'materials.use']));
    expect(await Role.exists({ tenantId: tid, key: 'staff' }).setOptions(X)).toBeTruthy();
    // Second run is a no-op for this tenant.
    await upgradeTenantRoles();
    expect((await Role.findOne({ tenantId: tid, key: 'technician' }).setOptions(X)).permissions.filter((p) => p === 'attendance.mark')).toHaveLength(1);
  });
});

describe('stock ledger and settings', () => {
  it('moves stock atomically, refuses to go negative, and logs every move', async () => {
    const a = await newOrg('Stock');
    const p = await api.post('/api/v1/products').set(a.auth).send({ name: 'Cable roll', price: 1000, gstRate: 18 });
    expect(p.status).toBe(201);
    const { Product } = await import('../src/models/index.js');
    const { moveStock, stockHistory } = await import('../src/services/stock.service.js');
    const { buildContext } = await import('../src/middleware/auth.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const ctx = await buildContext(a.token);
    await runWithTenant(ctx.tenantId, async () => {
      expect(await moveStock(ctx, { productId: p.body.data.id, qty: 5, kind: 'purchase' })).toBeNull(); // not tracked yet
      await Product.updateOne({ tenantId: ctx.tenantId, _id: p.body.data.id }, { $set: { trackStock: true } });
      const r1 = await moveStock(ctx, { productId: p.body.data.id, qty: 5, kind: 'purchase' });
      expect(r1.product.stock).toBe(5);
      await expect(moveStock(ctx, { productId: p.body.data.id, qty: -6, kind: 'sale' })).rejects.toMatchObject({ status: 409 });
      const r2 = await moveStock(ctx, { productId: p.body.data.id, qty: -2, kind: 'job_issue' });
      expect(r2.move.balance).toBe(3);
      const hist = await stockHistory(ctx, p.body.data.id);
      expect(hist.map((h) => h.qty)).toEqual([-2, 5]);
    });
  });

  it('keeps secrets encrypted and out of plain settings', async () => {
    const a = await newOrg('Secrets');
    const { buildContext } = await import('../src/middleware/auth.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const S = await import('../src/services/settings.service.js');
    const { Setting } = await import('../src/models/index.js');
    const ctx = await buildContext(a.token);
    await runWithTenant(ctx.tenantId, async () => {
      await S.setSetting(ctx, 'test.provider', { enabled: true });
      await S.setSecret(ctx, 'test.provider', { token: 'top-secret-token' });
      expect(await S.getSetting(ctx, 'test.provider', { enabled: false, region: 'in' })).toEqual({ enabled: true, region: 'in' });
      expect(await S.getSecret(ctx, 'test.provider')).toEqual({ token: 'top-secret-token' });
      const raw = await Setting.findOne({ tenantId: ctx.tenantId, key: 'test.provider' }).select('+secret').lean();
      expect(raw.secret).not.toContain('top-secret-token');
      expect(JSON.stringify((await Setting.findOne({ tenantId: ctx.tenantId, key: 'test.provider' })).toJSON())).not.toContain('secret');
    });
  });
});
