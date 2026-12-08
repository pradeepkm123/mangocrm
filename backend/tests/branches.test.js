import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const lead = (org, name, branch) => {
  const req = api.post('/api/v1/leads').set(org.auth);
  if (branch) req.set('X-Branch', branch);
  return req.send({ firstName: name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
};
const names = (res) => res.body.data.map((l) => l.firstName || l.name).sort();

describe('branches', () => {
  it('lets admins manage branches and blocks duplicates and other roles', async () => {
    const org = await newOrg('Branchy');
    const a = await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven', code: 'HVN' });
    expect(a.status).toBe(201);
    expect((await api.post('/api/v1/branches').set(org.auth).send({ name: 'heaven' })).status).toBe(409);
    const tech = await addMember(org, 'technician');
    expect((await api.post('/api/v1/branches').set(tech.auth).send({ name: 'Other' })).status).toBe(403);
    const list = await api.get('/api/v1/branches').set(tech.auth);
    expect(list.status).toBe(200);
    expect(list.body.data.map((b) => b.name)).toEqual(['Heaven']);
  });

  it('tags new records with the viewed branch and narrows lists to it', async () => {
    const org = await newOrg('Twin');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    const l1 = await lead(org, 'Heaven lead', h);
    expect(l1.status).toBe(201);
    await lead(org, 'G lead', g);
    await lead(org, 'Shared lead');

    const all = await api.get('/api/v1/leads').set(org.auth);
    expect(names(all)).toEqual(['G lead', 'Heaven lead', 'Shared lead']);
    const onlyH = await api.get('/api/v1/leads').set(org.auth).set('X-Branch', h);
    expect(names(onlyH)).toEqual(['Heaven lead', 'Shared lead']);

    // Reading a record by id is never narrowed (links across branches keep working).
    const gLead = all.body.data.find((l) => (l.firstName || l.name) === 'G lead');
    expect((await api.get(`/api/v1/leads/${gLead.id}`).set(org.auth).set('X-Branch', h)).status).toBe(200);

    // Dashboard figures follow the switcher too (aggregates use branchMatch()).
    const dashAll = await api.get('/api/v1/dashboard').set(org.auth);
    const dashH = await api.get('/api/v1/dashboard').set(org.auth).set('X-Branch', h);
    expect(dashAll.body.data.leads.total).toBe(3);
    expect(dashH.body.data.leads.total).toBe(2);
    expect(dashH.body.data.leads.funnel.reduce((s, f) => s + f.n, 0)).toBe(2);

    // A foreign or unknown branch header is ignored (= all branches).
    const other = await newOrg('Other');
    const foreign = (await api.post('/api/v1/branches').set(other.auth).send({ name: 'X' })).body.data.id;
    expect(names(await api.get('/api/v1/leads').set(org.auth).set('X-Branch', foreign))).toHaveLength(3);
  });

  it('gives records the creator\'s home branch when viewing all branches', async () => {
    const org = await newOrg('Home');
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    const sales = await addMember(org, 'sales_manager', { branchId: g });
    const r = await lead(sales, 'From sales');
    expect(r.status).toBe(201);
    const list = await api.get('/api/v1/leads').set(org.auth).set('X-Branch', g);
    expect(names(list)).toContain('From sales');
    const users = await api.get('/api/v1/users').set(org.auth);
    const u = users.body.data.users ? users.body.data.users.find((x) => x.id === sales.id) : users.body.data.find((x) => x.id === sales.id);
    expect(u.branchId.name).toBe('G Media');
  });

  it('narrows projects and their status counts to the viewed branch', async () => {
    const org = await newOrg('Proj');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    expect((await api.post('/api/v1/projects').set(org.auth).set('X-Branch', h).send({ name: 'Heaven site' })).status).toBe(201);
    expect((await api.post('/api/v1/projects').set(org.auth).set('X-Branch', g).send({ name: 'G site' })).status).toBe(201);
    const inG = await api.get('/api/v1/projects?tab=all').set(org.auth).set('X-Branch', g);
    expect(inG.body.data.map((p) => p.name)).toEqual(['G site']);
    expect((await api.get('/api/v1/projects/stats').set(org.auth).set('X-Branch', g)).body.data.total).toBe(1);
    expect((await api.get('/api/v1/projects/stats').set(org.auth)).body.data.total).toBe(2);
  });

  it('accepts a branch chosen on the form, refuses a foreign branch, and lets it be changed', async () => {
    const org = await newOrg('Pick');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    // Chosen on the form while viewing another branch: the choice wins.
    const r = await api.post('/api/v1/leads').set(org.auth).set('X-Branch', h).send({ firstName: 'Picked', phone: '9811122233', branchId: g });
    expect(r.status).toBe(201);
    expect(r.body.data.branchId).toBe(g);
    const other = await newOrg('Foreign');
    const foreign = (await api.post('/api/v1/branches').set(other.auth).send({ name: 'X' })).body.data.id;
    expect((await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Bad', phone: '9811122244', branchId: foreign })).status).toBe(400);
    const moved = await api.patch(`/api/v1/leads/${r.body.data.id}`).set(org.auth).send({ branchId: h });
    expect(moved.status).toBe(200);
    expect(moved.body.data.branchId).toBe(h);
    expect((await api.patch(`/api/v1/leads/${r.body.data.id}`).set(org.auth).send({ branchId: foreign })).status).toBe(400);
    const c = await api.post('/api/v1/customers').set(org.auth).send({ name: 'Cust', phone: '9811122255', branchId: h });
    expect(c.status).toBe(201);
    expect(c.body.data.branchId).toBe(h);
  });

  it('refuses to delete a branch that is still in use, but allows switching it off', async () => {
    const org = await newOrg('Del');
    const b = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Old' })).body.data.id;
    await lead(org, 'Tagged', b);
    expect((await api.delete(`/api/v1/branches/${b}`).set(org.auth)).status).toBe(400);
    expect((await api.patch(`/api/v1/branches/${b}`).set(org.auth).send({ active: false })).status).toBe(200);
    // An inactive branch no longer narrows lists.
    expect(names(await api.get('/api/v1/leads').set(org.auth).set('X-Branch', b))).toEqual(['Tagged']);
    const empty = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Unused' })).body.data.id;
    expect((await api.delete(`/api/v1/branches/${empty}`).set(org.auth)).status).toBe(200);
  });
});
