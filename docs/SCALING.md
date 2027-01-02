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
| Rate limits | Counted in the server's memory: 600 API requests a minute per address, failed sign-ins in 15 minutes: 30 per address, 10 per email and address, and a ceiling of 100 per email from every address that only slows (`middleware/signInLimit.js`), password-reset mails 20 an hour per address and 3 per email (`middleware/recoveryLimit.js`), 30 other auth requests per address in 15 minutes, 5 password tries for Mango in 15 minutes, upload limits | Each server counts on its own, so every limit is multiplied by the number of servers | Use a shared store for the limits (a Redis store for `express-rate-limit`, the same for the ceiling's own table in `signInLimit.js`, and for Mango's password tries in `assist/mango.js`). Not in memory already: the lock after five wrong passwords (per email and address, in the database: `SignInLock`), and the upload limits of portal logins (counted from the files stored) |
| Platform settings cache | Cleared at once when changed | Other servers see a change only after the cache's time runs out | Acceptable as it is, or clear the cache through Redis |
| AI-call pause after a "busy" reply | Per server | A busy provider may be tried again a little sooner | Acceptable as it is |
| Job timers | One timer per job | Every server's timer fires. Leases stop overlap, and the claims stop double work, but the job may run once per server per interval and find nothing to do | If that extra load matters, move the timers to BullMQ repeatable jobs on `REDIS_URL`. The job code stays the same |

Cost: a Redis service on Render (paid). Add it only when a second server is needed (decision 1 in `MANGOFLO_INTELLIGENCE_PLAN.md`).

**Sign-in limits with several servers.** No limit refuses a sign-in by email alone, so nobody who only knows a person's email address can lock that person out, on one server or on many: the failed-attempt counts and the lock after five wrong passwords belong to the pair (email, address), so a stranger locks only their own address; the ceiling on one email from every address only slows; and a device the person has signed in from before (a signed `kd_` cookie) is never held back by any of them. What is left: a stranger on the same public address as the person (an office) can still hold that one pair, for a device the person has not signed in from before. With N servers the in-memory counts are N times as generous (one address can make up to N times 10 failed attempts at one email); the lock in the database is shared by all servers.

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
