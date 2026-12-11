import { User } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { setSetting } from '../../services/settings.service.js';
import { HrProfile } from '../hr/models.js';
import { birthdayOn } from '../holidays/service.js';
import { BirthdayWish } from './model.js';
import { DEFAULTS, KEY, RECIPIENT_STATUS, companyName, fill, varsFor } from './service.js';

const TZ = 'Asia/Kolkata';
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const ist = (ymd, hm) => new Date(`${ymd}T${hm}:00+05:30`);
const valid = (d) => (d.endsWith('-02-29') ? d.replace('-02-29', '-02-28') : d);

/** The named demo people: one birthday today and one in three days. */
const named = (md) => ({
  admin: '1978-03-12', manager: '1984-07-21', leader: `1990-${md(3)}`, sales: '1995-02-09', sales2: '1997-10-30',
  tech: '1992-06-18', tech2: '1994-12-02', support: `1993-${md(0)}`, staff: '1988-05-27',
});
/** Everyone else (days from today): one more birthday today, a few in the coming weeks, the rest over the year. */
const OFFSETS = [0, 6, 11, 17, 24, 29, -20, -45, -75, -110, -150, -200, -260, -320, 40, 70, 100, 140, 180, 230, 270, 300];

/**
 * Demo data for Birthday Automation: a date of birth for every person in the demo company, the
 * automation switched on (09:00 India time, WhatsApp + email), and a year of delivery history.
 * The history rows are marked `sample`: the demo company has no mail relay or WhatsApp number,
 * so nothing was sent for them, and the page labels them as samples.
 */
export async function seedBirthdays({ ctx, users }) {
  const tenantId = ctx.tenantId;
  const today = localDate(TZ);
  const y = Number(today.slice(0, 4));
  const md = (n) => addDays(today, n).slice(5);

  const dobs = new Map();
  for (const [k, d] of Object.entries(named(md))) if (users?.[k]) dobs.set(String(users[k]._id), valid(d));
  const others = await User.find({ tenantId, status: { $in: RECIPIENT_STATUS }, _id: { $nin: [...dobs.keys()] } }).sort({ createdAt: 1, _id: 1 }).select('_id');
  const kept = new Map((await HrProfile.find({ tenantId, userId: { $in: others.map((u) => u._id) }, dob: { $type: 'string' } }).select('userId dob')).map((p) => [String(p.userId), p.dob]));
  others.forEach((u, i) => dobs.set(String(u._id), kept.get(String(u._id)) || valid(`${1984 + ((i * 5) % 17)}-${md(OFFSETS[i % OFFSETS.length])}`)));
  for (const [userId, dob] of dobs) await HrProfile.findOneAndUpdate({ tenantId, userId }, { $set: { dob } }, { upsert: true, setDefaultsOnInsert: true });

  await setSetting(ctx, KEY, { enabled: true, time: DEFAULTS.time, timezone: TZ, channels: { whatsapp: true, email: true } });

  // A year of history: each birthday up to today, on WhatsApp and by email, with a few realistic failures.
  const people = await User.find({ tenantId, _id: { $in: [...dobs.keys()] } }).select('name email phone');
  const company = await companyName(ctx);
  const rows = [];
  people.forEach((u, i) => {
    const dob = dobs.get(String(u._id));
    const date = birthdayOn(y, dob) <= today ? birthdayOn(y, dob) : birthdayOn(y - 1, dob);
    const text = fill(DEFAULTS.message, varsFor(u, company));
    const at = ist(date, `09:0${i % 6}`);
    const base = { tenantId, userId: u._id, name: u.name, date, attempts: 1, sample: true, createdAt: at, updatedAt: at };
    const emailFails = i % 7 === 3;
    rows.push({ ...base, channel: 'email', to: u.email, preview: text.slice(0, 300), ...(emailFails ? { status: 'failed', error: 'The mail server did not accept it: 550 5.1.1 Mailbox unavailable' } : { status: 'sent', sentAt: at }) });
    const waFails = !u.phone || i % 9 === 5;
    rows.push({ ...base, channel: 'whatsapp', to: u.phone || null, preview: `Dear ${varsFor(u, company).first_name}, wishing you a wonderful birthday filled with happiness, success and beautiful memories.`,
      ...(!u.phone ? { status: 'failed', error: 'No mobile number on their account (Team → Edit member)' }
        : waFails ? { status: 'failed', error: 'WhatsApp did not accept it: (#131026) Message undeliverable' } : { status: 'sent', sentAt: at }) });
  });
  try {
    await BirthdayWish.insertMany(rows, { ordered: false, timestamps: false });
  } catch (e) {
    if (e?.code !== 11000 && !e?.writeErrors?.every((w) => w.code === 11000)) throw e; // seeded before
  }
}
