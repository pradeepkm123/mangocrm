import { Lead } from '../../models/index.js';
import { WaNumber, WaThread, WaMessage, WaLabel, WaQuickReply } from './model.js';
import { loadSettings, normalizePhone } from './config.js';

/**
 * Demo data that does not pretend Meta sent or delivered anything:
 *  - labels and quick replies (configuration-independent records); template drafts come from the
 *    ready-made library (library.js), added when the templates page first opens;
 *  - one "sample" number with a few sample chats (inbound text and internal notes only). Sample
 *    numbers are clearly marked in the UI and can never send.
 */
export async function seedWhatsApp({ tenant, users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const tenantId = tenant._id;
  await loadSettings(ctx);

  const labels = await WaLabel.insertMany([
    { name: 'Hot lead', color: '#e5334d' }, { name: 'Quotation sent', color: '#b07d0e' }, { name: 'Complaint', color: '#8a63d2' },
    { name: 'Paid', color: '#12a36b' }, { name: 'Follow up', color: '#2f6fe4' },
  ].map((l) => ({ ...l, tenantId })));
  await WaQuickReply.insertMany([
    { title: 'hello', body: 'Hello {name}, thank you for contacting us! How can we help you today?' },
    { title: 'location', body: 'Our office: 12 Anna Salai, Chennai 600002. Open Monday to Saturday, 9:30 am to 6:30 pm.' },
    { title: 'visit', body: 'Our engineer can visit you tomorrow between 11 am and 1 pm. Shall I confirm the slot?' },
    { title: 'thanks', body: 'Thank you {name}! Please message us here any time you need help.' },
  ].map((q) => ({ ...q, tenantId })));

  const number = await WaNumber.create({ tenantId, label: 'Sample number (demo data)', displayNumber: 'Sample', sample: true, enabled: true, access: 'everyone' });
  const leads = await Lead.find({ tenantId, stage: { $in: ['New Enquiry', 'Contacted', 'Quotation'] } }).sort({ leadNo: 1 }).limit(3);
  const chats = [
    { lines: ['Hi, I saw your ad for CCTV cameras. Do you install in Chennai?', 'We need 4 cameras for our shop.'], note: 'Asked for a site visit on Saturday.', labels: [0], unread: 2, hoursAgo: 2 },
    { lines: ['Please send the quotation for the biometric device again.'], note: 'Quotation shared by email; waiting for approval.', labels: [1, 4], unread: 0, hoursAgo: 30 },
    { lines: ['The door phone screen is flickering again.', 'Can someone come today?'], note: 'Raise a service ticket if it repeats.', labels: [2], unread: 1, hoursAgo: 5 },
  ];
  for (const [i, c] of chats.entries()) {
    const lead = leads[i];
    const phone = normalizePhone(lead?.phone || `98400${String(10000 + i)}`);
    const last = new Date(Date.now() - c.hoursAgo * 3600e3);
    const thread = await WaThread.create({
      tenantId, numberId: number._id, phone, name: lead ? [lead.firstName, lead.lastName].filter(Boolean).join(' ') : `Sample customer ${i + 1}`,
      leadId: lead?._id || null, assigneeId: lead?.assigneeId || null, labelIds: c.labels.map((x) => labels[x]._id), unread: c.unread,
      lastMessageAt: last, lastInboundAt: last, lastDirection: 'in', lastPreview: c.lines[c.lines.length - 1], sample: true,
    });
    for (const [j, body] of c.lines.entries()) {
      const at = new Date(last.getTime() - (c.lines.length - j) * 60e3);
      await WaMessage.create({ tenantId, threadId: thread._id, numberId: number._id, direction: 'in', type: 'text', body, status: 'received', at, sample: true, createdAt: at });
    }
    await WaMessage.create({ tenantId, threadId: thread._id, numberId: number._id, direction: 'note', type: 'text', body: c.note, status: 'note', sentBy: users.manager._id, sentByName: users.manager.name, sample: true });
  }
}
