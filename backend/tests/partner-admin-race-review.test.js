import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { User, Tenant } from '../src/models/index.js';
import { PartnerRole } from '../src/modules/partners/model.js';
import { keepOnePartnerAdmin, withGuard, AdminGuard } from '../src/services/admin-guard.js';
import { purgeTenant } from '../src/modules/data/service.js';

useTestApp();

/**
 * Review of "a partner keeps one active business administrator" (B1): a cycle of three administrators acting on each other at
 * once, what a person is told when the lock is busy (a partner's people are not told about "Super Admins"), and the lock rows of a
 * company deleted for good (one per partner: they have no tenantId path, so the sweep by tenantId cannot reach them).
 */
const V = '/api/v1';
const X = { crossTenant: true, withPartners: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const accept = async (link) => {
  const token = new URL(link).searchParams.get('token');
  return { Authorization: `Bearer ${ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken}` };
};
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;

describe('three business administrators changing each other at the same moment', () => {
  let org, tenantId, partner, A, B, C, roles;
  const role = (key) => roles.find((r) => r.key === key).id;
  const hire = async (owner, roleId, name) => {
    const add = ok(await api.post(`${V}/portal/team`).set(owner.auth).send({ name, email: mail(name.toLowerCase().replace(/\W+/g, '.')), roleId }), 201);
    return { id: add.login.id, auth: await accept(add.devInviteLink) };
  };
  const activeAdmins = async () => {
    const adminRole = await PartnerRole.findOne({ tenantId, partnerId: partner.id, key: 'admin' }).setOptions(X).lean();
    const rows = await User.find({ tenantId, tradePartnerId: partner.id, status: 'active' }).setOptions(X).lean();
    return rows.filter((u) => !u.partnerRoleId || String(u.partnerRoleId) === String(adminRole._id));
  };

  beforeAll(async () => {
    org = await newOrg('Partner admin cycle');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    const c1 = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Cycle Distributor', phone: '9840094101', company: 'Cycle Distributor' }), 201);
    partner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'distributor' }), 201);
    const add = ok(await api.post(`${V}/partners/network/${partner.id}/logins`).set(org.auth).send({ name: 'Cycle Owner', email: mail('owner') }), 201);
    A = { id: add.login.id, auth: await accept(add.devInviteLink) };
    roles = ok(await api.get(`${V}/portal/team`).set(A.auth)).roles;
    B = await hire(A, role('admin'), 'Cycle Two');
    C = await hire(A, role('admin'), 'Cycle Three');
  }, 60000);

  it('A demotes B, B demotes C and C demotes A together: at least one administrator is always left (every round)', async () => {
    for (let round = 0; round < 6; round += 1) {
      const rs = await Promise.all([
        api.patch(`${V}/portal/team/${B.id}`).set(A.auth).send({ roleId: role('sales') }),
        api.patch(`${V}/portal/team/${C.id}`).set(B.auth).send({ roleId: role('sales') }),
        api.patch(`${V}/portal/team/${A.id}`).set(C.auth).send({ roleId: role('sales') }),
      ]);
      const codes = rs.map((r) => r.status).sort();
      for (const c of codes) expect([200, 403, 409], `round ${round}: ${codes}`).toContain(c);
      // A request that failed says why, in plain words, and changed nothing.
      for (const r of rs.filter((x) => x.status === 409)) expect(r.body.error.message).toMatch(/at least one active business administrator/);
      const left = await activeAdmins();
      expect(left.length, `round ${round}: ${codes}`).toBeGreaterThanOrEqual(1);
      expect(rs.filter((r) => r.status === 200).length, `round ${round}: ${codes}`).toBeLessThanOrEqual(2);
      // Whoever is left makes all three administrators again.
      const [keep] = left;
      const keepAuth = [A, B, C].find((x) => x.id === String(keep._id)).auth;
      for (const x of [A, B, C]) if (x.id !== String(keep._id)) ok(await api.patch(`${V}/portal/team/${x.id}`).set(keepAuth).send({ roleId: role('admin') }));
      expect(await activeAdmins()).toHaveLength(3);
    }
  }, 120000);
});

describe('what a partner is told when another change is being saved', () => {
  it('the busy message speaks of business administrators, not of the company Super Admins', async () => {
    const key = 'partner-admins:busy-test';
    await AdminGuard.updateOne({ _id: key }, { $set: { lockedUntil: new Date(Date.now() + 60_000), token: 'someone' } }, { upsert: true });
    const org = await newOrg('Partner busy');
    const ctx = { tenantId: org.user.tenantId };
    const fake = { _id: new mongoose.Types.ObjectId() };
    // The company's own guard keeps its wording.
    await expect(withGuard(key, async () => 1, { waitMs: 120 })).rejects.toThrow(/Super Admins/);
    await expect(withGuard(key, async () => 1, { waitMs: 120, busy: 'x busy' })).rejects.toThrow(/x busy/);
    // A partner's lock: held by somebody else, its message is its own.
    await AdminGuard.updateOne({ _id: `partner-admins:${ctx.tenantId}:${fake._id}` }, { $set: { lockedUntil: new Date(Date.now() + 60_000), token: 'someone' } }, { upsert: true });
    const err = await keepOnePartnerAdmin(ctx, fake._id, fake, { apply: async () => 1, waitMs: 120 }).catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/business administrators/);
    expect(err.message).not.toMatch(/Super Admin/);
  });
});

describe('a company deleted for good', () => {
  it('leaves no partner lock row behind, and another company keeps its own', async () => {
    const make = async (name, phone) => {
      const org = await newOrg(name);
      await setOrgPlan(org, 'enterprise');
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: `${name} Dealer`, phone, company: `${name} Dealer` }), 201);
      const p = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
      const a = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(org.auth).send({ name: `${name} A`, email: mail('a') }), 201);
      const b = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(org.auth).send({ name: `${name} B`, email: mail('b') }), 201);
      const authA = await accept(a.devInviteLink);
      await accept(b.devInviteLink);
      // An administrator takes the other one out: the partner's lock row is made.
      ok(await api.patch(`${V}/portal/team/${b.login.id}`).set(authA).send({ status: 'disabled' }));
      return { org, partnerId: p.id };
    };
    const [gone, kept] = [await make('Purge partners one', '9840094201'), await make('Purge partners two', '9840094202')];
    const rowOf = ({ org, partnerId }) => AdminGuard.findById(`partner-admins:${org.user.tenantId}:${partnerId}`).lean();
    expect(await rowOf(gone)).not.toBeNull();
    expect(await rowOf(kept)).not.toBeNull();
    await purgeTenant(gone.org.user.tenantId);
    expect(await Tenant.findById(gone.org.user.tenantId).setOptions(X).lean()).toBeNull();
    expect(await rowOf(gone)).toBeNull();
    expect(await rowOf(kept)).not.toBeNull();
  }, 90000);
});
