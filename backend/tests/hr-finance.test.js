import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
/** Future Mon–Sat dates (next week onward). */
const futureWorking = Array.from({ length: 30 }, (_, i) => addDays(today, i + 7)).filter((d) => dow(d) !== 0);
const perms = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data.permissions;
const asked = async (who) => (await api.get(`${V}/notifications`).set(who.auth)).body.data.items.filter((n) => n.type === 'leave.request');
const waiting = async (who) => api.get(`${V}/leave`).query({ scope: 'team', status: 'waiting' }).set(who.auth);

describe('HR and Finance logins; leave and permission decided by HR and the Super Admin only', () => {
  let org, avadi, branchAdmin, salesAdmin, sales, hr;
  beforeAll(async () => {
    org = await newOrg('People');
    avadi = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Avadi', code: 'AVD' })).body.data.id;
    branchAdmin = await addMember(org, 'branch_admin', { branchId: avadi });
    salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
    sales = await addMember(org, 'sales_executive', { branchId: avadi });
    hr = await addMember(org, 'hr');
  });

  it('gives HR the people desk across every branch, and keeps approving leave to HR and the Super Admin', async () => {
    const mine = await perms(hr);
    expect(mine).toEqual(expect.arrayContaining(['leave.approve', 'attendance.view_team', 'attendance.manage', 'payroll.manage', 'holidays.manage', 'team.view']));
    for (const p of ['leads.view', 'billing.view', 'payments.view', 'team.create', 'roles.manage']) expect(mine, p).not.toContain(p);
    expect(await perms(org)).toContain('leave.approve');
    // Branch admins and Sales admins see their branch's requests but do not decide them.
    for (const who of [branchAdmin, salesAdmin, sales]) {
      const p = await perms(who);
      expect(p).not.toContain('leave.approve');
    }
    expect(await perms(branchAdmin)).toContain('attendance.view_team');
    expect(await perms(salesAdmin)).toContain('attendance.view_team');
  });

  it('a branch request: the branch admin and sales admin see it, HR and the Super Admin are asked and decide', async () => {
    const r = await api.post(`${V}/leave`).set(sales.auth).send({ kind: 'permission', date: futureWorking[0], fromTime: '10:00', toTime: '11:30', reason: 'Bank work' });
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    // Asked to decide: HR and the Super Admin, nobody else.
    expect((await asked(hr)).length).toBeGreaterThan(0);
    expect((await asked(org)).length).toBeGreaterThan(0);
    expect(await asked(branchAdmin)).toEqual([]);
    expect(await asked(salesAdmin)).toEqual([]);
    for (const who of [branchAdmin, salesAdmin]) {
      const list = await waiting(who);
      expect(list.status).toBe(200);
      expect(list.body.data.find((x) => x.id === id)).toMatchObject({ canDecide: false });
      expect((await api.post(`${V}/leave/${id}/decide`).set(who.auth).send({ status: 'approved' })).status).toBe(403);
    }
    expect((await waiting(hr)).body.data.find((x) => x.id === id)).toMatchObject({ canDecide: true });
    const ok = await api.post(`${V}/leave/${id}/decide`).set(hr.auth).send({ status: 'approved', note: 'Fine' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'approved', decidedByName: expect.any(String) });

    const lv = await api.post(`${V}/leave`).set(salesAdmin.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[2], reason: 'Family function' });
    expect((await api.post(`${V}/leave/${lv.body.data.id}/decide`).set(org.auth).send({ status: 'rejected', note: 'Stock count that day' })).body.data.status).toBe('rejected');
  });

  it('HR’s own leave goes to the Super Admin', async () => {
    const own = await api.post(`${V}/leave`).set(hr.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: futureWorking[4], reason: 'Wedding' });
    expect(own.status).toBe(201);
    expect(own.body.data.canDecide).toBe(false);
    expect((await api.post(`${V}/leave/${own.body.data.id}/decide`).set(hr.auth).send({ status: 'approved' })).status).toBe(403);
    expect((await asked(org)).some((n) => n.body.includes('Wedding'))).toBe(true);
    expect((await api.post(`${V}/leave/${own.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).body.data.status).toBe('approved');
  });

  it('cannot give approving leave to another role or person in Roles & features', async () => {
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data;
    const item = roles.catalog.items.find((i) => i.key === 'leave.approve');
    expect(item).toMatchObject({ only: ['hr'], onlyLabel: 'HR and Super Admin only' });
    const ba = roles.roles.find((r) => r.key === 'branch_admin');
    const saved = await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: ba.id, permissions: [...ba.permissions, 'leave.approve'] }] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.roles.find((r) => r.key === 'branch_admin').permissions).not.toContain('leave.approve');
    const made = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Shift Lead', worksLike: 'sales_admin', permissions: ['leads.view', 'leave.approve'] });
    expect(made.status).toBe(201);
    expect(made.body.data.permissions).not.toContain('leave.approve');
    const person = await api.put(`${V}/users/${sales.id}/features`).set(org.auth).send({ permissions: ['leads.view', 'leave.approve'] });
    expect(person.status).toBe(200);
    expect(person.body.data.effective).not.toContain('leave.approve');
    expect(await perms(sales)).not.toContain('leave.approve');
    // A company role that works like HR may hold it.
    const hrLike = await api.post(`${V}/roles`).set(org.auth).send({ name: 'HR Assistant', worksLike: 'hr' });
    expect(hrLike.body.data.permissions).toContain('leave.approve');
  });

  it('only the Super Admin gives or changes the HR and Finance roles', async () => {
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data.roles;
    const hrRole = roles.find((r) => r.key === 'hr').id;
    // HR edits staff, but not another admin-level person.
    expect((await api.patch(`${V}/users/${sales.id}`).set(hr.auth).send({ title: 'Sales Executive, Avadi' })).status).toBe(200);
    expect((await api.patch(`${V}/users/${sales.id}`).set(hr.auth).send({ roleId: hrRole })).status).toBe(403);
    expect((await api.patch(`${V}/users/${branchAdmin.id}`).set(hr.auth).send({ title: 'Branch head' })).status).toBe(403);
  });

  it('a company role that works like HR or Finance is admin-level too: only the Super Admin gives it', async () => {
    const peopleDesk = await api.post(`${V}/roles`).set(org.auth).send({ name: 'People Desk', worksLike: 'hr' });
    const accounts = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Accounts Desk', worksLike: 'finance' });
    const counter = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Counter Staff', worksLike: 'sales_executive' });
    for (const r of [peopleDesk, accounts, counter]) expect(r.status).toBe(201);
    // HR may not create roles.
    expect((await api.post(`${V}/roles`).set(hr.auth).send({ name: 'Helper', worksLike: 'sales_executive' })).status).toBe(403);
    // Room for more people than the Trial plan's five.
    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'enterprise' } }).setOptions({ crossTenant: true });
    const staff = await addMember(org, 'sales_executive', { branchId: avadi });
    const change = (roleId) => api.patch(`${V}/users/${staff.id}`).set(hr.auth).send({ roleId });
    // HR moves staff to an everyday company role, but not to one that works like HR or Finance.
    expect((await change(peopleDesk.body.data.id)).status).toBe(403);
    expect((await change(accounts.body.data.id)).status).toBe(403);
    expect((await change(counter.body.data.id)).status).toBe(200);
    // The Super Admin can, and that person is then off-limits to HR.
    const made = await api.post(`${V}/users`).set(org.auth).send({ name: 'Desk Person', email: `desk-${Date.now()}@example.com`, roleId: peopleDesk.body.data.id, password: 'Passw0rd!' });
    expect(made.status).toBe(201);
    const id = made.body.data.user.id;
    expect((await api.patch(`${V}/users/${id}`).set(hr.auth).send({ title: 'People desk' })).status).toBe(403);
    // Team → Branches lists them with the admins, not the staff.
    const company = (await api.get(`${V}/users/hierarchy`).set(org.auth)).body.data.unassigned;
    expect(company.staff.map((u) => u.id)).not.toContain(id);
    expect(company.admins.find((u) => u.id === id)?.role).toMatchObject({ name: 'People Desk', worksLike: 'hr' });
  });

  it('every check-in and check-out saves the location; without one there is no punch', async () => {
    const none = await api.post(`${V}/attendance/check-in`).set(salesAdmin.auth).send({});
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('LOCATION_REQUIRED');
    expect(none.body.error.message).toMatch(/Turn on location to check in/);
    const ok = await api.post(`${V}/attendance/check-in`).set(salesAdmin.auth).send({ lat: 13.1143, lng: 80.1016, accuracy: 15 });
    expect(ok.status).toBe(201);
    expect(ok.body.data.checkIn).toMatchObject({ lat: 13.1143, lng: 80.1016, accuracy: 15 });
    expect((await api.post(`${V}/attendance/check-out`).set(salesAdmin.auth).send({})).body.error.code).toBe('LOCATION_REQUIRED');
    const out = await api.post(`${V}/attendance/check-out`).set(salesAdmin.auth).send({ lat: 13.1145, lng: 80.1019 });
    expect(out.status).toBe(200);
    expect(out.body.data.checkOut).toMatchObject({ lat: 13.1145, lng: 80.1019 });
    // HR sees where the person checked in and out.
    const reg = await api.get(`${V}/attendance/register`).query({ userId: salesAdmin.id, month: today.slice(0, 7) }).set(hr.auth);
    expect(reg.status).toBe(200);
    expect(reg.body.data.days.find((d) => d.date === today).checkIn).toMatchObject({ lat: 13.1143, lng: 80.1016 });
  });
});

describe('Finance login', () => {
  let org, finance;
  beforeAll(async () => {
    org = await newOrg('Money');
    finance = await addMember(org, 'finance');
  });

  it('opens billing, payments, purchases, expenses, cash & bank and reports across the company, not leads or leave approvals', async () => {
    const mine = await perms(finance);
    expect(mine).toEqual(expect.arrayContaining(['dashboard.view', 'billing.view', 'billing.create', 'payments.view', 'payments.create', 'purchases.view', 'expenses.view', 'expenses.create', 'accounts.view', 'accounts.manage', 'reports.view', 'payroll.manage']));
    for (const p of ['billing.delete', 'payments.delete', 'leads.view', 'services.view', 'leave.approve', 'team.create', 'roles.manage', 'settings.manage']) expect(mine, p).not.toContain(p);
    for (const path of ['/billing/overview', '/payments', '/billing/expenses', '/dashboard']) {
      expect((await api.get(`${V}${path}`).set(finance.auth)).status, path).toBe(200);
    }
    const o = (await api.get(`${V}/billing/overview`).set(finance.auth)).body.data;
    expect(o).toHaveProperty('sales');
    expect(o).toHaveProperty('payables');
    expect(o).toHaveProperty('expenses');
    expect(o).toHaveProperty('accounts');
    expect((await api.get(`${V}/leads`).set(finance.auth)).status).toBe(403);
    expect((await api.get(`${V}/leave`).query({ scope: 'team' }).set(finance.auth)).status).toBe(403);
  });
});

describe('upgrading an existing company to HR-only approvals', () => {
  it('creates the HR and Finance roles and takes approving leave away from every other role and person', async () => {
    const a = await newOrg('Before');
    const { Role, Tenant, User } = await import('../src/models/index.js');
    const X = { crossTenant: true };
    const t = a.user.tenantId;
    const lead = await addMember(a, 'sales_executive');
    // As it was before: branch roles approved leave, someone had it as a personal grant, no HR or Finance role.
    await Role.updateMany({ tenantId: t, key: { $in: ['branch_admin', 'sales_admin'] } }, { $addToSet: { permissions: 'leave.approve' } }).setOptions(X);
    await User.updateOne({ _id: lead.id }, { $set: { permGrants: ['leave.approve'] } }).setOptions(X);
    await Role.deleteMany({ tenantId: t, key: { $in: ['hr', 'finance'] } }).setOptions(X);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 8 } });
    // Even before the upgrade the old grant does nothing.
    expect(await perms(lead)).not.toContain('leave.approve');
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const by = Object.fromEntries((await Role.find({ tenantId: t }).setOptions(X).lean()).map((r) => [r.key, r]));
    expect(by.hr).toMatchObject({ name: 'HR', scope: 'all', system: true });
    expect(by.finance).toMatchObject({ name: 'Finance', scope: 'all', system: true });
    expect(by.hr.permissions).toContain('leave.approve');
    expect(by.tenant_admin.permissions).toContain('leave.approve');
    for (const k of ['branch_admin', 'sales_admin', 'sales_executive', 'technician', 'staff', 'finance']) expect(by[k].permissions, k).not.toContain('leave.approve');
    expect((await User.findById(lead.id).setOptions(X).lean()).permGrants).not.toContain('leave.approve');
  });
});
