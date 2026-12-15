import { describe, it, expect, afterEach } from 'vitest';
import { useTestApp, api, newOrg } from './helpers.js';

useTestApp();

// A short "recording": what matters here is the bytes and their ranges, not the sound.
const CLIP = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
const binary = (res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const upload = async (org) =>
  (await api.post('/api/v1/files').set(org.auth).field('purpose', 'task.voice').attach('file', CLIP, { filename: 'voice.webm', contentType: 'audio/webm' }).expect(201)).body.data;
const pathOf = (url) => url.replace(/^https?:\/\/[^/]+/, '');
const get = (url, range) => {
  const req = api.get(pathOf(url)).buffer(true).parse(binary);
  return range ? req.set('Range', range) : req;
};

afterEach(() => {
  delete process.env.PUBLIC_API_URL;
  delete process.env.RENDER_EXTERNAL_URL;
  delete process.env.STATIC_DIR;
});

describe('voice messages and other files, for a website hosted apart from the API', () => {
  it('links to the API by its full address when the API runs on its own, as on Render', async () => {
    const a = await newOrg('LinkA');
    // On your own computer the dev server passes /api on, so the link stays short.
    expect((await upload(a)).url).toMatch(/^\/api\/v1\/files\/[a-f0-9]{24}\/raw\?exp=\d+&sig=/);

    process.env.RENDER_EXTERNAL_URL = 'https://mangocrmbackend.onrender.com';
    const f = await upload(a);
    expect(f.url).toMatch(/^https:\/\/mangocrmbackend\.onrender\.com\/api\/v1\/files\/[a-f0-9]{24}\/raw\?/);
    expect((await get(f.url)).status).toBe(200);
    // Task lists carry the same full link for the voice message.
    const task = await api.post('/api/v1/tasks').set(a.auth).send({ title: 'Voice message', date: new Date().toISOString().slice(0, 10), time: '17:00', voiceFileId: f.id, voiceSeconds: 6 }).expect(201);
    expect(task.body.data.voiceUrl).toMatch(/^https:\/\/mangocrmbackend\.onrender\.com\/api\/v1\/files\//);

    // PUBLIC_API_URL names another address.
    process.env.PUBLIC_API_URL = 'https://api.example.test/';
    expect((await api.get(`/api/v1/files/${f.id}`).set(a.auth)).body.data.url).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/files\//);

    // When the API also serves the website (the Docker image), links stay on that one address.
    process.env.STATIC_DIR = '/app/web';
    expect((await api.get(`/api/v1/files/${f.id}`).set(a.auth)).body.data.url).toMatch(/^\/api\/v1\/files\//);
  });

  it('lets the website on another address show and play the file', async () => {
    const f = await upload(await newOrg('LinkB'));
    const res = await get(f.url).expect(200);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-type']).toBe('audio/webm');
    expect(Buffer.compare(res.body, CLIP)).toBe(0);
  });

  it('sends the part of the file a player asks for (seeking; Safari and iPhones need it to play)', async () => {
    const f = await upload(await newOrg('Range'));
    const part = async (range, status, contentRange, bytes) => {
      const res = await get(f.url, range).expect(status);
      expect(res.headers['content-range']).toBe(contentRange);
      if (bytes) {
        expect(Number(res.headers['content-length'])).toBe(bytes.length);
        expect(Buffer.compare(res.body, bytes)).toBe(0);
      }
    };
    await part('bytes=0-', 206, 'bytes 0-999/1000', CLIP); // Chrome's first request
    await part('bytes=100-199', 206, 'bytes 100-199/1000', CLIP.subarray(100, 200));
    await part('bytes=990-', 206, 'bytes 990-999/1000', CLIP.subarray(990));
    await part('bytes=-5', 206, 'bytes 995-999/1000', CLIP.subarray(995));
    await part('bytes=900-5000', 206, 'bytes 900-999/1000', CLIP.subarray(900));
    await part('bytes=1000-', 416, 'bytes */1000');
    // Several ranges at once, or nonsense, get the whole file.
    for (const r of ['bytes=0-1,5-6', 'bytes=abc', 'items=0-5']) {
      const res = await get(f.url, r).expect(200);
      expect(Buffer.compare(res.body, CLIP)).toBe(0);
    }
  });

  it('still refuses a link with a wrong or expired signature', async () => {
    const f = await upload(await newOrg('Sig'));
    await api.get(pathOf(f.url).replace(/sig=[^&]+/, 'sig=00')).set('Range', 'bytes=0-').expect(403);
  });
});
