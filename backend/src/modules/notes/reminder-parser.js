/**
 * Turns a spoken or typed reminder into { title, date, time }.
 *   "remind me tomorrow at 5 pm to call Suresh"  → { title: 'Call Suresh', date: <tomorrow>, time: '17:00' }
 *   "naalai kaalai 10 mani bank visit"            → { title: 'Bank visit', date: <tomorrow>, time: '10:00' }
 *   "kal shaam 6 baje Ravi ko payment yaad dilao" → { date: <tomorrow>, time: '18:00', … }
 * Deterministic rules only (no AI): English plus common Tamil and Hindi words in both
 * Latin and native script, which is what browser speech recognition returns for ta-IN / hi-IN.
 * `now` is a Date; dates are computed in Asia/Kolkata.
 */
const IST_OFFSET_MIN = 330;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, a: 1, an: 1 };

const istParts = (d) => {
  const t = new Date(d.getTime() + IST_OFFSET_MIN * 60000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), dow: t.getUTCDay(), hh: t.getUTCHours(), mm: t.getUTCMinutes() };
};
const ymdOf = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const addDaysYmd = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const pad = (n) => String(n).padStart(2, '0');

// Day words → offset in days. Native-script and transliterated Tamil/Hindi included.
const DAY_WORDS = [
  [/\bday after tomorrow\b|\bparson\b|\bparso\b|परसों|நாளை மறுநாள்|\bnaalai marunaal\b/i, 2],
  [/\btomorrow\b|\btmrw\b|\bnaalai\b|\bnalaiku\b|\bnaalaikku\b|நாளைக்கு|நாளை|\bkal\b|कल/i, 1],
  [/\btoday\b|\btonight\b|\binniku\b|\bindru\b|இன்னைக்கு|இன்று|\baaj\b|आज/i, 0],
];
// Part of day → default hour, and whether it shifts small hours to pm.
const PARTS = [
  [/\bmorning\b|\bkaalai\b|\bkalai\b|காலை|\bsubah\b|सुबह/i, 9, 'am'],
  [/\bafternoon\b|\bmadhiyam\b|மதியம்|\bdopahar\b|दोपहर/i, 14, 'pm'],
  [/\bevening\b|\bmaalai\b|\bsaayangalam\b|மாலை|\bshaam\b|\bsham\b|शाम/i, 18, 'pm'],
  [/\btonight\b|\bnight\b|\biravu\b|இரவு|\braat\b|रात/i, 20, 'pm'],
];

export function parseReminder(input, now = new Date()) {
  let text = ` ${String(input || '').replace(/\s+/g, ' ').trim()} `;
  if (!text.trim()) return { error: 'Say or type the reminder' };
  const p = istParts(now);
  const today = ymdOf(p.y, p.m, p.d);
  let date = null, hh = null, mm = 0, ampm = null, partHour = null;
  const cut = (re) => { text = text.replace(re, ' '); };

  // Leading filler: "remind me (to)", "set a reminder (to)", "reminder:".
  cut(/^\s*(please\s+)?(set\s+(a\s+)?reminder|remind\s+me|reminder)\s*(to|that|about|for|:)?\s/i);

  // Relative: "in 20 minutes", "in 2 hours", "in 3 days", "after 2 hours".
  const rel = text.match(/\b(?:in|after)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s+(minute|min|hour|hr|day|week)s?\b/i);
  if (rel) {
    const n = Number(rel[1]) || NUM_WORDS[rel[1].toLowerCase()] || 1;
    const unit = rel[2].toLowerCase();
    if (unit.startsWith('min') || unit.startsWith('h')) {
      const at = istParts(new Date(now.getTime() + n * (unit.startsWith('min') ? 60000 : 3600000)));
      date = ymdOf(at.y, at.m, at.d); hh = at.hh; mm = at.mm; ampm = '24';
    } else date = addDaysYmd(today, unit === 'week' ? n * 7 : n);
    cut(rel[0]);
  }

  // Named days.
  if (!date) for (const [re, n] of DAY_WORDS) { const m = text.match(re); if (m) { date = addDaysYmd(today, n); if (/tonight/i.test(m[0])) partHour = 20; cut(re); break; } }
  // "next week".
  if (!date && /\bnext week\b/i.test(text)) { date = addDaysYmd(today, 7); cut(/\bnext week\b/i); }
  // Weekdays: "on monday", "next friday".
  if (!date) {
    const wd = text.match(/\b(?:on\s+|next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
    if (wd) {
      const target = WEEKDAYS.indexOf(wd[1].toLowerCase());
      let diff = (target - p.dow + 7) % 7;
      if (diff === 0 || /^next/i.test(wd[0].trim())) diff = diff === 0 ? 7 : diff;
      date = addDaysYmd(today, diff); cut(wd[0]);
    }
  }
  // Explicit dates: 2026-12-24, 24/12(/2026), "24th december", "december 24", "on the 24th".
  if (!date) {
    let m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (m) { date = `${m[1]}-${m[2]}-${m[3]}`; cut(m[0]); }
    if (!date && (m = text.match(/\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/))) {
      const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : p.y;
      date = ymdOf(y, Number(m[2]) - 1, Number(m[1])); cut(m[0]);
      if (!m[3] && date < today) date = ymdOf(y + 1, Number(m[2]) - 1, Number(m[1]));
    }
    const mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
    if (!date && (m = text.match(new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${mon}\\b`, 'i')))) {
      date = ymdOf(p.y, MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), Number(m[1])); cut(m[0]);
      if (date < today) date = ymdOf(p.y + 1, MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), Number(m[1]));
    }
    if (!date && (m = text.match(new RegExp(`\\b(?:on\\s+)?${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i')))) {
      date = ymdOf(p.y, MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), Number(m[2])); cut(m[0]);
      if (date < today) date = ymdOf(p.y + 1, MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), Number(m[2]));
    }
    if (!date && (m = text.match(/\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i))) {
      let d = ymdOf(p.y, p.m, Number(m[1]));
      if (d < today) d = ymdOf(p.y, p.m + 1, Number(m[1]));
      date = d; cut(m[0]);
    }
  }

  // Part of day.
  for (const [re, h, ap] of PARTS) { if (re.test(text)) { partHour ??= h; ampm ??= ap; cut(re); break; } }

  // Clock time (unless a relative time already set it): "at 5", "5 pm", "5:30pm", "17:30", "noon", "5 mani", "5 baje".
  if (hh === null) {
    let m;
    if ((m = text.match(/\b(noon|midday)\b/i))) { hh = 12; mm = 0; ampm = '24'; cut(m[0]); }
    else if ((m = text.match(/\bmidnight\b/i))) { hh = 0; mm = 0; ampm = '24'; cut(m[0]); }
    else if ((m = text.match(/\b(?:at\s+|by\s+)?(\d{1,2})[:.](\d{2})\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*(?:mani|baje|बजे|மணி|o'?clock))?/i))) {
      hh = Number(m[1]); mm = Number(m[2]); if (m[3]) ampm = m[3][0].toLowerCase() === 'a' ? 'am' : 'pm'; else if (hh > 12) ampm = '24'; cut(m[0]);
    } else if ((m = text.match(/\b(?:at\s+|by\s+)?(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.|mani|baje|बजे|மணி|o'?clock)/i))) {
      hh = Number(m[1]); mm = 0; const s = m[2].toLowerCase(); if (s.startsWith('a')) ampm = 'am'; else if (s.startsWith('p')) ampm = 'pm'; cut(m[0]);
    } else if ((m = text.match(/\b(?:at|by)\s+(\d{1,2})\b(?!\s*(?:st|nd|rd|th|days?|weeks?|minutes?|hours?))/i))) {
      hh = Number(m[1]); mm = 0; cut(m[0]);
    }
  }
  if (hh !== null && ampm !== '24') {
    if (ampm === 'pm' && hh < 12) hh += 12;
    else if (ampm === 'am' && hh === 12) hh = 0;
    else if (!ampm && hh >= 1 && hh <= 7) hh += 12; // "at 5" during the working day means 5 pm
  }
  if (hh === null && partHour !== null) { hh = partHour; mm = 0; }
  if (hh !== null && (hh > 23 || mm > 59)) return { error: 'That time does not look right. Try "at 5:30 pm".' };
  const time = hh === null ? null : `${pad(hh)}:${pad(mm)}`;

  // No date: today if the time is still ahead, otherwise tomorrow.
  if (!date) date = time && time <= `${pad(p.hh)}:${pad(p.mm)}` ? addDaysYmd(today, 1) : today;

  const title = text
    .replace(/\b(to|that|about|for|on|at|by|the|ko|ku|kku|ah|la)\s*$/i, ' ')
    .replace(/^\s*(to|that|about|for|on|at|by|and|then)\b/i, ' ')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/[\s,.;:–-]+$/g, '')
    .replace(/^[\s,.;:–-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) return { error: 'What should the reminder say? For example: "tomorrow at 10 call the bank".' };
  return { title: title.charAt(0).toUpperCase() + title.slice(1), date, time };
}
