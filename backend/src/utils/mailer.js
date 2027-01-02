import nodemailer from 'nodemailer';
import env from '../config/env.js';
import { logger } from './logger.js';

/**
 * The one way the app sends email. A message can carry PDF files, and only PDF files, and only as bytes the caller
 * already holds in memory: never a path on disk, never an address to fetch, never a stream (nodemailer would read
 * a `path` or `href` itself, which would make a mail a way to read a file of the server or to make it fetch a page).
 * Each attachment is checked here, whoever calls: the type is PDF (the bytes too), the name is a plain file name,
 * and the file is within the size cap. A refused attachment throws `MailAttachmentError` and nothing is sent.
 */

/** The largest single attachment, and the most attachments on one message. Mail servers commonly stop at 10 to 25 MB for a whole message. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS = 3;
/** What may be attached, by content type. */
export const ATTACHMENT_TYPES = ['application/pdf'];
const ALLOWED_KEYS = new Set(['filename', 'content', 'contentType']);

export class MailAttachmentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MailAttachmentError';
    this.code = 'MAIL_ATTACHMENT_REFUSED';
  }
}

/** A plain file name ending in .pdf: no folders, no control characters, no quotes, at most 100 characters. */
function safeName(raw) {
  const base = String(raw ?? '').split(/[\\/]/).pop().replace(/\p{Cc}/gu, '').replace(/["<>:*?|]/g, '').trim().replace(/\s+/g, ' ');
  const stem = base.replace(/\.pdf$/i, '').replace(/^\.+/, '').trim().slice(0, 96);
  if (!stem) throw new MailAttachmentError('An attachment needs a file name');
  return `${stem}.pdf`;
}

/**
 * The attachments of a message as they will be sent, or a `MailAttachmentError` naming what is wrong. Anything but
 * `filename`, `content` (a Buffer) and `contentType` (application/pdf) is refused, so a `path`, an `href`, a `raw`
 * part or a custom header cannot be slipped in.
 */
export function checkAttachments(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new MailAttachmentError('Attachments must be a list');
  if (list.length > MAX_ATTACHMENTS) throw new MailAttachmentError(`At most ${MAX_ATTACHMENTS} files can be attached to one email`);
  return list.map((a) => {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new MailAttachmentError('An attachment must be an object');
    const extra = Object.keys(a).filter((k) => !ALLOWED_KEYS.has(k));
    if (extra.length) throw new MailAttachmentError(`An attachment takes a file name, its bytes and its type only, not ${extra.join(', ')}`);
    if (!Buffer.isBuffer(a.content)) throw new MailAttachmentError('An attachment must be given as bytes (a file on disk or an address cannot be attached)');
    const type = String(a.contentType || '').trim().toLowerCase();
    if (!ATTACHMENT_TYPES.includes(type)) throw new MailAttachmentError('Only PDF files can be attached to an email');
    if (!a.content.length) throw new MailAttachmentError('The attachment is empty');
    if (a.content.length > MAX_ATTACHMENT_BYTES) throw new MailAttachmentError(`The attachment is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
    if (a.content.subarray(0, 5).toString('latin1') !== '%PDF-') throw new MailAttachmentError('The attachment is not a real PDF file');
    return { filename: safeName(a.filename), content: a.content, contentType: 'application/pdf', contentDisposition: 'attachment' };
  });
}

/**
 * A mailer over a nodemailer transport (none: mail is not set up). Tests build one over nodemailer's own
 * `jsonTransport`; the app uses the one below, made from SMTP_URL.
 */
export function createMailer(transport = null) {
  return {
    mailConfigured: () => Boolean(transport),
    /**
     * Sends an email when SMTP is configured. When it is not, the message is NOT reported as sent:
     * it is logged (in non-production) and `{ delivered: false }` is returned. `delivered` means the mail server
     * accepted the message for every recipient. `attachments` are checked first (checkAttachments), even when
     * mail is not set up, so a bad attachment is found the same way everywhere.
     */
    async sendMail({ to, subject, text, html, attachments }) {
      const files = checkAttachments(attachments);
      if (!transport) {
        if (!env.isProd) logger.warn({ to, subject, text, attachments: files.map((f) => ({ filename: f.filename, bytes: f.content.length })) }, 'SMTP not configured — email not sent (logged for development)');
        return { delivered: false, reason: 'SMTP_NOT_CONFIGURED' };
      }
      const info = await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, html, ...(files.length ? { attachments: files } : {}) });
      // A server that took the message but refused a recipient did not deliver it to them.
      if (Array.isArray(info?.rejected) && info.rejected.length) return { delivered: false, reason: 'RECIPIENT_REJECTED' };
      return { delivered: true, attached: files.length };
    },
  };
}

const mailer = createMailer(env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : null);

export const { mailConfigured, sendMail } = mailer;
