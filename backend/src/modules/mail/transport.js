import dns from 'node:dns/promises';
import net from 'node:net';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { ApiError } from '../../utils/errors.js';

/**
 * Mail servers are chosen by users, so the server refuses to connect to private, loopback or
 * link-local addresses (it must not become a way to probe the internal network). Set
 * MAIL_ALLOW_PRIVATE_HOSTS=true for a local test server such as MailHog.
 */
function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivate(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

export async function assertPublicHost(host) {
  if (process.env.MAIL_ALLOW_PRIVATE_HOSTS === 'true') return host;
  let addrs;
  try {
    addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  } catch {
    throw ApiError.badRequest(`The mail server ${host} could not be found`);
  }
  if (!addrs.length || addrs.some((a) => isPrivate(a.address))) throw ApiError.badRequest(`The mail server ${host} is on a private network and cannot be used`);
  return addrs[0].address;
}

/** Connect to the address that was checked (no second DNS lookup), keeping the name for TLS. */
const pinned = async (opts) => {
  const ip = await assertPublicHost(opts.host);
  return ip === opts.host ? opts : { ...opts, host: ip, servername: opts.host };
};

export const smtpOptions = ({ host, port, security }, { user, pass }) => ({
  host, port, secure: security === 'ssl', requireTLS: security === 'starttls', ignoreTLS: security === 'none',
  auth: { user, pass }, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000,
});

export const imapOptions = ({ host, port, security }, { user, pass }) => ({
  host, port, secure: security === 'ssl', ...(security === 'starttls' ? { doSTARTTLS: true } : security === 'none' ? { doSTARTTLS: false } : {}),
  auth: { user, pass }, logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000,
});

/**
 * Connection factories. Tests replace these (e.g. with nodemailer's jsonTransport and a fake IMAP
 * client) — production code never branches on the environment.
 */
export const factories = {
  async smtp(opts) {
    return nodemailer.createTransport(await pinned(opts));
  },
  async imap(opts) {
    return new ImapFlow(await pinned(opts));
  },
};
