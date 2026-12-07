import { Chat, ChatMessage } from './model.js';

const ago = (min) => new Date(Date.now() - min * 60_000);

/**
 * Write a conversation with back-dated messages. `lines` are [user, minutesAgo, text]; `readAt`
 * maps a user id to the minutes-ago they last read (missing = read everything).
 */
export async function writeHistory(tenantId, chat, lines, readAt = {}) {
  const docs = lines.map(([u, min, text, kind = 'text']) => ({ tenantId, chatId: chat._id, userId: u._id, kind, text, fileIds: [], createdAt: ago(min), updatedAt: ago(min) }));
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
  return Chat.create({
    tenantId, kind: 'group', name, createdBy: admin._id,
    members: [{ userId: admin._id, role: 'admin', joinedAt: ago(minutesAgo) }, ...others.map((u) => ({ userId: u._id, joinedAt: ago(minutesAgo) }))],
  });
}

/** Demo conversations: a DM between the admin and the sales manager, a sales group and a service group. */
export async function seed({ tenant, users }) {
  const { admin, manager, leader, sales, sales2, tech, tech2, support } = users;
  const tid = tenant._id;
  if (await Chat.exists({ tenantId: tid })) return;

  const dmKey = [String(admin._id), String(manager._id)].sort().join(':');
  const dm = await Chat.create({ tenantId: tid, kind: 'dm', dmKey, createdBy: admin._id, members: [{ userId: admin._id }, { userId: manager._id }] });
  await writeHistory(tid, dm, [
    [manager, 1500, 'Morning Priya, the Green Leaf Hospital quotation went out yesterday.'],
    [admin, 1490, 'Great. Did they also ask for the AMC option?'],
    [manager, 1485, 'Yes, I added it as a separate line. They want a site visit on Friday.'],
    [admin, 1480, 'Book Murugan for the visit and keep me posted.'],
    [manager, 60, 'Visit done. They approved 12 cameras; the invoice follows this week.'],
    [admin, 55, 'Excellent work. Let’s run it as a project so the team can track the installation.'],
  ], { [String(manager._id)]: 60 });

  const salesTeam = await group(tid, 'Sales team', admin, [manager, leader, sales, sales2], 3000);
  await writeHistory(tid, salesTeam, [
    [admin, 2990, 'Created the group “Sales team”', 'system'],
    [admin, 2900, 'Welcome to the sales group. Share wins, blockers and follow-ups here.'],
    [leader, 2880, 'Target for this week: 8 site visits and 5 quotations.'],
    [sales, 1400, 'Called Suresh from Sri Lakshmi Textiles. He wants the revised quote by Thursday.'],
    [sales2, 1390, 'Two walk-ins booked today for video door phones.'],
    [manager, 300, 'Reminder: update your lead stages before the 5 pm review.'],
    [sales, 40, 'KS Engineering confirmed the order! Moving the lead to Closed Won.'],
    [leader, 35, 'Superb, Rahul. Please hand the site details over to the project team.'],
  ], { [String(admin._id)]: 300, [String(sales2._id)]: 1390 });

  const serviceTeam = await group(tid, 'Service team', support, [admin, tech, tech2], 2100);
  await writeHistory(tid, serviceTeam, [
    [support, 2090, 'Created the group “Service team”', 'system'],
    [support, 2000, 'This week’s visits are on the service board. Please update the status from site.'],
    [tech, 1900, 'At Al Noor School. The NVR hard disk is failing, we need a replacement.'],
    [support, 1890, 'Noted, raising a parts request. Can you finish the camera cleaning meanwhile?'],
    [tech, 1880, 'Yes, done in 30 minutes.'],
    [tech2, 600, 'Biometric device at KS Engineering re-synced. Customer is happy.'],
    [admin, 590, 'Thanks Imran. Please collect the visit charges before you leave.'],
    [tech2, 580, 'Collected ₹1,500 by UPI.'],
  ], { [String(admin._id)]: 590, [String(tech._id)]: 1880 });
}
