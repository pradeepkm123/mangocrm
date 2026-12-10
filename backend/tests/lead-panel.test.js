import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

/**
 * The lead panel (quick view) reads a lead's WhatsApp chats, field visits and billing documents,
 * and can make the lead's customer for a quotation. Every read keeps the caller's own visibility.
 */

const OFFICE = { lat: 13.0604, lng: 80.2496, accuracy: 12 };
const ymd = (days = 0) => new Date(Date.now() + days * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function enterpriseOrg(name) {
  const org = await newOrg(name);
  const { Tenant } = await import('../src/models/index.js');
  await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'enterprise' } }).setOptions({ crossTenant: true }); // more than 5 users
  return org;
}
const newLead = async (org, body) => {
  const r = await api.post('/api/v1/leads').set(org.auth).send({ allowDuplicate: true, ...body });
  expect(r.status).toBe(201);
  return r.body.data;
};

describe('lead panel: WhatsApp chats of a lead', () => {
  let org, sales, sales2, support, tech, numberId, lead;
  beforeAll(async () => {
    org = await enterpriseOrg('LpWa');
    [sales, sales2, support, tech] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'support_executive'), addMember(org, 'technician')]);
    const n = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Sales', phoneNumberId: '109876543219001', wabaId: '200000000009001' });
    expect(n.status).toBe(201);
    numberId = n.body.data.id;
    lead = await newLead(org, { firstName: 'Ravi', phone: '9876500001', assigneeId: sales.id, stage: 'Quotation' });
  });

  it('starts a chat from the lead, linked to it; finds it by lead or by number within the chat visibility', async () => {
    const q = `/api/v1/whatsapp/threads?tab=all&leadId=${lead.id}&phone=9876500001`;
    expect((await api.get(q).set(sales.auth)).body.data).toHaveLength(0);

    const t = await api.post('/api/v1/whatsapp/threads').set(sales.auth).send({ numberId, phone: '+91 98765 00001', leadId: lead.id });
    expect(t.status).toBe(201);
    expect(t.body.data).toMatchObject({ lead: { id: lead.id }, phone: '919876500001', assignee: { id: sales.id } });

    // By lead alone, by number alone (any formatting), and both together.
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${lead.id}`).set(sales.auth)).body.data.map((x) => x.id)).toEqual([t.body.data.id]);
    expect((await api.get('/api/v1/whatsapp/threads?tab=all&phone=098765-00001').set(sales.auth)).body.data).toHaveLength(1);
    expect((await api.get(q).set(sales.auth)).body.data).toHaveLength(1);
    // Another lead's filter does not match it; nor does an unusable phone.
    const other = await newLead(org, { firstName: 'Anu', phone: '9876500002', assigneeId: sales2.id });
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${other.id}`).set(org.auth)).body.data).toHaveLength(0);
    expect((await api.get('/api/v1/whatsapp/threads?tab=all&phone=abc').set(org.auth)).body.data).toHaveLength(0);

    // A chat on the lead's number that is not linked to it is still found by the number.
    const n2 = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Support', phoneNumberId: '109876543219002', wabaId: '200000000009001' });
    const t2 = await api.post('/api/v1/whatsapp/threads').set(org.auth).send({ numberId: n2.body.data.id, phone: '9876500001' });
    const { WaThread } = await import('../src/modules/whatsapp/model.js');
    await WaThread.updateOne({ tenantId: org.user.tenantId, _id: t2.body.data.id }, { $set: { leadId: null, assigneeId: sales.id } });
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${lead.id}`).set(sales.auth)).body.data).toHaveLength(1);
    expect((await api.get(q).set(sales.auth)).body.data).toHaveLength(2);

    // Chat visibility still applies: a colleague who only sees their own and new chats gets nothing.
    expect((await api.get(q).set(sales2.auth)).body.data).toHaveLength(0);
    expect((await api.get(q).set(org.auth)).body.data).toHaveLength(2);
  });

  it('links a new chat on another number of the lead (e.g. its WhatsApp number) and notes it in the chat', async () => {
    const t = await api.post('/api/v1/whatsapp/threads').set(sales.auth).send({ numberId, phone: '9876500099', leadId: lead.id });
    expect(t.status).toBe(201);
    expect(t.body.data.lead.id).toBe(lead.id);
    const page = await api.get(`/api/v1/whatsapp/threads/${t.body.data.id}`).set(sales.auth);
    expect(page.body.data.messages.at(-1)).toMatchObject({ direction: 'note', type: 'system' });
    expect(page.body.data.messages.at(-1).body).toMatch(/linked lead #\d+/);
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${lead.id}`).set(sales.auth)).body.data.map((x) => x.id)).toContain(t.body.data.id);
  });

  it('keeps an existing link, and refuses leads the person cannot see or link', async () => {
    const mine = await newLead(org, { firstName: 'Mala', phone: '9876500003', assigneeId: sales2.id });
    // sales cannot see sales2's lead (own scope): starting a chat linked to it is a 404.
    expect((await api.post('/api/v1/whatsapp/threads').set(sales.auth).send({ numberId, phone: '9876500003', leadId: mine.id })).status).toBe(404);
    // Support staff can send WhatsApp but cannot view leads, so they cannot link one.
    expect((await api.post('/api/v1/whatsapp/threads').set(support.auth).send({ numberId, phone: '9876500003', leadId: mine.id })).status).toBe(403);
    // No WhatsApp permission at all.
    expect((await api.get(`/api/v1/whatsapp/threads?leadId=${mine.id}`).set(tech.auth)).status).toBe(403);
    // A chat already linked to one lead stays linked when it is started from another lead.
    const first = await api.post('/api/v1/whatsapp/threads').set(org.auth).send({ numberId, phone: '9876500003', leadId: mine.id });
    expect(first.body.data.lead.id).toBe(mine.id);
    const dupe = await newLead(org, { firstName: 'Mala (2)', phone: '9876500003' });
    const again = await api.post('/api/v1/whatsapp/threads').set(org.auth).send({ numberId, phone: '9876500003', leadId: dupe.id });
    expect(again.status).toBe(201);
    expect(again.body.data).toMatchObject({ id: first.body.data.id, lead: { id: mine.id } });
  });

  it('isolates tenants', async () => {
    const other = await enterpriseOrg('LpWaOther');
    const n = await api.post('/api/v1/whatsapp/numbers').set(other.auth).send({ label: 'Other', phoneNumberId: '109876543219003', wabaId: '200000000009003' });
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${lead.id}&phone=9876500001`).set(other.auth)).body.data).toHaveLength(0);
    expect((await api.post('/api/v1/whatsapp/threads').set(other.auth).send({ numberId: n.body.data.id, phone: '9876500001', leadId: lead.id })).status).toBe(404);
    // The other organisation's own chat with the same phone is not linked to our lead.
    const own = await api.post('/api/v1/whatsapp/threads').set(other.auth).send({ numberId: n.body.data.id, phone: '9876500001' });
    expect(own.body.data.lead).toBeNull();
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&leadId=${lead.id}`).set(org.auth)).body.data.some((t) => t.id === own.body.data.id)).toBe(false);
  });
});

describe('lead panel: the lead’s customer and its quotations', () => {
  let org, sales, sales2, support, tech;
  beforeAll(async () => {
    org = await enterpriseOrg('LpBill');
    [sales, sales2, support, tech] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'support_executive'), addMember(org, 'technician')]);
  });

  it('creates the customer from an open lead without changing its stage, once', async () => {
    const lead = await newLead(org, { title: 'Dr.', firstName: 'Kumar', lastName: 'S', company: 'Kumar Clinic', phone: '9876522221', email: 'kumar@example.com', location: 'Adyar', assigneeId: sales.id, stage: 'Quotation' });
    const r = await api.post(`/api/v1/leads/${lead.id}/customer`).set(sales.auth);
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ name: 'Dr. Kumar S', company: 'Kumar Clinic', phone: '9876522221', email: 'kumar@example.com', address: 'Adyar' });
    const after = (await api.get(`/api/v1/leads/${lead.id}`).set(sales.auth)).body.data;
    expect(after).toMatchObject({ stage: 'Quotation', customerId: { id: r.body.data.id } });
    expect(after.convertedAt).toBeUndefined();
    // Asking again returns the linked customer.
    const again = await api.post(`/api/v1/leads/${lead.id}/customer`).set(sales.auth);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(r.body.data.id);
    // Converting later uses that customer instead of making another one.
    const conv = await api.post(`/api/v1/leads/${lead.id}/convert`).set(sales.auth).send({});
    expect(conv.status).toBe(200);
    expect(conv.body.data.customer.id).toBe(r.body.data.id);
    const list = await api.get('/api/v1/customers?q=Kumar').set(org.auth);
    expect(list.body.data).toHaveLength(1);
  });

  it('links an existing customer with the same phone or email', async () => {
    const existing = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Green Leaf Hospital', phone: '9876533331' })).body.data;
    const lead = await newLead(org, { firstName: 'Green Leaf', phone: '9876533331', assigneeId: sales.id });
    const r = await api.post(`/api/v1/leads/${lead.id}/customer`).set(sales.auth);
    expect(r.status).toBe(200);
    expect(r.body.data.id).toBe(existing.id);
    expect((await api.get(`/api/v1/leads/${lead.id}`).set(org.auth)).body.data.customerId.id).toBe(existing.id);
  });

  it('needs leads.edit and customers.create, keeps the lead scope and the tenant', async () => {
    const lead = await newLead(org, { firstName: 'Scoped', phone: '9876544441', assigneeId: sales.id });
    expect((await api.post(`/api/v1/leads/${lead.id}/customer`).set(sales2.auth)).status).toBe(404); // not their lead
    expect((await api.post(`/api/v1/leads/${lead.id}/customer`).set(support.auth)).status).toBe(403); // no leads.edit
    expect((await api.post(`/api/v1/leads/${lead.id}/customer`).set(tech.auth)).status).toBe(403);
    const other = await enterpriseOrg('LpBillOther');
    expect((await api.post(`/api/v1/leads/${lead.id}/customer`).set(other.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/leads/${lead.id}`).set(org.auth)).body.data.customerId).toBeFalsy();
  });

  it('lists the billing documents of a lead; lead links must belong to the organization', async () => {
    const lead = await newLead(org, { firstName: 'Quote', phone: '9876555551', assigneeId: sales.id, stage: 'Quotation' });
    const cust = (await api.post(`/api/v1/leads/${lead.id}/customer`).set(sales.auth)).body.data;
    const item = { name: 'Camera', qty: 2, unitPrice: 1500, gstRate: 18 };
    const q = await api.post('/api/v1/billing/docs').set(sales.auth).send({ type: 'quotation', customerId: cust.id, leadId: lead.id, items: [item] });
    expect(q.status).toBe(201);
    expect(q.body.data.leadId).toBe(lead.id);
    await api.post('/api/v1/billing/docs').set(sales.auth).send({ type: 'quotation', customerId: cust.id, items: [item] }); // not linked
    const docs = await api.get(`/api/v1/billing/docs?leadId=${lead.id}`).set(sales.auth);
    expect(docs.body.data.map((d) => d.id)).toEqual([q.body.data.id]);
    expect((await api.get(`/api/v1/billing/docs?leadId=${lead.id}`).set(tech.auth)).status).toBe(403); // no billing.view

    // Another organisation can neither link our lead nor list its documents.
    const other = await enterpriseOrg('LpBillIso');
    const oc = (await api.post('/api/v1/customers').set(other.auth).send({ name: 'Other Co' })).body.data;
    const bad = await api.post('/api/v1/billing/docs').set(other.auth).send({ type: 'quotation', customerId: oc.id, leadId: lead.id, items: [item] });
    expect(bad.status).toBe(400);
    expect((await api.get(`/api/v1/billing/docs?leadId=${lead.id}`).set(other.auth)).body.data).toHaveLength(0);

    // An archived lead keeps its documents: a quotation still converts and the copy keeps the link.
    expect((await api.delete(`/api/v1/leads/${lead.id}`).set(org.auth)).status).toBe(204);
    const pf = await api.post(`/api/v1/billing/docs/${q.body.data.id}/convert`).set(org.auth).send({ to: 'proforma' });
    expect(pf.status).toBe(201);
    expect(pf.body.data.leadId).toBe(lead.id);
  });
});

describe('lead panel: field visits at a lead', () => {
  let org, manager, sales, sales2, staff, lead;
  beforeAll(async () => {
    org = await enterpriseOrg('LpField');
    [manager, sales, sales2, staff] = await Promise.all([addMember(org, 'sales_manager'), addMember(org, 'sales_executive'), addMember(org, 'sales_executive'), addMember(org, 'staff')]);
    lead = await newLead(org, { firstName: 'Site', company: 'Velachery Gym', phone: '9876566661', location: 'Velachery', assigneeId: sales.id });
  });

  it('lists planned and done visits, newest first, for people in the caller’s field scope', async () => {
    const plan = await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: sales.id, date: ymd(1), target: { kind: 'lead', id: lead.id }, note: 'Show the demo kit' });
    expect(plan.status).toBe(201);
    expect((await api.post('/api/v1/field/day/start').set(sales.auth).send(OFFICE)).status).toBe(201);
    const ci = await api.post('/api/v1/field/visits').set(sales.auth).send({ ...OFFICE, target: { kind: 'lead', id: lead.id }, purpose: 'Sales visit' });
    expect(ci.status).toBe(201);
    expect((await api.post(`/api/v1/field/visits/${ci.body.data.id}/checkout`).set(sales.auth).send({ ...OFFICE, outcome: 'Interested', notes: 'Measured the site' })).status).toBe(200);

    const m = await api.get(`/api/v1/field/for/lead/${lead.id}`).set(manager.auth);
    expect(m.status).toBe(200);
    expect(m.body.data.plans).toHaveLength(1);
    expect(m.body.data.plans[0]).toMatchObject({ id: plan.body.data.id, status: 'planned', date: ymd(1), note: 'Show the demo kit', user: { id: sales.id } });
    expect(m.body.data.visits).toHaveLength(1);
    expect(m.body.data.visits[0]).toMatchObject({ outcome: 'Interested', notes: 'Measured the site', open: false, user: { id: sales.id }, target: { kind: 'lead', id: lead.id } });
    // The field person sees their own.
    const own = await api.get(`/api/v1/field/for/lead/${lead.id}`).set(sales.auth);
    expect(own.body.data.visits).toHaveLength(1);
    expect(own.body.data.plans).toHaveLength(1);
  });

  it('refuses leads outside the lead scope, people without field access, and other organisations', async () => {
    expect((await api.get(`/api/v1/field/for/lead/${lead.id}`).set(sales2.auth)).status).toBe(404); // not their lead
    expect((await api.get(`/api/v1/field/for/lead/${lead.id}`).set(staff.auth)).status).toBe(403); // no field permission
    expect((await api.get('/api/v1/field/for/project/abc').set(manager.auth)).status).toBeGreaterThanOrEqual(400);
    const other = await enterpriseOrg('LpFieldOther');
    expect((await api.get(`/api/v1/field/for/lead/${lead.id}`).set(other.auth)).status).toBe(404);
    // Someone who sees the lead but not the field person's work gets an empty list.
    const shared = await newLead(org, { firstName: 'Shared', phone: '9876566662', assigneeId: sales2.id });
    await api.post('/api/v1/field/plans').set(manager.auth).send({ userId: sales.id, date: ymd(1), target: { kind: 'lead', id: shared.id } });
    const theirs = await api.get(`/api/v1/field/for/lead/${shared.id}`).set(sales2.auth);
    expect(theirs.status).toBe(200);
    expect(theirs.body.data.plans).toHaveLength(0);
  });
});

describe('lead site location', () => {
  it('is pinned on a site visit, noted, kept to the caller scope, and can be removed', async () => {
    const org = await newOrg('SitePin');
    const sales = await addMember(org, 'sales_executive');
    const other = await addMember(org, 'sales_executive');
    const mine = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Pinned', phone: '9811100001', assigneeId: sales.id })).body.data;
    const pin = await api.put(`/api/v1/leads/${mine.id}/site`).set(sales.auth).send({ lat: 13.0418, lng: 80.2341, accuracy: 18 });
    expect(pin.status).toBe(200);
    expect(pin.body.data.siteLocation).toMatchObject({ lat: 13.0418, lng: 80.2341, accuracy: 18, source: 'manual' });
    const lead = (await api.get(`/api/v1/leads/${mine.id}`).set(sales.auth)).body.data;
    expect(lead.siteLocation).toMatchObject({ lat: 13.0418, lng: 80.2341, byName: expect.any(String) });
    expect(lead.notes.at(-1).text).toMatch(/^Site location pinned \(13\.04180, 80\.23410, ±18 m\)$/);
    // Out of range, and someone else's lead.
    expect((await api.put(`/api/v1/leads/${mine.id}/site`).set(sales.auth).send({ lat: 123, lng: 80 })).status).toBe(422);
    expect((await api.put(`/api/v1/leads/${mine.id}/site`).set(other.auth).send({ lat: 13, lng: 80 })).status).toBe(404);
    expect((await api.delete(`/api/v1/leads/${mine.id}/site`).set(sales.auth)).status).toBe(200);
    expect((await api.get(`/api/v1/leads/${mine.id}`).set(sales.auth)).body.data.siteLocation).toBeFalsy();
  });
});
