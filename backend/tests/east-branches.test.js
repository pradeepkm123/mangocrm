import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api } from './helpers.js';

useTestApp();

/**
 * addEastBranches (npm run demo:east): Bhubaneswar and Kolkata added to a demo company made before
 * they were part of the demo, without changing or removing anything it has.
 */
describe('adding Bhubaneswar and Kolkata to an older demo company', () => {
  const X = { crossTenant: true, withDeleted: true };
  let r, M, tenantId;
  const count = (model, f = {}) => M[model].countDocuments({ tenantId, ...f }).setOptions(X);

  beforeAll(async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    r = await seedDemo({ east: false });
    M = mongoose.models;
    tenantId = (await M.User.findOne({ email: 'admin@demo.local' }).setOptions(X)).tenantId;
  }, 300_000);

  it('adds the two branches, their logins and records, and their offices, once', async () => {
    expect(r.failures).toEqual([]);
    expect(await count('Branch', { code: { $in: ['BBS', 'KOL'] } })).toBe(0);
    const before = { users: await count('User'), leads: await count('Lead'), customers: await count('Customer'), branches: await count('Branch') };
    const avadi = await M.Branch.findOne({ tenantId, code: 'AVD' }).setOptions(X);
    const avadiLeads = await count('Lead', { branchId: avadi._id });
    const settingsBefore = (await M.Setting.findOne({ tenantId, key: 'attendance.office', userId: null }).setOptions(X)).value;

    const { addEastBranches } = await import('../src/scripts/seed-lib.js');
    const out = await addEastBranches();
    expect(out.problems).toEqual([]);
    expect(out.people).toBe(21); // Bhubaneswar 5 + 4, Kolkata 8 + 4
    expect(out.offices).toEqual(['Bhubaneswar office, Saheed Nagar', 'Kolkata office, Park Street']);

    // Added, nothing taken away or changed.
    expect(await count('Branch')).toBe(before.branches + 2);
    expect(await count('User')).toBe(before.users + 21);
    expect(await count('Lead')).toBe(before.leads + 8 + 12);
    expect(await count('Customer')).toBe(before.customers + 10);
    expect(await count('Lead', { branchId: avadi._id })).toBe(avadiLeads);
    const settings = (await M.Setting.findOne({ tenantId, key: 'attendance.office', userId: null }).setOptions(X)).value;
    expect(settings.offices.slice(0, settingsBefore.offices.length)).toEqual(settingsBefore.offices);
    expect(settings.offices.map((o) => o.id)).toEqual([...settingsBefore.offices.map((o) => o.id), 'bbs', 'kol']);
    expect(settings.geofence).toBe(settingsBefore.geofence);

    // The heads sign in with the other branch logins' password and work only in their branch.
    for (const [city, n] of [['bhubaneswar', 9], ['kolkata', 12]]) {
      const login = await api.post('/api/v1/auth/login').send({ email: `admin.${city}@demo.local`, password: r.password });
      expect(login.status).toBe(200);
      const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
      const users = await api.get('/api/v1/users').set(auth);
      expect(users.body.data).toHaveLength(n);
      const branches = await api.get('/api/v1/branches').set(auth);
      expect(branches.body.data.map((b) => b.name.toLowerCase())).toEqual([city]);
    }

    // Once only.
    expect(await addEastBranches()).toBeNull();
    expect(await count('Branch')).toBe(before.branches + 2);
  });
});
