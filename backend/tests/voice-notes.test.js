import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { runReminders } from '../src/jobs/scheduler.js';
import { remindNotes } from '../src/modules/notes/index.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V1 = '/api/v1';
const AUDIO = Buffer.from('1a45dfa3010000000000001f4286810142f7810142f2810442f381084282847765626d', 'hex');
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const record = (who, purpose = 'task.voice', type = 'audio/webm', buf = AUDIO) => api.post(`${V1}/files`).set(who.auth).field('purpose', purpose).attach('file', buf, { filename: 'voice.webm', contentType: type });
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const bell = async (who) => (await api.get(`${V1}/notifications`).set(who.auth)).body.data.items;

describe('voice messages (record & schedule)', () => {
  it('delivers a recording to another person at the scheduled time, with playback in their to-do list', async () => {
    const org = await newOrg('Voice');
    const mgr = await addMember(org, 'sales_manager'); // has tasks.assign
    const s = await addMember(org, 'sales_executive');
    const tomorrow = addDays(localDate(), 1);
    const file = (await record(mgr)).body.data;
    const t = await api.post(`${V1}/tasks`).set(mgr.auth).send({ title: 'Quotation for Green Leaf', date: tomorrow, time: '10:00', assigneeId: s.id, voiceFileId: file.id, voiceSeconds: 14 });
    expect(t.status).toBe(201);
    expect(t.body.data.voiceUrl).toMatch(/^\/api\/v1\/files\/[a-f0-9]{24}\/raw\?/);
    // Nothing yet: it is for tomorrow 10:00.
    expect((await bell(s)).some((n) => n.type === 'task.voice')).toBe(false);

    await runReminders(new Date(Date.parse(`${tomorrow}T09:59:00+05:30`)));
    expect((await bell(s)).some((n) => n.type === 'task.voice')).toBe(false);
    await runReminders(new Date(Date.parse(`${tomorrow}T10:01:00+05:30`)));
    const n = (await bell(s)).find((x) => x.type === 'task.voice');
    expect(n.title).toMatch(/^Voice message from /);
    expect(n.link).toBe(`/todo?date=${tomorrow}`);

    const day = await api.get(`${V1}/tasks?date=${tomorrow}`).set(s.auth);
    const item = day.body.data.items[0];
    expect(item.voiceSeconds).toBe(14);
    expect(item.createdBy.name).toBeTruthy();
    const play = await api.get(item.voiceUrl);
    expect(play.status).toBe(200);
    expect(play.headers['content-type']).toBe('audio/webm');
  });

  it('lets only people with "send voice messages & tasks to other staff" send to others', async () => {
    const org = await newOrg('VoicePerm');
    const s = await addMember(org, 'sales_executive'); // no tasks.assign
    const s2 = await addMember(org, 'sales_executive');
    const file = (await record(s)).body.data;
    const date = addDays(localDate(), 1);
    expect((await api.post(`${V1}/tasks`).set(s.auth).send({ title: 'Voice message', date, time: '11:00', assigneeId: s2.id, voiceFileId: file.id })).status).toBe(403);
    expect((await api.post(`${V1}/tasks`).set(s.auth).send({ title: 'Voice message', date, time: '11:00', voiceFileId: file.id })).status).toBe(201);

    // Given the feature personally, they can.
    const f = (await api.get(`${V1}/users/${s.id}/features`).set(org.auth)).body.data;
    await api.put(`${V1}/users/${s.id}/features`).set(org.auth).send({ permissions: [...f.effective, 'tasks.assign'] });
    const file2 = (await record(s)).body.data;
    expect((await api.post(`${V1}/tasks`).set(s.auth).send({ title: 'Voice message', date, time: '11:00', assigneeId: s2.id, voiceFileId: file2.id })).status).toBe(201);

    // Only one's own recordings, uploaded for a voice message.
    const theirs = (await record(s2)).body.data;
    expect((await api.post(`${V1}/tasks`).set(s.auth).send({ title: 'Voice message', date, voiceFileId: theirs.id })).status).toBe(400);
    const photo = (await record(s, 'task.voice', 'image/png', PNG)).body.data;
    expect((await api.post(`${V1}/tasks`).set(s.auth).send({ title: 'Voice message', date, voiceFileId: photo.id })).status).toBe(400);
    const other = (await record(s, 'chat.voice')).body.data;
    expect((await api.post(`${V1}/tasks`).set(s.auth).send({ title: 'Voice message', date, voiceFileId: other.id })).status).toBe(400);
  });
});

describe('notes editor additions', () => {
  it('reminds the owner at the note’s time', async () => {
    const org = await newOrg('NoteRemind');
    const today = localDate();
    const n = await api.post(`${V1}/notes`).set(org.auth).send({ title: 'Call the auditor', day: today, time: '00:00' });
    expect(n.status).toBe(201);
    expect(n.body.data.time).toBe('00:00');
    const tenantId = new mongoose.Types.ObjectId((await api.get(`${V1}/auth/me`).set(org.auth)).body.data.tenant.id);
    expect(await remindNotes({ tenantId })).toBe(1);
    expect(await remindNotes({ tenantId })).toBe(0);
    expect((await bell(org)).some((x) => x.type === 'note.reminder' && x.title === 'Call the auditor')).toBe(true);
    // An autosave that sends the same day and time does not remind again.
    await api.patch(`${V1}/notes/${n.body.data.id}`).set(org.auth).send({ title: 'Call the auditor', body: 'GST papers', day: today, time: '00:00' });
    expect(await remindNotes({ tenantId })).toBe(0);
    // Moving the time arms it again.
    await api.patch(`${V1}/notes/${n.body.data.id}`).set(org.auth).send({ time: '00:01' });
    expect(await remindNotes({ tenantId })).toBe(1);
  });

  it('lets the author hand a note to someone they manage, and nobody else', async () => {
    const org = await newOrg('NoteShare');
    const s = await addMember(org, 'sales_executive');
    const s2 = await addMember(org, 'sales_executive');
    const mine = await api.post(`${V1}/notes`).set(org.auth).send({ title: 'Visit Shankar Clinic' });
    const moved = await api.patch(`${V1}/notes/${mine.body.data.id}`).set(org.auth).send({ userId: s.id });
    expect(moved.status).toBe(200);
    expect(moved.body.data.userId.id).toBe(s.id);
    expect((await api.get(`${V1}/notes`).set(s.auth)).body.data.items.map((x) => x.title)).toContain('Visit Shankar Clinic');
    expect((await bell(s)).some((x) => x.type === 'note.new')).toBe(true);

    // The new owner did not write it, so cannot pass it on; a sales executive cannot share own notes either.
    expect((await api.patch(`${V1}/notes/${mine.body.data.id}`).set(s.auth).send({ userId: s2.id })).status).toBe(403);
    const own = await api.post(`${V1}/notes`).set(s.auth).send({ title: 'Mine' });
    expect((await api.patch(`${V1}/notes/${own.body.data.id}`).set(s.auth).send({ userId: s2.id })).status).toBe(403);
  });
});
