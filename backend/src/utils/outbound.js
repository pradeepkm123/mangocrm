import dns from 'node:dns';
import net from 'node:net';
import { ApiError } from './errors.js';

/**
 * Checks for addresses a company types in (its own AI provider, for one) before the server calls
 * them: the server must not be turned into a way into its own machine or private network (cloud
 * metadata at 169.254.169.254, localhost, office networks). Addresses set by the server's operator
 * in its environment are not checked here.
 *
 * AI_ALLOW_PRIVATE_ADDRESSES=true (the server's environment, so only its owner can set it) lets a
 * company's address be http or on this server's own network: for a self-hosted server whose model
 * runs beside it, and for the browser tests' stand-in provider. Leave it off on a shared server.
 */
const privateAllowed = () => process.env.AI_ALLOW_PRIVATE_ADDRESSES === 'true';
const v4 = (ip) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [v4(base), 2 ** (32 - bits)]);

/** True for an address on this machine, a private or shared network, link-local (cloud metadata), or reserved. */
export function isPrivateIp(ip) {
  const a = String(ip).replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(a)) {
    const n = v4(a);
    return V4_BLOCKED.some(([base, size]) => n >= base && n < base + size);
  }
  if (!net.isIPv6(a)) return true; // not an address at all: refuse rather than guess
  if (a === '::' || a === '::1') return true;
  // IPv4 written as IPv6 (::ffff:10.0.0.1, ::ffff:a00:1) or through NAT64 (64:ff9b::…): check the IPv4 inside.
  const dotted = a.match(/^(?:::ffff:(?:0:)?|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPrivateIp(dotted[1]);
  const hex = a.match(/^(?:::ffff:(?:0:)?|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const n = parseInt(hex[1], 16) * 65536 + parseInt(hex[2], 16);
    return isPrivateIp([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
  }
  const first = parseInt(a.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 // fc00::/7 unique local
    || (first & 0xffc0) === 0xfe80 // fe80::/10 link-local
    || (first & 0xff00) === 0xff00 // multicast
    || a.startsWith('2001:db8:'); // documentation
}

const LOCAL_NAMES = /^(localhost|.+\.localhost|.+\.local|.+\.internal|.+\.lan|.+\.home\.arpa|.+\.intranet|.+\.corp)$/i;

const lookup = (host, ms) => Promise.race([
  dns.promises.lookup(host, { all: true, verbatim: true }),
  new Promise((_, reject) => setTimeout(() => reject(new Error('dns timeout')), ms).unref?.()),
]);

/**
 * Refuses (400) an address the server should not call for a company: anything but https, a user
 * name or password in it, a local name, or a name or address on a private network. A name that does
 * not resolve is let through: the call itself then fails to reach it.
 */
export async function assertPublicUrl(raw, label = 'The address') {
  let u;
  try { u = new URL(String(raw)); } catch { throw new ApiError(400, 'UNSAFE_ADDRESS', `${label} is not a web address.`); }
  if (u.username || u.password) throw new ApiError(400, 'UNSAFE_ADDRESS', `${label} must not hold a user name or password; save the key in its own box.`);
  // The server's owner (never a company) may allow this server's own network, for a model run on
  // the same machine or office network (an Ollama server), or a test provider. Off by default.
  if (privateAllowed()) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ApiError(400, 'UNSAFE_ADDRESS', `${label} must start with https:// or http://.`);
    return;
  }
  if (u.protocol !== 'https:') throw new ApiError(400, 'UNSAFE_ADDRESS', `${label} must start with https://.`);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const refuse = () => new ApiError(400, 'UNSAFE_ADDRESS', `${label} points at this server or a private network, which MangoFlo does not call for a company.`);
  if (LOCAL_NAMES.test(host)) throw refuse();
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw refuse();
    return;
  }
  let found;
  try { found = await lookup(host, 3000); } catch { return; }
  if (found.some((r) => isPrivateIp(r.address))) throw refuse();
}
