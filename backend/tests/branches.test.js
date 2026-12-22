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
    expect(list.body.data[0].admin).toBeNull();
    // The branch's Admin staff is named on it (the To-do page opens on their list for the Super Admin).
    const head = await addMember(org, 'branch_admin', { branchId: a.body.data.id });
    await addMember(org, 'sales_executive', { branchId: a.body.data.id });
    const named = (await api.get('/api/v1/branches').set(org.auth)).body.data[0];
    expect(named.admin).toMatchObject({ id: head.id });
    expect(named.admin.name).toBeTruthy();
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
    // The Super Admin's switcher shows that branch alone: a record with no branch shows under All branches.
    const onlyH = await api.get('/api/v1/leads').set(org.auth).set('X-Branch', h);
    expect(names(onlyH)).toEqual(['Heaven lead']);

    // Reading a record by id is never narrowed (links across branches keep working).
    const gLead = all.body.data.find((l) => (l.firstName || l.name) === 'G lead');
    expect((await api.get(`/api/v1/leads/${gLead.id}`).set(org.auth).set('X-Branch', h)).status).toBe(200);

    // Dashboard figures follow the switcher too (aggregates use branchMatch()).
    const dashAll = await api.get('/api/v1/dashboard').set(org.auth);
    const dashH = await api.get('/api/v1/dashboard').set(org.auth).set('X-Branch', h);
    expect(dashAll.body.data.leads.total).toBe(3);
    expect(dashH.body.data.leads.total).toBe(1);
    expect(dashH.body.data.leads.funnel.reduce((s, f) => s + f.n, 0)).toBe(1);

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

  it('keeps shared records (no branch) for someone held to their branch, but not in the Super Admin\'s branch view', async () => {
    const org = await newOrg('Shared');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const salesH = await addMember(org, 'sales_executive', { branchId: h });
    const headH = await addMember(org, 'branch_admin', { branchId: h });
    const mk = (name, branch) => {
      const req = api.post('/api/v1/leads').set(org.auth);
      if (branch) req.set('X-Branch', branch);
      return req.send({ firstName: name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, assigneeId: salesH.id });
    };
    expect((await mk('Heaven lead', h)).status).toBe(201);
    expect((await mk('Shared lead')).status).toBe(201);
    expect(names(await api.get('/api/v1/leads').set(org.auth).set('X-Branch', h))).toEqual(['Heaven lead']);
    expect(names(await api.get('/api/v1/leads').set(headH.auth))).toEqual(['Heaven lead', 'Shared lead']);
  });

  it('shows the picked branch\'s to-dos: its people\'s, and ones linked to its records', async () => {
    const org = await newOrg('Todos');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    const salesH = await addMember(org, 'sales_executive', { branchId: h });
    const salesG = await addMember(org, 'sales_executive', { branchId: g });
    const today = (await api.get('/api/v1/tasks').set(org.auth)).body.data.today;
    const hLead = (await lead(org, 'Heaven lead', h)).body.data;
    const gLead = (await lead(org, 'G lead', g)).body.data;
    const task = async (body) => {
      const r = await api.post('/api/v1/tasks').set(org.auth).send({ date: today, ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    };
    await task({ title: 'Heaven staff task', assigneeId: salesH.id });
    await task({ title: 'G staff task', assigneeId: salesG.id });
    await task({ title: 'My own task' });
    await task({ title: 'My Heaven lead call', related: { kind: 'lead', id: hLead.id } });
    await task({ title: 'My G lead call', related: { kind: 'lead', id: gLead.id } });
    const titles = async (q, branch) => {
      const req = api.get(`/api/v1/tasks${q}`).set(org.auth);
      if (branch) req.set('X-Branch', branch);
      const r = await req;
      expect(r.status).toBe(200);
      return r.body.data.items.map((t) => t.title).sort();
    };
    expect(await titles('', null)).toHaveLength(5);
    expect(await titles('', h)).toEqual(['Heaven staff task', 'My Heaven lead call']);
    expect(await titles('', g)).toEqual(['G staff task', 'My G lead call']);
    // "My list": the Super Admin's own to-dos without a branch show under All branches only.
    expect(await titles('?userId=me', h)).toEqual(['My Heaven lead call']);
    expect(await titles('?userId=me', null)).toEqual(['My G lead call', 'My Heaven lead call', 'My own task']);
    // The date strip and the dashboard count the same way.
    const days = (await api.get(`/api/v1/tasks/days?from=${today}&to=${today}`).set(org.auth).set('X-Branch', h)).body.data;
    expect(days[today]).toEqual({ n: 2, open: 2 });
    const dash = (await api.get('/api/v1/dashboard').set(org.auth).set('X-Branch', h)).body.data;
    expect(dash.tasks.pending).toBe(1);
    expect((await api.get('/api/v1/dashboard').set(org.auth)).body.data.tasks.pending).toBe(3);

    // The dashboard's "Today's plan" lists the same to-dos, and a branch view never marks the
    // ones it leaves out as gone from the person's saved day plan.
    const plan = async (branch) => {
      const r = await api.get('/api/v1/guide/today').set(org.auth).set(branch ? { 'X-Branch': branch } : {});
      expect(r.status).toBe(200);
      return r.body.data.items.filter((i) => i.kind === 'task').map((i) => i.title).sort();
    };
    const mine = ['My G lead call', 'My Heaven lead call', 'My own task'];
    expect(await plan(null)).toEqual(mine);
    expect(await plan(h)).toEqual(['My Heaven lead call']);
    expect(await plan(null)).toEqual(mine);
    expect((await api.get('/api/v1/guide/day').set(org.auth)).body.data.goneWithoutProof).toBe(0);
  });

  it('shows the picked branch\'s payments and revenue, through their invoice, ticket or customer', async () => {
    const org = await newOrg('Pays');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    const sale = async (branch, name, rupees) => {
      const c = (await api.post('/api/v1/customers').set(org.auth).set('X-Branch', branch).send({ name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` })).body.data;
      const inv = await api.post('/api/v1/billing/docs').set(org.auth).set('X-Branch', branch).send({ type: 'invoice', customerId: c.id, items: [{ name: 'Camera', qty: 1, unitPrice: rupees, gstRate: 0 }], saveAs: 'final' });
      expect(inv.status, JSON.stringify(inv.body)).toBe(201);
      const p = await api.post('/api/v1/payments').set(org.auth).send({ docId: inv.body.data.id, amount: rupees, mode: 'Cash' });
      expect(p.status, JSON.stringify(p.body)).toBe(201);
      return c;
    };
    const hCust = await sale(h, 'Heaven Stores', 1000);
    await sale(g, 'G Traders', 2500);
    // A payment on account (no invoice) follows its customer's branch.
    expect((await api.post('/api/v1/payments').set(org.auth).send({ customerId: hCust.id, amount: 300, mode: 'UPI' })).status).toBe(201);
    const pays = async (branch) => {
      const req = api.get('/api/v1/payments').set(org.auth);
      if (branch) req.set('X-Branch', branch);
      return (await req).body;
    };
    expect((await pays(null)).meta.total).toBe(3);
    const inH = await pays(h);
    expect(inH.meta.total).toBe(2);
    expect(inH.data.map((p) => p.amount).sort((a, b) => a - b)).toEqual([30000, 100000]);
    expect((await pays(g)).data.map((p) => p.amount)).toEqual([250000]);
    const rev = async (branch) => (await api.get('/api/v1/dashboard').set(org.auth).set(branch ? { 'X-Branch': branch } : {})).body.data.revenue.collected;
    expect(await rev(null)).toBe(380000);
    expect(await rev(h)).toBe(130000);
    expect(await rev(g)).toBe(250000);
    const overview = (await api.get('/api/v1/billing/overview').set(org.auth).set('X-Branch', g)).body.data;
    expect(overview.sales).toMatchObject({ month: 250000, received: 250000 });

    // Payments page timeline: the branch's customer payments; money with no branch under All branches only.
    expect((await api.post('/api/v1/billing/expenses').set(org.auth).send({ category: 'Rent', amount: 800, mode: 'Cash' })).status).toBe(201);
    const timeline = async (branch) => (await api.get('/api/v1/billing/timeline').set(org.auth).set(branch ? { 'X-Branch': branch } : {})).body.meta;
    const tAll = await timeline(null);
    expect(tAll.totals).toMatchObject({ in: 380000, out: 80000 });
    expect(tAll.branchOnly).toEqual([]);
    const tH = await timeline(h);
    expect(tH.totals).toMatchObject({ in: 130000, out: 0, customerPayments: { n: 2, amount: 130000 } });
    expect(tH.kinds).toEqual(['payment', 'vendor_payment', 'expense', 'entry']);
    expect(tH.branchOnly).toEqual(['vendor_payment', 'expense', 'entry']);
  });

  it('keeps people-based lists to the picked branch\'s people', async () => {
    const org = await newOrg('People');
    const h = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'Heaven' })).body.data.id;
    const g = (await api.post('/api/v1/branches').set(org.auth).send({ name: 'G Media' })).body.data.id;
    const salesH = await addMember(org, 'sales_executive', { branchId: h });
    const salesG = await addMember(org, 'sales_executive', { branchId: g });
    const ids = (rows) => rows.map((r) => r.id || r.user?.id).filter(Boolean).sort();
    const get = (path, branch) => api.get(`/api/v1${path}`).set(org.auth).set(branch ? { 'X-Branch': branch } : {});
    const emp = async (branch) => ids((await get('/payroll/employees', branch)).body.data);
    expect(await emp(h)).toEqual([salesH.id]);
    expect(await emp(g)).toEqual([salesG.id]);
    expect(await emp(null)).toEqual(expect.arrayContaining([salesH.id, salesG.id]));
    const perf = async (branch) => ids((await get('/reports/performance', branch)).body.data);
    expect(await perf(h)).toEqual([salesH.id]);
    expect((await perf(null)).length).toBeGreaterThanOrEqual(3);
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
