# Running MangoFlo on more than one server

MangoFlo runs as one server on Render today. This page says what already works with several servers, what must change before a second one is added, and how the server held up under load.

## Already safe with several servers

These are tested with three separate server processes on one database (`backend/tests/two-servers.test.js`):

- **Scheduled jobs.** Each run holds a lease per job and company (`JobLease`, `backend/src/jobs/lease.js`), so a job never runs twice at once for the same company.
- **Business events.** Each event is claimed before its listeners run (`backend/src/jobs/events.js`), so a listener that succeeded never runs again.
- **Reminders.** Each to-do is claimed before its reminder goes out, so it is reminded once.
- **Once-only work** (`JobOnce` keys), such as a rule's weekly proposal.
- **Approvals.** An approval is claimed before it runs, so it runs once (`backend/tests/mango-governance.test.js`).

In the test, 15 due to-dos were reminded once each and 40 events were handled once each, shared out among the three servers.

## What must change before a second server

| What | Today, with one server | With two or more | What to do |
|---|---|---|---|
| Live updates (socket.io) | Every browser is connected to the one server | A server only reaches the browsers connected to it, so some people miss live updates | Add the socket.io Redis adapter, using `REDIS_URL`, which is already in the settings schema. Also turn on sticky sessions at the load balancer, or use the WebSocket transport only |
| Rate limits | Counted in the server's memory: 600 API requests a minute per address, 30 sign-ins in 15 minutes, 5 password tries for Mango in 15 minutes, upload limits | Each server counts on its own, so every limit is multiplied by the number of servers | Use a shared store for the limits (a Redis store for `express-rate-limit`, and the same for Mango's password tries in `assist/mango.js`) |
| Platform settings cache | Cleared at once when changed | Other servers see a change only after the cache's time runs out | Acceptable as it is, or clear the cache through Redis |
| AI-call pause after a "busy" reply | Per server | A busy provider may be tried again a little sooner | Acceptable as it is |
| Job timers | One timer per job | Every server's timer fires. Leases stop overlap, and the claims stop double work, but the job may run once per server per interval and find nothing to do | If that extra load matters, move the timers to BullMQ repeatable jobs on `REDIS_URL`. The job code stays the same |

Cost: a Redis service on Render (paid). Add it only when a second server is needed (decision 1 in `MANGOFLO_INTELLIGENCE_PLAN.md`).

## Load test

`npm run load` (`backend/src/scripts/load-test.js`) sends read-only GET requests to 12 pages: leads, customers, invoices, tickets, to-dos, today's plan, objectives, the three forecasts, approvals and notifications.

- It signs in once, with the password taken from `LOAD_PASSWORD`. The password is never printed.
- It refuses any address but the computer it runs on, unless `LOAD_ALLOW_REMOTE=1` is set. Load a real deployment only with its owner's agreement.
- `--rate N` sends N requests a second, whatever the server does, and counts each request's time from when it was due. This is how real users arrive, and a slow server cannot hide its queue.
- `--concurrency C` runs C clients, each sending its next request when the last one ends. Use it to find the most the server answers. Its latency figures hide queueing.

```
LOAD_PASSWORD=… npm run load -- --url http://localhost:4000 --rate 8 --duration 30
```

Results on 24 December 2026. The test ran on one Windows PC, with the load test and the server on the same machine, against the in-memory database with the demo company. A Render server with MongoDB Atlas will give different figures, so repeat the test there before relying on them.

| Run | Answered | Latency |
|---|---|---|
| 8 requests a second for 30 s, normal limits | 240 of 240 | p50 33 ms, p99 66 ms, max 72 ms |
| 100 requests a second for 30 s, test-mode server (limits lifted) | 3,000 of 3,000 | p50 25 ms, p99 67 ms, max 81 ms |
| 20 clients for 30 s, test-mode server | 4,717, about 157 a second | p50 119 ms, p99 206 ms (includes waiting in the queue) |

No errors in any run. With 20 clients, the slowest pages were the delay report (p99 229 ms) and the stock forecast (p99 207 ms).

**Limit to watch:** the API allows 600 requests a minute per address. An office where everyone shares one internet address shares those 600. The app trusts Render's proxy, so the limit counts each office's address, not Render's.
