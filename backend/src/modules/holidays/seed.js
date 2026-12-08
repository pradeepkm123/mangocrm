import { localDate } from '../../services/helpers.js';
import { HrProfile } from '../hr/models.js';
import { Branch } from '../branches/index.js';
import { Holiday } from './model.js';

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const pad = (n) => String(n).padStart(2, '0');

/** Easter Sunday (Gregorian computus). */
export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}

/** The n-th Sunday of a month (1-based). */
export function nthSunday(y, month, n) {
  const first = `${y}-${pad(month)}-01`;
  const dow = new Date(`${first}T00:00:00Z`).getUTCDay();
  return addDays(first, ((7 - dow) % 7) + (n - 1) * 7);
}

/**
 * Festivals that follow the lunar (or Tamil solar) calendar move every year. Dates are the
 * expected Tamil Nadu dates; the state notifies the final list each year, so check and edit
 * them on the Holidays page. Years not listed get only the fixed-date days.
 */
const LUNAR = {
  2025: {
    pongal: '01-14', thaipusam: '02-11', shivaratri: '02-26', holi: '03-14', ugadi: '03-30', ramzan: '03-31', mahavir: '04-10', bakrid: '06-07',
    muharram: '07-06', rakhi: '08-09', krishna: '08-16', vinayakar: '08-27', onam: '09-05', milad: '09-05', ayudha: '10-01', vijaya: '10-02', deepavali: '10-20', karthigai: '12-03',
  },
  2026: {
    pongal: '01-15', thaipusam: '02-01', shivaratri: '02-15', holi: '03-04', ugadi: '03-19', ramzan: '03-21', mahavir: '03-31', bakrid: '05-28',
    muharram: '06-26', onam: '08-26', milad: '08-26', rakhi: '08-28', krishna: '09-04', vinayakar: '09-14', ayudha: '10-19', vijaya: '10-20', deepavali: '11-08', karthigai: '11-24',
  },
  2027: {
    pongal: '01-15', thaipusam: '01-22', shivaratri: '03-06', ramzan: '03-10', holi: '03-22', ugadi: '04-07', mahavir: '04-18', bakrid: '05-17',
    muharram: '06-15', milad: '08-14', rakhi: '08-17', krishna: '08-25', vinayakar: '09-04', onam: '09-12', ayudha: '10-08', vijaya: '10-09', deepavali: '10-29', karthigai: '12-12',
  },
};

// [key, name, kind, office holiday, emoji, wish]
const MOVING = [
  ['thaipusam', 'Thai Poosam', 'government', false, '🙏', 'Wishing you a peaceful Thai Poosam.'],
  ['shivaratri', 'Maha Shivaratri', 'festival', false, '🔱', 'Wishing you a blessed Maha Shivaratri.'],
  ['holi', 'Holi', 'festival', false, '🎨', 'Happy Holi! Have a colourful day.'],
  ['ugadi', 'Telugu New Year (Ugadi)', 'government', false, '🌿', 'Ugadi greetings to you and your family!'],
  ['ramzan', 'Ramzan (Eid ul-Fitr)', 'festival', true, '🌙', 'Eid Mubarak! Wishing you peace and happiness.'],
  ['mahavir', 'Mahaveer Jayanthi', 'government', false, '🙏'],
  ['bakrid', 'Bakrid (Eid ul-Adha)', 'festival', true, '🌙', 'Eid Mubarak to you and your loved ones.'],
  ['muharram', 'Muharram', 'government', false, '🌙'],
  ['rakhi', 'Raksha Bandhan', 'festival', false, '🧵', 'Happy Raksha Bandhan!'],
  ['onam', 'Onam', 'festival', false, '🌼', 'Happy Onam! May the season bring plenty.'],
  ['milad', 'Milad-un-Nabi', 'government', false, '🌙'],
  ['krishna', 'Krishna Jayanthi', 'government', false, '🪈', 'Happy Krishna Jayanthi!'],
  ['vinayakar', 'Vinayakar Chathurthi', 'festival', true, '🐘', 'Happy Vinayakar Chathurthi! May every new start go smoothly.'],
  ['ayudha', 'Ayutha Pooja', 'festival', true, '🔧', 'Happy Ayutha Pooja! Thank you for the work your hands and tools do every day.'],
  ['vijaya', 'Vijaya Dasami', 'festival', true, '🏹', 'Happy Vijaya Dasami! A good day to begin something new.'],
  ['deepavali', 'Deepavali', 'festival', true, '🪔', 'Happy Deepavali! Have a safe and bright festival.'],
  ['karthigai', 'Karthigai Deepam', 'festival', false, '🪔', 'Happy Karthigai Deepam! May the lamps light up your home.'],
];

// [MM-DD, name, kind, office holiday, emoji, wish]
const FIXED = [
  ['01-01', "New Year's Day", 'government', true, '🎉', 'Happy New Year! Thank you for a great year — here is to the next one.'],
  ['01-26', 'Republic Day', 'government', true, '🇮🇳', 'Happy Republic Day!'],
  ['03-08', "Women's Day", 'special', false, '💐', 'Happy Women’s Day to every woman on our team!'],
  ['04-14', 'Tamil New Year & Dr. Ambedkar Jayanthi', 'government', true, '🌸', 'Puthandu vazhthukkal! Happy Tamil New Year.'],
  ['05-01', 'May Day', 'government', true, '🛠️', 'Thank you for everything you do. Happy May Day!'],
  ['06-05', 'World Environment Day', 'special', false, '🌱', 'Plant something today, however small.'],
  ['08-15', 'Independence Day', 'government', true, '🇮🇳', 'Happy Independence Day!'],
  ['09-01', 'Company Foundation Day', 'special', false, '🏢', 'Another year together — thank you, team!'],
  ['09-05', "Teachers' Day", 'special', false, '🍎', 'Thank you to everyone who teaches and guides others on the team.'],
  ['10-02', 'Gandhi Jayanthi', 'government', true, '🕊️'],
  ['11-14', "Children's Day", 'special', false, '🎈', 'Happy Children’s Day to our team’s little ones!'],
  ['12-25', 'Christmas', 'festival', true, '🎄', 'Merry Christmas to you and your family!'],
  ['12-31', "New Year's Eve", 'special', false, '🥂', 'Last working day of the year — thank you for all of it.'],
];

/** A year's days for a Tamil Nadu office: government holidays, festivals and special days. */
export function yearDays(y) {
  const t = LUNAR[y] || {};
  const pongal = `${y}-${t.pongal || '01-15'}`;
  const days = [
    [addDays(pongal, -1), 'Bhogi', 'festival', false, '🔥', 'Happy Bhogi! Out with the old, in with the new.'],
    [pongal, 'Pongal', 'festival', true, '🌾', 'Happy Pongal! May this harvest festival bring joy to your home.'],
    [addDays(pongal, 1), 'Thiruvalluvar Day', 'government', true, '📜', 'Happy Mattu Pongal and Thiruvalluvar Day!'],
    [addDays(pongal, 2), 'Uzhavar Thirunal', 'government', false, '🐄', 'Thank you to the farmers who feed us all.'],
    [addDays(easter(y), -2), 'Good Friday', 'government', true, '✝️'],
    [easter(y), 'Easter', 'festival', false, '🐣', 'Happy Easter!'],
    [nthSunday(y, 5, 2), "Mother's Day", 'special', false, '💝', 'Happy Mother’s Day to all the mothers on our team!'],
    [nthSunday(y, 6, 3), "Father's Day", 'special', false, '👔', 'Happy Father’s Day to all the fathers on our team!'],
    [nthSunday(y, 8, 1), 'Friendship Day', 'special', false, '🤝', 'Happy Friendship Day!'],
    ...FIXED.map(([md, ...rest]) => [`${y}-${md}`, ...rest]),
    ...MOVING.filter(([key]) => t[key]).map(([key, ...rest]) => [`${y}-${t[key]}`, ...rest]),
  ];
  return days.sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * This year's and next year's holiday list and team dates of birth for the demo organization.
 * Safe to run again: days already on the list (same date and name) are skipped.
 */
export async function seedHolidays({ ctx, users }) {
  const today = localDate('Asia/Kolkata');
  const y = Number(today.slice(0, 4));
  const days = [...yearDays(y), ...yearDays(y + 1)];
  const existing = await Holiday.find({ tenantId: ctx.tenantId, date: { $gte: `${y}-01-01`, $lte: `${y + 1}-12-31` } }).select('date name');
  const have = new Set(existing.map((h) => `${h.date}|${h.name.toLowerCase()}`));
  const docs = days
    .filter(([date, name]) => !have.has(`${date}|${name.toLowerCase()}`))
    .map(([date, name, kind, isHoliday, emoji, greeting]) => ({ tenantId: ctx.tenantId, date, name, kind, isHoliday, emoji, greeting, createdBy: ctx.userId }));

  // An organization with branches gets one local office holiday for its first branch.
  const branch = await Branch.findOne({ tenantId: ctx.tenantId }).sort({ name: 1 }).select('_id name');
  if (branch) {
    const date = `${y + 1}-03-02`;
    const name = `${branch.name} local holiday`.slice(0, 100);
    if (!have.has(`${date}|${name.toLowerCase()}`)) docs.push({ tenantId: ctx.tenantId, date, name, kind: 'special', isHoliday: true, emoji: '📍', greeting: `${branch.name} office is closed today.`.slice(0, 300), branchId: branch._id, createdBy: ctx.userId });
  }
  if (docs.length) await Holiday.insertMany(docs);

  // Dates of birth: one birthday today and one in a few days so the page has something to show.
  const md = (offset) => addDays(today, offset).slice(5);
  const dob = {
    admin: '1978-03-12', manager: '1984-07-21', leader: `1990-${md(3)}`, sales: '1995-02-09', sales2: '1997-10-30',
    tech: '1992-06-18', tech2: '1994-12-02', support: `1993-${md(0)}`, staff: '1988-05-27',
  };
  for (const [k, d] of Object.entries(dob)) {
    if (!users?.[k]) continue;
    const valid = d.endsWith('02-29') ? d.replace('02-29', '02-28') : d;
    await HrProfile.findOneAndUpdate({ tenantId: ctx.tenantId, userId: users[k]._id }, { $set: { dob: valid } }, { upsert: true, setDefaultsOnInsert: true });
  }
}
