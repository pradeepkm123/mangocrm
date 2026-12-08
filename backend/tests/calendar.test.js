import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { HOOK_LIMIT } from '../src/modules/calendar/index.js';
import { buildCalendar, utcOf } from '../src/modules/calendar/ics.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const links = async (m) => (await api.get('/api/v1/calendar/links').set(m.auth)).body.data;
const tokenOf = (l) => l.remindPath.split('/')[4];
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe('iCalendar writer', () => {
  it('writes timed and all-day events in UTC with escaping and folding', () => {
    const ics = buildCalendar({ name: 'Me', now: new Date('2026-12-08T00:00:00Z'), events: [
      { uid: 'a@x', title: 'Call Kumar, about the quote; today', date: '2026-12-08', time: '10:00' },
      { uid: 'b@x', title: 'Follow up', date: '2026-12-09', description: 'x'.repeat(200) },
    ] });
    expect(ics).toContain('DTSTART:20261208T043000Z');
    expect(ics).toContain('SUMMARY:Call Kumar\\, about the quote\\; today');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261209');
    expect(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(utcOf('2026-12-08', '00:15')).toBe('20261207T184500Z');
  });
});

describe('Google Calendar feed', () => {
  it('needs the token and lists only the owner’s to-dos and lead follow-ups', async () => {
    const org = await newOrg('Feed');
    const s = await addMember(org, 'sales_executive');
    const today = localDate();
    await api.post('/api/v1/tasks').set(s.auth).send({ title: 'Call Kumar about the AMC', date: today, time: '10:00' });
    await api.post('/api/v1/tasks').set(org.auth).send({ title: 'Admin private task', date: today, time: '11:00' });
    await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Anitha', company: 'Green Leaf', phone: '9876512345', followUp: addDays(today, 1), assigneeId: s.id });
    await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Someone', phone: '9876512346', followUp: addDays(today, 1) });

    const l = await links(s);
    expect(l.calendarPath).toMatch(/^\/api\/v1\/hook\/[A-Za-z0-9_-]+\/calendar\.ics$/);
    expect(l.sayUrl).toMatch(/\/\?say=1$/);
    // The same link every time until it is reset.
    expect((await links(s)).calendarPath).toBe(l.calendarPath);

    const feed = await api.get(l.calendarPath);
    expect(feed.status).toBe(200);
    expect(feed.headers['content-type']).toMatch(/text\/calendar/);
    expect(feed.text).toContain('BEGIN:VCALENDAR');
    expect(feed.text).toContain('Call Kumar about the AMC');
    expect(feed.text).toContain('Follow up: Anitha (Green Leaf)');
    expect(feed.text).not.toContain('Admin private task');
    expect(feed.text).not.toContain('Someone');

    expect((await api.get('/api/v1/hook/not-a-real-token-but-long-enough/calendar.ics')).status).toBe(401);
    expect((await api.get('/api/v1/hook/short/calendar.ics')).status).toBe(401);
    // A person without a to-do list gets no link.
    const staff = await addMember(org, 'staff');
    expect((await api.get('/api/v1/calendar/links').set(staff.auth)).status).toBe(403);
  });
});

describe('Siri hook', () => {
  it('creates a reminder for the link’s owner and answers in plain text', async () => {
    const org = await newOrg('Siri');
    const s = await addMember(org, 'sales_executive');
    const l = await links(s);
    const r = await api.get(l.remindPath + encodeURIComponent('tomorrow 10 am call Kumar'));
    expect(r.status).toBe(201);
    expect(r.headers['content-type']).toMatch(/text\/plain/);
    expect(r.text).toMatch(/^Reminder set: Call Kumar, tomorrow at 10 AM\.$/);
    const tomorrow = addDays(localDate(), 1);
    const day = await api.get(`/api/v1/tasks?date=${tomorrow}`).set(s.auth);
    expect(day.body.data.items.map((t) => [t.title, t.time])).toEqual([['Call Kumar', '10:00']]);
    // It is the link owner's reminder, made by them.
    expect(day.body.data.items[0].assigneeId.id).toBe(s.id);
    expect(day.body.data.items[0].createdBy.id).toBe(s.id);

    const bad = await api.get(l.remindPath + encodeURIComponent('tomorrow'));
    expect(bad.status).toBe(400);
    expect(bad.text).toMatch(/What should the reminder say/);
    expect((await api.get(l.remindPath)).status).toBe(400);
  });

  it('is rate-limited per link', async () => {
    const org = await newOrg('SiriLimit');
    const l = await links(org);
    for (let i = 0; i < HOOK_LIMIT; i += 1) expect((await api.get(l.remindPath + encodeURIComponent(`in 2 hours task ${i}`))).status).toBe(201);
    const over = await api.get(l.remindPath + encodeURIComponent('in 2 hours one more'));
    expect(over.status).toBe(429);
    expect(over.text).toMatch(/Too many reminders/);
  });

  it('stops working after "Reset my links", when the account is disabled, or without permission', async () => {
    const org = await newOrg('SiriReset');
    const s = await addMember(org, 'sales_executive');
    const old = await links(s);
    const fresh = (await api.post('/api/v1/calendar/links/reset').set(s.auth)).body.data;
    expect(tokenOf(fresh)).not.toBe(tokenOf(old));
    expect((await api.get(old.remindPath + 'tomorrow 9 am bank')).status).toBe(401);
    expect((await api.get(old.calendarPath)).status).toBe(401);
    expect((await api.get(fresh.remindPath + encodeURIComponent('tomorrow 9 am bank'))).status).toBe(201);
    expect((await api.get(fresh.calendarPath)).status).toBe(200);

    // Losing tasks.create stops reminders (the feed still works with tasks.view).
    const f = (await api.get(`/api/v1/users/${s.id}/features`).set(org.auth)).body.data;
    await api.put(`/api/v1/users/${s.id}/features`).set(org.auth).send({ permissions: f.effective.filter((p) => p !== 'tasks.create') });
    expect((await api.get(fresh.remindPath + encodeURIComponent('tomorrow 9 am bank'))).status).toBe(403);
    expect((await api.get(fresh.calendarPath)).status).toBe(200);

    await api.patch(`/api/v1/users/${s.id}`).set(org.auth).send({ status: 'disabled' });
    expect((await api.get(fresh.calendarPath)).status).toBe(401);
  });
});
