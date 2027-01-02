// A screen often names a record its reader cannot open (a missing permission or plan feature, the role's record scope,
// another branch). The server marks it (services/openable.js openableIds), so the name is shown without a link that only
// shows an error. Here: the bell, the guide's to-dos, the product window and stock timeline, the monthly ledgers and the
// service collections. Wherever the record has a page of its own, the mark has to agree with what that page answers this
// login (200: no mark).
import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Customer, Notification, Service, StockMove, Task, Tenant } from '../src/models/index.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { TradePartner } from '../src/modules/partners/model.js';
import { FieldCollection } from '../src/modules/serviceops/model.js';
import { FEATURES } from '../src/config/permissions.js';

useTestApp();

const V = '/api/v1';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const newId = () => new mongoose.Types.ObjectId();
let seq = 0;
const phone = () => `96${String(Date.now() % 1e6).padStart(6, '0')}${String(++seq % 100).padStart(2, '0')}`;

const get = (who, path, branch) => {
  const q = api.get(`${V}${path}`).set(who.auth);
  return branch ? q.set('X-Branch', branch) : q;
};
const read = async (who, path, branch) => {
  const r = await get(who, path, branch);
  expect(r.status, `GET ${path} ${JSON.stringify(r.body.error || {})}`).toBe(200);
  return r.body.data;
};
const send = async (who, path, body = {}, { branch, method = 'post' } = {}) => {
  const q = api[method](`${V}${path}`).set(who.auth);
  if (branch) q.set('X-Branch', branch);
  const r = await q.send(body);
  expect(r.status, `${method.toUpperCase()} ${path} ${JSON.stringify(r.body.error || {})}`).toBeLessThan(300);
  return r.body.data;
};
/** Whether the record's own page answers this login. Anything but 200 or a refusal (402, 403, 404) fails the test. */
const opens = async (who, path, branch) => {
  const r = await get(who, path, branch);
  expect([200, 402, 403, 404], `GET ${path} answered ${r.status} ${JSON.stringify(r.body)}`).toContain(r.status);
  return r.status === 200;
};

/** A company on the enterprise plan with two branches. */
async function company(name) {
  const org = await newOrg(name);
  await setOrgPlan(org, 'enterprise');
  const avadi = (await send(org, '/branches', { name: 'Avadi', code: 'AVD' })).id;
  const guindy = (await send(org, '/branches', { name: 'Guindy', code: 'GDY' })).id;
  return { org, avadi, guindy };
}
/** Gives one person permissions on top of the role's (Roles & features). */
async function grant(org, who, ...perms) {
  const held = (await read(org, `/users/${who.id}/features`)).effective;
  await send(org, `/users/${who.id}/features`, { permissions: [...held, ...perms] }, { method: 'put' });
}
/** A made-to-order plan without these features; call with none to go back to enterprise. */
async function planWithout(org, ...features) {
  const $set = features.length
    ? { plan: 'custom', 'subscription.modules': FEATURES.filter((f) => !features.includes(f)), 'subscription.seats': 100 }
    : { plan: 'enterprise' };
  await Tenant.updateOne({ _id: org.user.tenantId }, { $set }).setOptions({ crossTenant: true });
}

describe('10. the bell drops a link to a ticket or lead the login can no longer open', () => {
  let org, avadi, guindy, admin, techA, techB, sellerA, sellerB;

  beforeAll(async () => {
    ({ org, avadi, guindy } = await company('Bell links'));
    admin = await addMember(org, 'branch_admin', { branchId: avadi });
    techA = await addMember(org, 'technician', { branchId: avadi });
    techB = await addMember(org, 'technician', { branchId: avadi });
    sellerA = await addMember(org, 'sales_executive', { branchId: avadi });
    sellerB = await addMember(org, 'sales_executive', { branchId: avadi });
  });

  const bell = (who, query = '') => read(who, `/notifications${query}`);
  const jobNotice = async (who, body) => (await bell(who)).items.find((n) => n.type === 'service.assigned' && n.body === body);
  const leadNotice = async (who, name) => (await bell(who)).items.find((n) => n.type === 'lead.assigned' && n.body.includes(name));

  it('answers an empty bell', async () => {
    expect(await bell(sellerA)).toEqual({ items: [], unread: 0 });
  });

  it('a ticket given to another technician: the first one keeps the notice and loses its link', async () => {
    const t = await send(org, '/services', { customer: { name: 'Walk-in', phone: phone() }, issueType: 'Bell ticket', technicianId: techA.id });
    const before = await jobNotice(techA, 'Bell ticket');
    expect(before.link).toBe(`/services/${t.id}`);
    expect(await opens(techA, `/services/${t.id}`)).toBe(true);

    await send(org, `/services/${t.id}/assign`, { technicianId: techB.id });
    expect(await opens(techA, `/services/${t.id}`)).toBe(false);
    const after = await jobNotice(techA, 'Bell ticket');
    expect(after).toMatchObject({ id: before.id, title: before.title, body: before.body });
    expect(after.link).toBeUndefined();
    // The same fields as before, less the link: the row is not a different shape.
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).filter((k) => k !== 'link').sort());
    // Still unread and still counted, and the unread-only list marks it the same way.
    const unread = await bell(techA, '?unread=1');
    expect(unread.unread).toBe(unread.items.length);
    expect(unread.items.find((n) => n.id === before.id)).toBeTruthy();
    expect(unread.items.find((n) => n.id === before.id).link).toBeUndefined();
    // The technician who has it now keeps the link.
    expect(await opens(techB, `/services/${t.id}`)).toBe(true);
    expect((await jobNotice(techB, 'Bell ticket')).link).toBe(`/services/${t.id}`);
  });

  it('a lead handed to another sales person: the same', async () => {
    const lead = await send(org, '/leads', { firstName: 'Bellamy', phone: phone(), assigneeId: sellerA.id });
    expect((await leadNotice(sellerA, 'Bellamy')).link).toBe(`/leads/${lead.id}`);
    await send(org, `/leads/${lead.id}`, { assigneeId: sellerB.id }, { method: 'patch' });
    expect(await opens(sellerA, `/leads/${lead.id}`)).toBe(false);
    const old = await leadNotice(sellerA, 'Bellamy');
    expect(old).toBeTruthy();
    expect(old.link).toBeUndefined();
    expect(await opens(sellerB, `/leads/${lead.id}`)).toBe(true);
    expect((await leadNotice(sellerB, 'Bellamy')).link).toBe(`/leads/${lead.id}`);
  });

  it('holds a branch admin to their branch, drops links to deleted records and leaves every other link alone', async () => {
    // All held by Avadi people, who are inside the branch admin's record scope: what closes a link here is the branch or the deletion.
    const lead = (branch, firstName) => send(org, '/leads', { firstName, phone: phone(), assigneeId: sellerA.id }, { branch });
    const ticket = (branch) => send(org, '/services', { customer: { name: 'Site', phone: phone() }, issueType: 'Repair', technicianId: techA.id }, { branch });
    const la = await lead(avadi, 'Avl');
    const lg = await lead(guindy, 'Gdl');
    const ta = await ticket(avadi);
    const tg = await ticket(guindy);
    const goneLead = await lead(avadi, 'Gone');
    const goneTicket = await ticket(avadi);
    await send(org, `/leads/${goneLead.id}`, {}, { method: 'delete' });
    await send(org, `/services/${goneTicket.id}`, {}, { method: 'delete' });

    const records = [
      `/leads/${la.id}`, `/leads/${lg.id}`, `/leads/${lg.id}?tab=notes`, `/services/${ta.id}`, `/services/${tg.id}`,
      `/services/${tg.id}#timeline`, `/leads/${goneLead.id}`, `/services/${goneTicket.id}`, `/services/${newId()}`,
    ];
    const others = ['/services', '/services/crew', '/leads?stage=Won', '/services/not-an-id', undefined];
    // Stored notices, as if each was written while its record was still in reach.
    for (const who of [admin, org]) {
      const userId = who === org ? org.user.id : who.id;
      await Notification.create([...records, ...others].map((link, i) => ({ tenantId: org.user.tenantId, userId, type: 'mango.rule', title: `Stored ${i}`, body: link || 'no link', link })));
    }

    const closedFor = {};
    for (const [label, who] of [['admin', admin], ['org', org]]) {
      const items = (await bell(who)).items.filter((n) => n.title.startsWith('Stored '));
      expect(items, label).toHaveLength(records.length + others.length);
      const linkOf = new Map(items.map((n) => [n.body, n.link]));
      closedFor[label] = [];
      for (const link of records) {
        const open = await opens(who, link.split(/[?#]/)[0]);
        if (!open) closedFor[label].push(link);
        expect(linkOf.get(link), `${label} ${link}`).toBe(open ? link : undefined);
      }
      for (const link of others) expect(linkOf.get(link || 'no link'), `${label} ${link}`).toBe(link);
    }
    // Each reason is really exercised.
    expect(closedFor.admin).toEqual([records[1], records[2], records[4], records[5], records[6], records[7], records[8]]);
    expect(closedFor.org).toEqual([records[6], records[7], records[8]]);
  });

  it('drops the link when the plan no longer has the feature, and gives it back with it', async () => {
    const t = await send(org, '/services', { customer: { name: 'Walk-in', phone: phone() }, issueType: 'Plan ticket', technicianId: techB.id });
    const lead = await send(org, '/leads', { firstName: 'Planner', phone: phone(), assigneeId: sellerB.id });
    await planWithout(org, 'service', 'leads');
    try {
      expect((await get(techB, `/services/${t.id}`)).status).toBe(402);
      expect((await get(sellerB, `/leads/${lead.id}`)).status).toBe(402);
      const job = await jobNotice(techB, 'Plan ticket');
      const old = await leadNotice(sellerB, 'Planner');
      expect(job).toBeTruthy();
      expect(old).toBeTruthy();
      expect(job.link).toBeUndefined();
      expect(old.link).toBeUndefined();
    } finally {
      await planWithout(org);
    }
    expect((await jobNotice(techB, 'Plan ticket')).link).toBe(`/services/${t.id}`);
    expect((await leadNotice(sellerB, 'Planner')).link).toBe(`/leads/${lead.id}`);
  });
});

describe('11. the guide’s to-dos lead to the to-do list when the linked record cannot be opened', () => {
  let org, avadi, guindy, admin, sellerA, sellerB, tech, finance;
  const records = {};

  beforeAll(async () => {
    ({ org, avadi, guindy } = await company('Guide links'));
    admin = await addMember(org, 'branch_admin', { branchId: avadi });
    sellerA = await addMember(org, 'sales_executive', { branchId: avadi });
    sellerB = await addMember(org, 'sales_executive', { branchId: avadi });
    tech = await addMember(org, 'technician', { branchId: avadi });
    finance = await addMember(org, 'finance');
    const add = async (key, kind, path, body, branch) => { records[key] = { kind, id: (await send(org, path, body, { branch })).id }; };
    const lead = (key, assigneeId, branch) => add(key, 'lead', '/leads', { firstName: key, phone: phone(), ...(assigneeId ? { assigneeId } : {}) }, branch);
    const ticket = (key, technicianId, branch) => add(key, 'service', '/services', { customer: { name: key, phone: phone() }, issueType: 'Repair', ...(technicianId ? { technicianId } : {}) }, branch);
    const customer = (key, branch) => add(key, 'customer', '/customers', { name: key, phone: phone() }, branch);
    await lead('leadA', sellerA.id, avadi);
    await lead('leadB', sellerB.id, avadi);
    await lead('leadG', null, guindy);
    await ticket('ticketT', tech.id, avadi);
    await ticket('ticketO', null, avadi);
    await ticket('ticketG', null, guindy);
    await customer('custA', avadi);
    await customer('custG', guindy);
  });

  const guide = async (who) => {
    const g = await read(who, '/guide/today');
    expect(g.partial).not.toContain('tasks');
    return g;
  };
  const rows = (g) => new Map(g.items.filter((i) => i.kind === 'task' || i.kind === 'meeting').map((i) => [i.title, i]));

  it('has no to-do rows for someone with no to-dos', async () => {
    expect([...rows(await guide(sellerB))]).toEqual([]);
  });

  it('opens the linked record only when the record’s own page would answer', async () => {
    const logins = { sellerA, tech, finance, admin };
    for (const [who, login] of Object.entries(logins)) {
      for (const [key, { kind, id }] of Object.entries(records)) await send(org, '/tasks', { title: `${who} ${key}`, date: today(), assigneeId: login.id, related: { kind, id } });
    }
    const seen = {};
    for (const [who, login] of Object.entries(logins)) {
      const mine = rows(await guide(login));
      for (const [key, { kind, id }] of Object.entries(records)) {
        const row = mine.get(`${who} ${key}`);
        expect(row, `${who} ${key}`).toBeTruthy();
        const open = await opens(login, `/${kind}s/${id}`);
        expect([row.action.label, row.action.to], `${who} ${key}`).toEqual(open ? ['Open', `/${kind}s/${id}`] : ['Open to-do list', '/todo']);
        // The row still names the record.
        expect(row.record.related).toMatchObject({ kind, id });
        seen[`${who} ${key}`] = open;
      }
    }
    // Each reason is really exercised.
    expect(seen).toMatchObject({
      'sellerA leadA': true, 'sellerA leadB': false, // another person's lead
      'sellerA ticketT': false, // no services.view
      'tech ticketT': true, 'tech ticketO': false, // not their ticket
      'tech leadA': false, 'tech custA': true, // no leads.view
      'finance ticketT': false, 'finance leadA': false, 'finance custG': true,
      'admin leadA': true, 'admin ticketT': true, 'admin custA': true,
      'admin leadG': false, 'admin ticketG': false, 'admin custG': false, // another branch
    });
  });

  it('copes with a meeting, a deleted record, a link with no record and no link at all', async () => {
    const add = (title, extra) => send(org, '/tasks', { title, date: today(), assigneeId: sellerA.id, ...extra });
    await add('meet closed', { type: 'Meeting', time: '23:50', related: { kind: 'lead', id: records.leadB.id } });
    await add('meet open', { type: 'Meeting', time: '23:55', related: { kind: 'lead', id: records.leadA.id } });
    await add('no link', {});
    await add('null link', { related: null });
    const gone = await send(org, '/leads', { firstName: 'Gone', phone: phone(), assigneeId: sellerA.id });
    await add('gone lead', { related: { kind: 'lead', id: gone.id } });
    await send(org, `/leads/${gone.id}`, {}, { method: 'delete' });
    // Old or imported rows: a kind with no id, and an id that was never a record.
    const row = { tenantId: org.user.tenantId, date: today(), assigneeId: sellerA.id, createdBy: org.user.id };
    await Task.create([
      { ...row, title: 'kind only', related: { kind: 'lead', label: 'Lead #?' } },
      { ...row, title: 'never there', related: { kind: 'customer', id: newId(), label: 'Ghost' } },
    ]);
    const g = await guide(sellerA);
    const mine = rows(g);
    const action = (title) => [mine.get(title)?.action.label, mine.get(title)?.action.to];
    expect(action('meet closed')).toEqual(['Open meeting', '/todo']);
    expect(action('meet open')).toEqual(['Open meeting', `/leads/${records.leadA.id}`]);
    for (const title of ['no link', 'null link', 'gone lead', 'kind only', 'never there']) expect(action(title), title).toEqual(['Open to-do list', '/todo']);
    expect(g.schedule.find((s) => s.title === 'meet closed').to).toBe('/todo');
    expect(g.schedule.find((s) => s.title === 'meet open').to).toBe(`/leads/${records.leadA.id}`);
  });
});

describe('12. product window and stock timeline: no link to a bill, purchase or ticket the login cannot open', () => {
  let org, avadi, guindy, admin, salesAdmin, finance, tech, cam;
  const made = {};
  const SOURCE = { BillingDoc: ['doc', '/billing/docs'], Purchase: ['purchase', '/billing/purchases'], Service: ['ticket', '/services'] };
  const PAGE = Object.fromEntries(Object.values(SOURCE));

  beforeAll(async () => {
    ({ org, avadi, guindy } = await company('Stock links'));
    admin = await addMember(org, 'branch_admin', { branchId: avadi });
    salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
    finance = await addMember(org, 'finance');
    tech = await addMember(org, 'technician', { branchId: avadi });
    const techG = await addMember(org, 'technician', { branchId: guindy });
    await send(org, '/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: 'Stock Links Pvt Ltd' }, { method: 'patch' });
    cam = await send(org, '/products', { name: 'Dome Camera', sku: 'CAM-L', price: 2000, purchasePrice: 1500, gstRate: 18, trackStock: true, openingStock: 100 });
    const vendor = await send(org, '/billing/vendors', { name: 'Lens Supplier', phone: phone() });
    const line = (qty, unitPrice) => ({ productId: cam.id, name: cam.name, qty, unitPrice, gstRate: 18 });
    for (const [name, branch, technician] of [['avadi', avadi, tech], ['guindy', guindy, techG]]) {
      const customer = await send(org, '/customers', { name: `${name} buyer`, phone: phone(), state: 'Tamil Nadu' }, { branch });
      const doc = await send(org, '/billing/docs', { type: 'invoice', customerId: customer.id, items: [line(1, 2000)] }, { branch });
      const purchase = await send(org, '/billing/purchases', { vendorId: vendor.id, billNo: `B-${name}`, items: [line(3, 1500)] }, { branch });
      const ticket = await send(org, '/services', { customerId: customer.id, issueType: 'Install', technicianId: technician.id }, { branch });
      await send(org, `/services/${ticket.id}/materials`, { items: [{ productId: cam.id, qty: 1 }] }, { branch });
      made[name] = { doc: doc.id, purchase: purchase.id, ticket: ticket.id };
    }
  });

  /**
   * Both screens for one login: a move's link is there exactly when the source's own page answers it, and the move keeps
   * its label either way. Returns page → whether it opens.
   */
  const check = async (who, label, branch) => {
    const detail = (await read(who, `/billing/products/${cam.id}/detail?moves=100`, branch)).moves;
    const timeline = (await read(who, `/billing/inventory/timeline?limit=100&productId=${cam.id}`, branch)).data;
    const open = new Map();
    for (const [screen, moves] of Object.entries({ detail, timeline })) {
      const sourced = moves.filter((m) => SOURCE[m.ref?.kind]);
      expect(sourced, `${label} ${screen}`).toHaveLength(6); // a sale, a purchase and a job issue in each branch
      // The opening stock points at the product itself: nothing to open.
      expect(moves.filter((m) => !SOURCE[m.ref?.kind]).map((m) => [m.kind, m.link]), `${label} ${screen}`).toEqual([['opening', null]]);
      for (const m of sourced) {
        const [kind, page] = SOURCE[m.ref.kind];
        const path = `${page}/${m.ref.id}`;
        if (!open.has(path)) open.set(path, await opens(who, path, branch));
        expect(m.link, `${label} ${screen} ${m.ref.kind} ${m.ref.label}`).toEqual(open.get(path) ? { kind, id: m.ref.id } : null);
        expect(m.ref.label).toBeTruthy();
      }
    }
    return open;
  };
  const openOf = (open) => Object.fromEntries(Object.entries(made).flatMap(([branch, ids]) => Object.entries(ids).map(([kind, id]) => [`${branch} ${kind}`, open.get(`${PAGE[kind]}/${id}`)])));
  const ALL_OPEN = { 'avadi doc': true, 'avadi purchase': true, 'avadi ticket': true, 'guindy doc': true, 'guindy purchase': true, 'guindy ticket': true };

  it('links everything for the Super Admin, whether or not a branch is picked', async () => {
    expect(openOf(await check(org, 'org'))).toEqual(ALL_OPEN);
    expect(openOf(await check(org, 'org viewing Avadi', avadi))).toEqual(ALL_OPEN);
  });

  it('marks another branch’s records for a branch admin, and what a role has no page for', async () => {
    expect(openOf(await check(admin, 'branch admin'))).toEqual({ ...ALL_OPEN, 'guindy doc': false, 'guindy purchase': false, 'guindy ticket': false });
    expect(openOf(await check(salesAdmin, 'sales admin'))).toEqual({ 'avadi doc': true, 'avadi purchase': false, 'avadi ticket': false, 'guindy doc': false, 'guindy purchase': false, 'guindy ticket': false });
    expect(openOf(await check(finance, 'finance'))).toEqual({ ...ALL_OPEN, 'avadi ticket': false, 'guindy ticket': false });
  });

  it('a technician given the stock screens reaches only their own ticket', async () => {
    await grant(org, tech, 'products.view', 'inventory.view');
    expect(openOf(await check(tech, 'technician'))).toEqual({ 'avadi doc': false, 'avadi purchase': false, 'avadi ticket': true, 'guindy doc': false, 'guindy purchase': false, 'guindy ticket': false });
  });

  it('marks every ticket when the plan has no service desk', async () => {
    await planWithout(org, 'service');
    try {
      expect(openOf(await check(org, 'no service plan'))).toEqual({ ...ALL_OPEN, 'avadi ticket': false, 'guindy ticket': false });
    } finally {
      await planWithout(org);
    }
  });

  it('marks a bill, purchase and ticket that have been deleted', async () => {
    const by = { tenantId: org.user.tenantId };
    const mark = async (deletedAt) => {
      await BillingDoc.updateOne({ ...by, _id: made.guindy.doc }, { $set: { deletedAt } });
      await Purchase.updateOne({ ...by, _id: made.guindy.purchase }, { $set: { deletedAt } });
      await Service.updateOne({ ...by, _id: made.guindy.ticket }, { $set: { deletedAt } });
    };
    await mark(new Date());
    try {
      expect(openOf(await check(org, 'deleted'))).toEqual({ ...ALL_OPEN, 'guindy doc': false, 'guindy purchase': false, 'guindy ticket': false });
    } finally {
      await mark(null);
    }
  });

  it('answers a product with no history, and moves whose source is missing, without a link', async () => {
    const bare = await send(org, '/products', { name: 'Bare Bracket', sku: 'BARE', price: 10, gstRate: 18 });
    expect((await read(org, `/billing/products/${bare.id}/detail`)).moves).toEqual([]);
    expect((await read(org, `/billing/inventory/timeline?productId=${bare.id}`)).data).toEqual([]);

    const odd = await send(org, '/products', { name: 'Odd Bracket', sku: 'ODD', price: 10, gstRate: 18 });
    const refs = [
      undefined,
      { kind: 'BillingDoc', label: 'Bill with no id' },
      { kind: 'BillingDoc', id: newId(), label: 'Bill never there' },
      { kind: 'Purchase', id: newId(), label: 'Purchase never there' },
      { kind: 'Service', id: newId(), label: 'Ticket never there' },
      { kind: 'StockTransfer', id: newId(), label: 'Transfer' },
    ];
    await StockMove.create(refs.map((ref, i) => ({ tenantId: org.user.tenantId, productId: odd.id, qty: 1, balance: i + 1, kind: 'adjustment', ...(ref ? { ref } : {}) })));
    for (const who of [org, admin]) {
      const detail = (await read(who, `/billing/products/${odd.id}/detail`)).moves;
      const timeline = (await read(who, `/billing/inventory/timeline?productId=${odd.id}`)).data;
      expect(detail.map((m) => m.link)).toEqual(refs.map(() => null));
      expect(timeline.map((m) => m.link)).toEqual(refs.map(() => null));
    }
  });
});

describe('14. the monthly ledgers list only the accounts this login can read', () => {
  let org, avadi, guindy, admin, salesAdmin, finance, seller;
  const accounts = {};
  const EVERY = ['Avadi Dealers', 'Avadi Distributors', 'Guindy Dealers', 'Guindy Distributors', 'Shared Distributors', 'Zed Vendor'];
  const AVADI = ['Avadi Dealers', 'Avadi Distributors', 'Shared Distributors', 'Zed Vendor'];

  beforeAll(async () => {
    ({ org, avadi, guindy } = await company('Ledger links'));
    admin = await addMember(org, 'branch_admin', { branchId: avadi });
    salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
    finance = await addMember(org, 'finance');
    seller = await addMember(org, 'sales_executive', { branchId: avadi });
    for (const [name, kind, branch] of [
      ['Avadi Distributors', 'distributor', avadi], ['Guindy Distributors', 'distributor', guindy], ['Avadi Dealers', 'dealer', avadi],
      ['Guindy Dealers', 'dealer', guindy], ['Shared Distributors', 'distributor', null],
    ]) {
      const c = await send(org, '/customers', { name, company: name, phone: phone() }, { branch });
      const p = await send(org, '/partners/network', { customerId: c.id, kind });
      accounts[name] = { kind, id: p.id, customerId: c.id };
    }
    await send(org, '/billing/vendors', { name: 'Zed Vendor', phone: phone() });
  });

  const list = (who, query = '', branch) => read(who, `/partners/ledger/months${query}`, branch);
  const names = (r) => r.items.map((x) => x.name);
  const ledger = (name) => `/partners/ledger/months/${accounts[name].kind}/${accounts[name].id}`;

  it('answers a branch admin with their own branch’s and the shared accounts (one other-branch account used to fail it all)', async () => {
    const r = await list(admin);
    expect(names(r)).toEqual(AVADI);
    expect(r.total).toBe(4);
    for (const item of r.items) expect(item).toMatchObject({ opening: 0, closing: 0 });
    expect(names(await list(org))).toEqual(EVERY);
    expect(names(await list(org, '', avadi))).toEqual(EVERY);
    expect(names(await list(finance))).toEqual(EVERY);
  });

  it('lists an account exactly when its own months can be read', async () => {
    for (const [label, who, branch] of [['org', org], ['org viewing Avadi', org, avadi], ['branch admin', admin], ['sales admin', salesAdmin], ['finance', finance], ['sales staff', seller]]) {
      const listed = new Set((await list(who, '?limit=100', branch)).items.map((x) => x.id));
      for (const name of Object.keys(accounts)) expect(listed.has(accounts[name].id), `${label}: ${name}`).toBe(await opens(who, ledger(name), branch));
    }
    for (const name of ['Guindy Distributors', 'Guindy Dealers']) expect(await opens(admin, ledger(name))).toBe(false);
  });

  it('counts, pages and filters only what it lists', async () => {
    const seen = [];
    for (let page = 1; page <= 4; page++) {
      const r = await list(admin, `?limit=1&page=${page}`);
      expect(r.total).toBe(4);
      seen.push(...names(r));
    }
    expect(seen).toEqual(AVADI);
    expect(names(await list(admin, '?limit=1&page=5'))).toEqual([]);
    expect(names(await list(admin, '?kind=dealer'))).toEqual(['Avadi Dealers']);
    expect(names(await list(admin, '?kind=distributor'))).toEqual(['Avadi Distributors', 'Shared Distributors']);
    // Only another branch's accounts match: an empty list, not an error.
    expect(await list(admin, '?q=guindy')).toMatchObject({ items: [], total: 0 });
    expect(names(await list(salesAdmin))).toEqual(['Avadi Dealers', 'Avadi Distributors', 'Shared Distributors']);
  });

  it('leaves out an account whose ledger customer is deleted or missing, and still answers', async () => {
    const by = { tenantId: org.user.tenantId };
    const own = accounts['Avadi Distributors'];
    const other = accounts['Avadi Dealers'];
    await Customer.updateOne({ ...by, _id: own.customerId }, { $set: { deletedAt: new Date() } });
    await TradePartner.updateOne({ ...by, _id: other.id }, { $set: { customerId: newId() } });
    try {
      for (const who of [org, admin]) {
        const r = await list(who, '?limit=100');
        expect(names(r)).not.toContain('Avadi Distributors');
        expect(names(r)).not.toContain('Avadi Dealers');
        expect(names(r)).toContain('Shared Distributors');
        expect(r.total).toBe(r.items.length);
        expect(await opens(who, ledger('Avadi Distributors'))).toBe(false);
        expect(await opens(who, ledger('Avadi Dealers'))).toBe(false);
      }
    } finally {
      await Customer.updateOne({ ...by, _id: own.customerId }, { $set: { deletedAt: null } });
      await TradePartner.updateOne({ ...by, _id: other.id }, { $set: { customerId: other.customerId } });
    }
  });
});

describe('15. the service collections mark the tickets this login cannot open', () => {
  let org, avadi, guindy, admin, salesAdmin, finance, techA, techA2, techG;

  beforeAll(async () => {
    ({ org, avadi, guindy } = await company('Collect links'));
    admin = await addMember(org, 'branch_admin', { branchId: avadi });
    salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
    finance = await addMember(org, 'finance');
    techA = await addMember(org, 'technician', { branchId: avadi });
    techA2 = await addMember(org, 'technician', { branchId: avadi });
    techG = await addMember(org, 'technician', { branchId: guindy });
  });

  it('answers when nothing has been collected', async () => {
    for (const who of [org, admin, finance]) expect(await read(who, '/collections')).toMatchObject({ items: [], collectors: [], awaiting: [] });
  });

  describe('with money collected on three tickets', () => {
    let ta, ta2, tg;
    beforeAll(async () => {
      const ticket = (branch, tech) => send(org, '/services', { customer: { name: 'Site', phone: phone() }, issueType: 'Repair', charges: 1000, technicianId: tech.id }, { branch });
      ta = await ticket(avadi, techA);
      ta2 = await ticket(avadi, techA2);
      tg = await ticket(guindy, techG);
      for (const [t, tech] of [[ta, techA], [ta2, techA2], [tg, techG]]) await send(tech, `/services/${t.id}/settle`, { amount: 100, mode: 'Cash' });
    });

    /** Each row's mark against the ticket's own page; returns ticket id → whether it is linked. */
    const marks = async (who, label, branch) => {
      const { items } = await read(who, '/collections', branch);
      expect(items, label).toHaveLength(3);
      for (const i of items) {
        const open = await opens(who, `/services/${i.serviceId}`, branch);
        expect(i.open, `${label} #${i.ticketNo}`).toBe(open ? undefined : false);
        expect('open' in i, `${label} #${i.ticketNo}`).toBe(!open);
        expect(i.ticketNo).toBeTruthy();
      }
      return Object.fromEntries(items.map((i) => [i.serviceId, i.open !== false]));
    };

    it('marks another branch’s ticket for a branch admin, and nothing for the Super Admin', async () => {
      expect(await marks(admin, 'branch admin')).toEqual({ [ta.id]: true, [ta2.id]: true, [tg.id]: false });
      expect(await marks(org, 'org')).toEqual({ [ta.id]: true, [ta2.id]: true, [tg.id]: true });
      expect(await marks(org, 'org viewing Avadi', avadi)).toEqual({ [ta.id]: true, [ta2.id]: true, [tg.id]: true });
    });

    it('marks every ticket for the money roles that have no service desk', async () => {
      const none = { [ta.id]: false, [ta2.id]: false, [tg.id]: false };
      expect(await marks(salesAdmin, 'sales admin')).toEqual(none);
      expect(await marks(finance, 'finance')).toEqual(none);
    });

    it('marks another technician’s ticket for one who is allowed to see the money', async () => {
      await grant(org, techA, 'payments.view');
      expect(await marks(techA, 'technician')).toEqual({ [ta.id]: true, [ta2.id]: false, [tg.id]: false });
    });

    it('marks a ticket that has been deleted, or was never there', async () => {
      const by = { tenantId: org.user.tenantId };
      await Service.updateOne({ ...by, _id: ta2.id }, { $set: { deletedAt: new Date() } });
      const ghost = newId();
      await FieldCollection.updateOne({ ...by, serviceId: tg.id }, { $set: { serviceId: ghost } });
      try {
        expect(await marks(org, 'org')).toEqual({ [ta.id]: true, [ta2.id]: false, [String(ghost)]: false });
      } finally {
        await Service.updateOne({ ...by, _id: ta2.id }, { $set: { deletedAt: null } });
        await FieldCollection.updateOne({ ...by, serviceId: ghost }, { $set: { serviceId: tg.id } });
      }
    });

    // The same response names tickets a second time, under "Tickets awaiting payment", and the panel links those too.
    it('also marks a ticket awaiting payment that the login cannot open', async () => {
      await send(org, `/services/${ta2.id}/start`, {});
      await send(org, `/services/${ta2.id}/done`, { resolution: 'Work finished' });
      await grant(org, techA, 'payments.view');
      const { awaiting } = await read(techA, '/collections');
      const row = awaiting.find((a) => a.serviceId === ta2.id);
      expect(row).toBeTruthy();
      expect((await get(techA, `/services/${ta2.id}`)).status).toBe(404);
      expect(row.open, `awaiting row for a ticket this login gets 404 on: ${JSON.stringify(row)}`).toBe(false);
    });
  });
});
