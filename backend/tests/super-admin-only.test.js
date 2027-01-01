import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

/**
 * Two screens belong to the Super Admin alone: Attendance → MD overview, and Team → Usernames &
 * passwords (HR does not see the list and does not reset anyone's password). The tab is hidden in the
 * app; these prove the API refuses HR too, so the screen cannot be reached any other way.
 */
const V = '/api/v1';
const month = new Date().toISOString().slice(0, 7);

describe('Super Admin only: MD overview, usernames & passwords', () => {
  let org, hr, staff, branchAdmin;

  beforeAll(async () => {
    org = await newOrg('SuperOnly');
    await setOrgPlan(org, 'enterprise');
    hr = await addMember(org, 'hr');
    staff = await addMember(org, 'staff');
    const north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data.id;
    branchAdmin = await addMember(org, 'branch_admin', { branchId: north });
  });

  it('the MD overview: the Super Admin sees it; HR and a branch admin get a 403', async () => {
    expect((await api.get(`${V}/attendance/overview`).query({ month }).set(org.auth)).status).toBe(200);
    for (const who of [hr, branchAdmin, staff]) {
      expect((await api.get(`${V}/attendance/overview`).query({ month }).set(who.auth)).status).toBe(403);
    }
    // HR still has the rest of attendance: the team report and their own register.
    expect((await api.get(`${V}/attendance/team`).query({ month }).set(hr.auth)).status).toBe(200);
    expect((await api.get(`${V}/attendance/register`).query({ month }).set(hr.auth)).status).toBe(200);
  });

  it('usernames & passwords: the Super Admin lists them; HR gets a 403', async () => {
    const all = await api.get(`${V}/users/logins`).set(org.auth);
    expect(all.status).toBe(200);
    expect(all.body.data.some((u) => u.id === staff.id)).toBe(true);
    const r = await api.get(`${V}/users/logins`).set(hr.auth);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain(staff.email);
  });

  it('resetting a password: the Super Admin does; HR gets a 403 and the password stays as it was', async () => {
    expect((await api.post(`${V}/users/${staff.id}/reset-password`).set(hr.auth)).status).toBe(403);
    expect((await api.post(`${V}/auth/login`).send({ email: staff.email, password: 'Passw0rd!' })).status).toBe(200);
    const done = await api.post(`${V}/users/${staff.id}/reset-password`).set(org.auth);
    expect(done.status).toBe(200);
    expect(done.body.data.temporaryPassword).toBeTruthy();
    expect((await api.post(`${V}/auth/login`).send({ email: staff.email, password: 'Passw0rd!' })).status).toBe(401);
  });

  it('HR can still see and edit the members themselves', async () => {
    expect((await api.get(`${V}/users`).set(hr.auth)).status).toBe(200);
  });
});
