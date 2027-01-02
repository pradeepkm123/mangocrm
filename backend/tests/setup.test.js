import crypto from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();
afterEach(() => vi.restoreAllMocks());

const PASSWORD = 'Passw0rd!';

/** A member with a custom role holding exactly these permissions. */
async function memberWith(org, permissions) {
  const role = await api.post('/api/v1/roles').set(org.auth).send({ name: `Role ${crypto.randomBytes(3).toString('hex')}`, scope: 'own', permissions });
  expect(role.status).toBe(201);
  const email = `custom-${crypto.randomBytes(4).toString('hex')}@example.com`;
  const u = await api.post('/api/v1/users').set(org.auth).send({ name: 'Custom Member', email, roleId: role.body.data.id, password: PASSWORD });
  expect(u.status).toBe(201);
  const login = await api.post('/api/v1/auth/login').send({ email, password: PASSWORD });
  return { id: u.body.data.user.id, email, auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
}

describe('profile: edit your details', () => {
  it('updates name, phone and job title, and clears the phone with an empty value', async () => {
    const a = await newOrg('Prof');
    const r = await api.patch('/api/v1/users/me').set(a.auth).send({ name: 'Asha Menon', phone: '98400 12345', title: 'Owner' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ name: 'Asha Menon', phone: '98400 12345', title: 'Owner' });
    expect(r.body.data.passwordHash).toBeUndefined();
    const cleared = await api.patch('/api/v1/users/me').set(a.auth).send({ phone: '' });
    expect(cleared.body.data.phone).toBeFalsy();
    expect((await api.patch('/api/v1/users/me').set(a.auth).send({ name: 'A' })).status).toBe(422);
  });

  it('changes the login email only with the current password, re-verifies it, and keeps addresses unique', async () => {
    const a = await newOrg('Mail');
    const other = await newOrg('MailOther');
    const next = `new-${crypto.randomBytes(4).toString('hex')}@example.com`;

    const noPw = await api.patch('/api/v1/users/me').set(a.auth).send({ email: next });
    expect(noPw.status).toBe(422);
    expect(noPw.body.error.details.fieldErrors.currentPassword).toBeTruthy();
    const badPw = await api.patch('/api/v1/users/me').set(a.auth).send({ email: next, currentPassword: 'wrong-pass1' });
    expect(badPw.status).toBe(422);
    const taken = await api.patch('/api/v1/users/me').set(a.auth).send({ email: other.email, currentPassword: PASSWORD });
    expect(taken.status).toBe(409);
    expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data.user.email).toBe(a.email);

    // Verify the first address so we can see the change reset it.
    const { User } = await import('../src/models/index.js');
    await User.updateOne({ _id: a.user.id }, { $set: { emailVerified: true } }).setOptions({ crossTenant: true });

    const ok = await api.patch('/api/v1/users/me').set(a.auth).send({ email: next.toUpperCase(), currentPassword: PASSWORD, name: 'Renamed Admin' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ email: next, emailVerified: false, name: 'Renamed Admin' });
    // SMTP is not configured in tests: nothing is reported as delivered; a dev link is returned instead.
    expect(ok.body.data.emailChange.emailDelivered).toBe(false);
    expect(ok.body.data.emailChange.devVerifyLink).toMatch(/\/verify-email\?token=/);

    // Sign in with the new address only.
    expect((await api.post('/api/v1/auth/login').send({ email: a.email, password: PASSWORD })).status).toBe(401);
    expect((await api.post('/api/v1/auth/login').send({ email: next, password: PASSWORD })).status).toBe(200);

    // The link verifies the new address.
    const token = new URL(ok.body.data.emailChange.devVerifyLink).searchParams.get('token');
    expect((await api.post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
    expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data.user.emailVerified).toBe(true);

    // Same address again: nothing to change, no password needed.
    expect((await api.patch('/api/v1/users/me').set(a.auth).send({ email: next })).status).toBe(200);
    const audit = await api.get('/api/v1/audit-logs').set(a.auth);
    expect(audit.body.data.some((x) => x.action === 'auth.email_change')).toBe(true);
  });

  it('stores the notification sound preference per user (on by default)', async () => {
    const a = await newOrg('Sound');
    const sales = await addMember(a, 'sales_executive');
    expect((await api.get('/api/v1/auth/me').set(sales.auth)).body.data.user.prefs.notifySound).toBe(true);
    const off = await api.patch('/api/v1/users/me').set(sales.auth).send({ prefs: { notifySound: false } });
    expect(off.status).toBe(200);
    const me = await api.get('/api/v1/auth/me').set(sales.auth);
    expect(me.body.data.user.prefs).toMatchObject({ notifySound: false, theme: 'system' });
    // Another person's setting is untouched; other preferences survive.
    expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data.user.prefs.notifySound).toBe(true);
    await api.patch('/api/v1/users/me').set(sales.auth).send({ prefs: { theme: 'dark' } });
    expect((await api.get('/api/v1/auth/me').set(sales.auth)).body.data.user.prefs).toMatchObject({ notifySound: false, theme: 'dark' });
    expect((await api.patch('/api/v1/users/me').set(sales.auth).send({ prefs: { notifySound: 'loud' } })).status).toBe(422);
  });
});

describe('settings lists', () => {
  it('lets anyone read the lists but only settings.lists / settings.manage change them', async () => {
    const a = await newOrg('Lists');
    const sales = await addMember(a, 'sales_executive');
    const read = await api.get('/api/v1/settings/lists').set(sales.auth);
    expect(read.status).toBe(200);
    expect(read.body.data.canEdit).toBe(false);
    expect(read.body.data.leadSources.length).toBeGreaterThan(0);
    expect(read.body.data.callReasons.length).toBeGreaterThan(0);
    const put = await api.put('/api/v1/settings/lists').set(sales.auth).send({ interests: ['CCTV'] });
    expect(put.status).toBe(403);

    // A custom role with only settings.lists may change them, but not the other organization settings.
    const editor = await memberWith(a, ['settings.lists']);
    expect((await api.get('/api/v1/settings/lists').set(editor.auth)).body.data.canEdit).toBe(true);
    const saved = await api.put('/api/v1/settings/lists').set(editor.auth).send({
      leadSources: ['Call', 'WhatsApp', ' Walk-in ', 'call', 'Website'],
      interests: ['CCTV Cameras', 'Home Automation', 'cctv cameras'],
      callReasons: ['Personal / family call', 'Wrong number'],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ leadSources: ['Call', 'WhatsApp', 'Walk-in', 'Website'], interests: ['CCTV Cameras', 'Home Automation'], callReasons: ['Personal / family call', 'Wrong number'] });
    expect((await api.patch('/api/v1/settings/organization').set(editor.auth).send({ name: 'Hijack' })).status).toBe(403);

    // The lists feed the pickers: lead sources/interests in the profile, reasons in call settings.
    const me = await api.get('/api/v1/auth/me').set(sales.auth);
    expect(me.body.data.tenant.settings.interests).toEqual(['CCTV Cameras', 'Home Automation']);
    const calls = await api.get('/api/v1/calls/settings').set(a.auth);
    expect(calls.body.data.reasons).toEqual(['Personal / family call', 'Wrong number']);

    // The admin (settings.manage) can edit; lead sources and call reasons cannot be emptied; interests can.
    expect((await api.put('/api/v1/settings/lists').set(a.auth).send({ leadSources: [] })).status).toBe(422);
    expect((await api.put('/api/v1/settings/lists').set(a.auth).send({ callReasons: [] })).status).toBe(422);
    expect((await api.put('/api/v1/settings/lists').set(a.auth).send({})).status).toBe(422);
    const emptied = await api.put('/api/v1/settings/lists').set(a.auth).send({ interests: [] });
    expect(emptied.status).toBe(200);
    expect(emptied.body.data.interests).toEqual([]);
  });

  it('keeps each organization’s lists apart', async () => {
    const a = await newOrg('ListsA');
    const b = await newOrg('ListsB');
    await api.put('/api/v1/settings/lists').set(a.auth).send({ interests: ['Only A'] });
    expect((await api.get('/api/v1/settings/lists').set(b.auth)).body.data.interests).toEqual([]);
  });

  it('is in the permission catalogue, given to Tenant Admin, and added to existing organizations by the upgrade', async () => {
    const { ALL_PERMISSIONS, PERM_VERSION, SYSTEM_ROLES } = await import('../src/config/permissions.js');
    expect(ALL_PERMISSIONS).toContain('settings.lists');
    expect(SYSTEM_ROLES.find((r) => r.key === 'tenant_admin').permissions).toContain('settings.lists');
    for (const r of SYSTEM_ROLES.filter((x) => x.key !== 'tenant_admin')) expect(r.permissions).not.toContain('settings.lists');

    const a = await newOrg('Upgrade');
    const { Role, Tenant } = await import('../src/models/index.js');
    const X = { crossTenant: true };
    // An organization created before this version: no settings.lists on its admin role.
    await Role.updateOne({ tenantId: a.user.tenantId, key: 'tenant_admin' }, { $pull: { permissions: 'settings.lists' } }).setOptions(X);
    await Tenant.updateOne({ _id: a.user.tenantId }, { $set: { 'settings.permVersion': PERM_VERSION - 1 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const admin = await Role.findOne({ tenantId: a.user.tenantId, key: 'tenant_admin' }).setOptions(X).lean();
    expect(admin.permissions).toContain('settings.lists');
    const sales = await Role.findOne({ tenantId: a.user.tenantId, key: 'sales_executive' }).setOptions(X).lean();
    expect(sales.permissions).not.toContain('settings.lists');
    const roles = await api.get('/api/v1/roles').set(a.auth);
    expect(roles.body.data.catalogue.settings).toEqual(['manage', 'lists']);
  });
});

// ---------- WhatsApp setup ----------
const APP_SECRET = 'test-app-secret-9091';
const PHONE_ID = '109876543299001';
const WABA = '200000000099001';
const sign = (raw) => `sha256=${crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
const signedPost = (path, payload) => {
  const raw = JSON.stringify(payload);
  return api.post(path).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(raw)).send(raw);
};

describe('whatsapp setup', () => {
  it('masks saved secrets and never returns them in full', async () => {
    const a = await newOrg('WaMask');
    const token = 'EAAGtesttoken-secret-ZDZD';
    await api.put('/api/v1/whatsapp/settings').set(a.auth).send({ accessToken: token, appSecret: APP_SECRET }).expect(200);
    const s = await api.get('/api/v1/whatsapp/settings').set(a.auth);
    expect(s.body.data).toMatchObject({ hasAccessToken: true, hasAppSecret: true, accessTokenHint: '••••ZDZD', appSecretHint: '••••9091' });
    const text = JSON.stringify(s.body);
    expect(text).not.toContain(token);
    expect(text).not.toContain(APP_SECRET);
    // Short secrets show no characters at all.
    await api.put('/api/v1/whatsapp/settings').set(a.auth).send({ appSecret: 'short1' }).expect(200);
    expect((await api.get('/api/v1/whatsapp/settings').set(a.auth)).body.data.appSecretHint).toBe('••••');
    // Status (visible to all WhatsApp users) says nothing about the secrets.
    expect(JSON.stringify((await api.get('/api/v1/whatsapp/status').set(a.auth)).body)).not.toMatch(/ZDZD|short1/);
  });

  it('builds the callback URL from the server address, not the browser', async () => {
    const a = await newOrg('WaUrl');
    const s = await api.get('/api/v1/whatsapp/settings').set(a.auth);
    expect(s.body.data.webhookUrl).toBe(`http://localhost:5173${s.body.data.webhookPath}`);
    // On Render the service's own address (RENDER_EXTERNAL_URL, set by Render) is used...
    process.env.RENDER_EXTERNAL_URL = 'https://mangocrmbackend.onrender.com';
    try {
      const s1 = await api.get('/api/v1/whatsapp/settings').set(a.auth);
      expect(s1.body.data.webhookUrl).toBe(`https://mangocrmbackend.onrender.com${s1.body.data.webhookPath}`);
      // ...unless PUBLIC_API_URL names another one.
      process.env.PUBLIC_API_URL = 'https://api.example.test/';
      const s2 = await api.get('/api/v1/whatsapp/settings').set(a.auth);
      expect(s2.body.data.webhookUrl).toBe(`https://api.example.test${s2.body.data.webhookPath}`);
    } finally {
      delete process.env.PUBLIC_API_URL;
      delete process.env.RENDER_EXTERNAL_URL;
    }
  });

  it('uses the main business account for numbers without their own, and lists branches and chats', async () => {
    const a = await newOrg('WaMain');
    await api.put('/api/v1/whatsapp/settings').set(a.auth).send({ wabaId: WABA }).expect(200);
    const n1 = await api.post('/api/v1/whatsapp/numbers').set(a.auth).send({ label: 'Sales', phoneNumberId: PHONE_ID });
    expect(n1.body.data).toMatchObject({ wabaId: WABA, ownAccount: false, chats: 0, branchIds: [] });
    const n2 = await api.post('/api/v1/whatsapp/numbers').set(a.auth).send({ label: 'Service', phoneNumberId: '109876543299002', wabaId: '200000000099002' });
    expect(n2.body.data.ownAccount).toBe(true);
    // A new main account moves the numbers that used the old one; own accounts stay.
    const s = await api.put('/api/v1/whatsapp/settings').set(a.auth).send({ wabaId: '200000000099003' });
    expect(s.body.data.wabaId).toBe('200000000099003');
    const byLabel = Object.fromEntries(s.body.data.numbers.map((n) => [n.label, n]));
    expect(byLabel.Sales.wabaId).toBe('200000000099003');
    expect(byLabel.Service.wabaId).toBe('200000000099002');

    const br = await api.post('/api/v1/branches').set(a.auth).send({ name: 'North office' });
    const other = await newOrg('WaMainOther');
    const foreign = await api.post('/api/v1/branches').set(other.auth).send({ name: 'Elsewhere' });
    expect((await api.patch(`/api/v1/whatsapp/numbers/${n1.body.data.id}`).set(a.auth).send({ branchIds: [foreign.body.data.id] })).status).toBe(400);
    const withBranch = await api.patch(`/api/v1/whatsapp/numbers/${n1.body.data.id}`).set(a.auth).send({ branchIds: [br.body.data.id] });
    expect(withBranch.body.data.branchIds).toEqual([br.body.data.id]);
    await api.post('/api/v1/whatsapp/threads').set(a.auth).send({ numberId: n1.body.data.id, phone: '98111 22222' }).expect(201);
    const after = await api.get('/api/v1/whatsapp/settings').set(a.auth);
    expect(after.body.data.numbers.find((n) => n.label === 'Sales').chats).toBe(1);
  });

  it('says plainly that the connection cannot be tested before a token is saved', async () => {
    const a = await newOrg('WaNoTest');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const r = await api.post('/api/v1/whatsapp/settings/test').set(a.auth);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('WHATSAPP_NOT_CONFIGURED');
    expect(r.body.error.message).toMatch(/not connected/i);
    expect(fetchSpy).not.toHaveBeenCalled();
    const sales = await addMember(a, 'sales_executive');
    expect((await api.post('/api/v1/whatsapp/settings/test').set(sales.auth)).status).toBe(403);
    expect((await api.get('/api/v1/whatsapp/settings/events').set(sales.auth)).status).toBe(403);
  });
});

describe('whatsapp: last messages from Meta', () => {
  async function connected(name) {
    const org = await newOrg(name);
    await api.post('/api/v1/whatsapp/numbers').set(org.auth).send({ label: 'Front desk', phoneNumberId: PHONE_ID, wabaId: WABA }).expect(201);
    await api.put('/api/v1/whatsapp/settings').set(org.auth).send({ accessToken: 'EAAG-test-token-1234', appSecret: APP_SECRET }).expect(200);
    const s = await api.get('/api/v1/whatsapp/settings').set(org.auth);
    return { ...org, path: s.body.data.webhookPath };
  }

  it('starts empty and logs only webhooks it really received, with a masked sender', async () => {
    const org = await connected('WaLog');
    expect((await api.get('/api/v1/whatsapp/settings/events').set(org.auth)).body.data.items).toEqual([]);
    const now = String(Math.floor(Date.now() / 1000));
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ id: WABA, changes: [
        { field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, contacts: [{ wa_id: '919876549954', profile: { name: 'Ravi' } }], messages: [{ from: '919876549954', id: 'wamid.LOG1', timestamp: now, type: 'text', text: { body: 'Hi' } }] } },
        { field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, statuses: [{ id: 'wamid.UNKNOWN', status: 'delivered', timestamp: now, recipient_id: '919800000145' }] } },
        { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_name: 'order_update', message_template_language: 'en' } },
      ] }],
    };
    expect((await signedPost(org.path, payload)).status).toBe(200);
    const ev = await api.get('/api/v1/whatsapp/settings/events').set(org.auth);
    expect(ev.status).toBe(200);
    const items = ev.body.data.items;
    expect(items).toHaveLength(3);
    const msg = items.find((e) => e.kind === 'message');
    expect(msg).toMatchObject({ ok: true, type: 'text', number: 'Front desk', phoneNumberId: PHONE_ID, from: '…9954' });
    expect(items.find((e) => e.kind === 'status')).toMatchObject({ type: 'delivered', from: '…0145' });
    expect(items.find((e) => e.kind === 'template').detail).toContain('order_update');
    expect(JSON.stringify(ev.body)).not.toContain('919876549954');

    // A refused call is logged once a minute at most, and stores nothing else.
    const raw = JSON.stringify(payload);
    for (let i = 0; i < 3; i++) expect((await api.post(org.path).set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=bad').send(raw)).status).toBe(401);
    const after = (await api.get('/api/v1/whatsapp/settings/events').set(org.auth)).body.data.items;
    expect(after.filter((e) => e.kind === 'rejected')).toHaveLength(1);
    expect(after[0]).toMatchObject({ kind: 'rejected', ok: false });

    // Another organization sees none of it.
    const other = await newOrg('WaLogOther');
    expect((await api.get('/api/v1/whatsapp/settings/events').set(other.auth)).body.data.items).toEqual([]);
  });

  it('keeps only the newest events', async () => {
    const org = await connected('WaCap');
    const { logEvents, listEvents, KEEP_EVENTS } = await import('../src/modules/whatsapp/events.service.js');
    const ctx = { tenantId: org.user.tenantId };
    for (let i = 0; i < 3; i++) {
      await logEvents(ctx, Array.from({ length: 20 }, (_, j) => ({ kind: 'status', type: 'delivered', phoneNumberId: PHONE_ID, phoneTail: String(1000 + i * 20 + j) })));
    }
    const { items, keep } = await listEvents(ctx);
    expect(keep).toBe(KEEP_EVENTS);
    expect(items).toHaveLength(KEEP_EVENTS);
    expect(items[0].from).toBe('…1059'); // newest first
    expect(items.at(-1).from).toBe('…1010');
    const { WaHookEvent } = await import('../src/modules/whatsapp/model.js');
    expect(await WaHookEvent.countDocuments({ tenantId: org.user.tenantId })).toBe(KEEP_EVENTS);
  });
});

describe('push alerts banner', () => {
  it('exposes only whether push is set up and the public key — never the private key', async () => {
    const a = await newOrg('PushBanner');
    expect((await api.get('/api/v1/push/key').set(a.auth)).body.data).toEqual({ configured: false, publicKey: null });
    const env = (await import('../src/config/env.js')).default;
    const keep = { pub: env.VAPID_PUBLIC_KEY, priv: env.VAPID_PRIVATE_KEY };
    env.VAPID_PUBLIC_KEY = 'BPublicKeyForTheBanner';
    env.VAPID_PRIVATE_KEY = 'private-key-never-sent';
    try {
      const r = await api.get('/api/v1/push/key').set(a.auth);
      expect(r.body.data).toEqual({ configured: true, publicKey: 'BPublicKeyForTheBanner' });
      expect(JSON.stringify(r.body)).not.toContain('private-key-never-sent');
    } finally {
      env.VAPID_PUBLIC_KEY = keep.pub;
      env.VAPID_PRIVATE_KEY = keep.priv;
    }
    expect((await api.get('/api/v1/push/key')).status).toBe(401);
  });
});

describe('backup: month-end reminder', () => {
  it('reminds the people who manage settings once a month, only while the backup is due', async () => {
    const a = await newOrg('BkRemind');
    const sales = await addMember(a, 'sales_executive');
    const { remindMonthly } = await import('../src/modules/backup/service.js');
    const tid = a.user.tenantId;
    const bell = async (auth) => (await api.get('/api/v1/notifications').set(auth)).body.data.items.filter((n) => n.type === 'backup.reminder');

    expect(await remindMonthly(tid, new Date('2026-11-20T06:00:00Z'))).toEqual({ sent: 0 }); // not month-end yet
    const first = await remindMonthly(tid, new Date('2026-11-26T06:00:00Z'));
    expect(first).toEqual({ sent: 1, month: '2026-11' });
    const mine = await bell(a.auth);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ title: 'Time for the November 2026 backup', link: '/settings#backup' });
    expect(await bell(sales.auth)).toHaveLength(0);
    expect((await remindMonthly(tid, new Date('2026-11-29T06:00:00Z'))).sent).toBe(0); // once per month
    expect((await remindMonthly(tid, new Date('2026-12-03T06:00:00Z'))).sent).toBe(0); // still November's

    // A backup downloaded after the 25th means December's reminder is not needed.
    const { BackupLog } = await import('../src/modules/backup/model.js');
    await BackupLog.create({ tenantId: tid, byName: 'Admin', rows: 1, createdAt: new Date('2026-12-26T05:00:00Z') });
    expect((await remindMonthly(tid, new Date('2026-12-27T06:00:00Z'))).sent).toBe(0);
    await BackupLog.deleteMany({ tenantId: tid });
    expect((await remindMonthly(tid, new Date('2026-12-27T06:00:00Z'))).sent).toBe(1);
  });

  it('is registered as a module job', async () => {
    const { modules } = await import('../src/modules/index.js');
    const backup = modules.find((m) => m.key === 'backup');
    expect(backup.jobs.map((j) => j.name)).toContain('backup.monthlyReminder');
  });
});

describe('demo notifications seed', () => {
  it('fills every demo member’s bell with two weeks of notifications that point at real records', async () => {
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const email = `demo-${crypto.randomBytes(3).toString('hex')}@demo.local`;
    const demo = await seedDemo({ email });
    expect(demo).toBeTruthy();
    const { User, Notification, Service, Lead } = await import('../src/models/index.js');
    const X = { crossTenant: true };
    const admin = await User.findOne({ email }).setOptions(X).lean();
    const users = await User.find({ tenantId: admin.tenantId, status: 'active' }).setOptions(X).lean();
    const all = await Notification.find({ tenantId: admin.tenantId }).setOptions(X).lean();
    const now = Date.now();
    for (const u of users) {
      const mine = all.filter((n) => String(n.userId) === String(u._id));
      expect(mine.length, u.name).toBeGreaterThanOrEqual(3);
      expect(mine.some((n) => !n.readAt), u.name).toBe(true);
    }
    // Every notification has a title and, unless it was sent by a workflow to a login that may not open the page it points at (the
    // notification guard takes that link off and keeps the text: "ready for billing" goes to billers who cannot open Services), a link.
    expect(all.every((n) => n.title)).toBe(true);
    expect(all.filter((n) => !n.link).every((n) => n.type === 'service.billing')).toBe(true);
    expect(all.filter((n) => n.link).length).toBeGreaterThan(all.length * 0.9);
    // Nothing is dated in the future. (Notifications other demo seeds raise move back with their records,
    // so some are older than two weeks; the bell's own mix sits within the last two weeks.)
    expect(all.every((n) => new Date(n.createdAt).getTime() <= now)).toBe(true);
    for (const u of users) {
      const recent = all.filter((n) => String(n.userId) === String(u._id) && now - new Date(n.createdAt).getTime() <= 15 * 864e5);
      expect(recent.length, u.name).toBeGreaterThanOrEqual(3);
    }
    const types = new Set(all.map((n) => n.type));
    for (const t of ['service.started', 'service.done', 'lead.assigned', 'birthday.wish', 'leave.approved']) expect(types.has(t), t).toBe(true);
    // No notice may claim WhatsApp traffic that never happened (messages, campaigns, template reviews).
    // "Chat assigned to you" comes from a real inbox action in the demo, so it is allowed.
    expect([...types].filter((t) => t.startsWith('whatsapp.') && t !== 'whatsapp.assigned')).toEqual([]);
    // Links to tickets and leads open records that exist in the same organization.
    for (const n of all.filter((x) => /^\/(services|leads)\/[a-f0-9]{24}$/.test(x.link))) {
      const [, kind, id] = n.link.split('/');
      const M = kind === 'services' ? Service : Lead;
      expect(await M.exists({ tenantId: admin.tenantId, _id: id }).setOptions(X), n.link).toBeTruthy();
    }
    // The bell API serves them to the person, newest first.
    const login = await api.post('/api/v1/auth/login').send({ email, password: demo.password });
    const bell = await api.get('/api/v1/notifications').set({ Authorization: `Bearer ${login.body.data.accessToken}` });
    expect(bell.status).toBe(200);
    expect(bell.body.data.items.length).toBeGreaterThan(5);
    expect(bell.body.data.unread).toBeGreaterThan(0);
    const times = bell.body.data.items.map((n) => new Date(n.createdAt).getTime());
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    // The interests list was filled from the demo leads.
    const { Tenant } = await import('../src/models/index.js');
    expect((await Tenant.findById(admin.tenantId).lean()).settings.interests.length).toBeGreaterThan(1);
  }, 120_000);
});
