/**
 * How long the API keeps a quiet connection open. Node shuts one after 5 s (and 1 s more), but whatever stands in front of the API (Render's
 * proxy, a load balancer, the web app's own proxy while it is developed) holds its side of a connection longer and then sends the next
 * request down one that is just closing: the person gets a 502 "socket hang up" for a request that was fine. Keeping ours open longer than
 * any of them (a cloud load balancer waits 60 s) makes the side in front close first, so a request never meets a closing connection.
 */
export const KEEP_ALIVE_MS = 65_000;

export function keepConnectionsOpen(server) {
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  // Node asks for the headers timeout to be longer than the keep-alive timeout: otherwise a connection can be cut while it waits for its next request.
  server.headersTimeout = KEEP_ALIVE_MS + 1_000;
  return server;
}
