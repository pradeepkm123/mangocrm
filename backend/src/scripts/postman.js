// Writes docs/postman/MangoFlo.postman_collection.json: every endpoint of the API, taken from the
// OpenAPI document the server builds from its own routes (config/openapi.js), so nothing is missing
// or invented. Signing in stores the access token, which every other request then sends.
// Usage: npm run postman
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openapi } from '../config/openapi.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/postman/MangoFlo.postman_collection.json');
const LIVE = 'https://mangocrmbackend.onrender.com';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const LABELS = { auth: 'Auth (sign in first)', platform: 'Platform (Super Admin only)', health: 'Health' };
const label = (tag) => LABELS[tag] || tag.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/** A value of the right shape for a JSON schema: its example, default or first choice, else an empty one. */
function sample(s, depth = 0) {
  if (!s || depth > 4) return null;
  for (const k of ['example', 'const', 'default']) if (s[k] !== undefined) return s[k];
  if (s.enum) return s.enum[0];
  const choices = s.anyOf || s.oneOf;
  if (choices) return sample(choices.find((c) => c.type !== 'null' && c.const !== '') || choices[0], depth);
  if (s.allOf) return sample(s.allOf[0], depth);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  if (type === 'object') return Object.fromEntries((s.required || []).map((k) => [k, sample(s.properties?.[k], depth + 1)]));
  if (type === 'array') return [];
  if (type === 'number' || type === 'integer') return s.minimum ?? 0;
  if (type === 'boolean') return false;
  if (type === 'string') {
    if (s.format === 'email') return 'name@example.com';
    if (s.pattern === '^[a-f0-9]{24}$') return '<id>';
    if (/\\d\{4\}-\\d\{2\}-\\d\{2\}/.test(s.pattern || '') || s.format === 'date') return 'YYYY-MM-DD';
    return '';
  }
  return null;
}

// Signing in (and refreshing, which reads the refresh cookie Postman keeps) stores the new access token.
const SAVE_TOKEN = {
  listen: 'test',
  script: { type: 'text/javascript', exec: ["const b = pm.response.json();", "if (b && b.data && b.data.accessToken) pm.collectionVariables.set('accessToken', b.data.accessToken);"] },
};

function request(route, method, op) {
  const segs = route.replace(/^\//, '').split('/').map((s) => s.replace(/^\{(\w+)\}$/, ':$1'));
  const params = op.parameters || [];
  const notes = [op.description];
  const query = params.filter((p) => p.in === 'query').map((p) => ({ key: p.name, value: '', disabled: !p.required, description: p.required ? 'Required' : 'Optional' }));
  // Required query parameters are in the URL, to be filled in; optional ones are listed, switched off.
  const required = query.filter((q) => !q.disabled).map((q) => `${q.key}=`).join('&');
  const url = {
    raw: `{{baseUrl}}/${segs.join('/')}${required ? `?${required}` : ''}`,
    host: ['{{baseUrl}}'],
    path: segs,
  };
  const vars = params.filter((p) => p.in === 'path').map((p) => ({ key: p.name, value: '', description: 'Required' }));
  if (vars.length) url.variable = vars;
  if (query.length) url.query = query;

  const req = { method: method.toUpperCase(), header: [], url };
  const schema = op.requestBody?.content?.['application/json']?.schema;
  if (schema) {
    let body = sample(schema) ?? {};
    if (route === '/api/v1/auth/login') body = { email: '{{email}}', password: '{{password}}' };
    const optional = Object.keys(schema.properties || {}).filter((k) => !(schema.required || []).includes(k));
    if (optional.length) notes.push(`Optional fields: ${optional.join(', ')}`);
    req.header.push({ key: 'Content-Type', value: 'application/json' });
    req.body = { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } };
  }
  if (!op.security?.length) req.auth = { type: 'noauth' };
  req.description = notes.filter(Boolean).join('\n\n');
  const item = { name: op.summary || `${method.toUpperCase()} ${route}`, request: req };
  if (route === '/api/v1/auth/login' || route === '/api/v1/auth/refresh') item.event = [SAVE_TOKEN];
  return item;
}

const folders = new Map();
let count = 0;
for (const [route, ops] of Object.entries(openapi.paths)) {
  for (const method of METHODS) {
    const op = ops[method];
    if (!op) continue;
    const tag = op.tags?.[0] || 'general';
    if (!folders.has(tag)) folders.set(tag, []);
    folders.get(tag).push(request(route, method, op));
    count++;
  }
}
const order = [...folders.keys()].sort((a, b) => (a === 'auth' ? -1 : b === 'auth' ? 1 : a.localeCompare(b)));
// Sign in first inside Auth.
const auth = folders.get('auth') || [];
auth.sort((a, b) => (a.name === 'POST /auth/login' ? -1 : b.name === 'POST /auth/login' ? 1 : 0));

const collection = {
  info: {
    name: 'MangoFlo API',
    description: [
      `Every endpoint of the MangoFlo API (${count} requests), generated from the server's own routes by \`npm run postman\` in backend/.`,
      '',
      '**Use it:**',
      '1. Set the collection variables `email` and `password` to a MangoFlo account (for example a demo login). `baseUrl` is the live server; use `http://localhost:4000` for a local one.',
      '2. Send **Auth › POST /auth/login**. It stores the access token in `accessToken`, and every other request sends it as `Authorization: Bearer …`.',
      '3. The token lasts a short while. Send **POST /auth/refresh** (Postman keeps the refresh cookie from sign-in) or sign in again.',
      '',
      'All paths start with `/api/v1`. What a request returns depends on the account: its role and permissions (each request lists what it needs), its company and its branch. Platform requests (`/api/v1/platform/…`, e.g. `GET /api/v1/platform/tenants`, the companies) answer only the Super Admin; anyone else gets 403.',
      '',
      'Bodies hold the required fields; each request lists the optional ones. Ids are shown as `<id>`.',
    ].join('\n'),
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
  variable: [
    { key: 'baseUrl', value: LIVE, type: 'string' },
    { key: 'email', value: '', type: 'string' },
    { key: 'password', value: '', type: 'string' },
    { key: 'accessToken', value: '', type: 'string' },
  ],
  item: order.map((tag) => ({ name: label(tag), item: folders.get(tag) })),
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(collection, null, 2)}\n`);
console.log(`Wrote ${path.relative(process.cwd(), OUT)}: ${count} requests in ${order.length} folders.`);
process.exit(0);
