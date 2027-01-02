// A screen often names a record its reader cannot open: another person's lead, another branch's customer, another
// crew's ticket, or a record the role or the plan has no feature for. The server marks it (`open: false`, and
// `ticketOpen: false` on a customer request), so the screen shows the name without a link that only leads to an error.
// Covered here: a WhatsApp chat and its duplicate-lead warning, calls and calling lists, the company's customer
// requests, field visits, and the sender of a mail. A mark must say what the record's own page says: 200 is
// unmarked, anything else is marked.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, newOrg, addMember, setOrgPlan, api } from './helpers.js';
import { factories } from '../src/modules/mail/transport.js';

useTestApp();

const V = '/api/v1';
const day = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 864e5));
let seq = 0;
const phone = () => `98${10000000 + ++seq}`;

let org; // its Super Admin
let avadi, guindy;
// Sales staff A and B, and the Admin staff who runs Avadi. All three belong to Avadi.
let sellerA, sellerB, desk;
// Leads of A, of B and of the Guindy branch; a customer shared by every branch and one of Guindy.
let leadA, leadB, leadG, custX, custG;

const send = async (method, path, who, body, headers = {}) => {
  const res = await api[method](`${V}${path}`).set(who.auth).set(headers).send(body);
  expect(res.status, `${method.toUpperCase()} ${path} ${JSON.stringify(res.body.error || {})}`).toBeLessThan(300);
  return res.body.data;
};
const post = (path, body, who = org, headers) => send('post', path, who, body, headers);
const patch = (path, body, who = org) => send('patch', path, who, body);
const remove = (path) => send('delete', path, org);
const get = (who, path) => send('get', path, who);
const lead = (firstName, extra = {}, headers) => post('/leads', { firstName, phone: phone(), ...extra }, org, headers);
/** A role of the company's own, made the way Roles & features makes it. */
const role = async (name, permissions) => (await post('/roles', { name, permissions, scope: 'own' })).key;

/** The status of the record's own page for this login. */
const page = async (who, kind, id) => (await api.get(`${V}/${kind}s/${id}`).set(who.auth)).status;
/** The mark on a named record says what its page says: 200 means no mark, anything else means marked closed. */
async function agrees(who, kind, record, what) {
  const status = await page(who, kind, record.id);
  expect([200, 402, 403, 404], `${what}: GET /${kind}s/${record.id}`).toContain(status);
  if (status === 200) expect(record.open, `${what}: the ${kind} opens (200) but is marked closed`).toBeUndefined();
  else expect(record.open, `${what}: the ${kind} does not open (${status}) and is not marked`).toBe(false);
}
/** For a record that cannot be opened: either it is not named at all, or it is named and marked. */
const noLink = (record, what) => expect(record == null || record.open === false, `${what}: ${JSON.stringify(record)}`).toBe(true);

/** Runs `fn` with the company on a custom plan of only these features, then puts it back. */
async function onPlan(modules, fn) {
  const { Tenant } = await import('../src/models/index.js');
  const set = (update) => Tenant.updateOne({ _id: org.user.tenantId }, update).setOptions({ crossTenant: true });
  await set({ $set: { plan: 'custom', 'subscription.modules': modules } });
  try {
    await fn();
  } finally {
    await set({ $set: { plan: 'enterprise' }, $unset: { 'subscription.modules': 1 } });
  }
}

beforeAll(async () => {
  org = await newOrg('ClosedContact');
  await setOrgPlan(org, 'enterprise');
  avadi = (await post('/branches', { name: 'Avadi', code: 'AVD' })).id;
  guindy = (await post('/branches', { name: 'Guindy', code: 'GDY' })).id;
  sellerA = await addMember(org, 'sales_executive', { branchId: avadi });
  sellerB = await addMember(org, 'sales_executive', { branchId: avadi });
  desk = await addMember(org, 'branch_admin', { branchId: avadi });
  leadA = await lead('Anitha', { assigneeId: sellerA.id, email: 'anitha@example.com' });
  leadB = await lead('Bharath', { assigneeId: sellerB.id, email: 'bharath@example.com' });
  leadG = await lead('Gopi', { email: 'gopi@example.com' }, { 'X-Branch': guindy });
  custX = await post('/customers', { name: 'Karthik Stores', phone: phone(), email: 'karthik@example.com' });
  custG = await post('/customers', { name: 'Guindy Traders', phone: phone() }, org, { 'X-Branch': guindy });
});

it('is set up as described: each record opens for some logins and not for others', async () => {
  const pages = async (who) => [
    await page(who, 'lead', leadA.id), await page(who, 'lead', leadB.id), await page(who, 'lead', leadG.id),
    await page(who, 'customer', custX.id), await page(who, 'customer', custG.id),
  ];
  expect(await pages(sellerA)).toEqual([200, 404, 404, 200, 200]);
  expect(await pages(desk)).toEqual([200, 200, 404, 200, 404]);
  expect(await pages(org)).toEqual([200, 200, 200, 200, 200]);
});

describe('WhatsApp chat (mark 2)', () => {
  let numberId, chatDesk;
  /** A chat with this number, left unassigned so everyone on the number reads the same one. */
  const chat = async (to) => {
    const t = await post('/whatsapp/threads', { numberId, phone: to });
    await patch(`/whatsapp/threads/${t.id}`, { assigneeId: null });
    return t;
  };
  const link = (threadId, leadId) => patch(`/whatsapp/threads/${threadId}`, { leadId });
  const read = async (who, id) => (await get(who, `/whatsapp/threads/${id}`)).thread;

  beforeAll(async () => {
    numberId = (await post('/whatsapp/numbers', { label: 'Sales' })).id;
    // Works the chats and the leads, but cannot see customers.
    chatDesk = await addMember(org, await role('Chat desk', ['whatsapp.view', 'whatsapp.send', 'leads.view']), { branchId: avadi });
  });

  it('marks the lead and the customer each on their own, as their pages answer', async () => {
    const t = await chat(custX.phone); // a chat with a customer's number is linked to them
    await link(t.id, leadB.id);
    const marks = {};
    for (const [name, who] of Object.entries({ sellerA, sellerB, desk, chatDesk, org })) {
      const th = await read(who, t.id);
      expect(th.lead, name).toMatchObject({ id: leadB.id, leadNo: leadB.leadNo });
      expect(th.customer, name).toMatchObject({ id: custX.id, name: 'Karthik Stores' });
      await agrees(who, 'lead', th.lead, name);
      await agrees(who, 'customer', th.customer, name);
      marks[name] = [th.lead.open, th.customer.open];
    }
    expect(marks).toEqual({ sellerA: [false, undefined], sellerB: [undefined, undefined], desk: [undefined, undefined], chatDesk: [false, false], org: [undefined, undefined] });
    // The chat as returned after a change is marked too.
    const closed = await patch(`/whatsapp/threads/${t.id}`, { status: 'closed' }, sellerA);
    expect(closed.lead).toMatchObject({ id: leadB.id, open: false });
    expect(closed.customer.open).toBeUndefined();
  });

  it('offers no link to another branch’s lead or customer', async () => {
    const t = await chat(custG.phone);
    await link(t.id, leadG.id);
    const held = await read(desk, t.id);
    noLink(held.lead, 'Avadi Admin staff, Guindy lead');
    noLink(held.customer, 'Avadi Admin staff, Guindy customer');
    for (const [name, who] of Object.entries({ org, sellerA })) {
      const th = await read(who, t.id);
      expect(th.lead?.id, name).toBe(leadG.id);
      expect(th.customer?.id, name).toBe(custG.id);
      await agrees(who, 'lead', th.lead, name);
      await agrees(who, 'customer', th.customer, name);
    }
  });

  it('does not let Admin staff put a new lead over another branch’s lead on a chat', async () => {
    const t = await chat(custG.phone);
    await link(t.id, leadG.id);
    const res = await api.post(`${V}/whatsapp/threads/${t.id}/lead`).set(desk.auth).send({ firstName: 'Again' });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect((await read(org, t.id)).lead.id).toBe(leadG.id);
  });

  it('reads a chat with nothing linked, or with a deleted lead and customer, without a link', async () => {
    const bare = await chat(phone());
    for (const who of [sellerA, desk, chatDesk, org]) {
      const th = await read(who, bare.id);
      expect(th.lead).toBeNull();
      expect(th.customer).toBeNull();
    }
    const to = phone();
    const customer = await post('/customers', { name: 'Gone Traders', phone: to });
    const gone = await lead('Gone', { assigneeId: sellerA.id });
    const t = await chat(to);
    await link(t.id, gone.id);
    await remove(`/leads/${gone.id}`);
    await remove(`/customers/${customer.id}`);
    for (const who of [sellerA, chatDesk, org]) {
      const th = await read(who, t.id);
      noLink(th.lead, 'deleted lead');
      noLink(th.customer, 'deleted customer');
    }
  });

  it('says of each lead in the "already exists" warning whether this login can open it', async () => {
    const to = phone();
    const mine = await lead('Mine', { assigneeId: sellerA.id, phone: to });
    const theirs = await lead('Theirs', { assigneeId: sellerB.id, phone: to, allowDuplicate: true });
    const far = await lead('Far', { phone: to, allowDuplicate: true }, { 'X-Branch': guindy });
    const t = await chat(to);
    await link(t.id, null);
    const warned = async (who) => {
      const res = await api.post(`${V}/whatsapp/threads/${t.id}/lead`).set(who.auth).send({ firstName: 'Again' });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      const dups = res.body.error.details.duplicates;
      for (const d of dups) expect(d.open, `${d.firstName}`).toBe((await page(who, 'lead', d.id)) === 200);
      return Object.fromEntries(dups.map((d) => [d.id, d.open]));
    };
    expect(await warned(sellerA)).toEqual({ [mine.id]: true, [theirs.id]: false, [far.id]: false });
    expect(await warned(sellerB)).toEqual({ [mine.id]: false, [theirs.id]: true, [far.id]: false });
    expect(await warned(org)).toEqual({ [mine.id]: true, [theirs.id]: true, [far.id]: true });
    // The Admin staff is not told of the other branch's lead at all.
    expect(await warned(desk)).toEqual({ [mine.id]: true, [theirs.id]: true });
  });

  it('marks the lead on a plan without Leads', async () => {
    const t = await chat(phone());
    await link(t.id, leadA.id);
    await onPlan(['whatsapp'], async () => {
      for (const who of [sellerA, org]) {
        expect((await read(who, t.id)).lead).toMatchObject({ id: leadA.id, open: false });
        expect(await page(who, 'lead', leadA.id)).toBe(402);
      }
    });
    expect((await read(sellerA, t.id)).lead.open).toBeUndefined();
  });
});

describe('calls and calling lists (mark 5)', () => {
  const call = (who, number) => post('/calls', { phone: number, direction: 'incoming', startedAt: new Date(Date.now() - 60_000).toISOString(), durationSec: 120 }, who);
  const calls = async (who) => Object.fromEntries((await get(who, '/calls?status=all&limit=100')).map((c) => [c.id, c]));

  it('marks the lead of a listed call', async () => {
    const gone = await lead('Left', { assigneeId: sellerA.id });
    const mine = await call(sellerA, leadA.phone);
    const theirs = await call(sellerA, leadB.phone);
    const far = await call(sellerA, leadG.phone);
    const deleted = await call(sellerA, gone.phone);
    const unknown = await call(sellerA, phone());
    const bOwn = await call(sellerB, leadB.phone);
    await remove(`/leads/${gone.id}`);

    const a = await calls(sellerA);
    expect(a[mine.id].leadId).toMatchObject({ id: leadA.id });
    expect(a[mine.id].leadId.open).toBeUndefined();
    expect(a[theirs.id].leadId).toMatchObject({ id: leadB.id, open: false });
    expect(a[far.id].leadId).toMatchObject({ id: leadG.id, open: false });
    expect(a[unknown.id].leadId ?? null).toBeNull();
    noLink(a[deleted.id].leadId, 'deleted lead');
    expect((await calls(sellerB))[bOwn.id].leadId.open).toBeUndefined();

    const d = await calls(desk);
    expect(d[theirs.id].leadId.open).toBeUndefined(); // a lead of their own branch
    noLink(d[far.id].leadId, 'Avadi Admin staff, Guindy lead');

    for (const [name, who] of Object.entries({ sellerA, sellerB, desk, org })) {
      for (const c of Object.values(await calls(who))) if (c.leadId) await agrees(who, 'lead', c.leadId, `${name}, call ${c.phone}`);
    }
  });

  it('marks the lead "Add to leads" links a call to, when the number already has one', async () => {
    const [p1, p2, p3] = [phone(), phone(), phone()];
    const [c1, c2, c3] = [await call(sellerA, p1), await call(sellerA, p2), await call(sellerA, p3)];
    for (const c of [c1, c2, c3]) expect(c.status).toBe('pending');
    const theirs = await lead('Later theirs', { assigneeId: sellerB.id, phone: p1 });
    const own = await lead('Later mine', { assigneeId: sellerA.id, phone: p2 });
    const add = (c) => post(`/calls/${c.id}/accept`, { firstName: 'Caller' }, sellerA);

    const r1 = await add(c1);
    expect(r1).toMatchObject({ status: 'existing', lead: { id: theirs.id, leadNo: theirs.leadNo, open: false } });
    const r2 = await add(c2);
    expect(r2).toMatchObject({ status: 'existing', lead: { id: own.id } });
    expect(r2.lead.open).toBeUndefined();
    const r3 = await add(c3);
    expect(r3.status).toBe('accepted');
    expect(r3.lead.open).toBeUndefined();
    for (const r of [r1, r2, r3]) await agrees(sellerA, 'lead', r.lead, r.status);

    const a = await calls(sellerA);
    expect(a[c1.id].leadId.open).toBe(false);
    expect(a[c2.id].leadId.open).toBeUndefined();
    expect(a[c3.id].leadId.open).toBeUndefined();
  });

  it('marks the leads of a calling list that a reader cannot open', async () => {
    const gone = await lead('Struck off', { assigneeId: sellerA.id });
    const list = await post('/lead-lists', { name: 'Follow-ups', assigneeId: sellerA.id, leadIds: [leadA.id, leadB.id, leadG.id, gone.id] });
    await remove(`/leads/${gone.id}`);
    const items = async (who) => Object.fromEntries((await get(who, `/lead-lists/${list.id}`)).items.map((i) => [i.leadId, i.lead]));

    const a = await items(sellerA);
    expect(a[leadA.id].open).toBeUndefined();
    expect(a[leadB.id]).toMatchObject({ open: false, phone: leadB.phone }); // the list still gives the number to call
    expect(a[leadG.id].open).toBe(false);
    expect(a[gone.id]).toBeNull();
    const d = await items(desk);
    expect(d[leadB.id].open).toBeUndefined();
    noLink(d[leadG.id], 'Avadi Admin staff, Guindy lead');
    for (const [name, who] of Object.entries({ sellerA, desk, org })) {
      for (const l of Object.values(await items(who))) if (l) await agrees(who, 'lead', l, name);
    }
  });
});

describe('customer requests, the company side (mark 6)', () => {
  let tech1, tech2, mine, far, deleted;
  const requests = async (who) => Object.fromEntries((await get(who, '/customer-requests?limit=100')).items.map((r) => [r.number, r]));

  beforeAll(async () => {
    tech1 = await addMember(org, 'technician', { branchId: avadi });
    tech2 = await addMember(org, 'technician', { branchId: avadi });
    const ticket = (name, headers) => post('/services', { customer: { name, phone: phone() }, issueType: 'Repair' }, org, headers);
    mine = await ticket('Crew one');
    far = await ticket('Guindy walk-in', { 'X-Branch': guindy });
    deleted = await ticket('Raised by mistake');
    await post(`/services/${mine.id}/assign`, { technicianId: tech1.id });
    await remove(`/services/${deleted.id}`);
    // The requests are written straight to the database: only what the company's list reads matters here.
    const { ServiceRequest } = await import('../src/modules/mypages/model.js');
    const someId = () => new mongoose.Types.ObjectId();
    const ask = (number, serviceId) => ServiceRequest.create({
      tenantId: org.user.tenantId, number, customerId: someId(), unitId: someId(), serial: number, name: 'Camera',
      kind: 'repair', problem: 'No picture', method: 'visit', state: serviceId ? 'in_service' : 'open', serviceId,
    });
    await ask('SR-1', mine.id); // a ticket of tech1
    await ask('SR-2', far.id); // a Guindy ticket
    await ask('SR-3', deleted.id);
    await ask('SR-4', String(someId())); // a ticket that is not there at all
    await ask('SR-5', null); // no ticket yet
  });

  it('marks a ticket the reader cannot open, and still names it', async () => {
    const closed = {};
    for (const [name, who] of Object.entries({ org, desk, tech1, tech2 })) {
      const rows = await requests(who);
      expect(Object.keys(rows).sort(), name).toEqual(['SR-1', 'SR-2', 'SR-3', 'SR-4', 'SR-5']);
      for (const r of Object.values(rows)) {
        if (!r.serviceId) expect(r.ticketOpen, `${name} ${r.number}`).toBeUndefined();
        else await agrees(who, 'service', { id: r.serviceId, open: r.ticketOpen }, `${name} ${r.number}`);
      }
      // The number and state stay on the card.
      expect(rows['SR-1'].ticket, name).toMatchObject({ number: mine.ticketNo });
      expect(rows['SR-2'].ticket, name).toMatchObject({ number: far.ticketNo });
      expect(rows['SR-5'], name).toMatchObject({ serviceId: null, ticket: null });
      closed[name] = Object.values(rows).filter((r) => r.ticketOpen === false).map((r) => r.number).sort();
    }
    expect(closed).toEqual({ org: ['SR-3', 'SR-4'], desk: ['SR-2', 'SR-3', 'SR-4'], tech1: ['SR-2', 'SR-3', 'SR-4'], tech2: ['SR-1', 'SR-2', 'SR-3', 'SR-4'] });
  });

  it('marks the ticket on a plan without the service desk', async () => {
    await onPlan(['leads', 'billing'], async () => {
      expect((await requests(org))['SR-1'].ticketOpen).toBe(false);
      expect(await page(org, 'service', mine.id)).toBe(402);
    });
    expect((await requests(org))['SR-1'].ticketOpen).toBeUndefined();
  });
});

describe('field visits (mark 9)', () => {
  let fieldOnly;
  const targets = (view) => [...view.plans, ...view.overdue, ...view.visits, ...(view.open ? [view.open] : [])].map((x) => x.target);
  const closedNames = (list) => [...new Set(list.filter((t) => t.open === false).map((t) => t.name))].sort();

  beforeAll(async () => {
    fieldOnly = await addMember(org, await role('Field only', ['field.use']), { branchId: avadi });
    const dropped = await lead('Dropped', { assigneeId: sellerA.id });
    const plan = (who, kind, record) => post('/field/plans', { userId: who.id, date: day(), target: { kind, id: record.id } });
    // One left over from yesterday.
    const late = await plan(sellerA, 'lead', leadB);
    const { FieldPlan } = await import('../src/modules/field/model.js');
    await FieldPlan.updateOne({ tenantId: org.user.tenantId, _id: late.id }, { $set: { date: day(-1) } });
    // Today's: a manager may send someone to a lead they do not own.
    const mine = await plan(sellerA, 'lead', leadA);
    const theirs = await plan(sellerA, 'lead', leadB);
    await plan(sellerA, 'lead', leadG);
    await plan(sellerA, 'lead', dropped);
    await plan(sellerA, 'customer', custX);
    await plan(sellerA, 'customer', custG);
    await plan(fieldOnly, 'customer', custX);
    await plan(fieldOnly, 'lead', leadB);
    await remove(`/leads/${dropped.id}`);
    // A visit done at their own lead, then one still open at the other person's.
    const here = { lat: 13.1, lng: 80.1 };
    await post('/field/day/start', here, sellerA);
    const done = await post('/field/visits', { ...here, planId: mine.id }, sellerA);
    await post(`/field/visits/${done.id}/checkout`, { ...here, outcome: 'Interested' }, sellerA);
    await post('/field/visits', { ...here, planId: theirs.id }, sellerA);
  });

  it('marks the targets of the day’s plans, overdue plans, visits and the open visit', async () => {
    const closed = {};
    const readers = { sellerA: [sellerA, ''], desk: [desk, `?userId=${sellerA.id}`], org: [org, `?userId=${sellerA.id}`] };
    for (const [name, [who, query]] of Object.entries(readers)) {
      const view = await get(who, `/field/day${query}`);
      expect([view.plans.length, view.overdue.length, view.visits.length, Boolean(view.open)], name).toEqual([6, 1, 2, true]);
      for (const t of targets(view)) await agrees(who, t.kind, t, `${name}, ${t.name}`);
      closed[name] = closedNames(targets(view));
    }
    expect(closed).toEqual({ sellerA: ['Bharath', 'Dropped', 'Gopi'], desk: ['Dropped', 'Gopi', 'Guindy Traders'], org: ['Dropped'] });

    const own = await get(sellerA, '/field/day');
    expect(own.open.target).toMatchObject({ name: 'Bharath', open: false });
    expect(own.overdue[0].target).toMatchObject({ name: 'Bharath', open: false });
    expect(own.visits.map((v) => [v.target.name, v.target.open])).toEqual([['Anitha', undefined], ['Bharath', false]]);
  });

  it('marks the dashboard’s plan lines and latest visits', async () => {
    for (const [name, who] of Object.entries({ sellerA, desk, org })) {
      const b = await get(who, '/field/dashboard');
      expect(b.latest.length, name).toBe(2);
      for (const t of [...b.plans.items, ...b.latest].map((x) => x.target)) await agrees(who, t.kind, t, `${name}, ${t.label}`);
    }
    const own = await get(sellerA, '/field/dashboard');
    // The one left over from yesterday first, so Bharath is there twice.
    expect(own.plans.items.filter((p) => p.target.open === false).map((p) => p.target.name).sort()).toEqual(['Bharath', 'Bharath', 'Dropped', 'Gopi']);
    expect(own.latest.map((v) => v.target.open)).toEqual([false, undefined]); // newest first
  });

  it('marks the targets in the plans list', async () => {
    const closed = {};
    for (const [name, who] of Object.entries({ sellerA, desk, org })) {
      const plans = await get(who, '/field/plans');
      for (const p of plans) await agrees(who, p.target.kind, p.target, `${name}, ${p.target.name}`);
      closed[name] = closedNames(plans.map((p) => p.target));
    }
    expect(closed).toEqual({ sellerA: ['Bharath', 'Dropped', 'Gopi'], desk: ['Dropped', 'Gopi', 'Guindy Traders'], org: ['Dropped'] });
  });

  it('marks customers and leads alike for a role that may see neither', async () => {
    const view = await get(fieldOnly, '/field/day');
    expect(view.plans.map((p) => [p.target.name, p.target.open]).sort()).toEqual([['Bharath', false], ['Karthik Stores', false]]);
    expect(await page(fieldOnly, 'customer', custX.id)).toBe(403);
    expect(await page(fieldOnly, 'lead', leadB.id)).toBe(403);
    const b = await get(fieldOnly, '/field/dashboard');
    expect(b.plans.items.map((p) => p.target.open)).toEqual([false, false]);
    expect((await get(fieldOnly, '/field/plans')).map((p) => p.target.open)).toEqual([false, false]);
  });

  it('answers for someone with no plans and no day', async () => {
    const view = await get(sellerB, '/field/day');
    expect(view).toMatchObject({ plans: [], overdue: [], visits: [], open: null });
    const b = await get(sellerB, '/field/dashboard');
    expect(b.plans.items).toEqual([]);
    expect(b.latest).toEqual([]);
    expect(await get(sellerB, '/field/plans')).toEqual([]);
  });

  it('marks the leads, not the customers, on a plan without Leads', async () => {
    await onPlan(['field'], async () => {
      const view = await get(sellerA, '/field/day');
      expect(targets(view).some((t) => t.kind === 'customer')).toBe(true);
      for (const t of targets(view)) {
        await agrees(sellerA, t.kind, t, `field-only plan, ${t.name}`);
        expect(t.open, t.name).toBe(t.kind === 'lead' ? false : undefined);
      }
      expect(await page(sellerA, 'lead', leadA.id)).toBe(402);
    });
  });
});

describe('the sender of a mail (mark 13)', () => {
  const original = { ...factories };
  // The last one is a message with no From line at all.
  const from = ['anitha@example.com', 'bharath@example.com', 'gopi@example.com', 'karthik@example.com', 'nobody@example.com', 'struck@example.com', ''];
  const mails = from.map((a) => `${a ? `From: Someone <${a}>\r\n` : ''}To: me@example.com\r\nSubject: Hello\r\nContent-Type: text/plain\r\n\r\nPlease call me.\r\n`);
  /** The part of the IMAP client that opening one message uses; every mailbox holds the same messages. */
  class Inbox {
    async connect() {}
    async logout() {}
    async list() { return [{ path: 'INBOX', name: 'INBOX' }]; }
    async mailboxOpen(path) { return { path, exists: mails.length }; }
    async fetchOne(uid) {
      const raw = mails[Number(uid) - 1];
      return raw ? { uid: Number(uid), size: raw.length, flags: new Set(), source: Buffer.from(raw) } : false;
    }
    async messageFlagsAdd() {}
  }
  const open = (who, sender) => get(who, `/mail/messages/${from.indexOf(sender) + 1}`);

  beforeAll(async () => {
    factories.smtp = async () => ({ verify: async () => true });
    factories.imap = async () => new Inbox();
    const server = { host: 'mail.example.com', port: 993, security: 'ssl' };
    for (const who of [sellerA, sellerB, desk, org]) {
      const box = await send('put', '/mail/me', who, { email: who.email, password: 'app-pass', smtp: server, imap: server });
      expect(box.canReadInbox).toBe(true);
    }
  });
  afterAll(() => Object.assign(factories, original));

  it('marks a sender who is a lead the reader cannot open', async () => {
    for (const [name, who] of Object.entries({ sellerA, sellerB, desk, org })) {
      for (const sender of from.slice(0, 3)) {
        const m = await open(who, sender);
        if (m.lead) await agrees(who, 'lead', m.lead, `${name}, ${sender}`);
      }
    }
    expect((await open(sellerA, 'bharath@example.com')).lead).toMatchObject({ id: leadB.id, leadNo: leadB.leadNo, open: false });
    expect((await open(sellerB, 'bharath@example.com')).lead.open).toBeUndefined();
    const own = (await open(sellerA, 'anitha@example.com')).lead;
    expect(own).toMatchObject({ id: leadA.id });
    expect(own.open).toBeUndefined();
    expect((await open(sellerB, 'anitha@example.com')).lead.open).toBe(false);
    expect((await open(sellerA, 'gopi@example.com')).lead).toMatchObject({ id: leadG.id, open: false });
    noLink((await open(desk, 'gopi@example.com')).lead, 'Avadi Admin staff, Guindy lead');
    expect((await open(org, 'gopi@example.com')).lead.open).toBeUndefined();
  });

  it('answers for a sender who is a customer, nobody, or a deleted lead', async () => {
    const gone = await lead('Struck', { assigneeId: sellerA.id, email: 'struck@example.com' });
    await remove(`/leads/${gone.id}`);
    for (const [name, who] of Object.entries({ sellerA, desk, org })) {
      const known = await open(who, 'karthik@example.com');
      expect(known.lead, name).toBeNull();
      expect(known.customer, name).toMatchObject({ id: custX.id });
      await agrees(who, 'customer', known.customer, name);
      expect(await open(who, 'nobody@example.com'), name).toMatchObject({ lead: null, customer: null });
      noLink((await open(who, 'struck@example.com')).lead, `${name}, deleted lead`);
      const blank = await open(who, ''); // no sender to look up
      expect([blank.lead ?? null, blank.customer ?? null], name).toEqual([null, null]);
    }
  });

  it('marks the lead on a plan without Leads', async () => {
    await onPlan(['whatsapp'], async () => {
      expect((await open(sellerA, 'anitha@example.com')).lead).toMatchObject({ id: leadA.id, open: false });
      expect(await page(sellerA, 'lead', leadA.id)).toBe(402);
    });
  });
});
