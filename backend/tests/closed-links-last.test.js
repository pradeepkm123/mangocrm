// The newest "no link that only answers not found or forbidden" changes, each tried from both sides: the login that
// cannot open the record gets the mark (or no link), and a login that can open it does not. Covered: the ageing
// report, the action list and the payment risk forecast for a customer out of reach; discount requests, material
// requests, material issues and the guide for a ticket out of reach; a WhatsApp chat linked to another branch's lead;
// and a stored chat notice. Every mark is checked against what the record's own GET answers the same login. The last
// group walks other places that draw a link from the same rows.
import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, Tenant } from '../src/models/index.js';
import { FEATURES } from '../src/config/permissions.js';

useTestApp();

const V = '/api/v1';
const newId = () => String(new mongoose.Types.ObjectId());
const ymd = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 864e5));
let seq = 0;
const phone = () => `95${String(Date.now() % 1e6).padStart(6, '0')}${String(++seq % 100).padStart(2, '0')}`;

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

let org, avadi, guindy, admin, salesAdmin, finance, sellerA, sellerB, techA, techB, techG, shared;
let roleNo = 0;

/** A member (of Avadi) on a role of the company's own, made the way Roles & features makes it. */
const custom = async (permissions, scope = 'own') => {
  const { key } = await send(org, '/roles', { name: `Last ${++roleNo}`, permissions, scope });
  return addMember(org, key, { branchId: avadi });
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

beforeAll(async () => {
  org = await newOrg('ClosedLast');
  await setOrgPlan(org, 'enterprise');
  avadi = (await send(org, '/branches', { name: 'Avadi', code: 'AVD' })).id;
  guindy = (await send(org, '/branches', { name: 'Guindy', code: 'GDY' })).id;
  admin = await addMember(org, 'branch_admin', { branchId: avadi });
  salesAdmin = await addMember(org, 'sales_admin', { branchId: avadi });
  finance = await addMember(org, 'finance');
  sellerA = await addMember(org, 'sales_executive', { branchId: avadi });
  sellerB = await addMember(org, 'sales_executive', { branchId: avadi });
  techA = await addMember(org, 'technician', { branchId: avadi });
  techB = await addMember(org, 'technician', { branchId: avadi });
  techG = await addMember(org, 'technician', { branchId: guindy });
  await send(org, '/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: 'Closed Last Pvt Ltd' }, { method: 'patch' });
  shared = await customer('Lakshmi Stores'); // no branch: every branch's
});

describe('changes 1, 2 and 3: money owed by a customer the login cannot read', () => {
  const ids = {}; // fixture name → customer id
  const bills = {}; // invoice id → fixture name
  const ALL = ['avadi', 'gone', 'goneFar', 'guindy', 'shared'];
  /** "gone" (Avadi) and "goneFar" (Guindy) are archived while they still owe. */
  const ARCHIVED = ['gone', 'goneFar'];
  /** The logins held to Avadi: neither of Guindy's two customers is theirs to read. */
  const HELD = ['admin', 'salesAdmin', 'billingBranch'];
  let logins;

  const owe = async (name, branch) => {
    const doc = await send(org, '/billing/docs', { type: 'invoice', customerId: ids[name], date: ymd(-60), dueDate: ymd(-40), items: [line()] }, { branch });
    bills[doc.id] = name;
  };
  const statement = (name) => `/billing/ledger/customer/${ids[name]}`;

  beforeAll(async () => {
    Object.assign(ids, { shared, avadi: await customer('Avadi Buyer', avadi), guindy: await customer('Guindy Buyer', guindy), gone: await customer('Gone Buyer', avadi), goneFar: await customer('Gone Far Buyer', guindy) });
    for (const name of ALL) await owe(name, avadi);
    for (const name of ['shared', 'avadi', 'guindy']) await owe(name, guindy); // what Super Admin sees while viewing Guindy
    for (const name of ARCHIVED) await send(org, `/customers/${ids[name]}`, {}, { method: 'delete' });
    // billing.view alone (no customers.view): the statement still opens for these, the customer page does not.
    const billingOnly = await custom(['billing.view']);
    const billingBranch = await custom(['billing.view'], 'branch');
    logins = { org, finance, admin, salesAdmin, sellerA, billingOnly, billingBranch };
  });

  it('1. ageing marks a receivable row exactly when its statement does not open, and keeps its name and figures', async () => {
    const whole = (await read(org, '/finance/aging?limit=100')).items;
    const wrong = [];
    for (const [label, who] of Object.entries(logins)) {
      const { items } = await read(who, '/finance/aging?limit=100');
      const seen = {};
      for (const r of items) {
        const name = nameIn(ids, r.customerId);
        const open = await opens(who, statement(name));
        seen[name] = open;
        if ((r.open === false) === open) wrong.push(`${label} ${name}: statement ${open ? 'opens' : 'is refused'}, row ${r.open === false ? 'marked' : 'not marked'}`);
        expect(r.name, `${label} ${name}`).toBe(whole.find((x) => x.customerId === r.customerId).name);
        expect(r.name).not.toBe('—');
        expect(r.total, `${label} ${name}`).toBeGreaterThan(0);
        // "archived" says why the record is gone while the statement still opens.
        expect(r.archived, `${label} ${name}`).toBe(ARCHIVED.includes(name) && open ? true : undefined);
      }
      expect(Object.keys(seen).sort(), label).toEqual(ALL);
      expect(closedOf(seen), label).toEqual(HELD.includes(label) ? ['goneFar', 'guindy'] : []);
    }
    // Super Admin viewing Guindy: rows of Guindy's bills, and every one of those customers opens.
    const viewed = (await read(org, '/finance/aging?limit=100', guindy)).items;
    const seen = {};
    for (const r of viewed) seen[nameIn(ids, r.customerId)] = await agrees(org, statement(nameIn(ids, r.customerId)), r, 'org viewing Guindy', guindy);
    expect(seen).toEqual({ shared: true, avadi: true, guindy: true });
    expect(wrong).toEqual([]);
  });

  it('1. the to-do the screen leaves off a marked row is one the server refuses, and any other row takes one', async () => {
    const tried = [];
    for (const [label, who] of Object.entries({ org, finance, admin, salesAdmin, sellerA })) {
      if (who !== org && !(await read(org, `/users/${who.id}/features`)).effective.includes('tasks.create')) continue;
      const { items } = await read(who, '/finance/aging?limit=100');
      for (const r of items) {
        const res = await api.post(`${V}/tasks`).set(who.auth).send({ title: `Collect from ${r.name}`, date: ymd(1), related: { kind: 'customer', id: r.customerId } });
        expect(res.status, `${label} ${r.name} ${JSON.stringify(res.body.error || {})}`).toBe(r.open === false || r.archived ? 400 : 201);
      }
      tried.push(label);
    }
    expect(tried).toEqual(expect.arrayContaining(['org', 'salesAdmin', 'sellerA']));
  });

  it('2. the action list sends an overdue invoice to the statement when it opens, and else to the invoice', async () => {
    const wrong = [];
    for (const [label, who] of Object.entries(logins)) {
      const { items } = await read(who, '/actions?source=overdue_invoice&limit=100');
      expect(items.length, label).toBeGreaterThanOrEqual(ALL.length);
      const seen = {};
      for (const a of items) {
        const name = bills[a.id];
        const open = await opens(who, statement(name));
        if (a.link !== (open ? statement(name) : `/billing/${a.id}`)) wrong.push(`${label} ${name}: statement ${open ? 'opens' : 'is refused'}, item leads to ${a.link.startsWith('/billing/ledger/') ? 'the statement' : 'the invoice'}`);
        // Wherever it leads has to open.
        if (a.link.startsWith('/billing/ledger/')) expect(open, `${label} ${name}: a statement link that is refused`).toBe(true);
        else expect(await status(who, `/billing/docs/${a.id}`), `${label} ${name}: the invoice itself`).toBe(200);
        seen[name] = open;
      }
      expect(Object.keys(seen).sort(), label).toEqual(ALL);
    }
    expect(wrong).toEqual([]);
  });

  it('3. payment risk, and Mango’s answer from it, link a customer only where the customer page opens', async () => {
    // An archived record is closed to everyone, Guindy's to a login held to Avadi, and with billing.view but no
    // customers.view every customer page answers 403.
    const held = ['gone', 'goneFar', 'guindy'];
    const closedPages = { org: ARCHIVED, finance: ARCHIVED, admin: held, salesAdmin: held, sellerA: ARCHIVED, billingOnly: ALL, billingBranch: ALL };
    for (const [label, who] of Object.entries(logins)) {
      const { items } = await read(who, '/forecast/payments');
      const seen = {};
      for (const c of items) {
        const name = nameIn(ids, c.customerId);
        seen[name] = await agrees(who, `/customers/${c.customerId}`, c, `${label} ${name}`);
        expect(c.level, `${label} ${name}: late enough to be in Mango's answer`).not.toBe('low');
      }
      expect(Object.keys(seen).sort(), label).toEqual(ALL);
      expect(closedOf(seen), label).toEqual(closedPages[label]);

      const answer = await send(who, '/assist/run', { skill: 'forecast.payments', args: {} });
      expect(answer.rows.length, label).toBe(items.length);
      for (const row of answer.rows) {
        const c = items.find((x) => x.name === row.title);
        expect(row.to, `${label} ${row.title}`).toBe(c.open === false ? undefined : `/customers/${c.customerId}`);
      }
    }
  });
});

describe('change 4: discount requests, material requests and material issues of a ticket the login cannot open', () => {
  const tickets = {}; // fixture name → ticket id
  const issues = {}; // fixture name → material issue id
  let cam, desk;

  /** An Avadi ticket: Guindy's technician on it puts it out of the Avadi Admin staff's reach, Avadi's does not. */
  const ticket = async (name, tech) => {
    tickets[name] = (await send(org, '/services', { customerId: shared, issueType: 'Repair', technicianId: tech.id, charges: 1000 }, { branch: avadi })).id;
    return tickets[name];
  };
  /** Material given for the job and not used: "Work done" raises the material issue. */
  const missing = async (name, tech, qty = 2) => {
    const id = await ticket(name, tech);
    await send(org, `/services/${id}/materials`, { items: [{ productId: cam, qty }] });
    await send(tech, `/services/${id}/start`, {});
    await send(tech, `/services/${id}/done`, { resolution: 'Fixed' });
    issues[name] = (await read(org, '/mat-issues')).data.find((i) => i.serviceId.id === id).id;
  };
  /** ticket name → opens, over the issue rows as they come over the wire. */
  const issueRows = async (who, label, query = '', branch = undefined) => {
    const res = await get(who, `/mat-issues${query}`, branch);
    expect(res.status, `${label} ${JSON.stringify(res.body.error || {})}`).toBe(200);
    const seen = {};
    for (const i of JSON.parse(res.text).data.data) {
      const name = nameIn(tickets, i.serviceId.id);
      const open = await opens(who, `/services/${i.serviceId.id}`, branch);
      if (open) expect(Object.keys(i.serviceId), `${label} ${name}`).not.toContain('open');
      else expect(i.serviceId.open, `${label} ${name}: the ticket does not open and is not marked`).toBe(false);
      // The rest of the ticket and of the row stays.
      expect(i.serviceId, `${label} ${name}`).toMatchObject({ id: tickets[name], ticketNo: i.ticketNo, issueType: 'Repair', status: expect.any(String) });
      expect(Object.keys(i)).not.toContain('open');
      seen[name] = open;
    }
    return seen;
  };
  const guide = async (who, label) => {
    const g = await read(who, '/guide/today');
    expect(g.partial, `${label}: no source of the guide failed`).toEqual([]);
    return g.items;
  };
  const guided = (items, kind) => items.filter((i) => i.kind === kind).map((i) => nameIn(i.record.type === 'issue' ? issues : tickets, i.record.id)).sort();

  beforeAll(async () => {
    cam = (await send(org, '/products', { name: 'Dome camera', price: 1000, gstRate: 18, trackStock: true, openingStock: 100 })).id;
    // Gives out parts and decides discounts, but has no services.view: no ticket page opens for it.
    desk = await custom(['materials.approve', 'services.assign'], 'all');

    for (const [name, tech] of [['farAsk', techG], ['nearAsk', techA]]) {
      const id = await ticket(name, tech);
      await send(tech, `/services/${id}/discount-request`, { amount: 100, reason: 'Old customer' });
      await send(tech, `/services/${id}/materials/request`, { items: [{ productId: cam, qty: 1 }] });
    }
    await missing('far', techG);
    await missing('near', techA);
    // Handed to another engineer once the missing part was back.
    await missing('hand', techA, 1);
    await send(org, `/mat-issues/${issues.hand}/receive`, { qty: 1 });
    await send(org, `/services/${tickets.hand}/assign`, { technicianId: techB.id });
  });

  it('the two ticket kinds are as described: the Avadi Admin staff opens one and not the other', async () => {
    for (const [name, want] of [['farAsk', false], ['nearAsk', true], ['far', false], ['near', true], ['hand', true]]) {
      expect(await opens(admin, `/services/${tickets[name]}`), name).toBe(want);
    }
  });

  it('marks a pending discount request and a material request whose ticket does not open', async () => {
    for (const [label, who, closed] of [['org', org, []], ['admin staff', admin, ['farAsk']], ['desk without services.view', desk, ['farAsk', 'nearAsk']]]) {
      for (const path of ['/discount-requests', '/mat-requests']) {
        const rows = await read(who, path);
        const seen = {};
        for (const r of rows) {
          const name = nameIn(tickets, r.serviceId);
          seen[name] = await agrees(who, `/services/${r.serviceId}`, r, `${label} ${path} ${name}`);
          expect(r.ticketNo, `${label} ${path}`).toBeGreaterThan(0);
        }
        expect(Object.keys(seen).sort(), `${label} ${path}`).toEqual(['farAsk', 'nearAsk']);
        expect(closedOf(seen), `${label} ${path}`).toEqual(closed);
      }
    }
  });

  it('puts serviceId.open false in the JSON of /mat-issues for a ticket that does not open, and only then', async () => {
    expect(await issueRows(org, 'org')).toEqual({ far: true, near: true });
    expect(await issueRows(org, 'org viewing Avadi', '', avadi)).toEqual({ far: true, near: true });
    expect(await issueRows(admin, 'admin staff')).toEqual({ far: false, near: true });
    expect(await issueRows(admin, 'admin staff searching', '?q=Dome')).toEqual({ far: false, near: true });
    expect(await issueRows(desk, 'desk without services.view')).toEqual({ far: false, near: false });
    expect(await issueRows(techG, 'Guindy technician')).toEqual({ far: true });
    expect(await issueRows(techA, 'technician A')).toEqual({ near: true });
    // Closed ones: the ticket of the third is someone else's job now.
    expect(await issueRows(org, 'org, closed', '?status=closed')).toEqual({ hand: true });
    expect(await issueRows(admin, 'admin staff, closed', '?status=closed')).toEqual({ hand: true });
    expect(await issueRows(techA, 'technician A, closed', '?status=closed')).toEqual({ hand: false });
    expect(await issueRows(desk, 'desk, closed', '?status=closed')).toEqual({ hand: false });
  });

  it('the guide drops the discount and parts items the login could not act on, and keeps the rest', async () => {
    for (const [label, who, mine] of [['org', org, ['farAsk', 'nearAsk']], ['admin staff', admin, ['nearAsk']], ['desk', desk, []]]) {
      const items = await guide(who, label);
      expect(guided(items, 'discount-decide'), label).toEqual(mine);
      expect(guided(items, 'parts-issue'), label).toEqual(mine);
      for (const i of items) {
        const m = /^\/services\/([a-f0-9]{24})/.exec(i.action.to);
        if (m) expect(await status(who, `/services/${m[1]}`), `${label} ${i.key}`).toBe(200);
      }
    }
    // The parts to explain are the crew's own, whether or not anyone else opens the ticket.
    expect(guided(await guide(techG, 'Guindy technician'), 'issue-explain')).toEqual(['far']);
    expect(guided(await guide(techA, 'technician A'), 'issue-explain')).toEqual(['near']);
  });

  it('the guide still lists a missing part to settle, and deciding it works though its ticket does not open', async () => {
    await send(techG, `/mat-issues/${issues.far}/reason`, { kind: 'lost', note: 'Left at the site' });
    await send(techA, `/mat-issues/${issues.near}/reason`, { kind: 'lost', note: 'Left at the site' });
    for (const [label, who] of [['org', org], ['admin staff', admin], ['desk', desk]]) {
      const items = await guide(who, label);
      expect(guided(items, 'issue-decide'), label).toEqual(['far', 'near']);
      for (const i of items.filter((x) => x.kind === 'issue-decide')) expect(i.action.to).toBe('/issues');
    }
    const decided = await api.post(`${V}/mat-issues/${issues.far}/decide`).set(admin.auth).send({ action: 'write_off' });
    expect(decided.status, JSON.stringify(decided.body.error || {})).toBe(200);
    expect(await issueRows(admin, 'admin staff, closed', '?status=closed')).toEqual({ far: false, hand: true });
    expect(await issueRows(admin, 'admin staff, open')).toEqual({ near: true });
  });
});

describe('change 5: a chat linked to a lead of another branch', () => {
  let numberId, leadA, leadG, chatOnly, chatOnlyBranch;

  const lead = async (firstName, branch, extra = {}) => send(org, '/leads', { firstName, phone: phone(), ...extra }, { branch });
  const patch = (who, id, body) => send(who, `/whatsapp/threads/${id}`, body, { method: 'patch' });
  /** A chat with this number, left unassigned so everyone on the number reads the same one. */
  const chat = async (to = phone()) => {
    const t = await send(org, '/whatsapp/threads', { numberId, phone: to });
    await patch(org, t.id, { assigneeId: null });
    return t.id;
  };
  const thread = async (who, id) => (await read(who, `/whatsapp/threads/${id}`)).thread;
  const makeLead = (who, id) => api.post(`${V}/whatsapp/threads/${id}/lead`).set(who.auth).send({ firstName: 'Again' });

  beforeAll(async () => {
    numberId = (await send(org, '/whatsapp/numbers', { label: 'Shop five' })).id;
    leadA = await lead('Anitha', avadi, { assigneeId: sellerA.id });
    leadG = await lead('Gopi', guindy);
    // Reads the chats but no lead: one held to no branch, one held to Avadi.
    chatOnly = await custom(['whatsapp.view', 'whatsapp.send']);
    chatOnlyBranch = await custom(['whatsapp.view', 'whatsapp.send'], 'branch');
  });

  it('says so only to a login that cannot read the lead at all, and refuses it a second lead', async () => {
    const to = phone();
    const id = await chat(to);
    await patch(org, id, { leadId: leadG.id });
    expect(await status(admin, `/leads/${leadG.id}`)).toBe(404);
    const held = await thread(admin, id);
    expect(held.lead).toBeNull();
    expect(held.leadElsewhere).toBe(true);
    // Read, though not always opened: the lead is named (marked where its page is refused) and nothing is said of "elsewhere".
    for (const [label, who] of [['org', org], ['sales staff', sellerA], ['chat only', chatOnly]]) {
      const th = await thread(who, id);
      expect(th.lead?.id, label).toBe(leadG.id);
      expect(Object.keys(th), label).not.toContain('leadElsewhere');
      await agrees(who, `/leads/${leadG.id}`, th.lead, label);
    }
    expect((await thread(chatOnlyBranch, id)).leadElsewhere).toBe(true);

    const res = await makeLead(admin, id);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect((await thread(org, id)).lead.id).toBe(leadG.id);
    // Also on the chat as answered after a change, and on "start a chat" with the same number.
    expect((await patch(admin, id, { status: 'closed' })).leadElsewhere).toBe(true);
    const again = await send(admin, '/whatsapp/threads', { numberId, phone: to });
    expect([again.id, again.leadElsewhere]).toEqual([id, true]);
    // Taken off the chat: a lead may be made again.
    await patch(org, id, { leadId: null });
    expect(Object.keys(await thread(admin, id))).not.toContain('leadElsewhere');
  });

  it('says nothing of it for a lead the login reads, a chat with no lead, or a deleted lead', async () => {
    const own = await chat();
    await patch(org, own, { leadId: leadA.id });
    const bare = await chat();
    const gone = await lead('Gone', guindy);
    const deleted = await chat();
    await patch(org, deleted, { leadId: gone.id });
    await send(org, `/leads/${gone.id}`, {}, { method: 'delete' });

    for (const [label, who] of [['org', org], ['admin staff', admin], ['sales staff', sellerA], ['chat only, branch', chatOnlyBranch]]) {
      expect((await thread(who, own)).lead?.id, label).toBe(leadA.id);
      expect((await thread(who, bare)).lead, label).toBeNull();
      for (const id of [own, bare, deleted]) expect(Object.keys(await thread(who, id)), label).not.toContain('leadElsewhere');
    }
    const res = await makeLead(admin, deleted);
    expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
  });
});

describe('change 6: a stored chat notice keeps its link only while the chat is the login’s to see', () => {
  let numberId, manager;

  const assign = (id, assigneeId) => send(org, `/whatsapp/threads/${id}`, { assigneeId }, { method: 'patch' });
  const chatFor = async (who) => {
    const t = await send(org, '/whatsapp/threads', { numberId, phone: phone() });
    await assign(t.id, who.id);
    return t.id;
  };
  const bell = async (who) => {
    const { items, unread } = await read(who, '/notifications');
    expect(items.length).toBeLessThan(50);
    expect(unread, 'taking a link off does not change the count').toBe(items.filter((n) => !n.readAt).length);
    return items;
  };
  const noticeOf = async (who, id) => (await bell(who)).find((n) => n.link === `/whatsapp?t=${id}`).id;
  /** Checks the stored notice against the chat's own GET, and says whether the chat opens. */
  const linked = async (who, noticeId, threadId, what) => {
    const open = await opens(who, `/whatsapp/threads/${threadId}`);
    const n = (await bell(who)).find((x) => x.id === noticeId);
    expect(n, `${what}: the notice stays`).toBeTruthy();
    expect(n.link, `${what}: the chat ${open ? 'opens' : 'does not open'}`).toBe(open ? `/whatsapp?t=${threadId}` : undefined);
    return open;
  };
  const number = (body) => send(org, `/whatsapp/numbers/${numberId}`, body, { method: 'patch' });
  const visibility = (chatVisibility) => send(org, '/whatsapp/settings', { chatVisibility }, { method: 'put' });

  beforeAll(async () => {
    numberId = (await send(org, '/whatsapp/numbers', { label: 'Shop six' })).id;
    manager = await custom(['whatsapp.view', 'whatsapp.send', 'whatsapp.manage']);
  });

  it('goes once the chat is given to someone else, and returns once nobody holds the chat', async () => {
    const t = await chatFor(sellerA);
    const mine = await noticeOf(sellerA, t);
    expect(await linked(sellerA, mine, t, 'own chat')).toBe(true);
    await assign(t, sellerB.id);
    expect(await linked(sellerA, mine, t, 'given to a colleague')).toBe(false);
    expect(await linked(sellerB, await noticeOf(sellerB, t), t, 'the new holder')).toBe(true);
    await assign(t, null);
    expect(await linked(sellerA, mine, t, 'nobody holds it')).toBe(true);
  });

  it('stays for a helper still on the chat, and for a WhatsApp manager', async () => {
    const t = await chatFor(sellerA);
    const mine = await noticeOf(sellerA, t);
    await send(org, `/whatsapp/threads/${t}`, { handlerIds: [sellerB.id, sellerA.id] }, { method: 'patch' });
    expect(await linked(sellerA, mine, t, 'now a helper')).toBe(true);
    const m = await chatFor(manager);
    const theirs = await noticeOf(manager, m);
    await assign(m, sellerA.id);
    expect(await linked(manager, theirs, m, 'manager, chat given away')).toBe(true);
  });

  it('goes when the number is closed to the login or switched off, and returns with it', async () => {
    const t = await chatFor(sellerA);
    const mine = await noticeOf(sellerA, t);
    await number({ access: 'selected', memberIds: [sellerB.id] });
    expect(await linked(sellerA, mine, t, 'not on the number')).toBe(false);
    await number({ access: 'selected', memberIds: [sellerA.id] });
    expect(await linked(sellerA, mine, t, 'on the number')).toBe(true);
    await number({ enabled: false });
    expect(await linked(sellerA, mine, t, 'number switched off')).toBe(false);
    await number({ enabled: true, access: 'everyone' });
    expect(await linked(sellerA, mine, t, 'open to everyone again')).toBe(true);
  });

  it('follows the company’s chat visibility setting', async () => {
    const t = await chatFor(sellerA);
    const mine = await noticeOf(sellerA, t);
    await assign(t, sellerB.id);
    await visibility('all');
    expect(await linked(sellerA, mine, t, 'everyone sees all chats')).toBe(true);
    await visibility('mine');
    expect(await linked(sellerA, mine, t, 'only own chats')).toBe(false);
    await assign(t, null);
    expect(await linked(sellerA, mine, t, 'only own chats, an unassigned one')).toBe(false);
    await visibility('mine_new');
    expect(await linked(sellerA, mine, t, 'own and unassigned')).toBe(true);
  });

  it('treats a customer-message notice the same, leaves the inbox link alone, and drops the link without WhatsApp in the plan', async () => {
    const mine = await chatFor(sellerA);
    const theirs = await chatFor(sellerB);
    const links = [`/whatsapp?t=${mine}`, `/whatsapp?t=${mine}&from=bell`, `/whatsapp?t=${theirs}`, `/whatsapp?t=${theirs}&from=bell`, `/whatsapp?t=${newId()}`, '/whatsapp'];
    for (const link of links) await Notification.create({ tenantId: org.user.tenantId, userId: sellerA.id, type: 'whatsapp.message', title: 'Stored', body: link, link });
    const stored = async () => Object.fromEntries((await bell(sellerA)).filter((n) => n.title === 'Stored').map((n) => [n.body, n.link ?? null]));
    expect(await stored()).toEqual({ [links[0]]: links[0], [links[1]]: links[1], [links[2]]: null, [links[3]]: null, [links[4]]: null, [links[5]]: links[5] });
    await onPlanWithout(['whatsapp'], async () => {
      expect(await status(sellerA, `/whatsapp/threads/${mine}`)).toBe(402);
      for (const n of await bell(sellerA)) expect(n.link || '').not.toMatch(/^\/whatsapp\?t=/);
    });
    expect((await stored())[links[0]]).toBe(links[0]);
  });
});

// Not among the six changes: other places that draw a link from the same rows. Each expects what the goal asks (a row
// that cannot be opened is marked or carries no link).
describe('beyond the listed changes: other screens that link the same rows', () => {
  let goneDealer, farDealer;

  beforeAll(async () => {
    const dealer = async (name, branch) => {
      const id = await customer(name, branch);
      await send(org, '/partners/network', { customerId: id, kind: 'dealer' });
      await send(org, '/billing/docs', { type: 'invoice', customerId: id, date: ymd(-60), dueDate: ymd(-40), items: [line()] }, { branch: avadi });
      return id;
    };
    goneDealer = await dealer('Gone Dealer', avadi);
    farDealer = await dealer('Far Dealer', guindy);
    await send(org, `/customers/${goneDealer}`, {}, { method: 'delete' });
  });

  it('Reports centre, accounts receivable: no statement link on a partner whose statement does not open', async () => {
    const dead = [];
    for (const [label, who] of [['org', org], ['sales admin', salesAdmin]]) {
      const report = await read(who, '/network-reports/receivables');
      for (const row of report.rows.filter((r) => r.link)) {
        if (!(await opens(who, row.link))) dead.push(`${label}: ${row.name}`);
      }
    }
    expect(dead).toEqual([]);
  });

  it('Finance, credit accounts: a company account whose statement does not open says so (the screen shows "Ledger" on every one)', async () => {
    const dead = [];
    for (const [label, who] of [['org', org], ['sales admin', salesAdmin]]) {
      const { items } = await read(who, '/finance/credit-accounts?limit=100');
      const rows = items.filter((a) => a.kind === 'company');
      expect(rows.map((a) => a.customerId), label).toEqual(expect.arrayContaining([goneDealer, farDealer]));
      for (const a of rows) {
        if (!(await opens(who, `/billing/ledger/customer/${a.customerId}`)) && a.open !== false) dead.push(`${label}: ${a.party.name}`);
      }
    }
    expect(dead).toEqual([]);
  });

  it('ageing, payables: a role with purchases.view but not vendors.view gets no statement link it is refused', async () => {
    const vendor = (await send(org, '/billing/vendors', { name: 'Lens Supplier', phone: phone() })).id;
    await send(org, '/billing/purchases', { vendorId: vendor, billNo: 'LS-1', items: [line()] }, { branch: avadi });
    const buyer = await custom(['billing.view', 'purchases.view']);
    const { items } = await read(buyer, '/finance/aging?side=payable&limit=100');
    expect(items.map((r) => r.vendorId)).toContain(vendor);
    for (const r of items) {
      // The screen draws "Statement" to /billing/ledger/vendor/<id> unless the row is marked.
      if (r.open !== false) expect(await status(buyer, `/billing/ledger/vendor/${r.vendorId}`), r.name).toBe(200);
    }
  });
});
