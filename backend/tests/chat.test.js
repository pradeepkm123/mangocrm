import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const upload = (auth, purpose = 'chat.media', { name = 'dot.png', type = 'image/png', body = PNG } = {}) =>
  api.post('/api/v1/files').set(auth).field('purpose', purpose).attach('file', body, { filename: name, contentType: type });
const send = (auth, chatId, body) => api.post(`/api/v1/chats/${chatId}/messages`).set(auth).send(body);
const chats = async (auth) => (await api.get('/api/v1/chats').set(auth)).body;

async function notificationsOf(member, type) {
  const r = await api.get('/api/v1/notifications').set(member.auth);
  return r.body.data.items.filter((n) => n.type === type);
}

describe('direct messages', () => {
  it('sends, tracks unread and read state, replies, edits and deletes', async () => {
    const org = await newOrg('ChatDm');
    const sales = await addMember(org, 'sales_executive');
    const dm = await api.post('/api/v1/chats/dm').set(org.auth).send({ userId: sales.id });
    expect(dm.status).toBe(200);
    expect(dm.body.data).toMatchObject({ kind: 'dm', memberCount: 2 });
    // Opening the same DM again returns the same chat (also from the other side).
    const again = await api.post('/api/v1/chats/dm').set(sales.auth).send({ userId: org.user.id });
    expect(again.body.data.id).toBe(dm.body.data.id);
    const chatId = dm.body.data.id;

    const m1 = await send(org.auth, chatId, { text: '  Hello Rahul  ' });
    expect(m1.status).toBe(201);
    expect(m1.body.data).toMatchObject({ kind: 'text', text: 'Hello Rahul', deleted: false });
    expect((await send(org.auth, chatId, { text: '   ' })).status).toBe(400);

    let list = await chats(sales.auth);
    const row = list.data.find((c) => c.id === chatId);
    expect(row).toMatchObject({ unread: 1, name: org.user.name, lastMessage: { text: 'Hello Rahul', mine: false } });
    expect(list.meta.unread).toBe(1);

    // Reply, then read up to the latest message.
    const reply = await send(sales.auth, chatId, { text: 'Hi! On my way.', replyTo: m1.body.data.id });
    expect(reply.body.data.replyTo).toMatchObject({ id: m1.body.data.id, text: 'Hello Rahul' });
    const msgs = await api.get(`/api/v1/chats/${chatId}/messages`).set(sales.auth);
    expect(msgs.body.data.map((m) => m.text)).toEqual(['Hello Rahul', 'Hi! On my way.']);
    expect((await api.post(`/api/v1/chats/${chatId}/read`).set(sales.auth).send({ messageId: m1.body.data.id })).status).toBe(200);
    list = await chats(sales.auth);
    expect(list.data.find((c) => c.id === chatId).unread).toBe(0);
    // Read receipts: the admin sees the salesperson's read marker at or after the message.
    const detail = await api.get(`/api/v1/chats/${chatId}`).set(org.auth);
    const salesState = detail.body.data.members.find((m) => m.id === sales.id);
    expect(new Date(salesState.lastReadAt) >= new Date(m1.body.data.createdAt)).toBe(true);
    // The admin now has one unread (the reply).
    expect((await chats(org.auth)).data.find((c) => c.id === chatId).unread).toBe(1);

    // Edit own message; editing someone else's is refused.
    const ed = await api.patch(`/api/v1/chat-messages/${m1.body.data.id}`).set(org.auth).send({ text: 'Hello Rahul, good morning' });
    expect(ed.status).toBe(200);
    expect(ed.body.data.editedAt).toBeTruthy();
    expect((await api.patch(`/api/v1/chat-messages/${m1.body.data.id}`).set(sales.auth).send({ text: 'hijack' })).status).toBe(403);
    expect((await api.delete(`/api/v1/chat-messages/${m1.body.data.id}`).set(sales.auth)).status).toBe(403);

    // Soft delete keeps a placeholder for everyone.
    expect((await api.delete(`/api/v1/chat-messages/${reply.body.data.id}`).set(sales.auth)).status).toBe(204);
    const after = await api.get(`/api/v1/chats/${chatId}/messages`).set(org.auth);
    const gone = after.body.data.find((m) => m.id === reply.body.data.id);
    expect(gone).toMatchObject({ deleted: true, text: '' });
    expect((await chats(org.auth)).data.find((c) => c.id === chatId).lastMessage.text).toBe('Message deleted');
    expect((await api.patch(`/api/v1/chat-messages/${reply.body.data.id}`).set(sales.auth).send({ text: 'back' })).status).toBe(404);
  });

  it('notifies the recipient once per burst, and not when muted', async () => {
    const org = await newOrg('ChatNotify');
    const tech = await addMember(org, 'technician');
    const chatId = (await api.post('/api/v1/chats/dm').set(org.auth).send({ userId: tech.id })).body.data.id;
    await send(org.auth, chatId, { text: 'Are you at the site?' });
    await send(org.auth, chatId, { text: 'Call me when you get there.' });
    const first = await notificationsOf(tech, 'chat.message');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ link: `/chat?c=${chatId}` });

    const other = await addMember(org, 'technician');
    const chat2 = (await api.post('/api/v1/chats/dm').set(org.auth).send({ userId: other.id })).body.data.id;
    expect((await api.post(`/api/v1/chats/${chat2}/mute`).set(other.auth).send({ muted: true })).body.data.muted).toBe(true);
    await send(org.auth, chat2, { text: 'Muted ping' });
    expect(await notificationsOf(other, 'chat.message')).toHaveLength(0);
    const list = await chats(other.auth);
    expect(list.data.find((c) => c.id === chat2)).toMatchObject({ muted: true, unread: 1 });
    expect(list.meta.unread).toBe(0); // muted chats do not count towards the badge
    expect((await api.get('/api/v1/chats/unread').set(tech.auth)).body.data.unread).toBe(2);
  });

  it('pages older messages', async () => {
    const org = await newOrg('ChatPage');
    const staff = await addMember(org, 'staff');
    const chatId = (await api.post('/api/v1/chats/dm').set(org.auth).send({ userId: staff.id })).body.data.id;
    for (let i = 1; i <= 5; i++) await send(org.auth, chatId, { text: `m${i}` });
    const page1 = await api.get(`/api/v1/chats/${chatId}/messages?limit=2`).set(staff.auth);
    expect(page1.body.data.map((m) => m.text)).toEqual(['m4', 'm5']);
    expect(page1.body.meta.hasMore).toBe(true);
    const page2 = await api.get(`/api/v1/chats/${chatId}/messages?limit=10&before=${page1.body.data[0].id}`).set(staff.auth);
    expect(page2.body.data.map((m) => m.text)).toEqual(['m1', 'm2', 'm3']);
    expect(page2.body.meta.hasMore).toBe(false);
  });
});

describe('groups', () => {
  it('lets admins rename and manage members; members can leave', async () => {
    const org = await newOrg('ChatGroup');
    const [a, b, c] = [await addMember(org, 'sales_executive'), await addMember(org, 'technician'), await addMember(org, 'staff')];
    const g = await api.post('/api/v1/chats').set(org.auth).send({ name: 'Site team', memberIds: [a.id, b.id] });
    expect(g.status).toBe(201);
    expect(g.body.data).toMatchObject({ kind: 'group', name: 'Site team', memberCount: 3, canManage: true });
    const id = g.body.data.id;
    expect((await api.post('/api/v1/chats').set(org.auth).send({ name: 'Empty', memberIds: [] })).status).toBe(422);

    // Members cannot rename or add people.
    expect((await api.patch(`/api/v1/chats/${id}`).set(a.auth).send({ name: 'Mine now' })).status).toBe(403);
    expect((await api.post(`/api/v1/chats/${id}/members`).set(a.auth).send({ userIds: [c.id] })).status).toBe(403);
    expect((await api.patch(`/api/v1/chats/${id}`).set(org.auth).send({ name: 'Field team' })).body.data.name).toBe('Field team');
    expect((await api.post(`/api/v1/chats/${id}/members`).set(org.auth).send({ userIds: [c.id] })).body.data.memberCount).toBe(4);
    // Outsiders (not members) get 404.
    const outsider = await addMember(org, 'staff');
    expect((await api.get(`/api/v1/chats/${id}`).set(outsider.auth)).status).toBe(404);
    expect((await send(outsider.auth, id, { text: 'let me in' })).status).toBe(404);

    // Remove a member: they lose access.
    expect((await api.delete(`/api/v1/chats/${id}/members/${b.id}`).set(org.auth)).status).toBe(200);
    expect((await api.get(`/api/v1/chats/${id}/messages`).set(b.auth)).status).toBe(404);
    // System messages record what happened.
    const msgs = (await api.get(`/api/v1/chats/${id}/messages`).set(a.auth)).body.data;
    expect(msgs.filter((m) => m.kind === 'system').map((m) => m.text).join(' | ')).toMatch(/created the group.*renamed.*added.*removed/);

    // Promote, then the original admin leaves; a DM cannot be left.
    expect((await api.patch(`/api/v1/chats/${id}/members/${a.id}`).set(org.auth).send({ role: 'admin' })).status).toBe(200);
    expect((await api.post(`/api/v1/chats/${id}/leave`).set(org.auth)).status).toBe(200);
    const view = await api.get(`/api/v1/chats/${id}`).set(a.auth);
    expect(view.body.data.canManage).toBe(true);
    expect(view.body.data.members.map((m) => m.id)).not.toContain(org.user.id);
    // Last admin leaving hands admin to the longest-standing member.
    expect((await api.post(`/api/v1/chats/${id}/leave`).set(a.auth)).status).toBe(200);
    expect((await api.get(`/api/v1/chats/${id}`).set(c.auth)).body.data.canManage).toBe(true);
    const dm = (await api.post('/api/v1/chats/dm').set(a.auth).send({ userId: c.id })).body.data.id;
    expect((await api.post(`/api/v1/chats/${dm}/leave`).set(a.auth)).status).toBe(400);
  });
});

describe('attachments and voice notes', () => {
  it('sends uploaded files, lists them in the files tab and checks ownership and purpose', async () => {
    const org = await newOrg('ChatFiles');
    const tech = await addMember(org, 'technician');
    const chatId = (await api.post('/api/v1/chats/dm').set(org.auth).send({ userId: tech.id })).body.data.id;
    const photo = (await upload(org.auth)).body.data;
    const voice = (await upload(org.auth, 'chat.media', { name: 'voice.webm', type: 'audio/webm', body: Buffer.from('fake-opus-audio-bytes') })).body.data;
    const m1 = await send(org.auth, chatId, { text: 'Site photo', fileIds: [photo.id] });
    expect(m1.body.data).toMatchObject({ kind: 'attachment', files: [{ id: photo.id, mime: 'image/png' }] });
    const m2 = await send(org.auth, chatId, { fileIds: [voice.id] });
    expect(m2.body.data.kind).toBe('voice');
    const tab = await api.get(`/api/v1/chats/${chatId}/files`).set(tech.auth);
    expect(tab.body.data.map((f) => f.id)).toEqual([voice.id, photo.id]);
    expect(tab.body.data[1]).toMatchObject({ sharedBy: org.user.name });
    expect((await api.get(tab.body.data[1].url)).status).toBe(200);

    // Files uploaded for another purpose, or by someone else, cannot be attached.
    const other = (await upload(org.auth, 'service.photo')).body.data;
    expect((await send(org.auth, chatId, { fileIds: [other.id] })).status).toBe(400);
    const techFile = (await upload(tech.auth)).body.data;
    expect((await send(org.auth, chatId, { fileIds: [techFile.id] })).status).toBe(400);
    // Deleting a message hides its files.
    await api.delete(`/api/v1/chat-messages/${m1.body.data.id}`).set(org.auth);
    expect((await api.get(`/api/v1/chats/${chatId}/files`).set(tech.auth)).body.data.map((f) => f.id)).toEqual([voice.id]);
  });
});

describe('people, permissions and tenancy', () => {
  it('lists only active colleagues and isolates organizations', async () => {
    const a = await newOrg('ChatTenantA');
    const b = await newOrg('ChatTenantB');
    const colleague = await addMember(a, 'staff');
    const leaver = await addMember(a, 'staff');
    await api.patch(`/api/v1/users/${leaver.id}`).set(a.auth).send({ status: 'disabled' });
    const ppl = (await api.get('/api/v1/chats/people').set(a.auth)).body.data.map((p) => p.id);
    expect(ppl).toContain(colleague.id);
    expect(ppl).not.toContain(leaver.id);
    expect(ppl).not.toContain(a.user.id);
    expect(ppl).not.toContain(b.user.id);

    // Cannot DM someone from another organization or a disabled user.
    expect((await api.post('/api/v1/chats/dm').set(a.auth).send({ userId: b.user.id })).status).toBe(400);
    expect((await api.post('/api/v1/chats/dm').set(a.auth).send({ userId: leaver.id })).status).toBe(400);
    expect((await api.post('/api/v1/chats').set(a.auth).send({ name: 'Mixed', memberIds: [colleague.id, b.user.id] })).status).toBe(400);

    const chatId = (await api.post('/api/v1/chats/dm').set(a.auth).send({ userId: colleague.id })).body.data.id;
    const msg = (await send(a.auth, chatId, { text: 'internal' })).body.data;
    expect((await api.get(`/api/v1/chats/${chatId}`).set(b.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/chats/${chatId}/messages`).set(b.auth)).status).toBe(404);
    expect((await api.delete(`/api/v1/chat-messages/${msg.id}`).set(b.auth)).status).toBe(404);
    expect((await chats(b.auth)).data).toHaveLength(0);
  });

  it('requires chat.use', async () => {
    const org = await newOrg('ChatPerm');
    const viewer = await addMember(org, 'read_only');
    expect((await api.get('/api/v1/chats').set(viewer.auth)).status).toBe(403);
    expect((await api.post('/api/v1/chats/dm').set(viewer.auth).send({ userId: org.user.id })).status).toBe(403);
  });
});

describe('record discussion threads', () => {
  it('opens a lead thread only for people who can see the lead', async () => {
    const org = await newOrg('ChatLead');
    const other = await newOrg('ChatLeadOther');
    const mine = await addMember(org, 'sales_executive');
    const stranger = await addMember(org, 'sales_executive');
    const tech = await addMember(org, 'technician');
    const lead = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Suresh', lastName: 'Kumar', phone: '9876500001', assigneeId: mine.id })).body.data;

    const t = await api.post('/api/v1/chats/record').set(mine.auth).send({ kind: 'lead', id: lead.id });
    expect(t.status).toBe(200);
    expect(t.body.data).toMatchObject({ kind: 'record', ref: { kind: 'lead', id: lead.id }, link: `/leads/${lead.id}` });
    expect(t.body.data.name).toMatch(/Lead #\d+ · Suresh Kumar/);
    // Same thread for the admin (scope all), who joins as a participant.
    const t2 = await api.post('/api/v1/chats/record').set(org.auth).send({ kind: 'lead', id: lead.id });
    expect(t2.body.data.id).toBe(t.body.data.id);
    await send(org.auth, t.body.data.id, { text: 'Please send the quote today.' });
    expect((await chats(mine.auth)).data.find((c) => c.id === t.body.data.id)).toMatchObject({ unread: 1, kind: 'record' });

    // Another salesperson (scope own), a technician (no leads.view) and another org cannot see it.
    expect((await api.post('/api/v1/chats/record').set(stranger.auth).send({ kind: 'lead', id: lead.id })).status).toBe(404);
    expect((await api.get(`/api/v1/chats/${t.body.data.id}/messages`).set(stranger.auth)).status).toBe(404);
    expect((await api.post('/api/v1/chats/record').set(tech.auth).send({ kind: 'lead', id: lead.id })).status).toBe(404);
    expect((await api.post('/api/v1/chats/record').set(other.auth).send({ kind: 'lead', id: lead.id })).status).toBe(404);
    expect((await api.get(`/api/v1/chats/${t.body.data.id}`).set(other.auth)).status).toBe(404);

    // Reassigning the lead away removes the thread from the old owner's list and access.
    await api.patch(`/api/v1/leads/${lead.id}`).set(org.auth).send({ assigneeId: org.user.id });
    expect((await chats(mine.auth)).data.find((c) => c.id === t.body.data.id)).toBeUndefined();
    expect((await send(mine.auth, t.body.data.id, { text: 'still here?' })).status).toBe(404);
  });

  it('opens a service ticket thread for its technician', async () => {
    const org = await newOrg('ChatSvc');
    const tech = await addMember(org, 'technician');
    const tech2 = await addMember(org, 'technician');
    const svc = (await api.post('/api/v1/services').set(org.auth).send({ customer: { name: 'Anitha Rao', phone: '9876500002' }, issueType: 'Repair', technicianId: tech.id })).body.data;
    const t = await api.post('/api/v1/chats/record').set(tech.auth).send({ kind: 'service', id: svc.id });
    expect(t.status).toBe(200);
    expect(t.body.data.name).toMatch(/Ticket #\d+ · Anitha Rao/);
    expect(t.body.data.members.map((m) => m.id)).toEqual(expect.arrayContaining([tech.id, org.user.id]));
    expect((await api.post('/api/v1/chats/record').set(tech2.auth).send({ kind: 'service', id: svc.id })).status).toBe(404);
  });
});

describe('record chats follow assignments', () => {
  const messagesOf = async (auth, chatId) => (await api.get(`/api/v1/chats/${chatId}/messages`).set(auth)).body.data;

  it('creates the lead chat when someone is assigned, lists it before any message, and adds people on reassignment', async () => {
    const org = await newOrg('ChatAutoLead');
    const s1 = await addMember(org, 'sales_executive');
    const s2 = await addMember(org, 'sales_executive');
    const lead = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Kavya', lastName: 'Iyer', phone: '9876500011', assigneeId: s1.id })).body.data;

    // No one has written yet, but the assignee already has the thread, with no preview message.
    const row = (await chats(s1.auth)).data.find((c) => c.ref?.id === lead.id);
    expect(row).toMatchObject({ kind: 'record', name: expect.stringMatching(/Lead #\d+ · Kavya Iyer/), lastMessage: null, unread: 0 });
    const detail = (await api.get(`/api/v1/chats/${row.id}`).set(s1.auth)).body.data;
    expect(detail.members.map((m) => m.id).sort()).toEqual([org.user.id, s1.id].sort());
    expect(await messagesOf(s1.auth, row.id)).toHaveLength(0);
    // Opening the discussion from the lead page returns the same thread.
    expect((await api.post('/api/v1/chats/record').set(s1.auth).send({ kind: 'lead', id: lead.id })).body.data.id).toBe(row.id);

    // Reassigning adds the new person with a system message; the old assignee loses the lead and the thread.
    expect((await api.patch(`/api/v1/leads/${lead.id}`).set(org.auth).send({ assigneeId: s2.id })).status).toBe(200);
    const forS2 = (await chats(s2.auth)).data.find((c) => c.id === row.id);
    expect(forS2.lastMessage).toMatchObject({ kind: 'system', text: `${org.user.name} added sales_executive ${s2.email.match(/^sales_executive(\d+)/)[1]}` });
    expect((await messagesOf(s2.auth, row.id)).map((m) => [m.kind, m.text])).toEqual([['system', forS2.lastMessage.text]]);
    expect((await chats(s1.auth)).data.find((c) => c.id === row.id)).toBeUndefined();
    // System messages do not count as unread.
    expect(forS2.unread).toBe(0);

    // A lead that only one person works on gets no thread until someone else is involved.
    const own = (await api.post('/api/v1/leads').set(s1.auth).send({ firstName: 'Solo', phone: '9876500012' })).body.data;
    expect((await chats(s1.auth)).data.find((c) => c.ref?.id === own.id)).toBeUndefined();
  });

  it('creates the ticket chat when a technician is assigned', async () => {
    const org = await newOrg('ChatAutoSvc');
    const tech = await addMember(org, 'technician');
    const svc = (await api.post('/api/v1/services').set(org.auth).send({ customer: { name: 'Lakshmi Stores', phone: '9876500013' }, issueType: 'CCTV not recording' })).body.data;
    expect((await chats(org.auth)).data.find((c) => c.ref?.id === svc.id)).toBeUndefined();
    expect((await api.post(`/api/v1/services/${svc.id}/assign`).set(org.auth).send({ technicianId: tech.id })).status).toBe(200);
    const row = (await chats(tech.auth)).data.find((c) => c.ref?.id === svc.id);
    expect(row).toMatchObject({ kind: 'record', name: expect.stringMatching(/Ticket #\d+ · Lakshmi Stores/) });
    expect(row.lastMessage).toMatchObject({ kind: 'system', text: expect.stringContaining(`${org.user.name} added technician`) });
    const members = (await api.get(`/api/v1/chats/${row.id}`).set(tech.auth)).body.data.members.map((m) => m.id);
    expect(members.sort()).toEqual([org.user.id, tech.id].sort());
  });
});

describe('mentions, roles and voice duration', () => {
  it('stores @mentions of members and notifies each of them, in groups and record chats', async () => {
    const org = await newOrg('ChatMention');
    const a = await addMember(org, 'sales_executive');
    const b = await addMember(org, 'technician');
    const outsider = await addMember(org, 'staff');
    const g = (await api.post('/api/v1/chats').set(org.auth).send({ name: 'Ops', memberIds: [a.id, b.id] })).body.data;
    const m = await send(org.auth, g.id, { text: 'Please check this @sales', mentions: [a.id, outsider.id, org.user.id] });
    expect(m.status).toBe(201);
    // Only members other than the sender can be tagged.
    expect(m.body.data.mentions).toEqual([{ id: a.id, name: expect.stringMatching(/^sales_executive/) }]);
    // The sender's role is shown with their name.
    expect(m.body.data.userRole).toBe('Tenant Admin');
    const tagged = await notificationsOf(a, 'chat.mention');
    expect(tagged).toHaveLength(1);
    expect(tagged[0]).toMatchObject({ title: `${org.user.name} mentioned you in Ops`, link: `/chat?c=${g.id}` });
    expect(await notificationsOf(b, 'chat.mention')).toHaveLength(0);
    expect(await notificationsOf(outsider, 'chat.mention')).toHaveLength(0);
    expect((await api.get(`/api/v1/chats/${g.id}/messages`).set(b.auth)).body.data[1].mentions.map((x) => x.id)).toEqual([a.id]);

    // Record chats too: the lead's assignee is tagged in the lead discussion.
    const lead = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Mention', phone: '9876500014', assigneeId: a.id })).body.data;
    const thread = (await api.post('/api/v1/chats/record').set(org.auth).send({ kind: 'lead', id: lead.id })).body.data;
    await send(org.auth, thread.id, { text: '@sales call them today', mentions: [a.id] });
    const again = await notificationsOf(a, 'chat.mention');
    expect(again).toHaveLength(2);
    expect(again[0]).toMatchObject({ title: expect.stringContaining(`in ${thread.name}`), link: `/chat?c=${thread.id}` });
  });

  it('keeps the duration of voice messages for previews', async () => {
    const org = await newOrg('ChatVoice');
    const tech = await addMember(org, 'technician');
    const chatId = (await api.post('/api/v1/chats/dm').set(org.auth).send({ userId: tech.id })).body.data.id;
    const voice = (await upload(org.auth, 'chat.media', { name: 'voice.webm', type: 'audio/webm', body: Buffer.from('fake-opus-audio') })).body.data;
    const m = await send(org.auth, chatId, { fileIds: [voice.id], duration: 14.4 });
    expect(m.body.data).toMatchObject({ kind: 'voice', duration: 14 });
    expect((await chats(tech.auth)).data.find((c) => c.id === chatId).lastMessage.text).toBe('🎤 Voice message (0:14)');
    // Replies quote the voice message with its length too.
    const r = await send(tech.auth, chatId, { text: 'Got it', replyTo: m.body.data.id });
    expect(r.body.data.replyTo.text).toBe('🎤 Voice message (0:14)');
    // A duration on anything that is not a voice message is ignored.
    const t = await send(org.auth, chatId, { text: 'hello', duration: 30 });
    expect(t.body.data.duration).toBeNull();
    expect((await send(org.auth, chatId, { fileIds: [voice.id], duration: 99999 })).status).toBe(422);
  });
});

