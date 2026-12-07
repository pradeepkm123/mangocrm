import { localDate } from '../../services/helpers.js';
import { HrProfile } from '../hr/models.js';
import { Holiday } from './model.js';

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** This year's holiday list and team dates of birth for the demo organization. */
export async function seedHolidays({ ctx, users }) {
  const today = localDate('Asia/Kolkata');
  const y = Number(today.slice(0, 4));
  const days = [
    [`${y}-01-01`, "New Year's Day", 'special', false, 'Wishing you a happy and successful new year!'],
    [`${y}-01-15`, 'Pongal', 'festival', true, 'Happy Pongal! May this harvest festival bring joy to your home.'],
    [`${y}-01-26`, 'Republic Day', 'government', true, 'Happy Republic Day!'],
    [`${y}-04-14`, 'Tamil New Year', 'government', true, 'Puthandu vazhthukkal!'],
    [`${y}-05-01`, 'May Day', 'government', true, 'Thank you for everything you do. Happy May Day!'],
    [`${y}-08-15`, 'Independence Day', 'government', true, 'Happy Independence Day!'],
    [`${y}-09-01`, 'Company Foundation Day', 'special', false, 'Another year together — thank you, team!'],
    [`${y}-10-02`, 'Gandhi Jayanti', 'government', true],
    [`${y}-12-25`, 'Christmas', 'festival', true, 'Merry Christmas to you and your family!'],
  ];
  if (y === 2026) days.push(['2026-11-08', 'Deepavali', 'festival', true, 'Happy Deepavali! Have a safe and bright festival.']);
  await Holiday.insertMany(days.map(([date, name, kind, isHoliday, greeting]) => ({ tenantId: ctx.tenantId, date, name, kind, isHoliday, greeting, createdBy: ctx.userId })));

  // Dates of birth: one birthday today and one in a few days so the page has something to show.
  const md = (offset) => addDays(today, offset).slice(5);
  const dob = {
    admin: '1978-03-12', manager: '1984-07-21', leader: `1990-${md(3)}`, sales: '1995-02-09', sales2: '1997-10-30',
    tech: '1992-06-18', tech2: '1994-12-02', support: `1993-${md(0)}`, staff: '1988-05-27',
  };
  for (const [k, d] of Object.entries(dob)) {
    const valid = d.endsWith('02-29') ? d.replace('02-29', '02-28') : d;
    await HrProfile.findOneAndUpdate({ tenantId: ctx.tenantId, userId: users[k]._id }, { $set: { dob: valid } }, { upsert: true, setDefaultsOnInsert: true });
  }
}
