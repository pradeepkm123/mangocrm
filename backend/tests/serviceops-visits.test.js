import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Product, Tenant, Payment, PayAdjustment, Service } from '../src/models/index.js';
import { MaterialIssue } from '../src/modules/serviceops/model.js';
import { Advance } from '../src/modules/hr/models.js';
import { syncAdvanceRecoveries } from '../src/modules/hr/payroll.service.js';
import { moveStock } from '../src/services/stock.service.js';
import { buildContext } from '../src/middleware/auth.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

const V = '/api/v1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const photo = (who, purpose = 'service.photo') => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });
const audio = (who, purpose = 'service.voice') => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', Buffer.from('OggS fake voice bytes'), { filename: 'v.ogg', contentType: 'audio/ogg' });
const phone = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

/** Org on the enterprise plan, so the tests can add more than the trial's five people. */
async function bigOrg(name) {
  const org = await newOrg(name);
  await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'enterprise', 'settings.phone': '04400000000' } });
  return org;
}

async function stockedProduct(org, { name, price, qty }) {
  const p = (await api.post(`${V}/products`).set(org.auth).send({ name, price, gstRate: 18 })).body.data;
  const ctx = await buildContext(org.token);
  await runWithTenant(ctx.tenantId, async () => {
    await Product.updateOne({ tenantId: ctx.tenantId, _id: p.id }, { $set: { trackStock: true, purchasePrice: price * 60 } });
    await moveStock(ctx, { productId: p.id, qty, kind: 'opening' });
  });
  return p;
}

async function customer(org, name = `Cust ${Math.random().toString(36).slice(2, 7)}`) {
  return (await api.post(`${V}/customers`).set(org.auth).send({ name, phone: phone(), city: 'Adyar' })).body.data;
}

async function ticket(org, body) {
  const r = await api.post(`${V}/services`).set(org.auth).send({ issueType: 'Repair', ...body });
  expect(r.status).toBe(201);
  return r.body.data;
}

/** Ticket assigned to `tech`, material issued from stock, started, `used` recorded, then marked done. */
async function doneWithMissing(org, tech, cable, { issued = 10, used = 4, helper } = {}) {
  const c = await customer(org);
  const t = await ticket(org, { customerId: c.id, charges: 500 });
  await api.post(`${V}/services/${t.id}/assign`).set(org.auth).send({ technicianId: tech.id, helperId: helper?.id });
  expect((await api.post(`${V}/services/${t.id}/materials`).set(org.auth).send({ items: [{ productId: cable.id, qty: issued }] })).status).toBe(200);
  expect((await api.post(`${V}/services/${t.id}/start`).set(tech.auth).send({ lat: 13.01, lng: 80.2 })).status).toBe(200);
  const line = (await api.get(`${V}/services/${t.id}`).set(tech.auth)).body.data.materials[0];
  await api.post(`${V}/services/${t.id}/materials/usage`).set(tech.auth).send({ items: [{ id: line.id, used }] });
  const done = await api.post(`${V}/services/${t.id}/done`).set(tech.auth).send({ resolution: 'Work finished and tested.' });
  expect(done.status).toBe(200);
  const issue = await MaterialIssue.findOne({ tenantId: org.user.tenantId, serviceId: t.id });
  return { t, c, issue: String(issue._id) };
}

describe('material issue outcomes', () => {
  let org, tech, helper, cable;
  beforeAll(async () => {
    org = await bigOrg('Issues');
    [tech, helper] = await Promise.all([addMember(org, 'technician'), addMember(org, 'technician')]);
    cable = await stockedProduct(org, { name: 'Cable roll', price: 20, qty: 200 });
  });

  it('receives material back in parts and keeps each receipt; the ticket cannot resolve while the issue is open', async () => {
    const { t, issue } = await doneWithMissing(org, tech, cable, { helper });
    const list = (await api.get(`${V}/mat-issues`).set(org.auth)).body.data.data;
    const card = list.find((i) => i.id === issue);
    expect(card).toMatchObject({ qty: 6, status: 'open', foundByName: expect.any(String), serviceId: { ticketNo: t.ticketNo } });
    expect(card.technicianId.name).toBeTruthy();

    expect((await api.post(`${V}/mat-issues/${issue}/receive`).set(tech.auth).send({ qty: 2 })).status).toBe(403);
    const part = await api.post(`${V}/mat-issues/${issue}/receive`).set(org.auth).send({ qty: 2, note: 'Two metres came back' });
    expect(part.status).toBe(200);
    expect(part.body.data).toMatchObject({ status: 'open', receivedQty: 2, receipts: [{ qty: 2, note: 'Two metres came back' }] });
    expect(part.body.data.receipts[0].byName).toBeTruthy();
    expect((await api.post(`${V}/mat-issues/${issue}/receive`).set(org.auth).send({ qty: 5 })).status).toBe(400); // only 4 missing now

    // Paid in full, but the issue is still open: no resolving.
    const s = (await api.get(`${V}/services/${t.id}`).set(org.auth)).body.data;
    await api.post(`${V}/services/${t.id}/settle`).set(org.auth).send({ amount: (s.charges - s.discount - s.paid) / 100, mode: 'Cash' });
    expect((await api.get(`${V}/services/${t.id}`).set(org.auth)).body.data.status).toBe('Awaiting Payment');
    expect((await api.post(`${V}/services/${t.id}/status`).set(org.auth).send({ status: 'Resolved' })).status).toBe(409);

    const rest = await api.post(`${V}/mat-issues/${issue}/receive`).set(org.auth).send({ qty: 4 });
    expect(rest.body.data).toMatchObject({ status: 'closed', outcome: 'returned', receivedQty: 6 });
    expect(rest.body.data.receipts.map((r) => r.qty)).toEqual([2, 4]);
    expect((await api.get(`${V}/services/${t.id}`).set(org.auth)).body.data.status).toBe('Resolved');
  });

  it('approves a loss without a salary cut', async () => {
    const { issue } = await doneWithMissing(org, tech, cable);
    await api.post(`${V}/mat-issues/${issue}/reason`).set(tech.auth).send({ kind: 'damaged', note: 'Cut while pulling through the conduit' });
    const r = await api.post(`${V}/mat-issues/${issue}/decide`).set(org.auth).send({ action: 'write_off', note: 'Genuine site damage' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'closed', outcome: 'written_off', deductions: [], decisionNote: 'Genuine site damage' });
    expect(r.body.data.history.at(-1).text).toMatch(/without a salary cut/);
    expect(await Advance.countDocuments({ tenantId: org.user.tenantId, 'ref.id': issue })).toBe(0);
  });

  it('turns a salary cut into an HR advance that payroll recovers this month', async () => {
    const { t, issue } = await doneWithMissing(org, tech, cable, { issued: 5, used: 2 });
    const r = await api.post(`${V}/mat-issues/${issue}/decide`).set(org.auth).send({ action: 'deduct', deductions: [{ userId: tech.id, amount: 500 }] });
    expect(r.status).toBe(200);
    expect(r.body.data.deductions).toEqual([expect.objectContaining({ userId: tech.id, amount: 50000, advanceId: expect.any(String) })]);
    const adv = await Advance.findOne({ tenantId: org.user.tenantId, 'ref.id': issue });
    expect(adv).toMatchObject({ amount: 50000, perMonth: 50000, status: 'active', ref: { kind: 'issue', label: `Ticket #${t.ticketNo} · Cable roll × 3 missing` } });
    expect(String(adv.userId)).toBe(tech.id);

    const ctx = await buildContext(org.token);
    await runWithTenant(ctx.tenantId, () => syncAdvanceRecoveries(ctx, adv.startMonth, [adv.userId]));
    const rec = await PayAdjustment.findOne({ tenantId: org.user.tenantId, kind: 'advance_recovery', 'ref.id': adv._id });
    expect(rec).toMatchObject({ amount: 50000, month: adv.startMonth });
    const notes = (await api.get(`${V}/notifications`).set(tech.auth)).body.data.items;
    expect(notes.some((n) => n.title.includes('Salary cut of ₹500'))).toBe(true);
  });
});

describe('re-allocation, customer history and the ticket page', () => {
  let org, tech, tech2, support, sales, cable, b1, b2;
  beforeAll(async () => {
    org = await bigOrg('Realloc');
    [tech, tech2, support, sales] = await Promise.all([addMember(org, 'technician'), addMember(org, 'technician'), addMember(org, 'support_executive'), addMember(org, 'sales_executive')]);
    cable = await stockedProduct(org, { name: 'CAT6', price: 10, qty: 100 });
    b1 = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North', phone: '04411112222' })).body.data.id;
    b2 = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'South' })).body.data.id;
  });

  it('keeps earlier allocations, warns about people busy in another branch and issues the work form', async () => {
    // tech2 is busy on an open job of the other branch.
    const other = await ticket(org, { customerId: (await customer(org)).id, branchId: b2, technicianId: tech2.id });
    const c = await customer(org);
    const t = await ticket(org, { customerId: c.id, branchId: b1, technicianId: tech.id, visitMode: 'onsite' });
    expect(t.visitMode).toBe('onsite');
    await api.post(`${V}/services/${t.id}/start`).set(tech.auth).send({ lat: 13.05, lng: 80.21 });
    const up = await photo(tech);
    await api.post(`${V}/services/${t.id}/photos`).set(tech.auth).send({ fileIds: [up.body.data.id], stage: 'after' });
    await api.post(`${V}/services/${t.id}/pending`).set(tech.auth).send({ reason: 'Waiting for the customer to buy a new adaptor' });

    const opts = await api.get(`${V}/services/${t.id}/crew-options`).set(support.auth);
    expect(opts.status).toBe(200);
    expect(opts.body.data.people.find((p) => p.id === tech2.id).elsewhere).toEqual([expect.objectContaining({ ticketNo: other.ticketNo, branch: 'South' })]);
    expect(opts.body.data.people.find((p) => p.id === tech.id).elsewhere).toEqual([]);
    expect((await api.get(`${V}/services/${t.id}/crew-options`).set(tech.auth)).status).toBe(403);

    expect((await api.post(`${V}/services/${t.id}/reallocate`).set(tech.auth).send({ technicianId: tech2.id })).status).toBe(403);
    const busy = await api.post(`${V}/services/${t.id}/reallocate`).set(support.auth).send({ technicianId: tech2.id });
    expect(busy.status).toBe(409);
    expect(busy.body.error.details.busy[0]).toMatchObject({ userId: tech2.id, jobs: [expect.objectContaining({ ticketNo: other.ticketNo })] });

    const done = await api.post(`${V}/services/${t.id}/reallocate`).set(support.auth).send({ technicianId: tech2.id, confirmBusy: true, note: 'Murugan is on leave' });
    expect(done.status).toBe(200);
    expect(done.body.data.service).toMatchObject({ status: 'Assigned', technicianId: { id: tech2.id }, photos: [] });
    expect(done.body.data.service.history.at(-1).note).toMatch(/^Re-allocated from "Pending" to .*busy in another branch, confirmed\) — .+'s work, amounts and photos kept on the ticket — Murugan is on leave$/);

    const job = (await api.get(`${V}/services/${t.id}/job`).set(support.auth)).body.data;
    expect(job.allocations).toHaveLength(1);
    expect(job.allocations[0]).toMatchObject({ technicianId: tech.id, status: 'Work Pending', stage: 'pending', pendingReason: 'Waiting for the customer to buy a new adaptor', byName: expect.any(String) });
    expect(job.allocations[0].startedAt).toBeTruthy();
    expect(job.allocations[0].photos).toEqual([expect.objectContaining({ stage: 'after', url: expect.stringContaining('/files/') })]);
    expect(job.can).toMatchObject({ reallocate: true, editCustomer: true });
    expect(job.location).toMatchObject({ lat: 13.05, lng: 80.21, source: 'work_start' });
    expect(job.location.byName).toBeTruthy();
    // The old technician no longer sees the ticket; the new one does.
    expect((await api.get(`${V}/services/${t.id}`).set(tech.auth)).status).toBe(404);
    expect((await api.get(`${V}/services/${t.id}`).set(tech2.auth)).status).toBe(200);

    // Work form: the store (admin) issues at once; the desk (no store rights) leaves a request.
    const withItems = await api.post(`${V}/services/${t.id}/reallocate`).set(org.auth).send({ technicianId: tech2.id, confirmBusy: true, items: [{ productId: cable.id, qty: 5 }] });
    expect(withItems.status).toBe(200);
    expect(withItems.body.data.materials).toMatchObject({ added: 1, issued: 1 });
    expect((await Product.findOne({ tenantId: org.user.tenantId, _id: cable.id })).stock).toBe(95);
    const req = await api.post(`${V}/services/${t.id}/reallocate`).set(support.auth).send({ technicianId: tech2.id, confirmBusy: true, items: [{ productId: cable.id, qty: 2 }] });
    expect(req.body.data.materials).toMatchObject({ added: 1, issued: 0 });
    expect(req.body.data.service.materials.at(-1)).toMatchObject({ status: 'requested', requested: 2 });
    // Taking it off the work form again shows on the timeline.
    expect((await api.delete(`${V}/services/${t.id}/materials/${req.body.data.service.materials.at(-1).id}`).set(org.auth)).status).toBe(200);
    const after = (await api.get(`${V}/services/${t.id}`).set(org.auth)).body.data;
    expect(after.history.at(-1).note).toBe(`Removed ${req.body.data.service.materials.at(-1).name} from the work form`);
    expect(after.materials.some((m) => m.status === 'requested')).toBe(false);
    // Material is with tech2 now: it cannot go to someone else until returned.
    expect((await api.post(`${V}/services/${t.id}/reallocate`).set(support.auth).send({ technicianId: tech.id })).status).toBe(409);
  });

  it('serves the customer history and past visits only through a ticket the caller can see', async () => {
    const c = await customer(org, 'History customer');
    const old = await ticket(org, { customerId: c.id, technicianId: tech2.id, description: 'Camera offline', charges: 0 });
    await api.post(`${V}/services/${old.id}/start`).set(tech2.auth).send({ lat: 12.9, lng: 80.1 });
    const up = await photo(tech2);
    await api.post(`${V}/services/${old.id}/photos`).set(tech2.auth).send({ fileIds: [up.body.data.id], stage: 'report' });
    await api.post(`${V}/services/${old.id}/done`).set(tech2.auth).send({ resolution: 'Replaced the PoE switch.' });
    const cur = await ticket(org, { customerId: c.id, technicianId: tech.id, description: 'Recording gaps' });
    const stranger = await ticket(org, { customerId: (await customer(org)).id, technicianId: tech2.id });

    const prev = await api.get(`${V}/services/${cur.id}/previous`).set(tech.auth);
    expect(prev.status).toBe(200);
    expect(prev.body.data).toEqual([expect.objectContaining({ id: old.id, ticketNo: old.ticketNo, status: 'Resolved', photos: 1 })]);

    const v = await api.get(`${V}/services/${cur.id}/visits/${old.id}`).set(tech.auth);
    expect(v.status).toBe(200);
    expect(v.body.data).toMatchObject({ ticketNo: old.ticketNo, problem: 'Camera offline', workDone: 'Replaced the PoE switch.', status: 'Resolved' });
    expect(v.body.data.times).toMatchObject({ created: expect.any(String), assigned: expect.any(String), started: expect.any(String), finished: expect.any(String), resolved: expect.any(String) });
    expect(v.body.data.photos).toEqual([expect.objectContaining({ stage: 'report' })]);
    expect(v.body.data.report.path).toMatch(/^\/r\/service\/[a-f0-9]{24}\./);
    expect(v.body.data.timeline.length).toBeGreaterThan(2);

    expect((await api.get(`${V}/services/${cur.id}/visits/${stranger.id}`).set(tech.auth)).status).toBe(404); // another customer
    expect((await api.get(`${V}/services/${old.id}/visits/${cur.id}`).set(tech.auth)).status).toBe(404); // ticket tech is not on
    expect((await api.get(`${V}/services/${cur.id}/visits/${old.id}`).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/services/${cur.id}/visits/${old.id}`).set(support.auth)).status).toBe(200);
  });

  it('edits the customer from the ticket with an audit note, and keeps voice messages', async () => {
    const c = await customer(org, 'Ravi K');
    const t = await ticket(org, { customerId: c.id, technicianId: tech.id });
    expect((await api.patch(`${V}/services/${t.id}/customer`).set(tech.auth).send({ name: 'Ravi Kumar' })).status).toBe(403);
    const r = await api.patch(`${V}/services/${t.id}/customer`).set(support.auth).send({ name: 'Ravi Kumar', phone: '9811122233' });
    expect(r.status).toBe(200);
    expect(r.body.data.customerId).toMatchObject({ name: 'Ravi Kumar', phone: '9811122233' });
    expect(r.body.data.history.at(-1).note).toBe(`Customer edited: name Ravi K → Ravi Kumar, phone ${c.phone} → 9811122233`);

    const f = await audio(tech);
    expect(f.status).toBe(201);
    expect((await api.post(`${V}/services/${t.id}/voice`).set(tech2.auth).send({ fileId: f.body.data.id, seconds: 20 })).status).toBe(404); // not on the job
    expect((await api.post(`${V}/services/${t.id}/voice`).set(tech.auth).send({ fileId: f.body.data.id, seconds: 301 })).status).toBe(422);
    const wrong = await audio(tech, 'chat.media');
    expect((await api.post(`${V}/services/${t.id}/voice`).set(tech.auth).send({ fileId: wrong.body.data.id, seconds: 5 })).status).toBe(400);
    const added = await api.post(`${V}/services/${t.id}/voice`).set(tech.auth).send({ fileId: f.body.data.id, seconds: 42 });
    expect(added.status).toBe(201);
    expect(added.body.data).toEqual([expect.objectContaining({ id: f.body.data.id, seconds: 42, url: expect.any(String) })]);
    expect((await api.get(`${V}/services/${t.id}/job`).set(support.auth)).body.data.voice).toHaveLength(1);
    expect((await api.delete(`${V}/services/${t.id}/voice/${f.body.data.id}`).set(tech.auth)).body.data).toEqual([]);
  });

  it('names who created the ticket and their role, for the ticket panel', async () => {
    const t = (await api.post(`${V}/services`).set(support.auth).send({ customerId: (await customer(org)).id, issueType: 'Repair' })).body.data;
    const job = await api.get(`${V}/services/${t.id}/job`).set(org.auth);
    expect(job.status).toBe(200);
    expect(job.body.data).toMatchObject({ createdByName: expect.stringMatching(/^support_executive /), createdByRole: 'Support Executive' });
    // A job title, when the person has one, is shown instead of the role (as in chat).
    const desk = await addMember(org, 'support_executive', { title: 'Service desk lead' });
    const t2 = (await api.post(`${V}/services`).set(desk.auth).send({ customerId: (await customer(org)).id, issueType: 'Repair' })).body.data;
    expect((await api.get(`${V}/services/${t2.id}/job`).set(support.auth)).body.data.createdByRole).toBe('Service desk lead');
    // Another organisation cannot read the ticket, so not its creator either.
    const other = await bigOrg('Elsewhere');
    expect((await api.get(`${V}/services/${t.id}/job`).set(other.auth)).status).toBe(404);
  });
});

describe('service report: settings, public link and review', () => {
  let org, tech, support, b1;
  beforeAll(async () => {
    org = await bigOrg('Report');
    [tech, support] = await Promise.all([addMember(org, 'technician'), addMember(org, 'support_executive')]);
    b1 = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Metro', code: 'MT', phone: '04455556666', address: '4 Station Road' })).body.data.id;
  });

  async function finished(body = {}) {
    const t = await ticket(org, { customerId: (await customer(org)).id, technicianId: tech.id, description: 'Door phone dead', ...body });
    await api.post(`${V}/services/${t.id}/start`).set(tech.auth).send({});
    await api.post(`${V}/services/${t.id}/done`).set(tech.auth).send({ resolution: 'Replaced the adaptor.' });
    const job = (await api.get(`${V}/services/${t.id}/job`).set(tech.auth)).body.data;
    return { t, token: job.report.path.split('/').pop(), job };
  }
  const open = (token) => api.get(`${V}/public/service-report/${token}`);

  it('opens only with the signed link, and only for finished work of an active organisation', async () => {
    const t0 = await ticket(org, { customerId: (await customer(org)).id, technicianId: tech.id });
    expect((await api.get(`${V}/services/${t0.id}/job`).set(tech.auth)).body.data.report).toBeNull();

    const { t, token, job } = await finished({ branchId: b1, charges: 0 });
    expect(job.report.no).toBeGreaterThan(0);
    const r = await open(token);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({
      ticketNo: t.ticketNo, reportNo: job.report.no, paidService: false, issueType: 'Repair', problem: 'Door phone dead', workDone: 'Replaced the adaptor.',
      org: { name: 'Metro', address: '4 Station Road', phone: '04455556666' }, materials: [], review: null,
      signatures: { engineer: null, customer: null },
    });
    expect(r.body.data.engineer).toBeTruthy();
    expect(r.body.data.times.finished).toBeTruthy();
    expect(r.body.data.times.resolved).toBeTruthy(); // nothing due, so it resolved
    expect(r.headers['cache-control']).toBe('no-store');

    const [id, sig] = token.split('.');
    expect((await open(`${id}.${sig.slice(0, -2)}xx`)).status).toBe(404);
    expect((await open(`${new mongoose.Types.ObjectId()}.${sig}`)).status).toBe(404);
    expect((await open('nonsense')).status).toBe(404);

    // A new link revokes the old one (desk only).
    expect((await api.post(`${V}/services/${t.id}/report-link`).set(tech.auth)).status).toBe(403);
    const fresh = await api.post(`${V}/services/${t.id}/report-link`).set(support.auth);
    expect(fresh.status).toBe(200);
    expect((await open(token)).status).toBe(404);
    const next = fresh.body.data.path.split('/').pop();
    expect((await open(next)).status).toBe(200);

    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { status: 'suspended' } });
    expect((await open(next)).status).toBe(404);
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { status: 'active' } });
    await Service.updateOne({ tenantId: org.user.tenantId, _id: t.id }, { $set: { deletedAt: new Date() } });
    expect((await open(next)).status).toBe(404);
  });

  it('offers the Google review link only after a manager approves the rating', async () => {
    await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { reviewUrl: 'https://g.page/r/example-review' } });
    const { t, token } = await finished();
    expect((await open(token)).body.data.review).toBeNull();
    await api.post(`${V}/services/${t.id}/review`).set(tech.auth).send({ rating: 5, comment: 'Very quick' });
    expect((await open(token)).body.data.review).toBeNull(); // rated, not approved

    expect((await api.post(`${V}/services/${t.id}/review/approve`).set(tech.auth).send({ approve: true })).status).toBe(403);
    const ok = await api.post(`${V}/services/${t.id}/review/approve`).set(support.auth).send({ approve: true });
    expect(ok.status).toBe(200);
    expect(ok.body.data.review).toMatchObject({ rating: 5, approvedByName: expect.any(String) });
    expect((await open(token)).body.data.review).toEqual({ url: 'https://g.page/r/example-review' });

    // A changed rating needs approving again.
    await api.post(`${V}/services/${t.id}/review`).set(tech.auth).send({ rating: 2 });
    expect((await open(token)).body.data.review).toBeNull();
    await api.post(`${V}/services/${t.id}/review/approve`).set(support.auth).send({ approve: true });
    await api.post(`${V}/services/${t.id}/review/approve`).set(support.auth).send({ approve: false });
    expect((await open(token)).body.data.review).toBeNull();
  });

  it('falls back from the branch to All branches to the branch phone and the organisation', async () => {
    await api.put(`${V}/service-config/report`).set(org.auth).send({ all: {} });
    const inBranch = (await finished({ branchId: b1 })).token;
    const noBranch = (await finished()).token;
    const feedback = async (tk) => (await open(tk)).body.data.feedback;

    // Nothing set: the branch's phone, else the organisation's; the default message.
    expect(await feedback(inBranch)).toEqual({ phone: '04455556666', message: 'For any complaint or feedback about this service, call us anytime.' });
    expect((await feedback(noBranch)).phone).toBe('04400000000');

    // All branches applies everywhere…
    expect((await api.put(`${V}/service-config/report`).set(support.auth).send({ all: { complaintPhone: '9000000001' } })).status).toBe(403);
    await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { complaintPhone: '9000000001', message: 'Call our help line.' } });
    expect(await feedback(inBranch)).toEqual({ phone: '9000000001', message: 'Call our help line.' });
    expect((await feedback(noBranch)).phone).toBe('9000000001');

    // …until the branch sets its own; empty branch fields still use All branches.
    const saved = await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { complaintPhone: '9000000001', message: 'Call our help line.' }, branches: { [b1]: { complaintPhone: '9000000002', waNumberId: 'inherit' } } });
    expect(saved.status).toBe(200);
    expect(saved.body.data.branches.find((b) => b.id === b1)).toMatchObject({ complaintPhone: '9000000002', waNumberId: 'inherit', message: '' });
    expect(await feedback(inBranch)).toEqual({ phone: '9000000002', message: 'Call our help line.' });
    expect((await feedback(noBranch)).phone).toBe('9000000001');

    expect((await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { reviewUrl: 'not a link' } })).status).toBe(422);
    expect((await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { reviewUrl: 'http://insecure.example.com' } })).status).toBe(422);
    expect((await api.put(`${V}/service-config/report`).set(org.auth).send({ all: {}, branches: { [String(new mongoose.Types.ObjectId())]: { complaintPhone: '9000000003' } } })).status).toBe(400);
  });

  it('picks the WhatsApp sender: the branch\'s Service number automatically, or a chosen one', async () => {
    const WaNumber = mongoose.models.WaNumber;
    const tenantId = org.user.tenantId;
    const [general, metro] = await WaNumber.create([
      { tenantId, label: 'Sales', displayNumber: '+91 90000 11111', enabled: true },
      { tenantId, label: 'Metro service', displayNumber: '+91 90000 22222', enabled: true },
    ]);
    await WaNumber.create({ tenantId, label: 'Service desk', displayNumber: '+91 90000 33333', enabled: true });
    const s = (await api.get(`${V}/service-config/report`).set(org.auth)).body.data;
    expect(s.autoAll.label).toBe('Metro service'); // first number labelled for service
    expect(s.branches.find((b) => b.id === b1).auto.label).toBe('Metro service');
    expect(s.numbers.every((n) => n.ready === false)).toBe(true); // nothing connected in tests

    const t = await ticket(org, { customerId: (await customer(org)).id, branchId: b1, technicianId: tech.id });
    const wa = (await api.get(`${V}/services/${t.id}/job`).set(support.auth)).body.data.wa;
    expect(wa).toMatchObject({ available: true, number: { id: String(metro._id), ready: false } });

    await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { waNumberId: String(general._id) } });
    expect((await api.get(`${V}/services/${t.id}/job`).set(support.auth)).body.data.wa.number.id).toBe(String(general._id));
    await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { waNumberId: String(general._id) }, branches: { [b1]: { waNumberId: 'auto' } } });
    expect((await api.get(`${V}/services/${t.id}/job`).set(support.auth)).body.data.wa.number.id).toBe(String(metro._id));
    expect((await api.put(`${V}/service-config/report`).set(org.auth).send({ all: { waNumberId: String(new mongoose.Types.ObjectId()) } })).status).toBe(400);
    // Technicians have no WhatsApp access: the section is simply not offered.
    expect((await api.get(`${V}/services/${t.id}/job`).set(tech.auth)).body.data.wa).toEqual({ available: false });
  });
});

describe('bank & cash accounts on service money', () => {
  it('lists active accounts for staff and records ticket and warranty payments into the chosen one', async () => {
    const org = await bigOrg('Accounts');
    const tech = await addMember(org, 'technician');
    const sales = await addMember(org, 'sales_executive');
    const bank = (await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Current account', kind: 'bank', bankName: 'State Bank' })).body.data;
    const cash = (await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Counter cash', kind: 'cash' })).body.data;
    const closed = (await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Old account', kind: 'bank' })).body.data;
    await api.patch(`${V}/billing/accounts/${closed.id}`).set(org.auth).send({ active: false });

    const list = await api.get(`${V}/svc-accounts`).set(tech.auth);
    expect(list.status).toBe(200);
    const names = list.body.data.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Current account', 'Counter cash']));
    expect(names).not.toContain('Old account');
    expect(Object.keys(list.body.data[0]).sort()).toEqual(['id', 'isDefault', 'kind', 'name']);
    expect((await api.get(`${V}/svc-accounts`).set(sales.auth)).status).toBe(403);

    const t = await ticket(org, { customerId: (await customer(org)).id, technicianId: tech.id, charges: 1000 });
    await api.post(`${V}/services/${t.id}/start`).set(tech.auth).send({});
    expect((await api.post(`${V}/services/${t.id}/settle`).set(tech.auth).send({ amount: 100, mode: 'UPI', accountId: closed.id })).status).toBe(400);
    const pay = await api.post(`${V}/services/${t.id}/settle`).set(tech.auth).send({ amount: 400, mode: 'UPI', accountId: bank.id });
    expect(pay.status).toBe(201);
    expect(String((await Payment.findOne({ tenantId: org.user.tenantId, _id: pay.body.data.payment.id })).accountId)).toBe(bank.id);
    const office = await api.post(`${V}/services/${t.id}/settle`).set(org.auth).send({ amount: 100, mode: 'Cash', accountId: cash.id });
    expect(String((await Payment.findOne({ tenantId: org.user.tenantId, _id: office.body.data.payment.id })).accountId)).toBe(cash.id);

    const c = await customer(org);
    const w = await api.post(`${V}/warranty/cases`).set(org.auth).send({ customerId: c.id, kind: 'Repair', item: 'Router', chargeType: 'paid', customerCharge: 900 });
    expect(w.status).toBe(201);
    const wp = await api.post(`${V}/warranty/cases/${w.body.data.id}/payments`).set(org.auth).send({ amount: 900, mode: 'Bank transfer', accountId: bank.id });
    expect(wp.status).toBe(201);
    const p = await Payment.findOne({ tenantId: org.user.tenantId, customerId: c.id });
    expect(String(p.accountId)).toBe(bank.id);
  });
});
