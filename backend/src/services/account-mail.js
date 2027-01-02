import { Tenant, User } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { mailConfigured, sendMail } from '../utils/mailer.js';
import { tenantStore } from '../utils/tenantContext.js';
import { entitlement, platformConfig } from './plan.service.js';

/**
 * Email about a person's own account (an invitation, a password reset, an email check, a notice of a changed address) goes
 * to that person's own address through ONE sender, whichever channel is really set up:
 *
 *   1. the platform's mail (SMTP_URL on the server), when it is set;
 *   2. otherwise, or when the platform's mail did not take the message, the mail the person's OWN company connected in
 *      Mail -> Settings (the organisation relay, modules/mail/service.js). Only the relay of the company the account belongs
 *      to is ever used: the tenant id given here is the account's, never the caller's.
 *
 * It says what happened and never claims more: `delivered` is true only when a mail server accepted the message for that
 * address. It does not throw for a delivery problem (it answers with a reason) and never logs the text, the link or the
 * address: a log line holds only the company's id, the reason code and the address's domain.
 */

/** The plan feature that covers Mail (modules/mail/index.js): a company without it has no Mail page, so its relay is not used. */
export const MAIL_FEATURE = 'whatsapp';

/** At most one invitation email to a login a minute and five in 24 hours (claimInviteSlot). */
export const INVITE_MAIL_GAP_MS = 60_000;
export const INVITE_MAIL_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export const MAIL_REASONS = ['NO_MAIL_CHANNEL', 'RECIPIENT_REJECTED', 'SEND_FAILED'];

/**
 * The longest one channel may take. A mail server that accepts the connection and then says nothing would otherwise hold the
 * request for minutes (the platform's transport keeps nodemailer's own limits: 2 minutes to connect, 10 without a word), with a
 * person waiting at a screen. Past this the channel counts as failed (SEND_FAILED) and the next one is tried: at most two
 * channels, so the longest wait is twice this.
 */
export const MAIL_TIMEOUT_MS = 15_000;

/** The promise's answer, or a rejection with code ETIMEDOUT when it takes longer than `ms`. Whatever it does later is not heard. */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('The mail server did not answer in time'), { code: 'ETIMEDOUT' })), ms); });
  promise.catch(() => undefined);
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const ADDRESS = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
export const validAddress = (s) => typeof s === 'string' && s.length <= 254 && ADDRESS.test(s) && !/[\r\n]/.test(s);

/** a***@gmail.com: enough to recognise the address, not enough to read it. */
export function maskEmail(address) {
  const s = String(address || '');
  const at = s.lastIndexOf('@');
  if (at < 1) return null;
  return `${s[0]}***${s.slice(at)}`;
}

const domainOf = (address) => String(address || '').split('@').pop().toLowerCase().slice(0, 100);
const done = (delivered, via, reason) => ({ delivered, via: delivered ? via : null, reason: delivered ? null : reason });

/** A server's refusal of the ADDRESS (as opposed to a connection or login problem): nodemailer's EENVELOPE, or a failed RCPT TO. */
const refusedAddress = (e) => e?.code === 'EENVELOPE' || e?.command === 'RCPT TO';
const codeOf = (e) => (typeof e?.code === 'string' && /^[A-Z0-9_]{2,30}$/.test(e.code) ? e.code : undefined);

let mailModule;
const mailService = async () => (mailModule ??= await import('../modules/mail/service.js'));

/**
 * The company's own mail relay, when it is really ready for this tenant: switched on, with its server and password, and the
 * company's plan still includes Mail. Returns { name, fromEmail } or null. Never throws.
 */
async function companyRelay(tenantId) {
  try {
    return await tenantStore.run({ tenantId }, async () => {
      const [tenant, cfg] = await Promise.all([Tenant.findById(tenantId).select('name plan subscription').lean(), platformConfig()]);
      if (!tenant || !entitlement(tenant, cfg).modules.includes(MAIL_FEATURE)) return null;
      const { relayStatus } = await mailService();
      const status = await relayStatus({ tenantId });
      return status.ready ? { name: tenant.name, fromEmail: status.fromEmail } : null;
    });
  } catch (err) {
    logger.warn({ tenantId: String(tenantId), errCode: codeOf(err) }, 'Account email: the company mail relay could not be read');
    return null;
  }
}

/**
 * Sends one account email. `tenantId` is the company the ACCOUNT belongs to (its relay is the only company channel tried).
 * Returns { delivered, via: 'platform' | 'company' | null, reason: null | 'NO_MAIL_CHANNEL' | 'RECIPIENT_REJECTED' | 'SEND_FAILED' }.
 * `via` names the channel that delivered it; it is null when nothing did. A channel that does not answer within `timeoutMs`
 * (MAIL_TIMEOUT_MS) counts as failed, so the call always ends.
 */
export async function sendAccountMail(tenantId, { to, subject, text, html }, { timeoutMs = MAIL_TIMEOUT_MS } = {}) {
  const address = String(to ?? '').trim();
  const tid = String(tenantId);
  const fail = (reason) => {
    logger.warn({ tenantId: tid, reason, ...(validAddress(address) ? { domain: domainOf(address) } : {}) }, 'Account email was not delivered');
    return done(false, null, reason);
  };
  if (!validAddress(address)) return fail('RECIPIENT_REJECTED');

  let tried = false;
  let refused = false;

  // 1. The platform's mail.
  if (mailConfigured()) {
    tried = true;
    try {
      const r = await within(sendMail({ to: address, subject, text, html }), timeoutMs);
      if (r.delivered) return done(true, 'platform');
      refused ||= r.reason === 'RECIPIENT_REJECTED';
    } catch (err) {
      refused ||= refusedAddress(err);
      logger.warn({ tenantId: tid, via: 'platform', errCode: codeOf(err), domain: domainOf(address) }, 'Account email: the platform mail did not take the message');
    }
  }

  // 2. The company's own relay (the account's company only).
  const relay = await companyRelay(tenantId);
  if (relay) {
    tried = true;
    try {
      const { sendAsOrganisation } = await mailService();
      const r = await within(tenantStore.run({ tenantId }, () => sendAsOrganisation({ tenantId }, { to: address, subject, text, html, fromName: relay.name, replyTo: relay.fromEmail })), timeoutMs);
      if (r?.status === 'sent') return done(true, 'company');
      refused ||= Boolean(r?.recipientRefused);
    } catch (err) {
      refused ||= refusedAddress(err);
      logger.warn({ tenantId: tid, via: 'company', errCode: codeOf(err), domain: domainOf(address) }, 'Account email: the company mail did not take the message');
    }
  }

  return fail(!tried ? 'NO_MAIL_CHANNEL' : refused ? 'RECIPIENT_REJECTED' : 'SEND_FAILED');
}

/**
 * Could an account email (an invitation) go out from this company right now, and by which channel? The same order as
 * sendAccountMail: the platform's mail first, then the company's own relay. It sends nothing and answers no host, address
 * or password: only { canEmail, via }. `via` is 'platform' | 'company' | null.
 */
export async function accountMailStatus(tenantId) {
  if (mailConfigured()) return { canEmail: true, via: 'platform' };
  return (await companyRelay(tenantId)) ? { canEmail: true, via: 'company' } : { canEmail: false, via: null };
}

/** The fields every reply about an account email carries (beside the old emailDelivered and the dev link). */
export const mailFields = (mail, to) => ({ emailDelivered: mail.delivered, emailVia: mail.via, emailReason: mail.reason, emailTo: maskEmail(to) });

// ---------- Invitation emails: the last send, and the resend limit ----------

/** The last invitation email of a login, as the screens get it: { at, delivered, via, reason }, or null. No link, no token. */
export function inviteMailView(user) {
  const m = user?.lastInviteMail;
  return m?.at ? { at: m.at, delivered: Boolean(m.delivered), via: m.via || null, reason: m.reason || null } : null;
}

/**
 * Takes one place among the login's invitation emails, or answers 429: none in the last minute, fewer than five in the last
 * 24 hours. The place is taken in one atomic write before anything is sent, so two presses of "Send again" at the same
 * moment send one email. A send that fails still used its place; one that could not even start (no mail channel) gives it back
 * (releaseInviteSlot). Returns the moment taken.
 */
export async function claimInviteSlot(user) {
  const now = Date.now();
  const where = { tenantId: user.tenantId, _id: user._id };
  await User.updateOne(where, { $pull: { inviteMailTimes: { $lte: new Date(now - DAY_MS) } } });
  const got = await User.findOneAndUpdate(
    { ...where, inviteMailTimes: { $not: { $elemMatch: { $gt: new Date(now - INVITE_MAIL_GAP_MS) } } }, [`inviteMailTimes.${INVITE_MAIL_PER_DAY - 1}`]: { $exists: false } },
    { $push: { inviteMailTimes: new Date(now) } },
    { projection: { _id: 1 } },
  );
  if (got) return new Date(now);
  const cur = await User.findOne(where).select('+inviteMailTimes').lean();
  const recent = (cur?.inviteMailTimes || []).some((t) => now - new Date(t).getTime() < INVITE_MAIL_GAP_MS);
  throw new ApiError(429, 'RATE_LIMITED', recent
    ? 'An invitation was sent a moment ago. Wait a minute and try again'
    : `${INVITE_MAIL_PER_DAY} invitation emails have already been sent to this person in the last 24 hours. Try again later`);
}

/**
 * Gives back the place claimInviteSlot took, when no email could be sent at all (no mail channel is set up): nothing left the
 * server, so it must not count, and it must not keep a person from sending once the company's mail is connected. Never throws.
 */
export async function releaseInviteSlot(user, at) {
  try {
    await User.updateOne({ tenantId: user.tenantId, _id: user._id }, { $pull: { inviteMailTimes: at } });
  } catch (err) {
    logger.error({ tenantId: String(user.tenantId), errCode: codeOf(err) }, 'Account email: a place among the invitation emails could not be given back');
  }
}

/** Keeps the last invitation email's outcome on the login (and on the loaded document, so the reply shows it). Never throws. */
export async function recordInviteMail(user, mail) {
  const record = { at: new Date(), delivered: mail.delivered, via: mail.via, reason: mail.reason };
  user.set('lastInviteMail', record);
  try {
    await User.updateOne({ tenantId: user.tenantId, _id: user._id }, { $set: { lastInviteMail: record } });
  } catch (err) {
    logger.error({ tenantId: String(user.tenantId), errCode: codeOf(err) }, 'Account email: the last invitation send could not be recorded');
  }
  return record;
}
