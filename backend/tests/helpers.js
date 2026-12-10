import { beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

let rs;
export let app;
export let api;

/** Spins up an in-memory replica set (transactions need one) and the Express app. */
export function useTestApp() {
  beforeAll(async () => {
    rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(rs.getUri('crm_test'));
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
    const { createApp } = await import('../src/app.js');
    app = createApp();
    api = request(app);
    // Tests create their organizations through self sign-up, which a fresh platform has off, and
    // most of them check plan limits, which a fresh platform also has off (no plans & billing).
    await setPlatform({ selfSignup: true, plans: true });
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await rs?.stop();
  });
}

/** Sets platform switches, e.g. { selfSignup, plans }. */
export async function setPlatform($set) {
  const { PlatformConfig } = await import('../src/models/index.js');
  const { clearPlatformConfigCache } = await import('../src/services/plan.service.js');
  await PlatformConfig.updateOne({ key: 'main' }, { $set }, { upsert: true });
  clearPlatformConfigCache();
}

/** Opens or closes self sign-up ("Create an organization") on the platform. */
export const setSignup = (open) => setPlatform({ selfSignup: open });

/** Switches plans & billing (trials, plan limits, renewals) on or off for the platform. */
export const setPlans = (on) => setPlatform({ plans: on });

let n = 0;
/** Registers a fresh organization and returns its admin's token + helpers. */
export async function newOrg(name = 'Org') {
  n += 1;
  const email = `admin${n}-${Date.now()}@example.com`;
  const res = await api.post('/api/v1/auth/register').send({ organization: `${name} ${n}`, name: `Admin ${n}`, email, password: 'Passw0rd!' });
  if (res.status !== 201) throw new Error(`register failed ${res.status} ${JSON.stringify(res.body)}`);
  const token = res.body.data.accessToken;
  return { token, email, user: res.body.data.user, cookie: res.headers['set-cookie'], auth: { Authorization: `Bearer ${token}` } };
}

/** Adds a user with the given system role key to the org and logs them in. */
export async function addMember(org, roleKey, extra = {}) {
  const roles = await api.get('/api/v1/roles').set(org.auth);
  const role = roles.body.data.roles.find((r) => r.key === roleKey);
  n += 1;
  const email = `${roleKey}${n}-${Date.now()}@example.com`;
  const created = await api.post('/api/v1/users').set(org.auth).send({ name: `${roleKey} ${n}`, email, roleId: role.id, password: 'Passw0rd!', ...extra });
  if (created.status !== 201) throw new Error(`addMember failed ${created.status} ${JSON.stringify(created.body)}`);
  const login = await api.post('/api/v1/auth/login').send({ email, password: 'Passw0rd!' });
  return { id: created.body.data.user.id, email, token: login.body.data.accessToken, auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
}
