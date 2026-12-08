import { Lead, Service } from '../../models/index.js';
import { Chat, ChatMessage } from './model.js';

const ago = (min) => new Date(Date.now() - min * 60_000);
const DAY = 24 * 60;

/**
 * Write a conversation with back-dated messages, oldest first (messages are ordered by id).
 * `lines` are [user, minutesAgo, text, kind = 'text', mentions = [users]]; `readAt` maps a user id
 * to the minutes-ago they last read (missing = read everything).
 */
export async function writeHistory(tenantId, chat, lines, readAt = {}) {
  const docs = lines.map(([u, min, text, kind = 'text', mentions = []]) => ({
    tenantId, chatId: chat._id, userId: u._id, kind, text, fileIds: [], mentions: mentions.filter(Boolean).map((m) => m._id), createdAt: ago(min), updatedAt: ago(min),
  }));
  const rows = await ChatMessage.insertMany(docs, { timestamps: false });
  const last = rows[rows.length - 1];
  const by = lines[lines.length - 1][0];
  await Chat.updateOne({ tenantId, _id: chat._id }, { $set: { lastMessageAt: last.createdAt, lastMessage: { msgId: last._id, text: last.text.slice(0, 160), kind: last.kind, by: by._id, byName: by.name } } });
  for (const m of chat.members) {
    const min = readAt[String(m.userId)];
    await Chat.updateOne({ tenantId, _id: chat._id, members: { $elemMatch: { userId: m.userId } } }, { $set: { 'members.$.lastReadAt': min === undefined ? last.createdAt : ago(min) } });
  }
}

async function group(tenantId, name, admin, others, minutesAgo) {
  const at = ago(minutesAgo);
  const [chat] = await Chat.insertMany([{
    tenantId, kind: 'group', name, createdBy: admin._id, createdAt: at, updatedAt: at,
    members: [{ userId: admin._id, role: 'admin', joinedAt: at }, ...others.filter(Boolean).map((u) => ({ userId: u._id, joinedAt: at }))],
  }], { timestamps: false });
  return chat;
}

async function dm(tenantId, a, b, minutesAgo) {
  const at = ago(minutesAgo);
  const dmKey = [String(a._id), String(b._id)].sort().join(':');
  const [chat] = await Chat.insertMany([{ tenantId, kind: 'dm', dmKey, createdBy: a._id, createdAt: at, updatedAt: at, members: [{ userId: a._id, joinedAt: at }, { userId: b._id, joinedAt: at }] }], { timestamps: false });
  return chat;
}

const label = (l) => l.company || [l.firstName, l.lastName].filter(Boolean).join(' ');

/**
 * Demo conversations: team and branch groups, an announcements group, direct messages and a few
 * lead and ticket discussions, over the last weeks, with @mentions and unread messages left for
 * the admin and others. Record names in the messages come from the seeded records.
 */
export async function seed({ tenant, users }) {
  const tid = tenant._id;
  // Record discussions are opened by the lead and ticket services, so only look for the seed's own chats.
  if (await Chat.exists({ tenantId: tid, kind: { $in: ['dm', 'group'] } })) return;
  const team = users.team?.length ? users.team : Object.values(users);
  const p = (k) => users[k] || team.find((u) => u.email.split('@')[0] === k) || null;
  const { admin, manager, leader, sales, sales2, tech, tech2, support } = users;
  const [karthik, anand, vignesh, nandhini, suresh, divya, prakash, senthil, bala, meenakshi, ganesh, karuppasamy, selvi] =
    ['karthik', 'anand', 'vignesh', 'nandhini', 'suresh', 'divya', 'prakash', 'senthil', 'bala', 'meenakshi', 'ganesh', 'karuppasamy', 'selvi'].map(p);
  const id = (u) => String(u?._id);
  const branch = (code) => (users.branches || []).find((b) => b.code === code)?._id;
  const leadIn = async (code, stages) => Lead.findOne({ tenantId: tid, stage: { $in: stages }, ...(branch(code) ? { branchId: branch(code) } : {}) }).sort({ leadNo: -1 });
  const chnQuote = await leadIn('CHN', ['Quotation', 'Negotiation']);
  const mduLead = await leadIn('MDU', ['Site Visit', 'Quotation', 'Negotiation']);
  const cbeLead = await leadIn('CBE', ['Quotation', 'Negotiation']);
  const won = await Lead.findOne({ tenantId: tid, stage: 'Closed Won' }).sort({ stageChangedAt: -1 });

  // Direct messages.
  const d1 = await dm(tid, admin, manager, 30 * DAY);
  await writeHistory(tid, d1, [
    [manager, 1500, 'Morning Priya, the Green Leaf Hospital quotation went out yesterday.'],
    [admin, 1490, 'Great. Did they also ask for the AMC option?'],
    [manager, 1485, 'Yes, I added it as a separate line. They want a site visit on Friday.'],
    [admin, 1480, 'Book Murugan for the visit and keep me posted.'],
    [manager, 60, 'Visit done. They approved 12 cameras; the invoice follows this week.'],
    [admin, 55, 'Excellent work. Let’s run it as a project so the team can track the installation.'],
  ], { [id(manager)]: 60 });

  if (meenakshi) {
    const d2 = await dm(tid, meenakshi, admin, 20 * DAY);
    await writeHistory(tid, d2, [
      [meenakshi, 9 * DAY, 'Good morning madam. The Madurai office electricity bill is paid; receipt is with Selvi.'],
      [admin, 9 * DAY - 30, 'Thank you Meenakshi.'],
      [meenakshi, 140, 'Madam, can we keep a spare NVR in Madurai? We wait two days for every replacement from Chennai.'],
      [meenakshi, 138, 'Karuppasamy had two such cases this month.'],
    ], { [id(admin)]: 9 * DAY - 30 });
  }
  const d3 = await dm(tid, leader, sales, 12 * DAY);
  await writeHistory(tid, d3, [
    [leader, 3 * DAY + 200, 'Rahul, can you take the Adyar site visit at 4 pm? Sneha is at another site.'],
    [sales, 3 * DAY + 190, 'Sure, I will go after lunch.'],
    [sales, 3 * DAY - 60, 'Visit done. Customer wants 6 cameras and a quotation by tomorrow.'],
    [leader, 3 * DAY - 70 + 5, 'Good. Send it from the lead page so it is tracked.'],
  ]);
  const d4 = await dm(tid, support, tech, 15 * DAY);
  await writeHistory(tid, d4, [
    [support, 2 * DAY + 300, 'Murugan, two jobs for you tomorrow: Mylapore at 10 and T. Nagar at 2.'],
    [tech, 2 * DAY + 280, 'Okay akka. Please share the customer numbers.'],
    [support, 2 * DAY + 275, 'Shared on the job cards. Collect the visit charge at T. Nagar.'],
    [tech, 25, 'Mylapore job done. Started for T. Nagar.'],
  ], { [id(support)]: 300 });
  if (suresh && divya) {
    const d5 = await dm(tid, suresh, divya, 25 * DAY);
    await writeHistory(tid, d5, [
      [suresh, DAY + 120, 'Divya, please update the stages for the expo enquiries before Saturday.'],
      [divya, DAY + 100, 'Done for 4 of them. 2 are not picking up; I will try again tomorrow.'],
      [suresh, 400, 'Thanks. Also check the calling list I asked Arjun sir to give you.'],
    ], { [id(divya)]: DAY + 100 });
  }
  if (suresh) {
    const d6 = await dm(tid, manager, suresh, 25 * DAY);
    await writeHistory(tid, d6, [
      [manager, 5 * DAY, 'Suresh, how are the Coimbatore numbers looking this month?'],
      [suresh, 5 * DAY - 40, 'Good sir. 6 quotations out, 3 orders expected before month end.'],
      [manager, 5 * DAY - 50, 'Great. Keep the discounts within 5% without checking with me.'],
    ]);
  }

  // Groups.
  const salesTeam = await group(tid, 'Sales team', admin, [manager, leader, sales, sales2, karthik, suresh, divya, prakash, meenakshi, ganesh], 40 * DAY);
  await writeHistory(tid, salesTeam, [
    [admin, 40 * DAY - 5, 'Created the group “Sales team”', 'system'],
    [admin, 40 * DAY - 30, 'Welcome to the sales group. Share wins, blockers and follow-ups here.'],
    [manager, 21 * DAY, 'All branches: please update lead stages before the Friday review. Coimbatore and Madurai too.'],
    ...(suresh ? [[suresh, 21 * DAY - 20, 'Noted sir. Coimbatore has 3 quotations waiting for approval.']] : []),
    [leader, 7 * DAY, 'Target for this week: 8 site visits and 5 quotations in Chennai.'],
    ...(chnQuote ? [[sales2, 1400, `Followed up with ${label(chnQuote)}. They want the revised quote by Thursday.`]] : []),
    [sales2, 1390, 'Two walk-ins booked today for video door phones.'],
    ...(divya && cbeLead ? [[divya, 1200, `@Arjun Mehta ${label(cbeLead)} is asking for 5% off. Can I agree?`, 'text', [manager]], [manager, 1150, '@Divya Bharathi yes, up to 5% is fine. Anything more, check with me.', 'text', [divya]]] : []),
    [manager, 300, 'Reminder: update your lead stages before the 5 pm review.'],
    ...(won ? [[leader, 45, `${label(won)} is Closed Won. Well done, team!`]] : []),
    ...(mduLead && ganesh ? [[ganesh, 35, `Madurai: ${label(mduLead)} wants a revised quote after the visit. @Priya Raman can I give the AMC free for the first year?`, 'text', [admin]]] : []),
  ], { [id(admin)]: 300, [id(sales)]: 1390, [id(karthik)]: 7 * DAY });

  const serviceTeam = await group(tid, 'Service team', support, [admin, tech, tech2, anand, vignesh, nandhini], 35 * DAY);
  await writeHistory(tid, serviceTeam, [
    [support, 35 * DAY - 5, 'Created the group “Service team”', 'system'],
    [support, 6 * DAY, 'This week’s visits are on the service board. Please update the status from site.'],
    [tech, 5 * DAY + 600, 'At Al Noor School. The NVR hard disk is failing, we need a replacement.'],
    [support, 5 * DAY + 590, 'Noted, raising a parts request. Can you finish the camera cleaning meanwhile?'],
    [tech, 5 * DAY + 580, 'Yes, done in 30 minutes.'],
    ...(anand ? [[anand, 2 * DAY, 'Vignesh and I finished the Velachery apartment install. 16 cameras live.']] : []),
    [tech2, 600, 'Biometric device re-synced at the customer site. Customer is happy.'],
    [admin, 590, 'Thanks Imran. Please collect the visit charges before you leave.'],
    [tech2, 580, 'Collected ₹1,500 by UPI.'],
    ...(nandhini ? [[nandhini, 50, '@Priya Raman two customers are asking for AMC renewal quotes. Shall I forward them to Arjun sir?', 'text', [admin]]] : []),
  ], { [id(admin)]: 590, [id(tech)]: 5 * DAY + 580, [id(vignesh)]: 2 * DAY });

  if (suresh) {
    const cbe = await group(tid, 'Coimbatore branch', suresh, [admin, divya, prakash, senthil, bala], 30 * DAY);
    await writeHistory(tid, cbe, [
      [suresh, 30 * DAY - 5, 'Created the group “Coimbatore branch”', 'system'],
      [suresh, 30 * DAY - 60, 'Team, all Coimbatore updates here please. Daily plan by 9:30 am.'],
      ...(senthil ? [[senthil, 4 * DAY, 'Singanallur job: the DVR power adapter was burnt. Replaced from stock.']] : []),
      ...(prakash ? [[prakash, 4 * DAY - 30, 'I am near Singanallur tomorrow, can drop the invoice copy there.']] : []),
      [suresh, 2 * DAY, 'Expo leads are with Divya on the calling list. Prakash, please take the RS Puram visits.'],
      ...(bala ? [[bala, 180, 'Cable stock is low in the branch. Need 2 rolls for tomorrow.']] : []),
      [suresh, 170, '@Priya Raman please approve 2 rolls of coaxial cable for Coimbatore.', 'text', [admin]],
    ], { [id(admin)]: 2 * DAY, [id(senthil)]: 4 * DAY });
  }
  if (meenakshi) {
    const mdu = await group(tid, 'Madurai branch', meenakshi, [admin, ganesh, karuppasamy, selvi], 30 * DAY);
    await writeHistory(tid, mdu, [
      [meenakshi, 30 * DAY - 5, 'Created the group “Madurai branch”', 'system'],
      [meenakshi, 30 * DAY - 40, 'Madurai team group. Please share site photos after every job.'],
      ...(karuppasamy ? [[karuppasamy, 6 * DAY, 'KK Nagar job finished. Photos are on the job card.']] : []),
      ...(selvi ? [[selvi, 3 * DAY, 'Courier from Chennai received: 4 cameras and 1 NVR.']] : []),
      ...(ganesh ? [[ganesh, 2 * DAY, 'Two new enquiries from Anna Nagar, both want site visits this week.']] : []),
      [meenakshi, 2 * DAY - 20, 'Good. @Ganesh Pandian please plan them on your field route.', 'text', [ganesh]],
    ], { [id(ganesh)]: 3 * DAY });
  }

  const everyone = team.filter((u) => id(u) !== id(admin));
  const ann = await group(tid, 'Announcements', admin, everyone, 45 * DAY);
  await writeHistory(tid, ann, [
    [admin, 45 * DAY - 5, 'Created the group “Announcements”', 'system'],
    [admin, 45 * DAY - 20, 'Company-wide announcements only. Please use the branch groups for discussions.'],
    [admin, 20 * DAY, 'Welcome Divya, Prakash and Bala to the Coimbatore team!'],
    [manager, 14 * DAY, 'New price list for cameras and recorders is updated in Products. Please quote from the CRM only.'],
    [admin, 6 * DAY, 'Monthly review meeting on Saturday at 10 am, Chennai office. Branch heads can join on video.'],
    [admin, 200, 'Please mark attendance from the app before 9:45 am every day. Field staff: start your day in the Field tab.'],
  ], Object.fromEntries(everyone.map((u, i) => [id(u), i % 3 === 0 ? 6 * DAY : i % 3 === 1 ? 14 * DAY : undefined]).filter(([, v]) => v !== undefined)));

  // Discussions on records: two open tickets and two leads under negotiation.
  const recordChats = [];
  const svcs = await Service.find({ tenantId: tid, status: { $in: ['In Progress', 'Work Pending'] } }).sort({ createdAt: -1 }).limit(2);
  for (const s of svcs) recordChats.push(['service', s]);
  const deals = await Lead.find({ tenantId: tid, stage: { $in: ['Negotiation', 'Quotation'] } }).sort({ stageChangedAt: -1 }).limit(2);
  for (const l of deals) recordChats.push(['lead', l]);
  const byId = new Map(team.map((u) => [id(u), u]));
  for (const [kind, rec] of recordChats) {
    const chat = await Chat.findOne({ tenantId: tid, kind: 'record', 'ref.kind': kind, 'ref.id': rec._id });
    if (!chat) continue;
    const people = chat.members.map((m) => byId.get(String(m.userId))).filter(Boolean);
    if (people.length < 2) continue;
    const [a, b] = people;
    const lastMsg = await ChatMessage.findOne({ tenantId: tid, chatId: chat._id }).sort({ _id: -1 });
    const from = Math.max((lastMsg?.createdAt || chat.createdAt).getTime(), Date.now() - 4 * DAY * 60_000) + 20 * 60_000;
    const span = Math.max(30, (Date.now() - from) / 60_000 - 10); // minutes available
    const at = (f) => Math.round(span * (1 - f) + 10);
    const lines = kind === 'service'
      ? [[a, at(0), `@${b.name} the customer called again about ${rec.issueType ? rec.issueType.toLowerCase() : 'this job'}. Any update?`, 'text', [b]],
        [b, at(0.35), 'Checked on site. Waiting for a replacement part; will finish once it arrives.'],
        [a, at(0.7), 'Okay, I have informed the customer. Please update the job card when done.']]
      : [[a, at(0), `@${b.name} ${label(rec)} wants to close this week if we include installation.`, 'text', [b]],
        [b, at(0.4), 'Fine, include installation but keep the discount within 5%.'],
        [a, at(0.75), 'Revised quotation shared. Following up tomorrow morning.']];
    await writeHistory(tid, chat, lines, { [id(b)]: at(0.4) + 1 });
  }
}
