import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { User, Role } from '../src/models/index.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { keepOneAdmin, AdminGuard } from '../src/services/admin-guard.js';

useTestApp();

/**
 * "The organization needs at least one active Super Admin", when two Super Admins act on each other at the same moment. The old
 * check counted and then wrote, as two steps: two requests that arrived together both counted two admins, both passed, and
 * both wrote, which left the company with none. The step is now atomic (services/admin-guard.js): exactly one of the two wins.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PW = 'Passw0rd!';
const ROUNDS = 6;

const activeAdmins = async (tenantId) => {
  const role = await Role.findOne({ tenantId, key: 'tenant_admin' }).setOptions(X).lean();
  return User.find({ tenantId, roleId: role._id, status: 'active' }).setOptions(X).lean();
};
const roleId = async (org, key) => (await api.get(`${V}/roles`).set(org.auth)).body.data.roles.find((r) => r.key === key).id;
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
/** Two Super Admins, each a working login. */
async function twoAdmins(name) {
  const org = await newOrg(name);
  const a = { id: org.user.id, auth: org.auth, token: org.token, email: org.email };
  const b = await addMember(org, 'tenant_admin');
  return { org, a, b, tenantId: org.user.tenantId };
}

describe('two Super Admins acting on each other at the same moment', () => {
  it('disabling each other at once: exactly one request works, the company keeps an active Super Admin (every round)', async () => {
    const { a, b, tenantId } = await twoAdmins('RaceDisable');
    const tally = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const [r1, r2] = await Promise.all([
        api.patch(`${V}/users/${b.id}`).set(a.auth).send({ status: 'disabled' }),
        api.patch(`${V}/users/${a.id}`).set(b.auth).send({ status: 'disabled' }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      tally.push(statuses.join('+'));
      expect(statuses, `round ${round}`).toEqual([200, 400]);
      const loser = r1.status === 400 ? r1 : r2;
      expect(loser.body.error.message).toMatch(/at least one active Super Admin/);
      expect(await activeAdmins(tenantId), `round ${round}`).toHaveLength(1);
      // The one who is left switches the other on again, for the next round.
      const left = r1.status === 200 ? a : b;
      const gone = left === a ? b : a;
      ok(await api.patch(`${V}/users/${gone.id}`).set(left.auth).send({ status: 'active' }));
      expect(await activeAdmins(tenantId)).toHaveLength(2);
    }
    expect(tally).toEqual(Array(ROUNDS).fill('200+400'));
  }, 60000);

  it('moving each other to another role at once: exactly one request works', async () => {
    const { org, a, b, tenantId } = await twoAdmins('RaceRole');
    const staff = await roleId(org, 'staff');
    const admin = await roleId(org, 'tenant_admin');
    for (let round = 0; round < ROUNDS; round += 1) {
      const [r1, r2] = await Promise.all([
        api.patch(`${V}/users/${b.id}`).set(a.auth).send({ roleId: staff }),
        api.patch(`${V}/users/${a.id}`).set(b.auth).send({ roleId: staff }),
      ]);
      expect([r1.status, r2.status].sort(), `round ${round}`).toEqual([200, 400]);
      expect(await activeAdmins(tenantId), `round ${round}`).toHaveLength(1);
      const left = r1.status === 200 ? a : b;
      const demoted = left === a ? b : a;
      ok(await api.patch(`${V}/users/${demoted.id}`).set(left.auth).send({ roleId: admin }));
      expect(await activeAdmins(tenantId)).toHaveLength(2);
    }
  }, 60000);

  it('removing each other at once: exactly one request works (every round)', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { a, b, tenantId } = await twoAdmins(`RaceRemove${round}`);
      const [r1, r2] = await Promise.all([
        api.delete(`${V}/users/${b.id}`).set(a.auth),
        api.delete(`${V}/users/${a.id}`).set(b.auth),
      ]);
      expect([r1.status, r2.status].sort(), `round ${round}`).toEqual([204, 400]);
      expect(await activeAdmins(tenantId), `round ${round}`).toHaveLength(1);
    }
  }, 60000);

  it('two Super Admins deleting their own accounts at once: one account goes, the other stays', async () => {
    const { a, b, tenantId } = await twoAdmins('RaceSelfDelete');
    const [r1, r2] = await Promise.all([
      api.post(`${V}/account/delete`).set(a.auth).send({ password: PW }),
      api.post(`${V}/account/delete`).set(b.auth).send({ password: PW }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 400]);
    expect(await activeAdmins(tenantId)).toHaveLength(1);
  }, 60000);
});

describe('the guard itself (services/admin-guard.js)', () => {
  const run = async (org, fn) => tenantStore.run({ tenantId: org.user.tenantId }, async () => fn(await buildContext(org.token)));

  it('puts changes in a line: the second change starts only when the first has finished', async () => {
    const { org, a, b } = await twoAdmins('Line');
    const events = [];
    const slow = (tag, ms) => () => new Promise((resolve) => { events.push(`${tag}:start`); setTimeout(() => { events.push(`${tag}:end`); resolve(tag); }, ms); });
    const ub = await User.findOne({ _id: b.id }).setOptions(X);
    const ua = await User.findOne({ _id: a.id }).setOptions(X);
    const [one, two] = await run(org, (ctx) => Promise.all([
      keepOneAdmin(ctx, ub, { apply: slow('first', 150), undo: async () => {} }),
      keepOneAdmin(ctx, ua, { apply: slow('second', 10), undo: async () => {} }),
    ]));
    expect([one, two].sort()).toEqual(['first', 'second']);
    // Whichever took the line first finished before the other started.
    const [x, y] = events[0].startsWith('first') ? ['first', 'second'] : ['second', 'first'];
    expect(events).toEqual([`${x}:start`, `${x}:end`, `${y}:start`, `${y}:end`]);
  });

  it('counts again after the write and puts it back when the company is left with none (a writer that does not take the lock)', async () => {
    const { org, a, b, tenantId } = await twoAdmins('Recount');
    const ub = await User.findOne({ _id: b.id }).setOptions(X);
    // apply() disables b and, behind the guard's back, a as well.
    const apply = async () => {
      await User.updateOne({ tenantId, _id: b.id }, { $set: { status: 'disabled' } }).setOptions(X);
      await User.updateOne({ tenantId, _id: a.id }, { $set: { status: 'disabled' } }).setOptions(X);
    };
    const undo = () => User.updateOne({ tenantId, _id: b.id }, { $set: { status: 'active' } }).setOptions(X);
    await expect(run(org, (ctx) => keepOneAdmin(ctx, ub, { apply, undo }))).rejects.toMatchObject({ status: 400 });
    const rows = await User.find({ tenantId, _id: { $in: [a.id, b.id] } }).setOptions(X).lean();
    expect(Object.fromEntries(rows.map((r) => [String(r._id), r.status]))).toEqual({ [b.id]: 'active', [a.id]: 'disabled' }); // b is back; the rogue write on a is not the guard's to undo
  });

  it('refuses before writing when nobody else is left, and lets a change that cannot reduce the admins pass', async () => {
    const org = await newOrg('Alone');
    const tenantId = org.user.tenantId;
    const me = await User.findOne({ _id: org.user.id }).setOptions(X);
    let wrote = false;
    await expect(run(org, (ctx) => keepOneAdmin(ctx, me, { apply: async () => { wrote = true; }, undo: async () => {} }))).rejects.toMatchObject({ status: 400 });
    expect(wrote).toBe(false);
    // A person who is not a Super Admin is not counted: the change runs.
    const staff = await addMember(org, 'staff');
    const them = await User.findOne({ _id: staff.id }).setOptions(X);
    expect(await run(org, (ctx) => keepOneAdmin(ctx, them, { apply: async () => 'done' }))).toBe('done');
    expect(await activeAdmins(tenantId)).toHaveLength(1);
  });

  it('a lock whose holder died frees itself', async () => {
    const { org, b, tenantId } = await twoAdmins('Stale');
    await AdminGuard.updateOne({ _id: `admins:${tenantId}` }, { $set: { lockedUntil: new Date(Date.now() - 1000), token: 'dead' } }, { upsert: true });
    const ub = await User.findOne({ _id: b.id }).setOptions(X);
    expect(await run(org, (ctx) => keepOneAdmin(ctx, ub, { apply: async () => 'done' }))).toBe('done');
    const row = await AdminGuard.findById(`admins:${tenantId}`).lean();
    expect(row.lockedUntil).toBeNull(); // released when finished
  });
});
