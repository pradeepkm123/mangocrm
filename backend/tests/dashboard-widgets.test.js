import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { localDate } from '../src/services/helpers.js';
import mongoose from 'mongoose';
import { Lead } from '../src/models/index.js';

useTestApp();

describe('dashboard to-dos are the signed-in person’s own', () => {
  let org; let rep; const today = localDate();
  beforeAll(async () => {
    org = await newOrg('Desk todos');
    rep = await addMember(org, 'sales_executive');
    const add = (body) => api.post('/api/v1/tasks').set(org.auth).send({ date: today, ...body });
    expect((await add({ title: 'My call', type: 'Call', time: '23:59' })).status).toBe(201);
    expect((await add({ title: 'My review', type: 'Task' })).status).toBe(201);
    // Given to the rep by the admin: the rep's, not the admin's.
    expect((await add({ title: 'Rep meeting', type: 'Meeting', time: '11:00', assigneeId: rep.id })).status).toBe(201);
  });

  it('counts only the admin’s own open to-dos and meetings, though they can see the team’s', async () => {
    const d = (await api.get('/api/v1/dashboard').set(org.auth)).body.data;
    expect(d.tasks.pending).toBe(2);
    expect(d.tasks.todayMeetings.map((m) => m.title)).toEqual(['My call']);
    // The admin can still list the team's to-dos on the To-do page.
    const team = (await api.get(`/api/v1/tasks?date=${today}`).set(org.auth)).body.data.items.map((t) => t.title);
    expect(team).toEqual(expect.arrayContaining(['My call', 'My review', 'Rep meeting']));
    const mine = (await api.get(`/api/v1/tasks?date=${today}&userId=me`).set(org.auth)).body.data.items.map((t) => t.title);
    expect(mine.sort()).toEqual(['My call', 'My review']);
  });

  it('gives the rep their own to-do, marked as given by the admin', async () => {
    const d = (await api.get('/api/v1/dashboard').set(rep.auth)).body.data;
    expect(d.tasks.pending).toBe(1);
    expect(d.tasks.todayMeetings.map((m) => m.title)).toEqual(['Rep meeting']);
    const mine = (await api.get(`/api/v1/tasks?date=${today}&userId=me`).set(rep.auth)).body.data.items;
    expect(mine).toHaveLength(1);
    expect(mine[0].createdBy).toMatchObject({ name: expect.any(String) });
    expect(mine[0].createdBy.id).not.toBe(rep.id);
  });
});

describe('leads list: created between two days (dashboard "Lead sources" bars)', () => {
  let org;
  beforeAll(async () => {
    org = await newOrg('Lead dates');
    for (const [firstName, source] of [['Asha', 'Call'], ['Bala', 'Call'], ['Chitra', 'Website']]) {
      expect((await api.post('/api/v1/leads').set(org.auth).send({ firstName, source })).status).toBe(201);
    }
    // Bala came in last month.
    const bala = (await api.get('/api/v1/leads?q=Bala').set(org.auth)).body.data[0];
    // Straight on the collection: a test fixture back-dating one record, not app code.
    await Lead.collection.updateOne({ _id: new mongoose.Types.ObjectId(bala.id) }, { $set: { createdAt: new Date(Date.now() - 40 * 864e5) } });
  });

  it('filters by source and creation day, in IST, inclusive', async () => {
    const today = localDate();
    const monthStart = `${today.slice(0, 7)}-01`;
    const names = async (query) => (await api.get(`/api/v1/leads?${query}`).set(org.auth)).body.data.map((l) => l.firstName).sort();
    expect(await names('source=Call')).toEqual(['Asha', 'Bala']);
    expect(await names(`source=Call&from=${monthStart}&to=${today}`)).toEqual(['Asha']);
    expect(await names(`from=${today}&to=${today}`)).toEqual(['Asha', 'Chitra']);
    const fiveWeeksAgo = localDate('Asia/Kolkata', new Date(Date.now() - 35 * 864e5));
    expect(await names(`to=${fiveWeeksAgo}`)).toEqual(['Bala']);
  });

  it('refuses a malformed day', async () => {
    expect((await api.get('/api/v1/leads?from=2026-13').set(org.auth)).status).toBe(422);
  });
});
