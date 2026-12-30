/**
 * Load test (Phase 9): read-only API traffic against a running MangoFlo server, with latency
 * percentiles per page.
 *
 *   LOAD_PASSWORD=… node src/scripts/load-test.js --url http://localhost:4000 --rate 8 --duration 30
 *   LOAD_PASSWORD=… node src/scripts/load-test.js --url http://localhost:4001 --concurrency 20 --duration 30
 *
 * --rate N         open loop: N requests a second whatever the server does. Latency is counted from
 *                  when each request was due, so a slow server cannot hide its queue (no
 *                  coordinated omission). This is how real users arrive.
 * --concurrency C  closed loop: C clients, each sending its next request when the last one ends.
 *                  Finds the most the server answers, but hides queueing: read its throughput, not
 *                  its latency, as the capacity.
 * --email          the account to sign in as (default admin@demo.local); the password comes from
 *                  LOAD_PASSWORD and is never printed.
 * --portal K       a partner portal instead: K is distributor, dealer or vendor. Signs in as
 *                  K@demo.local (unless --email) and reads that portal's own pages.
 *
 * Only GET requests are sent: nothing is created or changed. It signs in once (the sign-in limit is
 * 30 in 15 minutes). The server's own limit is 600 requests a minute per address, except a server
 * started with NODE_ENV=test. It refuses any address but this computer's unless LOAD_ALLOW_REMOTE=1:
 * load a real deployment only with its owner's agreement.
 */
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']] : a), []));
const BASE = (args.url || 'http://localhost:4000').replace(/\/$/, '');
const DURATION = Number(args.duration || 30) * 1000;
const RATE = args.rate ? Number(args.rate) : null;
const CONC = args.concurrency ? Number(args.concurrency) : null;
const TRADE = ['/portal/me', '/portal/trade/summary', '/portal/trade/reports', '/portal/trade/purchases?limit=20', '/portal/trade/orders?limit=20', '/portal/trade/returns?limit=20', '/portal/trade/stock', '/portal/trade/units?limit=20', '/portal/trade/payments?limit=20', '/portal/trade/claims?limit=20', '/portal/trade/bills?limit=20'];
const PORTAL = {
  distributor: [...TRADE, '/portal/trade/sales?limit=20', '/portal/trade/dealers'],
  dealer: [...TRADE, '/portal/trade/retail?limit=20', '/portal/trade/suppliers'],
  vendor: ['/portal/me', '/portal/vendor/summary', '/portal/vendor/orders?limit=20', '/portal/vendor/bills?limit=20', '/portal/vendor/payments?limit=20', '/portal/vendor/statement'],
};
if (args.portal && !PORTAL[args.portal]) { console.error(`--portal is one of ${Object.keys(PORTAL).join(', ')}.`); process.exit(2); }
const EMAIL = args.email || (args.portal ? `${args.portal}@demo.local` : 'admin@demo.local');
const PATHS = (args.paths ? args.paths.split(',') : args.portal ? PORTAL[args.portal] : [
  '/leads?limit=20',
  '/customers?limit=20',
  '/billing/docs?type=invoice&limit=20',
  '/services?limit=20',
  '/tasks',
  '/guide/today',
  '/objectives',
  '/forecast/stock',
  '/forecast/payments',
  '/forecast/delays',
  '/assist/approvals?status=pending',
  '/notifications',
]).map((p) => `/api/v1${p}`);

const host = new URL(BASE).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(host) && process.env.LOAD_ALLOW_REMOTE !== '1') {
  console.error(`Refusing to load ${host}: only this computer, unless LOAD_ALLOW_REMOTE=1 (with the owner's agreement).`);
  process.exit(2);
}
if (!process.env.LOAD_PASSWORD) { console.error('Set LOAD_PASSWORD (it is never printed).'); process.exit(2); }
if (!RATE === !CONC) { console.error('Give either --rate or --concurrency.'); process.exit(2); }

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : 0);
const ms = (n) => `${n.toFixed(0)} ms`;

async function signIn() {
  const r = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: process.env.LOAD_PASSWORD }) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.data?.accessToken) { console.error(`Sign-in failed: HTTP ${r.status}`); process.exit(1); }
  return body.data.accessToken;
}

const results = []; // { path, status, latency (from due time), service (from send) }
async function one(token, path, due) {
  const sentAt = performance.now();
  let status = 0;
  try {
    const r = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    status = r.status;
    await r.arrayBuffer();
  } catch { status = -1; }
  const end = performance.now();
  results.push({ path, status, latency: end - due, service: end - sentAt });
}

async function openLoop(token) {
  const start = performance.now();
  const total = Math.floor((DURATION / 1000) * RATE);
  const inflight = new Set();
  let late = 0;
  for (let i = 0; i < total; i++) {
    const due = start + (i * 1000) / RATE;
    const wait = due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    else if (wait < -50) late++;
    const p = one(token, PATHS[i % PATHS.length], due);
    inflight.add(p);
    p.finally(() => inflight.delete(p));
  }
  await Promise.all(inflight);
  return { wall: performance.now() - start, late };
}

async function closedLoop(token) {
  const start = performance.now();
  let i = 0;
  await Promise.all(Array.from({ length: CONC }, async () => {
    while (performance.now() - start < DURATION) await one(token, PATHS[i++ % PATHS.length], performance.now());
  }));
  return { wall: performance.now() - start, late: 0 };
}

const token = await signIn();
// One warm-up pass so the first requests do not measure start-up.
for (const p of PATHS) await one(token, p, performance.now());
results.length = 0;

const { wall, late } = RATE ? await openLoop(token) : await closedLoop(token);
const ok = results.filter((r) => r.status >= 200 && r.status < 300);
const byStatus = {};
for (const r of results) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
const lat = ok.map((r) => r.latency).sort((a, b) => a - b);
console.log(`\n${RATE ? `Open loop at ${RATE} requests a second` : `Closed loop with ${CONC} clients`} for ${(wall / 1000).toFixed(1)} s against ${BASE}`);
console.log(`Requests: ${results.length} · answered OK: ${ok.length} · by status: ${JSON.stringify(byStatus)}${late ? ` · sent late by the client: ${late}` : ''}`);
console.log(`Throughput: ${(ok.length / (wall / 1000)).toFixed(1)} OK answers a second`);
console.log(`Latency${RATE ? ' (from when each request was due)' : ''}: p50 ${ms(pct(lat, 50))} · p90 ${ms(pct(lat, 90))} · p99 ${ms(pct(lat, 99))} · max ${ms(lat[lat.length - 1] || 0)}`);
console.log('\nPer page (OK answers): p50 / p99, count, other statuses');
for (const p of PATHS) {
  const rows = results.filter((r) => r.path === p);
  const good = rows.filter((r) => r.status >= 200 && r.status < 300).map((r) => r.latency).sort((a, b) => a - b);
  const bad = rows.filter((r) => !(r.status >= 200 && r.status < 300));
  const badBy = bad.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {});
  console.log(`  ${p.replace('/api/v1', '').padEnd(38)} ${ms(pct(good, 50)).padStart(7)} / ${ms(pct(good, 99)).padStart(7)}  ${String(good.length).padStart(5)}${bad.length ? `  ${JSON.stringify(badBy)}` : ''}`);
}
