import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import http from 'node:http';
import { useTestApp, api, app } from './helpers.js';
import { gstinProblem } from '../src/modules/serviceops/gstin.js';

useTestApp();

/** True when any number in a JSON value is above zero (figures computed from records). */
const anyPositive = (v) => (typeof v === 'number' ? v > 0 : v && typeof v === 'object' ? Object.values(v).some(anyPositive) : false);

/**
 * The demo organization (scripts/seed-lib.js and the module seeds). Assertions are lower bounds on
 * the records the demo builds itself, so other seeds adding more data do not break them.
 */
describe('demo seed', () => {
  const X = { crossTenant: true, withDeleted: true };
  let r, ms, tenantId, M, auth;
  const count = (model, f = {}) => M[model].countDocuments({ tenantId, ...f }).setOptions(X);
  const distinct = (model, field, f = {}) => M[model].distinct(field, { tenantId, ...f }).setOptions(X);
  const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const t0 = Date.now();
    r = await seedDemo();
    ms = Date.now() - t0;
    process.stdout.write(`\nseedDemo took ${ms} ms (reported ${r?.ms} ms)\n`);
    M = mongoose.models;
    tenantId = (await M.User.findOne({ email: 'admin@demo.local' }).setOptions(X)).tenantId;
    const login = await api.post('/api/v1/auth/login').send({ email: 'admin@demo.local', password: r.password });
    auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
  }, 300_000);

  it('builds without failures, in reasonable time, and only once', async () => {
    expect(r.failures).toEqual([]);
    expect(ms).toBeLessThan(60_000);
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    expect(await seedDemo()).toBeNull();
  });

  it('has the team and three branches, each with its own records', async () => {
    expect(await count('User')).toBeGreaterThanOrEqual(20);
    for (const email of ['admin', 'manager', 'leader', 'sales', 'sales2', 'tech', 'tech2', 'support', 'staff'].map((k) => `${k}@demo.local`)) {
      expect(await M.User.exists({ email }).setOptions(X)).toBeTruthy();
    }
    const branches = await M.Branch.find({ tenantId }).setOptions(X);
    expect(branches.length).toBeGreaterThanOrEqual(3);
    expect(await count('User', { branchId: null })).toBe(0);
    for (const b of branches) {
      expect(await count('Lead', { branchId: b._id })).toBeGreaterThan(5);
      expect(await count('Customer', { branchId: b._id })).toBeGreaterThan(3);
      expect(await count('Service', { branchId: b._id })).toBeGreaterThan(2);
      expect(await count('BillingDoc', { branchId: b._id })).toBeGreaterThan(3);
      // Money received: every branch's Payments page has rows (through its invoices, tickets and customers).
      const pays = await api.get('/api/v1/payments?limit=1').set(auth).set('X-Branch', String(b._id));
      expect(pays.body.meta.total, b.name).toBeGreaterThan(2);
    }
  });

  it('has Bhubaneswar and Kolkata, each with its Admin staff, local customers and its own office', async () => {
    const EAST = [['Bhubaneswar', 'BBS', 'Odisha', '21', 'Bhubaneswar office, Saheed Nagar', 5], ['Kolkata', 'KOL', 'West Bengal', '19', 'Kolkata office, Park Street', 8]];
    for (const [name, code, state, gst, office, sales] of EAST) {
      const b = await M.Branch.findOne({ tenantId, code }).setOptions(X);
      expect(b?.name).toBe(name);
      const head = await M.User.findOne({ email: `admin.${name.toLowerCase()}@demo.local` }).setOptions(X);
      expect((await M.Role.findById(head.roleId).setOptions(X)).key).toBe('branch_admin');
      expect(String(head.branchId)).toBe(String(b._id));
      const people = await M.User.find({ tenantId, branchId: b._id }).select('_id').setOptions(X);
      expect(people).toHaveLength(sales + 4); // admin, sales admin, sales staff, technician, support staff
      const custs = await M.Customer.find({ tenantId, branchId: b._id }).setOptions(X);
      expect(custs.length).toBe(5);
      expect(custs.every((c) => c.city === name && c.state === state)).toBe(true);
      const gstins = custs.map((c) => c.gstin).filter(Boolean);
      expect(gstins.length).toBeGreaterThan(0);
      expect(gstins.every((g) => g.startsWith(gst) && !gstinProblem(g))).toBe(true);
      // Their own punches are made at their branch's office, inside its radius.
      const punches = await M.Attendance.find({ tenantId, userId: { $in: people.map((u) => u._id) }, 'checkIn.by': 'self' }).setOptions(X);
      expect(punches.length).toBeGreaterThan(0);
      expect(punches.every((p) => p.checkIn.officeName === office && p.checkIn.outside === false)).toBe(true);
    }
    // Everyone else still checks in at the head office.
    const avadi = await M.Branch.findOne({ tenantId, code: 'AVD' }).setOptions(X);
    const avadiPeople = await M.User.find({ tenantId, branchId: avadi._id }).select('_id').setOptions(X);
    const avadiPunch = await M.Attendance.findOne({ tenantId, userId: { $in: avadiPeople.map((u) => u._id) }, 'checkIn.by': 'self' }).setOptions(X);
    expect(avadiPunch.checkIn.officeName).toBe('Head office, Anna Salai');
  });

  it('has leads in every stage and source, with follow-ups and history', async () => {
    expect(await count('Lead')).toBeGreaterThanOrEqual(50);
    const stages = await distinct('Lead', 'stage');
    for (const s of ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost']) expect(stages).toContain(s);
    const sources = await distinct('Lead', 'source');
    for (const s of ['Call', 'WhatsApp', 'Walk-in', 'Website', 'Instagram', 'Referral', 'Other']) expect(sources).toContain(s);
    const open = { stage: { $nin: ['Closed Won', 'Closed Lost'] } };
    expect(await count('Lead', { ...open, followUp: { $lt: today() } })).toBeGreaterThan(0);
    expect(await count('Lead', { ...open, followUp: today() })).toBeGreaterThan(0);
    expect(await count('Lead', { ...open, followUp: { $gt: today() } })).toBeGreaterThan(0);
    expect(await count('Lead', { stage: 'Closed Lost', lostReason: { $nin: [null, ''] } })).toBeGreaterThan(0);
    expect(await count('Lead', { createdAt: { $lt: new Date(Date.now() - 60 * 864e5) } })).toBeGreaterThan(5);
  });

  it('has customers, tickets in every status and payments on them', async () => {
    expect(await count('Customer')).toBeGreaterThanOrEqual(35);
    expect(await count('Customer', { gstin: { $nin: [null, ''] } })).toBeGreaterThan(5);
    expect(await count('Customer', { pincode: /^[0-9]{6}$/ })).toBeGreaterThanOrEqual(30); // a real pincode for the city
    // Every demo GSTIN (customers, vendors, the organization) has a real check character, so Fetch accepts it.
    const gstins = [...await distinct('Customer', 'gstin'), ...await distinct('Vendor', 'gstin'), ...await M.Tenant.distinct('settings.gstin', { _id: tenantId })].filter(Boolean);
    expect(gstins.length).toBeGreaterThan(5);
    expect(gstins.filter((g) => gstinProblem(g))).toEqual([]);
    expect((await distinct('Service', 'status')).length).toBeGreaterThanOrEqual(6);
    expect(await count('Payment', { serviceId: { $ne: null } })).toBeGreaterThan(5);
    expect(await count('Service', { createdAt: { $lt: new Date(Date.now() - 30 * 864e5) } })).toBeGreaterThan(5);
  });

  it('has three months of billing, purchases and expenses', async () => {
    const types = await distinct('BillingDoc', 'type');
    for (const t of ['quotation', 'proforma', 'invoice', 'credit_note', 'challan']) expect(types).toContain(t);
    const invStatus = await distinct('BillingDoc', 'status', { type: 'invoice' });
    for (const s of ['Paid', 'Partially Paid', 'Unpaid']) expect(invStatus).toContain(s);
    expect(await count('BillingDoc', { type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: new Date() } })).toBeGreaterThan(0);
    expect(await count('Payment', { docId: { $ne: null } })).toBeGreaterThan(15);
    expect(await count('BillingDoc', { date: { $lt: new Date(Date.now() - 60 * 864e5) } })).toBeGreaterThan(5);
    expect(await count('Product')).toBeGreaterThanOrEqual(25);
    expect(await count('StockMove', { balance: { $lt: 0 } })).toBe(0);
    const tracked = await M.Product.find({ tenantId, trackStock: true }).setOptions(X).select('stock lowStockAt');
    expect(tracked.filter((p) => p.stock <= (p.lowStockAt || 0)).length).toBeGreaterThan(2);
    expect(await count('Purchase')).toBeGreaterThanOrEqual(10);
    for (const s of ['Paid', 'Partially Paid', 'Unpaid']) expect(await count('Purchase', { status: s })).toBeGreaterThan(0);
    expect(await count('VendorPayment')).toBeGreaterThan(5);
    expect(await count('Vendor')).toBeGreaterThanOrEqual(5);
    expect(await count('Expense')).toBeGreaterThanOrEqual(30);
    expect((await distinct('Expense', 'category')).length).toBeGreaterThanOrEqual(8);
    expect(await count('Expense', { category: 'Salaries & wages' })).toBe(0); // payroll owns salaries
  });

  it('has a price list PDF made from its products, put up by the Super Admin, that everyone can view', async () => {
    const pl = await api.get('/api/v1/price-list').set(auth);
    expect(pl.body.data).toMatchObject({ name: 'Price list.pdf', updatedBy: { name: expect.any(String) } });
    const binary = (res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c)).on('end', () => cb(null, Buffer.concat(chunks)));
    };
    const file = await api.get('/api/v1/price-list/file').set(auth).buffer(true).parse(binary);
    expect(file.status).toBe(200);
    expect(file.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(file.body.length).toBe(pl.body.data.size);
    const sales = await api.post('/api/v1/auth/login').send({ email: 'sales@demo.local', password: r.password });
    const seen = await api.get('/api/v1/price-list').set({ Authorization: `Bearer ${sales.body.data.accessToken}` });
    expect(seen.body.data.id).toBe(pl.body.data.id);
  });

  it('has sample inventory data on the Inventory page, with units in and out of warranty', async () => {
    const get = async (path) => {
      const res = await api.get(`/api/v1/warehouse/${path}`).set(auth);
      expect(res.status, path).toBe(200);
      return res.body.data;
    };
    expect(await get('connection')).toMatchObject({ connected: true, demo: true });
    const stock = await get('stock');
    expect(stock.view.stock).toBeGreaterThan(0);
    const account = stock.accounts.find((a) => a.by === 'account');
    const own = await get(`stock?account=${account.id}`);
    expect(own.view.received).toBeGreaterThan(own.view.sold);
    expect((await get('products')).total).toBeGreaterThanOrEqual(20);
    const newest = await get('dispatches?limit=1');
    expect(newest.totals.invoices).toBeGreaterThan(50);
    const fresh = await get(`warranty?code=${encodeURIComponent(newest.items[0].barcodes[0])}`);
    expect(fresh).toMatchObject({ found: true, warranty: { state: 'active', from: 'dispatch' } });
    const oldest = await get('dispatches?limit=1&sort=oldest');
    expect((await get(`warranty?code=${encodeURIComponent(oldest.items[0].barcodes[0])}`)).warranty.state).toBe('expired');
    for (const kind of ['inward', 'outward', 'sales']) {
      const report = await get(`reports/${kind}?limit=1`);
      expect(report.totals.entries, kind).toBeGreaterThan(0);
      // Invented brands only.
      expect(report.brands.every((b) => ['Clearview', 'Northstar', 'Vistaguard'].includes(b)), kind).toBe(true);
    }
  });

  it('fills every call-leads tab, the phones list and the report', async () => {
    const counts = await api.get('/api/v1/calls/counts').set(auth);
    expect(counts.status).toBe(200);
    for (const s of ['pending', 'missed', 'called_back', 'accepted', 'existing', 'ignore_requested', 'ignored']) expect(counts.body.data[s]).toBeGreaterThan(0);
    const devices = await M.CallDevice.find({ tenantId }).setOptions(X);
    expect(devices.length).toBeGreaterThanOrEqual(6);
    expect(devices.filter((d) => d.lastSeenAt && d.lastSeenAt < new Date(Date.now() - 864e5)).length).toBeGreaterThanOrEqual(2);
    expect(devices.some((d) => !d.lastSeenAt)).toBe(true);
    expect(await count('CallLog')).toBeGreaterThan(80);
    expect(await count('LeadList')).toBeGreaterThanOrEqual(2);
  });

  it('has WhatsApp chats with inbound messages only, on sample numbers', async () => {
    expect(await count('WaNumber')).toBeGreaterThanOrEqual(2);
    expect(await count('WaNumber', { sample: { $ne: true } })).toBe(0);
    expect(await count('WaThread')).toBeGreaterThanOrEqual(15);
    expect(await count('WaThread', { leadId: { $ne: null } })).toBeGreaterThan(3);
    expect(await count('WaThread', { customerId: { $ne: null } })).toBeGreaterThan(3);
    expect(await count('WaThread', { status: 'closed' })).toBeGreaterThan(0);
    expect(await count('WaMessage', { direction: 'in' })).toBeGreaterThan(25);
    expect(await count('WaMessage', { direction: 'note' })).toBeGreaterThan(10);
    // Nothing pretends Meta sent, delivered or read a message.
    expect(await count('WaMessage', { direction: 'out' })).toBe(0);
    expect(await count('WaMessage', { status: { $in: ['sent', 'delivered', 'read'] } })).toBe(0);
    expect(await count('WaRecipient', { status: 'sent' })).toBe(0);
    const list = await api.get('/api/v1/whatsapp/threads?tab=new').set(auth);
    expect(list.status).toBe(200);
    expect(anyPositive(list.body)).toBe(true);
    const unread = await api.get('/api/v1/whatsapp/unread').set(auth);
    expect(unread.body.data.unread).toBeGreaterThan(0);
  });

  it('has team chats with history, mentions and unread messages', async () => {
    expect(await count('Chat', { kind: 'group' })).toBeGreaterThanOrEqual(4);
    expect(await count('Chat', { kind: 'dm' })).toBeGreaterThanOrEqual(4);
    expect(await count('ChatMessage', { kind: 'text' })).toBeGreaterThan(60);
    expect(await count('ChatMessage', { 'mentions.0': { $exists: true } })).toBeGreaterThan(3);
    const recordChats = await distinct('Chat', '_id', { kind: 'record' });
    expect((await distinct('ChatMessage', 'chatId', { kind: 'text', chatId: { $in: recordChats } })).length).toBeGreaterThanOrEqual(3);
    const unread = await api.get('/api/v1/chats/unread').set(auth);
    expect(unread.status).toBe(200);
    expect(unread.body.data.unread).toBeGreaterThan(0);
  });

  it('has projects in every status with tasks and teams', async () => {
    expect(await count('Project')).toBeGreaterThanOrEqual(8);
    const statuses = await distinct('Project', 'status');
    for (const s of ['Planning', 'In progress', 'On hold', 'Completed', 'Cancelled']) expect(statuses).toContain(s);
    expect(await count('Project', { status: 'Completed', completedAt: { $lt: new Date(Date.now() - 864e5) } })).toBeGreaterThan(0);
    expect(await count('ProjectTask')).toBeGreaterThanOrEqual(25);
    expect(await count('ProjectTask', { status: 'done', doneAt: { $ne: null } })).toBeGreaterThan(8);
    expect(await count('Project', { leadId: { $ne: null } })).toBeGreaterThan(2);
    expect(await count('Project', { 'serviceIds.0': { $exists: true } })).toBeGreaterThan(1);
  });

  it('has three weeks of field work across the branches', async () => {
    const days = await M.FieldDay.find({ tenantId }).setOptions(X).select('date userId petrol endedAt');
    expect(days.length).toBeGreaterThanOrEqual(40);
    expect(new Set(days.map((d) => d.date)).size).toBeGreaterThanOrEqual(15);
    expect(new Set(days.map((d) => String(d.userId))).size).toBeGreaterThanOrEqual(5);
    expect(days.every((d) => !d.endedAt || d.petrol > 0)).toBe(true);
    expect(days.some((d) => !d.endedAt)).toBe(true); // running today
    expect(await count('FieldVisit')).toBeGreaterThanOrEqual(80);
    expect(await count('FieldPlan', { status: 'planned', date: { $lt: today() } })).toBeGreaterThan(0); // overdue
    expect(await count('FieldPlan', { status: 'cancelled' })).toBeGreaterThan(0);
    expect(await count('FieldPlan', { status: 'visited' })).toBeGreaterThan(5);
    expect(await count('FieldPlan', { date: { $gt: today() } })).toBeGreaterThan(0);
  });

  it('has leads that fill every part of the lead panel', async () => {
    const quoted = await distinct('BillingDoc', 'leadId', { type: 'quotation', leadId: { $ne: null } });
    expect(quoted.length).toBeGreaterThanOrEqual(2);
    const talked = await distinct('ChatMessage', 'chatId', { kind: 'text' });
    const full = [];
    for (const leadId of quoted) {
      const lead = await M.Lead.findOne({ tenantId, _id: leadId }).setOptions(X);
      const parts = await Promise.all([
        M.WaThread.exists({ tenantId, leadId }),
        M.Chat.exists({ tenantId, kind: 'record', 'ref.kind': 'lead', 'ref.id': leadId, _id: { $in: talked } }),
        M.FieldPlan.exists({ tenantId, 'target.kind': 'lead', 'target.id': leadId }),
      ]);
      if (lead.followUp && lead.customerId && !/^Closed/.test(lead.stage) && parts.every(Boolean)) full.push(lead);
    }
    expect(full.length).toBeGreaterThanOrEqual(2);
    // Their follow-ups are overdue, today and upcoming; the stage did not change for the quotation.
    expect(new Set(full.map((l) => Math.sign(l.followUp.localeCompare(today())))).size).toBeGreaterThanOrEqual(2);
    // What the panel loads, through the API.
    const id = String(full[0]._id);
    const [docs, chats, visits] = await Promise.all([
      api.get(`/api/v1/billing/docs?leadId=${id}`).set(auth),
      api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${id}`).set(auth),
      api.get(`/api/v1/field/for/lead/${id}`).set(auth),
    ]);
    expect(docs.body.data.some((d) => d.type === 'quotation' && d.leadId === id)).toBe(true);
    expect(chats.body.data.length).toBeGreaterThan(0);
    expect(visits.body.data.plans.length + visits.body.data.visits.length).toBeGreaterThan(0);
  });

  it('serves the dashboard with figures computed from the records', async () => {
    const res = await api.get('/api/v1/dashboard').set(auth);
    expect(res.status).toBe(200);
    expect(anyPositive(res.body.data)).toBe(true);
  });

  it('has yesterday’s champions in every category, and this month’s', async () => {
    for (const period of ['yesterday', 'month']) {
      const res = await api.get(`/api/v1/champions?period=${period}`).set(auth);
      expect(res.status).toBe(200);
      const cats = Object.fromEntries(res.body.data.categories.map((c) => [c.key, c.rows]));
      for (const k of ['money', 'services', 'leads', 'calls', 'followups', 'visits']) expect(cats[k]?.length, `${period} ${k}`).toBeGreaterThan(0);
    }
    // Yesterday: more than one person collected money and finished jobs.
    const y = (await api.get('/api/v1/champions?period=yesterday').set(auth)).body.data;
    expect(y.categories.find((c) => c.key === 'money').rows.length).toBeGreaterThanOrEqual(2);
    expect(y.categories.find((c) => c.key === 'services').rows.length).toBeGreaterThanOrEqual(2);
  });

  it('has job vacancies posted by HR: open ones for everyone, and on hold and closed ones for HR', async () => {
    const hr = await M.User.findOne({ email: 'hr@demo.local' }).setOptions(X);
    expect(await count('Vacancy')).toBeGreaterThanOrEqual(6);
    expect(await count('Vacancy', { createdBy: { $ne: hr._id } })).toBe(0);
    expect((await distinct('Vacancy', 'branchId')).length).toBeGreaterThanOrEqual(3);
    const all = (await api.get('/api/v1/vacancies').set(auth)).body.data;
    expect(all.counts.open).toBeGreaterThanOrEqual(4);
    expect(all.counts.on_hold).toBeGreaterThanOrEqual(1);
    expect(all.counts.closed).toBeGreaterThanOrEqual(1);
    const login = await api.post('/api/v1/auth/login').send({ email: 'staff@demo.local', password: r.password });
    const staff = (await api.get('/api/v1/vacancies').set({ Authorization: `Bearer ${login.body.data.accessToken}` })).body.data;
    expect(staff.manage).toBe(false);
    expect(staff.items.length).toBe(all.counts.open);
    expect(staff.items.every((v) => v.state === 'open')).toBe(true);
  });

  it('fills every Service Flow card, and has engineers who are free, busy and away', async () => {
    const c = (await api.get('/api/v1/services/counts?period=month').set(auth)).body.data;
    for (const k of ['all', 'unassigned', 'new', 'assigned', 'in_progress', 'pending', 'billing', 'payment', 'resolved']) expect(c[k], k).toBeGreaterThan(0);
    const { counts, engineers, needsCheckIn } = (await api.get('/api/v1/crew/engineers').set(auth)).body.data;
    expect(needsCheckIn).toBe(true); // the demo has attendance, so Free also means checked in today
    expect(counts.busy).toBeGreaterThan(0);
    expect(counts.away).toBeGreaterThan(0);
    // People with no open job and no leave: free once checked in (before the shift nobody is in yet).
    const idle = engineers.filter((e) => !e.jobs.length && !e.leave);
    expect(idle.length).toBeGreaterThan(0);
    for (const e of idle) expect(e.state, e.name).toBe(e.checkIn && !e.checkOut ? 'free' : 'away');
    expect(engineers.filter((e) => e.state === 'free').every((e) => e.lastDone)).toBe(true);
    // Office billing: one ticket waits with a saved quotation, and a billed one takes payment.
    const billing = (await api.get('/api/v1/services?tab=billing').set(auth)).body.data;
    expect(billing.some((t) => t.billing === 'office')).toBe(true);
    const payment = (await api.get('/api/v1/services?tab=payment&limit=50').set(auth)).body.data;
    expect(payment.some((t) => t.bill?.no)).toBe(true);

    // A customer who called again: an unassigned ticket with several issue types and a product, whose
    // earlier visits carry both ratings and the team's chat, and whose map pin comes from one of them.
    const unassigned = (await api.get('/api/v1/services?tab=unassigned&limit=50').set(auth)).body.data;
    const repeat = unassigned.find((t) => t.product && t.issueType?.includes(','));
    expect(repeat).toBeTruthy();
    const job = (await api.get(`/api/v1/services/${repeat.id}/job`).set(auth)).body.data;
    expect(job.previous).toBeGreaterThanOrEqual(3);
    expect(job.location?.fromTicketNo).toBeTruthy();
    const earlier = (await api.get(`/api/v1/services/${repeat.id}/previous`).set(auth)).body.data;
    const visits = await Promise.all(earlier.map(async (p) => (await api.get(`/api/v1/services/${repeat.id}/visits/${p.id}`).set(auth)).body.data));
    expect(visits.some((v) => v.review?.engineerRating && v.review.comment)).toBe(true);
    expect(visits.some((v) => v.chat?.count > 0)).toBe(true);
    // The demo has the fuller issue-type list, and most tickets name a product.
    const types = (await api.get('/api/v1/services/issue-types').set(auth)).body.data.map((t) => t.name);
    expect(types.length).toBeGreaterThanOrEqual(6);
  });

  it('downloads the whole backup over a real socket, and a download cut short does not block the next one', async () => {
    const res = await api.get('/api/v1/backup/download').set(auth).buffer(true)
      .parse((r, cb) => { const b = []; r.on('data', (x) => b.push(x)); r.on('end', () => cb(null, Buffer.concat(b))); });
    expect(res.status).toBe(200);
    expect(res.body.subarray(0, 2).toString()).toBe('PK');
    expect(res.body.length).toBeGreaterThan(100_000);

    // Start one and hang up after the first bytes: the server stops and frees the backup for the next.
    const server = app.listen(0);
    try {
      await new Promise((resolve, reject) => {
        const req = http.get({ port: server.address().port, path: '/api/v1/backup/download', headers: auth }, (r) => {
          r.once('data', () => { req.destroy(); resolve(); });
        });
        req.on('error', (e) => (e.code === 'ECONNRESET' ? resolve() : reject(e)));
      });
      let again;
      for (let i = 0; i < 50; i += 1) {
        again = await api.get('/api/v1/backup/download').set(auth).buffer(true).parse((r, cb) => { const b = []; r.on('data', (x) => b.push(x)); r.on('end', () => cb(null, Buffer.concat(b))); });
        if (again.status !== 429) break;
        await new Promise((ok) => setTimeout(ok, 100));
      }
      expect(again.status).toBe(200);
    } finally {
      server.close();
    }
  }, 60_000);

  it('has a vendor portal login that sees its own vendor only', async () => {
    const login = await api.post('/api/v1/auth/login').send({ email: 'vendor@demo.local', password: r.password });
    expect(login.status).toBe(200);
    const v = { Authorization: `Bearer ${login.body.data.accessToken}` };
    const me = (await api.get('/api/v1/auth/me').set(v)).body.data;
    expect(me.partner.kind).toBe('vendor');
    const bills = (await api.get('/api/v1/portal/vendor/bills').set(v)).body.data;
    expect(bills.total).toBeGreaterThan(0);
    const vendor = await M.Vendor.findOne({ tenantId, name: me.partner.name }).setOptions(X);
    expect(bills.total).toBe(await count('Purchase', { vendorId: vendor._id, deletedAt: null }));
    expect((await api.get('/api/v1/leads').set(v)).status).toBe(403);
  });

  it('has a distributor and a dealer trading through their portals, each seeing its own side only', async () => {
    const login = async (email) => {
      const res = await api.post('/api/v1/auth/login').send({ email, password: r.password });
      expect(res.status, email).toBe(200);
      return { Authorization: `Bearer ${res.body.data.accessToken}` };
    };
    const d = await login('distributor@demo.local');
    const k = await login('dealer@demo.local');
    const ds = (await api.get('/api/v1/portal/trade/summary').set(d)).body.data;
    expect(ds).toMatchObject({ kind: 'distributor', ordersToMe: 1, claimsToMe: 0 });
    expect(ds.stock.onHand).toBeGreaterThan(0);
    expect(ds.company.owed).toBeGreaterThan(0);
    expect(ds.receivables[0].balance).toBeGreaterThan(0);
    const ks = (await api.get('/api/v1/portal/trade/summary').set(k)).body.data;
    expect(ks).toMatchObject({ kind: 'dealer', incoming: 1, retail30: { n: 1 }, stock: { low: 1 } });
    // The dealer's direct purchase from the company is not its distributor's to see.
    const direct = (await api.get('/api/v1/portal/trade/purchases?seller=company').set(k)).body.data.items;
    expect(direct).toHaveLength(1);
    expect((await api.get(`/api/v1/portal/trade/transfers/${direct[0].id}`).set(d)).status).toBe(404);
    // A claim passed on to the company, and a sold unit's warranty running from its sale.
    expect((await api.get('/api/v1/partners/claims?side=to_me').set(auth)).body.data.total).toBe(1);
    const serial = (await api.get('/api/v1/partners/serials/DMCB2-0002').set(auth)).body.data;
    expect(serial).toMatchObject({ found: true, unit: { status: 'sold' }, warranty: { state: 'active', startedBy: 'sale' } });
    expect(await count('WarrantyPolicy')).toBe(1);
    expect(await count('TradeLink')).toBe(1);
  });
});
