import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { AuditLog } from '../src/models/index.js';

useTestApp();

// The company profile of Settings > Business & GST details: a detail sent as '' is blanked, a detail left out stays, and the
// company e-mail keeps the case it was typed in. (Made-up companies: nothing here is real data.)
const V1 = '/api/v1';
const PROFILE = {
  legalName: 'Northwind Trading Private Limited',
  gstin: '33ABCDE1234F1Z5',
  state: 'Tamil Nadu',
  address: '12 Mill Road\nCoimbatore - 641001',
  phone: '+91 98765 43210',
  email: 'Accounts@Northwind.example',
  invoiceTerms: 'Payment within 15 days.\nGoods once sold are not taken back.',
};
const OTHER = { ...PROFILE, legalName: 'Southwind Exports LLP', phone: '+91 90000 11111', email: 'hello@southwind.example' };
const FIELDS = Object.keys(PROFILE);
const ALL_EMPTY = Object.fromEntries(FIELDS.map((f) => [f, '']));
const patch = (who, body) => api.patch(`${V1}/settings/organization`).set(who.auth).send(body);
const read = async (who) => (await api.get(`${V1}/settings/organization`).set(who.auth)).body.data;
const blank = (v) => v ?? '';

describe('company profile: clearing details and the e-mail case', () => {
  let org, other;
  beforeAll(async () => {
    org = await newOrg('Northwind');
    other = await newOrg('Southwind');
    expect((await patch(other, OTHER)).status).toBe(200);
  });
  beforeEach(async () => {
    expect((await patch(org, PROFILE)).status).toBe(200);
  });

  it('keeps the company e-mail as it was typed (trimmed), and the other details as sent', async () => {
    const res = await patch(org, { email: ' Mixed.Case@Northwind.example ' });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toMatchObject({ email: 'Mixed.Case@Northwind.example', legalName: PROFILE.legalName, gstin: PROFILE.gstin, phone: PROFILE.phone });
    expect((await read(org)).settings.email).toBe('Mixed.Case@Northwind.example');
    // a GSTIN is still upper-cased
    expect((await patch(org, { gstin: '33abcde1234f1z5' })).body.data.settings.gstin).toBe('33ABCDE1234F1Z5');
  });

  it('does not change how the other e-mail addresses are written', async () => {
    const cust = await api.post(`${V1}/customers`).set(org.auth).send({ name: 'Mixed Case Buyer', email: 'Buyer@Example.COM', phone: '9000012345' });
    expect(cust.status).toBe(201);
    expect(cust.body.data.email).toBe('buyer@example.com');
    const login = await api.post(`${V1}/auth/login`).send({ email: org.email.toUpperCase(), password: 'Passw0rd!' });
    expect(login.status).toBe(200);
    expect(login.body.data.user.email).toBe(org.email.toLowerCase());
  });

  it('refuses an e-mail, a phone number or a GSTIN that is not valid, and keeps what was saved', async () => {
    for (const [field, value, message] of [['email', 'not-an-email', /valid email/i], ['phone', 'abc', /valid phone/i], ['gstin', '33ABC', /GSTIN/]]) {
      const res = await patch(org, { [field]: value });
      expect(res.status, field).toBe(422);
      expect(JSON.stringify(res.body), field).toMatch(message);
    }
    expect((await read(org)).settings).toMatchObject(PROFILE);
  });

  it.each(FIELDS)('clears %s when it is sent empty, and it stays cleared after a reload', async (field) => {
    expect(blank((await read(org)).settings[field])).toBe(PROFILE[field]);
    const res = await patch(org, { [field]: '' });
    expect(res.status).toBe(200);
    expect(blank(res.body.data.settings[field])).toBe('');
    const settings = (await read(org)).settings;
    expect(blank(settings[field])).toBe('');
    // every other detail is as it was
    for (const f of FIELDS.filter((x) => x !== field)) expect(settings[f], f).toBe(PROFILE[f]);
  });

  it('clears a detail that is only spaces; a detail that is not sent stays', async () => {
    expect((await patch(org, { phone: '   ', address: '  \n ' })).status).toBe(200);
    const s = (await read(org)).settings;
    expect(blank(s.phone)).toBe('');
    expect(blank(s.address)).toBe('');
    expect(s).toMatchObject({ legalName: PROFILE.legalName, email: PROFILE.email, invoiceTerms: PROFILE.invoiceTerms, gstin: PROFILE.gstin, state: PROFILE.state });
    // a save with nothing in it changes nothing
    expect((await patch(org, {})).status).toBe(200);
    expect((await read(org)).settings).toMatchObject({ legalName: PROFILE.legalName, email: PROFILE.email });
    expect(blank((await read(org)).settings.phone)).toBe('');
  });

  it('blanks every detail the Settings screen sends empty at once, and keeps the display name', async () => {
    const name = (await read(org)).name;
    expect((await patch(org, { name, ...ALL_EMPTY })).status).toBe(200);
    const data = await read(org);
    expect(data.name).toBe(name);
    for (const f of FIELDS) expect(blank(data.settings[f]), f).toBe('');
  });

  it('needs the settings.manage permission, and another company is never touched', async () => {
    const seller = await addMember(org, 'sales_executive');
    expect((await patch(seller, { phone: '' })).status).toBe(403);
    expect((await read(org)).settings.phone).toBe(PROFILE.phone);
    // company A clears everything: company B keeps its own details
    expect((await patch(org, ALL_EMPTY)).status).toBe(200);
    expect((await read(other)).settings).toMatchObject(OTHER);
  });

  it('writes one audit row that lists what changed, from and to, and nothing else', async () => {
    const tenantId = org.user.tenantId;
    await AuditLog.deleteMany({ tenantId, action: 'settings.update' });
    // all of it, as the Settings screen sends it, with only the phone and the e-mail different
    const res = await patch(org, { ...PROFILE, phone: '', email: 'accounts@northwind.example' });
    expect(res.status).toBe(200);
    const rows = await AuditLog.find({ tenantId, action: 'settings.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity: 'Tenant', summary: 'Updated organization settings' });
    expect(Object.keys(rows[0].changes).sort()).toEqual(['email', 'phone']);
    expect(rows[0].changes.phone).toEqual({ from: PROFILE.phone, to: '' });
    expect(rows[0].changes.email).toEqual({ from: PROFILE.email, to: 'accounts@northwind.example' });
  });
});
