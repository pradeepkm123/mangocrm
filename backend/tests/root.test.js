import { describe, it, expect } from 'vitest';
import { useTestApp, api } from './helpers.js';

useTestApp();

describe('the bare server address', () => {
  it('says what the server is and where the API, docs and health check are', async () => {
    const res = await api.get('/').expect(200);
    expect(res.body).toEqual({ name: 'MangoFlo API', status: 'ok', api: '/api/v1', docs: '/api/docs', health: '/api/v1/health' });
    // Render probes the address with HEAD.
    await api.head('/').expect(200);
  });

  it('still answers 404 for an address that does not exist, such as /api/tenants', async () => {
    const res = await api.get('/api/tenants').expect(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Route not found' });
    await api.get('/no-such-page').expect(404);
  });
});
