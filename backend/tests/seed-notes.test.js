import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { seedDemo } from '../src/scripts/seed-lib.js';
import { seed, seedPeople } from '../src/modules/notes/seed.js';
import { Role, User, Task } from '../src/models/index.js';
import { Note } from '../src/modules/notes/model.js';
import { effectivePermissions } from '../src/services/access.service.js';
import { localDate } from '../src/services/helpers.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

const X = { crossTenant: true };

describe('demo data for notes, to-dos and roles', () => {
  it('fills the demo organization (through the full demo seed)', async () => {
    const r = await seedDemo({ email: `demo-${Date.now()}@demo.local` });
    expect(r?.email).toBeTruthy();
    const admin = await User.findOne({ email: r.email }).setOptions(X);
    const tenantId = admin.tenantId;
    const today = localDate();

    // Only the built-in roles: no role of the company's own until it adds one.
    expect(await Role.countDocuments({ tenantId, system: false })).toBe(0);
    const nisha = await User.findOne({ tenantId, email: 'marketing@demo.local' });
    expect((await Role.findOne({ tenantId, _id: nisha.roleId })).key).toBe('sales_executive');
    expect(nisha.permGrants).toEqual(expect.arrayContaining(['whatsapp.bulk', 'leads.export']));
    expect(nisha.permRevokes).toEqual(['billing.create']);
    expect(await User.countDocuments({ tenantId, $or: [{ 'permGrants.0': { $exists: true } }, { 'permRevokes.0': { $exists: true } }] })).toBeGreaterThanOrEqual(2);

    const tasks = await Task.find({ tenantId });
    const people = new Set(tasks.map((t) => String(t.assigneeId)));
    expect(people.size).toBeGreaterThanOrEqual(6);
    expect(tasks.some((t) => !t.done && t.date < today)).toBe(true); // overdue
    expect(tasks.some((t) => t.date === today && !t.done)).toBe(true);
    expect(tasks.some((t) => t.date > today)).toBe(true);
    expect(tasks.some((t) => t.done)).toBe(true);
    expect(new Set(tasks.map((t) => t.type))).toEqual(new Set(['Task', 'Call', 'Meeting', 'Follow-up']));

    const notes = await Note.find({ tenantId });
    expect(new Set(notes.map((n) => String(n.userId))).size).toBeGreaterThanOrEqual(5);
    expect(notes.some((n) => n.pinned)).toBe(true);
    expect(notes.some((n) => n.body.includes('☐'))).toBe(true);
    expect(notes.some((n) => String(n.userId) !== String(n.createdBy))).toBe(true);
    expect(notes.some((n) => n.time)).toBe(true);

    // Everyone seeded a to-do list can open it.
    const roles = new Map((await Role.find({ tenantId })).map((x) => [String(x._id), x]));
    for (const id of people) {
      const u = await User.findOne({ tenantId, _id: id }).select('roleId permGrants permRevokes');
      expect(effectivePermissions(roles.get(String(u.roleId)), u).has('tasks.view')).toBe(true);
    }
    // The whole demo seed runs inside this test (seed.test.js runs it in a 120 s hook): ~25 s alone,
    // more while the rest of the suite shares the machine.
  }, 120_000);

  it('runs cleanly on its own against any organization (errors would surface here)', async () => {
    const org = await newOrg('SeedOwn');
    const sales = await addMember(org, 'sales_executive');
    const tech2 = await addMember(org, 'technician');
    await addMember(org, 'staff');
    const tenantId = new mongoose.Types.ObjectId((await api.get('/api/v1/auth/me').set(org.auth)).body.data.tenant.id);
    const users = { admin: { _id: org.user.id }, sales: { _id: sales.id }, tech2: { _id: tech2.id } };
    await runWithTenant(tenantId, () => seedPeople({ tenant: { _id: tenantId }, users }));
    const out = await runWithTenant(tenantId, () => seed({ tenant: { _id: tenantId }, users }));
    expect(out.tasks).toBeGreaterThan(20);
    expect(out.notes).toBeGreaterThan(2);
    const f = (await api.get(`/api/v1/users/${sales.id}/features`).set(org.auth)).body.data;
    expect(f.grants).toEqual(['leads.export', 'whatsapp.bulk']);
    expect((await api.get(`/api/v1/users/${tech2.id}/features`).set(org.auth)).body.data.revokes).toEqual(['field.use']);
    // The to-do list and notes render through the API.
    expect((await api.get('/api/v1/tasks').set(sales.auth)).body.data.items.length).toBeGreaterThan(0);
    expect((await api.get('/api/v1/notes?user=me').set(org.auth)).body.data.items.length).toBeGreaterThan(0);
  });
});
