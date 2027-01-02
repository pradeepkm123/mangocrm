import mongoose from 'mongoose';
import { User, Role, Service, Lead, Task, Payment, Notification } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { judge } from '../../services/notification-guard.js';
import { pathOf } from '../../services/notification-rules.js';

/**
 * Demo data for the bell: two weeks of notifications for every member of the demo organization,
 * built from the records that really exist in it (tickets, leads, payments, to-dos, leave, salary
 * advances, holidays and team chat). Every notification links to its record. Types and wording
 * follow the ones the app sends itself, so the bell shows them with the same icons.
 *
 * Nothing here claims a message went through WhatsApp, mail or push: those only come from the
 * real providers.
 */
const MIN = 60_000;
const DAY = 1440 * MIN;
const WINDOW = 14 * DAY;
const PER_USER = 22;
const UNREAD = 5;
/** Minutes back for notifications whose record has no natural time in the past two weeks. */
const SLOTS = [20, 38, 55, 80, 115, 170, 240, 330, 470, 650, 900, 1300, 1700, 2300, 2900, 3700, 4600, 5800, 7100, 8600, 10100, 11800, 13500, 15300, 17200, 19000].map((m) => m * MIN);

const model = (name) => mongoose.models[name] || null;
const rs = (paise) => `₹${Math.round((paise || 0) / 100).toLocaleString('en-IN')}`;
const ist = (ymd, hm = '09:00') => new Date(`${ymd}T${hm}:00+05:30`);
const shortDay = (ymd) => new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const weekDay = (ymd) => new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const leadName = (l) => [l.firstName, l.lastName].filter(Boolean).join(' ') + (l.company ? ` (${l.company})` : '');
const when = (r) => (r.from === r.to ? shortDay(r.from) : `${shortDay(r.from)} – ${shortDay(r.to)}`);
const plusDays = (ymd, n) => localDate('Asia/Kolkata', new Date(ist(ymd, '12:00').getTime() + n * DAY));

/**
 * `only` (a user id) fills the bell of that one person, for someone who joins after the demo was made
 * (the platform owner, scripts/demo-owner.js); everyone else's is left as it is. The full run leaves
 * the platform owner out.
 */
export async function seedNotifications({ tenant, now = new Date(), only = null }) {
  const tenantId = tenant._id;
  const today = localDate('Asia/Kolkata', now);
  const inWindow = (at) => at instanceof Date && !Number.isNaN(at.getTime()) && at < now - MIN && now - at < WINDOW;
  const people = { platformRole: { $ne: 'superadmin' } };

  const [users, roles] = await Promise.all([
    User.find({ tenantId, status: 'active', ...(only ? { $or: [people, { _id: only }] } : people) }).select('name roleId branchId managerId').lean(),
    Role.find({ tenantId }).select('permissions scope').lean(),
  ]);
  if (!users.length) return 0;
  const permsOf = new Map(roles.map((r) => [String(r._id), new Set(r.permissions || [])]));
  const withPerm = (p) => users.filter((u) => permsOf.get(String(u.roleId))?.has(p));
  // As in the app: a record's notices go to people of its branch and to organization-wide roles.
  const wide = new Set(roles.filter((r) => r.scope === 'all').map((r) => String(r._id)));
  const sees = (u, branchId) => !branchId || !u.branchId || wide.has(String(u.roleId)) || String(u.branchId) === String(branchId);
  const known = new Set(only ? [String(only)] : users.map((u) => String(u._id)));

  // userId → category → notifications. Categories are interleaved so each person sees a mix.
  const byUser = new Map();
  const add = (userId, category, n) => {
    const k = String(userId || '');
    if (!known.has(k)) return;
    if (!byUser.has(k)) byUser.set(k, new Map());
    const cats = byUser.get(k);
    if (!cats.has(category)) cats.set(category, []);
    cats.get(category).push(n);
  };

  // ---------- Service tickets and jobs ----------
  const office = withPerm('services.assign');
  const services = await Service.find({ tenantId }).sort({ ticketNo: -1 }).limit(40)
    .populate([{ path: 'customerId', select: 'name company' }, { path: 'technicianId', select: 'name' }]).lean();
  const payments = await Payment.find({ tenantId, serviceId: { $ne: null } }).select('serviceId amount mode').lean();
  const paid = new Map(payments.map((p) => [String(p.serviceId), p]));
  for (const s of services) {
    const tech = s.technicianId;
    if (!tech?.name) continue;
    const who = s.customerId?.company || s.customerId?.name || 'the customer';
    const link = `/services/${s._id}`;
    const no = `#${s.ticketNo}`;
    const toOffice = (n) => office.filter((u) => String(u._id) !== String(tech._id) && sees(u, s.branchId)).forEach((u) => add(u._id, 'work', n));
    if (['In Progress', 'Work Pending', 'Awaiting Payment', 'Resolved'].includes(s.status)) {
      toOffice({ type: 'service.started', title: 'Work started', body: `${tech.name} started ${no} (${who}).`, link });
    }
    if (s.status === 'Work Pending') toOffice({ type: 'service.paused', title: 'Work paused', body: `${tech.name} paused ${no} (${who}) — waiting for parts or the customer.`, link });
    if (s.status === 'Awaiting Payment') toOffice({ type: 'service.done', title: 'Work done — payment pending', body: `${tech.name} finished ${no} (${who}). ${rs(s.charges)} is still to be collected — follow up with the customer.`, link });
    if (s.status === 'Resolved') {
      const p = paid.get(String(s._id));
      toOffice(p
        ? { type: 'service.done', title: 'Work done — paid', body: `${tech.name} finished ${no}. ${who} paid ${rs(p.amount)} by ${p.mode} — check and confirm the payment.`, link }
        : { type: 'service.done', title: 'Work done', body: `${tech.name} finished ${no} (${who}).`, link });
    }
    add(tech._id, 'jobs', { type: 'service.assigned', title: `Job ${no} assigned to you`, body: [s.issueType, who].filter(Boolean).join(' · '), link });
  }
  // Cash collected on site, for the people who record payments.
  const cashiers = withPerm('payments.create');
  for (const s of services) {
    const p = paid.get(String(s._id));
    if (!p || p.mode !== 'Cash' || !s.technicianId?.name) continue;
    for (const u of cashiers) {
      if (String(u._id) !== String(s.technicianId._id) && sees(u, s.branchId)) add(u._id, 'money', { type: 'service.collection', title: `${s.technicianId.name} collected ${rs(p.amount)} (Cash)`, body: `Ticket #${s.ticketNo} — confirm once the cash is handed over.`, link: '/payments' });
    }
  }

  // ---------- Leads ----------
  const leads = await Lead.find({ tenantId }).sort({ createdAt: -1 }).limit(40).select('leadNo firstName lastName company source interest assigneeId followUp stage branchId').lean();
  for (const l of leads) {
    const detail = [l.source && `source: ${l.source}`, l.interest].filter(Boolean).join(' · ');
    if (l.assigneeId) add(l.assigneeId, 'leads', { type: 'lead.assigned', title: 'New lead assigned to you', body: `#${l.leadNo} ${leadName(l)}${detail ? ` · ${detail}` : ''}`, link: `/leads/${l._id}` });
    if (l.stage === 'New Enquiry') {
      for (const u of withPerm('leads.assign')) if (String(u._id) !== String(l.assigneeId) && sees(u, l.branchId)) add(u._id, 'leads', { type: 'lead.new', title: 'New lead', body: `#${l.leadNo} ${leadName(l)}${detail ? ` · ${detail}` : ''}`, link: `/leads/${l._id}` });
    }
  }
  const dueToday = new Map();
  for (const l of leads) if (l.assigneeId && l.followUp === today && !String(l.stage).startsWith('Closed')) dueToday.set(String(l.assigneeId), (dueToday.get(String(l.assigneeId)) || 0) + 1);
  for (const [uid, n] of dueToday) add(uid, 'reminders', { type: 'lead.followup', title: `${n} lead follow-up${n === 1 ? '' : 's'} today`, link: '/leads?due=today', at: ist(today, '09:00') });

  // ---------- To-dos ----------
  const tasks = await Task.find({ tenantId, done: false, date: { $lte: today } }).sort({ date: -1 }).limit(30).select('title date time assigneeId').lean();
  for (const t of tasks) {
    add(t.assigneeId, 'reminders', { type: 'task.due', title: t.date < today ? 'Overdue task' : 'Task due', body: t.title, link: `/todo?date=${t.date}`, at: ist(t.date, t.time || '09:00') });
  }

  // ---------- Leave, permission and salary advances (HR module, when installed) ----------
  const Leave = model('LeaveRequest');
  if (Leave) {
    const reqs = await Leave.find({ tenantId }).sort({ createdAt: -1 }).limit(40).lean();
    const approvers = withPerm('leave.approve');
    for (const r of reqs) {
      const what = r.kind === 'permission' ? 'Permission' : 'Leave';
      if (r.status === 'approved' || r.status === 'rejected') {
        add(r.userId, 'hr', { type: `leave.${r.status}`, title: `${what} ${r.status}`, body: `${when(r)}${r.decidedByName ? ` · by ${r.decidedByName}` : ''}${r.decisionNote ? ` — ${r.decisionNote}` : ''}`, link: '/attendance', at: r.decidedAt });
      }
      if (r.status === 'pending') {
        const applicant = users.find((u) => String(u._id) === String(r.userId));
        // The applicant's manager and organization-wide approvers, as the app tells them.
        const decides = (u) => String(u._id) === String(applicant?.managerId) || wide.has(String(u.roleId)) || permsOf.get(String(u.roleId))?.has('attendance.manage');
        for (const u of approvers) if (String(u._id) !== String(r.userId) && decides(u)) add(u._id, 'hr', { type: 'leave.request', title: `${what} request`, body: `${applicant?.name || 'A team member'} · ${when(r)} — ${r.reason}`, link: '/attendance?tab=requests', at: r.createdAt });
      }
    }
  }
  const Advance = model('Advance');
  if (Advance) {
    for (const a of await Advance.find({ tenantId, status: { $ne: 'cancelled' } }).sort({ givenOn: -1 }).limit(20).lean()) {
      add(a.userId, 'hr', { type: 'advance.given', title: `Salary advance of ${rs(a.amount)} recorded`, body: `${rs(a.perMonth)} will be recovered each month${a.createdByName ? ` · by ${a.createdByName}` : ''}`, link: '/payroll', at: ist(a.givenOn, '11:30') });
    }
  }
  const Payslip = model('Payslip');
  if (Payslip) {
    for (const s of await Payslip.find({ tenantId, status: 'finalised' }).sort({ month: -1 }).limit(30).select('userId month net').lean()) {
      const label = new Date(`${s.month}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      add(s.userId, 'hr', { type: 'payroll.slip', title: `Your salary slip for ${label} is ready`, body: `Net pay ${rs(s.net)}`, link: `/payroll?slip=${s._id}` });
    }
  }

  // ---------- Holidays and festival wishes (everyone) ----------
  const Holiday = model('Holiday');
  if (Holiday) {
    const days = await Holiday.find({ tenantId, date: { $gte: plusDays(today, -14), $lte: plusDays(today, 21) } }).sort({ date: 1 }).lean();
    for (const h of days) {
      for (const u of users) {
        if (h.date <= today) add(u._id, 'wishes', { type: 'holiday.wish', title: `Happy ${h.name}!`, body: h.greeting || (h.isHoliday ? 'The office is closed today. Enjoy the day with your family.' : 'Warm wishes from all of us.'), link: '/holidays', at: ist(h.date, '08:00') });
        else add(u._id, 'wishes', { type: 'holiday.upcoming', title: `${h.name} on ${weekDay(h.date)}`, body: h.isHoliday ? 'The office is closed that day.' : 'A festival day — the office stays open.', link: '/holidays' });
      }
    }
  }

  // Birthdays (dates of birth kept in HR profiles): wishes to the person, a heads-up to the team.
  const HrProfile = model('HrProfile');
  if (HrProfile) {
    const profiles = await HrProfile.find({ tenantId, dob: { $type: 'string' } }).select('userId dob').lean();
    const year = Number(today.slice(0, 4));
    for (const p of profiles) {
      const md = String(p.dob).slice(5);
      const date = [`${year}-${md}`, `${year - 1}-${md}`].find((d) => d <= today && d >= plusDays(today, -14));
      const person = users.find((u) => String(u._id) === String(p.userId));
      if (!date || !person) continue;
      const first = person.name.split(/\s+/)[0];
      add(person._id, 'wishes', { type: 'birthday.wish', title: `Happy birthday, ${first}!`, body: 'Wishing you a wonderful year ahead — from all of us.', link: '/holidays', at: ist(date, '08:00') });
      for (const u of users) {
        if (String(u._id) !== String(person._id)) add(u._id, 'wishes', { type: 'birthday.today', title: `${person.name}’s birthday${date === today ? ' today' : ` on ${shortDay(date)}`}`, body: 'Send your wishes in the team chat.', link: '/chat', at: ist(date, '08:05') });
      }
      // Today's wishes are in the bell already: the birthday job (holidays) must not send them again.
      if (date === today && !only) await HrProfile.updateOne({ tenantId, _id: p._id }, { $set: { birthdayWishedOn: today } });
    }
  }

  // ---------- Team chat: mentions and direct messages ----------
  const Chat = model('Chat');
  const ChatMessage = model('ChatMessage');
  if (Chat && ChatMessage) {
    const msgs = await ChatMessage.find({ tenantId, kind: 'text', text: { $nin: [null, ''] }, userId: { $ne: null } }).sort({ _id: -1 }).limit(60).lean();
    const chats = new Map((await Chat.find({ tenantId, _id: { $in: [...new Set(msgs.map((m) => String(m.chatId)))] } }).lean()).map((c) => [String(c._id), c]));
    const nameOf = new Map(users.map((u) => [String(u._id), u.name]));
    for (const m of msgs) {
      const c = chats.get(String(m.chatId));
      if (!c) continue;
      const sender = nameOf.get(String(m.userId)) || 'A team member';
      const body = String(m.text).slice(0, 140);
      const link = `/chat?c=${c._id}`;
      const mentioned = new Set((m.mentions || []).map(String));
      for (const uid of mentioned) if (uid !== String(m.userId)) add(uid, 'chat', { type: 'chat.mention', title: `${sender} mentioned you${c.name ? ` in ${c.name}` : ''}`, body, link, at: m.createdAt });
      if (c.kind === 'dm') {
        for (const mem of c.members || []) {
          const uid = String(mem.userId);
          if (uid !== String(m.userId) && !mentioned.has(uid)) add(uid, 'chat', { type: 'chat.message', title: `New message from ${sender}`, body, link, at: m.createdAt });
        }
      }
    }
  }

  // ---------- Times, read state, and no repeats of what seeding already sent ----------
  const existing = await Notification.find({ tenantId }).select('userId type link').lean();
  const seen = new Set(existing.map((n) => `${n.userId}|${n.type}|${n.link}`));
  const docs = [];
  for (const [uid, cats] of byUser) {
    const lists = [...cats.values()];
    const mixed = [];
    for (let i = 0; mixed.length < PER_USER && lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length && mixed.length < PER_USER) mixed.push(l[i]);
    }
    let slot = 0;
    const picked = [];
    const own = new Set();
    for (const n of mixed) {
      // Skip what the app itself already sent while the demo was seeded, and exact repeats.
      const key = `${uid}|${n.type}|${n.link}|${n.title}|${n.body || ''}`;
      if (seen.has(`${uid}|${n.type}|${n.link}`) || own.has(key)) continue;
      own.add(key);
      const at = inWindow(n.at) ? n.at : SLOTS[slot] !== undefined ? new Date(now.getTime() - SLOTS[slot++]) : null;
      if (at) picked.push({ ...n, at });
    }
    picked.sort((a, b) => b.at - a.at);
    picked.forEach((n, i) => {
      const readAt = i < UNREAD ? null : new Date(Math.min(n.at.getTime() + 25 * MIN, now.getTime()));
      docs.push({ tenantId, userId: new mongoose.Types.ObjectId(uid), type: n.type, title: n.title, body: n.body, link: n.link, readAt, createdAt: n.at, updatedAt: readAt || n.at });
    });
  }
  // The bell is the app's own: what the guard would refuse a login (another kind of login, a permission its role does not hold, a
  // company it is not in) is not put in it, and a link to a page the login may not open is taken off, as when the app sends it.
  const kept = await allowedByGuard(tenantId, docs);
  if (kept.length) await Notification.insertMany(kept, { timestamps: false });
  return kept.length;
}

/** The rows the notification guard lets through (services/notification-guard.js), one decision per kind of notice and page for all its people. */
async function allowedByGuard(tenantId, docs) {
  const groups = new Map();
  for (const d of docs) {
    const page = String(pathOf(d.link) ?? '').replace(/[a-f0-9]{24}/gi, ':id');
    const key = `${d.type}|${page}`;
    if (!groups.has(key)) groups.set(key, { type: d.type, link: d.link, rows: [] });
    groups.get(key).rows.push(d);
  }
  const kept = [];
  for (const { type, link, rows } of groups.values()) {
    const decided = await judge(tenantId, [...new Set(rows.map((r) => String(r.userId)))], { type, link });
    for (const r of rows) {
      const d = decided.get(String(r.userId));
      if (d?.ok) kept.push(d.link === undefined && r.link ? { ...r, link: undefined } : r);
    }
  }
  return kept;
}
