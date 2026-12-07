import nodemailer from 'nodemailer';
import env from '../config/env.js';
import { logger } from './logger.js';

let transport = null;
if (env.SMTP_URL) transport = nodemailer.createTransport(env.SMTP_URL);

export const mailConfigured = () => Boolean(transport);

/**
 * Sends an email when SMTP is configured. When it is not, the message is NOT reported as sent:
 * it is logged (in non-production) and `{ delivered: false }` is returned.
 */
export async function sendMail({ to, subject, text, html }) {
  if (!transport) {
    if (!env.isProd) logger.warn({ to, subject, text }, 'SMTP not configured — email not sent (logged for development)');
    return { delivered: false, reason: 'SMTP_NOT_CONFIGURED' };
  }
  await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, html });
  return { delivered: true };
}
