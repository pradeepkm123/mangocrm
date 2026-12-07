/** Great-circle distance in kilometres (haversine). */
export function haversineKm(a, b) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

/** Total length of a track (points in time order). */
export function pathKm(points) {
  let km = 0;
  for (let i = 1; i < points.length; i++) km += haversineKm(points[i - 1], points[i]);
  return km;
}

/**
 * Filter a batch of GPS fixes before it joins a day's track.
 *  - dropped: worse accuracy than `minAccuracyM`, outside the day, out of order, or a jump that
 *    would need more than `maxSpeedKmh` from the previous accepted fix (GPS glitches);
 *  - skipped: good fixes that moved less than the noise floor (standing still) — not stored,
 *    but they still count as "last seen";
 *  - accepted: stored, and their distance is added to the day.
 * `prev` is the last accepted fix of the day (or the start point).
 */
export function filterTrack(prev, points, { minAccuracyM = 100, maxSpeedKmh = 150, notBefore, now = new Date() } = {}) {
  const accepted = [];
  let dropped = 0, skipped = 0, km = 0, lastSeen = null;
  let last = prev ? { lat: prev.lat, lng: prev.lng, at: new Date(prev.at) } : null;
  const sorted = [...points].map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), acc: Math.round(Number(p.accuracy ?? p.acc ?? 0)), at: new Date(p.at) }))
    .sort((a, b) => a.at - b.at);
  const latest = now.getTime() + 2 * 60_000; // allow small clock drift on phones
  for (const p of sorted) {
    const bad = !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180 || Number.isNaN(p.at.getTime());
    if (bad || p.acc > minAccuracyM || p.at.getTime() > latest || (notBefore && p.at < new Date(notBefore.getTime() - 60_000))) { dropped++; continue; }
    if (last && p.at <= last.at) { dropped++; continue; }
    if (!last) { accepted.push(p); last = p; lastSeen = p; continue; }
    const d = haversineKm(last, p);
    const hours = (p.at - last.at) / 3_600_000;
    if (d > 0.2 && d / hours > maxSpeedKmh) { dropped++; continue; }
    lastSeen = p;
    const noise = Math.max(15, Math.min(p.acc || 0, 50)) / 1000; // km
    if (d < noise) { skipped++; continue; }
    accepted.push(p);
    km += d;
    last = p;
  }
  return { accepted, dropped, skipped, km, lastSeen };
}

/** Keep at most `max` points of a track for drawing (always keeps the first and last). */
export function downsample(points, max = 500) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}
