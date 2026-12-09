/**
 * Google Maps links on service tickets ("Google Maps link" in the new-ticket form).
 *
 * Only https links on Google Maps hosts are accepted, so a ticket never carries some other link
 * that a technician would open as "the customer's location".
 */
const HOSTS = [/^(www\.)?google\.[a-z.]{2,8}$/, /^maps\.google\.[a-z.]{2,8}$/, /^maps\.app\.goo\.gl$/, /^goo\.gl$/];

/** True for https links to Google Maps (google.<tld>/maps…, maps.google.<tld>, maps.app.goo.gl, goo.gl/maps). */
export function isMapsLink(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (!HOSTS.some((rx) => rx.test(host))) return false;
  if (host === 'goo.gl') return u.pathname.startsWith('/maps');
  if (/^(www\.)?google\./.test(host)) return u.pathname.startsWith('/maps');
  return true;
}

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';
// The place's own pin first ("!3d…!4d…"), then a pin in the query, then the map's centre ("@lat,lng").
const PATTERNS = [
  new RegExp(`!3d${NUM}!4d${NUM}`),
  new RegExp(`[?&](?:q|query|ll|destination|daddr|center)=(?:loc:)?${NUM}\\s*,\\s*\\+?${NUM}`),
  new RegExp(`/(?:place|search|dir/[^/]*)/${NUM}\\s*,\\s*\\+?${NUM}`),
  new RegExp(`@${NUM},${NUM}`),
];

/**
 * The latitude and longitude written in a Google Maps link, or null. Short share links
 * (maps.app.goo.gl/…) carry no coordinates: they are kept as a link, with no map pin.
 */
export function coordsFromMapsLink(value) {
  if (!value) return null;
  let text = value;
  try {
    text = decodeURIComponent(value);
  } catch {
    // A malformed escape: read the link as written.
  }
  for (const rx of PATTERNS) {
    const m = text.match(rx);
    if (!m) continue;
    const lat = Number(m[1]), lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) return { lat, lng };
  }
  return null;
}
