// A screen often names a record its reader cannot open (a missing permission or plan feature, the role's record scope,
// another branch, a deleted record). The server marks it, so the screen shows the name without a link that only leads to
// an error. Covered here: the bell (customer, warranty case, bill, purchase), the bills on the customer page, the product
// window on a plan without the service desk, a W&S vendor's cases, the money received on the service desk and in the
// money timeline, and the dashboard's recent activity. Every mark is checked against what the record's own GET answers
// the same login: 200 means no mark.
import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification, Service, Tenant } from '../src/models/index.js';
import { FEATURES } from '../src/config/permissions.js';

useTestApp();

const V = '/api/v1';
const newId = () => String(new mongoose.Types.ObjectId());
let seq = 0;
const phone = () => `97${String(Date.now() % 1e6).padStart(6, '0')}${String(++seq % 100).padStart(2, '0')}`;

const get = (who, path, branch) => {
  const q = api.get(`${V}${path}`).set(who.auth);
  return branch ? q.set('X-Branch', branch) : q;
};
const read = async (who, path, branch) => {
  const r = await get(who, path, branch);
  expect(r.status, `GET ${path} ${JSON.stringify(r.body.error || {})}`).toBe(200);
  return r.body.data;
};
const status = async (who, path, branch) => (await get(who, path, branch)).status;
const send = async (who, path, body = {}, { branch, method = 'post' } = {}) => {
  const q = api[method](`${V}${path}`).set(who.auth);
  if (branch) q.set('X-Branch', branch);
  const r = await q.send(body);
  expect(r.status, `${method.toUpperCase()} ${path} ${JSON.stringify(r.body.error || {})}`).toBeLessThan(300);
  return r.body.data;
};
/** Whether the record's own GET answers this login. Anything but 200 or a refusal (402, 403, 404) fails the test. */
const opens = async (who, path, branch) => {
  const s = await status(who, path, branch);
  expect([200, 402, 403, 404], `GET ${path} answered ${s}`).toContain(s);
  return s === 200;
};
/** The mark on a row that names a record: absent when the record's GET answers 200, `false` otherwise. */
const agrees = async (who, path, row, what, branch) => {
  const open = await opens(who, path, branch);
  expect(row.open, `${what}: GET ${path} ${open ? 'answers 200' : 'is refused'}`).toBe(open ? undefined : false);
  expect('open' in row, what).toBe(!open);
  return open;
};
/** The fixture's name for an id (the id itself when it has none). */
const nameIn = (map, id) => Object.keys(map).find((k) => map[k] === id) || id;
const closedOf = (seen) => Object.keys(seen).filter((k) => !seen[k]).sort();
const byId = (rows) => [...rows].sort((a, b) => a.id.localeCompare(b.id));

let org, avadi, guindy, admin, salesAdmin, finance, techA, techB, techG, shared;
let roleNo = 0;

/** A member on a role of the company's own (Roles & features → Add role). */
const custom = async (permissions, scope = 'own') => {
  const { key } = await send(org, '/roles', { name: `Closed ${++roleNo}`, permissions, scope });
  return addMember(org, key, { branchId: avadi });
};
/** Gives one person permissions on top of the role's. */
const grant = async (who, ...perms) => {
  const held = (await read(org, `/users/${who.id}/features`)).effective;
  await send(org, `/users/${who.id}/features`, { permissions: [...held, ...perms] }, { method: 'put' });
};
/** Runs `fn` with the company on a made-to-order plan without these features, then puts enterprise back. */
const onPlanWithout = async (features, fn) => {
  const set = ($set) => Tenant.updateOne({ _id: org.user.tenantId }, { $set }).setOptions({ crossTenant: true });
  await set({ plan: 'custom', 'subscription.modules': FEATURES.filter((f) => !features.includes(f)), 'subscription.seats': 100 });
  try {
    await fn();
  } finally {
    await set({ plan: 'enterprise' });
  }
};
const customer = async (name, branch) => (await send(org, '/customers', { name, phone: phone(), state: 'Tamil Nadu' }, { branch })).id;
const line = (extra = {}) => ({ name: 'Camera', qty: 1, unitPrice: 2000, gstRate: 18, ...extra });
const bill = async (customerId, type, branch) => (await send(org, '/billing/docs', { type, customerId, items: [line()] }, { branch })).id;
const ticket = async (branch, technicianId, extra = {}) => (await send(org, '/services', { customerId: shared, issueType: 'Repair', technicianId, ...extra }, { branch })).id;

beforeAll(async () => {
  org = await newOrg('ClosedExtra');
  await setOrgPlan(org, 'enterprise');
  avadi = (await send(org, '/branches', { name: 'Avadi', code: 'AVD' })).id;
  guindy = (await send(org, '/branches', { name: 'Guindy', code: 'GDY' })).id;
  admin = await addMember(org, 'branch_admin', { branchId: avadi });
  salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
  finance = await addMember(org, 'finance');
  techA = await addMember(org, 'technician', { branchId: avadi });
  techB = await addMember(org, 'technician', { branchId: avadi });
  techG = await addMember(org, 'technician', { branchId: guindy });
  await send(org, '/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: 'Closed Extra Pvt Ltd' }, { method: 'patch' });
  shared = await customer('Lakshmi Stores'); // no branch: every branch's
});

describe('B. the bell drops a link to a customer, warranty case, bill or purchase the login cannot open', () => {
  let links, others;
  const apiOf = (link) => link.split(/[?#]/)[0]
    .replace(/^\/warranty\//, '/warranty/cases/')
    .replace(/^\/billing\/(?=[a-f0-9]{24}$)/, '/billing/docs/');

  beforeAll(async () => {
    const custG = await customer('Guindy Traders', guindy);
    const custGone = await customer('Gone Traders', avadi);
    await send(org, `/customers/${custGone}`, {}, { method: 'delete' });
    const docA = await bill(shared, 'invoice', avadi);
    const docG = await bill(shared, 'invoice', guindy);
    const vendor = (await send(org, '/billing/vendors', { name: 'Lens Supplier', phone: phone() })).id;
    const purchase = async (billNo, branch) => (await send(org, '/billing/purchases', { vendorId: vendor, billNo, items: [line()] }, { branch })).id;
    const purA = await purchase('B-A', avadi);
    const purG = await purchase('B-G', guindy);
    const warranty = async (item, branch, engineerId) => (await send(org, '/warranty/cases', { customerId: shared, item, engineerId }, { branch })).id;
    const wMine = await warranty('Mine', avadi, techA.id);
    const wTheirs = await warranty('Theirs', avadi, techB.id);
    const wFar = await warranty('Far', guindy);
    const wGone = await warranty('Gone', avadi, techA.id);
    await send(org, `/warranty/cases/${wGone}`, {}, { method: 'delete' });

    links = {
      custShared: `/customers/${shared}`, custG: `/customers/${custG}`, custGone: `/customers/${custGone}?tab=bills`,
      wMine: `/warranty/${wMine}`, wTheirs: `/warranty/${wTheirs}`, wFar: `/warranty/${wFar}#notes`, wGone: `/warranty/${wGone}`,
      docA: `/billing/${docA}`, docG: `/billing/${docG}?print=1`,
      purA: `/billing/purchases/${purA}`, purG: `/billing/purchases/${purG}`, purNever: `/billing/purchases/${newId()}`,
    };
    // Not one record's own page: a login that has the page at all keeps these links as they are.
    others = ['/customers', '/customers/not-an-id', '/warranty?tab=overdue', '/billing?tab=invoice', `/billing/ledger/customer/${shared}`, '/profile', undefined];
    for (const who of [org, admin, salesAdmin, finance, techA]) {
      const userId = who === org ? org.user.id : who.id;
      await Notification.create([...Object.values(links), ...others].map((link) => ({ tenantId: org.user.tenantId, userId, type: 'mango.rule', title: 'Stored', body: link || 'no link', link })));
    }
  });

  /**
   * The stored notices as this login reads them, each link checked against the record's own GET. `closed`: listed without
   * the link. `hidden`: left out altogether (a page the role does not have at all).
   */
  const bell = async (who, label, branch, query = '') => {
    const { items, unread } = await read(who, `/notifications${query}`, branch);
    expect(items.length, label).toBeLessThan(50);
    expect(unread, `${label}: taking a link off does not change the count`).toBe(items.filter((n) => !n.readAt).length);
    const stored = new Map(items.filter((n) => n.title === 'Stored').map((n) => [n.body, n]));
    const linked = {};
    const hidden = [];
    for (const [name, link] of Object.entries(links)) {
      const open = await opens(who, apiOf(link), branch);
      const n = stored.get(link);
      if (!n) {
        expect(open, `${label} ${name}: the notice is left out although the page opens`).toBe(false);
        hidden.push(name);
        continue;
      }
      expect(n.link, `${label} ${name}: GET ${apiOf(link)} ${open ? 'answers 200' : 'is refused'}`).toBe(open ? link : undefined);
      linked[name] = open;
    }
    for (const link of others) {
      const n = stored.get(link || 'no link');
      if (n) expect(n.link, `${label} ${link}`).toBe(link);
    }
    return { closed: closedOf(linked), hidden: hidden.sort(), stored };
  };

  it('keeps the link exactly where the record’s own page answers this login', async () => {
    const CASES = ['wFar', 'wGone', 'wMine', 'wTheirs'];
    const want = [
      ['org', org, ['custGone', 'purNever', 'wGone'], []],
      ['branch admin', admin, ['custG', 'custGone', 'docG', 'purG', 'purNever', 'wFar', 'wGone'], []],
      // billing.view but no purchases.view: the purchase notices are listed, without a link.
      ['sales admin', salesAdmin, ['custG', 'custGone', 'docG', 'purA', 'purG', 'purNever'], CASES],
      ['finance', finance, ['custGone', 'purNever'], CASES],
      ['technician', techA, ['custGone', 'wFar', 'wGone', 'wTheirs'], ['docA', 'docG', 'purA', 'purG', 'purNever']],
    ];
    for (const [label, who, closed, hidden] of want) {
      const got = await bell(who, label);
      expect([got.closed, got.hidden], label).toEqual([closed, hidden]);
    }
    // The Super Admin has every page, so every other link is still there, as stored.
    const { stored } = await bell(org, 'org');
    for (const link of others) expect(stored.get(link || 'no link'), `${link}`).toBeTruthy();
    // Viewing one branch changes nothing for the Super Admin: look-ups by id cross branches. The unread list marks alike.
    expect((await bell(org, 'org viewing Guindy', guindy)).closed).toEqual(['custGone', 'purNever', 'wGone']);
    expect((await bell(finance, 'finance unread', undefined, '?unread=1')).closed).toEqual(['custGone', 'purNever']);
  });

  it('a warranty case handed to another engineer: the first one keeps the notice and loses its link', async () => {
    const c = (await send(org, '/warranty/cases', { customerId: shared, item: 'Handover unit', engineerId: techA.id }, { branch: avadi })).id;
    const notice = async (who) => (await read(who, '/notifications')).items.find((n) => n.type === 'warranty.assigned' && n.body === 'Handover unit');
    expect((await notice(techA)).link).toBe(`/warranty/${c}`);
    await send(org, `/warranty/cases/${c}`, { engineerId: techB.id }, { method: 'patch' });
    expect(await status(techA, `/warranty/cases/${c}`)).toBe(404);
    const after = await notice(techA);
    expect(after).toBeTruthy();
    expect(after.link).toBeUndefined();
    expect(await status(techB, `/warranty/cases/${c}`)).toBe(200);
    expect((await notice(techB)).link).toBe(`/warranty/${c}`);
  });

  it('drops them on a plan without billing or without the service desk, and gives them back', async () => {
    await onPlanWithout(['billing'], async () => {
      for (const [label, who] of [['org', org], ['finance', finance]]) {
        expect(await status(who, apiOf(links.docA))).toBe(402);
        const got = await bell(who, `${label}, no billing`);
        for (const name of ['docA', 'docG', 'purA', 'purG']) expect(got.closed, `${label} ${name}`).toContain(name);
        expect(got.closed, label).not.toContain('custShared');
      }
    });
    await onPlanWithout(['service'], async () => {
      for (const [label, who] of [['org', org], ['technician', techA]]) {
        expect(await status(who, apiOf(links.wMine))).toBe(402);
        const got = await bell(who, `${label}, no service desk`);
        expect(got.closed, label).toContain('wMine');
        expect(got.closed, label).not.toContain('custShared');
      }
    });
    expect((await bell(org, 'org, plan back')).closed).toEqual(['custGone', 'purNever', 'wGone']);
    expect((await bell(techA, 'technician, plan back')).closed).not.toContain('wMine');
  });
});

describe('C. the bills on the customer page', () => {
  let shop, bare, quoteA, invA, invG, custOnly;

  beforeAll(async () => {
    shop = await customer('Bill Shop');
    bare = await customer('No Bills');
    quoteA = await bill(shop, 'quotation', avadi);
    invA = await bill(shop, 'invoice', avadi);
    invG = await bill(shop, 'invoice', guindy);
    custOnly = await custom(['customers.view']);
  });

  const full = (who, id, branch) => read(who, `/customers/${id}/full`, branch);

  it('marks nothing where every listed bill opens', async () => {
    const every = [quoteA, invA, invG];
    for (const [label, who, listed] of [['org', org, every], ['finance', finance, every], ['branch admin', admin, [quoteA, invA]], ['sales admin', salesAdmin, [quoteA, invA]]]) {
      const { docs } = await full(who, shop);
      expect(docs.map((d) => d.id).sort(), label).toEqual([...listed].sort());
      for (const d of docs) expect(await agrees(who, `/billing/docs/${d.id}`, d, `${label} ${d.number}`), label).toBe(true);
    }
    // The other branch's bill is not listed to the branch-held at all.
    expect(await status(admin, `/billing/docs/${invG}`)).toBe(404);
    const viewed = (await full(org, shop, guindy)).docs;
    expect(viewed.map((d) => [d.id, 'open' in d])).toEqual([[invG, false]]);
  });

  it('marks every bill on a plan without billing, as their pages answer 402', async () => {
    const before = await full(org, shop);
    await onPlanWithout(['billing'], async () => {
      for (const [label, who] of [['org', org], ['finance', finance], ['branch admin', admin]]) {
        const { docs } = await full(who, shop);
        expect(docs.length, label).toBeGreaterThan(0);
        for (const d of docs) {
          expect(await status(who, `/billing/docs/${d.id}`), label).toBe(402);
          expect(d.open, `${label} ${d.number}`).toBe(false);
        }
      }
      // The same rows as before, plus the mark: numbers, dates and totals are still there.
      const now = await full(org, shop);
      expect(byId(now.docs)).toEqual(byId(before.docs).map((d) => ({ ...d, open: false })));
      expect(now.summary).toEqual(before.summary);
    });
    expect(byId((await full(org, shop)).docs)).toEqual(byId(before.docs));
  });

  it('lists no bill to a login without billing, and copes with a customer who has none', async () => {
    const got = await full(custOnly, shop);
    expect(got.docs).toEqual([]);
    expect(await status(custOnly, `/billing/docs/${invA}`)).toBe(403);
    for (const who of [org, custOnly]) expect((await full(who, bare)).docs).toEqual([]);
    await onPlanWithout(['billing', 'service', 'leads'], async () => {
      const empty = await full(org, bare);
      expect([empty.docs, empty.services, empty.leads]).toEqual([[], [], []]);
    });
  });
});

describe('D. the product window lists no ticket on a plan without the service desk', () => {
  let cam, bare, tA, tB, tG, crew;

  beforeAll(async () => {
    const product = async (name, sku, extra = {}) => (await send(org, '/products', { name, sku, price: 2000, gstRate: 18, ...extra })).id;
    cam = await product('Bullet Camera', 'CAM-X', { trackStock: true, openingStock: 50 });
    bare = await product('Bare Bracket', 'BARE-X');
    crew = await custom(['products.view', 'services.view', 'services.edit']);
    tA = await ticket(avadi, crew.id);
    tB = await ticket(avadi, techB.id);
    tG = await ticket(guindy, techG.id);
    for (const [t, branch] of [[tA, avadi], [tB, avadi], [tG, guindy]]) await send(org, `/services/${t}/materials`, { items: [{ productId: cam, qty: 2 }] }, { branch });
  });

  const use = async (who, id = cam) => (await read(who, `/billing/products/${id}/detail`)).service;

  it('lists the ticket rows with the service desk, and each one opens', async () => {
    for (const [label, who, listed, count] of [['org', org, [tA, tB, tG], 3], ['branch admin', admin, [tA, tB], 2], ['own tickets only', crew, [tA], 3]]) {
      const s = await use(who);
      expect(s.tickets.map((t) => t.id).sort(), label).toEqual([...listed].sort());
      expect([s.ticketCount, s.hiddenTickets], label).toEqual([count, count - listed.length]);
      for (const t of s.tickets) expect(await status(who, `/services/${t.id}`), `${label} #${t.ticketNo}`).toBe(200);
    }
    // No services.view: no ticket rows, as before.
    expect((await use(finance)).tickets).toEqual([]);
    expect(await status(finance, `/services/${tA}`)).toBe(403);
  });

  it('lists none without the service desk, as the ticket page answers 402, and keeps the totals', async () => {
    const before = await use(org);
    expect(before.totals.given).toBe(6);
    await onPlanWithout(['service'], async () => {
      for (const [label, who] of [['org', org], ['branch admin', admin], ['own tickets only', crew], ['finance', finance]]) {
        expect(await status(who, `/services/${tA}`), label).toBe(402);
        expect((await use(who)).tickets, label).toEqual([]);
      }
      expect(await use(org)).toEqual({ totals: before.totals, tickets: [], ticketCount: 3, hiddenTickets: 3 });
    });
    expect((await use(org)).tickets).toHaveLength(3);
  });

  it('copes with a product never given to an engineer, on both plans', async () => {
    const none = { totals: { given: 0, used: 0, returned: 0, withEngineers: 0 }, tickets: [], ticketCount: 0, hiddenTickets: 0 };
    expect(await use(org, bare)).toEqual(none);
    await onPlanWithout(['service'], async () => expect(await use(org, bare)).toEqual(none));
  });
});

describe('E. a W&S vendor’s cases', () => {
  let vendorId, idle, cases, deskOwn, deskAll;

  beforeAll(async () => {
    const partner = async (name) => (await send(org, '/warranty/partners', { name, phone: phone() })).id;
    vendorId = await partner('Optic Care');
    idle = await partner('Idle Repairs');
    deskOwn = await custom(['warranty.view']);
    deskAll = await custom(['warranty.view'], 'all');
    const open = async (who, item, extra = {}, branch = undefined) => (await send(who, '/warranty/cases', { customerId: shared, item, partnerId: vendorId, ...extra }, { branch })).id;
    cases = {
      mine: await open(org, 'Mine', { engineerId: techA.id }, avadi),
      theirs: await open(org, 'Theirs', { engineerId: techB.id }, avadi),
      opened: await open(techA, 'Opened'), // no engineer, opened by techA
      far: await open(org, 'Far', {}, guindy),
    };
    const gone = await open(org, 'Gone', { engineerId: techA.id }, avadi);
    await send(org, `/warranty/cases/${gone}`, {}, { method: 'delete' });
  });

  const detail = (who, id, branch) => read(who, `/warranty/partners/${id}`, branch);
  /** case name → linked, each row checked against the case's own GET. */
  const check = async (who, label, branch) => {
    const seen = {};
    for (const c of (await detail(who, vendorId, branch)).cases) seen[nameIn(cases, c.id)] = await agrees(who, `/warranty/cases/${c.id}`, c, `${label} ${nameIn(cases, c.id)}`, branch);
    return seen;
  };

  it('marks the cases the login cannot open, and only those, as the case page answers', async () => {
    const all = { mine: true, theirs: true, opened: true, far: true };
    expect(await check(org, 'org')).toEqual(all);
    expect(await check(org, 'org viewing Guindy', guindy)).toEqual({ far: true });
    expect(await check(deskAll, 'custom role, all records')).toEqual(all);
    expect(await check(techA, 'technician A')).toEqual({ mine: true, theirs: false, opened: true, far: false });
    expect(await check(techB, 'technician B')).toEqual({ mine: false, theirs: true, opened: false, far: false });
    expect(await check(deskOwn, 'custom role, own records')).toEqual({ mine: false, theirs: false, opened: false, far: false });
    expect(await check(admin, 'branch admin')).toEqual({ mine: true, theirs: true, opened: true }); // Guindy's is not listed
  });

  it('gives a marked row the same fields as everyone else’s, plus the mark', async () => {
    const whole = (await detail(org, vendorId)).cases;
    const rows = (await detail(techA, vendorId)).cases;
    expect(rows.filter((c) => c.open === false)).toHaveLength(2);
    for (const row of rows) {
      const same = whole.find((c) => c.id === row.id);
      expect(row).toEqual(row.open === false ? { ...same, open: false } : same);
      expect(row.customerId?.name).toBe('Lakshmi Stores');
    }
  });

  it('copes with a vendor with no cases, a login without warranty access and a plan without the service desk', async () => {
    for (const who of [org, techA, deskOwn]) expect((await detail(who, idle)).cases).toEqual([]);
    expect(await status(finance, `/warranty/partners/${vendorId}`)).toBe(403);
    await onPlanWithout(['service'], async () => expect(await status(org, `/warranty/partners/${vendorId}`)).toBe(402));
  });
});

describe('F and G. money received for a ticket the login cannot open', () => {
  let tickets, deskMoney, deskAll, noMoney, emptyDay;

  beforeAll(async () => {
    deskMoney = await custom(['services.view', 'payments.view']);
    deskAll = await custom(['services.view', 'payments.view'], 'all');
    noMoney = await custom(['services.view']);
    emptyDay = await read(deskMoney, '/dashboard/service-desk'); // before anything is received today
    await grant(techA, 'payments.view');
    const charged = (branch, technicianId) => ticket(branch, technicianId, { charges: 1000 });
    tickets = { a: await charged(avadi, techA.id), b: await charged(avadi, techB.id), far: await charged(guindy, techG.id), desk: await charged(avadi, deskMoney.id), gone: await charged(avadi, techA.id) };
    for (const [t, tech] of [[tickets.a, techA], [tickets.b, techB], [tickets.far, techG], [tickets.gone, techA]]) await send(tech, `/services/${t}/settle`, { amount: 100, mode: 'Cash' });
    await send(org, '/payments', { serviceId: tickets.desk, amount: 50, mode: 'Cash' });
    await send(org, '/payments', { docId: await bill(shared, 'invoice', avadi), amount: 10, mode: 'Cash' });
    await send(org, '/payments', { customerId: shared, amount: 5, mode: 'Cash' }); // on account
    await Service.updateOne({ tenantId: org.user.tenantId, _id: tickets.gone }, { $set: { deletedAt: new Date() } });
  });

  /** F: the rows of "payments today", each ticket checked against its own GET. */
  const desk = async (who, label) => {
    const rows = (await read(who, '/dashboard/service-desk')).paymentsToday;
    const seen = {};
    const other = [];
    for (const p of rows) {
      if (p.for?.kind !== 'ticket') {
        if (p.for) await agrees(who, `/billing/docs/${p.for.id}`, p.for, `${label} ${p.for.kind}`);
        other.push(p.for?.kind || 'none');
        continue;
      }
      const name = nameIn(tickets, p.for.id);
      expect(p.for.ref).toMatch(/^#\d+$/);
      seen[name] = await agrees(who, `/services/${p.for.id}`, p.for, `${label} ${name}`);
    }
    return { rows: rows.length, seen, other: other.sort() };
  };
  /** G: ticket name → linked, over the payment rows of the money timeline. */
  const timeline = async (who, label, query = '') => {
    const seen = {};
    for (const row of await read(who, `/billing/timeline${query}`)) {
      for (const l of row.links) {
        if (l.kind !== 'ticket') { expect('open' in l, `${label} ${l.kind}`).toBe(false); continue; }
        const name = nameIn(tickets, l.id);
        expect(l.label).toMatch(/^Ticket #\d+$/);
        seen[name] = await agrees(who, `/services/${l.id}`, l, `${label} ${name}`);
      }
    }
    return seen;
  };
  const ALL = { a: true, b: true, far: true, desk: true };
  const NONE = { a: false, b: false, far: false, desk: false };

  it('F: answers an empty day, and sends no payments to a login without the money permissions', async () => {
    expect(emptyDay.paymentsToday).toEqual([]);
    expect((await read(noMoney, '/dashboard/service-desk')).paymentsToday).toBeUndefined();
  });

  it('F: marks a ticket paid for today that the login cannot open', async () => {
    // Seven rows: four open tickets, an invoice, money on account and a payment whose ticket is deleted.
    const other = ['invoice', 'none', 'none'];
    expect(await desk(org, 'org')).toEqual({ rows: 7, seen: ALL, other });
    expect(await desk(deskAll, 'custom role, all records')).toEqual({ rows: 7, seen: ALL, other });
    expect(await desk(deskMoney, 'custom role, own records')).toEqual({ rows: 7, seen: { ...NONE, desk: true }, other });
    expect(await desk(techA, 'technician with payments.view')).toEqual({ rows: 7, seen: { ...NONE, a: true }, other });
    // Held to Avadi: the Guindy ticket is not named at all.
    expect(await desk(admin, 'branch admin')).toEqual({ rows: 7, seen: { a: true, b: true, desk: true }, other: ['invoice', 'none', 'none', 'none'] });
    // Money roles without services.view have no service desk to read.
    for (const who of [finance, salesAdmin]) expect(await status(who, '/dashboard/service-desk')).toBe(403);
  });

  it('F: marks the invoice paid for today on a plan without billing', async () => {
    await onPlanWithout(['billing'], async () => {
      const rows = (await read(org, '/dashboard/service-desk')).paymentsToday.filter((p) => p.for?.kind === 'invoice');
      expect(rows.map((p) => p.for.open)).toEqual([false]);
      expect(await status(org, `/billing/docs/${rows[0].for.id}`)).toBe(402);
    });
  });

  it('G: marks the ticket of a payment in the money timeline', async () => {
    expect(await timeline(org, 'org')).toEqual(ALL);
    expect(await timeline(deskAll, 'custom role, all records')).toEqual(ALL);
    expect(await timeline(finance, 'finance')).toEqual(NONE);
    expect(await timeline(deskMoney, 'custom role, own records')).toEqual({ ...NONE, desk: true });
    expect(await timeline(techA, 'technician with payments.view')).toEqual({ ...NONE, a: true });
    // The branch-held see only their branch's money.
    expect(await timeline(admin, 'branch admin')).toEqual({ a: true, b: true, desk: true });
    expect(await timeline(salesAdmin, 'sales admin')).toEqual({ a: false, b: false, desk: false });
  });

  it('G: keeps the mark through a search, answers empty pages and periods, and exports', async () => {
    const { ticketNo } = await read(org, `/services/${tickets.b}`);
    expect(await timeline(finance, 'finance search', `?q=%23${ticketNo}`)).toEqual({ b: false });
    expect(await read(finance, '/billing/timeline?page=9')).toEqual([]);
    expect(await read(finance, '/billing/timeline?from=2001-01-01&to=2001-01-31')).toEqual([]);
    const csv = await get(finance, '/billing/timeline/export');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(`Ticket #${ticketNo}`);
  });

  it('G: marks every ticket on a plan without the service desk', async () => {
    await onPlanWithout(['service'], async () => {
      expect(await timeline(org, 'org, no service desk')).toEqual(NONE);
      expect(await timeline(finance, 'finance, no service desk')).toEqual(NONE);
      expect(await status(org, `/services/${tickets.a}`)).toBe(402);
      expect(await status(org, '/dashboard/service-desk')).toBe(402); // the desk itself is gone with the plan
    });
    expect(await timeline(org, 'org, plan back')).toEqual(ALL);
  });
});

describe('H. the dashboard’s recent activity', () => {
  // The screen links a line about these records (frontend dashboard/layout/pieces.tsx useActivityOpen).
  const PAGE_OF = { Lead: '/leads', Service: '/services', Customer: '/customers', BillingDoc: '/billing/docs', Project: '/projects' };
  const SEE = ['dashboard.view', 'audit.view', 'leads.view', 'customers.view', 'services.view', 'billing.view', 'projects.view'];
  let mine, branchWide, bare, records, projects;

  beforeAll(async () => {
    mine = await custom(SEE);
    branchWide = await custom(SEE, 'branch');
    bare = await custom(['dashboard.view', 'audit.view']);
    const lead = async (firstName, assigneeId) => (await send(org, '/leads', { firstName, phone: phone(), assigneeId }, { branch: avadi })).id;
    const custG = await customer('Activity Guindy', guindy);
    const leadGone = await lead('Gone', mine.id);
    await send(org, `/leads/${leadGone}`, {}, { method: 'delete' });
    records = {
      leadMine: ['Lead', await lead('Mine', mine.id)],
      leadTheirs: ['Lead', await lead('Theirs', org.user.id)],
      leadGone: ['Lead', leadGone],
      ticketMine: ['Service', await ticket(avadi, mine.id)],
      ticketTheirs: ['Service', await ticket(avadi, techB.id)],
      custShared: ['Customer', shared],
      custG: ['Customer', custG],
      docA: ['BillingDoc', await bill(shared, 'invoice', avadi)],
      docG: ['BillingDoc', await bill(shared, 'invoice', guindy)],
    };
    const project = async (name, memberIds) => (await send(org, '/projects', { name, memberIds })).id;
    projects = { projectMine: ['Project', await project('Ours', [mine.id])], projectTheirs: ['Project', await project('Not ours', [])] };
  });

  /** Writes these lines as the company's only activity (the dashboard shows the latest twelve). */
  const log = async (lines) => {
    const tenantId = org.user.tenantId;
    await AuditLog.deleteMany({ tenantId });
    await AuditLog.create(Object.entries(lines).map(([summary, [entity, entityId]]) => ({ tenantId, userName: 'Someone', action: `${entity.toLowerCase()}.update`, entity, entityId, summary })));
  };
  const activity = async (who) => (await read(who, '/dashboard')).activity;
  /** Each line checked against its record's own GET; returns the names of the lines left without a link. */
  const check = async (who, label, lines) => {
    const got = await activity(who);
    expect(got.map((a) => a.summary).sort(), label).toEqual(Object.keys(lines).sort());
    const seen = {};
    for (const a of got) {
      const [entity, id] = lines[a.summary];
      if (!PAGE_OF[entity] || !id) { expect('open' in a, `${label} ${a.summary}`).toBe(false); continue; }
      expect(a).toMatchObject({ entity, entityId: id });
      seen[a.summary] = await agrees(who, `${PAGE_OF[entity]}/${id}`, a, `${label} ${a.summary}`);
    }
    return closedOf(seen);
  };
  /** The record lines plus two that name no page: one without a record id, one about a role. */
  const lines = () => ({ ...records, noRecord: ['Lead', undefined], roleLine: ['Role', newId()] });

  it('marks the records outside the reader’s own, branch or permissions, and only deleted ones for a company-wide login', async () => {
    const all = lines();
    await log(all);
    // Company-wide logins: only the deleted record's line is left without a link.
    const everything = await activity(org);
    expect(everything).toHaveLength(Object.keys(all).length);
    expect(everything.filter((a) => 'open' in a).map((a) => [a.summary, a.open])).toEqual([['leadGone', false]]);
    expect(await check(mine, 'own records', all)).toEqual(['leadGone', 'leadTheirs', 'ticketTheirs']);
    expect(await check(branchWide, 'one branch', all)).toEqual(['custG', 'docG', 'leadGone', 'leadTheirs']);
    expect(await check(bare, 'audit.view only', all)).toEqual(Object.keys(records).sort());
  });

  it('marks the lines of a module the plan lacks, as those pages answer 402', async () => {
    const all = lines();
    await log(all);
    await onPlanWithout(['leads', 'service', 'billing'], async () => {
      expect(await check(mine, 'plan without three modules', all)).toEqual(['docA', 'docG', 'leadGone', 'leadMine', 'leadTheirs', 'ticketMine', 'ticketTheirs']);
      for (const [entity, id] of [records.leadMine, records.ticketMine, records.docA]) expect(await status(mine, `${PAGE_OF[entity]}/${id}`)).toBe(402);
    });
  });

  it('answers with no activity at all, and with lines that name no record', async () => {
    await AuditLog.deleteMany({ tenantId: org.user.tenantId });
    expect(await activity(mine)).toEqual([]);
    await log({ noRecord: ['Lead', undefined], roleLine: ['Role', newId()] });
    expect((await activity(mine)).map((a) => 'open' in a)).toEqual([false, false]);
  });

  it('takes the link off a project notice once the login is no longer on the project', async () => {
    const id = (await send(org, '/projects', { name: 'Leaving', memberIds: [mine.id] })).id;
    const other = projects.projectTheirs[1];
    await Notification.create([`/projects/${id}?tab=tasks`, `/projects/${other}`].map((link) => ({ tenantId: org.user.tenantId, userId: mine.id, type: 'mango.rule', title: 'Project notice', body: link, link })));
    const links = async () => Object.fromEntries((await read(mine, '/notifications')).items.filter((n) => n.title === 'Project notice').map((n) => [n.body, n.link]));
    expect(await links()).toEqual({ [`/projects/${id}?tab=tasks`]: `/projects/${id}?tab=tasks`, [`/projects/${other}`]: undefined });
    await send(org, `/projects/${id}/members`, { remove: [mine.id] });
    expect(await status(mine, `/projects/${id}`)).toBe(404);
    expect(await links()).toEqual({ [`/projects/${id}?tab=tasks`]: undefined, [`/projects/${other}`]: undefined });
  });

  // The screen links a project line too, and a project has a record scope of its own (manager, creator or team).
  it('marks a project the login cannot open', async () => {
    await log(projects);
    expect(await status(mine, `/projects/${projects.projectTheirs[1]}`)).toBe(404);
    expect(await check(mine, 'own records', projects)).toEqual(['projectTheirs']);
  });
});
