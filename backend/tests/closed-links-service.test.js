// A screen can name a record its reader may not open: another person's lead, another crew's ticket or warranty
// case, another branch's record, a module the plan lacks. The server marks it (`open: false`, `readable: false`,
// `canOpen: false`) so the screen shows the name without a link that only leads to an error. Covered here: the
// customer page, a ticket's past visits, the warranty cases on a ticket and the tickets a warranty case names.
// Every mark is checked against what the record's own GET endpoint answers the same login.
import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Tenant } from '../src/models/index.js';

useTestApp();

const V = '/api/v1';
let seq = 0;
const phone = () => `96${String(Date.now() % 1e6).padStart(6, '0')}${String(++seq).padStart(2, '0')}`;

/** `who` is an organization's Super Admin or one of its members. */
const status = async (who, path) => (await api.get(`${V}${path}`).set(who.auth)).status;
const read = async (who, path, headers = {}) => {
  const res = await api.get(`${V}${path}`).set(who.auth).set(headers);
  expect(res.status, `GET ${path} ${JSON.stringify(res.body.error || {})}`).toBe(200);
  return res.body.data;
};
const send = async (who, path, body, branch) => {
  const res = await api.post(`${V}${path}`).set(who.auth).set(branch ? { 'X-Branch': branch } : {}).send(body);
  expect(res.status, `POST ${path} ${JSON.stringify(res.body.error || {})}`).toBeLessThan(300);
  return res.body.data;
};
const drop = async (who, path) => expect((await api.delete(`${V}${path}`).set(who.auth)).status, `DELETE ${path}`).toBeLessThan(300);

/** The fixtures' names for the rows of a response, sorted; `closed` keeps only the rows carrying `flag: false`. */
const names = (group, rows) => rows.map((r) => Object.keys(group).find((k) => group[k].id === r.id) || r.id).sort();
const closed = (group, rows, flag = 'open') => names(group, rows.filter((r) => r[flag] === false));

describe('records a login cannot open are marked', () => {
  let org, A, G, admin, desk, tech2, techG, seller, sellerG, money, reader, cust;
  const leads = {};
  const tickets = {};
  const cases = {};

  const grant = async (who, permission) => {
    const mine = (await read(who, '/auth/me')).permissions;
    const res = await api.put(`${V}/users/${who.id}/features`).set(org.auth).send({ permissions: [...mine, permission] });
    expect(res.status, JSON.stringify(res.body.error || {})).toBe(200);
  };

  beforeAll(async () => {
    org = await newOrg('ClosedLinks');
    await setOrgPlan(org, 'enterprise');
    A = (await send(org, '/branches', { name: 'Avadi', code: 'AVD' })).id;
    G = (await send(org, '/branches', { name: 'Guindy', code: 'GDY' })).id;
    admin = await addMember(org, 'branch_admin', { branchId: A });
    desk = await addMember(org, 'technician', { branchId: A });
    tech2 = await addMember(org, 'technician', { branchId: A });
    techG = await addMember(org, 'technician', { branchId: G });
    seller = await addMember(org, 'sales_executive', { branchId: A });
    sellerG = await addMember(org, 'sales_executive', { branchId: G });
    money = await addMember(org, 'finance');
    reader = await addMember(org, 'finance');
    await grant(desk, 'leads.view'); // own records only, with both leads and tickets
    await grant(money, 'warranty.view'); // every warranty case, no tickets
    await grant(reader, 'services.view'); // every ticket, no warranty cases

    cust = await send(org, '/customers', { name: 'Lakshmi Stores', phone: phone() }, A);
    const lead = (firstName, assignee, branch) => send(org, '/leads', { firstName, phone: cust.phone, assigneeId: assignee.id, allowDuplicate: true }, branch);
    leads.mine = await lead('Mine', desk, A);
    leads.theirs = await lead('Theirs', seller, A);
    leads.far = await lead('Far', sellerG, G);
    leads.gone = await lead('Gone', desk, A);
    await drop(org, `/leads/${leads.gone.id}`);

    const ticket = (body, branch) => send(org, '/services', { customerId: cust.id, issueType: 'Repair', ...body }, branch);
    tickets.current = await ticket({ technicianId: desk.id }, A);
    tickets.helping = await ticket({ technicianId: tech2.id, helperId: desk.id }, A);
    tickets.theirs = await ticket({ technicianId: tech2.id }, A);
    tickets.far = await ticket({ technicianId: techG.id }, G);
    tickets.loose = await ticket({}); // nobody's, no branch
    tickets.gone = await ticket({ technicianId: desk.id }, A);

    const open = (who, body, branch) => send(who, '/warranty/cases', { customerId: cust.id, item: 'Camera', ...body }, branch);
    const convert = async (c) => (await send(org, `/warranty/cases/${c.id}/convert`, {})).service;
    // Cases that came in on the ticket being viewed.
    cases.own = await open(desk, { serviceId: tickets.current.id });
    cases.mate = await open(org, { serviceId: tickets.current.id, engineerId: tech2.id }, A);
    cases.loose = await open(org, { serviceId: tickets.current.id }, A);
    cases.far = await open(org, { serviceId: tickets.current.id }, G);
    cases.deleted = await open(org, { serviceId: tickets.current.id }, A);
    await drop(org, `/warranty/cases/${cases.deleted.id}`);
    // Cases that name other tickets.
    cases.other = await open(org, { serviceId: tickets.theirs.id, engineerId: desk.id }, A);
    cases.converted = await open(desk, {});
    tickets.converted = await convert(cases.converted); // a ticket with no technician
    cases.both = await open(org, { serviceId: tickets.theirs.id, engineerId: desk.id }, A);
    tickets.both = await convert(cases.both); // desk's ticket
    cases.handed = await open(org, { engineerId: tech2.id }, A);
    tickets.handed = await convert(cases.handed);
    await send(org, `/services/${tickets.handed.id}/assign`, { technicianId: desk.id }); // the ticket moves, the case does not
    cases.farTicket = await open(org, { serviceId: tickets.far.id, engineerId: desk.id });
    cases.none = await open(desk, {});
    cases.orphan = await open(org, { serviceId: tickets.gone.id, engineerId: desk.id }, A);
    await drop(org, `/services/${tickets.gone.id}`);
  });

  describe('customer page (GET /customers/:id/full)', () => {
    const full = (who) => read(who, `/customers/${cust.id}/full`);
    const TICKETS = ['both', 'converted', 'current', 'far', 'handed', 'helping', 'loose', 'theirs'];

    it('marks the leads and tickets outside the login’s records, and only those', async () => {
      const all = await full(org);
      expect(names(leads, all.leads)).toEqual(['far', 'mine', 'theirs']);
      expect(names(tickets, all.services)).toEqual(TICKETS);
      expect([...all.leads, ...all.services].filter((r) => 'open' in r)).toEqual([]);

      const own = await full(desk);
      expect(names(leads, own.leads)).toEqual(['far', 'mine', 'theirs']);
      expect(closed(leads, own.leads)).toEqual(['far', 'theirs']);
      expect(names(tickets, own.services)).toEqual(TICKETS);
      expect(closed(tickets, own.services)).toEqual(['converted', 'far', 'loose', 'theirs']);
      // A marked row is the same row as everyone else's, plus the mark: the name is still there to show.
      for (const [rows, whole] of [[own.leads, all.leads], [own.services, all.services]]) {
        for (const r of rows) {
          const same = whole.find((x) => x.id === r.id);
          expect(r).toEqual(r.open === false ? { ...same, open: false } : same);
        }
      }

      const branch = await full(admin); // another branch's records are not listed at all
      expect(names(leads, branch.leads)).toEqual(['mine', 'theirs']);
      expect(closed(leads, branch.leads)).toEqual([]);
      expect(names(tickets, branch.services)).toEqual(TICKETS.filter((t) => t !== 'far'));
      expect(closed(tickets, branch.services)).toEqual(['converted', 'loose']);

      const sales = await full(seller); // no services.view: no tickets to mark
      expect(closed(leads, sales.leads)).toEqual(['far', 'mine']);
      expect(sales.services).toEqual([]);

      const finance = await full(money); // neither leads.view nor services.view
      expect([finance.leads, finance.services]).toEqual([[], []]);
    });

    it('agrees with what each lead’s and ticket’s own page answers', async () => {
      for (const [label, who] of [['super', org], ['admin', admin], ['desk', desk], ['seller', seller]]) {
        const d = await full(who);
        for (const l of d.leads) expect(await status(who, `/leads/${l.id}`), `${label} lead ${names(leads, [l])}`).toBe(l.open === false ? 404 : 200);
        for (const t of d.services) expect(await status(who, `/services/${t.id}`), `${label} ticket ${names(tickets, [t])}`).toBe(t.open === false ? 404 : 200);
      }
    });
  });

  describe('past visits (GET /services/:id/previous and /services/:id/visits/:visitId)', () => {
    const base = () => `/services/${tickets.current.id}`;
    const ALL = ['both', 'converted', 'far', 'handed', 'helping', 'loose', 'theirs'];

    it('says for each row whether the visit and the ticket page open, and canOpen agrees', async () => {
      for (const [label, who, unreadable, shut] of [
        ['super', org, [], []],
        ['desk', desk, [], ['converted', 'far', 'loose', 'theirs']],
        ['admin', admin, ['far'], ['converted', 'far', 'loose']],
      ]) {
        const rows = await read(who, `${base()}/previous`);
        expect(names(tickets, rows), label).toEqual(ALL);
        expect(closed(tickets, rows, 'readable'), `${label} readable`).toEqual(unreadable);
        expect(closed(tickets, rows), `${label} open`).toEqual(shut);
        for (const r of rows) {
          const what = `${label} ${names(tickets, [r])}`;
          const visit = await api.get(`${V}${base()}/visits/${r.id}`).set(who.auth);
          const page = await status(who, `/services/${r.id}`);
          expect(visit.status, `${what} visit`).toBe(r.readable === false ? 404 : 200);
          expect(page, `${what} page`).toBe(r.open === false ? 404 : 200);
          if (visit.status === 200) expect(visit.body.data.canOpen, `${what} canOpen`).toBe(page === 200);
        }
      }
    });

    it('adds no mark for the Super Admin viewing one branch', async () => {
      for (const branch of [A, G]) {
        const rows = await read(org, `${base()}/previous`, { 'X-Branch': branch });
        expect(names(tickets, rows)).toEqual(ALL);
        expect(rows.filter((r) => 'open' in r || 'readable' in r)).toEqual([]);
        expect((await read(org, `${base()}/visits/${tickets.far.id}`, { 'X-Branch': branch })).canOpen).toBe(true);
      }
    });

    it('copes with no earlier visit and with a deleted one', async () => {
      const first = await send(org, '/customers', { name: 'First Timer', phone: phone() });
      const only = await send(org, '/services', { customerId: first.id, issueType: 'Repair', technicianId: desk.id });
      expect(await read(desk, `/services/${only.id}/previous`)).toEqual([]);
      for (const who of [org, desk]) expect(await status(who, `${base()}/visits/${tickets.gone.id}`)).toBe(404);
    });
  });

  describe('warranty cases on a ticket (GET /services/:id/job)', () => {
    const panel = async (who, ticket) => (await read(who, `/services/${ticket.id}/job`)).cases;

    it('marks the cases the login cannot open, and only those, as the case page answers', async () => {
      const all = await panel(org, tickets.current);
      for (const [label, who, listed, shut] of [
        ['super', org, ['far', 'loose', 'mate', 'own'], []],
        ['desk', desk, ['far', 'loose', 'mate', 'own'], ['far', 'loose', 'mate']],
        ['admin', admin, ['loose', 'mate', 'own'], ['loose']], // another branch's case is not listed at all
      ]) {
        const rows = await panel(who, tickets.current);
        expect(names(cases, rows), label).toEqual(listed);
        expect(closed(cases, rows), label).toEqual(shut);
        for (const c of rows) {
          expect(await status(who, `/warranty/cases/${c.id}`), `${label} ${names(cases, [c])}`).toBe(c.open === false ? 404 : 200);
          const same = all.find((x) => x.id === c.id);
          expect(c).toEqual(c.open === false ? { ...same, open: false } : same);
        }
      }
    });

    it('marks them on the ticket a case was converted into too', async () => {
      const handed = await panel(desk, tickets.handed); // desk's ticket, another engineer's case
      expect(names(cases, handed)).toEqual(['handed']);
      expect(closed(cases, handed)).toEqual(['handed']);
      expect(await status(desk, `/warranty/cases/${cases.handed.id}`)).toBe(404);

      const both = await panel(desk, tickets.both); // desk's ticket, desk's case
      expect(names(cases, both)).toEqual(['both']);
      expect(closed(cases, both)).toEqual([]);
      expect(await status(desk, `/warranty/cases/${cases.both.id}`)).toBe(200);
    });

    it('copes with a ticket without a case and a login without warranty access', async () => {
      expect(await panel(org, tickets.loose)).toEqual([]);
      expect(await panel(reader, tickets.current)).toEqual([]);
      expect(await status(reader, `/warranty/cases/${cases.own.id}`)).toBe(403);
    });
  });

  describe('tickets named on a warranty case (GET /warranty/cases/:id)', () => {
    const LINK = 'link', MARKED = 'marked', NONE = 'none';
    const state = (ref) => (!ref ? NONE : ref.open === false ? MARKED : LINK);
    const refs = (c) => [state(c.serviceId), state(c.convertedServiceId), state(c.job)];

    it('marks each linked ticket the login cannot open, and only those, as the ticket page answers', async () => {
      const who = { super: org, desk, admin, money };
      // login, case, [serviceId, convertedServiceId, job]
      for (const [label, name, want] of [
        ['super', 'other', [LINK, NONE, LINK]],
        ['desk', 'other', [MARKED, NONE, MARKED]],
        ['admin', 'other', [LINK, NONE, LINK]],
        ['money', 'other', [MARKED, NONE, MARKED]],
        ['super', 'converted', [NONE, LINK, LINK]],
        ['desk', 'converted', [NONE, MARKED, MARKED]],
        ['admin', 'converted', [NONE, MARKED, MARKED]],
        ['money', 'converted', [NONE, MARKED, MARKED]],
        ['super', 'both', [LINK, LINK, LINK]],
        ['desk', 'both', [MARKED, LINK, LINK]],
        ['admin', 'both', [LINK, LINK, LINK]],
        ['money', 'both', [MARKED, MARKED, MARKED]],
        ['super', 'handed', [NONE, LINK, LINK]],
        ['admin', 'handed', [NONE, LINK, LINK]],
        ['money', 'handed', [NONE, MARKED, MARKED]],
        ['super', 'farTicket', [LINK, NONE, LINK]],
        ['desk', 'farTicket', [MARKED, NONE, MARKED]],
        ['admin', 'farTicket', [NONE, NONE, NONE]], // another branch's ticket is not named to a branch-held login
        ['money', 'farTicket', [MARKED, NONE, MARKED]],
      ]) {
        const c = await read(who[label], `/warranty/cases/${cases[name].id}`);
        expect(refs(c), `${label} ${name}`).toEqual(want);
        for (const ref of [c.serviceId, c.convertedServiceId, c.job].filter(Boolean)) {
          expect(ref.ticketNo, `${label} ${name} keeps the ticket's number`).toBeGreaterThan(0);
          const page = await status(who[label], `/services/${ref.id}`);
          // 403: finance has no services.view at all; 404: the ticket is outside the login's own records.
          expect(page, `${label} ${name} ticket #${ref.ticketNo}`).toBe(ref.open === false ? (label === 'money' ? 403 : 404) : 200);
        }
      }
    });

    it('copes with a case that names no ticket, or only a deleted one', async () => {
      for (const name of ['none', 'orphan']) {
        for (const who of [org, desk, admin, money]) {
          expect(refs(await read(who, `/warranty/cases/${cases[name].id}`)), name).toEqual([NONE, NONE, NONE]);
        }
      }
    });

    it('adds no mark for the Super Admin viewing another branch than the ticket’s', async () => {
      expect(refs(await read(org, `/warranty/cases/${cases.farTicket.id}`, { 'X-Branch': A }))).toEqual([LINK, NONE, LINK]);
    });
  });
});

describe('customer page on a plan without a module', () => {
  it('marks that module’s rows, as their pages answer 402', async () => {
    const org = await newOrg('NoModule');
    const c = await send(org, '/customers', { name: 'Plan Customer', phone: phone() });
    const lead = await send(org, '/leads', { firstName: 'Plan', phone: c.phone, allowDuplicate: true });
    const ticket = await send(org, '/services', { customerId: c.id, issueType: 'Repair' });
    for (const modules of [['leads'], ['service'], ['leads', 'service']]) {
      await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'custom', 'subscription.modules': modules } }).setOptions({ crossTenant: true });
      const d = await read(org, `/customers/${c.id}/full`);
      expect(d.leads.map((x) => x.id)).toEqual([lead.id]);
      expect(d.services.map((x) => x.id)).toEqual([ticket.id]);
      for (const [row, path, has] of [[d.leads[0], `/leads/${lead.id}`, modules.includes('leads')], [d.services[0], `/services/${ticket.id}`, modules.includes('service')]]) {
        expect(row.open !== false, `${modules} ${path}`).toBe(has);
        expect(await status(org, path), `${modules} ${path}`).toBe(has ? 200 : 402);
      }
    }
  });
});
