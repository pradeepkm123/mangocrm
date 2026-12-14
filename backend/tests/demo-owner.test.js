import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { seedDemo, ensureSuperAdmin } from '../src/scripts/seed-lib.js';
import { bringOwnerIntoDemo } from '../src/scripts/demo-owner.js';
import { Tenant, User, Role, Task, Lead, Notification, Session } from '../src/models/index.js';
import { Note } from '../src/modules/notes/model.js';
import { Chat } from '../src/modules/chat/model.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const X = { crossTenant: true };
const PW = 'Owner-Passw0rd!';
const login = (email, password) => api.post('/api/v1/auth/login').send({ email, password });
const saved = {};

beforeAll(() => {
  for (const k of ['SUPERADMIN_EMAIL', 'SUPERADMIN_PASSWORD', 'DEMO_PASSWORD']) saved[k] = process.env[k];
  process.env.DEMO_PASSWORD = 'Demo-Passw0rd!';
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

describe('the Super Admin in the demo company', () => {
  let demo;

  it('stays out while their own company has people in it', async () => {
    const r = await seedDemo();
    demo = await User.findOne({ email: r.email }).setOptions(X);

    const busy = await newOrg('Busy');
    await addMember(busy, 'sales_executive');
    await User.updateOne({ _id: busy.user.id }, { $set: { platformRole: 'superadmin' } }).setOptions(X);
    process.env.SUPERADMIN_EMAIL = busy.email;
    expect(await bringOwnerIntoDemo()).toBeNull();
    expect(String((await User.findById(busy.user.id).setOptions(X)).tenantId)).toBe(String(busy.user.tenantId));
    await User.updateOne({ _id: busy.user.id }, { $set: { platformRole: null } }).setOptions(X);
  }, 600_000);

  it('joins as an admin with a day of their own, once, and only adds to their own bell', async () => {
    process.env.SUPERADMIN_EMAIL = 'owner@platform.example';
    process.env.SUPERADMIN_PASSWORD = PW;
    const owner = await ensureSuperAdmin();
    const platformId = owner.tenantId;
    const before = (await login(owner.email, PW)).body.data.accessToken;
    const others = await Notification.countDocuments({ tenantId: demo.tenantId }).setOptions(X);

    const r = await bringOwnerIntoDemo();
    expect(r).toMatchObject({ email: owner.email, leads: 5 });
    expect(r.tasks).toBeGreaterThanOrEqual(8);
    expect(r.notes).toBe(3);
    expect(r.chats).toBeGreaterThanOrEqual(1);
    expect(r.notifications).toBeGreaterThan(0);

    const me = await User.findById(owner._id).setOptions(X);
    expect(String(me.tenantId)).toBe(String(demo.tenantId));
    expect(me.platformRole).toBe('superadmin');
    expect((await Role.findById(me.roleId).setOptions(X)).key).toBe('tenant_admin');
    expect(await Tenant.exists({ _id: platformId })).toBeTruthy(); // the old, empty company stays: the move can be undone
    expect(await Session.exists({ userId: me._id, revokedAt: null }).setOptions(X)).toBeNull();
    expect((await api.get('/api/v1/tasks').set({ Authorization: `Bearer ${before}` })).status).toBe(401);

    // Their own to-dos, notes, deals and chats; everyone else's bell is as it was.
    const today = localDate();
    const tasks = await Task.find({ tenantId: me.tenantId, assigneeId: me._id }).setOptions(X);
    expect(tasks.some((t) => !t.done && t.date < today)).toBe(true);
    expect(tasks.some((t) => !t.done && t.date === today)).toBe(true);
    expect(tasks.some((t) => t.date > today)).toBe(true);
    expect(tasks.some((t) => String(t.createdBy) === String(demo._id))).toBe(true);
    expect(await Note.countDocuments({ tenantId: me.tenantId, userId: me._id }).setOptions(X)).toBe(3);
    const deals = await Lead.find({ tenantId: me.tenantId, assigneeId: me._id }).setOptions(X);
    expect(deals).toHaveLength(5);
    expect(deals.every((l) => l.createdAt < new Date(Date.now() - 864e5))).toBe(true);
    expect(await Chat.exists({ tenantId: me.tenantId, kind: 'group', 'members.userId': me._id }).setOptions(X)).toBeTruthy();
    const mine = await Notification.countDocuments({ tenantId: me.tenantId, userId: me._id }).setOptions(X);
    expect(await Notification.countDocuments({ tenantId: me.tenantId }).setOptions(X)).toBe(others + mine);

    // Signed in, the To-do page and the lists show the demo.
    const auth = { Authorization: `Bearer ${(await login(owner.email, PW)).body.data.accessToken}` };
    const day = await api.get('/api/v1/tasks').query({ userId: 'me' }).set(auth);
    expect(day.status).toBe(200);
    expect(day.body.data.items.length).toBeGreaterThan(0);
    expect(day.body.data.leads.length).toBeGreaterThanOrEqual(3); // two due today, one overdue
    const all = await api.get('/api/v1/leads').set(auth);
    expect(all.body.meta.total).toBe(await Lead.countDocuments({ tenantId: me.tenantId }).setOptions(X));

    expect(await bringOwnerIntoDemo()).toBeNull();
    expect(await Lead.countDocuments({ tenantId: me.tenantId, assigneeId: me._id }).setOptions(X)).toBe(5);
  }, 600_000);

  it('is called Super Admin until they set their own name, which is never overwritten', async () => {
    const owner = await User.findOne({ email: process.env.SUPERADMIN_EMAIL }).setOptions(X);
    expect(owner.name).toBe('Super Admin');
    // An account still on the old built-in name ("Good morning, Platform") gets the current one.
    await User.updateOne({ _id: owner._id }, { $set: { name: 'Platform Admin' } }).setOptions(X);
    expect((await ensureSuperAdmin()).name).toBe('Super Admin');
    expect((await User.findById(owner._id).setOptions(X)).name).toBe('Super Admin');
    // A name the person chose stays, whatever SUPERADMIN_NAME says.
    await User.updateOne({ _id: owner._id }, { $set: { name: 'Ravi Kumar' } }).setOptions(X);
    process.env.SUPERADMIN_NAME = 'Owner';
    try {
      await ensureSuperAdmin();
    } finally {
      delete process.env.SUPERADMIN_NAME;
    }
    expect((await User.findById(owner._id).setOptions(X)).name).toBe('Ravi Kumar');
  });
});
