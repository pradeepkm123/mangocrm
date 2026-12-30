import mongoose from 'mongoose';
import { can } from '../../middleware/auth.js';
import { localDate, resolveRange } from '../../services/helpers.js';
import { Contact, ContactGroup, OutreachCampaign, OutreachMessage, OutreachReply, FollowUp } from './model.js';
import { channelStatus } from './channels.js';

/** The figures at the top of Customer CRM (and on the Super Admin dashboard, phase D). */
export async function overview(ctx) {
  const t = { tenantId: ctx.tenantId };
  const month = resolveRange({ range: 'month' });
  const today = localDate('Asia/Kolkata');
  const mine = can(ctx, 'outreach.view') ? {} : { assigneeId: ctx.userId };
  const tid = new mongoose.Types.ObjectId(String(ctx.tenantId));
  const [contacts, promoYes, groups, campaigns, sent, replies, due, overdue, status, synced] = await Promise.all([
    Contact.countDocuments({ ...t, gone: false }),
    Contact.countDocuments({ ...t, gone: false, $or: [{ 'prefs.whatsapp.promo': 'yes' }, { 'prefs.sms.promo': 'yes' }, { 'prefs.email.promo': 'yes' }] }),
    ContactGroup.countDocuments(t),
    OutreachCampaign.countDocuments({ ...t, createdAt: { $gte: month.from } }),
    OutreachMessage.aggregate([{ $match: { tenantId: tid, status: 'sent', sentAt: { $gte: month.from } } }, { $group: { _id: '$channel', n: { $sum: 1 }, delivered: { $sum: { $cond: [{ $in: ['$delivery', ['delivered', 'read']] }, 1, 0] } } } }]),
    OutreachReply.countDocuments({ ...t, kind: { $in: ['rsvp', 'enquiry'] }, createdAt: { $gte: month.from } }),
    FollowUp.countDocuments({ ...t, ...mine, status: 'open', dueOn: { $lte: today } }),
    FollowUp.countDocuments({ ...t, ...mine, status: 'open', dueOn: { $lt: today } }),
    can(ctx, 'outreach.view') ? channelStatus(ctx) : null,
    Contact.findOne(t).sort({ syncedAt: -1 }).select('syncedAt').lean(),
  ]);
  const byChannel = Object.fromEntries(sent.map((s) => [s._id, { sent: s.n, delivered: s.delivered }]));
  return {
    contacts, promoYes, groups, campaignsThisMonth: campaigns,
    sentThisMonth: sent.reduce((s, x) => s + x.n, 0), byChannel, repliesThisMonth: replies,
    followUps: { due, overdue },
    channels: status, syncedAt: synced?.syncedAt || null,
  };
}
