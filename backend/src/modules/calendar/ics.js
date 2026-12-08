/**
 * Minimal iCalendar (RFC 5545) writer for the personal reminders feed.
 * Times are written in UTC; dates and times in the CRM are India time (UTC+5:30, no DST).
 */
const IST_MIN = 330;

const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Fold content lines at 75 octets (continuation lines start with a space). */
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + (start === 0 ? 75 : 74), bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1; // never split a UTF-8 character
    parts.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
  }
  return parts.join('\r\n ');
}

const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** "2026-12-08" + "10:00" (India time) → 20261208T043000Z */
export const utcOf = (ymd, hhmm) => stamp(new Date(Date.parse(`${ymd}T${hhmm}:00Z`) - IST_MIN * 6e4));
const dateOnly = (ymd) => ymd.replace(/-/g, '');
const nextDay = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 864e5).toISOString().slice(0, 10).replace(/-/g, '');

/**
 * events: [{ uid, title, date: 'YYYY-MM-DD', time?: 'HH:MM', minutes?, description?, url?, done? }]
 */
export function buildCalendar({ name, events, now = new Date() }) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM//Reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(name)}`, 'X-WR-TIMEZONE:Asia/Kolkata', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp(now)}`);
    if (e.time) {
      const start = Date.parse(`${e.date}T${e.time}:00Z`) - IST_MIN * 6e4;
      lines.push(`DTSTART:${stamp(new Date(start))}`, `DTEND:${stamp(new Date(start + (e.minutes || 30) * 6e4))}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${dateOnly(e.date)}`, `DTEND;VALUE=DATE:${nextDay(e.date)}`);
    }
    lines.push(`SUMMARY:${esc((e.done ? '✓ ' : '') + e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.url) lines.push(`URL:${esc(e.url)}`);
    if (e.done) lines.push('STATUS:CONFIRMED', 'TRANSP:TRANSPARENT');
    else if (e.time) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, 'TRIGGER:-PT10M', 'END:VALARM');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
