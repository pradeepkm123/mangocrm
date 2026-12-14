import mongoose from 'mongoose';
import { User, Role, Lead, Session } from '../models/index.js';
import * as leads from '../services/lead.service.js';
import { buildContext } from '../middleware/auth.js';
import { signAccess } from '../services/auth.service.js';
import { logger } from '../utils/logger.js';
import { runWithTenant } from '../utils/tenantContext.js';
import { Chat } from '../modules/chat/model.js';
import { seed as seedTodosAndNotes } from '../modules/notes/seed.js';
import { seedNotifications } from '../modules/notifications/seed.js';
import { backdate, ago, ymd, settleAuditTimes } from './demo-kit.js';

const X = { crossTenant: true };

// What every company has from its first sign-in (roles, settings, counters, sign-ins, the bell and the
// activity log). Anything else in the owner's company is real work, and then the owner stays where they are.
const HOUSEKEEPING = new Set(['users', 'roles', 'settings', 'counters', 'sessions', 'loginevents', 'auditlogs', 'notifications', 'onetimetokens', 'pushsubscriptions']);

const STAGES = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation'];

// The owner's own deals: due today, overdue and coming up, so their To-do list has lead follow-ups.
const OWNER_LEADS = [
  { firstName: 'Venkatesh', lastName: 'Rao', company: 'Sri Balaji Hospitals', title: 'Dr.', interest: 'CCTV installation', industry: 'Healthcare', source: 'Referral', value: 485000_00, priority: 'Hot', stage: 'Negotiation', followUp: 0, daysAgo: 18, phone: '9840120011', note: 'Cameras for three floors and the car park. Met the director through a referral; wants night vision outside.' },
  { firstName: 'Farah', lastName: 'Khan', company: 'Crescent Public School', title: 'Ms.', interest: 'CCTV installation', industry: 'Education', source: 'Website', value: 320000_00, priority: 'Hot', stage: 'Quotation', followUp: -1, daysAgo: 12, phone: '9840120012', note: 'Campus cameras and a boom barrier. The principal wants the quotation split by phase.' },
  { firstName: 'Gopal', lastName: 'Krishnan', company: 'GK Logistics', title: 'Mr.', interest: 'Access control', industry: 'Logistics', source: 'Phone call', value: 210000_00, priority: 'Warm', stage: 'Site Visit', followUp: 0, daysAgo: 9, phone: '9840120013', note: 'Access control for the warehouse: two gates and the loading bay, cards for the night shift.' },
  { firstName: 'Lakshmi', lastName: 'Narayanan', company: 'Lotus Residency', title: 'Mrs.', interest: 'Video door phone', industry: 'Residential', source: 'WhatsApp', value: 390000_00, priority: 'Warm', stage: 'Contacted', followUp: 2, daysAgo: 5, phone: '9840120014', note: 'Video door phones for 48 flats. The association meets on Sunday to decide.' },
  { firstName: 'Arif', lastName: 'Hussain', company: 'Hussain Textiles', title: 'Mr.', interest: 'AMC contract', industry: 'Retail', source: 'Walk-in', value: 60000_00, priority: 'Cold', stage: 'New Enquiry', followUp: 1, daysAgo: 2, phone: '9840120015', note: 'Yearly maintenance for 24 cameras. Their old vendor closed down; wants a visit before signing.' },
];

/** True when the company holds nobody but `user` and none of the company's own records. */
async function onlyOwner(tenantId, userId) {
  if (await User.exists({ tenantId, _id: { $ne: userId } }).setOptions(X)) return false;
  for (const c of await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray()) {
    if (HOUSEKEEPING.has(c.name) || c.name.startsWith('system.')) continue;
    if (await mongoose.connection.db.collection(c.name).findOne({ tenantId }, { projection: { _id: 1 } })) return false;
  }
  return true;
}

/**
 * Brings the platform super admin into the demo company, so the Super Admin login shows the demo too:
 * they become one of its admins (every branch, every module) with a working day of their own: to-dos,
 * notes, five deals with follow-ups, the company's group chats and their own notifications.
 *
 * Only while their own company is empty (nobody else in it, no records): a company in real use is
 * never touched. Idempotent: does nothing once they are in the demo company. Their sessions end, so
 * they sign in again. Their old, empty company stays, so the move can be undone by moving them back.
 *
 * Returns null when there is nothing to do, else what was made.
 */
export async function bringOwnerIntoDemo({ email = 'admin@demo.local' } = {}) {
  const wanted = process.env.SUPERADMIN_EMAIL?.toLowerCase();
  const owner = (wanted && await User.findOne({ email: wanted, platformRole: 'superadmin', status: 'active' }).setOptions(X))
    || await User.findOne({ platformRole: 'superadmin', status: 'active' }).sort({ createdAt: 1 }).setOptions(X);
  const admin = await User.findOne({ email }).setOptions(X);
  if (!owner || !admin || String(owner.tenantId) === String(admin.tenantId)) return null;
  if (!(await onlyOwner(owner.tenantId, owner._id))) {
    logger.info({ email: owner.email }, 'Platform owner not brought into the demo: their company is in use');
    return null;
  }
  const tenantId = admin.tenantId;
  const role = await Role.findOne({ tenantId, key: 'tenant_admin' });
  if (!role) return null;

  const from = owner.tenantId;
  // tenantId is immutable in the app (nobody changes company through it), so this one move uses the raw collection.
  await User.collection.updateOne({ _id: owner._id, tenantId: from }, { $set: { tenantId, roleId: role._id, branchId: null, managerId: null } });
  await Session.updateMany({ userId: owner._id, revokedAt: null }, { $set: { revokedAt: new Date() } }).setOptions(X);
  const me = await User.findOne({ _id: owner._id, tenantId }).setOptions(X);

  return runWithTenant(tenantId, async () => {
    const started = new Date();
    const tenant = { _id: tenantId };
    const leader = await User.findOne({ tenantId, email: 'leader@demo.local' });
    const adminCtx = await buildContext(signAccess(admin));
    const myCtx = await buildContext(signAccess(me));

    // To-dos (overdue, today, coming up, done; some from the demo admin) and notes.
    const { tasks, notes } = await seedTodosAndNotes({ tenant, users: { admin, leader, owner: me }, only: me._id, startAt: 9 });

    // Deals: created by the demo admin, worked by the owner through the stages, then moved into the past.
    const made = [];
    for (const s of OWNER_LEADS) {
      const { stage, daysAgo, followUp, note, ...fields } = s;
      let lead = await leads.create(adminCtx, { ...fields, followUp: ymd(followUp), assigneeId: String(me._id), note }, { skipDuplicateCheck: true });
      const path = STAGES.slice(1, STAGES.indexOf(stage) + 1);
      for (const next of path) lead = await leads.changeStage(myCtx, lead._id, { stage: next });
      const gap = Math.max(1, Math.floor(daysAgo / (path.length + 1)));
      const times = [ago(daysAgo, 10, 30), ...path.map((_, k) => ago(Math.max(0, daysAgo - (k + 1) * gap), 11 + k, 15))];
      const doc = await Lead.findOne({ tenantId, _id: lead._id }).lean();
      const last = times[times.length - 1];
      made.push([lead._id, {
        createdAt: times[0], updatedAt: last, stageChangedAt: last,
        history: (doc.history || []).map((h, i) => ({ ...h, at: times[Math.min(i, times.length - 1)] })),
        notes: (doc.notes || []).map((n) => ({ ...n, at: times[0] })),
      }]);
    }
    await backdate(Lead, tenantId, made);
    await settleAuditTimes(tenantId, started);

    // The company's group chats the demo admin is in, read as far as the admin has read them.
    const groups = await Chat.find({ tenantId, kind: 'group', members: { $elemMatch: { userId: admin._id } }, 'members.userId': { $ne: me._id } });
    for (const c of groups) {
      const theirs = c.members.find((m) => String(m.userId) === String(admin._id));
      await Chat.updateOne({ tenantId, _id: c._id }, { $push: { members: { userId: me._id, joinedAt: c.createdAt, lastReadAt: theirs?.lastReadAt || c.lastMessageAt || null } } });
    }

    // Their bell, from the company's records (jobs, payments, leave requests, their deals and to-dos).
    const notifications = await seedNotifications({ tenant, only: me._id });

    const result = { email: me.email, from, to: tenantId, tasks, notes, leads: made.length, chats: groups.length, notifications };
    logger.info(result, 'Platform owner brought into the demo company');
    return result;
  });
}
