import dns from 'node:dns';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import env from '../../config/env.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { getSecret } from '../../services/settings.service.js';

/**
 * The company's inventory software keeps its own MongoDB database. The CRM reads it and never writes
 * to it: the Super Admin pastes the database address once (stored encrypted per company, see
 * setSecret), or the server has it in INVENTORY_MONGO_URI (see serverAddress), and every query goes
 * through readOnly() below, which offers find, aggregate (without $out or $merge), countDocuments and
 * distinct only. A read-only database user is still recommended.
 */
export const KEY = 'warehouse.connection';

/** How long connecting may take before the CRM says the database did not answer. */
const TIMEOUT_MS = Number(process.env.INVENTORY_TIMEOUT_MS) || 10_000;
/** The longest one query may run on the inventory database. */
const QUERY_MS = 20_000;
/** A company's client is closed after this long without a request. */
const IDLE_MS = 10 * 60_000;

/** The demo company's sample inventory: a database of its own on the CRM's server (see seed.js). */
export const demoDbName = () => `${mongoose.connection.name || 'crm'}_inventory_demo`;

/** URI options a company may keep in its address; anything else (file paths, cloud sign-ins) is refused. */
const OPTIONS = new Set([
  'retrywrites', 'retryreads', 'w', 'appname', 'authsource', 'authmechanism', 'tls', 'ssl', 'replicaset',
  'readpreference', 'directconnection', 'loadbalanced', 'srvmaxhosts', 'srvservicename', 'compressors',
  'maxpoolsize', 'connecttimeoutms', 'sockettimeoutms', 'serverselectiontimeoutms', 'readconcernlevel',
]);
const MECHANISMS = new Set(['scram-sha-1', 'scram-sha-256', 'default']);
/** Hosts inside the server's own network: not reachable as a company's database in production. */
const PRIVATE = [/^localhost$/, /^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^\[?::1?\]?$/, /^\[?f[cd][0-9a-f]{2}:/i, /\.(internal|local|localhost)$/];
const URI = /^(mongodb(?:\+srv)?):\/\/(?:([^@/?#]*)@)?([^/?#]+)(?:\/([^?#]*))?(?:\?([^#]*))?$/i;
const DB_NAME = /^[^/\\. "$*<>:|?]{1,63}$/;

const bad = (message) => new ApiError(400, 'INVENTORY_ADDRESS', message);

/** Reads a MongoDB address: host(s), database, user. Throws a plain-language 400 for anything unusable. */
export function parseUri(raw) {
  const uri = String(raw || '').trim();
  const m = URI.exec(uri);
  if (!m) throw bad('This is not a MongoDB address. It starts with mongodb+srv:// or mongodb:// — copy it from MongoDB Atlas → Connect → Drivers.');
  const [, scheme, cred, hostPart, path, query] = m;
  let database;
  try {
    database = decodeURIComponent((path || '').split('/')[0] || '');
  } catch {
    throw bad('The database name in the address is not readable.');
  }
  if (!database) throw bad('Add the database name at the end of the address, after the last “/”, for example …mongodb.net/inventory');
  if (!DB_NAME.test(database)) throw bad('The database name in the address is not valid.');
  const hosts = hostPart.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!hosts.length) throw bad('The address has no server name.');
  const bare = hosts.map((h) => h.replace(/:\d+$/, ''));
  if (env.isProd && bare.some((h) => PRIVATE.some((re) => re.test(h)))) {
    throw bad('The inventory database must be on the internet (for example MongoDB Atlas). Addresses inside the CRM server’s own network are not allowed.');
  }
  for (const pair of (query || '').split('&').filter(Boolean)) {
    const [k, v = ''] = pair.split('=');
    const key = decodeURIComponent(k).toLowerCase();
    if (!OPTIONS.has(key)) throw bad(`Remove “${decodeURIComponent(k)}” from the address: the CRM does not use that setting.`);
    if (key === 'authmechanism' && !MECHANISMS.has(decodeURIComponent(v).toLowerCase())) throw bad('Use a database user name and password (SCRAM) for the inventory database.');
  }
  let user = '';
  if (cred) {
    try {
      user = decodeURIComponent(cred.split(':')[0]);
    } catch {
      user = '';
    }
  }
  return { uri, scheme: scheme.toLowerCase(), user, hosts: bare, host: [...new Set(bare)].join(', '), database };
}

/** What the page shows about a saved address: never the password. */
export const describe = (p) => ({ host: p.host, database: p.database, user: p.user || null });

// Node's own resolver cannot look up mongodb+srv addresses on some computers (it asks 127.0.0.1).
// DNS_SERVER (comma-separated addresses) points it at a working server; set only where needed.
let dnsDone = false;
function useDnsServer() {
  if (dnsDone || !process.env.DNS_SERVER) return;
  dnsDone = true;
  dns.setServers(process.env.DNS_SERVER.split(',').map((s) => s.trim()).filter(Boolean));
}

/** True when a pipeline (or a pipeline nested in it) has a stage that writes. */
const writes = (pipeline) => /"\$(out|merge)"\s*:/.test(JSON.stringify(pipeline || []));

/** The only way the CRM touches the inventory database: reads with a time limit, nothing that writes. */
export function readOnly(db) {
  const collection = (name) => {
    const c = db.collection(name);
    return {
      find: (filter = {}, opts = {}) => c.find(filter, { ...opts, maxTimeMS: QUERY_MS }),
      findOne: (filter = {}, opts = {}) => c.findOne(filter, { ...opts, maxTimeMS: QUERY_MS }),
      aggregate: (pipeline, opts = {}) => {
        if (writes(pipeline)) throw new ApiError(400, 'READ_ONLY', 'The CRM only reads the inventory database.');
        return c.aggregate(pipeline, { ...opts, maxTimeMS: QUERY_MS });
      },
      countDocuments: (filter = {}) => c.countDocuments(filter, { maxTimeMS: QUERY_MS }),
      distinct: (field, filter = {}) => c.distinct(field, filter, { maxTimeMS: QUERY_MS }),
    };
  };
  return {
    name: db.databaseName,
    collection,
    collectionNames: async () => (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
  };
}

/** A driver error in plain words (never the address, which holds the password). */
export function plainError(e) {
  if (e instanceof ApiError) return e;
  const m = String(e?.message || e || '');
  let msg;
  if (/bad auth|authentication failed|auth failed|AuthenticationFailed|SCRAM/i.test(m)) msg = 'The user name or password in the address is wrong.';
  else if (/ENOTFOUND|querySrv|querytxt|ENODATA|EREFUSED|getaddrinfo|ESERVFAIL/i.test(m)) msg = 'The server name in the address was not found. Copy the address again from MongoDB Atlas → Connect → Drivers.';
  else if (/not authorized|Unauthorized|requires authentication/i.test(m)) msg = 'This database user may not read the inventory database. Give it the “read” role on that database.';
  else if (/time(d)? ?out|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|closed|Server selection/i.test(m)) {
    msg = 'The inventory database did not answer. In MongoDB Atlas → Network Access, allow the CRM’s server to connect, and check the address.';
  } else msg = 'The inventory database could not be read.';
  return new ApiError(503, 'INVENTORY_UNREACHABLE', msg);
}

export const notConnected = () =>
  new ApiError(409, 'INVENTORY_NOT_CONNECTED', 'The inventory software is not connected yet. The Super Admin connects it on the Inventory Sales page.');

let badServerAddress = false;
/**
 * The inventory database in the server's settings (INVENTORY_MONGO_URI), parsed, or null. A company
 * that has not saved an address of its own (the demo's sample does not count) reads this one, so the company running the CRM sees its
 * inventory without pasting anything. INVENTORY_COMPANY (company names or ids, comma-separated) keeps
 * it to those companies: set it before other companies use this CRM. Read on each call; never shown.
 */
export function serverAddress(ctx) {
  const uri = String(process.env.INVENTORY_MONGO_URI || '').trim();
  if (!uri) return null;
  const only = String(process.env.INVENTORY_COMPANY || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (only.length && !only.includes(String(ctx.tenantId)) && !only.includes(String(ctx.tenantName || '').trim().toLowerCase())) return null;
  try {
    return parseUri(uri);
  } catch (e) {
    if (!badServerAddress) logger.warn({ reason: e.message }, 'INVENTORY_MONGO_URI is not a usable MongoDB address, so it is not used');
    badServerAddress = true;
    return null;
  }
}

/**
 * The address a company reads: its own saved one, else the server's (see serverAddress). The demo's
 * sample (made-up data) is not a database of the company's own, so the server's address takes its
 * place; the sample shows only while there is no server address.
 */
async function addressOf(ctx) {
  const saved = await getSecret(ctx, KEY);
  if (saved && !saved.demo) return saved;
  const server = serverAddress(ctx);
  return server ? { uri: server.uri, server: true } : saved || null;
}

/** Opens a client for an address and checks it answers; the caller closes it. */
export async function openClient(secret) {
  if (secret?.demo) return { client: null, db: readOnly(mongoose.connection.getClient().db(demoDbName())) };
  const { uri, database } = parseUri(secret?.uri);
  useDnsServer();
  const client = new mongoose.mongo.MongoClient(uri, {
    serverSelectionTimeoutMS: TIMEOUT_MS,
    connectTimeoutMS: TIMEOUT_MS,
    socketTimeoutMS: QUERY_MS + 10_000,
    maxPoolSize: 5,
    maxIdleTimeMS: 60_000,
    retryWrites: false,
    readPreference: 'secondaryPreferred',
    appName: 'MangoFlo CRM (read only)',
  });
  try {
    await client.connect();
    const raw = client.db(database);
    await raw.command({ ping: 1 });
    return { client, db: readOnly(raw) };
  } catch (e) {
    await client.close().catch(() => {});
    logger.warn({ err: { name: e?.name, code: e?.code } }, 'inventory database: could not connect');
    throw plainError(e);
  }
}

/** One client per company, reused while its saved address stays the same. */
const clients = new Map();
const fingerprint = (secret) => crypto.createHash('sha256').update(JSON.stringify(secret)).digest('hex');

function drop(id) {
  const e = clients.get(id);
  if (!e) return;
  clients.delete(id);
  e.ready.then(({ client }) => client?.close()).catch(() => {});
}

/** Forgets a company's client (after its address changes or is removed). */
export const forget = (tenantId) => drop(String(tenantId));

/** Closes every client (tests, shutdown). */
export async function closeAll() {
  const all = [...clients.values()];
  clients.clear();
  await Promise.all(all.map((e) => e.ready.then(({ client }) => client?.close()).catch(() => {})));
}

const sweep = setInterval(() => {
  const now = Date.now();
  for (const [id, e] of clients) if (now - e.used > IDLE_MS) drop(id);
}, 60_000);
sweep.unref?.();

/** The company's inventory database (read only), or 409 when it is not connected. */
export async function inventoryDb(ctx) {
  const secret = await addressOf(ctx);
  if (!secret) throw notConnected();
  const id = String(ctx.tenantId);
  const fp = fingerprint(secret);
  let e = clients.get(id);
  if (e && e.fp !== fp) {
    drop(id);
    e = null;
  }
  if (!e) {
    e = { fp, used: Date.now() };
    e.ready = openClient(secret).catch((err) => {
      if (clients.get(id) === e) clients.delete(id);
      throw err;
    });
    clients.set(id, e);
  }
  e.used = Date.now();
  return (await e.ready).db;
}

/**
 * Runs reads on the company's inventory database. A failure in the middle (the database went away,
 * a query ran too long) comes back in plain words, and the client is dropped so the next request
 * connects afresh.
 */
export async function withInventory(ctx, fn) {
  const db = await inventoryDb(ctx);
  try {
    return await fn(db);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    drop(String(ctx.tenantId));
    logger.warn({ err: { name: e?.name, code: e?.code, message: e?.message } }, 'inventory database: a read failed');
    throw plainError(e);
  }
}
