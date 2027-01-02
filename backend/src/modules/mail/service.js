import MailComposer from 'nodemailer/lib/mail-composer';
import { simpleParser } from 'mailparser';
import { User, Lead, Customer, Service, BillingDoc, Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, hasFeature } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { getSetting, setSetting, getSecret, setSecret } from '../../services/settings.service.js';
import { assertFiles, linkFiles, readFileBuffer } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToUser, emitToPerm } from '../../realtime/socket.js';
import { Setting } from '../../models/index.js';
import { renderPdf } from '../billing-plus/pdf.js';
import { MailLog } from './model.js';
import { factories, smtpOptions, imapOptions } from './transport.js';
import { openableIds } from '../../services/openable.js';

/**
 * Mail: every user connects their own mailbox (SMTP to send, IMAP to read). The password is stored
 * encrypted per user. An organisation relay (mail.manage) is the fallback for users without their
 * own mailbox. Nothing is reported as sent unless the SMTP server accepted it.
 */
export const ACCOUNT = 'mail.account';
export const RELAY = 'mail.relay';
const MAX_ATTACH_BYTES = 20 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const me = (ctx) => ({ userId: ctx.userId });

const notConfigured = () => new ApiError(409, 'MAIL_NOT_CONFIGURED', 'No mailbox is connected. Connect your email in Mail → Settings, or ask an administrator to set up the organisation mail relay.');
/**
 * A mail server whose security certificate this computer cannot verify. On a Windows PC this is almost always antivirus or a
 * firewall that scans secure mail connections and hands out its own certificate (Avast Mail Shield, for example): nothing
 * is wrong with the mailbox or its password. The raw text ("unable to verify the first certificate; try --use-system-ca")
 * means nothing to the person reading it.
 */
const CERT_CODES = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_UNTRUSTED', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID']);
export const isCertError = (e) => CERT_CODES.has(e?.code) || CERT_CODES.has(e?.cause?.code)
  || /unable to verify the first certificate|unable to get (local )?issuer certificate|self[- ]signed certificate|certificate has expired|does not match certificate/i.test(String(e?.message || ''));
const CERT_TEXT = 'The mail server\u2019s security certificate could not be verified, so nothing was read or sent. Your mailbox and password may be fine. This usually means antivirus or a firewall on the computer that runs MangoFlo is scanning secure mail connections (Avast Mail Shield, for example): turn off its SSL/TLS scanning for this mail server, or run MangoFlo on a server without it, then try again.';
const mailError = (e) => (isCertError(e)
  ? CERT_TEXT
  : e?.authenticationFailed || /auth|535|534|login/i.test(e?.response || e?.responseText || e?.message || '')
    ? `The server did not accept the username or password: ${e.responseText || e.response || e.message}`
    : e?.responseText || e?.response || e?.message || 'Connection failed');

async function loadAccount(ctx) {
  const acc = await getSetting(ctx, ACCOUNT, {}, me(ctx));
  const secret = acc.email ? await getSecret(ctx, ACCOUNT, me(ctx)) : null;
  return acc.email && acc.smtp?.host && secret?.password ? { ...acc, password: secret.password } : null;
}

async function loadRelay(ctx) {
  const r = await getSetting(ctx, RELAY, {});
  if (!r.enabled || !r.host) return null;
  const secret = await getSecret(ctx, RELAY);
  return secret?.password ? { ...r, password: secret.password } : null;
}

const publicAccount = (a) => a && ({
  email: a.email, fromName: a.fromName, username: a.username, smtp: a.smtp, imap: a.imap || null,
  signature: a.signature, saveToSent: Boolean(a.saveToSent), connectedAt: a.connectedAt, lastTest: a.lastTest || null,
});

/** What the Mail page needs to know about the current user. */
export async function status(ctx) {
  const [acc, stored, relay] = await Promise.all([loadAccount(ctx), getSetting(ctx, ACCOUNT, {}, me(ctx)), loadRelay(ctx)]);
  return {
    connected: Boolean(acc),
    account: publicAccount(acc || (stored.email ? stored : null)),
    hasPassword: Boolean(acc),
    relay: { available: Boolean(relay), fromEmail: relay?.fromEmail || null },
    canSend: Boolean(acc || relay),
    via: acc ? 'own' : relay ? 'relay' : null,
    canReadInbox: Boolean(acc?.imap?.host),
  };
}

async function verifySmtp(server, auth) {
  try {
    const t = await factories.smtp(smtpOptions(server, auth));
    const ok = await t.verify();
    t.close?.();
    return ok === false ? { ok: false, error: 'This transport cannot be verified' } : { ok: true };
  } catch (e) {
    return { ok: false, error: mailError(e) };
  }
}

async function verifyImap(server, auth) {
  let client;
  try {
    client = await factories.imap(imapOptions(server, auth));
    await client.connect();
    await client.logout();
    return { ok: true };
  } catch (e) {
    try { await client?.logout(); } catch { /* already closed */ }
    return { ok: false, error: mailError(e) };
  }
}

/** Real SMTP verify (EHLO + AUTH) and IMAP login with the stored password. */
export async function testAccount(ctx) {
  const acc = await loadAccount(ctx);
  if (!acc) throw notConfigured();
  const auth = { user: acc.username || acc.email, pass: acc.password };
  const result = { smtp: await verifySmtp(acc.smtp, auth), imap: acc.imap?.host ? await verifyImap(acc.imap, auth) : null, at: new Date() };
  await setSetting(ctx, ACCOUNT, { lastTest: result }, me(ctx));
  return result;
}

/** Save the user's mailbox (password kept when not re-entered), then test it. */
export async function saveAccount(ctx, input) {
  const { password, ...rest } = input;
  const prev = await getSetting(ctx, ACCOUNT, {}, me(ctx));
  if (!password && !(await getSecret(ctx, ACCOUNT, me(ctx)))?.password) throw ApiError.badRequest('Enter the email password (or app password)');
  await setSetting(ctx, ACCOUNT, { ...rest, imap: rest.imap || null, connectedAt: prev.connectedAt || new Date(), lastTest: null }, { ...me(ctx), merge: false });
  if (password) await setSecret(ctx, ACCOUNT, { password }, me(ctx));
  await audit(ctx, 'mail.connect', { entity: 'Setting', summary: `Connected mailbox ${rest.email}` });
  const test = await testAccount(ctx);
  return { ...(await status(ctx)), test };
}

export async function disconnect(ctx) {
  await Setting.deleteOne({ tenantId: ctx.tenantId, key: ACCOUNT, userId: ctx.userId });
  await audit(ctx, 'mail.disconnect', { entity: 'Setting', summary: 'Disconnected mailbox' });
  return status(ctx);
}

// ---------- Organisation relay ----------
export async function getRelay(ctx) {
  const r = await getSetting(ctx, RELAY, {});
  const secret = await getSecret(ctx, RELAY);
  return { relay: r.host ? { enabled: Boolean(r.enabled), host: r.host, port: r.port, security: r.security, username: r.username, fromEmail: r.fromEmail, fromName: r.fromName, lastTest: r.lastTest || null } : null, hasPassword: Boolean(secret?.password) };
}

export async function testRelay(ctx) {
  const r = await getSetting(ctx, RELAY, {});
  const secret = await getSecret(ctx, RELAY);
  if (!r.host || !secret?.password) throw new ApiError(409, 'MAIL_NOT_CONFIGURED', 'The organisation relay is not set up');
  const test = { smtp: await verifySmtp(r, { user: r.username || r.fromEmail, pass: secret.password }), at: new Date() };
  await setSetting(ctx, RELAY, { lastTest: test });
  return test;
}

export async function saveRelay(ctx, input) {
  const { password, ...rest } = input;
  if (!password && !(await getSecret(ctx, RELAY))?.password) throw ApiError.badRequest('Enter the relay password');
  await setSetting(ctx, RELAY, { ...rest, lastTest: null }, { merge: false });
  if (password) await setSecret(ctx, RELAY, { password });
  await audit(ctx, 'mail.relay', { entity: 'Setting', summary: `Saved the organisation mail relay (${rest.host}, ${rest.enabled ? 'on' : 'off'})` });
  const test = await testRelay(ctx);
  return { ...(await getRelay(ctx)), test };
}

export async function removeRelay(ctx) {
  await Setting.deleteOne({ tenantId: ctx.tenantId, key: RELAY, userId: null });
  await audit(ctx, 'mail.relay_remove', { entity: 'Setting', summary: 'Removed the organisation mail relay' });
  return getRelay(ctx);
}

// ---------- Records an email can be about ----------
/** Visibility follows each module's own rule: permission + plan feature + role scope. */
const RELATED = {
  lead: { perm: 'leads.view', feature: 'leads', model: Lead, scope: ['assigneeId', 'ownerId'] },
  customer: { perm: 'customers.view', model: Customer, scope: [] },
  service: { perm: 'services.view', feature: 'service', model: Service, scope: ['technicianId', 'helperId', 'createdBy'] },
  billing: { perm: 'billing.view', feature: 'billing', model: BillingDoc, scope: [] },
};

/** The lead, customer, ticket or billing document an email is about, or 404 when the caller may not see it. */
async function relatedRecord(ctx, { kind, id }) {
  const r = RELATED[kind];
  if (!r || !can(ctx, r.perm) || (r.feature && !hasFeature(ctx, r.feature))) throw ApiError.notFound('Record not found');
  return findScoped(r.model, ctx, id, r.scope);
}

const DOC_NAME = { quotation: 'Quotation', proforma: 'Proforma invoice', invoice: 'Invoice', challan: 'Delivery challan', credit_note: 'Credit note' };
const rupees = (paise) => `₹${((paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '');
const pdfName = (d) => `${String(d.number).replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`;

/**
 * A prefilled email for a quotation or invoice: the customer's address, "Invoice INV-0001 from
 * <company>", a short summary (number, date, total, amount due) and the PDF the server will attach.
 */
export async function docDraft(ctx, id) {
  const d = await relatedRecord(ctx, { kind: 'billing', id });
  const [tenant, customer] = await Promise.all([
    Tenant.findById(ctx.tenantId).select('name settings'),
    Customer.findOne({ tenantId: ctx.tenantId, _id: d.customerId }).select('name email'),
  ]);
  const company = tenant?.settings?.legalName || tenant?.name || ctx.tenantName || '';
  const label = DOC_NAME[d.type] || 'Document';
  const to = customer?.email || d.customerSnapshot?.email || '';
  const total = d.totals?.grandTotal || 0;
  const due = Math.max(0, total - (d.amountPaid || 0) - (d.amountCredited || 0));
  const text = [
    `Dear ${d.customerSnapshot?.name || customer?.name || 'Sir/Madam'},`,
    '',
    `Please find attached ${label.toLowerCase()} ${d.number} dated ${day(d.date)}.`,
    '',
    `Total: ${rupees(total)}`,
    ...(['invoice', 'proforma'].includes(d.type) ? [`Amount due: ${rupees(due)}${due > 0 && d.dueDate ? ` (due by ${day(d.dueDate)})` : ''}`] : []),
    ...(d.type === 'quotation' && d.validUntil ? [`Valid until: ${day(d.validUntil)}`] : []),
    '',
    'Thank you for your business.',
  ].join('\n');
  return {
    to: to ? [to] : [],
    subject: `${label} ${d.number}${company ? ` from ${company}` : ''}`,
    text,
    attachment: { filename: pdfName(d), contentType: 'application/pdf' },
    related: { kind: 'billing', id: String(d._id) },
  };
}

/** Emails sent from the CRM about a record the caller can see, newest first (e.g. "Emailed 8 Dec to …" on an invoice). */
export async function relatedLog(ctx, kind, id) {
  const rec = await relatedRecord(ctx, { kind, id });
  const rows = await MailLog.find({ tenantId: ctx.tenantId, 'related.kind': kind, 'related.id': rec._id, status: 'sent' }).sort({ createdAt: -1 }).limit(20);
  return rows.map((l) => ({ id: String(l._id), to: l.to, subject: l.subject, userName: l.userName, via: l.via, attachmentNames: l.attachmentNames || [], sentAt: l.createdAt }));
}

// ---------- Sending ----------
const quote = (name) => String(name || '').replace(/["\\\r\n]/g, '');

/**
 * Send an email as the current user: through their own mailbox, else the organisation relay
 * (from the relay address, reply-to the user). The result is logged with the server's response.
 * Other modules can call this with `attachments: [{ filename, content, contentType }]`.
 * `related` records what the email is about (the caller must be able to see it); with `attachPdf`
 * the related billing document's PDF is rendered and attached.
 */
export async function send(ctx, { to, cc = [], bcc = [], subject, text, html, fileIds = [], attachments = [], related, attachPdf = false }) {
  const [acc, relay, user] = await Promise.all([loadAccount(ctx), loadRelay(ctx), User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).select('name email')]);
  if (!acc && !relay) throw notConfigured();
  const files = await assertFiles(ctx, fileIds, { ownOnly: true });
  if (attachPdf && related?.kind !== 'billing') throw ApiError.badRequest('Only a quotation or invoice can be attached as a PDF');
  const about = related ? await relatedRecord(ctx, related) : null;
  const att = [...attachments];
  if (attachPdf) att.push({ filename: pdfName(about), content: await renderPdf(ctx, about._id), contentType: 'application/pdf' });
  for (const f of files) {
    const { buffer } = await readFileBuffer(ctx, f._id);
    att.push({ filename: f.name, content: buffer, contentType: f.mime });
  }
  if (att.reduce((a, x) => a + (x.content?.length || 0), 0) > MAX_ATTACH_BYTES) throw ApiError.badRequest('Attachments must be 20 MB or smaller in total');

  const via = acc ? 'own' : 'relay';
  const server = acc ? acc.smtp : relay;
  const auth = acc ? { user: acc.username || acc.email, pass: acc.password } : { user: relay.username || relay.fromEmail, pass: relay.password };
  const from = acc ? `"${quote(acc.fromName || user?.name)}" <${acc.email}>` : `"${quote(`${user?.name || 'CRM'} via ${relay.fromName || ctx.tenantName || 'CRM'}`)}" <${relay.fromEmail}>`;
  const replyTo = acc ? undefined : user?.email;
  const body = acc?.signature ? `${text}\n\n-- \n${acc.signature}` : text;
  const mail = { from, to, cc, bcc, replyTo, subject, text: body, ...(html ? { html } : {}), attachments: att };

  const log = new MailLog({
    tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, via, from, replyTo, to, cc, bcc, subject,
    preview: String(text).slice(0, 300), fileIds: files.map((f) => f._id), attachmentNames: att.map((a) => a.filename).filter(Boolean),
    related: about ? { kind: related.kind, id: about._id } : undefined, status: 'failed',
  });
  try {
    const t = await factories.smtp(smtpOptions(server, auth));
    const info = await t.sendMail(mail);
    t.close?.();
    Object.assign(log, { status: 'sent', messageId: info.messageId, response: info.response ? String(info.response).slice(0, 500) : undefined, accepted: (info.accepted || []).map(String), rejected: (info.rejected || []).map(String) });
  } catch (e) {
    log.error = mailError(e).slice(0, 500);
  }
  if (log.status === 'sent' && acc?.saveToSent && acc.imap?.host) log.sentCopy = await saveSentCopy(acc, mail, log.messageId);
  await log.save();
  // The attachments are on the email's log from now on: they are used, not waiting (services/files.service.js assertUploadQuota).
  if (files.length) await linkFiles(ctx, files, { kind: 'MailLog', id: log._id });
  await audit(ctx, log.status === 'sent' ? 'mail.send' : 'mail.send_failed', { entity: 'MailLog', entityId: log._id, summary: `${log.status === 'sent' ? 'Sent' : 'Could not send'} email "${subject}" to ${to.join(', ')}` });
  // Also on the document's own trail (customer timeline), only when the server accepted it.
  if (log.status === 'sent' && related?.kind === 'billing') await audit(ctx, 'billing.email', { entity: 'BillingDoc', entityId: about._id, summary: `Emailed ${about.number} to ${to.join(', ')}${attachPdf ? ' (PDF attached)' : ''}` });
  // A sent list is the sender's own (and every person's for a mail manager): only they are told to reload it, not everyone who reads mail.
  emitToUser(ctx.userId, 'changed', { entity: 'mail' });
  emitToPerm(ctx.tenantId, 'mail.manage', 'changed', { entity: 'mail' });
  if (log.status !== 'sent') throw new ApiError(502, 'MAIL_SEND_FAILED', `The mail server did not accept the email: ${log.error}`, { log: log.toJSON() });
  return log;
}

/** Whether the CRM can send email by itself (automations): only through the organisation relay. */
export async function relayStatus(ctx) {
  const relay = await loadRelay(ctx);
  return { ready: Boolean(relay), fromEmail: relay?.fromEmail || null };
}

/**
 * Email the CRM sends by itself (Birthday Automation), through the organisation relay: there is
 * no signed-in sender. Never throws, and reports "sent" only when the SMTP server accepted it:
 * returns { status: 'sent', ref } or { status: 'failed', error } (with recipientRefused: true when the server turned the address down).
 * replyTo: where replies go (services/account-mail.js gives the relay's own address).
 */
export async function sendAsOrganisation(ctx, { to, subject, text, html, fromName, list, replyTo }) {
  const relay = await loadRelay(ctx);
  if (!relay) return { status: 'failed', error: 'The organisation mail relay is not set up. An administrator sets it up in Mail → Settings.' };
  const from = `"${quote(relay.fromName || fromName || 'CRM')}" <${relay.fromEmail}>`;
  try {
    const t = await factories.smtp(smtpOptions(relay, { user: relay.username || relay.fromEmail, pass: relay.password }));
    // list: List-Unsubscribe (and its one-click form) for messages to customers, e.g. { unsubscribe: { url, comment } }.
    const info = await t.sendMail({ from, to, subject, text, ...(html ? { html } : {}), ...(list ? { list } : {}), ...(replyTo ? { replyTo } : {}) });
    t.close?.();
    if ((info.rejected || []).length) return { status: 'failed', error: `The mail server refused ${info.rejected.join(', ')}`, recipientRefused: true };
    return { status: 'sent', ref: info.messageId || null };
  } catch (e) {
    // recipientRefused: the server turned the ADDRESS down (nodemailer's EENVELOPE, or a failed RCPT TO), not a connection or login problem.
    return { status: 'failed', error: mailError(e).slice(0, 500), ...(e?.code === 'EENVELOPE' || e?.command === 'RCPT TO' ? { recipientRefused: true } : {}) };
  }
}

async function saveSentCopy(acc, mail, messageId) {
  try {
    const raw = await new MailComposer({ ...mail, messageId, bcc: undefined }).compile().build();
    return await withClient(acc, async (client) => {
      const path = await folderPath(client, 'sent');
      await client.append(path, raw, ['\\Seen']);
      return `saved to ${path}`;
    });
  } catch (e) {
    return `failed: ${mailError(e)}`.slice(0, 300);
  }
}

export async function log(ctx, { page, all, q } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (!(all && can(ctx, 'mail.manage'))) f.userId = ctx.userId;
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    f.$or = [{ subject: rx }, { to: rx }];
  }
  const paging = parsePaging({ page }, { defaultLimit: 25 });
  const [data, total] = await Promise.all([MailLog.find(f).sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit), MailLog.countDocuments(f)]);
  return { data, meta: pageMeta(total, paging) };
}

// ---------- Reading (IMAP) ----------
async function withClient(acc, fn) {
  const client = await factories.imap(imapOptions(acc.imap, { user: acc.username || acc.email, pass: acc.password }));
  try {
    await client.connect();
  } catch (e) {
    throw new ApiError(502, 'IMAP_ERROR', isCertError(e) ? mailError(e) : `Could not sign in to your mailbox: ${mailError(e)}`);
  }
  try {
    return await fn(client);
  } finally {
    try { await client.logout(); } catch { /* ignore */ }
  }
}

async function withImap(ctx, fn) {
  const acc = await loadAccount(ctx);
  if (!acc) throw notConfigured();
  if (!acc.imap?.host) throw new ApiError(409, 'IMAP_NOT_CONFIGURED', 'Add your IMAP server in Mail → Settings to read your inbox here.');
  return withClient(acc, fn);
}

async function folderPath(client, folder) {
  if (folder !== 'sent') return 'INBOX';
  const boxes = await client.list();
  const sent = boxes.find((b) => b.specialUse === '\\Sent') || boxes.find((b) => /^(sent|sent items|sent mail|sent messages)$/i.test(b.name || '') || /(^|[./])sent$/i.test(b.path || ''));
  if (!sent) throw ApiError.notFound('No Sent folder was found in this mailbox');
  return sent.path;
}

const addr = (a) => ({ name: a?.name || '', address: a?.address || '' });
function hasAttachment(node) {
  if (!node) return false;
  if (node.disposition === 'attachment') return true;
  return (node.childNodes || []).some(hasAttachment);
}

/** Latest messages, newest first, paged by sequence number. */
export async function inbox(ctx, { folder = 'inbox', page = 1, limit = 25 }) {
  return withImap(ctx, async (client) => {
    const path = await folderPath(client, folder);
    const mb = await client.mailboxOpen(path, { readOnly: true });
    const total = mb.exists || 0;
    const per = Math.min(50, Math.max(5, Number(limit) || 25));
    const pages = Math.max(1, Math.ceil(total / per));
    const p = Math.min(Math.max(1, Number(page) || 1), pages);
    const end = total - (p - 1) * per;
    const start = Math.max(1, end - per + 1);
    const items = [];
    if (end >= 1) {
      for await (const m of client.fetch(`${start}:${end}`, { uid: true, envelope: true, flags: true, size: true, bodyStructure: true })) {
        items.push({
          uid: m.uid, subject: m.envelope?.subject || '(no subject)', date: m.envelope?.date || null,
          from: addr(m.envelope?.from?.[0]), to: (m.envelope?.to || []).map(addr),
          seen: m.flags ? m.flags.has('\\Seen') : false, size: m.size, hasAttachments: hasAttachment(m.bodyStructure),
        });
      }
    }
    items.sort((a, b) => b.uid - a.uid);
    return { data: items, meta: { total, page: p, limit: per, pages, folder: path } };
  });
}

async function loadMessage(client, uid) {
  const head = await client.fetchOne(String(uid), { uid: true, size: true, flags: true }, { uid: true });
  if (!head) throw ApiError.notFound('Message not found');
  if (head.size > MAX_MESSAGE_BYTES) throw ApiError.badRequest('This message is too large to open here (over 25 MB)');
  const full = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
  return { head, parsed: await simpleParser(full.source) };
}

/** Open one message (parsed), mark it seen, and link the sender to a lead/customer when known. */
export async function message(ctx, uid, { folder = 'inbox' } = {}) {
  const out = await withImap(ctx, async (client) => {
    const path = await folderPath(client, folder);
    await client.mailboxOpen(path);
    const { parsed } = await loadMessage(client, uid);
    await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    const list = (v) => (v?.value || []).map(addr);
    return {
      uid: Number(uid), folder: path, subject: parsed.subject || '(no subject)', date: parsed.date || null,
      from: list(parsed.from)[0] || addr(), to: list(parsed.to), cc: list(parsed.cc), replyTo: list(parsed.replyTo)[0] || null,
      messageId: parsed.messageId, text: parsed.text || '', html: typeof parsed.html === 'string' ? parsed.html : null,
      attachments: (parsed.attachments || []).map((a, i) => ({ index: i, filename: a.filename || `attachment-${i + 1}`, contentType: a.contentType, size: a.size })),
    };
  });
  const email = out.from.address?.toLowerCase();
  if (email) {
    const [lead, customer] = await Promise.all([
      can(ctx, 'leads.view') ? Lead.findOne({ tenantId: ctx.tenantId, email }).select('leadNo firstName lastName') : null,
      can(ctx, 'customers.view') ? Customer.findOne({ tenantId: ctx.tenantId, email }).select('name') : null,
    ]);
    // The sender can be another person's lead: named, not linked.
    const mine = lead ? (await openableIds(ctx, 'lead', [lead._id])).has(String(lead._id)) : false;
    out.lead = lead ? { id: String(lead._id), leadNo: lead.leadNo, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), ...(mine ? {} : { open: false }) } : null;
    out.customer = customer ? { id: String(customer._id), name: customer.name } : null;
  }
  return out;
}

export async function attachment(ctx, uid, index, { folder = 'inbox' } = {}) {
  return withImap(ctx, async (client) => {
    await client.mailboxOpen(await folderPath(client, folder), { readOnly: true });
    const { parsed } = await loadMessage(client, uid);
    const a = parsed.attachments?.[Number(index)];
    if (!a) throw ApiError.notFound('Attachment not found');
    return { filename: a.filename || `attachment-${Number(index) + 1}`, contentType: a.contentType || 'application/octet-stream', content: a.content };
  });
}

export async function setSeen(ctx, uid, { folder = 'inbox', seen }) {
  return withImap(ctx, async (client) => {
    await client.mailboxOpen(await folderPath(client, folder));
    if (seen) await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    else await client.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true });
    return { uid: Number(uid), seen };
  });
}
