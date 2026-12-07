import crypto from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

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
    calls.push({ url, path: url.pathname, method, body });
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
    const list = await api.get('/api/v1/whatsapp/campaigns').set(manager.auth);
    expect(list.body.data.totals).toMatchObject({ sent: 2, replied: 1 });
    const csv = await api.get(`/api/v1/whatsapp/campaigns/${created.body.data.id}/export`).set(manager.auth);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Opted out (replied STOP)');
    expect(csv.text.split('\r\n')).toHaveLength(4);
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
