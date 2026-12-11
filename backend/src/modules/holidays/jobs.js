import { User } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { notify } from '../../services/notification.service.js';
import { HrProfile } from '../hr/models.js';
import { Holiday } from './model.js';
import { birthdayOn } from './service.js';

const TZ = 'Asia/Kolkata';
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const hm = (now) => now.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtDay = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** When the greeting goes out on the day, and when the office-holiday reminder goes out the evening before (IST). */
export const WISH_AFTER = '08:00';
export const REMIND_AFTER = '17:00';

/** Active people a day applies to: everyone, or only the day's branch. */
async function recipients(tenantId, h) {
  const users = await User.find({ tenantId, status: 'active', ...(h.branchId ? { branchId: h.branchId } : {}) }).select('_id');
  return users.map((u) => u._id);
}

/**
 * Greeting on the day (any day with a wish, and every office holiday) and a reminder the evening
 * before an office holiday. Each day is claimed atomically before sending, so overlapping runs
 * or restarts never send twice.
 */
export async function runGreetings({ tenantId, now = new Date() }) {
  const today = localDate(TZ, now);
  const time = hm(now);
  let wished = 0, reminded = 0;

  if (time >= WISH_AFTER) {
    const due = await Holiday.find({ tenantId, date: today, wishSentAt: null, $or: [{ isHoliday: true }, { greeting: { $nin: [null, ''] } }] }).select('_id');
    for (const { _id } of due) {
      const h = await Holiday.findOneAndUpdate({ tenantId, _id, date: today, wishSentAt: null }, { $set: { wishSentAt: now } }, { returnDocument: 'after' });
      if (!h) continue;
      const title = `${h.emoji ? `${h.emoji} ` : ''}${h.name}`;
      const body = h.greeting || (h.isHoliday ? 'The office is closed today. Enjoy the day!' : `Today is ${h.name}.`);
      for (const uid of await recipients(tenantId, h)) await notify(tenantId, uid, { type: 'holiday.wish', title, body, link: '/holidays' });
      wished++;
    }
  }

  if (time >= REMIND_AFTER) {
    const tomorrow = addDays(today, 1);
    const due = await Holiday.find({ tenantId, date: tomorrow, isHoliday: true, reminderSentAt: null }).select('_id');
    for (const { _id } of due) {
      const h = await Holiday.findOneAndUpdate({ tenantId, _id, date: tomorrow, isHoliday: true, reminderSentAt: null }, { $set: { reminderSentAt: now } }, { returnDocument: 'after' });
      if (!h) continue;
      for (const uid of await recipients(tenantId, h)) {
        await notify(tenantId, uid, {
          type: 'holiday.reminder', title: `Office closed tomorrow: ${h.emoji ? `${h.emoji} ` : ''}${h.name}`,
          body: `${fmtDay(tomorrow)} is an office holiday. Attendance shows Holiday, not absent.`, link: '/holidays',
        });
      }
      reminded++;
    }
  }
  return { wished, reminded };
}

/**
 * Birthday wishes from the wish time on the day (IST): the person gets a happy birthday and every
 * other active person in the company a heads-up. Dates of birth come from the HR profile; each
 * birthday is claimed atomically before sending, so overlapping runs or restarts never send twice.
 */
export async function runBirthdays({ tenantId, now = new Date() }) {
  const today = localDate(TZ, now);
  if (hm(now) < WISH_AFTER) return { wished: 0 };
  const mmdd = today.slice(5);
  const ends = mmdd === '02-28' ? ['02-28', '02-29'] : [mmdd];
  const due = (await HrProfile.find({ tenantId, dob: { $regex: `-(${ends.join('|')})$` }, birthdayWishedOn: { $ne: today } }).select('_id userId dob'))
    .filter((p) => birthdayOn(Number(today.slice(0, 4)), p.dob) === today);
  if (!due.length) return { wished: 0 };

  const everyone = await User.find({ tenantId, status: 'active' }).select('_id name');
  const byId = new Map(everyone.map((u) => [String(u._id), u]));
  let wished = 0;
  for (const { _id, userId } of due) {
    const person = byId.get(String(userId));
    if (!person) continue; // no wishes for someone who has left
    const claimed = await HrProfile.findOneAndUpdate({ tenantId, _id, birthdayWishedOn: { $ne: today } }, { $set: { birthdayWishedOn: today } });
    if (!claimed) continue;
    const first = person.name.split(/\s+/)[0];
    await notify(tenantId, person._id, { type: 'birthday.wish', title: `Happy birthday, ${first}!`, body: 'Wishing you a wonderful year ahead — from all of us.', link: '/holidays' });
    for (const u of everyone) {
      if (String(u._id) !== String(person._id)) await notify(tenantId, u._id, { type: 'birthday.today', title: `${person.name}’s birthday today`, body: 'Send your wishes in the team chat.', link: '/chat' });
    }
    wished++;
  }
  return { wished };
}
