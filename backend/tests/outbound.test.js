import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { isPrivateIp, assertPublicUrl } from '../src/utils/outbound.js';
import { setSetting } from '../src/services/settings.service.js';

/**
 * A company's own AI provider address cannot point the server at itself or a private network
 * (server-side request forgery), and a company's Claude setup never runs on the server's own key.
 */
useTestApp();

const V = '/api/v1';
const AI_VARS = ['AI_PROVIDER', 'AI_MODEL', 'AI_API_KEY', 'AI_BASE_URL', 'AI_TIMEOUT_MS', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
const saved = {};
afterEach(() => { for (const k of AI_VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } vi.restoreAllMocks(); });

describe('outbound addresses (pure)', () => {
  it('knows private, loopback, link-local and reserved addresses, also written as IPv6', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::10.0.0.1', 'not-an-ip']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) expect(isPrivateIp(ip), ip).toBe(false);
  });

  it('refuses http, local names, private addresses and credentials in the address', async () => {
    for (const bad of ['http://api.example.com/v1', 'https://localhost:11434', 'https://ollama.local', 'https://metadata.google.internal/computeMetadata', 'https://127.0.0.1/v1', 'https://169.254.169.254/latest', 'https://[::1]/v1', 'https://[::ffff:7f00:1]/', 'https://user:pw@api.example.com', 'ftp://example.com', 'not a url']) {
      await expect(assertPublicUrl(bad), bad).rejects.toMatchObject({ status: 400, code: 'UNSAFE_ADDRESS' });
    }
    await expect(assertPublicUrl('https://8.8.8.8/v1')).resolves.toBeUndefined();
  });

  it('the server’s owner may allow its own network; credentials in the address stay refused', async () => {
    process.env.AI_ALLOW_PRIVATE_ADDRESSES = 'true';
    try {
      for (const fine of ['http://127.0.0.1:11434/v1', 'http://localhost:11434', 'https://192.168.1.20/v1']) await expect(assertPublicUrl(fine), fine).resolves.toBeUndefined();
      for (const bad of ['https://user:pw@127.0.0.1', 'ftp://127.0.0.1', 'not a url']) await expect(assertPublicUrl(bad), bad).rejects.toMatchObject({ code: 'UNSAFE_ADDRESS' });
    } finally {
      delete process.env.AI_ALLOW_PRIVATE_ADDRESSES;
    }
    await expect(assertPublicUrl('http://127.0.0.1:11434/v1')).rejects.toMatchObject({ code: 'UNSAFE_ADDRESS' });
  });
});

describe('a company’s AI settings cannot reach the server or its network', () => {
  let org, sales;
  beforeAll(async () => {
    for (const k of AI_VARS) saved[k] = process.env[k];
    org = await newOrg('Outbound');
    await setOrgPlan(org, 'enterprise');
    sales = await addMember(org, 'sales_executive');
  });

  it('saving an unsafe address is refused, and nothing is called', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    for (const baseUrl of ['http://169.254.169.254/latest/meta-data', 'https://127.0.0.1:4000/api', 'https://localhost:11434', 'https://[::ffff:a9fe:a9fe]/', 'http://ollama.example.com']) {
      const r = await api.put(`${V}/assist/ai/settings`).set(org.auth).send({ primary: { provider: 'openai', model: 'm', key: 'sk-company', baseUrl } });
      expect(r.status, baseUrl).toBe(400);
      expect(r.body.error.code).toBe('UNSAFE_ADDRESS');
    }
    // Ollama's default address is the server's own machine: a company must give its own.
    const ollama = await api.put(`${V}/assist/ai/settings`).set(org.auth).send({ fallback: { provider: 'ollama', model: 'llama' } });
    expect(ollama.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    expect((await api.get(`${V}/assist/ai/settings`).set(org.auth)).body.data.primary).toBeNull();
  });

  it('an unsafe address stored before the check is refused when used, before any call', async () => {
    await setSetting({ tenantId: org.user.tenantId }, 'ai.settings', { primary: { provider: 'ollama', model: 'llama', baseUrl: 'http://169.254.169.254' } }, { merge: false });
    const spy = vi.spyOn(globalThis, 'fetch');
    const t = await api.post(`${V}/assist/ai/test`).set(org.auth);
    expect(t.status).toBe(400);
    expect(t.body.error.code).toBe('UNSAFE_ADDRESS');
    const g = await api.post(`${V}/guide/ask`).set(sales.auth).send({ question: 'what is first today?' });
    expect(g.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    await setSetting({ tenantId: org.user.tenantId }, 'ai.settings', {}, { merge: false });
  });

  it('a company’s Claude setup needs its own key: the server’s key is never used for it', async () => {
    process.env.ANTHROPIC_API_KEY = 'server-own-key';
    const r = await api.put(`${V}/assist/ai/settings`).set(org.auth).send({ primary: { provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://claude-proxy.example.com' } });
    expect(r.status).toBe(200);
    expect(r.body.data.active).toMatchObject({ enabled: false, reason: 'No API key is saved' });
    const spy = vi.spyOn(globalThis, 'fetch');
    expect((await api.post(`${V}/assist/chat`).set(sales.auth).send({ message: 'how are my leads?' })).status).toBe(503);
    expect((await api.post(`${V}/assist/ai/test`).set(org.auth)).status).toBe(503);
    expect(spy).not.toHaveBeenCalled();
    await api.put(`${V}/assist/ai/settings`).set(org.auth).send({ primary: null });
  });
});
