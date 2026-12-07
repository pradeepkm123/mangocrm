import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const upload = (auth, purpose = 'user.photo', type = 'image/png') => api.post('/api/v1/files').set(auth).field('purpose', purpose).attach('file', PNG, { filename: 'me.png', contentType: type });

describe('profile photos', () => {
  it('sets and removes my photo and exposes a signed URL', async () => {
    const a = await newOrg('Photo');
    const f = await upload(a.auth);
    const set = await api.put('/api/v1/users/me/photo').set(a.auth).send({ fileId: f.body.data.id });
    expect(set.status).toBe(200);
    const me = await api.get('/api/v1/auth/me').set(a.auth);
    expect(me.body.data.user.photoUrl).toMatch(/^\/api\/v1\/files\/[a-f0-9]{24}\/raw\?exp=\d+&sig=/);
    expect((await api.get(me.body.data.user.photoUrl)).status).toBe(200);
    const people = await api.get('/api/v1/users/people').set(a.auth);
    expect(people.body.data.find((p) => p.id === a.user.id).photoUrl).toBeTruthy();
    await api.delete('/api/v1/users/me/photo').set(a.auth).expect(200);
    expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data.user.photoUrl).toBeNull();
  });

  it('rejects files with the wrong purpose, from another tenant, or set by non-admins', async () => {
    const a = await newOrg('PhotoA');
    const b = await newOrg('PhotoB');
    const wrong = await upload(a.auth, 'chat.media');
    expect((await api.put('/api/v1/users/me/photo').set(a.auth).send({ fileId: wrong.body.data.id })).status).toBe(400);
    const foreign = await upload(b.auth);
    expect((await api.put('/api/v1/users/me/photo').set(a.auth).send({ fileId: foreign.body.data.id })).status).toBe(400);
    const sales = await addMember(a, 'sales_executive');
    const mine = await upload(sales.auth);
    expect((await api.put(`/api/v1/users/${a.user.id}/photo`).set(sales.auth).send({ fileId: mine.body.data.id })).status).toBe(403);
    // An admin can set a member's photo with a file they uploaded.
    const adminFile = await upload(a.auth);
    expect((await api.put(`/api/v1/users/${sales.id}/photo`).set(a.auth).send({ fileId: adminFile.body.data.id })).status).toBe(200);
    // …but not for a user of another organization.
    expect((await api.put(`/api/v1/users/${b.user.id}/photo`).set(a.auth).send({ fileId: adminFile.body.data.id })).status).toBe(404);
  });
});

describe('web push', () => {
  it('reports not configured and never pretends to subscribe or send', async () => {
    const a = await newOrg('Push');
    const key = await api.get('/api/v1/push/key').set(a.auth);
    expect(key.body.data).toEqual({ configured: false, publicKey: null });
    const sub = await api.post('/api/v1/push/subscribe').set(a.auth).send({ endpoint: 'https://push.example.com/abc', keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(12) } });
    expect(sub.body.data.subscribed).toBe(false);
    const test = await api.post('/api/v1/push/test').set(a.auth);
    expect(test.body.data).toEqual({ sent: 0, configured: false });
  });

  it('validates subscriptions', async () => {
    const a = await newOrg('Push2');
    const bad = await api.post('/api/v1/push/subscribe').set(a.auth).send({ endpoint: 'http://insecure.example.com', keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(12) } });
    expect(bad.status).toBe(422);
  });
});
