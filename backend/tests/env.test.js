import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  vi.resetModules();
  // Mongoose lives outside the module reset; forget its models so the app can be loaded again.
  for (const name of mongoose.modelNames()) mongoose.deleteModel(name);
});

async function loadEnv(vars) {
  vi.resetModules();
  Object.assign(process.env, vars);
  return (await import('../src/config/env.js')).default;
}

describe('environment', () => {
  it('matches the website however its address is written: a browser sends it without a trailing slash', async () => {
    const env = await loadEnv({ CORS_ORIGINS: 'https://mangoflo.onrender.com/ , http://localhost:5173', APP_URL: 'https://mangoflo.onrender.com/' });
    expect(env.corsOrigins).toEqual(['https://mangoflo.onrender.com', 'http://localhost:5173']);
    // Links in emails are APP_URL + '/reset-password?…', so no double slash.
    expect(env.APP_URL).toBe('https://mangoflo.onrender.com');
  });

  it("lets the website through the browser's CORS check even with the slash in CORS_ORIGINS", async () => {
    await loadEnv({ CORS_ORIGINS: 'https://mangoflo.onrender.com/' });
    const { createApp } = await import('../src/app.js');
    const preflight = (origin) => request(createApp()).options('/api/v1/auth/login')
      .set('Origin', origin).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'content-type');
    const ok = await preflight('https://mangoflo.onrender.com');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe('https://mangoflo.onrender.com');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    // Any other site still gets no CORS headers.
    expect((await preflight('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
  });

  it('leaves addresses without a trailing slash as they are', async () => {
    const env = await loadEnv({ CORS_ORIGINS: 'https://mangoflo.onrender.com', APP_URL: 'http://localhost:5173' });
    expect(env.corsOrigins).toEqual(['https://mangoflo.onrender.com']);
    expect(env.APP_URL).toBe('http://localhost:5173');
  });
});

describe('AI calls switch', () => {
  // The test settings switch it on (vitest.config.js); unset means off.
  it('is off unless AI_CALLS_ENABLED is true: no module, no route, nothing on the role checklist', async () => {
    delete process.env.AI_CALLS_ENABLED;
    const env = await loadEnv({});
    expect(env.aiCallsEnabled).toBe(false);
    const { modules } = await import('../src/modules/index.js');
    expect(modules.map((m) => m.key)).not.toContain('aicalls');
    expect(modules.some((m) => m.paths?.includes('/ai-calls'))).toBe(false);
    const { permissionCatalog } = await import('../src/config/permissions.js');
    expect(permissionCatalog().items.map((i) => i.key)).not.toContain('ai_calls.manage');
    // Bolna's call-report link is gone too (it is public when on).
    const { createApp } = await import('../src/app.js');
    const res = await request(createApp()).post('/api/v1/ai-calls/hook/anything').send({});
    expect(res.status).toBe(401); // no public route left, so it falls through to sign-in
  });

  it('counts a blank setting as off', async () => {
    expect((await loadEnv({ AI_CALLS_ENABLED: '' })).aiCallsEnabled).toBe(false);
    expect((await loadEnv({ AI_CALLS_ENABLED: 'false' })).aiCallsEnabled).toBe(false);
  });

  it('is on with AI_CALLS_ENABLED=true', async () => {
    const env = await loadEnv({ AI_CALLS_ENABLED: 'true' });
    expect(env.aiCallsEnabled).toBe(true);
    const { modules } = await import('../src/modules/index.js');
    expect(modules.map((m) => m.key)).toContain('aicalls');
    const { permissionCatalog } = await import('../src/config/permissions.js');
    expect(permissionCatalog().items.map((i) => i.key)).toContain('ai_calls.manage');
  });

  it('turns down any other value instead of guessing', async () => {
    vi.resetModules();
    process.env.AI_CALLS_ENABLED = 'yes';
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(import('../src/config/env.js')).rejects.toThrow('exit');
    exit.mockRestore();
    err.mockRestore();
  });
});
