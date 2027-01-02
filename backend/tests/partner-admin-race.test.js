import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { User } from '../src/models/index.js';
import { PartnerRole } from '../src/modules/partners/model.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';
import { keepOnePartnerAdmin, AdminGuard } from '../src/services/admin-guard.js';

useTestApp();

/**
 * "A partner always keeps one active business administrator", when two of its administrators act on each other at the same moment.
 * The old check counted the other administrators and THEN wrote (modules/partners/staff.js updateMember): two requests that arrived
 * together both counted the other one, both passed and both wrote, which left the partner with none. The step now runs under one lock
 * per partner (services/admin-guard.js keepOnePartnerAdmin): exactly one of the two wins.
 */
const V = '/api/v1';
const X = { crossTenant: true, withPartners: true };
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const accept = async (link) => {
  const token = new URL(link).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const ROUNDS = 5;

describe('two business administrators of a partner acting on each other at the same moment', () => {
  let org, tenantId, partner, otherPartner, A, B, C, roles, O;
  const role = (key) => roles.find((r) => r.key === key).id;
  /** Its administrator adds someone in a role; they accept the invitation. */
  const hire = async (owner, roleId, name) => {
    const add = ok(await api.post(`${V}/portal/team`).set(owner.auth).send({ name, email: mail(name.toLowerCase().replace(/\W+/g, '.')), roleId }), 201);
    return { id: add.login.id, auth: await accept(add.devInviteLink) };
  };
  /** The active administrators the partner really has. */
  const activeAdmins = async (partnerId) => {
    const adminRole = await PartnerRole.findOne({ tenantId, partnerId, key: 'admin' }).setOptions(X).lean();
    const rows = await User.find({ tenantId, tradePartnerId: partnerId, status: 'active' }).setOptions(X).lean();
    return rows.filter((u) => !u.partnerRoleId || String(u.partnerRoleId) === String(adminRole._id));
  };

  beforeAll(async () => {
    org = await newOrg('Partner admin race');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [c1, c2] = [await customer('Race Distributor', '9840094001'), await customer('Race Dealer', '9840094002')];
    partner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'distributor' }), 201);
    otherPartner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    const give = async (pid, name) => {
      const add = ok(await api.post(`${V}/partners/network/${pid}/logins`).set(org.auth).send({ name, email: mail('login') }), 201);
      return { id: add.login.id, auth: await accept(add.devInviteLink) };
    };
    A = await give(partner.id, 'Race Owner One');
    O = await give(otherPartner.id, 'Other Partner Owner');
    roles = ok(await api.get(`${V}/portal/team`).set(A.auth)).roles;
    B = await hire(A, role('admin'), 'Race Owner Two');
    C = await hire(A, role('admin'), 'Race Owner Three');
  }, 60000);

  /** Whoever was left switches the other one back on / promotes them again, so the next round starts with two. */
  const restore = async (left, gone, how) => {
    if (how === 'role') ok(await api.patch(`${V}/portal/team/${gone.id}`).set(left.auth).send({ roleId: role('admin') }));
    else ok(await api.patch(`${V}/portal/team/${gone.id}`).set(left.auth).send({ status: 'active' }));
  };

  // Three administrators are needed to set the scene below; the third is put aside (made a sales employee) for the two-admin rounds.
  const setAside = async () => ok(await api.patch(`${V}/portal/team/${C.id}`).set(A.auth).send({ roleId: role('sales') }));
  const bringBack = async () => ok(await api.patch(`${V}/portal/team/${C.id}`).set(A.auth).send({ roleId: role('admin') }));

  it('demoting each other at once: exactly one request works, the partner keeps an active administrator (every round)', async () => {
    await setAside();
    const tally = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const [r1, r2] = await Promise.all([
        api.patch(`${V}/portal/team/${B.id}`).set(A.auth).send({ roleId: role('sales') }),
        api.patch(`${V}/portal/team/${A.id}`).set(B.auth).send({ roleId: role('sales') }),
      ]);
      tally.push([r1.status, r2.status].sort().join('+'));
      expect([r1.status, r2.status].sort(), `round ${round}`).toEqual([200, 409]);
      const loser = r1.status === 409 ? r1 : r2;
      expect(loser.body.error.message).toMatch(/at least one active business administrator/);
      expect(await activeAdmins(partner.id), `round ${round}`).toHaveLength(1);
      const left = r1.status === 200 ? A : B;
      await restore(left, left === A ? B : A, 'role');
      expect(await activeAdmins(partner.id)).toHaveLength(2);
    }
    expect(tally).toEqual(Array(ROUNDS).fill('200+409'));
  }, 90000);

  it('switching each other off at once: exactly one request works (every round)', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const [r1, r2] = await Promise.all([
        api.patch(`${V}/portal/team/${B.id}`).set(A.auth).send({ status: 'disabled' }),
        api.patch(`${V}/portal/team/${A.id}`).set(B.auth).send({ status: 'disabled' }),
      ]);
      expect([r1.status, r2.status].sort(), `round ${round}`).toEqual([200, 409]);
      expect(await activeAdmins(partner.id), `round ${round}`).toHaveLength(1);
      const left = r1.status === 200 ? A : B;
      await restore(left, left === A ? B : A, 'status');
      expect(await activeAdmins(partner.id)).toHaveLength(2);
    }
  }, 90000);

  it('one demotes and the other switches off: still exactly one works', async () => {
    for (let round = 0; round < 3; round += 1) {
      const [r1, r2] = await Promise.all([
        api.patch(`${V}/portal/team/${B.id}`).set(A.auth).send({ roleId: role('accountant') }),
        api.patch(`${V}/portal/team/${A.id}`).set(B.auth).send({ status: 'disabled' }),
      ]);
      expect([r1.status, r2.status].sort(), `round ${round}`).toEqual([200, 409]);
      expect(await activeAdmins(partner.id), `round ${round}`).toHaveLength(1);
      const left = r1.status === 200 ? A : B;
      const gone = left === A ? B : A;
      // The person who was switched off is switched on again, and the one who was demoted is promoted again.
      const wasSwitchedOff = left === B; // B's request won: A was switched off
      if (wasSwitchedOff) await restore(left, gone, 'status'); else await restore(left, gone, 'role');
      expect(await activeAdmins(partner.id)).toHaveLength(2);
    }
  }, 90000);

  it('does not over-block: with a third administrator both requests work', async () => {
    await bringBack();
    expect(await activeAdmins(partner.id)).toHaveLength(3);
    const [r1, r2] = await Promise.all([
      api.patch(`${V}/portal/team/${B.id}`).set(A.auth).send({ roleId: role('sales') }),
      api.patch(`${V}/portal/team/${C.id}`).set(A.auth).send({ roleId: role('sales') }),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(await activeAdmins(partner.id)).toHaveLength(1);
    // The last one is A: nobody may take A out (B and C are sales employees now, and may not touch an administrator).
    expect((await api.patch(`${V}/portal/team/${A.id}`).set(B.auth).send({ status: 'disabled' })).status).toBe(403);
    expect(await activeAdmins(partner.id)).toHaveLength(1);
  }, 60000);

  it('another partner is not slowed or blocked by this one: its team has its own administrators', async () => {
    const solo = ok(await api.get(`${V}/portal/team`).set(O.auth));
    expect(solo.members).toHaveLength(1);
    // Its only administrator cannot be switched off by anyone in THIS partner (not its people), and its own count is untouched.
    expect((await api.patch(`${V}/portal/team/${O.id}`).set(A.auth).send({ status: 'disabled' })).status).toBe(404);
    expect(await activeAdmins(otherPartner.id)).toHaveLength(1);
  });
});

describe('the partner guard itself (services/admin-guard.js keepOnePartnerAdmin)', () => {
  let org, tenantId, p1, p2, a1, b1, a2, b2;
  const run = async (fn) => tenantStore.run({ tenantId: org.user.tenantId }, async () => fn(await buildContext(org.token)));
  const row = (id) => User.findOne({ _id: id }).setOptions(X);

  beforeAll(async () => {
    org = await newOrg('Partner guard');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [c1, c2] = [await customer('Guard Distributor', '9840094011'), await customer('Guard Dealer', '9840094012')];
    p1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'distributor' }), 201);
    p2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    const give = async (pid, name) => ok(await api.post(`${V}/partners/network/${pid}/logins`).set(org.auth).send({ name, email: mail('login') }), 201).login;
    // Company-given logins are administrators and active only once the invitation is accepted: make them active directly.
    [a1, b1, a2, b2] = [await give(p1.id, 'G A1'), await give(p1.id, 'G B1'), await give(p2.id, 'G A2'), await give(p2.id, 'G B2')];
    await User.updateMany({ tenantId, _id: { $in: [a1.id, b1.id, a2.id, b2.id] } }, { $set: { status: 'active' } }).setOptions(X);
  }, 60000);

  it('puts changes of one partner in a line: the second change starts only when the first has finished', async () => {
    const events = [];
    const slow = (tag, ms) => () => new Promise((resolve) => { events.push(`${tag}:start`); setTimeout(() => { events.push(`${tag}:end`); resolve(tag); }, ms); });
    const [ua, ub] = [await row(a1.id), await row(b1.id)];
    const out = await run((ctx) => Promise.all([
      keepOnePartnerAdmin(ctx, p1.id, ub, { apply: slow('first', 150), undo: async () => {} }),
      keepOnePartnerAdmin(ctx, p1.id, ua, { apply: slow('second', 10), undo: async () => {} }),
    ]));
    expect(out.sort()).toEqual(['first', 'second']);
    const [x, y] = events[0].startsWith('first') ? ['first', 'second'] : ['second', 'first'];
    expect(events).toEqual([`${x}:start`, `${x}:end`, `${y}:start`, `${y}:end`]);
  });

  it('a change at another partner does not wait for it', async () => {
    const events = [];
    const slow = (tag, ms) => () => new Promise((resolve) => { events.push(`${tag}:start`); setTimeout(() => { events.push(`${tag}:end`); resolve(tag); }, ms); });
    const [u1, u2] = [await row(b1.id), await row(b2.id)];
    await run((ctx) => Promise.all([
      keepOnePartnerAdmin(ctx, p1.id, u1, { apply: slow('distributor', 150), undo: async () => {} }),
      keepOnePartnerAdmin(ctx, p2.id, u2, { apply: slow('dealer', 150), undo: async () => {} }),
    ]));
    // Both started before either ended: no shared lock.
    expect(events.slice(0, 2).sort()).toEqual(['dealer:start', 'distributor:start']);
  });

  it('counts again after the write and puts it back when the partner is left with none (a writer that does not take the lock)', async () => {
    const ub = await row(b1.id);
    const apply = async () => {
      await User.updateOne({ tenantId, _id: b1.id }, { $set: { status: 'disabled' } }).setOptions(X);
      await User.updateOne({ tenantId, _id: a1.id }, { $set: { status: 'disabled' } }).setOptions(X);
    };
    const undo = () => User.updateOne({ tenantId, _id: b1.id }, { $set: { status: 'active' } }).setOptions(X);
    await expect(run((ctx) => keepOnePartnerAdmin(ctx, p1.id, ub, { apply, undo }))).rejects.toMatchObject({ status: 409 });
    expect((await row(b1.id)).status).toBe('active'); // put back
    expect((await row(a1.id)).status).toBe('disabled'); // the rogue write is not the guard's to undo
    await User.updateOne({ tenantId, _id: a1.id }, { $set: { status: 'active' } }).setOptions(X);
  });

  it('refuses before writing when nobody else is left, and lets a change that cannot reduce the administrators pass', async () => {
    // Switch b2 off: a2 is alone.
    await User.updateOne({ tenantId, _id: b2.id }, { $set: { status: 'disabled' } }).setOptions(X);
    const ua = await row(a2.id);
    let wrote = false;
    await expect(run((ctx) => keepOnePartnerAdmin(ctx, p2.id, ua, { apply: async () => { wrote = true; }, undo: async () => {} }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/at least one active business administrator/) });
    expect(wrote).toBe(false);
    // A login that is not an active administrator now (switched off) cannot reduce them: the change runs.
    const ub = await row(b2.id);
    expect(await run((ctx) => keepOnePartnerAdmin(ctx, p2.id, ub, { apply: async () => 'done' }))).toBe('done');
    await User.updateOne({ tenantId, _id: b2.id }, { $set: { status: 'active' } }).setOptions(X);
  });

  it('a partner administrator of another partner does not count', async () => {
    // a2 and b2 are administrators of the dealer; the distributor's b1 is alone with a1 switched off: the dealer's admins do not save it.
    await User.updateOne({ tenantId, _id: a1.id }, { $set: { status: 'disabled' } }).setOptions(X);
    const ub = await row(b1.id);
    await expect(run((ctx) => keepOnePartnerAdmin(ctx, p1.id, ub, { apply: async () => 'done', undo: async () => {} }))).rejects.toMatchObject({ status: 409 });
    await User.updateOne({ tenantId, _id: a1.id }, { $set: { status: 'active' } }).setOptions(X);
  });

  it('a lock whose holder died frees itself', async () => {
    await AdminGuard.updateOne({ _id: `partner-admins:${tenantId}:${p1.id}` }, { $set: { lockedUntil: new Date(Date.now() - 1000), token: 'dead' } }, { upsert: true });
    const ub = await row(b1.id);
    expect(await run((ctx) => keepOnePartnerAdmin(ctx, p1.id, ub, { apply: async () => 'done' }))).toBe('done');
    const lock = await AdminGuard.findById(`partner-admins:${tenantId}:${p1.id}`).lean();
    expect(lock.lockedUntil).toBeNull(); // released when finished
  });
});
