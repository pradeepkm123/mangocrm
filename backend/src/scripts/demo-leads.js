import { Lead, Product, Customer, BillingDoc } from '../models/index.js';
import * as leads from '../services/lead.service.js';
import * as billing from '../services/billing.service.js';
import { userHasPermission } from '../services/access.service.js';
import { Chat, ChatMessage } from '../modules/chat/model.js';
import { recordChat } from '../modules/chat/service.js';
import { writeHistory } from '../modules/chat/seed.js';
import { FieldPlan, FieldVisit } from '../modules/field/model.js';
import * as field from '../modules/field/service.js';
import { WaNumber, WaThread, WaMessage } from '../modules/whatsapp/model.js';
import { loadSettings, normalizePhone } from '../modules/whatsapp/config.js';
import { findOrCreateThread, previewOf } from '../modules/whatsapp/common.js';
import { ago, backdate, before, inBranch, timeline, ymd, DAY_MS, officeHours } from './demo-kit.js';

/** Open stages where a quotation and a visit make sense. */
const DEAL_STAGES = ['Contacted', 'Site Visit', 'Quotation', 'Negotiation'];
const nameOf = (l) => [l.firstName, l.lastName].filter(Boolean).join(' ');
/** Follow-ups of the showcased leads: overdue, due today, upcoming. */
const FOLLOW_UPS = [-1, 0, 3];
/** Follow-ups (days from today) of the leads handed to the admin: overdue, then due today. */
const ADMIN_FOLLOW_UPS = [-6, -4, -2, -1, 0, 0];

/** Quotation lines for what the lead asked about: [sku, qty]. */
function linesFor(interest = '') {
  const i = interest.toLowerCase();
  if (i.includes('biometric') || i.includes('access')) return [['BIO-1', 2], ['SRV-INST', 1]];
  if (i.includes('door')) return [['VDP-7', 1], ['SRV-INST', 1]];
  if (i.includes('amc')) return [['SRV-AMC', 1]];
  return [['CAM-D2', 4], ['NVR-8', 1], ['SRV-INST', 1]];
}

/**
 * The lead panel's showcase, run after every module seed so it builds on their records. Three open
 * deals (preferring ones already discussed or visited) each get what the panel shows:
 *  - follow-ups overdue, due today and in three days (one each);
 *  - a quotation linked to the lead, for the customer made from it (the stage does not change);
 *  - a WhatsApp chat on the sample number, linked to the lead (inbound messages only: sample
 *    numbers never send, so nothing pretends a message went out);
 *  - a field visit planned for tomorrow by the sales manager, unless one is already planned;
 *  - a short team discussion, unless there is one already.
 * Each part is independent; returns the problems met as strings.
 */
export async function showcaseLeads({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  const problems = [];
  const team = users.team?.length ? users.team : Object.values(users);
  const byId = new Map(team.map((u) => [String(u._id), u]));
  const ctxs = new Map();
  const ctxOf = async (u) => {
    if (!ctxs.has(String(u._id))) ctxs.set(String(u._id), await ctxFor(u));
    return ctxs.get(String(u._id));
  };
  const manager = await ctxOf(users.manager);
  const admin = await ctxOf(users.admin);
  const tl = timeline(tenantId, [[BillingDoc, 'createdAt'], [Customer, 'createdAt']]);

  // Three open deals: ones the team already discusses or visited first, then those of the two
  // original sales logins (so sales@ and sales2@ see them), most recently moved first.
  const talked = await ChatMessage.distinct('chatId', { tenantId, kind: 'text' });
  const discussed = new Set((await Chat.find({ tenantId, kind: 'record', 'ref.kind': 'lead', _id: { $in: talked } }).select('ref')).map((c) => String(c.ref.id)));
  const visited = new Set((await FieldVisit.distinct('target.id', { tenantId, 'target.kind': 'lead' })).map(String));
  const sellers = new Set([users.sales, users.sales2].filter(Boolean).map((u) => String(u._id)));
  const rank = (l) => (discussed.has(String(l._id)) ? 0 : 4) + (visited.has(String(l._id)) ? 0 : 2) + (sellers.has(String(l.assigneeId)) ? 0 : 1);
  const deals = await Lead.find({ tenantId, stage: { $in: DEAL_STAGES }, phone: { $nin: [null, ''] }, assigneeId: { $ne: null } }).sort({ stageChangedAt: -1 }).limit(300);
  const picked = deals.map((l, i) => [rank(l), i, l]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 3).map(([, , l]) => l);

  const products = new Map((await Product.find({ tenantId, sku: { $in: ['BIO-1', 'VDP-7', 'SRV-AMC', 'SRV-INST', 'CAM-D2', 'NVR-8'] } })).map((p) => [p.sku, p]));
  const number = await WaNumber.findOne({ tenantId, sample: true, access: 'everyone' });
  const settings = number ? await loadSettings(admin) : null;

  const part = async (what, lead, fn) => {
    try {
      await fn();
    } catch (err) {
      problems.push(`${what} for lead #${lead.leadNo}: ${err?.message || err}`);
    }
  };

  for (const [k, lead] of picked.entries()) {
    const id = String(lead._id);
    const seller = byId.get(String(lead.assigneeId));
    const sellerCtx = seller ? await ctxOf(seller) : manager;

    await part('follow-up', lead, () => Lead.updateOne({ tenantId, _id: lead._id }, { $set: { followUp: ymd(FOLLOW_UPS[k % FOLLOW_UPS.length]) } }));

    // A quotation sent yesterday, for the customer made from the lead (its stage stays).
    await part('quotation', lead, async () => {
      if (await BillingDoc.exists({ tenantId, leadId: lead._id })) return;
      const items = linesFor(lead.interest).filter(([sku]) => products.has(sku)).map(([sku, qty]) => {
        const p = products.get(sku);
        return { productId: String(p._id), name: p.name, hsn: p.hsn, qty, unit: p.unit, unitPrice: p.price, gstRate: p.gstRate, discountPct: 0 };
      });
      if (!items.length) return;
      const made = officeHours(before(1 + k * 0.4));
      const q = await tl.at(made, () => inBranch(tenantId, lead.branchId, async () => {
        const { customer } = await leads.ensureCustomer(sellerCtx, id);
        return billing.createDoc(sellerCtx, {
          type: 'quotation', customerId: String(customer._id), leadId: id, items, date: made, validUntil: new Date(made.getTime() + 15 * DAY_MS),
          notes: lead.interest ? `${lead.interest} as discussed on site.` : undefined,
        });
      }));
      await tl.at(new Date(made.getTime() + 20 * 60_000), () => billing.setDocStatus(manager, q._id, { status: 'Sent' }));
    });

    // The customer's WhatsApp chat about it (linked to the lead and, now, its customer).
    if (number) {
      await part('WhatsApp chat', lead, async () => {
        const phone = normalizePhone(lead.phone, settings.defaultCountryCode);
        if (!phone || (await WaThread.exists({ tenantId, $or: [{ leadId: lead._id }, { phone }] }))) return;
        const { thread } = await findOrCreateThread(admin, number, phone, { name: nameOf(lead), sample: true });
        if (String(thread.leadId || '') !== id) await WaThread.updateOne({ tenantId, _id: thread._id }, { $set: { leadId: lead._id, assigneeId: lead.assigneeId } });
        const what = (lead.interest || 'the work').toLowerCase();
        const texts = [
          `Hello, this is ${lead.firstName}${lead.company ? ` from ${lead.company}` : ''}. Did you send the quotation for the ${what}?`,
          'Got the quotation by email, thanks. Can you do the installation this month?',
          'Please call me after 4 pm today.',
        ];
        const times = [ago(2, 11, 5 + k * 7), ago(1, 17, 40 + k), before(0.05)];
        const msgs = await WaMessage.insertMany(texts.map((body, i) => ({
          tenantId, threadId: thread._id, numberId: number._id, direction: 'in', type: 'text', body, status: 'received', at: times[i], sample: true, createdAt: times[i], updatedAt: times[i],
        })), { timestamps: false });
        const last = msgs[msgs.length - 1];
        await backdate(WaThread, tenantId, [[thread._id, { createdAt: times[0], updatedAt: last.at, lastMessageAt: last.at, lastInboundAt: last.at, lastDirection: 'in', lastPreview: previewOf(last), unread: 2 }]]);
      });
    }

    // A visit tomorrow, assigned by the manager (the server notifies the person).
    await part('field plan', lead, async () => {
      const planned = await FieldPlan.exists({ tenantId, 'target.kind': 'lead', 'target.id': lead._id, status: 'planned', date: { $gte: ymd() } });
      if (planned || !(await userHasPermission(tenantId, lead.assigneeId, 'field.use'))) return;
      await field.createPlan(manager, { userId: String(lead.assigneeId), date: ymd(1), target: { kind: 'lead', id }, note: 'Take the revised quotation and confirm the installation date' });
    });

    // A team discussion, if the lead has none yet.
    await part('discussion', lead, async () => {
      const existing = await Chat.findOne({ tenantId, kind: 'record', 'ref.kind': 'lead', 'ref.id': lead._id });
      if (existing && (await ChatMessage.exists({ tenantId, chatId: existing._id, kind: 'text' }))) return;
      await recordChat(manager, { kind: 'lead', id });
      const chat = await Chat.findOne({ tenantId, kind: 'record', 'ref.kind': 'lead', 'ref.id': lead._id });
      const boss = users.manager;
      const other = seller && String(seller._id) !== String(boss._id) ? seller : users.leader;
      if (!chat || !other) return;
      if (!chat.members.some((m) => String(m.userId) === String(other._id))) await Chat.updateOne({ tenantId, _id: chat._id }, { $push: { members: { userId: other._id, joinedAt: new Date() } } });
      await writeHistory(tenantId, await Chat.findOne({ tenantId, _id: chat._id }), [
        [other, 300, `Visited ${lead.company || nameOf(lead)} yesterday. They want the ${(lead.interest || 'work').toLowerCase()} done before month end.`],
        [boss, 240, `@${other.name} good. Send the quotation from the lead so it is tracked, and plan the next visit.`, 'text', [other]],
        [other, 200, 'Quotation sent. Visit planned for tomorrow.'],
      ]);
    });
  }

  // The admin handles a few deals too, so their own To-do list ("My list") has lead follow-ups:
  // open leads of other sales staff (not the two original sales logins, not the showcased three)
  // are handed to the admin, with follow-ups overdue and due today.
  await part('admin follow-ups', { leadNo: '-' }, async () => {
    const handOver = await Lead.find({
      tenantId, stage: { $in: [...DEAL_STAGES, 'New Enquiry'] }, _id: { $nin: picked.map((l) => l._id) },
      assigneeId: { $nin: [null, users.admin._id, ...sellers] },
    }).sort({ followUp: 1, leadNo: 1 }).limit(ADMIN_FOLLOW_UPS.length);
    for (const [k, lead] of handOver.entries()) {
      await leads.update(admin, String(lead._id), { assigneeId: String(users.admin._id) });
      await Lead.updateOne({ tenantId, _id: lead._id }, { $set: { followUp: ymd(ADMIN_FOLLOW_UPS[k]) } });
    }
  });
  await tl.apply();
  return problems;
}
