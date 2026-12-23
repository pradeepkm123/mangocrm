import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

const V = '/api/v1';
const R = { crossTenant: true };
const me = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data;
const auditActions = async (org) => (await api.get(`${V}/audit-logs`).set(org.auth)).body.data.map((a) => a.action);
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10); // India date, n days on
const job = (extra = {}) => ({
  title: 'Service Technician', department: 'Service', type: 'full_time', openings: 2,
  experience: '1–3 years', salary: '₹18,000 a month', skills: ['CCTV', 'Cabling'],
  description: 'Install and service cameras at customer sites.', howToApply: 'Send your CV to HR.',
  closesOn: ymd(14), ...extra,
});
const post = (who, body = job()) => api.post(`${V}/vacancies`).set(who.auth).send(body);
const titles = async (who, query = {}, headers = {}) => (await api.get(`${V}/vacancies`).query(query).set({ ...who.auth, ...headers })).body.data.items.map((v) => v.title);

describe('Job Vacancies', () => {
  it('HR and the Super Admin post, edit and delete vacancies; everyone else only views them', async () => {
    const org = await newOrg('Hiring');
    await setOrgPlan(org, 'enterprise');
    const branchId = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data.id;
    const hr = await addMember(org, 'hr');
    const others = {};
    for (const k of ['branch_admin', 'sales_admin']) others[k] = await addMember(org, k, { branchId });
    for (const k of ['sales_executive', 'technician', 'staff', 'finance']) others[k] = await addMember(org, k);

    // The Super Admin posts one, HR another.
    const a = await post(org, job({ title: 'Accounts Assistant', department: 'Accounts', type: 'part_time', openings: 1 }));
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data).toMatchObject({ title: 'Accounts Assistant', type: 'part_time', status: 'open', state: 'open', daysLeft: 14, branch: null });
    const h = await post(hr, job({ branchId, skills: ['CCTV', ' cctv ', '', 'Cabling'] }));
    expect(h.status, JSON.stringify(h.body)).toBe(201);
    expect(h.body.data).toMatchObject({ title: 'Service Technician', openings: 2, skills: ['CCTV', 'Cabling'], branch: { id: branchId, name: 'North' }, postedBy: { id: hr.id } });

    // Everyone sees both, but not who posted them, and can open one.
    for (const [k, who] of Object.entries(others)) {
      const perms = (await me(who)).permissions;
      expect(perms, k).toContain('vacancies.view');
      expect(perms, k).not.toContain('vacancies.manage');
      const list = (await api.get(`${V}/vacancies`).set(who.auth)).body.data;
      expect(list.manage, k).toBe(false);
      expect(list.counts, k).toBeUndefined();
      expect(list.items.map((v) => v.title).sort(), k).toEqual(['Accounts Assistant', 'Service Technician']);
      expect(list.items[0].postedBy, k).toBeUndefined();
      expect(list.items[0].createdBy, k).toBeUndefined();
      const one = await api.get(`${V}/vacancies/${h.body.data.id}`).set(who.auth);
      expect(one.status, k).toBe(200);
      expect(one.body.data.description).toBe('Install and service cameras at customer sites.');
    }

    // Nobody else posts, edits or deletes one.
    for (const [k, who] of Object.entries(others)) {
      expect((await post(who)).status, k).toBe(403);
      expect((await api.patch(`${V}/vacancies/${a.body.data.id}`).set(who.auth).send(job({ title: 'Changed' }))).status, k).toBe(403);
      expect((await api.delete(`${V}/vacancies/${a.body.data.id}`).set(who.auth)).status, k).toBe(403);
    }
    expect((await titles(org)).sort()).toEqual(['Accounts Assistant', 'Service Technician']);

    // HR edits the Super Admin's post; the Super Admin edits HR's; leaving out an optional field clears it.
    const { salary: _s, ...noSalary } = job({ title: 'Senior Accounts Assistant', department: 'Accounts', openings: 3 });
    const e1 = await api.patch(`${V}/vacancies/${a.body.data.id}`).set(hr.auth).send(noSalary);
    expect(e1.status, JSON.stringify(e1.body)).toBe(200);
    expect(e1.body.data).toMatchObject({ title: 'Senior Accounts Assistant', openings: 3, updatedByUser: { id: hr.id } });
    expect(e1.body.data.salary).toBeUndefined();
    const e2 = await api.patch(`${V}/vacancies/${h.body.data.id}`).set(org.auth).send(job({ branchId, status: 'on_hold' }));
    expect(e2.body.data).toMatchObject({ status: 'on_hold', state: 'on_hold', daysLeft: null });

    // HR deletes one; it is gone for everyone (and kept as deleted for the audit trail).
    expect((await api.delete(`${V}/vacancies/${a.body.data.id}`).set(hr.auth)).status).toBe(204);
    expect((await api.get(`${V}/vacancies/${a.body.data.id}`).set(org.auth)).status).toBe(404);
    expect(await titles(org)).toEqual(['Service Technician']);
    const { Vacancy } = await import('../src/modules/vacancies/model.js');
    const gone = await Vacancy.findById(a.body.data.id).setOptions({ ...R, withDeleted: true }).lean();
    expect(gone.deletedAt).toBeTruthy();
    expect(String(gone.deletedBy)).toBe(hr.id);
    // The Super Admin deletes too.
    expect((await api.delete(`${V}/vacancies/${h.body.data.id}`).set(org.auth)).status).toBe(204);
    expect(await titles(org)).toEqual([]);
    expect(await auditActions(org)).toEqual(expect.arrayContaining(['vacancies.create', 'vacancies.update', 'vacancies.delete']));
  });

  it('people who only view see the open jobs; HR sees on hold and closed too, with counts', async () => {
    const org = await newOrg('States');
    const sales = await addMember(org, 'sales_executive');
    const ids = {};
    for (const [title, extra] of [['Open now', {}], ['No closing date', { closesOn: null }], ['Paused', { status: 'on_hold' }], ['Filled', { status: 'closed' }], ['Last day today', { closesOn: ymd(0) }]]) {
      const r = await post(org, job({ title, ...extra }));
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      ids[title] = r.body.data.id;
    }
    // Past its last day while still marked open: counts as closed.
    const { Vacancy } = await import('../src/modules/vacancies/model.js');
    await Vacancy.updateOne({ _id: ids['Open now'] }, { $set: { closesOn: ymd(-1) } }).setOptions(R);

    expect((await titles(sales)).sort()).toEqual(['Last day today', 'No closing date']);
    // A viewer cannot widen the list or open a job that is not open.
    expect((await titles(sales, { state: 'closed' })).sort()).toEqual(['Last day today', 'No closing date']);
    for (const t of ['Open now', 'Paused', 'Filled']) expect((await api.get(`${V}/vacancies/${ids[t]}`).set(sales.auth)).status, t).toBe(404);
    expect((await api.get(`${V}/vacancies/${ids['Last day today']}`).set(sales.auth)).body.data.daysLeft).toBe(0);

    const all = (await api.get(`${V}/vacancies`).set(org.auth)).body.data;
    expect(all.manage).toBe(true);
    expect(all.items).toHaveLength(5);
    expect(all.counts).toEqual({ open: 2, on_hold: 1, closed: 2 });
    expect(all.items.find((v) => v.title === 'Open now')).toMatchObject({ status: 'open', state: 'closed', daysLeft: null });
    expect((await titles(org, { state: 'open' })).sort()).toEqual(['Last day today', 'No closing date']);
    expect(await titles(org, { state: 'on_hold' })).toEqual(['Paused']);
    expect((await titles(org, { state: 'closed' })).sort()).toEqual(['Filled', 'Open now']);
    expect((await api.get(`${V}/vacancies`).query({ state: 'everything' }).set(org.auth)).status).toBe(422);

    // An expired job reopens only with a new last day (or none); closing it needs no date change.
    const expired = job({ title: 'Open now', closesOn: ymd(-1) });
    const reopen = await api.patch(`${V}/vacancies/${ids['Open now']}`).set(org.auth).send(expired);
    expect(reopen.status).toBe(400);
    expect(reopen.body.error.message).toMatch(/last day to apply has passed/i);
    expect((await api.patch(`${V}/vacancies/${ids['Open now']}`).set(org.auth).send({ ...expired, status: 'closed' })).status).toBe(200);
    expect((await api.patch(`${V}/vacancies/${ids['Open now']}`).set(org.auth).send({ ...expired, closesOn: ymd(7) })).body.data.state).toBe('open');
  });

  it('checks what is posted', async () => {
    const org = await newOrg('Checks');
    const bad = async (body) => {
      const r = await post(org, body);
      return { status: r.status, fields: Object.keys(r.body.error?.details?.fieldErrors || {}) };
    };
    expect(await bad(job({ title: '', openings: 0 }))).toEqual({ status: 422, fields: ['title', 'openings'] });
    expect((await bad(job({ title: '' }))).status).toBe(422);
    expect((await bad(job({ description: 'Short' }))).status).toBe(422);
    expect((await bad(job({ openings: 0 }))).status).toBe(422);
    expect((await bad(job({ openings: 1.5 }))).status).toBe(422);
    expect((await bad(job({ type: 'freelance' }))).status).toBe(422);
    expect((await bad(job({ status: 'archived' }))).status).toBe(422);
    expect((await bad(job({ closesOn: '23-12-2026' }))).status).toBe(422);
    expect((await bad(job({ skills: Array.from({ length: 21 }, (_, i) => `Skill ${i}`) }))).status).toBe(422);
    expect((await bad(job({ branchId: 'nope' }))).status).toBe(422);
    // A last day already gone, on a new open job.
    const past = await post(org, job({ closesOn: ymd(-1) }));
    expect(past.status).toBe(400);
    // Another company's branch.
    const other = await newOrg('Other');
    const theirs = (await api.post(`${V}/branches`).set(other.auth).send({ name: 'Theirs' })).body.data.id;
    const wrong = await post(org, job({ branchId: theirs }));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.message).toMatch(/one of your branches/i);
    // A closed job may carry a past date; an empty closing date means none.
    expect((await post(org, job({ status: 'closed', closesOn: ymd(-3) }))).status).toBe(201);
    const none = await post(org, job({ closesOn: '' }));
    expect(none.status).toBe(201);
    expect(none.body.data.closesOn).toBeNull();
    expect((await titles(org)).length).toBe(2);
  });

  it('keeps each company’s vacancies to itself, and the branch switcher narrows the list', async () => {
    const org = await newOrg('Mine');
    const other = await newOrg('Theirs');
    const north = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data.id;
    const south = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South' })).body.data.id;
    await post(org, job({ title: 'Head office job' }));
    await post(org, job({ title: 'North job', branchId: north }));
    await post(org, job({ title: 'South job', branchId: south }));
    const theirs = (await post(other, job({ title: 'Their job' }))).body.data.id;

    expect((await titles(org)).sort()).toEqual(['Head office job', 'North job', 'South job']);
    expect((await titles(org, {}, { 'X-Branch': north })).sort()).toEqual(['Head office job', 'North job']);
    expect(await titles(other)).toEqual(['Their job']);
    expect((await api.get(`${V}/vacancies/${theirs}`).set(org.auth)).status).toBe(404);
    expect((await api.patch(`${V}/vacancies/${theirs}`).set(org.auth).send(job())).status).toBe(404);
    expect((await api.delete(`${V}/vacancies/${theirs}`).set(org.auth)).status).toBe(404);
    expect((await api.get(`${V}/vacancies/not-an-id`).set(org.auth)).status).toBe(404);
  });

  it('managing vacancies stays with HR and the Super Admin: no other role or personal grant carries it', async () => {
    const org = await newOrg('Locked');
    const sales = await addMember(org, 'sales_executive');
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data;
    const item = roles.catalog.items.find((i) => i.key === 'vacancies.manage');
    expect(item).toMatchObject({ group: 'Attendance & pay', only: ['hr'], onlyLabel: 'HR and Super Admin only' });
    expect(roles.catalog.items.find((i) => i.key === 'vacancies.view').group).toBe('Menus');
    expect(roles.roles.find((r) => r.key === 'hr').permissions).toEqual(expect.arrayContaining(['vacancies.view', 'vacancies.manage']));
    for (const r of roles.roles.filter((x) => !['tenant_admin', 'hr'].includes(x.key))) {
      expect(r.permissions, r.key).toContain('vacancies.view');
      expect(r.permissions, r.key).not.toContain('vacancies.manage');
    }

    // A personal grant of it does nothing.
    const base = (await api.get(`${V}/users/${sales.id}/features`).set(org.auth)).body.data;
    await api.put(`${V}/users/${sales.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'vacancies.manage'] });
    expect((await me(sales)).permissions).not.toContain('vacancies.manage');
    expect((await post(sales)).status).toBe(403);

    // Nor does a role that does not work like HR; one that works like HR may hold it.
    const ba = roles.roles.find((r) => r.key === 'branch_admin');
    const saved = await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: ba.id, permissions: [...ba.permissions, 'vacancies.manage'] }] });
    expect(saved.body.data.roles.find((r) => r.key === 'branch_admin').permissions).not.toContain('vacancies.manage');
    const own = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Recruiters', scope: 'own', permissions: ['vacancies.view', 'vacancies.manage'] });
    expect(own.status).toBe(201);
    expect(own.body.data.permissions).not.toContain('vacancies.manage');
    const hrLike = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Recruitment Desk', worksLike: 'hr' });
    expect(hrLike.body.data.permissions).toContain('vacancies.manage');

    // Viewing can be taken away from a person in Roles & features.
    await api.put(`${V}/users/${sales.id}/features`).set(org.auth).send({ permissions: base.effective.filter((p) => p !== 'vacancies.view') });
    expect((await api.get(`${V}/vacancies`).set(sales.auth)).status).toBe(403);
  });

  it('the upgrade gives every role, the company’s own included, vacancies to view, and HR managing them', async () => {
    const org = await newOrg('Upgrade');
    const { Role, Tenant } = await import('../src/models/index.js');
    const t = org.user.tenantId;
    const own = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Drivers', scope: 'own', permissions: ['attendance.mark'] });
    expect(own.status).toBe(201);
    // As it was before version 12: nobody had either.
    await Role.updateMany({ tenantId: t }, { $pull: { permissions: { $in: ['vacancies.view', 'vacancies.manage'] } } }).setOptions(R);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 11 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const all = await Role.find({ tenantId: t }).setOptions(R).lean();
    for (const r of all) expect(r.permissions, r.name).toContain('vacancies.view');
    const holds = all.filter((r) => r.permissions.includes('vacancies.manage')).map((r) => r.key).sort();
    expect(holds).toEqual(['hr', 'tenant_admin']);
    // Once only: a role the administrator takes it from later keeps it off.
    await Role.updateOne({ _id: own.body.data.id }, { $pull: { permissions: 'vacancies.view' } }).setOptions(R);
    await upgradeTenantRoles();
    expect((await Role.findById(own.body.data.id).setOptions(R).lean()).permissions).not.toContain('vacancies.view');
  });
});
