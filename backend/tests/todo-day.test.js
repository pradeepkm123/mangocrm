import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Tenant } from '../src/models/index.js';

useTestApp();

const V1 = '/api/v1';
const ymdIST = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const day = (who, q = '') => api.get(`${V1}/tasks${q}`).set(who.auth);

/** GET /tasks?date= — the To-do page's day view. */
describe('to-do day view', () => {
  let org, s1, s2, today, past;
  beforeAll(async () => {
    org = await newOrg('Todo');
    [s1, s2] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'sales_executive')]);
    today = ymdIST();
    past = addDays(today, -4);
    const add = (who, body) => api.post(`${V1}/tasks`).set(who.auth).send(body);
    await add(s1, { title: 'S1 today', date: today });
    await add(s1, { title: 'S1 overdue', date: past, time: '10:00' });
    await add(s2, { title: 'S2 today', date: today });
    await add(s2, { title: 'S2 overdue', date: past });
    const done = (await add(s1, { title: 'S1 done earlier', date: past })).body.data;
    await api.patch(`${V1}/tasks/${done.id}`).set(s1.auth).send({ done: true });
    await api.post(`${V1}/leads`).set(org.auth).send({ firstName: 'Kumar', phone: '9833300001', interest: 'CCTV cameras', followUp: past, assigneeId: s1.id, priority: 'Hot' });
    await api.post(`${V1}/leads`).set(org.auth).send({ firstName: 'Lata', phone: '9833300002', followUp: today, assigneeId: s2.id });
    await add(org, { title: 'Admin today', date: today });
    await api.post(`${V1}/leads`).set(org.auth).send({ firstName: 'Mine', phone: '9833300003', followUp: today });
  });

  it('shows only the caller’s own tasks today, with open ones from earlier days', async () => {
    const d = (await day(s1)).body.data;
    expect(d.date).toBe(today);
    expect(d.items.map((t) => t.title).sort()).toEqual(['S1 overdue', 'S1 today']);
    const other = (await day(s1, `?date=${past}`)).body.data;
    expect(other.items.map((t) => t.title).sort()).toEqual(['S1 done earlier', 'S1 overdue']);
  });

  it('lists lead follow-ups due and overdue with interest and assignee name, within the lead scope', async () => {
    const d = (await day(s1)).body.data;
    expect(d.leads).toHaveLength(1);
    expect(d.leads[0]).toMatchObject({ firstName: 'Kumar', interest: 'CCTV cameras', followUp: past, priority: 'Hot', stage: 'New Enquiry' });
    expect(d.leads[0].assigneeId).toMatchObject({ id: s1.id, name: expect.any(String) });
    // The admin sees everyone's; on a person's list only that person's leads.
    expect((await day(org)).body.data.leads.map((l) => l.firstName).sort()).toEqual(['Kumar', 'Lata', 'Mine']);
    const theirs = (await day(org, `?userId=${s2.id}`)).body.data;
    expect(theirs.leads.map((l) => l.firstName)).toEqual(['Lata']);
    expect(theirs.items.map((t) => t.title).sort()).toEqual(['S2 overdue', 'S2 today']);
  });

  it('“My list” (userId=me) is the caller’s own to-dos and leads, also for people who see everyone’s', async () => {
    const all = (await day(org)).body.data;
    expect(all.items.map((t) => t.title)).toEqual(expect.arrayContaining(['S1 today', 'S2 today', 'Admin today']));
    const mine = (await day(org, '?userId=me')).body.data;
    expect(mine.items.map((t) => t.title)).toEqual(['Admin today']);
    expect(mine.leads.map((l) => l.firstName)).toEqual(['Mine']);
    expect((await day(s1, '?userId=me')).body.data.items.map((t) => t.title).sort()).toEqual(['S1 overdue', 'S1 today']);
    // Without tasks.assign another person's id is ignored: still only the caller's own.
    expect((await day(s1, `?userId=${s2.id}`)).body.data.items.map((t) => t.title).sort()).toEqual(['S1 overdue', 'S1 today']);
    // The date strip counts follow the same list.
    const strip = (who, q) => api.get(`${V1}/tasks/days?from=${past}&to=${today}${q}`).set(who.auth).then((r) => r.body.data);
    expect((await strip(org, '&userId=me'))[today]).toEqual({ n: 1, open: 1 });
    expect((await strip(org, ''))[today].n).toBe(3);
    expect((await strip(org, `&userId=${s1.id}`))[past]).toEqual({ n: 2, open: 1 });
  });

  it('leaves leads out when the plan has no leads', async () => {
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'free' } }).setOptions({ crossTenant: true });
    const d = await day(org);
    expect(d.status).toBe(200);
    expect(d.body.data.leads).toEqual([]);
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'trial' } }).setOptions({ crossTenant: true });
  });
});
