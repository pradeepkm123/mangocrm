import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nodemailer from 'nodemailer';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { factories } from '../src/modules/mail/transport.js';
import { readPdf } from './pdf-read.js';

useTestApp();

// Every way a quotation or proforma is printed or sent (its PDF, the data its browser view reads, the e-mail with its PDF): who may,
// which company's and which branch's, and what a partner login never gets. Made-up companies and customers.
const V1 = '/api/v1';
const bin = (res, cb) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); };
const pdfGet = (path, who, extra = {}) => api.get(V1 + path).set(who.auth).set(extra).buffer(true).parse(bin);
const texts = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s));
const item = { name: 'Camera', qty: 2, unitPrice: 1000, gstRate: 18 };
const DECLARATION = '<script>alert(1)</script> We declare all true.';

const original = { ...factories };
let sent = [];
beforeEach(() => {
  sent = [];
  factories.smtp = async () => {
    const t = nodemailer.createTransport({ jsonTransport: true });
    t.verify = async () => true;
    const real = t.sendMail.bind(t);
    t.sendMail = async (mail) => { const info = await real(mail); sent.push(JSON.parse(info.message)); return { ...info, response: '250 OK', accepted: [].concat(mail.to) }; };
    return t;
  };
});
afterEach(() => Object.assign(factories, original));
const mailbox = (email) => ({ email, fromName: 'Desk', password: 'app-pass-123', smtp: { host: 'smtp.example.com', port: 465, security: 'ssl' } });

describe('printing a quotation or a proforma: who, which company, which branch', () => {
  it('prints the price sheet for the roles that may see billing, refuses the others and another company, and keeps a branch to its own', async () => {
    const org = await newOrg('SheetRoutes');
    const other = await newOrg('SheetOther');
    await setOrgPlan(org, 'enterprise');
    const A = { get: (p) => api.get(V1 + p).set(org.auth), patch: (p, b) => api.patch(V1 + p).set(org.auth).send(b), put: (p, b) => api.put(V1 + p).set(org.auth).send(b), post: (p, b, h = {}) => api.post(V1 + p).set(org.auth).set(h).send(b) };
    expect((await A.patch('/settings/organization', { legalName: 'Acme Traders Pvt Ltd', address: '1 Main Road\nChennai - 600001', state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5' })).status).toBe(200);
    expect((await A.put('/billing/settings', { template: 'gst', jurisdiction: 'Chennai', declaration: DECLARATION })).status).toBe(200);
    const cust = (await A.post('/customers', { name: 'Harbour Lights', phone: '9000012345', gstin: '33ABCDE1234F1Z5', state: 'Tamil Nadu', address: '4 Beach Road' })).body.data;
    const bare = (await A.post('/customers', { name: 'Walk In' })).body.data;
    const north = (await A.post('/branches', { name: 'North' })).body.data.id;
    const south = (await A.post('/branches', { name: 'South' })).body.data.id;
    const doc = async (type, customerId, extra = {}, headers = {}) => (await A.post('/billing/docs', { type, customerId, items: [item], ...extra }, headers)).body.data;
    const quote = await doc('quotation', cust.id, { validUntil: '2027-02-01' });
    const proforma = await doc('proforma', bare.id);
    const invoice = await doc('invoice', cust.id);
    const quoteNorth = await doc('quotation', cust.id, {}, { 'X-Branch': north });
    const proformaSouth = await doc('proforma', cust.id, {}, { 'X-Branch': south });

    // the Super Admin: each is its own paper, the typed declaration as typed
    const q = await pdfGet(`/billing/docs/${quote.id}/pdf`, org);
    expect(q.status).toBe(200);
    expect(q.headers['content-type']).toMatch(/application\/pdf/);
    expect(q.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(texts(q.body)).toEqual(expect.arrayContaining(['QUOTATION', 'VALID UNTIL', '01/02/2027', DECLARATION, 'SUBJECT TO CHENNAI JURISDICTION']));
    const p = await pdfGet(`/billing/docs/${proforma.id}/pdf?download=1`, org);
    expect(p.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(texts(p.body)).toContain('PROFORMA INVOICE');
    expect(texts(p.body).some((t) => t.startsWith('GSTIN :'))).toBe(false); // this customer has none
    expect(texts((await pdfGet(`/billing/docs/${invoice.id}/pdf`, org)).body)).not.toContain('PROFORMA INVOICE');
    for (const template of ['classic', 'modern', 'thermal', 'gst']) expect((await pdfGet(`/billing/docs/${quote.id}/pdf?template=${template}`, org)).status, template).toBe(200);
    expect((await pdfGet(`/billing/docs/${quote.id}/pdf?template=fancy`, org)).status).toBe(422);
    const data = await A.get(`/billing/docs/${quote.id}/print-data`);
    expect(data.body.data).toMatchObject({ declaration: DECLARATION, jurisdiction: 'Chennai' });

    // unknown ids and another company's
    for (const id of ['abc', '0123456789abcdef01234567']) for (const path of [`/billing/docs/${id}/pdf`, `/billing/docs/${id}/print-data`]) expect((await api.get(V1 + path).set(org.auth)).status, path).toBe(404);
    for (const path of [`/billing/docs/${quote.id}/pdf`, `/billing/docs/${quote.id}/print-data`, `/mail/drafts/billing/${quote.id}`]) expect((await api.get(V1 + path).set(other.auth)).status, path).toBe(404);

    // roles: whoever may open the document may print it (the same three answers), the others are refused; nobody but the Super Admin may change the settings
    const may = { finance: 200, sales_executive: 200, staff: 403, hr: 403, technician: 403 };
    for (const [key, status] of Object.entries(may)) {
      const who = await addMember(org, key);
      expect((await pdfGet(`/billing/docs/${quote.id}/pdf`, who)).status, `${key} pdf`).toBe(status);
      expect((await api.get(`${V1}/billing/docs/${quote.id}/print-data`).set(who.auth)).status, `${key} print-data`).toBe(status);
      expect((await api.get(`${V1}/billing/docs/${quote.id}`).set(who.auth)).status, `${key} document`).toBe(status);
      expect((await api.patch(`${V1}/settings/organization`).set(who.auth).send({ phone: '' })).status, `${key} company`).toBe(403);
      expect((await api.put(`${V1}/billing/settings`).set(who.auth).send({ declaration: 'changed' })).status, `${key} billing settings`).toBe(403);
    }
    expect((await A.get('/billing/settings')).body.data.declaration).toBe(DECLARATION);

    // someone held to a branch gets the papers of that branch and the shared ones, and a 404 for another branch's, on every route
    const heldNorth = await addMember(org, 'branch_admin', { branchId: north });
    const heldSouth = await addMember(org, 'sales_admin', { branchId: south });
    const answers = async (who, d) => [(await pdfGet(`/billing/docs/${d.id}/pdf`, who)).status, (await api.get(`${V1}/billing/docs/${d.id}/print-data`).set(who.auth)).status, (await api.get(`${V1}/mail/drafts/billing/${d.id}`).set(who.auth)).status];
    expect(await answers(heldNorth, quote)).toEqual([200, 200, 200]); // shared by every branch
    expect(await answers(heldNorth, quoteNorth)).toEqual([200, 200, 200]);
    expect(await answers(heldNorth, proformaSouth)).toEqual([404, 404, 404]);
    expect(await answers(heldSouth, quoteNorth)).toEqual([404, 404, 404]);
    expect(await answers(heldSouth, proformaSouth)).toEqual([200, 200, 200]);
    // the Super Admin viewing one branch still opens another branch's document by its id
    expect((await pdfGet(`/billing/docs/${proformaSouth.id}/pdf`, org, { 'X-Branch': north })).status).toBe(200);
  }, 120000);

  it('e-mails the price sheet as the attachment, and keeps another branch\'s document out of a held user\'s mail', async () => {
    const org = await newOrg('SheetMail');
    await setOrgPlan(org, 'enterprise');
    const A = { put: (p, b) => api.put(V1 + p).set(org.auth).send(b), post: (p, b, h = {}) => api.post(V1 + p).set(org.auth).set(h).send(b), get: (p) => api.get(V1 + p).set(org.auth) };
    const north = (await A.post('/branches', { name: 'North' })).body.data.id;
    const south = (await A.post('/branches', { name: 'South' })).body.data.id;
    const cust = (await A.post('/customers', { name: 'Buyer', phone: '9000022222', email: 'buyer@example.com' })).body.data;
    const quote = (await A.post('/billing/docs', { type: 'quotation', customerId: cust.id, items: [item] })).body.data;
    const proforma = (await A.post('/billing/docs', { type: 'proforma', customerId: cust.id, items: [item] })).body.data;
    const quoteNorth = (await A.post('/billing/docs', { type: 'quotation', customerId: cust.id, items: [item] }, { 'X-Branch': north })).body.data;
    const proformaSouth = (await A.post('/billing/docs', { type: 'proforma', customerId: cust.id, items: [item] }, { 'X-Branch': south })).body.data;
    expect((await A.put('/mail/me', mailbox(org.email))).status).toBe(200);
    for (const d of [quote, proforma]) {
      const draft = (await A.get(`/mail/drafts/billing/${d.id}`)).body.data;
      const res = await A.post('/mail/send', { to: ['buyer@example.com'], subject: draft.subject, text: draft.text, related: draft.related, attachPdf: true });
      expect(res.status, d.type).toBe(201);
      const attached = Buffer.from(sent.at(-1).attachments[0].content, 'base64');
      expect(attached.subarray(0, 5).toString()).toBe('%PDF-');
      expect(texts(attached)).toEqual(expect.arrayContaining([d.type === 'quotation' ? 'QUOTATION' : 'PROFORMA INVOICE', 'Authorised Signatory']));
    }
    const heldNorth = await addMember(org, 'branch_admin', { branchId: north });
    expect((await api.put(`${V1}/mail/me`).set(heldNorth.auth).send(mailbox(heldNorth.email))).status).toBe(200);
    const body = (d) => ({ to: ['x@y.co'], subject: 's', text: 't', related: { kind: 'billing', id: d.id }, attachPdf: true });
    sent = [];
    expect((await api.post(`${V1}/mail/send`).set(heldNorth.auth).send(body(proformaSouth))).status).toBe(404);
    expect(sent).toHaveLength(0);
    expect((await api.post(`${V1}/mail/send`).set(heldNorth.auth).send(body(quoteNorth))).status).toBe(201);
    expect(sent).toHaveLength(1);
  }, 120000);

  it('gives a partner login neither the staff routes nor the portal\'s bills for a quotation or a proforma', async () => {
    const org = await newOrg('SheetPartner');
    await setOrgPlan(org, 'enterprise');
    const A = { post: (p, b) => api.post(V1 + p).set(org.auth).send(b) };
    const cd = (await A.post('/customers', { name: 'Dist Customer', phone: '9000011111' })).body.data;
    const dist = (await A.post('/partners/network', { customerId: cd.id, kind: 'distributor' })).body.data;
    const quote = (await A.post('/billing/docs', { type: 'quotation', customerId: cd.id, items: [item] })).body.data;
    const proforma = (await A.post('/billing/docs', { type: 'proforma', customerId: cd.id, items: [item] })).body.data;
    const invoice = (await A.post('/billing/docs', { type: 'invoice', customerId: cd.id, items: [item] })).body.data;
    const add = await A.post(`/partners/network/${dist.id}/logins`, { name: 'Person at Dist', email: `dist.${Date.now()}@example.com` });
    expect(add.status).toBe(201);
    const acc = await api.post(`${V1}/auth/accept-invite`).send({ token: new URL(add.body.data.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' });
    const partner = { auth: { Authorization: `Bearer ${acc.body.data.accessToken}` } };
    const status = async (path) => (await api.get(V1 + path).set(partner.auth)).status;
    for (const d of [quote, proforma, invoice]) {
      for (const path of [`/billing/docs/${d.id}/pdf`, `/billing/docs/${d.id}/print-data`, `/billing/docs/${d.id}`, `/mail/drafts/billing/${d.id}`]) expect(await status(path), path).toBe(403);
    }
    for (const d of [quote, proforma]) for (const path of [`/portal/trade/bills/${d.id}/pdf`, `/portal/trade/bills/${d.id}/invoice`]) expect(await status(path), path).toBe(404);
    // what the portal is for still works
    expect(await status(`/portal/trade/bills/${invoice.id}/pdf`)).toBe(200);
    expect((await api.patch(`${V1}/settings/organization`).set(partner.auth).send({ phone: '' })).status).toBe(403);
    expect((await api.put(`${V1}/billing/settings`).set(partner.auth).send({ declaration: 'x' })).status).toBe(403);
  }, 120000);
});
