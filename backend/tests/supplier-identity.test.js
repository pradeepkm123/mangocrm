import { describe, it, expect, beforeAll } from 'vitest';
import { z } from 'zod';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { AuditLog, Tenant } from '../src/models/index.js';
import { Vendor } from '../src/modules/billing-plus/model.js';
import { gstinCheckChar } from '../src/modules/serviceops/gstin.js';
import { PIN_RE, PAN_RE, CIN_RE, UDYAM_RE, EWAY_RE, IRN_RE, panPartOfGstin, panDisagreement } from '../src/utils/identity-patterns.js';
import { vendorIdentityShape, vendorSelfEdit, VENDOR_SELF_FIELDS } from '../src/modules/billing-plus/identity-fields.js';

useTestApp();

/**
 * The identity a tax invoice and a ledger print about the company (PIN, second phone, PAN, CIN, Udyam number) and about a vendor (PIN,
 * second phone, CIN, Udyam, terms, jurisdiction, bank line); and the vendor's own "invoice details" in its portal. Made-up companies
 * and vendors only: every GSTIN is built here with the check character, nothing is a real person's or company's number.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const fieldErrors = (r) => r.body.error?.details?.fieldErrors || {};
/** A made-up GSTIN: the state code, a made-up PAN, entity 1, Z and the check character. */
const gstinOf = (state, pan) => { const f = `${state}${pan}1Z`; return f + gstinCheckChar(f); };
const PAN_A = 'MADUP1234F'; // made up
const PAN_B = 'NOTAS5678K'; // made up
const GSTIN_A = gstinOf('33', PAN_A);

describe('the shapes of the identity numbers', () => {
  it('accepts the right shapes and refuses the wrong ones', () => {
    const cases = [
      [PIN_RE, ['600001', '110001', '999999'], ['012345', '60001', '6000012', '60000a', '600 001', '']],
      [PAN_RE, ['ABCDE1234F', PAN_A], ['ABCDE12345', 'ABCD1234EF', 'abcde1234f', 'ABCDE1234', '']],
      [CIN_RE, ['U12345TN2010PTC123456', 'L99999MH1990PLC000001'], ['A12345TN2010PTC123456', 'U12345TN2010PTC12345', 'U1234TN2010PTC1234567', '']],
      [UDYAM_RE, ['UDYAM-TN-02-0012345', 'UDYAM-KA-11-1234567'], ['UDYAM-T-02-0012345', 'UDYAM-TN-2-0012345', 'UDYAM-TN-02-001234', 'udyam-tn-02-0012345', '']],
      [EWAY_RE, ['123456789012'], ['12345678901', '1234567890123', '12345678901a']],
      [IRN_RE, ['a'.repeat(64), 'F0'.repeat(32)], ['a'.repeat(63), 'g'.repeat(64), 'a'.repeat(65)]],
    ];
    for (const [re, good, bad] of cases) {
      for (const g of good) expect(re.test(g), `${re} ${g}`).toBe(true);
      for (const b of bad) expect(re.test(b), `${re} ${b}`).toBe(false);
    }
  });

  it('the PAN of a company is characters 3 to 12 of its GSTIN', () => {
    expect(panPartOfGstin(GSTIN_A)).toBe(PAN_A);
    expect(panPartOfGstin(GSTIN_A.toLowerCase())).toBe(PAN_A);
    expect(panPartOfGstin('33ABC')).toBe('');
    expect(panPartOfGstin(undefined)).toBe('');
    expect(panDisagreement(PAN_A, GSTIN_A)).toBe('');
    expect(panDisagreement(PAN_B, GSTIN_A)).toBe(PAN_A);
    // nothing to compare: no disagreement
    expect(panDisagreement('', GSTIN_A)).toBe('');
    expect(panDisagreement(PAN_B, '')).toBe('');
    expect(panDisagreement(undefined, undefined)).toBe('');
  });
});

describe('the company profile: PIN code, second phone, PAN, CIN and Udyam number', () => {
  let org, other;
  const patch = (who, body) => api.patch(`${V}/settings/organization`).set(who.auth).send(body);
  const read = async (who) => ok(await api.get(`${V}/settings/organization`).set(who.auth)).settings;
  const IDENTITY = { pincode: '600001', altPhone: '+91 90000 22222', pan: PAN_A, cin: 'U12345TN2010PTC123456', udyam: 'UDYAM-TN-02-0012345' };
  const FIELDS = Object.keys(IDENTITY);
  const BLANK = Object.fromEntries(FIELDS.map((f) => [f, '']));

  beforeAll(async () => {
    org = await newOrg('Identity Traders');
    other = await newOrg('Identity Neighbours');
    ok(await patch(other, { legalName: 'Neighbour Works LLP', ...IDENTITY, pincode: '641001' }));
  });

  it('saves the five details, keeps PAN, CIN and Udyam in capitals, and reads them back after a reload', async () => {
    const res = await patch(org, { legalName: 'Made Up Traders Private Limited', gstin: GSTIN_A, state: 'Tamil Nadu', pincode: ' 600001 ', altPhone: '+91 90000 22222', pan: 'madup1234f', cin: 'u12345tn2010ptc123456', udyam: 'udyam-tn-02-0012345' });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toMatchObject({ ...IDENTITY, gstin: GSTIN_A, legalName: 'Made Up Traders Private Limited' });
    expect(await read(org)).toMatchObject(IDENTITY);
  });

  it('refuses a wrong shape with the words a person can act on, and keeps what was saved', async () => {
    const wrong = [
      ['pincode', '012345', /6-digit PIN code/], ['pincode', '60001', /6-digit PIN code/], ['pincode', 'ABC123', /6-digit PIN code/],
      ['altPhone', 'abc', /valid phone number/],
      ['pan', 'ABCDE12345', /valid PAN/], ['pan', 'ABCD1234E', /valid PAN/],
      ['cin', 'U12345', /21-character CIN/], ['cin', 'X12345TN2010PTC123456', /21-character CIN/],
      ['udyam', 'UDYAM-TN-2-0012345', /Udyam number like UDYAM-/], ['udyam', 'MSME-123', /Udyam number like UDYAM-/],
    ];
    for (const [field, value, words] of wrong) {
      const res = await patch(org, { [field]: value });
      expect(res.status, `${field} ${value}`).toBe(422);
      expect(fieldErrors(res)[field]?.[0], `${field} ${value}`).toMatch(words);
    }
    expect(await read(org)).toMatchObject(IDENTITY);
  });

  it('refuses a PAN that disagrees with the GSTIN, and says which PAN the GSTIN holds', async () => {
    const res = await patch(org, { gstin: GSTIN_A, pan: PAN_B });
    expect(res.status).toBe(422);
    expect(fieldErrors(res).pan?.[0]).toBe(`Does not match the GSTIN (its PAN part is ${PAN_A})`);
    expect(await read(org)).toMatchObject({ gstin: GSTIN_A, pan: PAN_A });
    // the same check when only one of the two is sent: against the one saved
    const onlyPan = await patch(org, { pan: PAN_B });
    expect(onlyPan.status).toBe(422);
    const onlyGstin = await patch(org, { gstin: gstinOf('33', PAN_B) });
    expect(onlyGstin.status).toBe(422);
    expect(await read(org)).toMatchObject({ gstin: GSTIN_A, pan: PAN_A });
    // both changed together to a pair that agrees: saved
    const both = await patch(org, { gstin: gstinOf('33', PAN_B), pan: PAN_B });
    expect(both.status).toBe(200);
    expect(await read(org)).toMatchObject({ gstin: gstinOf('33', PAN_B), pan: PAN_B });
    expect((await patch(org, { gstin: GSTIN_A, pan: PAN_A })).status).toBe(200);
  });

  it('a PAN may be left empty while a GSTIN is saved (it is taken from the GSTIN when printed), and a GSTIN may be saved with no PAN', async () => {
    expect((await patch(org, { pan: '' })).status).toBe(200);
    expect((await read(org)).pan || '').toBe('');
    expect((await patch(org, { gstin: gstinOf('33', PAN_B) })).status).toBe(200);
    expect((await patch(org, { gstin: GSTIN_A, pan: PAN_A })).status).toBe(200);
  });

  it.each(FIELDS)('clears %s when it is sent empty (or spaces), and the others stay', async (field) => {
    expect((await patch(org, { ...IDENTITY })).status).toBe(200);
    const res = await patch(org, { [field]: '   ' });
    expect(res.status).toBe(200);
    const s = await read(org);
    expect(s[field] || '').toBe('');
    for (const f of FIELDS.filter((x) => x !== field)) expect(s[f], f).toBe(IDENTITY[f]);
  });

  it('blanks all five at once, as the Settings screen sends them, and a save that does not name them leaves them alone', async () => {
    expect((await patch(org, { ...IDENTITY })).status).toBe(200);
    expect((await patch(org, { phone: '+91 98765 43210' })).status).toBe(200);
    expect(await read(org)).toMatchObject(IDENTITY);
    expect((await patch(org, BLANK)).status).toBe(200);
    const s = await read(org);
    for (const f of FIELDS) expect(s[f] || '', f).toBe('');
  });

  it('writes what changed on the audit row, keeps another company\'s details, and needs the settings permission', async () => {
    const tenantId = org.user.tenantId;
    await AuditLog.deleteMany({ tenantId, action: 'settings.update' });
    expect((await patch(org, { pincode: '641001', udyam: 'UDYAM-TN-02-0099999' })).status).toBe(200);
    const row = await AuditLog.findOne({ tenantId, action: 'settings.update' }).lean();
    expect(Object.keys(row.changes).sort()).toEqual(['pincode', 'udyam']);
    expect(row.changes.udyam.to).toBe('UDYAM-TN-02-0099999');
    const seller = await addMember(org, 'sales_executive');
    expect((await patch(seller, { pincode: '110001' })).status).toBe(403);
    expect((await read(org)).pincode).toBe('641001');
    expect(await read(other)).toMatchObject({ ...IDENTITY, pincode: '641001' });
    // another company's PAN is its own: a GSTIN here does not clash with it
    expect((await Tenant.findById(other.user.tenantId).lean()).settings.pan).toBe(PAN_A);
  });
});

describe('a vendor\'s printed identity: the fields and their checks', () => {
  const shape = z.object(vendorIdentityShape);
  const first = (r) => (r.success ? null : r.error.issues[0].message);

  it('the record keeps the seven fields, in capitals where a number is printed', async () => {
    const paths = Vendor.schema.paths;
    for (const f of ['pincode', 'phone2', 'cin', 'udyam', 'invoiceTerms', 'jurisdiction', 'invoiceBankLine']) expect(paths[f], f).toBeTruthy();
    expect(paths.pincode.options.maxlength).toBe(6);
    expect(paths.invoiceTerms.options.maxlength).toBe(1000);
    expect(paths.jurisdiction.options.maxlength).toBe(80);
    expect(paths.invoiceBankLine.options.maxlength).toBe(200);
    const v = new Vendor({ tenantId: '507f1f77bcf86cd799439011', name: 'Made Up Vendor', cin: 'u12345tn2010ptc123456', udyam: 'udyam-tn-02-0012345', invoiceBankLine: '  Made Up Bank, A/C 0000, IFSC MADE0000001 ' });
    expect(v.cin).toBe('U12345TN2010PTC123456');
    expect(v.udyam).toBe('UDYAM-TN-02-0012345');
    expect(v.invoiceBankLine).toBe('Made Up Bank, A/C 0000, IFSC MADE0000001');
    await expect(v.validate()).resolves.toBeUndefined();
    // the bank line is text for the paper: no route fills it from the encrypted account, and the account number is never a field of it
    expect(paths['bank.accountEnc'].options.select).toBe(false);
  });

  it('accepts each detail, keeps the numbers in capitals, and lets each be left out', () => {
    const good = shape.parse({ pincode: ' 600001 ', phone2: '+91 90000 33333', cin: 'u12345tn2010ptc123456', udyam: 'udyam-tn-02-0012345', invoiceTerms: 'E.& O.E.\nGoods once sold are not taken back.', jurisdiction: ' Coimbatore ', invoiceBankLine: 'Made Up Bank, A/C 0000, IFSC MADE0000001' });
    expect(good).toEqual({ pincode: '600001', phone2: '+91 90000 33333', cin: 'U12345TN2010PTC123456', udyam: 'UDYAM-TN-02-0012345', invoiceTerms: 'E.& O.E.\nGoods once sold are not taken back.', jurisdiction: 'Coimbatore', invoiceBankLine: 'Made Up Bank, A/C 0000, IFSC MADE0000001' });
    expect(shape.parse({})).toEqual({});
  });

  it('clears a detail sent empty or as spaces, as an empty text', () => {
    const cleared = shape.parse({ pincode: '', phone2: '  ', cin: '', udyam: ' ', invoiceTerms: '', jurisdiction: '   ', invoiceBankLine: '' });
    expect(cleared).toEqual({ pincode: '', phone2: '', cin: '', udyam: '', invoiceTerms: '', jurisdiction: '', invoiceBankLine: '' });
  });

  it('refuses a wrong detail with a plain message of its own', () => {
    expect(first(shape.safeParse({ pincode: '012345' }))).toMatch(/6-digit PIN code/);
    expect(first(shape.safeParse({ phone2: 'call me' }))).toMatch(/valid phone number/);
    expect(first(shape.safeParse({ cin: 'U123' }))).toMatch(/21-character CIN/);
    expect(first(shape.safeParse({ udyam: 'UDYAM-1' }))).toMatch(/Udyam number like UDYAM-/);
    expect(first(shape.safeParse({ invoiceTerms: 'x'.repeat(1001) }))).toBe('The terms can be at most 1000 characters');
    expect(first(shape.safeParse({ jurisdiction: 'x'.repeat(81) }))).toBe('The jurisdiction can be at most 80 characters');
    expect(first(shape.safeParse({ invoiceBankLine: 'x'.repeat(201) }))).toBe('The bank line can be at most 200 characters');
    expect(first(shape.safeParse({ pincode: 600001 }))).toBeTruthy(); // a number is not text
  });

  it('what a vendor changes itself is a fixed list: no GSTIN, PAN, state, bank, credit, status or notes', () => {
    expect(VENDOR_SELF_FIELDS).toEqual(['company', 'address', 'city', 'contactPerson', 'phone', 'email', 'pincode', 'phone2', 'cin', 'udyam', 'invoiceTerms', 'jurisdiction', 'invoiceBankLine']);
    expect(Object.keys(vendorSelfEdit.shape).sort()).toEqual([...VENDOR_SELF_FIELDS].sort());
    for (const never of ['name', 'gstin', 'pan', 'state', 'bank', 'creditLimit', 'creditDays', 'status', 'notes', 'openingBalance', 'warrantyMonths', 'brands', 'documents', 'active']) {
      expect(VENDOR_SELF_FIELDS, never).not.toContain(never);
    }
    // the schema only knows those keys: anything else would be dropped, and the route refuses it before that
    expect(vendorSelfEdit.parse({ company: ' Made Up Vendor Co ', address: '1 Mill Road\nErode', phone: '9000011111', email: 'Accounts@MadeUpVendor.example', gstin: 'x', bank: { holder: 'x' } }))
      .toEqual({ company: 'Made Up Vendor Co', address: '1 Mill Road\nErode', phone: '9000011111', email: 'accounts@madeupvendor.example' });
    expect(first(vendorSelfEdit.safeParse({ email: 'not-an-email' }))).toMatch(/valid email/i);
    expect(first(vendorSelfEdit.safeParse({ company: 'x'.repeat(141) }))).toBe('The company name can be at most 140 characters');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The vendor's own invoice details in the portal: GET and PATCH /portal/vendor/invoice-details
// ---------------------------------------------------------------------------------------------------------------------------------
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || '';
let seq = 0;

/** A partner login (an invited person who set a password), made by the company's administrator. */
async function partnerLogin(org, path, name) {
  seq += 1;
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}
/** A staff member with a role of exactly these permissions. */
async function staffWith(org, name, permissions) {
  seq += 1;
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: `${name} ${seq}`, scope: 'all', permissions }), 201);
  const email = `identity${seq}-${Date.now()}@example.com`;
  const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: made.user.id, auth: bearer(login.accessToken) };
}

describe('a vendor\'s own invoice details in its portal', () => {
  const URL_ = `${V}/portal/vendor/invoice-details`;
  const GSTIN_V = gstinOf('29', 'VNDOR1234K'); // a made-up vendor in another state
  const BANK_LINE = 'Made Up Bank, A/C 5566778899, IFSC MADE0001234';
  let org, vendorA, vendorB, admin, sales, accountant, tech, adminB, dist, editor, reader;

  beforeAll(async () => {
    const { setOrgPlan } = await import('./helpers.js');
    org = await newOrg('Invoice Details Buyer');
    await setOrgPlan(org, 'enterprise');
    vendorA = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme Traders', company: 'Acme Traders Pvt Ltd', phone: '9000011111', gstin: GSTIN_V, address: '5 Market Road\nBengaluru', city: 'Bengaluru', state: 'Karnataka', creditDays: 15, notes: 'staff only note' }), 201);
    vendorB = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Bravo Supplies', phone: '9000022222', address: '9 Hill Street', city: 'Mysuru' }), 201);
    admin = await partnerLogin(org, `vendor/${vendorA.id}`, 'Anil at Acme');
    adminB = await partnerLogin(org, `vendor/${vendorB.id}`, 'Bala at Bravo');
    const roles = ok(await api.get(`${V}/portal/team`).set(admin.auth)).roles;
    const hire = async (key, name) => {
      seq += 1;
      const made = ok(await api.post(`${V}/portal/team`).set(admin.auth).send({ name, email: `${key}.${seq}.${Date.now()}@example.com`, roleId: roles.find((r) => r.key === key).id }), 201);
      const token = new URL(made.devInviteLink).searchParams.get('token');
      return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
    };
    sales = { auth: await hire('sales', 'Sales at Acme') };
    accountant = { auth: await hire('accountant', 'Accounts at Acme') };
    tech = { auth: await hire('technician', 'Tech at Acme') };
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Made Up Distributors', phone: '9000033333' }), 201);
    const partner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: customer.id, kind: 'distributor' }), 201);
    dist = await partnerLogin(org, `network/${partner.id}`, 'Dina at the distributor');
    editor = await staffWith(org, 'Vendor editor', ['vendors.view', 'vendors.edit']);
    reader = await staffWith(org, 'Vendor reader', ['vendors.view']);
  });

  const saved = async () => Vendor.findById(vendorA.id).setOptions({ crossTenant: true }).lean();

  it('shows the vendor its own details, and which of them only the company changes', async () => {
    const d = ok(await api.get(URL_).set(admin.auth));
    expect(d).toMatchObject({
      canEdit: true, name: 'Acme Traders', company: 'Acme Traders Pvt Ltd', address: '5 Market Road\nBengaluru', city: 'Bengaluru', phone: '9000011111',
      gstin: GSTIN_V, pan: 'VNDOR1234K', state: 'Karnataka',
      pincode: '', phone2: '', cin: '', udyam: '', invoiceTerms: '', jurisdiction: '', invoiceBankLine: '',
    });
    // nothing of the company's own: notes, credit, opening balance, the bank, status
    expect(Object.keys(d).sort()).toEqual(['address', 'canEdit', 'cin', 'city', 'company', 'contactPerson', 'email', 'gstin', 'invoiceBankLine', 'invoiceTerms', 'jurisdiction', 'name', 'pan', 'phone', 'phone2', 'pincode', 'state', 'udyam']);
    expect(JSON.stringify(d)).not.toMatch(/staff only note|creditDays|openingBalance|accountEnc/);
  });

  it('the business administrator changes its own details and reads them back, as the company\'s staff see them too', async () => {
    const res = await api.patch(URL_).set(admin.auth).send({
      company: ' Acme Traders Private Limited ', address: '5 Market Road\nNear the bus stand\nBengaluru', pincode: '560001', phone2: '+91 80000 44444', email: 'Accounts@Acme.example',
      contactPerson: 'Anil Kumar', cin: 'u12345ka2010ptc123456', udyam: 'udyam-ka-03-0012345', invoiceTerms: 'E.& O.E.\n1. Goods once sold are not taken back.', jurisdiction: 'Bengaluru', invoiceBankLine: BANK_LINE,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      canEdit: true, company: 'Acme Traders Private Limited', address: '5 Market Road\nNear the bus stand\nBengaluru', pincode: '560001', phone2: '+91 80000 44444', email: 'accounts@acme.example',
      contactPerson: 'Anil Kumar', cin: 'U12345KA2010PTC123456', udyam: 'UDYAM-KA-03-0012345', invoiceTerms: 'E.& O.E.\n1. Goods once sold are not taken back.', jurisdiction: 'Bengaluru', invoiceBankLine: BANK_LINE,
      gstin: GSTIN_V, state: 'Karnataka', phone: '9000011111', city: 'Bengaluru',
    });
    // after a reload, and in the company's own vendor record
    expect(ok(await api.get(URL_).set(admin.auth))).toMatchObject({ pincode: '560001', cin: 'U12345KA2010PTC123456', invoiceBankLine: BANK_LINE });
    const staffView = ok(await api.get(`${V}/billing/vendors/${vendorA.id}`).set(org.auth));
    expect(staffView).toMatchObject({ company: 'Acme Traders Private Limited', pincode: '560001', phone2: '+91 80000 44444', udyam: 'UDYAM-KA-03-0012345', jurisdiction: 'Bengaluru', invoiceBankLine: BANK_LINE });
    // what the company keeps about the vendor is untouched
    expect(await saved()).toMatchObject({ name: 'Acme Traders', gstin: GSTIN_V, state: 'Karnataka', creditDays: 15, notes: 'staff only note' });
  });

  it('a detail left out stays, a detail sent empty is cleared, and saying what is already saved changes nothing', async () => {
    expect((await api.patch(URL_).set(admin.auth).send({ jurisdiction: 'Mysuru' })).status).toBe(200);
    expect(ok(await api.get(URL_).set(admin.auth))).toMatchObject({ jurisdiction: 'Mysuru', pincode: '560001', invoiceTerms: 'E.& O.E.\n1. Goods once sold are not taken back.' });
    const cleared = ok(await api.patch(URL_).set(admin.auth).send({ udyam: '', phone2: '   ', jurisdiction: 'Bengaluru' }));
    expect(cleared).toMatchObject({ udyam: '', phone2: '', jurisdiction: 'Bengaluru', cin: 'U12345KA2010PTC123456' });
    const row = await saved();
    expect(row.udyam).toBeUndefined();
    expect(row.phone2).toBeUndefined();
    const before = await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'portal.profile.update' });
    const again = await api.patch(URL_).set(admin.auth).send({ jurisdiction: 'Bengaluru', pincode: '560001' });
    expect(again.status).toBe(200);
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'portal.profile.update' })).toBe(before);
  });

  it('refuses a body that names a detail the vendor may not change (400), and saves nothing of it, not even the allowed part', async () => {
    const was = await saved();
    for (const key of ['gstin', 'pan', 'state', 'bank', 'creditLimit', 'creditDays', 'status', 'notes', 'openingBalance', 'name', 'active', 'documents', 'brands', 'warrantyMonths', 'vendorId', 'tenantId', '_id', 'foo']) {
      const res = await api.patch(URL_).set(admin.auth).send({ [key]: key === 'bank' ? { holder: 'Me', accountNo: '123456789012', ifsc: 'MADE0001234' } : 'x', address: 'Changed by a bad request' });
      expect(res.status, key).toBe(400);
      expect(res.body.error.code, key).toBe('BAD_REQUEST');
      expect(msg(res), key).toContain(key);
      expect(msg(res), key).toMatch(/cannot be changed here/);
    }
    const res = await api.patch(URL_).set(admin.auth).send({ gstin: gstinOf('33', PAN_A), bank: { holder: 'Me' } });
    expect(res.status).toBe(400);
    expect(msg(res)).toMatch(/gstin, bank/);
    const now = await saved();
    expect(now.address).toBe(was.address);
    expect(now.gstin).toBe(GSTIN_V);
    expect(now.bank?.holder).toBeUndefined();
    expect(now.creditDays).toBe(15);
    expect(String(now.updatedAt)).toBe(String(was.updatedAt));
    // a vendor id in the query is ignored: the vendor is the login's
    const viaQuery = await api.patch(`${URL_}?vendorId=${vendorB.id}`).set(admin.auth).send({ jurisdiction: 'Chennai' });
    expect(viaQuery.status).toBe(200);
    expect((await Vendor.findById(vendorB.id).setOptions({ crossTenant: true }).lean()).jurisdiction).toBeUndefined();
    expect((await saved()).jurisdiction).toBe('Chennai');
    expect((await api.patch(URL_).set(admin.auth).send({ jurisdiction: 'Bengaluru' })).status).toBe(200);
  });

  it('an empty body, no body, or a body that is not a list of details is 400, never a server error', async () => {
    expect((await api.patch(URL_).set(admin.auth).send({})).status).toBe(400);
    expect(msg(await api.patch(URL_).set(admin.auth).send({}))).toBe('Send at least one detail to change');
    expect((await api.patch(URL_).set(admin.auth)).status).toBe(400);
    expect((await api.patch(URL_).set(admin.auth).send([])).status).toBe(400);
    expect((await api.patch(URL_).set(admin.auth).send([{ address: 'x' }])).status).toBe(400);
    expect((await api.patch(URL_).set(admin.auth).send({ $set: { gstin: 'x' } })).status).toBe(400);
  });

  it('refuses a wrong detail with the words a person can act on', async () => {
    const wrong = [
      ['pincode', '12345', /6-digit PIN code/], ['phone2', 'call me', /valid phone number/], ['phone', 'abc', /valid phone number/], ['email', 'not-an-email', /valid email/i],
      ['cin', 'U123', /21-character CIN/], ['udyam', 'UDYAM-1', /Udyam number like UDYAM-/],
      ['invoiceTerms', 'x'.repeat(1001), /at most 1000 characters/], ['invoiceBankLine', 'x'.repeat(201), /at most 200 characters/], ['address', 'x'.repeat(501), /at most 500 characters/],
    ];
    for (const [key, value, words] of wrong) {
      const res = await api.patch(URL_).set(admin.auth).send({ [key]: value });
      expect(res.status, key).toBe(422);
      expect(fieldErrors(res)[key]?.[0], key).toMatch(words);
    }
    expect((await saved()).pincode).toBe('560001');
  });

  it('a sales, warehouse or accountant login reads the details but cannot change them; a technician reads neither; a login with only Team changes but cannot read', async () => {
    for (const who of [sales, accountant]) {
      const d = ok(await api.get(URL_).set(who.auth));
      expect(d).toMatchObject({ canEdit: false, pincode: '560001' });
      const res = await api.patch(URL_).set(who.auth).send({ pincode: '560002' });
      expect(res.status).toBe(403);
      expect(msg(res)).toMatch(/Team: create and change/);
    }
    expect((await api.get(URL_).set(tech.auth)).status).toBe(403);
    expect((await api.patch(URL_).set(tech.auth).send({ pincode: '560002' })).status).toBe(403);
    expect((await saved()).pincode).toBe('560001');
    // even an empty or a forbidden body is refused for permission first
    expect((await api.patch(URL_).set(sales.auth).send({ gstin: 'x' })).status).toBe(403);
  });

  it('one vendor cannot read or change another\'s, and only a vendor login uses it', async () => {
    expect(ok(await api.get(URL_).set(adminB.auth))).toMatchObject({ name: 'Bravo Supplies', address: '9 Hill Street', city: 'Mysuru', gstin: '', pan: '', state: '' });
    ok(await api.patch(URL_).set(adminB.auth).send({ pincode: '570001', jurisdiction: 'Mysuru' }));
    expect(ok(await api.get(URL_).set(adminB.auth))).toMatchObject({ pincode: '570001' });
    expect(ok(await api.get(URL_).set(admin.auth))).toMatchObject({ pincode: '560001', jurisdiction: 'Bengaluru' });
    // not a distributor's login, not the company's staff, not a stranger
    for (const who of [dist, org]) {
      expect((await api.get(URL_).set(who.auth)).status, 'GET').toBe(403);
      expect((await api.patch(URL_).set(who.auth).send({ pincode: '560003' })).status, 'PATCH').toBe(403);
    }
    expect((await api.get(URL_)).status).toBe(401);
    expect((await api.patch(URL_).send({ pincode: '560003' })).status).toBe(401);
    expect((await saved()).pincode).toBe('560001');
  });

  it('is written to the audit log with the names of what changed and none of the text, and the staff who edit vendors are told', async () => {
    const tenantId = org.user.tenantId;
    await AuditLog.deleteMany({ tenantId, action: 'portal.profile.update' });
    const { Notification } = await import('../src/models/index.js');
    await Notification.deleteMany({ tenantId, type: 'vendor.profile' });
    const secret = 'A/C 9988776655, IFSC MADE0009999';
    ok(await api.patch(URL_).set(admin.auth).send({ invoiceBankLine: `Made Up Bank, ${secret}`, city: 'Hosur' }));
    const rows = await AuditLog.find({ tenantId, action: 'portal.profile.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity: 'Vendor', userName: 'Anil at Acme', changes: { invoiceBankLine: 'changed', city: 'changed' } });
    expect(String(rows[0].entityId)).toBe(vendorA.id);
    expect(rows[0].summary).toBe("Anil at Acme changed the details printed on Acme Traders's invoices (city, bank line on invoices)");
    expect(JSON.stringify(rows[0])).not.toMatch(/9988776655|MADE0009999|Hosur/);
    // the Super Admin and the staff login that may edit vendors are told; the one that may only see vendors is not
    const told = await Notification.find({ tenantId, type: 'vendor.profile' }).lean();
    const who = told.map((n) => String(n.userId)).sort();
    expect(who).toContain(String(org.user.id));
    expect(who).toContain(String(editor.id));
    expect(who).not.toContain(String(reader.id));
    expect(told.every((n) => n.title === 'Acme Traders changed its bank line on invoices')).toBe(true);
    expect(told[0].body).toMatch(/Anil at Acme changed: city, bank line on invoices\./);
    expect(told[0].body).toMatch(/payments go to the bank account saved on the vendor/);
    expect(JSON.stringify(told)).not.toMatch(/9988776655|MADE0009999|Hosur/);
    expect(told[0].link).toBe(`/billing?tab=vendors&vendor=${vendorA.id}`);
    // a change that is not the bank line says which details, and nothing about the bank
    await Notification.deleteMany({ tenantId, type: 'vendor.profile' });
    ok(await api.patch(URL_).set(admin.auth).send({ pincode: '560004' }));
    const plain = await Notification.findOne({ tenantId, type: 'vendor.profile', userId: editor.id }).lean();
    expect(plain.title).toBe('Acme Traders changed its invoice details');
    expect(plain.body).toBe('Anil at Acme changed: PIN code.');
    ok(await api.patch(URL_).set(admin.auth).send({ pincode: '560001', city: 'Bengaluru' }));
  });

  it('the vendor\'s read-only profile stays read only, and the new details are not on it', async () => {
    expect((await api.patch(`${V}/portal/vendor/profile`).set(admin.auth).send({ pincode: '560009' })).status).toBe(404);
    const profile = ok(await api.get(`${V}/portal/vendor/profile`).set(admin.auth));
    expect(profile).not.toHaveProperty('invoiceBankLine');
    expect((await saved()).pincode).toBe('560001');
  });
});
