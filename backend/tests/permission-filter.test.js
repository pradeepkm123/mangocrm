import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { User } from '../src/models/index.js';
import { permissionFilter } from '../src/services/access.service.js';

useTestApp();

const features = async (org, id) => (await api.get(`/api/v1/users/${id}/features`).set(org.auth)).body.data;
const setFeatures = (org, id, permissions) => api.put(`/api/v1/users/${id}/features`).set(org.auth).send({ permissions });

describe('permissionFilter (who gets "needs your decision" notifications)', () => {
  it('follows personal grants and revokes, and always keeps the Tenant Admin', async () => {
    const org = await newOrg('Recipients');
    const tech = await addMember(org, 'technician');
    const sales = await addMember(org, 'sales_executive');

    const techF = await features(org, tech.id);
    expect(techF.effective).not.toContain('leads.edit');
    expect((await setFeatures(org, tech.id, [...techF.effective, 'leads.edit'])).status).toBe(200);

    const salesF = await features(org, sales.id);
    expect(salesF.effective).toContain('leads.edit');
    expect((await setFeatures(org, sales.id, salesF.effective.filter((p) => p !== 'leads.edit'))).status).toBe(200);

    const admin = await User.findOne({ email: org.email }).setOptions({ crossTenant: true }).select('tenantId');
    const found = await User.find({ tenantId: admin.tenantId, status: 'active', ...(await permissionFilter(admin.tenantId, 'leads.edit')) }).select('_id');
    const ids = found.map((u) => String(u._id));
    expect(ids).toContain(String(admin._id));
    expect(ids).toContain(tech.id);
    expect(ids).not.toContain(sales.id);

    // An unknown key matches nobody.
    const none = await User.find({ tenantId: admin.tenantId, ...(await permissionFilter(admin.tenantId, 'nope.nothing')) });
    expect(none).toHaveLength(0);
  });
});
