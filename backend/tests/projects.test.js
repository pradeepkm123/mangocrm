import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { AuditLog } from '../src/models/core.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const P = (id = '') => `/api/v1/projects${id ? `/${id}` : ''}`;
const createProject = (auth, body) => api.post(P()).set(auth).send({ name: 'Warehouse CCTV', ...body });

describe('projects', () => {
  it('creates, lists, updates and records history', async () => {
    const org = await newOrg('ProjBasic');
    const cust = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Meena Krishnan', company: 'Krishna Sweets', phone: '9876511111' })).body.data;
    const res = await createProject(org.auth, {
      customerId: cust.id, contact: { name: 'Meena Krishnan', phone: '9876511111' }, siteAddress: '4 Bazaar Street, Chennai',
      mapUrl: 'https://maps.app.goo.gl/abc123', value: 125000, startDate: '2026-12-10', endDate: '2026-12-31', scopeNotes: '8 cameras',
    });
    expect(res.status).toBe(201);
    const p = res.body.data;
    expect(p).toMatchObject({ name: 'Warehouse CCTV', status: 'Planning', value: 12500000, customer: { id: cust.id, name: 'Meena Krishnan' }, can: { edit: true, member: true } });
    expect(p.members.map((m) => m.id)).toEqual([org.user.id]);

    expect((await createProject(org.auth, { mapUrl: 'javascript:alert(1)' })).status).toBe(422);
    expect((await createProject(org.auth, { startDate: '2026-12-10', endDate: '2026-12-01' })).status).toBe(400);
    expect((await createProject(org.auth, { name: 'x' })).status).toBe(422);

    const upd = await api.patch(P(p.id)).set(org.auth).send({ status: 'In progress' });
    expect(upd.body.data.status).toBe('In progress');
    await api.patch(P(p.id)).set(org.auth).send({ status: 'Completed', siteAddress: '' });
    const done = (await api.get(P(p.id)).set(org.auth)).body.data;
    expect(done.completedAt).toBeTruthy();
    expect(done.siteAddress).toBeUndefined();

    const list = await api.get(`${P()}?tab=closed`).set(org.auth);
    expect(list.body.data.map((x) => x.id)).toEqual([p.id]);
    expect(list.body.data[0]).toMatchObject({ tasks: { total: 0, done: 0 }, customer: { name: 'Meena Krishnan' } });
    expect((await api.get(`${P()}?tab=active`).set(org.auth)).body.data).toHaveLength(0);
    expect((await api.get(`${P()}?q=sweets`).set(org.auth)).body.meta.total).toBe(0); // contact company not set
    expect((await api.get(`${P()}?q=warehouse`).set(org.auth)).body.meta.total).toBe(1);
    expect((await api.get(`${P()}/stats`).set(org.auth)).body.data).toMatchObject({ active: 0, closed: 1, total: 1, byStatus: { Completed: 1 } });

    const hist = (await api.get(`${P(p.id)}/history`).set(org.auth)).body.data.map((h) => h.summary);
    expect(hist.join(' | ')).toMatch(/Updated.*\| Status: Planning → In progress \| Created project/);

    expect((await api.delete(P(p.id)).set(org.auth)).status).toBe(204);
    expect((await api.get(P(p.id)).set(org.auth)).status).toBe(404);
  });

  it('starts a project from a lead once and links back', async () => {
    const org = await newOrg('ProjLead');
    const sales = await addMember(org, 'sales_executive');
    const lead = (await api.post('/api/v1/leads').set(org.auth).send({ title: 'Mr.', firstName: 'Karthik', lastName: 'S', company: 'KS Engineering', phone: '9876522222', email: 'k@ks.in', location: 'Salem', interest: 'CCTV installation', value: 250000, assigneeId: sales.id })).body.data;
    expect((await api.get(`${P()}/for/lead/${lead.id}`).set(org.auth)).body.data).toEqual({ project: null, hidden: false });

    const made = await api.post(`${P()}/for/lead/${lead.id}`).set(org.auth).send({});
    expect(made.status).toBe(201);
    expect(made.body.data.existed).toBe(false);
    const p = (await api.get(P(made.body.data.project.id)).set(org.auth)).body.data;
    expect(p).toMatchObject({
      name: 'KS Engineering – CCTV installation', value: 25000000, siteAddress: 'Salem', fromLead: true,
      contact: { name: 'Mr. Karthik S', phone: '9876522222', email: 'k@ks.in', company: 'KS Engineering' },
      lead: { id: lead.id, leadNo: lead.leadNo },
    });
    // The lead's salesperson can open projects, so they join the team.
    expect(p.members.map((m) => m.id).sort()).toEqual([org.user.id, sales.id].sort());

    const again = await api.post(`${P()}/for/lead/${lead.id}`).set(org.auth).send({});
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ existed: true, project: { id: p.id } });
    expect((await api.get(`${P()}/for/lead/${lead.id}`).set(sales.auth)).body.data.project.id).toBe(p.id);
    // A salesperson without projects.create cannot start one.
    expect((await api.post(`${P()}/for/lead/${lead.id}`).set(sales.auth).send({})).status).toBe(403);
  });

  it('starts a project from a service ticket', async () => {
    const org = await newOrg('ProjSvc');
    const tech = await addMember(org, 'technician');
    const svc = (await api.post('/api/v1/services').set(org.auth).send({ customer: { name: 'Al Noor School', phone: '9876533333', address: 'Vellore' }, issueType: 'Installation', description: 'New block cameras', technicianId: tech.id })).body.data;
    const made = await api.post(`${P()}/for/service/${svc.id}`).set(org.auth).send({});
    expect(made.status).toBe(201);
    const p = (await api.get(P(made.body.data.project.id)).set(org.auth)).body.data;
    expect(p).toMatchObject({ name: 'Al Noor School – Installation', siteAddress: 'Vellore', scopeNotes: 'New block cameras', linked: { services: 1 } });
    expect(p.members.map((m) => m.id)).toContain(tech.id);
    const linked = await api.get(`${P(p.id)}/services`).set(tech.auth);
    expect(linked.body.data.data.map((s) => s.id)).toEqual([svc.id]);
    expect((await api.get(`${P()}/for/service/${svc.id}`).set(tech.auth)).body.data.project.id).toBe(p.id);
  });

  it('team members see the project with scope "own"; others do not', async () => {
    const org = await newOrg('ProjScope');
    const sales = await addMember(org, 'sales_executive');
    const support = await addMember(org, 'support_executive');
    const p = (await createProject(org.auth, {})).body.data;
    expect((await api.get(P(p.id)).set(sales.auth)).status).toBe(404);
    expect((await api.get(P()).set(sales.auth)).body.data).toHaveLength(0);
    // Only people whose role can open projects can join.
    const bad = await api.post(`${P(p.id)}/members`).set(org.auth).send({ add: [support.id] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/cannot open projects/);
    const cands = (await api.get(`${P(p.id)}/candidates`).set(org.auth)).body.data.map((u) => u.id);
    expect(cands).toContain(sales.id);
    expect(cands).not.toContain(support.id);

    expect((await api.post(`${P(p.id)}/members`).set(org.auth).send({ add: [sales.id] })).body.data.members).toHaveLength(2);
    const seen = await api.get(P(p.id)).set(sales.auth);
    expect(seen.status).toBe(200);
    expect(seen.body.data.can).toMatchObject({ edit: false, member: true, addFiles: true });
    expect((await api.get(P()).set(sales.auth)).body.data.map((x) => x.id)).toEqual([p.id]);
    // View-only members cannot edit or manage the team.
    expect((await api.patch(P(p.id)).set(sales.auth).send({ name: 'Renamed' })).status).toBe(403);
    expect((await api.post(`${P(p.id)}/members`).set(sales.auth).send({ remove: [org.user.id] })).status).toBe(403);
    // The project manager cannot be removed from the team.
    expect((await api.post(`${P(p.id)}/members`).set(org.auth).send({ remove: [org.user.id] })).status).toBe(400);
    // The member is notified.
    const notes = (await api.get('/api/v1/notifications').set(sales.auth)).body.data.items;
    expect(notes.some((n) => n.type === 'project.member' && n.link === `/projects/${p.id}`)).toBe(true);
    // Removing them hides it again.
    await api.post(`${P(p.id)}/members`).set(org.auth).send({ remove: [sales.id] });
    expect((await api.get(P(p.id)).set(sales.auth)).status).toBe(404);
  });

  it('manages tasks: editors do everything, assignees move their own', async () => {
    const org = await newOrg('ProjTasks');
    const sales = await addMember(org, 'sales_executive');
    const tech = await addMember(org, 'technician');
    const outsider = await addMember(org, 'technician');
    const p = (await createProject(org.auth, { memberIds: [sales.id, tech.id] })).body.data;
    expect((await api.post(`${P(p.id)}/tasks`).set(org.auth).send({ title: 'Lay cables', assigneeId: outsider.id })).status).toBe(400);
    const t1 = await api.post(`${P(p.id)}/tasks`).set(org.auth).send({ title: 'Lay cables', assigneeId: tech.id, dueDate: '2026-12-20' });
    expect(t1.status).toBe(201);
    expect(t1.body.data).toMatchObject({ status: 'todo', assigneeId: { id: tech.id } });
    const t2 = (await api.post(`${P(p.id)}/tasks`).set(org.auth).send({ title: 'Handover', assigneeId: sales.id })).body.data;
    expect((await api.post(`${P(p.id)}/tasks`).set(tech.auth).send({ title: 'Mine' })).status).toBe(403);

    // The assignee moves their task; they cannot rename it or move someone else's.
    const moved = await api.patch(`/api/v1/project-tasks/${t1.body.data.id}`).set(tech.auth).send({ status: 'done' });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({ status: 'done', doneBy: { id: tech.id } });
    expect((await api.patch(`/api/v1/project-tasks/${t1.body.data.id}`).set(tech.auth).send({ title: 'Renamed' })).status).toBe(403);
    expect((await api.patch(`/api/v1/project-tasks/${t2.id}`).set(tech.auth).send({ status: 'doing' })).status).toBe(403);
    // Not on the team: the task is not visible at all.
    expect((await api.patch(`/api/v1/project-tasks/${t2.id}`).set(outsider.auth).send({ status: 'doing' })).status).toBe(404);

    const list = (await api.get(`${P(p.id)}/tasks`).set(sales.auth)).body.data;
    expect(list.map((t) => [t.title, t.status])).toEqual([['Lay cables', 'done'], ['Handover', 'todo']]);
    expect((await api.get(P(p.id)).set(org.auth)).body.data.tasks).toMatchObject({ total: 2, done: 1 });
    expect((await api.get(`${P(p.id)}/history`).set(org.auth)).body.data.some((h) => /Lay cables.*To do → Done/.test(h.summary))).toBe(true);
    // Removing someone from the team unassigns their open tasks.
    await api.post(`${P(p.id)}/members`).set(org.auth).send({ remove: [sales.id] });
    const after = (await api.get(`${P(p.id)}/tasks`).set(org.auth)).body.data.find((t) => t.id === t2.id);
    expect(after.assigneeId).toBeNull();
    expect((await api.delete(`/api/v1/project-tasks/${t2.id}`).set(tech.auth)).status).toBe(403);
    expect((await api.delete(`/api/v1/project-tasks/${t2.id}`).set(org.auth)).status).toBe(204);
  });

  it('computes the money summary from linked documents and payments', async () => {
    const org = await newOrg('ProjMoney');
    const tech = await addMember(org, 'technician');
    const cust = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Green Leaf Hospital', phone: '9876544444' })).body.data;
    const p = (await createProject(org.auth, { customerId: cust.id, memberIds: [tech.id] })).body.data;
    const item = { name: 'Dome camera', qty: 2, unitPrice: 1000, gstRate: 18 };
    const quote = (await api.post('/api/v1/billing/docs').set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [item] })).body.data;
    const inv = (await api.post('/api/v1/billing/docs').set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [item] })).body.data;
    const unrelated = (await api.post('/api/v1/billing/docs').set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ ...item, qty: 1 }] })).body.data;
    const svc = (await api.post('/api/v1/services').set(org.auth).send({ customerId: cust.id, issueType: 'Repair', charges: 500 })).body.data;

    const linkable = (await api.get(`${P(p.id)}/linkable`).set(org.auth)).body.data;
    expect(linkable.docs.map((d) => d.id)).toEqual(expect.arrayContaining([quote.id, inv.id, unrelated.id]));
    expect(linkable.services.map((s) => s.id)).toEqual([svc.id]);

    await api.post(`${P(p.id)}/docs`).set(org.auth).send({ docId: quote.id });
    await api.post(`${P(p.id)}/docs`).set(org.auth).send({ docId: inv.id });
    await api.post(`${P(p.id)}/services`).set(org.auth).send({ serviceId: svc.id });
    await api.post('/api/v1/payments').set(org.auth).send({ docId: inv.id, amount: 1000, mode: 'UPI' });
    await api.post('/api/v1/payments').set(org.auth).send({ serviceId: svc.id, amount: 200, mode: 'Cash' });

    const f = (await api.get(`${P(p.id)}/finance`).set(org.auth)).body.data;
    expect(f.summary).toEqual({ quoted: 236000, invoiced: 236000, received: 120000, outstanding: 136000 + 30000 });
    expect(f.docs.map((d) => [d.number, d.linkedBy])).toEqual(expect.arrayContaining([[quote.number, 'manual'], [inv.number, 'manual']]));
    expect(f.docs.map((d) => d.id)).not.toContain(unrelated.id);
    expect(f.payments).toHaveLength(2);
    // Technicians have neither billing nor payments access.
    expect((await api.get(`${P(p.id)}/finance`).set(tech.auth)).status).toBe(403);
    // Unlinking a document by hand.
    expect((await api.delete(`${P(p.id)}/docs/${quote.id}`).set(org.auth)).status).toBe(204);
    expect((await api.get(`${P(p.id)}/finance`).set(org.auth)).body.data.summary.quoted).toBe(0);
  });

  it('attaches project files for the team', async () => {
    const org = await newOrg('ProjFiles');
    const tech = await addMember(org, 'technician');
    const other = await addMember(org, 'technician');
    const p = (await createProject(org.auth, { memberIds: [tech.id] })).body.data;
    const up = (await api.post('/api/v1/files').set(tech.auth).field('purpose', 'project.file').attach('file', PNG, { filename: 'site.png', contentType: 'image/png' })).body.data;
    const added = await api.post(`${P(p.id)}/files`).set(tech.auth).send({ fileIds: [up.id] });
    expect(added.status).toBe(201);
    expect(added.body.data).toEqual([expect.objectContaining({ id: up.id, name: 'site.png', mine: true })]);
    const wrong = (await api.post('/api/v1/files').set(tech.auth).field('purpose', 'chat.media').attach('file', PNG, { filename: 'x.png', contentType: 'image/png' })).body.data;
    expect((await api.post(`${P(p.id)}/files`).set(tech.auth).send({ fileIds: [wrong.id] })).status).toBe(400);
    expect((await api.post(`${P(p.id)}/files`).set(other.auth).send({ fileIds: [up.id] })).status).toBe(404);
    expect((await api.delete(`${P(p.id)}/files/${up.id}`).set(tech.auth)).status).toBe(204);
    expect((await api.get(P(p.id)).set(org.auth)).body.data.files).toHaveLength(0);
  });

  it('gives the project team a discussion thread that follows the team', async () => {
    const org = await newOrg('ProjChat');
    const tech = await addMember(org, 'technician');
    const sales = await addMember(org, 'sales_executive');
    const p = (await createProject(org.auth, { memberIds: [tech.id] })).body.data;
    const thread = await api.post('/api/v1/chats/record').set(tech.auth).send({ kind: 'project', id: p.id });
    expect(thread.status).toBe(200);
    expect(thread.body.data.name).toBe(`Project #${p.projectNo} · Warehouse CCTV`);
    expect(thread.body.data.members.map((m) => m.id).sort()).toEqual([org.user.id, tech.id].sort());
    expect((await api.post('/api/v1/chats/record').set(sales.auth).send({ kind: 'project', id: p.id })).status).toBe(404);
    await api.post(`${P(p.id)}/members`).set(org.auth).send({ add: [sales.id] });
    const now = await api.get(`/api/v1/chats/${thread.body.data.id}`).set(sales.auth);
    expect(now.status).toBe(200);
    expect(now.body.data.members.map((m) => m.id)).toContain(sales.id);
  });

  it('builds a printable report limited to what the user may see', async () => {
    const org = await newOrg('ProjReport');
    const tech = await addMember(org, 'technician');
    const p = (await createProject(org.auth, { memberIds: [tech.id] })).body.data;
    await api.post(`${P(p.id)}/tasks`).set(org.auth).send({ title: 'Survey', assigneeId: tech.id });
    const admin = (await api.get(`${P(p.id)}/report`).set(org.auth)).body.data;
    expect(admin).toMatchObject({ project: { id: p.id }, tasks: [{ title: 'Survey' }], services: [], finance: { summary: { quoted: 0 } } });
    expect(admin.org.name).toMatch(/ProjReport/);
    const techView = (await api.get(`${P(p.id)}/report`).set(tech.auth)).body.data;
    expect(techView.finance).toBeNull();
    expect(techView.tasks).toHaveLength(1);
    // Opening the report is audited, but the project timeline only lists changes.
    const hist = (await api.get(`${P(p.id)}/history`).set(org.auth)).body.data;
    expect(hist.some((h) => h.action === 'project.report')).toBe(false);
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, entityId: p.id, action: 'project.report' })).toBe(2);
  });

  it('isolates organizations and follows the plan', async () => {
    const a = await newOrg('ProjTenantA');
    const b = await newOrg('ProjTenantB');
    const p = (await createProject(a.auth, {})).body.data;
    const task = (await api.post(`${P(p.id)}/tasks`).set(a.auth).send({ title: 'Survey' })).body.data;
    const bSvc = (await api.post('/api/v1/services').set(b.auth).send({ customer: { name: 'Other Co', phone: '9876555555' } })).body.data;
    const bCust = (await api.post('/api/v1/customers').set(b.auth).send({ name: 'Other customer' })).body.data;
    expect((await api.get(P(p.id)).set(b.auth)).status).toBe(404);
    expect((await api.patch(P(p.id)).set(b.auth).send({ name: 'Taken over' })).status).toBe(404);
    expect((await api.patch(`/api/v1/project-tasks/${task.id}`).set(b.auth).send({ status: 'done' })).status).toBe(404);
    expect((await api.get(P()).set(b.auth)).body.data).toHaveLength(0);
    expect((await api.post(`${P(p.id)}/services`).set(a.auth).send({ serviceId: bSvc.id })).status).toBe(404);
    expect((await createProject(a.auth, { customerId: bCust.id })).status).toBe(400);
    expect((await api.post(`${P()}/for/service/${bSvc.id}`).set(a.auth).send({})).status).toBe(404);
    expect((await api.post(`${P(p.id)}/members`).set(a.auth).send({ add: [b.user.id] })).status).toBe(400);

    // Projects are part of the "leads" plan feature; chat is not plan-gated.
    const { Tenant } = await import('../src/models/index.js');
    const { PLANS } = await import('../src/config/permissions.js');
    await Tenant.updateOne({ _id: a.user.tenantId }, { $set: { plan: 'starter' } }).setOptions({ crossTenant: true });
    const before = PLANS.starter.modules;
    PLANS.starter.modules = before.filter((f) => f !== 'leads');
    try {
      const r = await api.get(P()).set(a.auth);
      expect(r.status).toBe(402);
      expect((await api.get('/api/v1/chats').set(a.auth)).status).toBe(200);
    } finally {
      PLANS.starter.modules = before;
    }
  });

  it('announces in the project chat where the project came from and who joined', async () => {
    const org = await newOrg('ProjChatNotes');
    const sales = await addMember(org, 'sales_executive');
    const tech = await addMember(org, 'technician');
    const lead = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Arun', company: 'Arun Textiles', phone: '9876566666', source: 'Website', assigneeId: sales.id })).body.data;
    const fromLead = (await api.post(`${P()}/for/lead/${lead.id}`).set(org.auth).send({})).body.data.project;
    const p = (await api.get(P(fromLead.id)).set(org.auth)).body.data;
    // Lead source and who started the project, for the overview.
    expect(p).toMatchObject({ lead: { id: lead.id, source: 'Website' }, createdBy: { id: org.user.id }, fromTicket: null });
    const thread = (await api.post('/api/v1/chats/record').set(sales.auth).send({ kind: 'project', id: p.id })).body.data;
    const msgs = async () => (await api.get(`/api/v1/chats/${thread.id}/messages`).set(sales.auth)).body.data.filter((m) => m.kind === 'system').map((m) => m.text);
    expect(await msgs()).toEqual([`${org.user.name} made this project from lead #${lead.leadNo}`]);
    await api.post(`${P(p.id)}/members`).set(org.auth).send({ add: [tech.id] });
    expect((await msgs()).at(-1)).toMatch(new RegExp(`^${org.user.name} added technician \\d+$`));

    // From a service ticket: the card shows the ticket number and the chat says where it came from.
    const svc = (await api.post('/api/v1/services').set(org.auth).send({ customer: { name: 'Bharath Hospital', phone: '9876577777' }, issueType: 'Installation', technicianId: tech.id })).body.data;
    const fromSvc = (await api.post(`${P()}/for/service/${svc.id}`).set(org.auth).send({})).body.data.project;
    const card = (await api.get(P()).set(org.auth)).body.data.find((x) => x.id === fromSvc.id);
    expect(card).toMatchObject({ fromTicket: { id: svc.id, ticketNo: svc.ticketNo }, contact: { phone: '9876577777' } });
    const svcThread = (await api.post('/api/v1/chats/record').set(tech.auth).send({ kind: 'project', id: fromSvc.id })).body.data;
    const svcMsgs = (await api.get(`/api/v1/chats/${svcThread.id}/messages`).set(tech.auth)).body.data;
    expect(svcMsgs.map((m) => m.text)).toContain(`${org.user.name} made this project from service ticket #${svc.ticketNo}`);
  });

  it('lists the files shared in the project chat for the Files tab', async () => {
    const org = await newOrg('ProjChatFiles');
    const tech = await addMember(org, 'technician');
    const outsider = await addMember(org, 'technician');
    const p = (await createProject(org.auth, { memberIds: [tech.id] })).body.data;
    expect((await api.get(`${P(p.id)}/chat-files`).set(org.auth)).body.data).toEqual([]);
    const thread = (await api.post('/api/v1/chats/record').set(tech.auth).send({ kind: 'project', id: p.id })).body.data;
    const photo = (await api.post('/api/v1/files').set(tech.auth).field('purpose', 'chat.media').attach('file', PNG, { filename: 'wiring.png', contentType: 'image/png' })).body.data;
    await api.post(`/api/v1/chats/${thread.id}/messages`).set(tech.auth).send({ text: 'Wiring done', fileIds: [photo.id] });
    // A file uploaded straight to the project records who added it.
    const doc = (await api.post('/api/v1/files').set(org.auth).field('purpose', 'project.file').attach('file', PNG, { filename: 'plan.png', contentType: 'image/png' })).body.data;
    await api.post(`${P(p.id)}/files`).set(org.auth).send({ fileIds: [doc.id] });
    expect((await api.get(P(p.id)).set(tech.auth)).body.data.files).toEqual([expect.objectContaining({ id: doc.id, by: org.user.name, mine: false })]);

    const shared = await api.get(`${P(p.id)}/chat-files`).set(org.auth);
    expect(shared.status).toBe(200);
    expect(shared.body.data).toEqual([expect.objectContaining({ id: photo.id, name: 'wiring.png', size: PNG.length, sharedBy: expect.stringMatching(/^technician/), sharedAt: expect.any(String), url: expect.any(String) })]);
    // Reading the list does not make the reader a chat participant.
    const members = (await api.get(`/api/v1/chats/${thread.id}`).set(tech.auth)).body.data.members.map((m) => m.id);
    expect(members.sort()).toEqual([org.user.id, tech.id].sort());
    // Not on the team: no access.
    expect((await api.get(`${P(p.id)}/chat-files`).set(outsider.auth)).status).toBe(404);
  });
});
