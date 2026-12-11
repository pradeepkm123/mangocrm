import { User } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { HrProfile } from '../hr/models.js';
import { birthdayOn } from '../holidays/service.js';
import { systemCtx } from '../whatsapp/config.js';
import { BirthdayWish } from './model.js';
import { CHANNELS, RECIPIENT_STATUS, companyName, deliver, loadAutomation, varsFor } from './service.js';

const hm = (now, tz) => now.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * Birthday Automation, run every minute per company. From the sending time on the day (company
 * time zone), each person whose birthday it is gets "Happy birthday" in the app and the wish on
 * every channel that is switched on, and every other active person a heads-up. The birthday is
 * claimed on the HR profile before anything goes out, and each channel has one history row, so
 * overlapping runs or restarts never send twice.
 */
export async function runBirthdayAutomation({ tenantId, now = new Date() }) {
  const ctx = systemCtx(tenantId, 'Birthday wishes');
  const s = await loadAutomation(ctx);
  if (!s.enabled) return { wished: 0, sent: 0, failed: 0 };
  const today = localDate(s.timezone, now);
  if (hm(now, s.timezone) < s.time) return { wished: 0, sent: 0, failed: 0 };

  const mmdd = today.slice(5);
  const ends = mmdd === '02-28' ? ['02-28', '02-29'] : [mmdd];
  const due = (await HrProfile.find({ tenantId, dob: { $regex: `-(${ends.join('|')})$` }, birthdayWishedOn: { $ne: today } }).select('_id userId dob'))
    .filter((p) => birthdayOn(Number(today.slice(0, 4)), p.dob) === today);
  if (!due.length) return { wished: 0, sent: 0, failed: 0 };

  const everyone = await User.find({ tenantId, status: { $in: RECIPIENT_STATUS } }).select('_id name email phone status');
  const byId = new Map(everyone.map((u) => [String(u._id), u]));
  const company = await companyName(ctx);
  let wished = 0, sent = 0, failed = 0;
  for (const { _id, userId } of due) {
    const person = byId.get(String(userId));
    if (!person) continue; // no wishes for someone who has left
    const claimed = await HrProfile.findOneAndUpdate({ tenantId, _id, birthdayWishedOn: { $ne: today } }, { $set: { birthdayWishedOn: today } });
    if (!claimed) continue;
    wished++;
    const first = varsFor(person, company).first_name;
    if (person.status === 'active') await notify(tenantId, person._id, { type: 'birthday.wish', title: `Happy birthday, ${first}!`, body: 'Wishing you a wonderful year ahead — from all of us.', link: '/holidays' });
    for (const u of everyone) {
      if (u.status === 'active' && String(u._id) !== String(person._id)) await notify(tenantId, u._id, { type: 'birthday.today', title: `${person.name}’s birthday today`, body: 'Send your wishes in the team chat.', link: '/chat' });
    }
    for (const channel of CHANNELS.filter((c) => s.channels[c])) {
      let row;
      try {
        row = await BirthdayWish.create({ tenantId, userId: person._id, name: person.name, date: today, channel, status: 'sending' });
      } catch (e) {
        if (e?.code === 11000) continue; // this channel was already tried for this birthday
        throw e;
      }
      await deliver(ctx, s, { person, company, row });
      if (row.status === 'sent') sent++;
      else failed++;
    }
  }
  if (wished) emitToTenant(tenantId, 'changed', { entity: 'birthdays' });
  return { wished, sent, failed };
}
