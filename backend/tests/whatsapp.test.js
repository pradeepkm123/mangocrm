import crypto from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { FileObject } from '../src/models/index.js';

useTestApp();

const APP_SECRET = 'test-app-secret-value';
const PHONE_ID = '109876543210001';
const WABA = '200000000000001';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

afterEach(() => vi.restoreAllMocks());

/** Mock the Graph API: `route(url, method, init)` returns { status, json } or { bytes, mime }; every call is recorded. */
function graph(route) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url, path: url.pathname, method, body, headers: init.headers || {} });
    const r = route(url, method, body) || { status: 404, json: { error: { message: `not mocked: ${method} ${url.pathname}`, code: 100 } } };
    if (r.bytes) return new Response(r.bytes, { status: 200, headers: { 'content-type': r.mime } });
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status || 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}
let seq = 0;
const okSend = (url, method) => (method === 'POST' && url.pathname.endsWith('/messages') ? { json: { messaging_product: 'whatsapp', messages: [{ id: `wamid.OUT${++seq}` }] } } : null);

const sign = (raw, secret = APP_SECRET) => `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
const inbound = (from, id, message, phoneNumberId = PHONE_ID) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: WABA, changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '919800000000', phone_number_id: phoneNumberId }, contacts: [{ profile: { name: 'Ravi Kumar' }, wa_id: from }], messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hello' }, ...message }] } }] }],
});
const statusEvent = (wamid, status, extra = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: WABA, changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, statuses: [{ id: wamid, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: '919811111111', ...extra }] } }] }],
});

async function hook(org) {
  const s = await api.get('/api/v1/whatsapp/settings').set(org.auth);
  return { path: s.body.data.webhookPath, verifyToken: s.body.data.verifyToken };
}
async function post(path, payload, secret = APP_SECRET) {
  const raw = JSON.stringify(payload);
  return api.post(path).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(raw, secret)).send(raw);
}

/** An organization with a connected number (token + app secret saved). */
async function connectedOrg(name) {
  const org = await newOrg(name);
  const n = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Sales', phoneNumberId: PHONE_ID, wabaId: WABA, displayNumber: '+91 98000 00000' });
  expect(n.status).toBe(201);
  const s = await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ accessToken: 'EAAG-test-token', appSecret: APP_SECRET });
  expect(s.status).toBe(200);
  return { ...org, numberId: n.body.data.id, ...(await hook(org)) };
}

async function models() {
  return import('../src/modules/whatsapp/model.js');
}

/** Approved template synced from (mocked) Meta. */
async function approvedTemplate(org, { name = 'order_update', body = 'Hello {{1}}, your order {{2}} is ready.' } = {}) {
  graph((url) => (url.pathname.endsWith(`/${WABA}/message_templates`)
    ? { json: { data: [{ id: '777001', name, language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: body, example: { body_text: [['Ravi', 'A12']] } }] }] } }
    : null));
  const r = await api.post('/api/v1/whatsapp/templates/sync').set(org.auth).send({});
  expect(r.status).toBe(200);
  expect(r.body.data.synced).toBe(1);
  vi.restoreAllMocks();
  const list = await api.get(`/api/v1/whatsapp/templates?numberId=${org.numberId}&status=approved`).set(org.auth);
  return list.body.data.items.find((t) => t.name === name);
}

describe('whatsapp: connection settings', () => {
  it('reports not-configured clearly and never pretends to send', async () => {
    const org = await newOrg('WaNC');
    const st = await api.get('/api/v1/whatsapp/status').set(org.auth);
    expect(st.status).toBe(200);
    expect(st.body.data.configured).toBe(false);
    const n = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Sales', phoneNumberId: PHONE_ID, wabaId: WABA });
    const t = await api.post('/api/v1/whatsapp/threads').set(org.auth).send({ numberId: n.body.data.id, phone: '98111 11111' });
    expect(t.status).toBe(201);
    expect(t.body.data.phone).toBe('919811111111');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const send = await api.post(`/api/v1/whatsapp/threads/${t.body.data.id}/messages`).set(org.auth).send({ text: 'Hi' });
    expect(send.status).toBe(409);
    expect(send.body.error.code).toBe('WHATSAPP_NOT_CONFIGURED');
    const test = await api.post('/api/v1/whatsapp/settings/test').set(org.auth);
    expect(test.status).toBe(409);
    expect(fetchSpy).not.toHaveBeenCalled();
    const { WaMessage } = await models();
    expect(await WaMessage.countDocuments({ tenantId: org.user.tenantId, direction: 'out' })).toBe(0);
  });

  it('stores the token and app secret encrypted and never returns them', async () => {
    const org = await connectedOrg('WaSecret');
    const s = await api.get('/api/v1/whatsapp/settings').set(org.auth);
    expect(s.body.data).toMatchObject({ hasAccessToken: true, hasAppSecret: true });
    expect(JSON.stringify(s.body)).not.toContain('EAAG-test-token');
    expect(JSON.stringify(s.body)).not.toContain(APP_SECRET);
    const { Setting } = await import('../src/models/index.js');
    const raw = await Setting.findOne({ tenantId: org.user.tenantId, key: 'whatsapp.cloud' }).select('+secret').lean();
    expect(raw.secret).toBeTruthy();
    expect(raw.secret).not.toContain('EAAG-test-token');
    // Saving other settings keeps the stored secrets.
    await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ chatVisibility: 'all', accessToken: '' });
    expect((await api.get('/api/v1/whatsapp/settings').set(org.auth)).body.data).toMatchObject({ hasAccessToken: true, chatVisibility: 'all' });
  });

  it('tests the connection against the Graph API and reports Meta’s real answer', async () => {
    const org = await connectedOrg('WaTest');
    const calls = graph((url) => {
      if (url.pathname.endsWith(`/${PHONE_ID}`)) return { json: { display_phone_number: '+91 98000 00000', verified_name: 'Demo Services', quality_rating: 'GREEN' } };
      if (url.pathname.endsWith(`/${WABA}/subscribed_apps`)) return { json: { data: [{ whatsapp_business_api_data: { name: 'CRM' } }] } };
      return null;
    });
    const r = await api.post('/api/v1/whatsapp/settings/test').set(org.auth);
    expect(r.status).toBe(200);
    expect(r.body.data.ok).toBe(true);
    expect(r.body.data.numbers[0]).toMatchObject({ ok: true, verifiedName: 'Demo Services', qualityRating: 'GREEN' });
    expect(calls[0].url.origin + calls[0].url.pathname).toBe(`https://graph.facebook.com/v21.0/${PHONE_ID}`);
    vi.restoreAllMocks();
    graph(() => ({ status: 401, json: { error: { message: 'Error validating access token: Session has expired', code: 190 } } }));
    const bad = await api.post('/api/v1/whatsapp/settings/test').set(org.auth);
    expect(bad.body.data.ok).toBe(false);
    expect(bad.body.data.numbers[0].error).toContain('Session has expired');
  });

  it('only WhatsApp managers change settings; staff without WhatsApp are refused; plans gate the module', async () => {
    const org = await newOrg('WaPerm');
    const sales = await addMember(org, 'sales_executive');
    const staff = await addMember(org, 'staff');
    expect((await api.put('/api/v1/whatsapp/settings').set(sales.auth).send({ chatVisibility: 'all' })).status).toBe(403);
    expect((await api.post('/api/v1/whatsapp/numbers').set(sales.auth).send({ label: 'X' })).status).toBe(403);
    expect((await api.get('/api/v1/whatsapp/settings').set(sales.auth)).status).toBe(403);
    expect((await api.get('/api/v1/whatsapp/threads').set(staff.auth)).status).toBe(403);
    expect((await api.get('/api/v1/whatsapp/threads').set(sales.auth)).status).toBe(200);
    expect((await api.post('/api/v1/whatsapp/templates').set(sales.auth).send({})).status).toBe(403);
    expect((await api.get('/api/v1/whatsapp/campaigns').set(sales.auth)).status).toBe(403);

    const { Tenant } = await import('../src/models/index.js');
    await Tenant.updateOne({ _id: org.user.tenantId }, { $set: { plan: 'starter' } }).setOptions({ crossTenant: true });
    const login = await api.post('/api/v1/auth/login').send({ email: org.email, password: 'Passw0rd!' });
    const r = await api.get('/api/v1/whatsapp/status').set({ Authorization: `Bearer ${login.body.data.accessToken}` });
    expect(r.status).toBe(402);
  });
});

describe('whatsapp: webhook', () => {
  it('answers Meta’s verification only with the right verify token', async () => {
    const org = await connectedOrg('WaVerify');
    const ok = await api.get(`${org.path}?hub.mode=subscribe&hub.verify_token=${org.verifyToken}&hub.challenge=12345`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('12345');
    expect((await api.get(`${org.path}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`)).status).toBe(403);
    expect((await api.get(`/api/v1/whatsapp/webhook/${'x'.repeat(24)}?hub.mode=subscribe&hub.verify_token=${org.verifyToken}&hub.challenge=1`)).status).toBe(404);
  });

  it('rejects events with a bad or missing signature and stores nothing', async () => {
    const org = await connectedOrg('WaSig');
    const raw = JSON.stringify(inbound('919811111111', 'wamid.IN-sig'));
    expect((await api.post(org.path).set('Content-Type', 'application/json').send(raw)).status).toBe(401);
    expect((await post(org.path, inbound('919811111111', 'wamid.IN-sig'), 'some-other-secret')).status).toBe(401);
    // Tampered body with a signature of the original.
    const tampered = raw.replace('Hello', 'Hellp');
    expect((await api.post(org.path).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(raw)).send(tampered)).status).toBe(401);
    const { WaMessage } = await models();
    expect(await WaMessage.countDocuments({ tenantId: org.user.tenantId })).toBe(0);
    const s = await api.get('/api/v1/whatsapp/settings').set(org.auth);
    expect(s.body.data.lastSignatureFailAt).toBeTruthy();
  });

  it('stores inbound messages (idempotently), links the lead and downloads media through the Graph API', async () => {
    const org = await connectedOrg('WaIn');
    const lead = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Ravi', lastName: 'Kumar', phone: '98111 11111' });
    expect(lead.status).toBe(201);
    const r = await post(org.path, inbound('919811111111', 'wamid.IN1', { text: { body: 'Need a quote' } }));
    expect(r.status).toBe(200);
    expect((await post(org.path, inbound('919811111111', 'wamid.IN1', { text: { body: 'Need a quote' } }))).status).toBe(200); // Meta retry
    const list = await api.get('/api/v1/whatsapp/threads').set(org.auth);
    expect(list.body.data).toHaveLength(1);
    const t = list.body.data[0];
    expect(t).toMatchObject({ phone: '919811111111', unread: 1, windowOpen: true, lastPreview: 'Need a quote' });
    expect(t.lead.id).toBe(lead.body.data.id);

    graph((url) => {
      if (url.pathname.endsWith('/MEDIA1')) return { json: { url: 'https://lookaside.fbsbx.com/whatsapp/media/abc', mime_type: 'image/png', file_size: PNG.length } };
      if (url.hostname === 'lookaside.fbsbx.com') return { bytes: PNG, mime: 'image/png' };
      return null;
    });
    await post(org.path, inbound('919811111111', 'wamid.IN2', { type: 'image', text: undefined, image: { id: 'MEDIA1', mime_type: 'image/png', caption: 'Site photo' } }));
    const th = await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth);
    expect(th.status).toBe(200);
    const img = th.body.data.messages.find((m) => m.type === 'image');
    expect(img.body).toBe('Site photo');
    expect(img.file).toMatchObject({ mime: 'image/png', size: PNG.length });
    const bytes = await api.get(img.file.url);
    expect(Buffer.compare(bytes.body, PNG)).toBe(0);
    expect(th.body.data.messages.filter((m) => m.direction === 'in')).toHaveLength(2);

    const read = await api.post(`/api/v1/whatsapp/threads/${t.id}/read`).set(org.auth);
    expect(read.body.data.unread).toBe(0);
  });

  it('keeps the media error when the download fails, and can retry it', async () => {
    const org = await connectedOrg('WaMediaFail');
    graph(() => ({ status: 400, json: { error: { message: 'Media not found', code: 100 } } }));
    await post(org.path, inbound('919822222222', 'wamid.IN-m', { type: 'document', text: undefined, document: { id: 'MEDIAX', mime_type: 'application/pdf', filename: 'quote.pdf' } }));
    vi.restoreAllMocks();
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    const msg = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.messages[0];
    expect(msg.media.error).toContain('Media not found');
    expect(msg.file).toBeNull();
    graph((url) => {
      if (url.pathname.endsWith('/MEDIAX')) return { json: { url: 'https://lookaside.fbsbx.com/x', mime_type: 'application/pdf' } };
      if (url.hostname === 'lookaside.fbsbx.com') return { bytes: Buffer.from('%PDF-1.4 test'), mime: 'application/pdf' };
      return null;
    });
    const again = await api.post(`/api/v1/whatsapp/messages/${msg.id}/fetch-media`).set(org.auth);
    expect(again.status).toBe(200);
    expect(again.body.data.fileId).toBeTruthy();
  });

  it('updates outbound status from status webhooks: delivered, read, failed with the error text', async () => {
    const org = await connectedOrg('WaStatus');
    await post(org.path, inbound('919833333333', 'wamid.IN-s'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    graph(okSend);
    const a = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ text: 'Thanks, sending the quote' });
    const b = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ text: 'Second message' });
    vi.restoreAllMocks();
    expect(a.body.data.status).toBe('sent');
    await post(org.path, statusEvent(a.body.data.waMessageId, 'delivered', { conversation: { id: 'CONV1', origin: { type: 'service' } }, pricing: { billable: false, category: 'service' } }));
    await post(org.path, statusEvent(a.body.data.waMessageId, 'read'));
    await post(org.path, statusEvent(a.body.data.waMessageId, 'delivered')); // late event must not downgrade
    await post(org.path, statusEvent(b.body.data.waMessageId, 'failed', { errors: [{ code: 131026, title: 'Message undeliverable', error_data: { details: 'Receiver is not on WhatsApp' } }] }));
    const msgs = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.messages;
    const ma = msgs.find((m) => m.id === a.body.data.id);
    const mb = msgs.find((m) => m.id === b.body.data.id);
    expect(ma.status).toBe('read');
    expect(ma.deliveredAt).toBeTruthy();
    expect(ma.conversation).toMatchObject({ id: 'CONV1', category: 'service' });
    expect(mb.status).toBe('failed');
    expect(mb.error.message).toContain('Receiver is not on WhatsApp');

    const usage = await api.get('/api/v1/whatsapp/usage').set(org.auth);
    expect(usage.body.data.numbers[0]).toMatchObject({ received: 1, sent: 1, failed: 1, conversations: 1, chats: 1 });
  });
});

describe('whatsapp: sending rules', () => {
  it('enforces the 24-hour window on the server and allows templates outside it', async () => {
    const org = await connectedOrg('Wa24');
    await post(org.path, inbound('919844444444', 'wamid.IN-w'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    const tpl = await approvedTemplate(org);
    const { WaThread } = await models();
    await WaThread.updateOne({ tenantId: org.user.tenantId, _id: t.id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 3600e3) } });
    const calls = graph(okSend);
    const text = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ text: 'Are you there?' });
    expect(text.status).toBe(409);
    expect(text.body.error.code).toBe('TEMPLATE_REQUIRED');
    expect(calls).toHaveLength(0);
    const bad = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: tpl.id, params: ['Ravi'] } });
    expect(bad.status).toBe(400);
    const ok = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: tpl.id, params: ['Ravi', 'A12'] } });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ status: 'sent', type: 'template', body: 'Hello Ravi, your order A12 is ready.' });
    expect(calls[0].body).toMatchObject({ to: '919844444444', type: 'template', template: { name: 'order_update', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Ravi' }, { type: 'text', text: 'A12' }] }] } });
  });

  it('stores provider failures with Meta’s error, returns 502, and retries the same message', async () => {
    const org = await connectedOrg('WaFail');
    await post(org.path, inbound('919855555555', 'wamid.IN-f'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    graph(() => ({ status: 400, json: { error: { message: '(#131030) Recipient phone number not in allowed list', code: 131030 } } }));
    const r = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ text: 'Hello' });
    vi.restoreAllMocks();
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('PROVIDER_REJECTED');
    const failed = r.body.error.details.message;
    expect(failed.status).toBe('failed');
    expect(failed.error.message).toContain('not in allowed list');
    graph(okSend);
    const again = await api.post(`/api/v1/whatsapp/messages/${failed.id}/retry`).set(org.auth);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ id: failed.id, status: 'sent' });
  });

  it('uploads attachments to Graph and sends them with reply context', async () => {
    const org = await connectedOrg('WaMedia');
    await post(org.path, inbound('919866666666', 'wamid.IN-a'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    const first = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.messages[0];
    const up = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.media').attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });
    const calls = graph((url, method) => (url.pathname.endsWith(`/${PHONE_ID}/media`) ? { json: { id: 'UPLOADED1' } } : okSend(url, method)));
    const r = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ fileId: up.body.data.id, text: 'Our work', replyToId: first.id });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ type: 'image', status: 'sent' });
    expect(calls[0].path).toContain(`/${PHONE_ID}/media`);
    expect(calls[0].body).toBeInstanceOf(FormData);
    expect(calls[1].body).toMatchObject({ type: 'image', image: { id: 'UPLOADED1', caption: 'Our work' }, context: { message_id: 'wamid.IN-a' } });
    const gif = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.media').attach('file', Buffer.from('GIF89a'), { filename: 'x.gif', contentType: 'image/gif' });
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ fileId: gif.body.data.id })).status).toBe(400);
  });

  it('sends a keyword auto-reply only when configured', async () => {
    const org = await connectedOrg('WaAuto');
    await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ auto: { keywords: [{ keyword: 'price', reply: 'Our price list: example.com/prices' }] } });
    const calls = graph(okSend);
    await post(org.path, inbound('919877777777', 'wamid.IN-k', { text: { body: 'What is the price?' } }));
    expect(calls.filter((c) => c.path.endsWith('/messages'))).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ to: '919877777777', type: 'text', text: { body: 'Our price list: example.com/prices' } });
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    const msgs = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.messages;
    expect(msgs.find((m) => m.auto)).toMatchObject({ status: 'sent', sentByName: 'Auto-reply' });
  });
});

describe('whatsapp: inbox workflow, visibility and isolation', () => {
  it('notes, labels, assignment, close/reopen and lead creation with duplicate check', async () => {
    const org = await connectedOrg('WaFlow');
    const sales = await addMember(org, 'sales_executive');
    // This test creates the lead by hand, so the number's automatic lead creation is switched off.
    expect((await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ autoLead: false })).body.data.autoLead).toBe(false);
    await post(org.path, inbound('919888888888', 'wamid.IN-l'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    const label = await api.post('/api/v1/whatsapp/labels').set(org.auth).send({ name: 'Hot lead', color: '#e5334d' });
    expect((await api.post('/api/v1/whatsapp/labels').set(sales.auth).send({ name: 'X' })).status).toBe(403);
    const note = await api.post(`/api/v1/whatsapp/threads/${t.id}/notes`).set(sales.auth).send({ text: 'Wants a site visit' });
    expect(note.status).toBe(201);
    expect(note.body.data.direction).toBe('note');
    // Staff can take a chat for themselves but cannot hand it to someone else.
    expect((await api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(sales.auth).send({ assigneeId: org.user.id })).status).toBe(403);
    expect((await api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(sales.auth).send({ assigneeId: sales.id })).status).toBe(200);
    const upd = await api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth).send({ labelIds: [label.body.data.id], status: 'closed' });
    expect(upd.body.data).toMatchObject({ status: 'closed', labelIds: [label.body.data.id] });
    expect((await api.get('/api/v1/whatsapp/threads?tab=closed').set(org.auth)).body.data).toHaveLength(1);
    expect((await api.get(`/api/v1/whatsapp/threads?tab=all&labelId=${label.body.data.id}`).set(org.auth)).body.data).toHaveLength(1);

    const lead = await api.post(`/api/v1/whatsapp/threads/${t.id}/lead`).set(org.auth).send({ firstName: 'Ravi', interest: 'CCTV' });
    expect(lead.status).toBe(201);
    expect(lead.body.data).toMatchObject({ source: 'WhatsApp', phone: '9888888888' });
    const th = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.thread;
    expect(th.lead.id).toBe(lead.body.data.id);

    // A second chat with the same phone on another number → duplicate warning.
    const n2 = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Support', phoneNumberId: '109876543210002', wabaId: WABA });
    const t2 = await api.post('/api/v1/whatsapp/threads').set(org.auth).send({ numberId: n2.body.data.id, phone: '+91 98888 88888' });
    expect(t2.body.data.lead.id).toBe(lead.body.data.id); // auto-linked by phone
    const { WaThread } = await models();
    await WaThread.updateOne({ tenantId: org.user.tenantId, _id: t2.body.data.id }, { $set: { leadId: null } });
    const dup = await api.post(`/api/v1/whatsapp/threads/${t2.body.data.id}/lead`).set(org.auth).send({ firstName: 'Ravi' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.duplicates[0].leadNo).toBe(lead.body.data.leadNo);
    // Staff without leads.create cannot make leads from chats.
    const tech = await addMember(org, 'support_executive');
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/lead`).set(tech.auth).send({ firstName: 'X' })).status).toBe(403);
  });

  it('per-number visibility and chat visibility decide who sees which chats', async () => {
    const org = await connectedOrg('WaVis');
    const sales = await addMember(org, 'sales_executive');
    const sales2 = await addMember(org, 'sales_executive');
    await post(org.path, inbound('919800000001', 'wamid.V1'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    // Default "assigned + new unassigned": both see the unassigned chat; once assigned to sales2, sales does not.
    expect((await api.get('/api/v1/whatsapp/threads').set(sales.auth)).body.data).toHaveLength(1);
    await api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth).send({ assigneeId: sales2.id });
    expect((await api.get('/api/v1/whatsapp/threads').set(sales.auth)).body.data).toHaveLength(0);
    expect((await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(sales.auth)).status).toBe(404);
    expect((await api.get('/api/v1/whatsapp/threads').set(sales2.auth)).body.data).toHaveLength(1);
    await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ chatVisibility: 'all' });
    expect((await api.get('/api/v1/whatsapp/threads').set(sales.auth)).body.data).toHaveLength(1);
    // Number open only to selected members: sales (not a member) sees nothing; cannot be assigned.
    await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ access: 'selected', memberIds: [sales2.id] });
    expect((await api.get('/api/v1/whatsapp/threads').set(sales.auth)).body.data).toHaveLength(0);
    expect((await api.get('/api/v1/whatsapp/status').set(sales.auth)).body.data.numbers).toHaveLength(0);
    const assign = await api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth).send({ assigneeId: sales.id });
    expect(assign.status).toBe(400);
  });

  it('isolates tenants: other organisations get 404 and webhooks only reach their own tenant', async () => {
    const a = await connectedOrg('WaIsoA');
    const b = await connectedOrg('WaIsoB');
    await post(a.path, inbound('919800000002', 'wamid.ISO1'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(a.auth)).body.data[0];
    expect((await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(b.auth)).status).toBe(404);
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/notes`).set(b.auth).send({ text: 'x' })).status).toBe(404);
    expect((await api.patch(`/api/v1/whatsapp/numbers/${a.numberId}`).set(b.auth).send({ label: 'Hijack' })).status).toBe(404);
    expect((await api.get('/api/v1/whatsapp/threads').set(b.auth)).body.data).toHaveLength(0);
    // B's webhook signed with B's secret for the same phone number id lands only in B.
    await post(b.path, inbound('919800000003', 'wamid.ISO2'));
    expect((await api.get('/api/v1/whatsapp/threads').set(a.auth)).body.data).toHaveLength(1);
    expect((await api.get('/api/v1/whatsapp/threads').set(b.auth)).body.data[0].phone).toBe('919800000003');
    const lbl = await api.post('/api/v1/whatsapp/labels').set(a.auth).send({ name: 'A only' });
    expect((await api.delete(`/api/v1/whatsapp/labels/${lbl.body.data.id}`).set(b.auth)).status).toBe(404);
  });
});

describe('whatsapp: templates', () => {
  it('submits a template with examples, validates blanks, syncs status and deletes in Meta', async () => {
    const org = await connectedOrg('WaTpl');
    const bad = await api.post('/api/v1/whatsapp/templates').set(org.auth).send({ numberId: org.numberId, name: 'promo', language: 'en', category: 'MARKETING', body: 'Hi {{1}} and {{3}} offer for you', examples: ['a', 'b'] });
    expect(bad.status).toBe(400);
    const calls = graph((url, method) => (method === 'POST' && url.pathname.endsWith(`/${WABA}/message_templates`) ? { json: { id: '888001', status: 'PENDING', category: 'MARKETING' } } : null));
    const r = await api.post('/api/v1/whatsapp/templates').set(org.auth).send({
      numberId: org.numberId, name: 'diwali_offer', language: 'en', category: 'MARKETING', headerText: 'Festival offer',
      body: 'Hello {{1}}, get {{2}} off this week only.', examples: ['Ravi', '10%'], footer: 'Reply STOP to opt out', buttons: [{ type: 'QUICK_REPLY', text: 'Interested' }],
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'PENDING', metaId: '888001', paramCount: 2 });
    expect(calls[0].body).toMatchObject({ name: 'diwali_offer', category: 'MARKETING', components: [{ type: 'HEADER', format: 'TEXT', text: 'Festival offer' }, { type: 'BODY', example: { body_text: [['Ravi', '10%']] } }, { type: 'FOOTER' }, { type: 'BUTTONS' }] });
    vi.restoreAllMocks();

    // Meta's template webhook approves it.
    await post(org.path, { object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: 888001, message_template_name: 'diwali_offer', message_template_language: 'en', reason: 'NONE' } }] }] });
    const list = await api.get(`/api/v1/whatsapp/templates?numberId=${org.numberId}&status=approved`).set(org.auth);
    expect(list.body.data.items.map((t) => t.name)).toContain('diwali_offer');

    // Drafts need no connection; submitting one goes to Meta.
    const draft = await api.post('/api/v1/whatsapp/templates').set(org.auth).send({ submit: false, name: 'thanks_note', language: 'en', category: 'UTILITY', body: 'Thank you {{1}} for your payment.', examples: ['Ravi'] });
    expect(draft.body.data.status).toBe('DRAFT');

    const del = graph((url, method) => (method === 'DELETE' ? { json: { success: true } } : null));
    expect((await api.delete(`/api/v1/whatsapp/templates/${r.body.data.id}`).set(org.auth)).status).toBe(204);
    expect(del[0].url.searchParams.get('name')).toBe('diwali_offer');
    expect(del[0].url.searchParams.get('hsm_id')).toBe('888001');
  });
});

describe('whatsapp: bulk campaigns', () => {
  it('previews, sends throttled, tracks statuses and replies, honours STOP, stops/resumes and exports', async () => {
    const org = await connectedOrg('WaBulk');
    const manager = await addMember(org, 'sales_manager');
    const tpl = await approvedTemplate(org);
    for (const [i, p] of ['98100 00001', '98100 00002', '98100 00003', '98100 00001', '123456'].entries()) {
      await api.post('/api/v1/leads').set(org.auth).send({ firstName: `Lead${i}`, phone: p, stage: 'Contacted', allowDuplicate: true });
    }
    // 98100 00003 replied STOP earlier.
    await post(org.path, inbound('919810000003', 'wamid.STOP1', { text: { body: 'STOP' } }));
    const optOuts = await api.get('/api/v1/whatsapp/optouts').set(org.auth);
    expect(optOuts.body.data.map((o) => o.phone)).toEqual(['919810000003']);

    const body = {
      numberId: org.numberId, templateId: tpl.id,
      mapping: [{ kind: 'field', field: 'firstName', fallback: 'there' }, { kind: 'text', text: 'A12' }],
      audience: { source: 'leads', stages: ['Contacted'] },
    };
    const pv = await api.post('/api/v1/whatsapp/campaigns/preview').set(manager.auth).send(body);
    expect(pv.status).toBe(200);
    expect(pv.body.data).toMatchObject({ total: 5, count: 2, duplicates: 1, invalid: 1, optedOut: 1 });
    expect(pv.body.data.sample[0].text).toMatch(/^Hello Lead\d, your order A12 is ready\.$/);

    const created = await api.post('/api/v1/whatsapp/campaigns').set(manager.auth).send({ ...body, name: 'Follow-up', ratePerMinute: 3 });
    expect(created.status).toBe(201);
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    const calls = graph(okSend);
    // ratePerMinute 3 with a 20 s job interval → one message per run.
    expect((await runBulk({ tenantId: org.user.tenantId })).sent).toBe(1);
    await api.post(`/api/v1/whatsapp/campaigns/${created.body.data.id}/stop`).set(manager.auth);
    expect((await runBulk({ tenantId: org.user.tenantId })).sent).toBe(0);
    expect((await api.post(`/api/v1/whatsapp/campaigns/${created.body.data.id}/resume`).set(manager.auth)).body.data.status).toBe('sending');
    expect((await runBulk({ tenantId: org.user.tenantId })).sent).toBe(1);
    await runBulk({ tenantId: org.user.tenantId });
    vi.restoreAllMocks();
    expect(calls.filter((c) => c.path.endsWith('/messages'))).toHaveLength(2);
    expect(calls.every((c) => c.body.type === 'template' && c.body.to !== '919810000003')).toBe(true);

    const det = await api.get(`/api/v1/whatsapp/campaigns/${created.body.data.id}`).set(manager.auth);
    expect(det.body.data.campaign.status).toBe('sent');
    const sentRows = det.body.data.recipients.data.filter((r) => r.status === 'sent');
    // Delivery report + a reply to the first recipient; a new lead from the second.
    await post(org.path, statusEvent(sentRows[0].waMessageId, 'read'));
    await post(org.path, statusEvent(sentRows[1].waMessageId, 'delivered'));
    await post(org.path, inbound(sentRows[0].phone, 'wamid.REPLY1', { text: { body: 'Yes please' } }));
    const rep = (await api.get(`/api/v1/whatsapp/campaigns/${created.body.data.id}`).set(manager.auth)).body.data.stats;
    expect(rep).toMatchObject({ total: 3, sent: 2, delivered: 2, read: 1, replied: 1, noReply: 1, readNoReply: 0, skipped: 1, failed: 0, alreadyLeads: 3 });
    // The results chart splits everyone without overlap: replied, read, delivered, sent, failed, skipped, waiting.
    expect(rep).toMatchObject({ deliveredNoRead: 1, sentNoReceipt: 0 });
    expect(rep.replied + rep.readNoReply + rep.deliveredNoRead + rep.sentNoReceipt + rep.failed + rep.skipped + rep.queued).toBe(rep.total);
    const fs2 = (await api.get(`/api/v1/whatsapp/campaigns/${created.body.data.id}?result=failedskipped`).set(manager.auth)).body.data.recipients.data;
    expect(fs2.map((r) => r.status)).toEqual(['skipped']);
    // Each person links to their chat on the campaign's number.
    const chats = (await api.get('/api/v1/whatsapp/threads?tab=all').set(manager.auth)).body.data;
    const withChat = (await api.get(`/api/v1/whatsapp/campaigns/${created.body.data.id}`).set(manager.auth)).body.data.recipients.data;
    for (const r of withChat) expect(r.threadId).toBe(chats.find((t) => t.phone === r.phone)?.id);
    expect(withChat.every((r) => r.threadId)).toBe(true);
    const list = await api.get('/api/v1/whatsapp/campaigns').set(manager.auth);
    expect(list.body.data.totals).toMatchObject({ sent: 2, replied: 1 });
    const csv = await api.get(`/api/v1/whatsapp/campaigns/${created.body.data.id}/export`).set(manager.auth);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Opted out (replied STOP)');
    expect(csv.text.split('\r\n')).toHaveLength(4);
  });

  it('puts the audience file of a campaign on the campaign, so it stops counting as an unused upload', async () => {
    const org = await connectedOrg('WaAudienceFile');
    const tpl = await approvedTemplate(org);
    const up = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.audience').attach('file', Buffer.from('name,phone\nAsha,98100 00011\nBala,98100 00012\n'), { filename: 'people.csv', contentType: 'text/csv' });
    expect(up.status).toBe(201);
    const fileId = up.body.data.id;
    expect((await FileObject.findById(fileId).setOptions({ crossTenant: true }).lean()).ref?.id ?? null).toBeNull();
    const camp = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({
      numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName', fallback: 'there' }, { kind: 'text', text: 'A12' }],
      audience: { source: 'csv', csvFileId: fileId }, name: 'From a list',
    });
    expect(camp.status).toBe(201);
    expect((await FileObject.findById(fileId).setOptions({ crossTenant: true }).lean()).ref).toMatchObject({ kind: 'WaCampaign', id: expect.anything() });
  });

  it('refuses to start without a connection, and keeps campaigns per tenant', async () => {
    const org = await connectedOrg('WaBulkNC');
    const other = await newOrg('WaBulkOther');
    const tpl = await approvedTemplate(org);
    await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Asha', phone: '98200 00001' });
    const body = { numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName' }, { kind: 'text', text: 'B7' }], audience: { source: 'leads' } };
    const c = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body);
    expect(c.status).toBe(201);
    expect((await api.get(`/api/v1/whatsapp/campaigns/${c.body.data.id}`).set(other.auth)).status).toBe(404);
    expect((await api.post(`/api/v1/whatsapp/campaigns/${c.body.data.id}/stop`).set(other.auth)).status).toBe(404);
    await api.delete('/api/v1/whatsapp/settings/credentials').set(org.auth);
    expect((await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body)).body.error.code).toBe('WHATSAPP_NOT_CONFIGURED');
    // The running campaign stops with the reason instead of pretending to send.
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    const spy = vi.spyOn(globalThis, 'fetch');
    await runBulk({ tenantId: org.user.tenantId });
    expect(spy).not.toHaveBeenCalled();
    const det = await api.get(`/api/v1/whatsapp/campaigns/${c.body.data.id}`).set(org.auth);
    expect(det.body.data.campaign).toMatchObject({ status: 'stopped', lastError: 'WhatsApp is not connected any more' });
    expect(det.body.data.stats.queued).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Inbox additions, automatic leads, monthly limits, audiences, scheduling and templates.
// ---------------------------------------------------------------------------------------------

const threadsOf = async (org, q = '') => (await api.get(`/api/v1/whatsapp/threads${q}`).set(org.auth)).body;
const tplUrl = (q) => `/api/v1/whatsapp/templates?${new URLSearchParams(q)}`;

describe('whatsapp: inbox additions', () => {
  it('New tab: chats the customer wrote that nobody answered; a reply removes them, an auto-reply does not', async () => {
    const org = await connectedOrg('WaNew');
    await post(org.path, inbound('919800100001', 'wamid.N1'));
    await post(org.path, inbound('919800100002', 'wamid.N2'));
    let list = await threadsOf(org, '?tab=new');
    expect(list.data.map((t) => t.phone).sort()).toEqual(['919800100001', '919800100002']);
    expect(list.meta.tabs).toMatchObject({ new: 2, open: 2 });
    const a = list.data.find((t) => t.phone === '919800100001');
    graph(okSend);
    expect((await api.post(`/api/v1/whatsapp/threads/${a.id}/messages`).set(org.auth).send({ text: 'Hello, how can we help?' })).status).toBe(201);
    vi.restoreAllMocks();
    // The customer writes again: answered before, so it is not New any more.
    await post(org.path, inbound('919800100001', 'wamid.N1b'));
    list = await threadsOf(org, '?tab=new');
    expect(list.data.map((t) => t.phone)).toEqual(['919800100002']);
    expect(list.meta.tabs).toMatchObject({ new: 1, open: 2 });

    // A keyword auto-reply is not an answer.
    await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ auto: { keywords: [{ keyword: 'price', reply: 'Our price list: example.com/prices' }] } });
    graph(okSend);
    await post(org.path, inbound('919800100003', 'wamid.N3', { text: { body: 'price?' } }));
    vi.restoreAllMocks();
    list = await threadsOf(org, '?tab=new');
    expect(list.data.map((t) => t.phone).sort()).toEqual(['919800100002', '919800100003']);
    // Closed chats leave New.
    const b = list.data.find((t) => t.phone === '919800100002');
    await api.patch(`/api/v1/whatsapp/threads/${b.id}`).set(org.auth).send({ status: 'closed' });
    expect((await threadsOf(org, '?tab=new')).meta.tabs.new).toBe(1);
  });

  it('counts unread messages per number and marks a chat unread again', async () => {
    const org = await connectedOrg('WaUnread');
    await post(org.path, inbound('919800200001', 'wamid.U1'));
    await post(org.path, inbound('919800200001', 'wamid.U2'));
    let list = await threadsOf(org);
    expect(list.meta.unreadMessages[org.numberId]).toBe(2);
    expect(list.meta.unread[org.numberId]).toBe(1);
    // Main-menu badge total.
    expect((await api.get('/api/v1/whatsapp/unread').set(org.auth)).body.data.unread).toBe(2);
    const t = list.data[0];
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/read`).set(org.auth)).body.data.unread).toBe(0);
    expect((await api.get('/api/v1/whatsapp/unread').set(org.auth)).body.data.unread).toBe(0);
    const un = await api.post(`/api/v1/whatsapp/threads/${t.id}/unread`).set(org.auth);
    expect(un.status).toBe(200);
    expect(un.body.data.unread).toBe(1);
    list = await threadsOf(org);
    expect(list.data[0].unread).toBe(1);
    expect(list.meta.unreadMessages[org.numberId]).toBe(1);
    const other = await newOrg('WaUnreadOther');
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/unread`).set(other.auth)).status).toBe(404);
  });

  it('sends a voice note as audio through the media path; refuses formats WhatsApp rejects and sends nothing without a connection', async () => {
    const org = await connectedOrg('WaVoice');
    await post(org.path, inbound('919800300001', 'wamid.VN1'));
    const t = (await threadsOf(org)).data[0];
    const up = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.media').attach('file', Buffer.from('OggS voice note'), { filename: 'voice-1.ogg', contentType: 'audio/ogg' });
    expect(up.status).toBe(201);
    const calls = graph((url, method) => (url.pathname.endsWith(`/${PHONE_ID}/media`) ? { json: { id: 'VOICE1' } } : okSend(url, method)));
    const r = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ fileId: up.body.data.id });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ type: 'audio', status: 'sent' });
    expect(calls[0].path).toContain(`/${PHONE_ID}/media`);
    expect(calls[1].body).toMatchObject({ to: '919800300001', type: 'audio', audio: { id: 'VOICE1' } });
    expect(calls[1].body.audio.caption).toBeUndefined();
    vi.restoreAllMocks();
    const webm = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.media').attach('file', Buffer.from('webm'), { filename: 'voice.webm', contentType: 'audio/webm' });
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ fileId: webm.body.data.id })).status).toBe(400);
    await api.delete('/api/v1/whatsapp/settings/credentials').set(org.auth);
    const spy = vi.spyOn(globalThis, 'fetch');
    const no = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ fileId: up.body.data.id });
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe('WHATSAPP_NOT_CONFIGURED');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('whatsapp: automatic leads for new numbers', () => {
  it('creates one lead per unknown number (first stage, source WhatsApp, profile name), links and assigns it, and dedupes by phone', async () => {
    const org = await connectedOrg('WaAutoLead');
    const sales = await addMember(org, 'sales_executive');
    const { Lead, Notification } = await import('../src/models/index.js');
    const tid = org.user.tenantId;
    await post(org.path, inbound('919811100001', 'wamid.AL1', { text: { body: 'Hi, I need a quote' } }));
    await post(org.path, inbound('919811100001', 'wamid.AL2', { text: { body: 'For 4 cameras' } }));
    const first = await Lead.find({ tenantId: tid, phone: '9811100001' }).lean();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ firstName: 'Ravi', lastName: 'Kumar', source: 'WhatsApp', stage: 'New Enquiry', whatsapp: '9811100001' });
    const t = (await threadsOf(org)).data[0];
    expect(t.lead).toMatchObject({ id: String(first[0]._id), leadNo: first[0].leadNo });
    const msgs = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.messages;
    expect(msgs.some((m) => m.type === 'system' && m.body.includes(`Lead #${first[0].leadNo}`))).toBe(true);

    // The number's default person gets the lead and the chat, and is notified. No profile name → the number.
    const setDefault = await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ defaultAssigneeId: sales.id });
    expect(setDefault.body.data.defaultAssigneeId).toBe(sales.id);
    const noName = inbound('919811100002', 'wamid.AL3');
    noName.entry[0].changes[0].value.contacts = [];
    await post(org.path, noName);
    const second = await Lead.findOne({ tenantId: tid, phone: '9811100002' }).lean();
    expect(second).toMatchObject({ firstName: '+919811100002', source: 'WhatsApp', stage: 'New Enquiry' });
    expect(String(second.assigneeId)).toBe(sales.id);
    const t2 = (await threadsOf(org)).data.find((x) => x.phone === '919811100002');
    expect(t2.assignee.id).toBe(sales.id);
    const notes = await Notification.find({ tenantId: tid, userId: sales.id }).lean();
    expect(notes.map((n) => n.type)).toEqual(expect.arrayContaining(['lead.assigned', 'whatsapp.message']));

    // Dedupe: a customer with the same number (any formatting) is linked instead.
    expect((await api.post('/api/v1/customers').set(org.auth).send({ name: 'Old Customer', phone: '+91 98111-00003' })).status).toBe(201);
    await post(org.path, inbound('919811100003', 'wamid.AL4'));
    expect(await Lead.countDocuments({ tenantId: tid, phone: '9811100003' })).toBe(0);
    const t3 = (await threadsOf(org)).data.find((x) => x.phone === '919811100003');
    expect(t3.customer.name).toBe('Old Customer');
    expect(t3.lead).toBeNull();

    // Two numbers receiving the same new phone at the same moment still make one lead.
    const n2 = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Support', phoneNumberId: '109876543210002', wabaId: WABA });
    expect(n2.body.data).toMatchObject({ autoLead: true, defaultAssigneeId: null });
    await Promise.all([post(org.path, inbound('919811100004', 'wamid.AL5')), post(org.path, inbound('919811100004', 'wamid.AL6', {}, '109876543210002'))]);
    const dup = await Lead.find({ tenantId: tid, phone: '9811100004' }).lean();
    expect(dup).toHaveLength(1);
    const both = (await threadsOf(org)).data.filter((x) => x.phone === '919811100004');
    expect(both).toHaveLength(2);
    expect(both.every((x) => x.lead?.id === String(dup[0]._id))).toBe(true);

    // Switched off for a number: nothing is created.
    await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ autoLead: false });
    await post(org.path, inbound('919811100005', 'wamid.AL7'));
    expect(await Lead.countDocuments({ tenantId: tid, phone: '9811100005' })).toBe(0);
    const s = await api.get('/api/v1/whatsapp/settings').set(org.auth);
    expect(s.body.data.numbers.find((n) => n.id === org.numberId)).toMatchObject({ autoLead: false, defaultAssigneeId: sales.id });
  });
});

describe('whatsapp: monthly limits for paid messages', () => {
  it('defaults to 1,000, counts from stored messages, refuses template and bulk sends beyond the limits', async () => {
    const org = await connectedOrg('WaLimit');
    const lim0 = await api.get('/api/v1/whatsapp/limits').set(org.auth);
    expect(lim0.body.data).toMatchObject({ bulk: { limit: 1000, sent: 0, left: 1000 }, template: { limit: 1000, sent: 0, left: 1000 }, canEdit: true });
    const sales = await addMember(org, 'sales_executive');
    expect((await api.put('/api/v1/whatsapp/settings').set(sales.auth).send({ bulkMonthlyLimit: 5 })).status).toBe(403);
    expect((await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ bulkMonthlyLimit: -1 })).status).toBe(422);
    const s = await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ templateMonthlyLimit: 1, bulkMonthlyLimit: 2 });
    expect(s.body.data).toMatchObject({ templateMonthlyLimit: 1, bulkMonthlyLimit: 2 });

    const tpl = await approvedTemplate(org);
    await post(org.path, inbound('919800400001', 'wamid.L1'));
    const t = (await threadsOf(org)).data[0];
    const calls = graph(okSend);
    const sendTpl = () => api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: tpl.id, params: ['Ravi', 'A1'] } });
    expect((await sendTpl()).status).toBe(201);
    const over = await sendTpl();
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('TEMPLATE_LIMIT');
    expect(over.body.error.message).toContain('limit of 1 template messages');
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ text: 'Free replies are not limited' })).status).toBe(201);
    vi.restoreAllMocks();
    expect(calls.filter((c) => c.path.endsWith('/messages'))).toHaveLength(2);
    expect((await api.get('/api/v1/whatsapp/limits').set(org.auth)).body.data.template).toMatchObject({ limit: 1, sent: 1, left: 0 });

    // Bulk: three people do not fit into two bulk messages.
    await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ templateMonthlyLimit: 100 });
    for (const p of ['98100 40001', '98100 40002', '98100 40003']) await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Bulk', phone: p, stage: 'Quotation' });
    const body = { numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName' }, { kind: 'text', text: 'B1' }], audience: { source: 'leads', stages: ['Quotation'] }, ratePerMinute: 60 };
    const tooMany = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body);
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe('BULK_LIMIT');
    expect(tooMany.body.error.details).toMatchObject({ limit: 2, left: 2, needed: 3 });
    // Three fit after raising the limit; waiting people are reserved, so one more is refused.
    await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ bulkMonthlyLimit: 3 });
    const camp = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body);
    expect(camp.status).toBe(201);
    expect((await api.get('/api/v1/whatsapp/limits').set(org.auth)).body.data.bulk).toMatchObject({ limit: 3, sent: 0, reserved: 3, left: 0 });
    const one = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ ...body, audience: { source: 'paste', pasted: 'Gita, 98100 40009' } });
    expect(one.body.error.code).toBe('BULK_LIMIT');

    // Lowered while sending: the job stops at the limit instead of going over it.
    await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ bulkMonthlyLimit: 1 });
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    const bulkCalls = graph(okSend);
    expect((await runBulk({ tenantId: org.user.tenantId })).sent).toBe(1);
    vi.restoreAllMocks();
    expect(bulkCalls.filter((c) => c.path.endsWith('/messages'))).toHaveLength(1);
    const det = await api.get(`/api/v1/whatsapp/campaigns/${camp.body.data.id}`).set(org.auth);
    expect(det.body.data.campaign.status).toBe('stopped');
    expect(det.body.data.campaign.lastError).toContain('limit of 1 bulk messages');
    expect(det.body.data.stats).toMatchObject({ sent: 1, queued: 2 });
    const resume = await api.post(`/api/v1/whatsapp/campaigns/${camp.body.data.id}/resume`).set(org.auth);
    expect(resume.status).toBe(409);
    expect(resume.body.error.code).toBe('BULK_LIMIT');
    expect((await api.get('/api/v1/whatsapp/limits').set(org.auth)).body.data).toMatchObject({ bulk: { limit: 1, sent: 1, left: 0 }, template: { sent: 2 } });
  });
});

describe('whatsapp: bulk audiences and free text', () => {
  it('paste-numbers and area/city audiences with a live summary', async () => {
    const org = await connectedOrg('WaPaste');
    await api.post('/api/v1/whatsapp/optouts').set(org.auth).send({ phone: '98400 33333' });
    const pasted = ['Ravi Kumar, 98400 11111', '98400 22222', 'Asha; +91 98400 11111', 'not a number', 'Meena 98400 33333', '98400 44444, Gopal'].join('\n');
    const preview = (audience, extra = {}) => api.post('/api/v1/whatsapp/campaigns/preview').set(org.auth).send({ numberId: org.numberId, audience, ...extra });
    const pv = await preview({ source: 'paste', pasted });
    expect(pv.status).toBe(200);
    expect(pv.body.data).toMatchObject({ total: 6, count: 3, duplicates: 1, invalid: 1, optedOut: 1, more: 0 });
    expect(pv.body.data.names).toEqual(['Ravi Kumar', '+919840022222', 'Gopal']);
    expect(pv.body.data.limits.bulk).toMatchObject({ limit: 1000, left: 1000 });
    const many = Array.from({ length: 9 }, (_, i) => `Person ${i + 1}, 98500 0000${i}`).join('\n');
    const pv2 = await preview({ source: 'paste', pasted: many });
    expect(pv2.body.data).toMatchObject({ count: 9, more: 3 });
    expect(pv2.body.data.names).toHaveLength(6);

    // Customers by area / city: the city field or an area in the address; empty means everyone.
    for (const c of [{ name: 'Chennai Co', phone: '98600 00001', city: 'Chennai' }, { name: 'Anna Nagar Co', phone: '98600 00002', address: '5 2nd Avenue, Anna Nagar' }, { name: 'Kovai Co', phone: '98600 00003', city: 'Coimbatore' }]) {
      expect((await api.post('/api/v1/customers').set(org.auth).send(c)).status).toBe(201);
    }
    expect((await preview({ source: 'customers', city: 'chennai' })).body.data.count).toBe(1);
    expect((await preview({ source: 'customers', city: 'Anna Nagar' })).body.data.names).toEqual(['Anna Nagar Co']);
    expect((await preview({ source: 'customers', city: '' })).body.data.count).toBe(3);

    // With a template the first person's message is shown; the campaign keeps the people, not the pasted text.
    const tpl = await approvedTemplate(org);
    const mapping = [{ kind: 'field', field: 'firstName', fallback: 'there' }, { kind: 'text', text: 'P1' }];
    const withTpl = await preview({ source: 'paste', pasted }, { templateId: tpl.id, mapping });
    expect(withTpl.body.data.sample[0].text).toBe('Hello Ravi, your order P1 is ready.');
    const c = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ numberId: org.numberId, templateId: tpl.id, mapping, audience: { source: 'paste', pasted } });
    expect(c.status).toBe(201);
    expect(c.body.data.audience).toMatchObject({ source: 'paste', pastedLines: 6 });
    expect(c.body.data.audience.pasted).toBeUndefined();
    const det = await api.get(`/api/v1/whatsapp/campaigns/${c.body.data.id}?result=queued`).set(org.auth);
    expect(det.body.data.recipients.data.map((r) => r.name).filter(Boolean).sort()).toEqual(['Gopal', 'Ravi Kumar']);
  });

  it('free-text bulk goes only to open 24-hour chats, checked again when sending', async () => {
    const org = await connectedOrg('WaFree');
    for (const [p, id] of [['919800500001', 'F1'], ['919800500002', 'F2'], ['919800500003', 'F3']]) await post(org.path, inbound(p, `wamid.${id}`));
    const { WaThread } = await models();
    const tid = org.user.tenantId;
    const closeWindow = (phone) => WaThread.updateOne({ tenantId: tid, phone }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 3600e3) } });
    await closeWindow('919800500003');
    const body = { numberId: org.numberId, kind: 'text', text: 'Hi {name}, our office is open today till 8 pm.', audience: { source: 'paste', pasted: 'Ravi, 98005 00001\nAsha, 98005 00002\nOld, 98005 00003\nNever, 98005 00004' } };
    const pv = await api.post('/api/v1/whatsapp/campaigns/preview').set(org.auth).send(body);
    expect(pv.body.data).toMatchObject({ total: 4, count: 2, windowClosed: 2 });
    expect(pv.body.data.sample[0].text).toBe('Hi Ravi, our office is open today till 8 pm.');
    const c = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body);
    expect(c.status).toBe(201);
    expect(c.body.data).toMatchObject({ kind: 'text', status: 'sending' });
    expect(c.body.data.templateId).toBeUndefined();

    // Asha's window closes before the job runs: she is skipped, not sent.
    await closeWindow('919800500002');
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    const calls = graph(okSend);
    await runBulk({ tenantId: tid });
    vi.restoreAllMocks();
    const sends = calls.filter((x) => x.path.endsWith('/messages'));
    expect(sends).toHaveLength(1);
    expect(sends[0].body).toMatchObject({ to: '919800500001', type: 'text', text: { body: 'Hi Ravi, our office is open today till 8 pm.' } });
    const det = await api.get(`/api/v1/whatsapp/campaigns/${c.body.data.id}`).set(org.auth);
    expect(det.body.data.campaign.status).toBe('sent');
    expect(det.body.data.stats).toMatchObject({ sent: 1, skipped: 3 });
    expect(det.body.data.recipients.data.find((r) => r.phone === '919800500002').error).toBe('The 24-hour chat window closed before sending');

    // Nobody with an open chat → refused; without a connection nothing is pretended.
    const none = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ ...body, audience: { source: 'paste', pasted: '98005 00004' } });
    expect(none.status).toBe(400);
    await api.delete('/api/v1/whatsapp/settings/credentials').set(org.auth);
    const nc = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body);
    expect(nc.body.error.code).toBe('WHATSAPP_NOT_CONFIGURED');
  });
});

describe('whatsapp: scheduled campaigns and follow-ups', () => {
  it('schedules a campaign, starts it from the job at its time, and cancels another before it starts', async () => {
    const org = await connectedOrg('WaSched');
    const tid = org.user.tenantId;
    const tpl = await approvedTemplate(org);
    const body = { numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName' }, { kind: 'text', text: 'S1' }], audience: { source: 'paste', pasted: 'Ravi, 98007 00001\nAsha, 98007 00002' } };
    const create = (extra) => api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ ...body, ...extra });
    expect((await create({ when: 'later' })).status).toBe(422);
    expect((await create({ when: 'later', scheduledAt: new Date(Date.now() - 60e3).toISOString() })).status).toBe(400);
    const at = new Date(Date.now() + 3600e3);
    const s = await create({ name: 'Morning', when: 'later', scheduledAt: at.toISOString() });
    expect(s.status).toBe(201);
    expect(s.body.data).toMatchObject({ status: 'scheduled', name: 'Morning' });
    expect(new Date(s.body.data.scheduledAt).getTime()).toBe(at.getTime());

    const { runBulk, startScheduled } = await import('../src/modules/whatsapp/bulk.service.js');
    const calls = graph(okSend);
    expect((await runBulk({ tenantId: tid })).sent).toBe(0);
    expect(await startScheduled({ tenantId: tid, now: new Date() })).toMatchObject({ started: 0 });
    expect(calls).toHaveLength(0);
    const sched = await api.get('/api/v1/whatsapp/campaigns?status=scheduled').set(org.auth);
    expect(sched.body.data.items.map((c) => c.id)).toEqual([s.body.data.id]);
    expect(sched.body.data.counts).toMatchObject({ scheduled: 1, sending: 0 });
    expect((await api.get('/api/v1/whatsapp/limits').set(org.auth)).body.data.bulk.reserved).toBe(2);

    // At its time the job starts it and sends the first batch.
    expect(await startScheduled({ tenantId: tid, now: new Date(at.getTime() + 1000) })).toMatchObject({ started: 1, sent: 2 });
    vi.restoreAllMocks();
    expect(calls.filter((c) => c.path.endsWith('/messages'))).toHaveLength(2);
    const det = await api.get(`/api/v1/whatsapp/campaigns/${s.body.data.id}`).set(org.auth);
    expect(det.body.data.campaign.status).toBe('sent');
    expect(det.body.data.campaign.startedAt).toBeTruthy();

    // Cancelled before it starts: nobody gets it, even when its time comes.
    const s2 = await create({ name: 'Evening', when: 'later', scheduledAt: new Date(Date.now() + 7200e3).toISOString() });
    const stopIt = await api.post(`/api/v1/whatsapp/campaigns/${s2.body.data.id}/stop`).set(org.auth);
    expect(stopIt.status).toBe(400);
    const other = await newOrg('WaSchedOther');
    expect((await api.post(`/api/v1/whatsapp/campaigns/${s2.body.data.id}/cancel`).set(other.auth)).status).toBe(404);
    const cancel = await api.post(`/api/v1/whatsapp/campaigns/${s2.body.data.id}/cancel`).set(org.auth);
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('cancelled');
    expect((await api.post(`/api/v1/whatsapp/campaigns/${s2.body.data.id}/cancel`).set(org.auth)).status).toBe(400);
    const spy = vi.spyOn(globalThis, 'fetch');
    expect(await startScheduled({ tenantId: tid, now: new Date(Date.now() + 10 * 3600e3) })).toMatchObject({ started: 0 });
    expect(spy).not.toHaveBeenCalled();
    const d2 = await api.get(`/api/v1/whatsapp/campaigns/${s2.body.data.id}`).set(org.auth);
    expect(d2.body.data.stats).toMatchObject({ skipped: 2, queued: 0, sent: 0 });
    const stopped = await api.get('/api/v1/whatsapp/campaigns?status=stopped').set(org.auth);
    expect(stopped.body.data.items.map((c) => c.id)).toEqual([s2.body.data.id]);
  });

  it('stores follow-up campaigns built from an earlier campaign (source, campaign and who)', async () => {
    const org = await connectedOrg('WaFollow');
    const tpl = await approvedTemplate(org);
    const body = { numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName' }, { kind: 'text', text: 'F1' }], audience: { source: 'paste', pasted: 'Ravi, 98008 00001\nAsha, 98008 00002' } };
    const first = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send(body);
    expect(first.status).toBe(201);
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    graph(okSend);
    await runBulk({ tenantId: org.user.tenantId });
    vi.restoreAllMocks();
    await post(org.path, inbound('919800800001', 'wamid.FU1', { text: { body: 'Yes please' } }));

    const fu = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ ...body, name: 'Follow-up', audience: { source: 'campaign', campaignId: first.body.data.id, who: 'no_reply' } });
    expect(fu.status).toBe(201);
    expect(fu.body.data.audience).toMatchObject({ source: 'campaign', campaignId: first.body.data.id, who: 'no_reply' });
    const fd = await api.get(`/api/v1/whatsapp/campaigns/${fu.body.data.id}`).set(org.auth);
    expect(fd.body.data.campaign.audience).toMatchObject({ source: 'campaign', campaignId: first.body.data.id, who: 'no_reply' });
    expect(fd.body.data.recipients.data.map((r) => r.phone)).toEqual(['919800800002']);
    expect((await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ ...body, audience: { source: 'campaign' } })).status).toBe(400);
  });
});

describe('whatsapp: ready-made templates and usage counts', () => {
  it('adds the ready-made library once per number account as drafts and never approves one locally', async () => {
    const org = await connectedOrg('WaLib');
    expect((await api.get(tplUrl({ numberId: org.numberId })).set(org.auth)).body.data.items).toHaveLength(0); // plain lists add nothing
    const load = async (q, who = org) => (await api.get(tplUrl({ ...q, library: '1' })).set(who.auth)).body.data.items;
    const items = await load({ numberId: org.numberId });
    expect(items).toHaveLength(9);
    expect(items.every((t) => t.readyMade && t.status === 'DRAFT' && t.wabaId === WABA && /^crm_[a-z_]+$/.test(t.name))).toBe(true);
    expect(items.filter((t) => t.category === 'MARKETING').map((t) => t.name).sort()).toEqual(['crm_birthday_wishes', 'crm_enquiry_followup', 'crm_festival_wishes', 'crm_greeting', 'crm_special_offer']);
    expect(items.filter((t) => t.category === 'UTILITY').map((t) => t.name).sort()).toEqual(['crm_engineer_visit', 'crm_payment_reminder', 'crm_service_report', 'crm_service_update']);
    expect(items.every((t) => t.paramCount > 0 && t.examples.length === t.paramCount && t.sent === 0)).toBe(true);

    // Idempotent: loading again adds nothing, and a deleted ready-made draft does not come back.
    expect(await load({ numberId: org.numberId })).toHaveLength(9);
    expect((await api.delete(`/api/v1/whatsapp/templates/${items.find((t) => t.name === 'crm_greeting').id}`).set(org.auth)).status).toBe(204);
    expect(await load({ numberId: org.numberId })).toHaveLength(8);

    // A number of another account gets its own set; people without template rights add nothing.
    const n2 = await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Service', phoneNumberId: '109876543210009', wabaId: '200000000000009' });
    const sales = await addMember(org, 'sales_executive');
    expect(await load({ numberId: n2.body.data.id }, sales)).toHaveLength(0);
    expect(await load({ numberId: n2.body.data.id })).toHaveLength(9);
    expect(await load({ numberId: org.numberId })).toHaveLength(8);

    // "Edit & send for approval": Meta's answer sets the status; nothing is approved locally.
    const draft = items.find((t) => t.name === 'crm_service_update');
    const calls = graph((u, m) => (m === 'POST' && u.pathname.endsWith(`/${WABA}/message_templates`) ? { json: { id: '999001', status: 'PENDING', category: 'UTILITY' } } : null));
    const sub = await api.post(`/api/v1/whatsapp/templates/${draft.id}/submit`).set(org.auth).send({ numberId: org.numberId });
    vi.restoreAllMocks();
    expect(sub.status).toBe(200);
    expect(sub.body.data).toMatchObject({ status: 'PENDING', metaId: '999001', readyMade: true });
    expect(calls[0].body).toMatchObject({ name: 'crm_service_update', category: 'UTILITY', language: 'en' });
    const approved = await api.get(tplUrl({ numberId: org.numberId, status: 'approved' })).set(org.auth);
    expect(approved.body.data.items).toHaveLength(0);

    // Without any real number one shared set is added, also only once.
    const fresh = await newOrg('WaLibNone');
    const shared = await load({}, fresh);
    expect(shared).toHaveLength(9);
    expect(shared.every((t) => t.wabaId === '')).toBe(true);
    expect(await load({}, fresh)).toHaveLength(9);
  });

  it('counts messages sent per template and this month’s free replies, paid templates and bulk', async () => {
    const org = await connectedOrg('WaUse');
    const tpl = await approvedTemplate(org);
    await post(org.path, inbound('919800900001', 'wamid.US1'));
    const t = (await threadsOf(org)).data[0];
    const sendTpl = () => api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: tpl.id, params: ['Ravi', 'U1'] } });
    graph(okSend);
    expect((await sendTpl()).status).toBe(201);
    expect((await sendTpl()).status).toBe(201);
    expect((await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ text: 'A free reply' })).status).toBe(201);
    vi.restoreAllMocks();
    graph(() => ({ status: 400, json: { error: { message: 'Rejected', code: 100 } } }));
    expect((await sendTpl()).status).toBe(502); // a failed send is not counted
    vi.restoreAllMocks();
    const c = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName', fallback: 'there' }, { kind: 'text', text: 'U2' }], audience: { source: 'paste', pasted: 'Asha, 98009 00002' } });
    expect(c.status).toBe(201);
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    graph(okSend);
    await runBulk({ tenantId: org.user.tenantId });
    vi.restoreAllMocks();

    const list = await api.get(tplUrl({ numberId: org.numberId })).set(org.auth);
    expect(list.body.data.items.find((x) => x.id === tpl.id).sent).toBe(3);
    const usage = await api.get('/api/v1/whatsapp/usage').set(org.auth);
    expect(usage.body.data.numbers[0]).toMatchObject({ free: 1, chatTemplates: 2, bulk: 1, templates: 3, failed: 1 });
  });
});

describe('whatsapp: who handles a chat', () => {
  it('a main person and helpers: helpers see the chat under Mine, staff only add or remove themselves, notes and notifications follow', async () => {
    const org = await connectedOrg('WaTeam');
    const sales = await addMember(org, 'sales_executive');
    const sales2 = await addMember(org, 'sales_executive');
    const sales3 = await addMember(org, 'sales_executive');
    const tech = await addMember(org, 'technician');
    await post(org.path, inbound('919800700001', 'wamid.TEAM1'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    const handlers = (who, ids) => api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(who.auth).send({ handlerIds: ids });

    const set = await handlers(org, [sales.id, sales2.id]);
    expect(set.status).toBe(200);
    expect(set.body.data.assignee.id).toBe(sales.id);
    expect(set.body.data.helpers.map((h) => h.id)).toEqual([sales2.id]);
    expect(set.body.data.helpers[0].name).toBeTruthy();
    // The helper sees the assigned chat and has it under Mine; someone else does not see it.
    const asHelper = await api.get('/api/v1/whatsapp/threads?tab=mine').set(sales2.auth);
    expect(asHelper.body.data.map((x) => x.id)).toEqual([t.id]);
    expect(asHelper.body.meta.tabs.mine).toBe(1);
    expect((await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(sales3.auth)).status).toBe(404);
    expect((await api.get('/api/v1/whatsapp/threads').set(sales3.auth)).body.data).toHaveLength(0);
    // The chat says who changed what.
    const notes = (await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth)).body.data.messages.filter((m) => m.type === 'system').map((m) => m.body);
    expect(notes.some((b) => /added .+ and .+ to the chat/.test(b))).toBe(true);
    expect(notes.some((b) => /is now the main person/.test(b))).toBe(true);
    const bell = await api.get('/api/v1/notifications').set(sales2.auth);
    expect(JSON.stringify(bell.body.data)).toContain('added you to a WhatsApp chat');

    // Staff cannot add others or take the main place; they can leave.
    expect((await handlers(sales2, [sales.id, sales2.id, sales3.id])).status).toBe(403);
    expect((await handlers(sales2, [sales2.id, sales.id])).status).toBe(403);
    const left = await handlers(sales2, [sales.id]);
    expect(left.status).toBe(200);
    expect(left.body.data).toMatchObject({ helpers: [], hidden: true });
    expect((await api.get(`/api/v1/whatsapp/threads/${t.id}`).set(sales2.auth)).status).toBe(404);
    // The main person can step down; nobody handles it then, so it is unassigned again.
    const down = await handlers(sales, []);
    expect(down.body.data.assignee).toBeNull();
    expect((await api.get('/api/v1/whatsapp/threads?tab=unassigned').set(org.auth)).body.data).toHaveLength(1);
    // Joining an unassigned chat makes you the main person.
    expect((await handlers(sales3, [sales3.id])).body.data.assignee.id).toBe(sales3.id);

    // Only people who use WhatsApp and see the number; each person once.
    expect((await handlers(org, [sales.id, tech.id])).status).toBe(400);
    expect((await handlers(org, [sales.id, sales.id])).status).toBe(422);
    await api.patch(`/api/v1/whatsapp/numbers/${org.numberId}`).set(org.auth).send({ access: 'selected', memberIds: [sales.id, sales3.id] });
    expect((await handlers(org, [sales.id, sales2.id])).status).toBe(400);
    // Assigning a new main person directly keeps the helpers, minus the new main person.
    expect((await handlers(org, [sales3.id, sales.id])).status).toBe(200);
    const direct = await api.patch(`/api/v1/whatsapp/threads/${t.id}`).set(org.auth).send({ assigneeId: sales.id });
    expect(direct.body.data.assignee.id).toBe(sales.id);
    expect(direct.body.data.helpers).toEqual([]);

    // The people list carries what the inbox needs to show who can see a chat.
    const people = await api.get(`/api/v1/whatsapp/people?numberId=${org.numberId}`).set(org.auth);
    const me = people.body.data.find((p) => p.id === org.user.id);
    expect(me).toMatchObject({ manages: true });
    expect(people.body.data.find((p) => p.id === sales.id)).toMatchObject({ manages: false, scope: 'own' });
  });
});

describe('whatsapp: photo at the top of a template', () => {
  it('keeps the photo with the template, uploads it to Meta for review, and sends it from chats and bulk campaigns', async () => {
    const org = await connectedOrg('WaPhoto');
    const up = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.media').attach('file', PNG, { filename: 'offer.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    const photoId = up.body.data.id;
    const base = { name: 'season_offer', language: 'en', category: 'MARKETING', headerFormat: 'IMAGE', body: 'Hello {{1}}, see this week’s offer.', examples: ['Ravi'] };
    expect((await api.post('/api/v1/whatsapp/templates').set(org.auth).send({ ...base, submit: false })).status).toBe(400); // no photo
    const draft = await api.post('/api/v1/whatsapp/templates').set(org.auth).send({ ...base, submit: false, headerFileId: photoId, headerText: 'ignored' });
    expect(draft.status).toBe(201);
    expect(draft.body.data.header).toMatchObject({ format: 'IMAGE', fileId: photoId });
    expect(draft.body.data.header.text).toBeUndefined();
    const listed = (await api.get('/api/v1/whatsapp/templates?status=draft').set(org.auth)).body.data.items.find((t) => t.name === 'season_offer');
    expect(listed.headerFile).toMatchObject({ id: photoId, mime: 'image/png' });
    expect(listed.headerFile.url).toBeTruthy();

    // Submitting: the photo goes to the token's app (resumable upload) and its handle is the example.
    const calls = graph((url, method) => {
      if (method === 'GET' && url.pathname.endsWith('/app')) return { json: { id: '5550001', name: 'CRM app' } };
      if (method === 'POST' && url.pathname.endsWith('/5550001/uploads')) return { json: { id: 'upload:SESSION1' } };
      if (method === 'POST' && url.pathname.endsWith('/upload:SESSION1')) return { json: { h: 'HANDLE-1' } };
      if (method === 'POST' && url.pathname.endsWith(`/${WABA}/message_templates`)) return { json: { id: '999001', status: 'PENDING', category: 'MARKETING' } };
      return null;
    });
    const sub = await api.post(`/api/v1/whatsapp/templates/${draft.body.data.id}/submit`).set(org.auth).send({ numberId: org.numberId });
    expect(sub.status).toBe(200);
    const session = calls.find((c) => c.path.endsWith('/uploads'));
    expect(session.url.searchParams.get('file_type')).toBe('image/png');
    expect(Number(session.url.searchParams.get('file_length'))).toBe(PNG.length);
    const bytes = calls.find((c) => c.path.endsWith('/upload:SESSION1'));
    expect(bytes.headers).toMatchObject({ Authorization: 'OAuth EAAG-test-token', file_offset: '0' });
    expect(Buffer.from(bytes.body).equals(PNG)).toBe(true);
    expect(calls.find((c) => c.path.endsWith('/message_templates')).body.components[0]).toEqual({ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['HANDLE-1'] } });
    vi.restoreAllMocks();
    await post(org.path, { object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: 999001, message_template_name: 'season_offer', message_template_language: 'en', reason: 'NONE' } }] }] });
    const tpl = (await api.get(`/api/v1/whatsapp/templates?numberId=${org.numberId}&status=approved`).set(org.auth)).body.data.items.find((t) => t.name === 'season_offer');
    expect(tpl.header).toMatchObject({ format: 'IMAGE', fileId: photoId });

    // From a chat: the stored photo is uploaded to the number and sent as the header.
    await post(org.path, inbound('919800600001', 'wamid.PH1'));
    const t = (await api.get('/api/v1/whatsapp/threads').set(org.auth)).body.data[0];
    let sends = graph((url, method) => (method === 'POST' && url.pathname.endsWith(`/${PHONE_ID}/media`) ? { json: { id: 'MEDIA-1' } } : okSend(url, method)));
    const sent = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: tpl.id, params: ['Ravi'] } });
    expect(sent.status).toBe(201);
    expect(sent.body.data).toMatchObject({ type: 'template', status: 'sent', fileId: photoId });
    const msg = sends.find((c) => c.path.endsWith('/messages')).body;
    expect(msg.template.components[0]).toEqual({ type: 'header', parameters: [{ type: 'image', image: { id: 'MEDIA-1' } }] });
    expect(msg.template.components[1]).toEqual({ type: 'body', parameters: [{ type: 'text', text: 'Ravi' }] });
    vi.restoreAllMocks();
    // The picture stays the template's after it is sent from a chat (the file guard reads where a file is attached: a chat's
    // people must not take it from the template's readers).
    expect((await FileObject.findById(photoId).setOptions({ crossTenant: true }).lean()).ref).toMatchObject({ kind: 'WaTemplate' });

    // Bulk: the photo is uploaded once and reused for everyone.
    const camp = await api.post('/api/v1/whatsapp/campaigns').set(org.auth).send({ numberId: org.numberId, templateId: tpl.id, mapping: [{ kind: 'field', field: 'firstName', fallback: 'there' }], audience: { source: 'paste', pasted: 'Asha, 98006 00002\nBala, 98006 00003' } });
    expect(camp.status).toBe(201);
    const { runBulk } = await import('../src/modules/whatsapp/bulk.service.js');
    sends = graph((url, method) => (method === 'POST' && url.pathname.endsWith(`/${PHONE_ID}/media`) ? { json: { id: 'MEDIA-2' } } : okSend(url, method)));
    await runBulk({ tenantId: org.user.tenantId });
    expect(sends.filter((c) => c.path.endsWith('/media'))).toHaveLength(1);
    const bulkMsgs = sends.filter((c) => c.path.endsWith('/messages'));
    expect(bulkMsgs).toHaveLength(2);
    for (const b of bulkMsgs) expect(b.body.template.components[0].parameters[0].image.id).toBe('MEDIA-2');
    vi.restoreAllMocks();

    // A photo template synced from Meta has no photo in the CRM: the sender must pick one.
    graph((url) => (url.pathname.endsWith(`/${WABA}/message_templates`)
      ? { json: { data: [
        { id: '777009', name: 'meta_photo', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'New stock has arrived.' }] },
        { id: '999001', name: 'season_offer', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.example/x'] } }, { type: 'BODY', text: 'Hello {{1}}, see this week’s offer.' }] },
      ] } }
      : null));
    await api.post('/api/v1/whatsapp/templates/sync').set(org.auth).send({});
    vi.restoreAllMocks();
    const metaTpl = (await api.get(`/api/v1/whatsapp/templates?numberId=${org.numberId}&status=approved`).set(org.auth)).body.data.items.find((x) => x.name === 'meta_photo');
    expect(metaTpl.headerFile).toBeNull();
    // Syncing kept the photo stored with our own template.
    const ours = (await api.get(`/api/v1/whatsapp/templates?numberId=${org.numberId}&status=approved`).set(org.auth)).body.data.items.find((x) => x.name === 'season_offer');
    expect(ours.header.fileId).toBe(photoId);
    expect(ours.headerFile.id).toBe(photoId);
    graph(okSend);
    const none = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: metaTpl.id, params: [] } });
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/Pick a photo/);
    vi.restoreAllMocks();
    graph((url, method) => (method === 'POST' && url.pathname.endsWith(`/${PHONE_ID}/media`) ? { json: { id: 'MEDIA-3' } } : okSend(url, method)));
    const picked = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: metaTpl.id, params: [], headerFileId: photoId } });
    expect(picked.status).toBe(201);
    // Only JPG or PNG photos.
    const pdf = await api.post('/api/v1/files').set(org.auth).field('purpose', 'whatsapp.media').attach('file', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' });
    const wrong = await api.post(`/api/v1/whatsapp/threads/${t.id}/messages`).set(org.auth).send({ template: { templateId: metaTpl.id, params: [], headerFileId: pdf.body.data.id } });
    expect(wrong.status).toBe(400);
  });
});
