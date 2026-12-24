import { describe, it, expect, beforeAll } from 'vitest';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, dbUri } from './helpers.js';
import { BusinessEvent, Notification } from '../src/models/index.js';
import { localDate } from '../src/services/helpers.js';

/**
 * Phase 9: several servers on one database do no double work. Three separate Node processes (each
 * its own lease owner) run the reminder pass and the event dispatcher at the same instant: every
 * due to-do is reminded once, and every event's listener runs once.
 */
useTestApp();

const V = '/api/v1';
const here = path.dirname(fileURLToPath(import.meta.url));
const SERVERS = 3;

/** Starts one server process; resolves with what it reports. No .env is read in it. */
function server(startAt) {
  return new Promise((resolve, reject) => {
    const env = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_ENV: 'test', LOG_LEVEL: 'silent', DOTENV_CONFIG_PATH: path.join(here, 'no-such.env'),
      MONGO_URI: dbUri(), PUBLIC_API_URL: '', RENDER_EXTERNAL_URL: '', STATIC_DIR: '', INVENTORY_MONGO_URI: '', INVENTORY_COMPANY: '',
    };
    const child = spawn(process.execPath, [path.join(here, 'fixtures', 'server-worker.js'), dbUri(), String(startAt)], { cwd: path.join(here, '..'), env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('exit', (code) => {
      const line = out.split('\n').find((l) => l.startsWith('RESULT '));
      if (code !== 0 || !line) reject(new Error(`server exited ${code}: ${err.slice(-1500)}`));
      else resolve(JSON.parse(line.slice('RESULT '.length)));
    });
  });
}

describe('two servers, no double work', () => {
  let org, tenantId;
  const TODOS = 15;
  const EVENTS = 40;
  beforeAll(async () => {
    org = await newOrg('Two Servers');
    tenantId = org.user.tenantId;
    const today = localDate('Asia/Kolkata');
    for (let i = 0; i < TODOS; i++) {
      expect((await api.post(`${V}/tasks`).set(org.auth).send({ title: `Due to-do ${i + 1}`, date: today })).status).toBe(201);
    }
    const now = new Date(Date.now() - 1000);
    await BusinessEvent.insertMany(Array.from({ length: EVENTS }, (_, i) => ({ tenantId, name: 'two.servers.ping', payload: { n: i }, status: 'pending', nextAt: now })));
  });

  it('reminders go out once and each event is handled once, with three servers at the same moment', async () => {
    const startAt = Date.now() + 6000; // time for every process to load before they all start
    const results = await Promise.all(Array.from({ length: SERVERS }, () => server(startAt)));
    // Three different servers took part.
    expect(new Set(results.map((r) => r.owner)).size).toBe(SERVERS);

    // Every due to-do was reminded exactly once, by whichever server claimed it.
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(TODOS);
    const notes = await Notification.find({ tenantId, type: 'task.due' }).select('body').lean();
    expect(notes).toHaveLength(TODOS);
    expect(new Set(notes.map((n) => n.body)).size).toBe(TODOS);

    // Every event's listener ran once, and every event is done.
    const ran = await mongoose.connection.collection('test_side_effects').find({}).toArray();
    expect(ran).toHaveLength(EVENTS);
    expect(new Set(ran.map((r) => r.eventId)).size).toBe(EVENTS);
    // They really raced: the events were shared out among more than one server.
    expect(new Set(ran.map((r) => r.owner)).size).toBeGreaterThan(1);
    expect(results.reduce((n, r) => n + r.handled, 0)).toBeGreaterThanOrEqual(EVENTS);
    expect(await BusinessEvent.countDocuments({ tenantId, name: 'two.servers.ping', status: 'done' })).toBe(EVENTS);
    // The reminders' own events were recorded once each, whichever server sent them.
    expect(await BusinessEvent.countDocuments({ tenantId, name: 'task.due' })).toBe(TODOS);
  }, 90_000);
});
