import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { parseReminder } from '../src/modules/notes/reminder-parser.js';

useTestApp();

// 2026-12-07 10:00 IST is a Monday.
const NOW = new Date('2026-12-07T04:30:00Z');

describe('reminder parser', () => {
  const cases = [
    ['remind me tomorrow at 5 pm to call Suresh', { title: 'Call Suresh', date: '2026-12-08', time: '17:00' }],
    ['call the bank at 4', { title: 'Call the bank', date: '2026-12-07', time: '16:00' }],
    ['Collect cheque from KS Engineering on friday morning', { title: 'Collect cheque from KS Engineering', date: '2026-12-11', time: '09:00' }],
    ['team meeting next monday 11:30 am', { title: 'Team meeting', date: '2026-12-14', time: '11:30' }],
    ['pay electricity bill on 24th december', { title: 'Pay electricity bill', date: '2026-12-24', time: null }],
    ['in 2 hours follow up with Anitha', { title: 'Follow up with Anitha', date: '2026-12-07', time: '12:00' }],
    ['send quotation 15/01', { title: 'Send quotation', date: '2027-01-15', time: null }],
    ['naalai kaalai 10 mani bank visit', { title: 'Bank visit', date: '2026-12-08', time: '10:00' }],
    ['कल शाम 6 बजे Ravi ko payment', { title: 'Ravi ko payment', date: '2026-12-08', time: '18:00' }],
    ['at 9 check stock', { title: 'Check stock', date: '2026-12-08', time: '09:00' }], // 9 am already passed today
  ];
  for (const [text, expected] of cases) it(`parses "${text}"`, () => expect(parseReminder(text, NOW)).toEqual(expected));
  it('needs some text', () => {
    expect(parseReminder('', NOW).error).toBeTruthy();
    expect(parseReminder('tomorrow at 5', NOW).error).toBeTruthy();
  });

  it('is exposed by the API', async () => {
    const a = await newOrg('Remind');
    const r = await api.post('/api/v1/reminders/parse').set(a.auth).send({ text: 'tomorrow 10 am call the auditor' });
    expect(r.status).toBe(200);
    expect(r.body.data.title).toBe('Call the auditor');
    expect(r.body.data.time).toBe('10:00');
    expect((await api.post('/api/v1/reminders/parse').set(a.auth).send({ text: 'tomorrow' })).status).toBe(400);
  });
});

describe('notes', () => {
  it('lets a user keep private notes by day, pinned first, with search', async () => {
    const a = await newOrg('Notes');
    const n1 = await api.post('/api/v1/notes').set(a.auth).send({ title: 'Groceries', body: '☐ milk', day: '2026-12-07' });
    expect(n1.status).toBe(201);
    await api.post('/api/v1/notes').set(a.auth).send({ title: 'Targets', body: 'Close 4 deals', day: '2026-12-06', pinned: true });
    const all = await api.get('/api/v1/notes').set(a.auth);
    expect(all.body.data.items.map((n) => n.title)).toEqual(['Targets', 'Groceries']);
    expect((await api.get('/api/v1/notes?day=2026-12-07').set(a.auth)).body.data.items).toHaveLength(1);
    expect((await api.get('/api/v1/notes?q=deals').set(a.auth)).body.data.items[0].title).toBe('Targets');
    const upd = await api.patch(`/api/v1/notes/${n1.body.data.id}`).set(a.auth).send({ body: '☑ milk' });
    expect(upd.body.data.body).toBe('☑ milk');
    expect((await api.post('/api/v1/notes').set(a.auth).send({ title: ' ', body: '' })).status).toBe(400);
  });

  it('keeps notes private between colleagues and tenants', async () => {
    const a = await newOrg('NotesPriv');
    const b = await newOrg('NotesOther');
    const sales = await addMember(a, 'sales_executive');
    const mine = await api.post('/api/v1/notes').set(sales.auth).send({ title: 'Mine' });
    const sales2 = await addMember(a, 'sales_executive');
    expect((await api.get(`/api/v1/notes/${mine.body.data.id}`).set(sales2.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/notes?user=${sales.id}`).set(sales2.auth)).status).toBe(403);
    expect((await api.post('/api/v1/notes').set(sales2.auth).send({ title: 'For you', userId: sales.id })).status).toBe(403);
    expect((await api.get(`/api/v1/notes/${mine.body.data.id}`).set(b.auth)).status).toBe(404);
    // The admin (tasks.assign, scope all) can read it.
    expect((await api.get(`/api/v1/notes/${mine.body.data.id}`).set(a.auth)).status).toBe(200);
  });

  it('lets a manager write a note for a team member, who is notified', async () => {
    const a = await newOrg('NotesMgr');
    const sales = await addMember(a, 'sales_executive');
    const n = await api.post('/api/v1/notes').set(a.auth).send({ title: 'Visit the hospital', userId: sales.id });
    expect(n.status).toBe(201);
    expect((await api.get('/api/v1/notes').set(sales.auth)).body.data.items[0].title).toBe('Visit the hospital');
    expect((await api.get('/api/v1/notes?user=sent').set(a.auth)).body.data.items).toHaveLength(1);
    const bell = await api.get('/api/v1/notifications').set(sales.auth);
    expect(bell.body.data.items.some((x) => x.type === 'note.new')).toBe(true);
  });
});
