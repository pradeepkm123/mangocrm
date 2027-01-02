/**
 * The words of the emails about a person's own account (services/account-mail.js sends them). Each message comes as plain
 * text AND html, with ONE button for the action, the same link as plain text under it, how long it works and that it works
 * once. Every inserted value is escaped in the html. There is no picture, no tracking, no attachment and never a password.
 */

export const INVITE_HOURS = 72;
export const RESET_HOURS = 1;
export const VERIFY_HOURS = 48;

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/** A value on one line (for a subject or a greeting): no line breaks, no control characters. */
const oneLine = (s) => String(s ?? '').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();

const lasts = (hours) => (hours === 1 ? '1 hour' : `${hours} hours`);

/** The page around a message: a heading, paragraphs, one button, the link in plain words, and closing lines. */
function page({ heading, paragraphs, button, link, closing }) {
  const p = (t) => `<p style="margin:0 0 14px">${esc(t)}</p>`;
  return `<!doctype html><html><body style="margin:0;background:#f4f3ff;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e6e4fb;border-radius:14px;overflow:hidden">
<div style="background:#5f5ce8;color:#ffffff;padding:22px 24px"><div style="font-size:20px;font-weight:700">${esc(heading)}</div></div>
<div style="padding:24px 26px 8px;color:#1f1d35;font-size:15px;line-height:1.6">${paragraphs.map(p).join('')}</div>
<div style="padding:4px 26px 18px"><a href="${esc(link)}" style="display:inline-block;background:#5f5ce8;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 22px;border-radius:10px">${esc(button)}</a></div>
<div style="padding:0 26px 8px;color:#55536b;font-size:13px;line-height:1.6"><p style="margin:0 0 6px">If the button does not work, copy this link into your browser:</p><p style="margin:0 0 14px;word-break:break-all">${esc(link)}</p></div>
<div style="padding:0 26px 22px;color:#55536b;font-size:13px;line-height:1.6">${closing.map((t) => `<p style="margin:0 0 6px">${esc(t)}</p>`).join('')}</div>
</div></body></html>`;
}

/** text: the same message as plain lines. */
function plain({ greeting, paragraphs, button, link, closing }) {
  return [greeting, '', ...paragraphs.flatMap((t) => [t, '']), `${button}:`, link, '', ...closing].join('\n');
}

function build({ subject, heading, greeting, paragraphs, button, link, closing }) {
  return {
    subject: oneLine(subject),
    text: plain({ greeting, paragraphs, button, link, closing }),
    html: page({ heading, paragraphs: [greeting, ...paragraphs], button, link, closing }),
  };
}

/**
 * An invitation to set a password. `portal` is the partner portal wording (what a vendor, distributor or dealer can see);
 * otherwise it is a login for the company's own staff. Works once, for INVITE_HOURS.
 */
export function inviteMail({ company, name, email, link, portal = false, partnerName = '' }) {
  const co = oneLine(company) || 'your company';
  const who = oneLine(name) || 'there';
  const forWhom = `This login is for ${who}${email ? ` (${oneLine(email)})` : ''}.`;
  const closing = [
    `This link works once and for ${lasts(INVITE_HOURS)}. After that, ask ${co} to send you a new one.`,
    'If you were not expecting this, ignore this email. Nothing changes until a password is set.',
  ];
  if (portal) {
    const side = oneLine(partnerName) ? ` for ${oneLine(partnerName)}` : '';
    return build({
      subject: `Set your password for ${co} partner portal`,
      heading: `${co} partner portal`,
      greeting: `Hello ${who},`,
      paragraphs: [
        `${co} has given you a login to its partner portal${side}, where you can see your orders, bills, payments and statement.`,
        forWhom,
        'Set your password to sign in.',
      ],
      button: 'Set your password',
      link,
      closing,
    });
  }
  return build({
    subject: `Set your password for ${co}`,
    heading: `You are invited to ${co}`,
    greeting: `Hello ${who},`,
    paragraphs: [`${co} has invited you to its CRM.`, forWhom, 'Set your password to sign in.'],
    button: 'Set your password',
    link,
    closing,
  });
}

/** The link to choose a new password. Works once, for RESET_HOURS. */
export function resetMail({ company, name, email, link }) {
  const co = oneLine(company) || 'your company';
  const who = oneLine(name) || 'there';
  return build({
    subject: `Reset your password for ${co}`,
    heading: 'Reset your password',
    greeting: `Hello ${who},`,
    paragraphs: [`Someone asked to reset the password of the ${co} login ${oneLine(email)}.`, 'Choose a new password to sign in again.'],
    button: 'Reset your password',
    link,
    closing: [
      `This link works once and for ${lasts(RESET_HOURS)}.`,
      'If you were not expecting this, ignore this email. Your password stays as it is.',
    ],
  });
}

/** The link to confirm an email address (a new account, or a changed login email). Works once, for VERIFY_HOURS. */
export function verifyMail({ company, name, email, link, changed = false }) {
  const co = oneLine(company) || 'your company';
  const who = oneLine(name) || 'there';
  return build({
    subject: changed ? `Verify your new email for ${co}` : `Verify your email for ${co}`,
    heading: 'Verify your email',
    greeting: `Hello ${who},`,
    paragraphs: [changed
      ? `The login email of your ${co} account was changed to ${oneLine(email)}. Confirm that this address is yours.`
      : `Confirm that ${oneLine(email)} is your email address for ${co}.`],
    button: 'Verify your email',
    link,
    closing: [
      `This link works once and for ${lasts(VERIFY_HOURS)}.`,
      'If you were not expecting this, ignore this email.',
    ],
  });
}

/** The notice to the OLD address when a login email was changed: no link, so an unwanted change is noticed. */
export function emailChangedNotice({ company, name, newEmail }) {
  const co = oneLine(company) || 'your company';
  const who = oneLine(name) || 'there';
  const lines = [
    `The login email of your ${co} account was changed to ${oneLine(newEmail)}.`,
    'If you did this, nothing more is needed. If you did not, reset your password and contact your administrator.',
  ];
  return {
    subject: oneLine(`Your login email for ${co} was changed`),
    text: [`Hello ${who},`, '', ...lines.flatMap((t) => [t, '']), 'This message has no link because nothing is needed from you.'].join('\n'),
    html: `<!doctype html><html><body style="margin:0;background:#f4f3ff;padding:24px 12px;font-family:Arial,Helvetica,sans-serif"><div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e6e4fb;border-radius:14px;padding:24px 26px;color:#1f1d35;font-size:15px;line-height:1.6"><p style="margin:0 0 14px">Hello ${esc(who)},</p>${lines.map((t) => `<p style="margin:0 0 14px">${esc(t)}</p>`).join('')}<p style="margin:0;color:#55536b;font-size:13px">This message has no link because nothing is needed from you.</p></div></body></html>`,
  };
}
