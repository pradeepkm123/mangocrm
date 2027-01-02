import http from 'node:http';
import { describe, it, expect } from 'vitest';
import { keepConnectionsOpen, KEEP_ALIVE_MS } from '../src/config/http-server.js';

/**
 * A quiet connection must stay open longer than the proxy in front of the API keeps its side: Node's own 5 s (and 1 s) made a proxy
 * that reused its connection at the wrong moment get "socket hang up" (a 502) for a request that was fine.
 */
function serve(make) {
  const server = make(http.createServer((_req, res) => res.end('ok')));
  const sockets = [];
  server.on('connection', (s) => { const c = { closedByServer: false }; sockets.push(c); s.on('end', () => { c.peerEnded = true; }); s.on('close', () => { c.closed = true; c.closedByServer = !c.peerEnded; }); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, sockets, port: server.address().port })));
}

const ask = (agent, port) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, agent }, (res) => { res.resume(); res.on('end', resolve); }).on('error', reject);
});

describe('the API keeps a quiet connection open', () => {
  it('is set to 65 s, with the headers timeout above it', () => {
    const server = keepConnectionsOpen(http.createServer());
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_MS);
    expect(server.keepAliveTimeout).toBe(65_000);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
    server.close();
  });

  it('does not close a connection that has been quiet for 7 s, where Node on its own does', async () => {
    const tuned = await serve(keepConnectionsOpen);
    const plain = await serve((s) => s);
    const agents = [new http.Agent({ keepAlive: true }), new http.Agent({ keepAlive: true })];
    try {
      await Promise.all([ask(agents[0], tuned.port), ask(agents[1], plain.port)]);
      await new Promise((r) => setTimeout(r, 7000));
      // Node's default: the server closed the quiet connection (the window a proxy can write into).
      expect(plain.sockets).toHaveLength(1);
      expect(plain.sockets[0].closedByServer).toBe(true);
      // Ours: still open, and the next request goes down the same connection.
      expect(tuned.sockets).toHaveLength(1);
      expect(tuned.sockets[0].closed).toBeFalsy();
      await ask(agents[0], tuned.port);
      expect(tuned.sockets).toHaveLength(1);
    } finally {
      agents.forEach((a) => a.destroy());
      tuned.server.close();
      plain.server.close();
    }
  }, 30_000);
});
