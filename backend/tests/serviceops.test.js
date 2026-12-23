import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Product, PayAdjustment, StockMove } from '../src/models/index.js';
import { FieldCollection } from '../src/modules/serviceops/model.js';
import { Advance, LeaveRequest } from '../src/modules/hr/models.js';
import { overdueDigest } from '../src/modules/serviceops/warranty.service.js';
import { moveStock } from '../src/services/stock.service.js';
import { buildContext } from '../src/middleware/auth.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const V = '/api/v1';
const ymdOffset = (n) => new Date(Date.now() + n * 864e5 + 330 * 6e4).toISOString().slice(0, 10);

/** Catalogue product with tracked stock and an opening balance (through the stock ledger). */
async function stockedProduct(org, { name, price, qty }) {
  const p = (await api.post(`${V}/products`).set(org.auth).send({ name, price, gstRate: 18 })).body.data;
  const ctx = await buildContext(org.token);
  await runWithTenant(ctx.tenantId, async () => {
    await Product.updateOne({ tenantId: ctx.tenantId, _id: p.id }, { $set: { trackStock: true, purchasePrice: price * 60 } });
    await moveStock(ctx, { productId: p.id, qty, kind: 'opening' });
  });
  return p;
}
const stockOf = async (org, id) => (await Product.findOne({ tenantId: org.user.tenantId, _id: id })).stock;
const photo = (who, purpose = 'service.photo') => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });

async function newTicket(org, body) {
  const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: `Cust ${Math.random().toString(36).slice(2, 7)}`, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` })).body.data;
  const r = await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Repair', ...body });
  expect(r.status).toBe(201);
  return { ...r.body.data, customer: cust };
}

describe('job workflow', () => {
  let org, tech, helper, support, sales, cable, camera;
  beforeAll(async () => {
    org = await newOrg('Ops');
    [tech, helper, support, sales] = await Promise.all([addMember(org, 'technician'), addMember(org, 'technician'), addMember(org, 'support_executive'), addMember(org, 'sales_executive')]);
    cable = await stockedProduct(org, { name: 'CAT6 cable', price: 10, qty: 100 });
    camera = await stockedProduct(org, { name: 'Dome camera', price: 1000, qty: 5 });
  });

  it('runs a job from request to resolution with materials, discount, collection and a salary deduction', async () => {
    const t = await newTicket(org, { charges: 1000, technicianId: tech.id });
    const id = t.id;
    expect((await api.post(`${V}/services/${id}/assign`).set(org.auth).send({ technicianId: tech.id, helperId: helper.id })).status).toBe(200);

    // Technician asks for cable; only the store (materials.approve) can issue it.
    const req = await api.post(`${V}/services/${id}/materials/request`).set(tech.auth).send({ items: [{ productId: cable.id, qty: 10 }] });
    expect(req.status).toBe(200);
    const line = req.body.data.materials[0];
    expect(line).toMatchObject({ status: 'requested', requested: 10, rate: 1180 });
    expect((await api.post(`${V}/services/${id}/materials/${line.id}/approve`).set(tech.auth).send({})).status).toBe(403);
    expect((await api.post(`${V}/services/${id}/materials/${line.id}/approve`).set(org.auth).send({})).status).toBe(200);
    expect((await api.post(`${V}/services/${id}/materials`).set(org.auth).send({ items: [{ productId: camera.id, qty: 9 }] })).status).toBe(409); // not enough stock
    const issued = await api.post(`${V}/services/${id}/materials`).set(org.auth).send({ items: [{ productId: camera.id, qty: 2 }] });
    expect(issued.status).toBe(200);
    expect(await stockOf(org, cable.id)).toBe(90);
    expect(await stockOf(org, camera.id)).toBe(3);
    const moves = await StockMove.find({ tenantId: org.user.tenantId, 'ref.id': id }).sort({ at: 1 });
    expect(moves.map((m) => [m.kind, m.qty])).toEqual([['job_issue', -10], ['job_issue', -2]]);

    // Start with GPS: records the start point and pins the customer site.
    const started = await api.post(`${V}/services/${id}/start`).set(tech.auth).send({ lat: 13.06, lng: 80.25, accuracy: 12 });
    expect(started.status).toBe(200);
    expect(started.body.data).toMatchObject({ status: 'In Progress', startLocation: { lat: 13.06, lng: 80.25 }, siteLocation: { lat: 13.06 } });
    expect((await api.post(`${V}/services/${id}/start`).set(tech.auth).send({})).status).toBe(409);

    // Photos (before) and a signature, both from uploaded files with the right purpose.
    const up = await photo(tech);
    expect((await api.post(`${V}/services/${id}/photos`).set(tech.auth).send({ fileIds: [up.body.data.id], stage: 'before' })).status).toBe(201);
    const wrong = await photo(tech, 'chat.media');
    expect((await api.post(`${V}/services/${id}/photos`).set(tech.auth).send({ fileIds: [wrong.body.data.id], stage: 'after' })).status).toBe(400);
    const sig = await photo(tech, 'service.signature');
    expect((await api.post(`${V}/services/${id}/signature`).set(tech.auth).send({ fileId: sig.body.data.id, name: 'Mr Customer' })).status).toBe(200);

    // Extra charge and usage feed the total.
    expect((await api.post(`${V}/services/${id}/extras`).set(tech.auth).send({ label: 'Extra cabling', amount: 200 })).status).toBe(201);
    const ids = Object.fromEntries((await api.get(`${V}/services/${id}`).set(tech.auth)).body.data.materials.map((m) => [m.name, m.id]));
    const used = await api.post(`${V}/services/${id}/materials/usage`).set(tech.auth).send({ items: [{ id: ids['CAT6 cable'], used: 7 }, { id: ids['Dome camera'], used: 2 }] });
    expect(used.status).toBe(200);
    expect(used.body.data.charges).toBe(100000 + 20000 + 7 * 1180 + 2 * 118000);
    expect((await api.post(`${V}/services/${id}/materials/usage`).set(tech.auth).send({ items: [{ id: ids['Dome camera'], used: 3 }] })).status).toBe(400);
    // The timeline keeps the photo and what was used (the past-visit view shows it).
    const timeline = (await api.get(`${V}/services/${id}`).set(org.auth)).body.data.history.map((h) => h.note);
    expect(timeline).toEqual(expect.arrayContaining(['Photo uploaded (Before)', 'Materials used: CAT6 cable 7/10, Dome camera 2/2']));

    // Discounts: technicians ask, a services.assign holder decides.
    expect((await api.patch(`${V}/services/${id}`).set(tech.auth).send({ discount: 100 })).status).toBe(403);
    expect((await api.patch(`${V}/services/${id}`).set(tech.auth).send({ charges: 500 })).status).toBe(403); // lowering the base charge
    expect((await api.post(`${V}/services/${id}/discount-request`).set(tech.auth).send({ amount: 500, reason: 'Loyal customer' })).status).toBe(201);
    expect((await api.post(`${V}/services/${id}/discount-request`).set(tech.auth).send({ amount: 100, reason: 'Again' })).status).toBe(409);
    expect((await api.post(`${V}/services/${id}/done`).set(tech.auth).send({ resolution: 'All done' })).status).toBe(409); // decision pending
    const notes = (await api.get(`${V}/notifications`).set(support.auth)).body.data.items;
    expect(notes.some((n) => n.type === 'service.discount')).toBe(true);
    expect((await api.post(`${V}/services/${id}/discount-decision`).set(tech.auth).send({ approve: true })).status).toBe(403);
    const pend = await api.get(`${V}/discount-requests`).set(support.auth);
    expect(pend.body.data.map((p) => p.ticketNo)).toContain(t.ticketNo);
    const dec = await api.post(`${V}/services/${id}/discount-decision`).set(support.auth).send({ approve: true, amount: 300, note: 'Approved 300' });
    expect(dec.body.data).toMatchObject({ discount: 30000, discountRequest: { status: 'approved', approvedAmount: 30000 } });
    // The technician hears the decision under its own type ("service.discount" asks someone to decide).
    const techNotes = (await api.get(`${V}/notifications`).set(tech.auth)).body.data.items;
    expect(techNotes.find((n) => n.type === 'service.discount_decided')?.title).toBe(`Discount of ₹300 approved on #${t.ticketNo}`);
    expect(techNotes.some((n) => n.type === 'service.discount')).toBe(false);
    expect((await api.get(`${V}/notifications`).set(tech.auth)).body.data.items.some((n) => n.title.includes('approved'))).toBe(true);

    // Work done: 3 m of cable is still with the technician → a material issue; payment is due.
    const done = await api.post(`${V}/services/${id}/done`).set(tech.auth).send({ resolution: 'Replaced cameras and re-cabled.' });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ status: 'Awaiting Payment', issues: 1 });
    expect((await api.post(`${V}/services/${id}/status`).set(org.auth).send({ status: 'Resolved' })).status).toBe(409);

    // Technician collects the balance on site; the ticket waits for the material issue.
    const dueNow = done.body.data.service.charges - done.body.data.service.discount;
    expect((await api.post(`${V}/services/${id}/settle`).set(tech.auth).send({ amount: dueNow / 100 + 1, mode: 'Cash' })).status).toBe(400);
    expect((await api.post(`${V}/services/${id}/settle`).set(sales.auth).send({ amount: 1, mode: 'Cash' })).status).toBe(403);
    const pay = await api.post(`${V}/services/${id}/settle`).set(tech.auth).send({ amount: dueNow / 100, mode: 'Cash' });
    expect(pay.status).toBe(201);
    expect(pay.body.data.resolved).toBe(false);
    expect(pay.body.data.message).toMatch(/material issue/);
    expect((await api.get(`${V}/services/${id}`).set(org.auth)).body.data.history.at(-1).note).toBe('Payment saved — the ticket stays open till the material issue is closed');
    const dash = (await api.get(`${V}/tech/dashboard`).set(tech.auth)).body.data;
    expect(dash.collections.withMe).toBe(dueNow);
    expect(dash.collections.today).toBe(dueNow);
    expect(dash.openIssues).toBe(1);
    const col = (await api.get(`${V}/collections`).set(org.auth)).body.data;
    expect(col.collectors.find((c) => c.userId === tech.id)).toMatchObject({ amount: dueNow, cash: dueNow, count: 1 });

    // Issue: the helper explains, the manager decides a salary deduction split between the two.
    const issues = (await api.get(`${V}/mat-issues`).set(helper.auth)).body.data;
    expect(issues.data).toHaveLength(1);
    const issue = issues.data[0];
    expect(issue).toMatchObject({ name: 'CAT6 cable', qty: 3, status: 'open' });
    expect((await api.post(`${V}/mat-issues/${issue.id}/reason`).set(sales.auth).send({ kind: 'lost', note: 'not mine' })).status).toBe(403);
    expect((await api.post(`${V}/mat-issues/${issue.id}/reason`).set(helper.auth).send({ kind: 'lost', note: 'Left at the site' })).body.data.status).toBe('awaiting_decision');
    expect((await api.post(`${V}/mat-issues/${issue.id}/decide`).set(support.auth).send({ action: 'write_off' })).status).toBe(403);
    expect((await api.post(`${V}/mat-issues/${issue.id}/decide`).set(org.auth).send({ action: 'deduct', deductions: [{ userId: sales.id, amount: 10 }] })).status).toBe(400);
    expect((await api.post(`${V}/mat-issues/${issue.id}/decide`).set(org.auth).send({ action: 'deduct' })).status).toBe(422);
    const decided = await api.post(`${V}/mat-issues/${issue.id}/decide`).set(org.auth).send({ action: 'deduct', deductions: [{ userId: tech.id, amount: 20 }, { userId: helper.id, amount: 15.5 }], note: 'Split' });
    expect(decided.status).toBe(200);
    expect(decided.body.data).toMatchObject({ status: 'closed', outcome: 'deducted' });
    // Each salary cut is an HR advance that points back at the issue and is recovered this month.
    const adv = await Advance.find({ tenantId: org.user.tenantId, 'ref.id': issue.id }).sort({ amount: -1 });
    expect(adv.map((a) => [String(a.userId), a.amount, a.perMonth, a.ref.kind])).toEqual([[tech.id, 2000, 2000, 'issue'], [helper.id, 1550, 1550, 'issue']]);
    expect(adv[0].startMonth).toBe(ymdOffset(0).slice(0, 7));
    expect(adv[0].ref.label).toBe(`Ticket #${t.ticketNo} · CAT6 cable × 3 missing`);
    expect(decided.body.data.deductions.map((d) => d.advanceId)).toEqual(expect.arrayContaining([String(adv[0]._id)]));
    expect(await PayAdjustment.countDocuments({ tenantId: org.user.tenantId, 'ref.id': issue.id })).toBe(0);
    expect((await api.get(`${V}/notifications`).set(helper.auth)).body.data.items.some((n) => n.title.includes('Salary cut of ₹15.5'))).toBe(true);
    expect((await api.post(`${V}/mat-issues/${issue.id}/decide`).set(org.auth).send({ action: 'write_off' })).status).toBe(409);

    // Closing the last issue resolves the fully paid ticket; the timeline shows how it was settled.
    const final = (await api.get(`${V}/services/${id}`).set(org.auth)).body.data;
    expect(final.status).toBe('Resolved');
    expect(final.history.map((h) => h.to)).toContain('Awaiting Payment');
    expect(final.history.map((h) => h.note)).toContainEqual(expect.stringMatching(/^Material issue closed: CAT6 cable × 3 missing — salary cut: .+ ₹20, .+ ₹15\.5$/));

    // Accounts confirm the cash hand-over once.
    const fc = await FieldCollection.findOne({ tenantId: org.user.tenantId, serviceId: id });
    expect((await api.post(`${V}/collections/confirm`).set(tech.auth).send({ ids: [String(fc._id)] })).status).toBe(403);
    expect((await api.post(`${V}/collections/confirm`).set(org.auth).send({ ids: [String(fc._id)] })).body.data).toMatchObject({ confirmed: 1, total: dueNow });
    expect((await api.get(`${V}/services/${id}`).set(org.auth)).body.data.history.at(-1).note).toMatch(/^Hand-over confirmed: ₹[\d,.]+ Cash collected by .+ reached the office$/);
    expect((await api.post(`${V}/collections/confirm`).set(org.auth).send({ ids: [String(fc._id)] })).status).toBe(400);
    expect((await api.get(`${V}/tech/dashboard`).set(tech.auth)).body.data.collections.withMe).toBe(0);

    // Job detail and customer history.
    const job = (await api.get(`${V}/services/${id}/job`).set(tech.auth)).body.data;
    expect(job.photos).toHaveLength(1);
    expect(job.signature).toMatchObject({ name: 'Mr Customer' });
    expect(job.parts).toMatchObject({ extras: 20000, materials: 7 * 1180 + 2 * 118000, base: 100000 });
    // What the store holds now of each stocked product on the work form.
    expect(job.stock).toEqual({ [cable.id]: await stockOf(org, cable.id), [camera.id]: 3 });
    expect(job.can).toMatchObject({ crew: true, decide: false, issue: false });
  });

  it('returns unused material to stock and closes the issue when it comes back', async () => {
    const { id } = await newTicket(org, { charges: 0, technicianId: tech.id });
    await api.post(`${V}/services/${id}/materials`).set(org.auth).send({ items: [{ productId: cable.id, qty: 5, chargeable: false }] });
    const before = await stockOf(org, cable.id);
    await api.post(`${V}/services/${id}/start`).set(tech.auth).send({});
    const s = (await api.get(`${V}/services/${id}`).set(tech.auth)).body.data;
    const mid = s.materials[0].id;
    expect((await api.post(`${V}/services/${id}/materials/return`).set(tech.auth).send({ items: [{ id: mid, qty: 1 }] })).status).toBe(403);
    const back = await api.post(`${V}/services/${id}/materials/return`).set(org.auth).send({ items: [{ id: mid, qty: 1 }], note: 'Spare roll' });
    expect(back.status).toBe(200);
    expect(back.body.data.history.at(-1).note).toBe('Material received back: CAT6 cable 1 (Spare roll)');
    expect(await stockOf(org, cable.id)).toBe(before + 1);
    // Cancelling or re-assigning while material is with the technician is refused.
    expect((await api.post(`${V}/services/${id}/status`).set(org.auth).send({ status: 'Cancelled', cancelReason: 'x' })).status).toBe(409);
    expect((await api.post(`${V}/services/${id}/assign`).set(org.auth).send({ technicianId: helper.id })).status).toBe(409);
    expect((await api.delete(`${V}/services/${id}`).set(org.auth)).status).toBe(409);
    expect((await api.post(`${V}/services/${id}/status`).set(org.auth).send({ status: 'Awaiting Payment' })).status).toBe(409); // must use Work done
    await api.post(`${V}/services/${id}/materials/usage`).set(tech.auth).send({ items: [{ id: mid, used: 2 }] });
    const done = await api.post(`${V}/services/${id}/done`).set(tech.auth).send({ resolution: 'Done' });
    expect(done.body.data).toMatchObject({ status: 'Awaiting Payment', issues: 1 }); // nothing due, but 2 m outstanding
    const issue = (await api.get(`${V}/mat-issues`).set(org.auth)).body.data.data.find((i) => i.serviceId.id === id);
    expect(issue.qty).toBe(2);
    expect((await api.post(`${V}/mat-issues/${issue.id}/reason`).set(tech.auth).send({ kind: 'will_return', note: 'In my bag' })).body.data.status).toBe('with_technician');
    expect((await api.post(`${V}/mat-issues/${issue.id}/receive`).set(org.auth).send({ qty: 3 })).status).toBe(400);
    expect((await api.post(`${V}/mat-issues/${issue.id}/receive`).set(org.auth).send({ qty: 1 })).body.data.status).toBe('with_technician');
    const closed = await api.post(`${V}/mat-issues/${issue.id}/receive`).set(org.auth).send({ qty: 1 });
    expect(closed.body.data).toMatchObject({ status: 'closed', outcome: 'returned', receivedQty: 2 });
    expect(await stockOf(org, cable.id)).toBe(before + 3);
    const after = (await api.get(`${V}/services/${id}`).set(org.auth)).body.data;
    expect(after.status).toBe('Resolved');
    const notes = after.history.map((h) => h.note);
    expect(notes).toEqual(expect.arrayContaining(['Missing CAT6 cable received back: 1', 'Missing CAT6 cable received back: 1 — issue closed']));
    expect(notes.indexOf('Missing CAT6 cable received back: 1 — issue closed')).toBeLessThan(notes.indexOf('Paid in full and material settled'));
    expect((await api.get(`${V}/mat-issues?status=closed`).set(tech.auth)).body.data.counts.closed).toBeGreaterThanOrEqual(1);
  });

  it('puts work on hold with a reason and lists My Jobs by role', async () => {
    const { id, ticketNo } = await newTicket(org, { technicianId: tech.id, scheduledAt: new Date().toISOString() });
    await api.post(`${V}/services/${id}/assign`).set(org.auth).send({ technicianId: tech.id, helperId: helper.id });
    const today = (await api.get(`${V}/tech/jobs?tab=today`).set(tech.auth)).body.data;
    expect(today.data.find((j) => j.ticketNo === ticketNo)).toMatchObject({ role: 'tech', status: 'Assigned' });
    const asHelper = (await api.get(`${V}/tech/jobs?tab=today&role=helper`).set(helper.auth)).body.data;
    expect(asHelper.data.find((j) => j.ticketNo === ticketNo)).toMatchObject({ role: 'helper' });
    expect((await api.post(`${V}/services/${id}/pending`).set(tech.auth).send({ reason: 'Waiting' })).status).toBe(400); // not started
    await api.post(`${V}/services/${id}/start`).set(helper.auth).send({});
    const held = await api.post(`${V}/services/${id}/pending`).set(tech.auth).send({ reason: 'Customer not available' });
    expect(held.body.data).toMatchObject({ status: 'Work Pending', pendingReason: 'Customer not available' });
    const resumed = await api.post(`${V}/services/${id}/start`).set(tech.auth).send({ lat: 12.9, lng: 77.6 });
    expect(resumed.body.data.status).toBe('In Progress');
    expect(resumed.body.data.pendingReason).toBeUndefined();
    expect((await api.post(`${V}/services/${id}/review`).set(tech.auth).send({ rating: 6 })).status).toBe(422);
    expect((await api.post(`${V}/services/${id}/review`).set(tech.auth).send({ rating: 4, comment: 'Good' })).body.data.review).toMatchObject({ rating: 4 });
    const dash = (await api.get(`${V}/tech/dashboard`).set(tech.auth)).body.data;
    expect(dash.counts.inProgress).toBeGreaterThanOrEqual(1);
    expect(dash.today.some((j) => j.ticketNo === ticketNo)).toBe(true);
    const prev = await api.get(`${V}/services/${id}/previous`).set(tech.auth);
    expect(prev.status).toBe(200);
    expect(Array.isArray(prev.body.data)).toBe(true);
  });

  it('bills material issued to the job without taking it out of stock a second time', async () => {
    const cam = await stockedProduct(org, { name: 'Bullet camera', price: 1500, qty: 4 });
    const { id } = await newTicket(org, { charges: 500, technicianId: tech.id });
    expect((await api.post(`${V}/services/${id}/materials`).set(org.auth).send({ items: [{ productId: cam.id, qty: 2 }] })).status).toBe(200);
    expect(await stockOf(org, cam.id)).toBe(2);
    await api.post(`${V}/services/${id}/start`).set(tech.auth).send({});
    const line = (await api.get(`${V}/services/${id}`).set(tech.auth)).body.data.materials.find((m) => m.name === 'Bullet camera');
    expect((await api.post(`${V}/services/${id}/materials/usage`).set(tech.auth).send({ items: [{ id: line.id, used: 2 }] })).status).toBe(200);
    await api.post(`${V}/services/${id}/done`).set(tech.auth).send({ resolution: 'Installed' });
    const wb = await api.post(`${V}/services/${id}/workbill`).set(org.auth).send({});
    expect(wb.status).toBe(201);
    const doc = (await api.get(`${V}/billing/docs/${wb.body.data.doc.id}`).set(org.auth)).body.data;
    expect(doc.items.map((i) => i.name)).toContain('Bullet camera');
    expect(await stockOf(org, cam.id)).toBe(2); // still 2: the bill itself moved nothing
  });

  it('creates a GST work bill from the ticket and links earlier payments', async () => {
    const { id } = await newTicket(org, { charges: 1180, technicianId: tech.id });
    await api.post(`${V}/services/${id}/start`).set(tech.auth).send({});
    await api.post(`${V}/services/${id}/extras`).set(tech.auth).send({ label: 'Mounting bracket fitting', amount: 236 });
    await api.post(`${V}/services/${id}/settle`).set(tech.auth).send({ amount: 500, mode: 'UPI', reference: 'UPI123' });
    await api.post(`${V}/services/${id}/done`).set(tech.auth).send({ resolution: 'Fitted' });
    expect((await api.post(`${V}/services/${id}/workbill`).set(tech.auth).send({})).status).toBe(403);
    const wb = await api.post(`${V}/services/${id}/workbill`).set(org.auth).send({ gst: true });
    expect(wb.status).toBe(201);
    const doc = (await api.get(`${V}/billing/docs/${wb.body.data.doc.id}`).set(org.auth)).body.data;
    expect(doc.totals).toMatchObject({ taxable: 120000, grandTotal: 141600 });
    expect(doc).toMatchObject({ status: 'Partially Paid', amountPaid: 50000, serviceId: id });
    expect(doc.items.map((i) => i.name)).toEqual(expect.arrayContaining(['Mounting bracket fitting']));
    expect(wb.body.data.service.billDocId.number).toBe(doc.number);
    expect((await api.post(`${V}/services/${id}/workbill`).set(org.auth).send({})).status).toBe(409);
    const rest = await api.post(`${V}/services/${id}/settle`).set(org.auth).send({ amount: 916, mode: 'Cash' });
    expect(rest.body.data.resolved).toBe(true);
    expect((await api.get(`${V}/billing/docs/${doc.id}`).set(org.auth)).body.data.status).toBe('Paid');
    // Office receipts are not field collections.
    expect(await FieldCollection.countDocuments({ tenantId: org.user.tenantId, serviceId: id })).toBe(1);
  });
});

describe('service operations permissions, settings and isolation', () => {
  let A, B, techA, staffA, supportA, ticketA, caseA, partnerA;
  beforeAll(async () => {
    A = await newOrg('OpsA');
    B = await newOrg('OpsB');
    [techA, staffA, supportA] = await Promise.all([addMember(A, 'technician'), addMember(A, 'staff'), addMember(A, 'support_executive')]);
    ticketA = await newTicket(A, { technicianId: techA.id, charges: 100 });
    partnerA = (await api.post(`${V}/warranty/partners`).set(A.auth).send({ name: 'Partner A' })).body.data;
    caseA = (await api.post(`${V}/warranty/cases`).set(A.auth).send({ customerId: ticketA.customer.id, item: 'Camera' })).body.data;
  });

  it('enforces permissions', async () => {
    expect((await api.get(`${V}/tech/dashboard`).set(staffA.auth)).status).toBe(403);
    expect((await api.get(`${V}/warranty/cases`).set(staffA.auth)).status).toBe(403);
    expect((await api.get(`${V}/mat-issues`).set(staffA.auth)).status).toBe(403);
    expect((await api.get(`${V}/crew/stats`).set(techA.auth)).status).toBe(403);
    expect((await api.get(`${V}/collections`).set(techA.auth)).status).toBe(403);
    expect((await api.post(`${V}/warranty/cases`).set(staffA.auth).send({ customerId: ticketA.customer.id, item: 'X' })).status).toBe(403);
    expect((await api.patch(`${V}/warranty/cases/${caseA.id}`).set(techA.auth).send({ item: 'X' })).status).toBe(403); // creates, does not edit
    expect((await api.put(`${V}/service-config`).set(techA.auth).send({ jobTypes: ['X'] })).status).toBe(403);
    expect((await api.get(`${V}/mat-requests`).set(supportA.auth)).status).toBe(403);
    // A technician not on the job cannot see it at all.
    const other = await addMember(A, 'technician');
    expect((await api.post(`${V}/services/${ticketA.id}/start`).set(other.auth).send({})).status).toBe(404);
  });

  it('keeps job types and the product shortlist in service settings', async () => {
    const p = (await api.post(`${V}/products`).set(A.auth).send({ name: 'Connector', price: 5, gstRate: 18 })).body.data;
    const put = await api.put(`${V}/service-config`).set(A.auth).send({ jobTypes: ['Installation', 'Shifting', 'Installation'], productIds: [p.id] });
    expect(put.status).toBe(200);
    expect(put.body.data.jobTypes).toEqual(['Installation', 'Shifting']);
    const got = (await api.get(`${V}/service-config`).set(techA.auth)).body.data;
    expect(got.products.map((x) => x.id)).toEqual([p.id]);
    const picker = (await api.get(`${V}/svc-products`).set(techA.auth)).body.data;
    expect(picker[0]).toMatchObject({ id: p.id, shortlisted: true, rate: 590 });
    const foreign = (await api.post(`${V}/products`).set(B.auth).send({ name: 'Foreign', price: 5, gstRate: 18 })).body.data;
    expect((await api.put(`${V}/service-config`).set(A.auth).send({ productIds: [foreign.id] })).status).toBe(400);
    expect((await api.post(`${V}/services/${ticketA.id}/materials/request`).set(techA.auth).send({ items: [{ productId: foreign.id, qty: 1 }] })).status).toBe(400);
    const crew = (await api.get(`${V}/crew/stats`).set(supportA.auth)).body.data;
    expect(crew.rows.some((r) => r.id === techA.id)).toBe(true);
  });

  it('isolates tenants', async () => {
    expect((await api.get(`${V}/services/${ticketA.id}/job`).set(B.auth)).status).toBe(404);
    expect((await api.post(`${V}/services/${ticketA.id}/start`).set(B.auth).send({})).status).toBe(404);
    expect((await api.post(`${V}/services/${ticketA.id}/materials/request`).set(B.auth).send({ items: [{ name: 'Tape', qty: 1 }] })).status).toBe(404);
    expect((await api.post(`${V}/services/${ticketA.id}/settle`).set(B.auth).send({ amount: 1, mode: 'Cash' })).status).toBe(404);
    expect((await api.get(`${V}/warranty/cases/${caseA.id}`).set(B.auth)).status).toBe(404);
    expect((await api.patch(`${V}/warranty/cases/${caseA.id}`).set(B.auth).send({ item: 'Hacked' })).status).toBe(404);
    expect((await api.post(`${V}/warranty/partners/${partnerA.id}/payments`).set(B.auth).send({ amount: 10, paidOn: ymdOffset(0) })).status).toBe(404);
    expect((await api.post(`${V}/warranty/cases`).set(B.auth).send({ customerId: ticketA.customer.id, item: 'X' })).status).toBe(400);
    expect((await api.get(`${V}/warranty/cases`).set(B.auth)).body.data).toHaveLength(0);
    expect((await api.get(`${V}/mat-issues`).set(B.auth)).body.data.data).toHaveLength(0);
  });

  it('is gated by the service plan feature', async () => {
    const { PLANS } = await import('../src/config/permissions.js');
    const before = PLANS.trial.modules;
    PLANS.trial.modules = before.filter((f) => f !== 'service');
    try {
      expect((await api.get(`${V}/warranty/cases`).set(A.auth)).status).toBe(402);
      expect((await api.get(`${V}/tech/dashboard`).set(A.auth)).status).toBe(402);
    } finally {
      PLANS.trial.modules = before;
    }
  });
});

describe('warranty & service cases', () => {
  let org, support, tech, cust, partner;
  beforeAll(async () => {
    org = await newOrg('Warranty');
    [support, tech] = await Promise.all([addMember(org, 'support_executive'), addMember(org, 'technician')]);
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Warranty Customer', phone: '9555555555' })).body.data;
    partner = (await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Brand Service Centre', phone: '9444444444', turnaroundDays: 10 })).body.data;
  });

  it('tracks a case through the partner, money in both directions, and closing', async () => {
    const up = await photo(support, 'warranty.photo');
    const created = await api.post(`${V}/warranty/cases`).set(support.auth).send({ customerId: cust.id, item: 'NVR', brand: 'Vision', serial: 'SN1', partnerId: partner.id, photoIds: [up.body.data.id] });
    expect(created.status).toBe(201);
    const c = created.body.data;
    expect(c).toMatchObject({ status: 'Received', handling: 'offsite', caseNo: 1 });
    expect((await api.post(`${V}/warranty/cases/${c.id}/status`).set(support.auth).send({ status: 'Back from partner' })).status).toBe(400);
    const sent = await api.post(`${V}/warranty/cases/${c.id}/status`).set(support.auth).send({ status: 'With partner', date: ymdOffset(-20) });
    expect(sent.body.data).toMatchObject({ status: 'With partner', sentOn: ymdOffset(-20), expectedBackOn: ymdOffset(-10), overdue: true });
    const overdue = await api.get(`${V}/warranty/cases?tab=overdue`).set(support.auth);
    expect(overdue.body.data.map((x) => x.id)).toContain(c.id);
    expect(overdue.body.meta.counts.overdue).toBe(1);
    const tr = await api.post(`${V}/warranty/cases/${c.id}/transport`).set(support.auth).send({ leg: 'to_partner', date: ymdOffset(-20), courier: 'DTDC', docket: 'D123' });
    expect(tr.body.data).toMatchObject({ docketNo: 'D123' });
    expect(tr.body.data.transport).toHaveLength(1);

    // Overdue digest: once a day to the warranty desk.
    expect(await overdueDigest({ tenantId: org.user.tenantId })).toBeGreaterThan(0);
    expect(await overdueDigest({ tenantId: org.user.tenantId })).toBe(0);
    expect((await api.get(`${V}/notifications`).set(support.auth)).body.data.items.some((n) => n.type === 'warranty.overdue')).toBe(true);

    // Chargeable repair: the customer pays through the payments ledger; we pay the partner.
    expect((await api.patch(`${V}/warranty/cases/${c.id}`).set(support.auth).send({ chargeType: 'paid', customerCharge: 500, partnerCharge: 400 })).status).toBe(200);
    expect((await api.post(`${V}/warranty/cases/${c.id}/payments`).set(support.auth).send({ amount: 100, mode: 'Cash' })).status).toBe(403); // no payments.create
    expect((await api.post(`${V}/warranty/cases/${c.id}/payments`).set(org.auth).send({ amount: 600, mode: 'Cash' })).status).toBe(400);
    expect((await api.post(`${V}/warranty/cases/${c.id}/payments`).set(org.auth).send({ amount: 500, mode: 'UPI' })).body.data.money).toMatchObject({ received: 50000, customerDue: 0 });
    const payments = (await api.get(`${V}/payments`).set(org.auth)).body.data;
    expect(payments.some((p) => p.amount === 50000 && p.customerId.id === cust.id)).toBe(true);
    const paidOut = await api.post(`${V}/warranty/partners/${partner.id}/payments`).set(org.auth).send({ amount: 300, mode: 'Bank transfer', paidOn: ymdOffset(0), caseId: c.id });
    expect(paidOut.status).toBe(201);
    const p = (await api.get(`${V}/warranty/partners/${partner.id}`).set(support.auth)).body.data;
    expect(p.totals).toMatchObject({ charges: 40000, paid: 30000, balance: 10000, holding: 1 });
    expect((await api.patch(`${V}/warranty/cases/${c.id}`).set(support.auth).send({ customerCharge: 100 })).status).toBe(400); // below received

    // Back, delivered, closed; history keeps every step.
    await api.post(`${V}/warranty/cases/${c.id}/status`).set(support.auth).send({ status: 'Back from partner' });
    await api.post(`${V}/warranty/cases/${c.id}/status`).set(support.auth).send({ status: 'Delivered' });
    const closed = await api.post(`${V}/warranty/cases/${c.id}/status`).set(support.auth).send({ status: 'Closed', note: 'Done' });
    expect(closed.body.data.status).toBe('Closed');
    expect(closed.body.data.history.filter((h) => h.to).map((h) => h.to)).toEqual(['Received', 'With partner', 'Back from partner', 'Delivered', 'Closed']);
    expect((await api.patch(`${V}/warranty/cases/${c.id}`).set(support.auth).send({ item: 'x' })).status).toBe(400);
    expect((await api.delete(`${V}/warranty/cases/${c.id}`).set(org.auth)).status).toBe(409); // has payments
  });

  it('refuses to close with money due, converts a case into a ticket once, and lets the engineer add notes', async () => {
    const c = (await api.post(`${V}/warranty/cases`).set(org.auth).send({ customerId: cust.id, item: 'Door phone', kind: 'Repair', engineerId: tech.id, chargeType: 'paid', customerCharge: 200 })).body.data;
    expect(c.handling).toBe('onsite');
    await api.post(`${V}/warranty/cases/${c.id}/status`).set(org.auth).send({ status: 'In repair' });
    await api.post(`${V}/warranty/cases/${c.id}/status`).set(org.auth).send({ status: 'Delivered' });
    expect((await api.post(`${V}/warranty/cases/${c.id}/status`).set(org.auth).send({ status: 'Closed' })).status).toBe(400);
    expect((await api.post(`${V}/warranty/cases/${c.id}/notes`).set(tech.auth).send({ text: 'Replaced the speaker' })).status).toBe(201);
    expect((await api.get(`${V}/warranty/cases`).set(tech.auth)).body.data.map((x) => x.id)).toContain(c.id); // engineer scope
    const conv = await api.post(`${V}/warranty/cases/${c.id}/convert`).set(org.auth).send({});
    expect(conv.status).toBe(201);
    const ticket = (await api.get(`${V}/services/${conv.body.data.service.id}`).set(org.auth)).body.data;
    expect(ticket).toMatchObject({ customerId: { id: cust.id }, technicianId: { id: tech.id } });
    expect(ticket.description).toContain(`W&S #${c.caseNo}`);
    expect((await api.post(`${V}/warranty/cases/${c.id}/convert`).set(org.auth).send({})).status).toBe(409);
    expect((await api.post(`${V}/warranty/cases/${c.id}/status`).set(org.auth).send({ status: 'Cancelled' })).status).toBe(400);
  });
});

describe('warranty & service: statuses, vendors, media and engineers in the field', () => {
  let org, support, tech, otherTech, cust, vendor;
  const AUDIO = Buffer.from('1a45dfa3010000000000001f4286810142f7810142f2810442f381084282847765626d', 'hex');
  const voice = (who) => api.post(`${V}/files`).set(who.auth).field('purpose', 'warranty.voice').attach('file', AUDIO, { filename: 'v.webm', contentType: 'audio/webm' });
  const status = (who, id, body) => api.post(`${V}/warranty/cases/${id}/status`).set(who.auth).send(body);
  const newCase = async (who, body = {}) => {
    const r = await api.post(`${V}/warranty/cases`).set(who.auth).send({ customerId: cust.id, item: 'Camera', ...body });
    expect(r.status).toBe(201);
    return r.body.data;
  };
  beforeAll(async () => {
    org = await newOrg('WarrantyPlus');
    [support, tech, otherTech] = await Promise.all([addMember(org, 'support_executive'), addMember(org, 'technician'), addMember(org, 'technician')]);
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Ravi Stores', phone: '9333333333', address: '14 Car Street, Mylapore', city: 'Chennai' })).body.data;
    vendor = (await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Zenith Repairs', phone: '9222222222', turnaroundDays: 5 })).body.data;
  });

  it('converts a case to a service visit once, and counts every tile from the database', async () => {
    const a = await newCase(org, { engineerId: tech.id, kind: 'Repair' });
    const conv = await api.post(`${V}/warranty/cases/${a.id}/convert`).set(org.auth).send({});
    expect(conv.status).toBe(201);
    expect(conv.body.data.case).toMatchObject({ status: 'Converted', convertedServiceId: { ticketNo: conv.body.data.service.ticketNo }, job: { state: 'Not started' } });
    expect(conv.body.data.case.history.at(-1)).toMatchObject({ from: 'Received', to: 'Converted' });
    expect(conv.body.data.case.can.convert).toBe(false);
    const ticket = (await api.get(`${V}/services/${conv.body.data.service.id}`).set(org.auth)).body.data;
    expect(ticket.history.some((h) => h.note?.includes(`Converted from W&S #${a.caseNo}`))).toBe(true);
    expect((await api.post(`${V}/warranty/cases/${a.id}/convert`).set(org.auth).send({})).status).toBe(409);
    expect((await status(org, a.id, { status: 'Closed', note: 'x', materialAt: 'with_us' })).status).toBe(400); // terminal
    expect((await api.patch(`${V}/warranty/cases/${a.id}`).set(org.auth).send({ item: 'x' })).status).toBe(400);

    // Ready = back from the vendor + awaiting the customer; Cancelled is its own tile.
    const b = await newCase(org, { partnerId: vendor.id });
    await status(org, b.id, { status: 'With partner' });
    await status(org, b.id, { status: 'Back from partner' });
    const c = await newCase(org);
    await status(org, c.id, { status: 'Awaiting customer' });
    const d = await newCase(org);
    await status(org, d.id, { status: 'Cancelled', note: 'Customer took it back', materialAt: 'with_customer' });
    const list = await api.get(`${V}/warranty/cases?tab=ready`).set(org.auth);
    expect(list.body.data.map((x) => x.id).sort()).toEqual([b.id, c.id].sort());
    expect(list.body.meta.counts).toMatchObject({ Converted: 1, Cancelled: 1, Closed: 0, ready: 2, 'Back from partner': 1, 'Awaiting customer': 1, open: 2, closed: 2, all: 4 });
    expect((await api.get(`${V}/warranty/cases?tab=Converted`).set(org.auth)).body.data.map((x) => x.id)).toEqual([a.id]);
    // Sorting by case number.
    const byNo = (await api.get(`${V}/warranty/cases?tab=all&sort=caseNo`).set(org.auth)).body.data.map((x) => x.caseNo);
    expect(byNo).toEqual([...byNo].sort((x, y) => x - y));
    expect((await api.get(`${V}/warranty/cases?sort=bogus`).set(org.auth)).status).toBe(422);
  });

  it('closes and cancels from any open status with a reason and where the material is', async () => {
    const a = await newCase(org);
    expect((await status(support, a.id, { status: 'Closed', materialAt: 'with_us' })).status).toBe(400); // no reason
    expect((await status(support, a.id, { status: 'Closed', note: 'Not repairable' })).status).toBe(400); // where is it?
    expect((await status(support, a.id, { status: 'Closed', note: 'Not repairable', materialAt: 'with_partner' })).status).toBe(400); // no vendor
    const closed = await status(support, a.id, { status: 'Closed', note: 'Not repairable', materialAt: 'with_us' });
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({ status: 'Closed', closeNote: 'Not repairable', materialAt: 'with_us', finalNote: 'Closed: Not repairable · material with us' });

    // Cancel while the product is with the vendor.
    const b = await newCase(org, { partnerId: vendor.id });
    await status(support, b.id, { status: 'With partner' });
    expect((await status(support, b.id, { status: 'Cancelled', materialAt: 'with_partner' })).status).toBe(400); // no reason
    const cancelled = await status(support, b.id, { status: 'Cancelled', note: 'Customer bought a new one', materialAt: 'with_partner' });
    expect(cancelled.body.data).toMatchObject({ status: 'Cancelled', finalNote: 'Cancelled: Customer bought a new one · material with the W&S vendor' });

    // Money still due: Close asks for confirmation instead of refusing.
    const c = await newCase(org, { chargeType: 'paid', customerCharge: 750 });
    await status(support, c.id, { status: 'Awaiting customer' });
    const ask = await status(support, c.id, { status: 'Closed', note: 'Customer will pay later', materialAt: 'with_customer' });
    expect(ask.status).toBe(409);
    expect(ask.body.error.details.customerDue).toBe(75000);
    const ok = await status(support, c.id, { status: 'Closed', note: 'Customer will pay later', materialAt: 'with_customer', confirmDue: true });
    expect(ok.status).toBe(200);
    expect(ok.body.data.history.at(-1).text).toContain('₹750 still due');
    // A delivered product is with the customer unless said otherwise.
    const e = await newCase(org);
    await status(support, e.id, { status: 'Delivered' });
    expect((await status(support, e.id, { status: 'Closed', note: 'Done' })).body.data.materialAt).toBe('with_customer');
  });

  it('records, edits and removes transport entries; vendor legs only for off-site cases', async () => {
    const onsite = await newCase(org, { engineerId: tech.id });
    expect((await api.post(`${V}/warranty/cases/${onsite.id}/transport`).set(support.auth).send({ leg: 'to_partner', date: ymdOffset(0) })).status).toBe(400);
    const off = await newCase(org, { partnerId: vendor.id });
    const added = await api.post(`${V}/warranty/cases/${off.id}/transport`).set(support.auth).send({ leg: 'to_partner', date: ymdOffset(-1), courier: 'DTDC', docket: 'D9' });
    expect(added.status).toBe(201);
    const t = added.body.data.transport[0];
    expect(t).toMatchObject({ leg: 'to_partner', courier: 'DTDC', byName: expect.any(String) });
    const edited = await api.patch(`${V}/warranty/cases/${off.id}/transport/${t.id}`).set(support.auth).send({ leg: 'to_partner', date: ymdOffset(0), mode: 'hand', person: 'Kumar' });
    expect(edited.status).toBe(200);
    expect(edited.body.data.transport[0]).toMatchObject({ id: t.id, mode: 'hand', person: 'Kumar', date: ymdOffset(0), editedByName: expect.any(String) });
    expect(edited.body.data.transport[0].courier).toBeUndefined();
    expect(edited.body.data.history.at(-1).text).toContain('Transport entry edited');
    expect((await api.patch(`${V}/warranty/cases/${off.id}/transport/${t.id}`).set(tech.auth).send({ leg: 'to_partner', date: ymdOffset(0) })).status).toBe(403);
    expect((await api.patch(`${V}/warranty/cases/${onsite.id}/transport/${t.id}`).set(support.auth).send({ leg: 'to_customer', date: ymdOffset(0) })).status).toBe(404);
    const removed = await api.delete(`${V}/warranty/cases/${off.id}/transport/${t.id}`).set(support.auth);
    expect(removed.body.data.transport).toHaveLength(0);
  });

  it('keeps voice notes and photos from the engineer; only editors remove them, and it is logged', async () => {
    // A technician collects the product at the customer's site and opens the case from their ticket.
    const ticket = await newTicket(org, { technicianId: tech.id });
    const up = await photo(tech, 'warranty.photo');
    const v1 = await voice(tech);
    expect(v1.status).toBe(201);
    const created = await api.post(`${V}/warranty/cases`).set(tech.auth).send({ customerId: ticket.customer.id, serviceId: ticket.id, item: 'Door phone', problem: 'No display', photoIds: [up.body.data.id], voiceIds: [v1.body.data.id] });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const seen = (await api.get(`${V}/warranty/cases/${id}`).set(tech.auth)).body.data;
    expect(seen).toMatchObject({ createdBy: { id: tech.id }, can: { creator: true, media: true, removeMedia: false } });
    expect(seen.voices).toHaveLength(1);
    expect(seen.voices[0].mime).toBe('audio/webm');

    const v2 = await voice(tech);
    const more = await api.post(`${V}/warranty/cases/${id}/voice`).set(tech.auth).send({ fileIds: [v2.body.data.id] });
    expect(more.status).toBe(201);
    expect(more.body.data.voices).toHaveLength(2);
    expect(more.body.data.history.at(-1).text).toBe('Added a voice note');
    // Wrong purpose is refused.
    expect((await api.post(`${V}/warranty/cases/${id}/voice`).set(tech.auth).send({ fileIds: [up.body.data.id] })).status).toBe(400);
    // The list shows the first photo as the thumbnail.
    const row = (await api.get(`${V}/warranty/cases`).set(support.auth)).body.data.find((x) => x.id === id);
    expect(row).toMatchObject({ thumb: { id: up.body.data.id }, voiceCount: 2, createdBy: { name: expect.any(String) } });

    expect((await api.delete(`${V}/warranty/cases/${id}/voice/${v1.body.data.id}`).set(tech.auth)).status).toBe(403);
    const gone = await api.delete(`${V}/warranty/cases/${id}/voice/${v1.body.data.id}`).set(support.auth);
    expect(gone.status).toBe(200);
    expect(gone.body.data.voices.map((f) => f.id)).toEqual([v2.body.data.id]);
    expect(gone.body.data.history.at(-1).text).toBe('Removed a voice note');
    expect((await api.delete(`${V}/warranty/cases/${id}/voice/${v1.body.data.id}`).set(support.auth)).status).toBe(404);
    const noPhoto = await api.delete(`${V}/warranty/cases/${id}/photos/${up.body.data.id}`).set(support.auth);
    expect(noPhoto.body.data.photos).toHaveLength(0);
    expect(noPhoto.body.data.history.at(-1).text).toBe('Removed a photo');

    // Each step of a case opened from a ticket also shows on the ticket's timeline.
    const shut = await api.post(`${V}/warranty/cases/${id}/status`).set(support.auth).send({ status: 'Cancelled', note: 'Customer took it back', materialAt: 'with_customer' });
    expect(shut.status).toBe(200);
    const caseNo = shut.body.data.caseNo;
    const steps = (await api.get(`${V}/services/${ticket.id}`).set(org.auth)).body.data.history.map((h) => h.note).filter((n) => n?.startsWith(`W&S #${caseNo}:`));
    expect(steps[0]).toMatch(new RegExp(`^W&S #${caseNo}: (warranty|service) material received · Door phone · 1 photo$`));
    expect(steps.at(-1)).toMatch(new RegExp(`^W&S #${caseNo}: Cancelled · .*Customer took it back`));
  });

  it('lets a technician open a case but keeps cases in their scope', async () => {
    const mine = await newCase(tech, { item: 'Adaptor' });
    expect(mine.createdBy).toBe(tech.id);
    expect((await api.get(`${V}/warranty/cases?tab=all`).set(tech.auth)).body.data.map((x) => x.id)).toContain(mine.id);
    expect((await api.get(`${V}/warranty/cases?tab=all`).set(otherTech.auth)).body.data.map((x) => x.id)).not.toContain(mine.id);
    expect((await api.get(`${V}/warranty/cases/${mine.id}`).set(otherTech.auth)).status).toBe(404);
    expect((await api.post(`${V}/warranty/cases/${mine.id}/notes`).set(tech.auth).send({ text: 'Collected with the box' })).status).toBe(201);
    expect((await api.get(`${V}/warranty/cases/${mine.id}`).set(tech.auth)).body.data.createdBy.name).toBeTruthy();
    // Give to the vendor straight away from the new case dialog.
    const given = await newCase(tech, { partnerId: vendor.id, giveNow: true });
    expect(given).toMatchObject({ status: 'With partner', handling: 'offsite', sentOn: ymdOffset(0), expectedBackOn: ymdOffset(5) });
    expect(given.history.map((h) => h.to)).toEqual(['Received', 'With partner']);
    const earlier = await newCase(org, { partnerId: vendor.id, giveNow: true, sentOn: ymdOffset(-2) });
    expect(earlier).toMatchObject({ receivedOn: ymdOffset(-2), sentOn: ymdOffset(-2), expectedBackOn: ymdOffset(3) });
    expect((await api.post(`${V}/warranty/cases`).set(tech.auth).send({ customerId: cust.id, item: 'X', giveNow: true })).status).toBe(422);
  });

  it('finds cases by vendor name, and edits the type and the customer note', async () => {
    const other = (await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Quasar Brand Care' })).body.data;
    const c = await newCase(org, { partnerId: other.id, item: 'Monitor' });
    const found = (await api.get(`${V}/warranty/cases?tab=all&q=quasar`).set(support.auth)).body.data.map((x) => x.id);
    expect(found).toEqual([c.id]);
    const up = await api.patch(`${V}/warranty/cases/${c.id}`).set(support.auth).send({ kind: 'Repair', customerNote: 'Brand will replace the board in 7 days' });
    expect(up.body.data).toMatchObject({ kind: 'Repair', customerNote: 'Brand will replace the board in 7 days' });
    expect(up.body.data.history.map((h) => h.text)).toContain('Note for the customer: Brand will replace the board in 7 days');
    // The customer picker also matches the area / address.
    expect((await api.get(`${V}/customers/pick?q=mylapore`).set(support.auth)).body.data.map((x) => x.id)).toContain(cust.id);
  });

  it('checks GSTINs and counts the opening balance in what we owe a vendor', async () => {
    expect((await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Bad GST', gstin: '33AABCV1234F1ZA' })).status).toBe(422); // check digit
    expect((await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Bad GST', gstin: '99AABCV1234F1ZV' })).status).toBe(422); // state code
    expect((await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Bad pin', pincode: '12345' })).status).toBe(422);
    const p = await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Southern Service', gstin: '33aabcv1234f1zv', pincode: '600002', city: 'Chennai', openingBalance: 1000, handles: 'Cameras' });
    expect(p.status).toBe(201);
    expect(p.body.data).toMatchObject({ gstin: '33AABCV1234F1ZV', state: 'Tamil Nadu', openingBalance: 100000 });
    expect((await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'Copy', gstin: '33AABCV1234F1ZV' })).status).toBe(409);
    const look = await api.get(`${V}/warranty/gstin/33AABCV1234F1ZV`).set(support.auth);
    expect(look.body.data).toEqual({ gstin: '33AABCV1234F1ZV', state: 'Tamil Nadu', provider: false }); // no provider configured: no made-up name
    expect((await api.get(`${V}/warranty/gstin/33AABCV1234F1ZA`).set(support.auth)).status).toBe(400);
    expect((await api.get(`${V}/warranty/gstin/33AABCV1234F1ZV`).set(otherTech.auth)).status).toBe(200); // technicians add vendors too

    const c = await newCase(org, { partnerId: p.body.data.id, partnerCharge: 400 });
    await status(org, c.id, { status: 'With partner' });
    await api.post(`${V}/warranty/partners/${p.body.data.id}/payments`).set(org.auth).send({ amount: 300, paidOn: ymdOffset(0) });
    const detail = (await api.get(`${V}/warranty/partners/${p.body.data.id}`).set(support.auth)).body.data;
    expect(detail.totals).toMatchObject({ opening: 100000, charges: 40000, paid: 30000, balance: 110000, holding: 1, items: 1 });
    const row = (await api.get(`${V}/warranty/partners`).set(support.auth)).body.data.find((x) => x.id === p.body.data.id);
    expect(row.balance).toBe(110000);
    const edited = await api.patch(`${V}/warranty/partners/${p.body.data.id}`).set(org.auth).send({ openingBalance: 0, state: 'Kerala' });
    expect(edited.body.data).toMatchObject({ openingBalance: 0, state: 'Kerala' });
  });
});

describe('warranty & service: filters, on-site work, transport details, vendor payments from an account', () => {
  let org, support, tech, sales, cust, vendor;
  const status = (who, id, body) => api.post(`${V}/warranty/cases/${id}/status`).set(who.auth).send(body);
  const patchCase = (who, id, body) => api.patch(`${V}/warranty/cases/${id}`).set(who.auth).send(body);
  const leg = (who, id, body) => api.post(`${V}/warranty/cases/${id}/transport`).set(who.auth).send(body);
  const newCase = async (body = {}) => {
    const r = await api.post(`${V}/warranty/cases`).set(support.auth).send({ customerId: cust.id, item: 'Camera', ...body });
    expect(r.status).toBe(201);
    return r.body.data;
  };
  const ids = async (query) => (await api.get(`${V}/warranty/cases?tab=all&${query}`).set(support.auth)).body.data.map((c) => c.id).sort();
  beforeAll(async () => {
    org = await newOrg('WarrantyFlow');
    [support, tech, sales] = await Promise.all([addMember(org, 'support_executive'), addMember(org, 'technician'), addMember(org, 'sales_executive')]);
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Lakshmi Traders', phone: '9444444444', city: 'Madurai' })).body.data;
    vendor = (await api.post(`${V}/warranty/partners`).set(org.auth).send({ name: 'PowerLine UPS', phone: '9555555555', turnaroundDays: 10 })).body.data;
  });

  it('filters by type, engineer, received dates and transport', async () => {
    const a = await newCase({ kind: 'Warranty', engineerId: tech.id, receivedOn: ymdOffset(-3) });
    const b = await newCase({ kind: 'Repair', partnerId: vendor.id, receivedOn: ymdOffset(-10) });
    const c = await newCase({ kind: 'Warranty' });
    expect((await leg(support, b.id, { leg: 'to_partner', date: ymdOffset(-9), courier: 'DTDC' })).status).toBe(201);
    expect(await ids('kind=Repair')).toEqual([b.id]);
    expect(await ids(`engineerId=${tech.id}`)).toEqual([a.id]);
    expect(await ids(`from=${ymdOffset(-5)}&to=${ymdOffset(-1)}`)).toEqual([a.id]);
    expect(await ids(`from=${ymdOffset(-12)}`)).toEqual([a.id, b.id, c.id].sort());
    expect(await ids('leg=to_partner')).toEqual([b.id]);
    expect(await ids('leg=none')).toEqual([a.id, c.id].sort());
    expect((await api.get(`${V}/warranty/cases?leg=sideways`).set(support.auth)).status).toBe(422);
  });

  it('moves an on-site case with the engineer’s work and writes one history line for the handling', async () => {
    const c = await newCase({ kind: 'Repair', engineerId: tech.id, chargeType: 'paid', customerCharge: 600 });
    expect(c).toMatchObject({ handling: 'onsite', workStatus: 'not_started', status: 'Received' });
    const started = await patchCase(support, c.id, { workStatus: 'started' });
    expect(started.status).toBe(200);
    expect(started.body.data).toMatchObject({ status: 'In repair', workStatus: 'started' });
    const texts = started.body.data.history.map((h) => h.text);
    expect(texts).toContainEqual(expect.stringMatching(/^Service · Handled on site · Engineer: .+ · Work started · Paid by customer ₹600$/));
    expect(started.body.data.history.at(-1)).toMatchObject({ from: 'Received', to: 'In repair', text: 'Work started' });
    const done = await patchCase(support, c.id, { workStatus: 'done' });
    expect(done.body.data).toMatchObject({ status: 'Awaiting customer', workStatus: 'done' });
    expect((await api.get(`${V}/warranty/cases?tab=ready`).set(support.auth)).body.data.map((x) => x.id)).toContain(c.id);

    // Work status needs an on-site case with an engineer.
    const undecided = await newCase();
    expect((await patchCase(support, undecided.id, { workStatus: 'started' })).status).toBe(400);
    const noEngineer = await newCase({ handling: 'onsite' });
    expect((await patchCase(support, noEngineer.id, { workStatus: 'done' })).status).toBe(400);
    // Moving the case to In repair marks the work started too.
    const viaStatus = await newCase({ engineerId: tech.id });
    expect((await status(support, viaStatus.id, { status: 'In repair' })).body.data.workStatus).toBe('started');
    // Off site: the summary names the vendor, the docket and where the material is.
    const off = await newCase({ partnerId: vendor.id });
    const saved = await patchCase(support, off.id, { docketNo: 'PL-1', partnerCharge: 450 });
    expect(saved.body.data.history.at(-1).text).toBe('Warranty · Handled off site · W&S vendor: PowerLine UPS · Docket PL-1 · Material not sent · Vendor charges ₹450 · Free for customer');
  });

  it('records transport with vehicle and photo, and moves the case only when asked', async () => {
    const c = await newCase({ partnerId: vendor.id, item: 'Online UPS 2 kVA' });
    const pic = (await api.post(`${V}/files`).set(support.auth).field('purpose', 'warranty.photo').attach('file', PNG, { filename: 'lr.png', contentType: 'image/png' })).body.data;
    const wrong = (await api.post(`${V}/files`).set(support.auth).field('purpose', 'service.photo').attach('file', PNG, { filename: 'x.png', contentType: 'image/png' })).body.data;
    expect((await leg(support, c.id, { leg: 'to_partner', date: ymdOffset(0), photoId: wrong.id })).status).toBe(400);
    const sent = await leg(support, c.id, { leg: 'to_partner', date: ymdOffset(-1), courier: 'VRL Logistics', docket: 'LR 5521', vehicle: 'TN 37 BX 4471', note: '1 box', photoId: pic.id, moveStatus: true });
    expect(sent.status).toBe(201);
    expect(sent.body.data).toMatchObject({ status: 'With partner', sentOn: ymdOffset(-1), docketNo: 'LR 5521' });
    const entry = sent.body.data.transport[0];
    expect(entry).toMatchObject({ mode: 'courier', courier: 'VRL Logistics', vehicle: 'TN 37 BX 4471', note: '1 box', photo: { id: pic.id, url: expect.any(String) } });
    expect(sent.body.data.history.map((h) => h.text)).toContain(`Sent to W&S vendor: VRL Logistics · tracking LR 5521 · vehicle TN 37 BX 4471 · ${ymdOffset(-1)}`);
    // Someone else edits it, keeping the photo; by hand drops the courier details.
    const edited = await api.patch(`${V}/warranty/cases/${c.id}/transport/${entry.id}`).set(org.auth).send({ leg: 'to_partner', date: ymdOffset(-1), mode: 'hand', person: 'Kumar', vehicle: 'KA 01 1', photoId: pic.id });
    expect(edited.status).toBe(200);
    expect(edited.body.data.transport[0]).toMatchObject({ mode: 'hand', person: 'Kumar', photo: { id: pic.id } });
    expect(edited.body.data.transport[0].vehicle).toBeUndefined();
    // Back from the vendor without "also move": the case stays; with it, the case moves.
    const back = await leg(support, c.id, { leg: 'from_partner', date: ymdOffset(0), courier: 'VRL Logistics' });
    expect(back.body.data.status).toBe('With partner');
    const backMoved = await leg(support, c.id, { leg: 'from_partner', date: ymdOffset(0), mode: 'hand', person: 'Driver', moveStatus: true });
    expect(backMoved.body.data).toMatchObject({ status: 'Back from partner', backOn: ymdOffset(0) });
    expect(backMoved.body.data.history.map((h) => h.text)).toContain(`Material returned from W&S vendor: by hand (Driver) · ${ymdOffset(0)}`);
    // A movement the flow does not allow from here leaves the status alone.
    const again = await leg(support, c.id, { leg: 'from_partner', date: ymdOffset(0), moveStatus: true });
    expect(again.body.data.status).toBe('Back from partner');
  });

  it('posts a vendor payment to the chosen account and takes it back when deleted', async () => {
    const bank = (await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Current account', kind: 'bank', bankName: 'State Bank' })).body.data;
    const cash = (await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Counter cash', kind: 'cash' })).body.data;
    const c = await newCase({ partnerId: vendor.id, partnerCharge: 500 });
    const pay = (body) => api.post(`${V}/warranty/partners/${vendor.id}/payments`).set(org.auth).send({ amount: 200, paidOn: ymdOffset(0), caseId: c.id, ...body });
    expect((await pay({ mode: 'Cash', accountId: bank.id })).status).toBe(400);
    expect((await pay({ mode: 'Bank transfer', accountId: cash.id })).status).toBe(400);
    const ok = await pay({ mode: 'Bank transfer', accountId: bank.id, note: 'UTR 88140' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.entryId).toBeTruthy();
    const out = async () => (await api.get(`${V}/billing/accounts`).set(org.auth)).body.data.accounts.find((a) => a.id === bank.id).out;
    expect(await out()).toBe(20000);
    const detail = (await api.get(`${V}/warranty/partners/${vendor.id}`).set(support.auth)).body.data;
    expect(detail.payments[0]).toMatchObject({ amount: 20000, accountId: { name: 'Current account', kind: 'bank' } });
    const caseView = (await api.get(`${V}/warranty/cases/${c.id}`).set(support.auth)).body.data;
    expect(caseView.money.partnerPaid).toBe(20000);
    expect(caseView.history.at(-1).text).toBe('Paid ₹200 to PowerLine UPS from Current account');
    expect((await api.delete(`${V}/warranty/partner-payments/${ok.body.data.id}`).set(org.auth)).status).toBe(204);
    expect(await out()).toBe(0);
  });

  it('lists engineers with availability for the warranty desk, without job details', async () => {
    const today = ymdOffset(0);
    await LeaveRequest.create({ tenantId: org.user.tenantId, userId: tech.id, kind: 'permission', from: today, to: today, fromTime: '00:00', toTime: '23:59', days: 0, reason: 'Bank work', status: 'approved' });
    const r = await api.get(`${V}/warranty/engineers`).set(support.auth);
    expect(r.status).toBe(200);
    const me = r.body.data.find((e) => e.id === tech.id);
    // No one in this company checks in, so having no open job is enough to be free.
    expect(me).toMatchObject({ state: 'free', jobs: 0, leave: null, permission: { from: '00:00', to: '23:59', now: true }, presence: 'not_in' });
    expect(Object.keys(me).sort()).toEqual(['id', 'jobs', 'leave', 'name', 'permission', 'presence', 'role', 'state']);
    expect((await api.get(`${V}/warranty/engineers`).set(sales.auth)).status).toBe(403);
  });
});
