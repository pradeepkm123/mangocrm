import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { factories } from '../src/modules/mail/transport.js';

useTestApp();

const original = { ...factories };
let sent = [];
let smtpOpts = [];
let mailboxes = {};

/** In-memory IMAP server stand-in with the subset of the ImapFlow API the service uses. */
class FakeImap {
  constructor(opts) { this.opts = opts; }
  get store() { return (mailboxes[this.opts.auth.user] ||= { INBOX: [], Sent: [] }); }
  async connect() {
    if (this.opts.auth.pass !== 'app-pass-123') throw Object.assign(new Error('Command failed'), { authenticationFailed: true, responseText: 'Invalid credentials (Failure)' });
  }
  async logout() {}
  async list() { return [{ path: 'INBOX', name: 'INBOX' }, { path: 'Sent', name: 'Sent', specialUse: '\\Sent' }]; }
  async mailboxOpen(path) { this.path = path; return { path, exists: this.store[path].length }; }
  async *fetch(range) {
    const [s, e] = range.split(':').map(Number);
    for (let i = s; i <= e; i++) {
      const m = this.store[this.path][i - 1];
      yield { uid: m.uid, envelope: { subject: m.subject, date: new Date(), from: [{ name: m.fromName, address: m.from }], to: [{ address: this.opts.auth.user }] }, flags: new Set(m.flags), size: m.raw.length, bodyStructure: { childNodes: m.att ? [{ disposition: 'attachment' }] : [] } };
    }
  }
  async fetchOne(uid) {
    const m = this.store[this.path].find((x) => String(x.uid) === String(uid));
    return m ? { uid: m.uid, size: m.raw.length, flags: new Set(m.flags), source: Buffer.from(m.raw) } : false;
  }
  async messageFlagsAdd(uid, flags) { const m = this.store[this.path].find((x) => String(x.uid) === String(uid)); m.flags = [...new Set([...m.flags, ...flags])]; }
  async messageFlagsRemove(uid, flags) { const m = this.store[this.path].find((x) => String(x.uid) === String(uid)); m.flags = m.flags.filter((f) => !flags.includes(f)); }
  async append(path, raw, flags) { this.store[path].push({ uid: this.store[path].length + 1, raw: raw.toString(), flags, subject: 'copy' }); }
}

beforeEach(() => {
  sent = [];
  smtpOpts = [];
  mailboxes = {};
  factories.smtp = async (opts) => {
    smtpOpts.push(opts);
    const t = nodemailer.createTransport({ jsonTransport: true });
    t.verify = async () => {
      if (opts.auth.pass !== 'app-pass-123' && opts.auth.pass !== 'relay-pass') throw Object.assign(new Error('Invalid login: 535 5.7.8 Authentication failed'), { response: '535 5.7.8 Authentication failed' });
      return true;
    };
    const real = t.sendMail.bind(t);
    t.sendMail = async (mail) => {
      if (String(mail.to).includes('bounce@')) throw Object.assign(new Error('Message rejected'), { response: '550 5.1.1 Recipient address rejected' });
      const info = await real(mail);
      sent.push(JSON.parse(info.message));
      return { ...info, response: '250 2.0.0 OK queued', accepted: [].concat(mail.to) };
    };
    return t;
  };
  factories.imap = async (opts) => new FakeImap(opts);
});
afterEach(() => Object.assign(factories, original));

const mailbox = (email, extra = {}) => ({
  email, fromName: 'Priya R', password: 'app-pass-123', signature: 'Priya, Demo Services',
  smtp: { host: 'smtp.example.com', port: 465, security: 'ssl' }, imap: { host: 'imap.example.com', port: 993, security: 'ssl' }, ...extra,
});

async function rawMail({ from = 'ravi@customer.in', subject = 'Quotation please', text = 'Please send the quote.', attach = false }) {
  return (await new MailComposer({ from: `Ravi <${from}>`, to: 'me@example.com', subject, text, ...(attach ? { attachments: [{ filename: 'site.txt', content: 'site plan v1' }] } : {}) }).compile().build()).toString();
}

describe('mail', () => {
  it('explains when nothing is connected and never pretends to send', async () => {
    const org = await newOrg('MailNC');
    const me = await api.get('/api/v1/mail/me').set(org.auth);
    expect(me.body.data).toMatchObject({ connected: false, canSend: false, via: null });
    const send = await api.post('/api/v1/mail/send').set(org.auth).send({ to: ['a@b.co'], subject: 'Hi', text: 'Hello' });
    expect(send.status).toBe(409);
    expect(send.body.error.code).toBe('MAIL_NOT_CONFIGURED');
    expect((await api.get('/api/v1/mail/inbox').set(org.auth)).status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  it('connects a mailbox with a real SMTP verify and IMAP login, storing the password encrypted', async () => {
    const org = await newOrg('MailConn');
    const bad = await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email, { password: 'wrong' }));
    expect(bad.status).toBe(200);
    expect(bad.body.data.test.smtp.ok).toBe(false);
    expect(bad.body.data.test.smtp.error).toContain('535');
    expect(bad.body.data.test.imap).toMatchObject({ ok: false });
    expect(bad.body.data.test.imap.error).toContain('Invalid credentials');
    const r = await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email));
    expect(r.body.data).toMatchObject({ connected: true, via: 'own', canReadInbox: true, test: { smtp: { ok: true }, imap: { ok: true } } });
    expect(JSON.stringify(r.body)).not.toContain('app-pass-123');
    expect(smtpOpts.at(-1)).toMatchObject({ host: 'smtp.example.com', port: 465, secure: true, auth: { user: org.email } });
    const { Setting } = await import('../src/models/index.js');
    const raw = await Setting.findOne({ tenantId: org.user.tenantId, key: 'mail.account', userId: org.user.id }).select('+secret').lean();
    expect(raw.secret).toBeTruthy();
    expect(raw.secret).not.toContain('app-pass-123');
    // Re-saving without the password keeps it.
    const again = await api.put('/api/v1/mail/me').set(org.auth).send({ ...mailbox(org.email), password: '' });
    expect(again.body.data.test.smtp.ok).toBe(true);
    expect((await api.delete('/api/v1/mail/me').set(org.auth)).body.data.connected).toBe(false);
  });

  it('refuses mail servers on private networks', async () => {
    const org = await newOrg('MailSsrf');
    Object.assign(factories, original);
    const r = await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email, { smtp: { host: '127.0.0.1', port: 25, security: 'none' }, imap: { host: '10.0.0.5', port: 143, security: 'none' } }));
    expect(r.body.data.test.smtp).toMatchObject({ ok: false });
    expect(r.body.data.test.smtp.error).toContain('private network');
    expect(r.body.data.test.imap.error).toContain('private network');
  });

  it('sends with attachments through the user’s SMTP and logs the server response; failures are logged too', async () => {
    const org = await newOrg('MailSend');
    await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email));
    const up = await api.post('/api/v1/files').set(org.auth).field('purpose', 'mail.attachment').attach('file', Buffer.from('%PDF-1.4 quote'), { filename: 'quote.pdf', contentType: 'application/pdf' });
    const r = await api.post('/api/v1/mail/send').set(org.auth).send({ to: ['ravi@customer.in'], cc: ['boss@customer.in'], subject: 'Your quotation', text: 'Please find the quote attached.', fileIds: [up.body.data.id] });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'sent', via: 'own', response: '250 2.0.0 OK queued', to: ['ravi@customer.in'] });
    expect(sent[0].from).toEqual({ address: org.email, name: 'Priya R' });
    expect(sent[0].text).toContain('-- \nPriya, Demo Services');
    expect(sent[0].attachments[0]).toMatchObject({ filename: 'quote.pdf', contentType: 'application/pdf' });

    const fail = await api.post('/api/v1/mail/send').set(org.auth).send({ to: ['bounce@customer.in'], subject: 'X', text: 'Y' });
    expect(fail.status).toBe(502);
    expect(fail.body.error.code).toBe('MAIL_SEND_FAILED');
    expect(fail.body.error.message).toContain('550 5.1.1');
    const log = await api.get('/api/v1/mail/log').set(org.auth);
    expect(log.body.data.map((l) => l.status)).toEqual(['failed', 'sent']);

    // Someone else's file cannot be attached.
    const other = await addMember(org, 'sales_executive');
    await api.put('/api/v1/mail/me').set(other.auth).send(mailbox(other.email));
    expect((await api.post('/api/v1/mail/send').set(other.auth).send({ to: ['a@b.co'], subject: 'S', text: 'T', fileIds: [up.body.data.id] })).status).toBe(400);
    // The log is personal; mail.manage can see everyone's.
    expect((await api.get('/api/v1/mail/log?all=1').set(other.auth)).body.data).toHaveLength(0);
    expect((await api.get('/api/v1/mail/log?all=1').set(org.auth)).body.data).toHaveLength(2);
  });

  it('reads the inbox over IMAP: paging, open (parsed, marked seen), attachments, unread toggle', async () => {
    const org = await newOrg('MailRead');
    await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email));
    const box = (mailboxes[org.email] ||= { INBOX: [], Sent: [] });
    for (let i = 1; i <= 7; i++) box.INBOX.push({ uid: 100 + i, subject: `Mail ${i}`, from: 'ravi@customer.in', fromName: 'Ravi', flags: [], raw: await rawMail({ subject: `Mail ${i}`, attach: i === 7 }), att: i === 7 });
    const lead = await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Ravi', email: 'ravi@customer.in' });
    const p1 = await api.get('/api/v1/mail/inbox?limit=5').set(org.auth);
    expect(p1.status).toBe(200);
    expect(p1.body.meta).toMatchObject({ total: 7, pages: 2, page: 1 });
    expect(p1.body.data.map((m) => m.uid)).toEqual([107, 106, 105, 104, 103]);
    expect(p1.body.data[0]).toMatchObject({ seen: false, hasAttachments: true, from: { address: 'ravi@customer.in' } });
    const p2 = await api.get('/api/v1/mail/inbox?limit=5&page=2').set(org.auth);
    expect(p2.body.data.map((m) => m.uid)).toEqual([102, 101]);

    const open = await api.get('/api/v1/mail/messages/107').set(org.auth);
    expect(open.status).toBe(200);
    expect(open.body.data).toMatchObject({ subject: 'Mail 7', text: expect.stringContaining('Please send the quote.'), attachments: [{ index: 0, filename: 'site.txt' }] });
    expect(open.body.data.lead.id).toBe(lead.body.data.id);
    expect(box.INBOX.find((m) => m.uid === 107).flags).toContain('\\Seen');
    const att = await api.get('/api/v1/mail/messages/107/attachments/0').set(org.auth);
    expect(att.status).toBe(200);
    expect(att.headers['content-disposition']).toContain('site.txt');
    expect(att.text || att.body.toString()).toBe('site plan v1');
    await api.post('/api/v1/mail/messages/107/seen').set(org.auth).send({ seen: false });
    expect(box.INBOX.find((m) => m.uid === 107).flags).not.toContain('\\Seen');
    expect((await api.get('/api/v1/mail/messages/999').set(org.auth)).status).toBe(404);
    expect((await api.get('/api/v1/mail/inbox?folder=sent').set(org.auth)).body.meta.total).toBe(0);
  });

  it('says in plain words when the mail server\u2019s certificate cannot be verified (antivirus that scans mail), not "could not sign in"', async () => {
    const org = await newOrg('MailCert');
    await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email));
    const certError = () => Object.assign(new Error('unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
    factories.imap = async () => ({ connect: async () => { throw certError(); }, logout: async () => {}, close: () => {} });
    const r = await api.get('/api/v1/mail/inbox').set(org.auth);
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('IMAP_ERROR');
    expect(r.body.error.message).toContain('security certificate could not be verified');
    expect(r.body.error.message).toContain('antivirus');
    expect(r.body.error.message).not.toContain('Could not sign in');
    expect(r.body.error.message).not.toContain('--use-system-ca');
    // the same wording when the connection test of the settings page meets it
    factories.smtp = async () => ({ verify: async () => { throw certError(); }, sendMail: async () => { throw certError(); } });
    const test = await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email));
    expect(test.body.data.test.smtp.ok).toBe(false);
    expect(test.body.data.test.smtp.error).toContain('security certificate could not be verified');
    // a real wrong password still says so
    Object.assign(factories, original);
    factories.smtp = async () => { const tr = nodemailer.createTransport({ jsonTransport: true }); tr.verify = async () => { throw Object.assign(new Error('Invalid login: 535 5.7.8 Authentication failed'), { response: '535 5.7.8 Authentication failed' }); }; return tr; };
    const bad = await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email, { password: 'nope' }));
    expect(bad.body.data.test.smtp.error).toContain('did not accept the username or password');
  });

  it('uses the organisation relay for users without a mailbox; only mail.manage can set it up', async () => {
    const org = await newOrg('MailRelay');
    const sales = await addMember(org, 'sales_executive');
    const relay = { enabled: true, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay-user', password: 'relay-pass', fromEmail: 'crm@demo.example', fromName: 'Demo Services' };
    expect((await api.put('/api/v1/mail/relay').set(sales.auth).send(relay)).status).toBe(403);
    const r = await api.put('/api/v1/mail/relay').set(org.auth).send(relay);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ hasPassword: true, test: { smtp: { ok: true } } });
    expect(JSON.stringify(r.body)).not.toContain('relay-pass');
    expect((await api.get('/api/v1/mail/me').set(sales.auth)).body.data).toMatchObject({ connected: false, canSend: true, via: 'relay' });
    const s = await api.post('/api/v1/mail/send').set(sales.auth).send({ to: ['ravi@customer.in'], subject: 'Hello', text: 'From the CRM' });
    expect(s.status).toBe(201);
    expect(s.body.data.via).toBe('relay');
    expect(sent[0].from.address).toBe('crm@demo.example');
    expect(sent[0].replyTo).toEqual([{ address: sales.email, name: '' }]);
    expect(smtpOpts.at(-1)).toMatchObject({ requireTLS: true, secure: false, auth: { user: 'relay-user' } });
    // The relay never reads anyone's inbox.
    expect((await api.get('/api/v1/mail/inbox').set(sales.auth)).status).toBe(409);
  });

  it('enforces permissions and keeps mailboxes and logs per tenant', async () => {
    const a = await newOrg('MailIsoA');
    const b = await newOrg('MailIsoB');
    const staff = await addMember(a, 'staff');
    expect((await api.get('/api/v1/mail/me').set(staff.auth)).status).toBe(403);
    expect((await api.post('/api/v1/mail/send').set(staff.auth).send({ to: ['x@y.co'], subject: 's', text: 't' })).status).toBe(403);
    await api.put('/api/v1/mail/me').set(a.auth).send(mailbox(a.email));
    await api.post('/api/v1/mail/send').set(a.auth).send({ to: ['x@y.co'], subject: 's', text: 't' });
    expect((await api.get('/api/v1/mail/me').set(b.auth)).body.data.connected).toBe(false);
    expect((await api.get('/api/v1/mail/log?all=1').set(b.auth)).body.data).toHaveLength(0);
    expect((await api.post('/api/v1/mail/send').set(b.auth).send({ to: ['x@y.co'], subject: 's', text: 't' })).status).toBe(409);
  });

  it('emails a quotation or invoice with its PDF, records it on the document, and refuses clearly without a mailbox', async () => {
    const org = await newOrg('MailDoc');
    const other = await newOrg('MailDocOther');
    const cust = (await api.post('/api/v1/customers').set(org.auth).send({ name: 'Ravi Kumar', email: 'ravi@customer.in', phone: '9876588888' })).body.data;
    const inv = (await api.post('/api/v1/billing/docs').set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'Dome camera', qty: 2, unitPrice: 1000, gstRate: 18 }] })).body.data;

    const pdf = `${inv.number.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`;
    const draft = (await api.get(`/api/v1/mail/drafts/billing/${inv.id}`).set(org.auth)).body.data;
    expect(draft).toMatchObject({ to: ['ravi@customer.in'], subject: expect.stringMatching(new RegExp(`^Invoice ${inv.number} from MailDoc [0-9]+$`)), attachment: { filename: pdf, contentType: 'application/pdf' }, related: { kind: 'billing', id: inv.id } });
    expect(draft.text).toContain(`invoice ${inv.number} dated`);
    expect(draft.text).toContain('Total: ₹2,360.00');
    expect(draft.text).toContain('Amount due: ₹2,360.00');

    // Nothing connected: refused with a clear reason, nothing logged or sent.
    const body = { to: draft.to, subject: draft.subject, text: draft.text, related: draft.related, attachPdf: true };
    const refused = await api.post('/api/v1/mail/send').set(org.auth).send(body);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: 'MAIL_NOT_CONFIGURED', message: expect.stringContaining('No mailbox is connected') });
    expect(sent).toHaveLength(0);
    expect((await api.get(`/api/v1/mail/related/billing/${inv.id}`).set(org.auth)).body.data).toEqual([]);

    await api.put('/api/v1/mail/me').set(org.auth).send(mailbox(org.email));
    const ok = await api.post('/api/v1/mail/send').set(org.auth).send(body);
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ status: 'sent', related: { kind: 'billing', id: inv.id }, attachmentNames: [pdf] });
    expect(sent[0].attachments).toHaveLength(1);
    expect(sent[0].attachments[0]).toMatchObject({ filename: pdf, contentType: 'application/pdf' });
    expect(Buffer.from(sent[0].attachments[0].content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    const history = (await api.get(`/api/v1/mail/related/billing/${inv.id}`).set(org.auth)).body.data;
    expect(history).toEqual([expect.objectContaining({ to: ['ravi@customer.in'], userName: org.user.name, sentAt: expect.any(String) })]);
    // The document's trail shows it too.
    const { AuditLog } = await import('../src/models/index.js');
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, entityId: inv.id, action: 'billing.email' })).toBe(1);

    // A PDF only comes from a billing document; records of another organisation are not found.
    const lead = (await api.post('/api/v1/leads').set(org.auth).send({ firstName: 'Ravi', email: 'ravi@customer.in' })).body.data;
    expect((await api.post('/api/v1/mail/send').set(org.auth).send({ ...body, related: { kind: 'lead', id: lead.id } })).status).toBe(400);
    const lead2 = await api.post('/api/v1/mail/send').set(org.auth).send({ to: ['ravi@customer.in'], subject: 'Hello', text: 'Hi', related: { kind: 'lead', id: lead.id } });
    expect(lead2.body.data.related).toEqual({ kind: 'lead', id: lead.id });
    await api.put('/api/v1/mail/me').set(other.auth).send(mailbox(other.email));
    expect((await api.post('/api/v1/mail/send').set(other.auth).send(body)).status).toBe(404);
    expect((await api.get(`/api/v1/mail/drafts/billing/${inv.id}`).set(other.auth)).status).toBe(404);
    expect((await api.get(`/api/v1/mail/related/billing/${inv.id}`).set(other.auth)).status).toBe(404);
    expect(sent).toHaveLength(2);
  });
});
