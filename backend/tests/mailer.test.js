import { describe, it, expect } from 'vitest';
import nodemailer from 'nodemailer';
import { createMailer, checkAttachments, MailAttachmentError, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, mailConfigured, sendMail } from '../src/utils/mailer.js';

/**
 * The mailer can carry PDF files (the release of an employee document emails the PDF): what it accepts, what it refuses
 * whoever asks, and that it never claims a send that did not happen. Nothing here reaches a mail server: the mailer is
 * built over nodemailer's own JSON transport, which writes the message out instead of sending it.
 */
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
const file = (extra = {}) => ({ filename: 'Offer letter.pdf', content: PDF, contentType: 'application/pdf', ...extra });
const refused = (list, re) => {
  let err;
  try { checkAttachments(list); } catch (e) { err = e; }
  expect(err, 'must be refused').toBeInstanceOf(MailAttachmentError);
  expect(err.message).toMatch(re);
};

/** A mailer over a JSON transport that records what it was asked to send. */
function recording({ rejected = [], fail = null } = {}) {
  const sent = [];
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const real = transport.sendMail.bind(transport);
  transport.sendMail = async (mail) => {
    if (fail) throw fail;
    const info = await real(mail);
    sent.push({ mail, json: JSON.parse(info.message) });
    return { ...info, rejected };
  };
  return { sent, mailer: createMailer(transport) };
}

describe('attachments', () => {
  it('a PDF goes out with its name, its type and its bytes', async () => {
    const { sent, mailer } = recording();
    const r = await mailer.sendMail({ to: 'ana@example.com', subject: 'A document', text: 'Hello', attachments: [file()] });
    expect(r).toEqual({ delivered: true, attached: 1 });
    const [a] = sent[0].json.attachments;
    expect(a).toMatchObject({ filename: 'Offer letter.pdf', contentType: 'application/pdf', contentDisposition: 'attachment' });
    expect(Buffer.from(a.content, 'base64').equals(PDF)).toBe(true);
  });

  it('a message without attachments is sent as before', async () => {
    const { sent, mailer } = recording();
    expect(await mailer.sendMail({ to: 'ana@example.com', subject: 'Hi', text: 'Hello' })).toEqual({ delivered: true, attached: 0 });
    expect(sent[0].json.attachments).toBeUndefined();
    expect(sent[0].mail.attachments).toBeUndefined();
  });

  it('refuses a path on disk, an address, a stream and any other key, so a mail cannot read a file of the server', async () => {
    refused([{ filename: 'a.pdf', path: '/etc/passwd', contentType: 'application/pdf' }], /bytes|not path/i);
    refused([{ ...file(), path: 'C:/Windows/win.ini' }], /not path/);
    refused([{ ...file(), href: 'http://169.254.169.254/latest/meta-data' }], /not href/);
    refused([{ ...file(), raw: 'Content-Type: text/plain\r\n\r\nx' }], /not raw/);
    refused([{ ...file(), headers: { Bcc: 'x@example.com' } }], /not headers/);
    refused([{ ...file(), cid: 'logo' }], /not cid/);
    refused([{ ...file(), encoding: 'base64' }], /not encoding/);
    refused([file({ content: '/etc/passwd' })], /bytes/);
    refused([file({ content: '%PDF-1.4 as a string' })], /bytes/);
    refused([file({ content: new Uint8Array(PDF) })], /bytes/);
    refused([file({ content: null })], /bytes/);
    // ...and nothing is sent when one of them is asked for.
    const { sent, mailer } = recording();
    await expect(mailer.sendMail({ to: 'a@example.com', subject: 's', text: 't', attachments: [{ ...file(), path: '/etc/passwd' }] })).rejects.toBeInstanceOf(MailAttachmentError);
    expect(sent).toHaveLength(0);
  });

  it('only PDF: by the declared type and by the bytes', () => {
    for (const type of ['image/png', 'image/jpeg', 'text/html', 'application/zip', 'application/x-msdownload', 'application/pdf; charset=utf-8', '', undefined, 'text/plain']) {
      refused([file({ contentType: type })], /Only PDF/);
    }
    refused([file({ content: Buffer.from('<html><script>alert(1)</script></html>') })], /not a real PDF/);
    refused([file({ content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) })], /not a real PDF/);
    expect(checkAttachments([file({ contentType: 'Application/PDF' })])).toHaveLength(1); // the type's case is not a difference
  });

  it('a size cap: empty and oversize files are refused, the largest allowed one goes', () => {
    refused([file({ content: Buffer.alloc(0) })], /empty/);
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(MAX_ATTACHMENT_BYTES - 5)]);
    expect(big.length).toBe(MAX_ATTACHMENT_BYTES);
    expect(checkAttachments([file({ content: big })])).toHaveLength(1);
    refused([file({ content: Buffer.concat([big, Buffer.from('x')]) })], /larger than 5 MB/);
  });

  it('a count cap, and a list must be a list', () => {
    expect(checkAttachments(Array.from({ length: MAX_ATTACHMENTS }, () => file()))).toHaveLength(MAX_ATTACHMENTS);
    refused(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => file()), /At most 3/);
    refused('a.pdf', /must be a list/);
    refused({ 0: file(), length: 1 }, /must be a list/);
    refused([null], /must be an object/);
    refused(['a.pdf'], /must be an object/);
    expect(checkAttachments(undefined)).toEqual([]);
    expect(checkAttachments([])).toEqual([]);
  });

  it('a file name is a plain name ending .pdf: folders, traversal and control characters are stripped', () => {
    const name = (filename) => checkAttachments([file({ filename })])[0].filename;
    expect(name('../../etc/passwd')).toBe('passwd.pdf');
    expect(name('..\\..\\Windows\\win.ini')).toBe('win.ini.pdf');
    expect(name('OFR/2027/0001')).toBe('0001.pdf');
    expect(name('letter.PDF')).toBe('letter.pdf');
    expect(name('a\r\nBcc: evil@example.com.pdf')).toBe('aBcc evil@example.com.pdf'); // the line break that would start a header is gone
    expect(name('"quoted".pdf')).toBe('quoted.pdf');
    expect(name('x'.repeat(300))).toHaveLength(100);
    expect(name('.hidden')).toBe('hidden.pdf');
    refused([file({ filename: '' })], /file name/);
    refused([file({ filename: '../' })], /file name/);
    refused([file({ filename: undefined })], /file name/);
    refused([file({ filename: '.pdf' })], /file name/);
  });
});

describe('what the answer says', () => {
  it('mail not set up: nothing is sent and the answer says so, attachments or not (a bad one is still found)', async () => {
    const none = createMailer(null);
    expect(none.mailConfigured()).toBe(false);
    expect(await none.sendMail({ to: 'a@example.com', subject: 's', text: 't', attachments: [file()] })).toEqual({ delivered: false, reason: 'SMTP_NOT_CONFIGURED' });
    await expect(none.sendMail({ to: 'a@example.com', subject: 's', text: 't', attachments: [{ ...file(), path: '/etc/passwd' }] })).rejects.toBeInstanceOf(MailAttachmentError);
  });

  it('the app’s own mailer has no SMTP address in the tests: it is not set up and sends nothing', async () => {
    expect(mailConfigured()).toBe(false);
    expect(await sendMail({ to: 'a@example.com', subject: 's', text: 't', attachments: [file()] })).toEqual({ delivered: false, reason: 'SMTP_NOT_CONFIGURED' });
  });

  it('a server that refused the recipient did not deliver the message', async () => {
    const { mailer } = recording({ rejected: ['ana@example.com'] });
    expect(await mailer.sendMail({ to: 'ana@example.com', subject: 's', text: 't', attachments: [file()] })).toEqual({ delivered: false, reason: 'RECIPIENT_REJECTED' });
  });

  it('a transport that fails throws: the caller, not the mailer, says what to do', async () => {
    const { mailer } = recording({ fail: new Error('connect ECONNREFUSED') });
    await expect(mailer.sendMail({ to: 'ana@example.com', subject: 's', text: 't', attachments: [file()] })).rejects.toThrow('ECONNREFUSED');
  });
});
