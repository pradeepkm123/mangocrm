// A to-do can be linked to a lead, ticket or customer its reader cannot open. GET /tasks marks such a
// link `open: false`, so the screen names the record without offering a link that only shows an error.
import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, newOrg, addMember, setOrgPlan, api } from './helpers.js';

useTestApp();

describe('a to-do linked to a record', () => {
  let org, tech, finance, seller;
  let lead, ticket, customer;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

  const post = async (path, body) => {
    const res = await api.post(`/api/v1${path}`).set(org.auth).send(body);
    expect(res.status, `${path} ${JSON.stringify(res.body.error || {})}`).toBeLessThan(300);
    return res.body.data;
  };
  const give = (who, kind, id) => post('/tasks', { title: `See the ${kind}`, date: today, assigneeId: who.id, related: { kind, id } });
  /** The linked records on a person's own list, keyed by kind. */
  const links = async (who) => {
    const res = await api.get('/api/v1/tasks?userId=me').set(who.auth);
    expect(res.status).toBe(200);
    return Object.fromEntries(res.body.data.items.filter((t) => t.related?.kind).map((t) => [t.related.kind, t.related]));
  };
  const opens = async (who, kind, id) => (await api.get(`/api/v1/${kind}s/${id}`).set(who.auth)).status === 200;

  beforeAll(async () => {
    org = await newOrg('Links');
    await setOrgPlan(org, 'enterprise');
    tech = await addMember(org, 'technician');
    finance = await addMember(org, 'finance');
    seller = await addMember(org, 'sales_executive');
    lead = await post('/leads', { firstName: 'Anitha', phone: '9000000001' });
    ticket = await post('/services', { customer: { name: 'Walk-in', phone: '9000000002' }, issueType: 'Repair' });
    customer = await post('/customers', { name: 'Karthik', phone: '9000000003' });
    const records = { lead: lead.id, service: ticket.id, customer: customer.id };
    for (const who of [tech, finance, seller, { id: org.user.id }]) for (const [kind, id] of Object.entries(records)) await give(who, kind, id);
  });

  it('marks a link closed without the permission or outside the reader’s own records, and agrees with the record’s page', async () => {
    const records = () => ({ lead: lead.id, service: ticket.id, customer: customer.id });
    for (const who of [tech, finance, seller]) {
      const seen = await links(who);
      for (const [kind, id] of Object.entries(records())) {
        expect(seen[kind], `${who.email} ${kind}`).toBeTruthy();
        expect(seen[kind].label).toBeTruthy();
        expect(seen[kind].open !== false, `${who.email.split('-')[0]} ${kind}`).toBe(await opens(who, kind, id));
      }
    }
    // Each reason is really exercised.
    expect((await links(tech)).lead.open).toBe(false); // no leads.view
    expect((await links(tech)).service.open).toBe(false); // not their ticket
    expect((await links(finance)).service.open).toBe(false); // no services.view
    expect((await links(seller)).lead.open).toBe(false); // someone else's lead
    expect((await links(finance)).customer.open).toBeUndefined();
  });

  it('leaves the link open for someone who can open the record', async () => {
    const res = await api.get('/api/v1/tasks?userId=me').set(org.auth);
    const mine = res.body.data.items.filter((t) => t.related?.kind);
    expect(mine).toHaveLength(3);
    for (const t of mine) expect(t.related.open, t.related.kind).toBeUndefined();

    await post(`/services/${ticket.id}/assign`, { technicianId: tech.id });
    expect((await links(tech)).service.open).toBeUndefined();
    expect(await opens(tech, 'service', ticket.id)).toBe(true);
  });
});
