import { Lead, Customer } from '../../models/index.js';
import { WaNumber, WaThread, WaMessage, WaLabel, WaQuickReply, WaOptOut } from './model.js';
import { loadSettings, normalizePhone } from './config.js';
import { findOrCreateThread, matchRecords, previewOf } from './common.js';
import * as inbox from './inbox.service.js';
import { addOptOut } from './bulk.service.js';
import { ago, timeline, backdate, inBranch, oid } from '../../scripts/demo-kit.js';

const MIN = 60_000;

const LABELS = [
  ['Hot lead', '#e5334d'], ['Quotation sent', '#b07d0e'], ['Complaint', '#8a63d2'], ['Paid', '#12a36b'], ['Follow up', '#2f6fe4'],
  ['Site visit booked', '#5c7cfa'], ['AMC renewal', '#d9480f'], ['New customer', '#0e9aa7'],
];
const QUICK_REPLIES = [
  ['hello', 'Hello {name}, thank you for contacting us! How can we help you today?'],
  ['location', 'Our office: 12 Anna Salai, Chennai 600002. Open Monday to Saturday, 9:30 am to 6:30 pm.'],
  ['visit', 'Our engineer can visit you tomorrow between 11 am and 1 pm. Shall I confirm the slot?'],
  ['thanks', 'Thank you {name}! Please message us here any time you need help.'],
  ['price', 'Our 4-camera HD kit with DVR, hard disk and installation starts at ₹18,500 + GST. Shall I send the detailed quotation?'],
  ['amc', 'Our AMC covers two preventive visits a year and free labour for breakdowns. The yearly charge depends on the number of devices.'],
  ['payment', 'You can pay by UPI to demoservices@hdfcbank or by bank transfer. Please share the screenshot once paid.'],
  ['gst', 'Please share your GST number and billing address so we can prepare the invoice.'],
];

/**
 * Chats: { num, kind: 'lead' | 'customer' | 'new', name (new numbers), script }. Script steps, in
 * time order: [type, daysAgo, 'hh:mm', …]:
 *   in    text                      a message from the customer (inbound only: sample numbers never send)
 *   note  who, text                 an internal note
 *   assign who                      the admin assigns the chat
 *   take  who                       a person takes the chat
 *   team  who, [people]             who handles the chat, main person first (set by that person)
 *   label who, [labels]             labels set by that person
 *   close who                       closed by that person
 *   lead  who, { lead fields }      a lead created from the chat by that person
 *   stop                            the customer replied STOP (do-not-message list)
 */
const CHATS = [
  { num: 'chn', kind: 'lead', script: [
    ['in', 3, '10:05', 'Hi, I saw your Instagram post about the CCTV offer. Is the 4 camera combo still available?'],
    ['in', 3, '10:06', 'Need it for my shop in T. Nagar'],
    ['assign', 3, '10:30', 'sales'],
    ['team', 3, '10:50', 'admin', ['sales', 'support']],
    ['note', 3, '11:10', 'sales', 'Called him. Wants 4 cameras + DVR; visiting on Thursday.'],
    ['label', 3, '11:12', 'sales', ['Hot lead', 'Site visit booked']],
    ['in', 1, '18:40', 'Sir, what time will your engineer come on Thursday?'],
    ['in', 0, '09:12', 'Please confirm the timing'],
  ] },
  { num: 'chn', kind: 'lead', script: [
    ['in', 0, '08:55', 'Good morning. Do you have biometric attendance machines for 40 staff?'],
    ['in', 0, '08:56', 'Our office is in Guindy'],
    ['in', 0, '09:20', 'Please share the price list'],
  ] },
  { num: 'chn', kind: 'customer', script: [
    ['in', 2, '16:20', 'Camera 3 is showing no video since morning'],
    ['in', 2, '16:21', 'Already restarted the DVR, still the same'],
    ['assign', 2, '16:45', 'support'],
    ['note', 2, '17:05', 'support', 'Raised a service ticket. Murugan will visit tomorrow at 11 am.'],
    ['label', 2, '17:06', 'support', ['Complaint']],
    ['in', 1, '13:30', 'Technician came and fixed it. Thank you!'],
    ['close', 1, '14:00', 'support'],
  ] },
  { num: 'chn', kind: 'customer', script: [
    ['in', 1, '12:10', 'Payment done for the invoice by UPI.'],
    ['in', 1, '12:11', 'UTR 4521 8890 1123'],
    ['take', 1, '12:30', 'admin'],
    ['label', 1, '12:32', 'admin', ['Paid']],
    ['note', 1, '12:40', 'admin', 'Matched with the bank statement; the receipt will be emailed.'],
    ['in', 0, '10:02', 'Please send the receipt'],
  ] },
  { num: 'chn', kind: 'new', name: 'Vignesh Hardware', script: [
    ['in', 0, '11:15', 'Hello, I need a quote for 8 cameras for my warehouse in Ambattur.'],
    ['in', 0, '11:16', 'Night vision required'],
  ] },
  { num: 'chn', kind: 'new', name: 'Ramya V', script: [
    ['in', 4, '19:10', 'We are an apartment association in Velachery, 48 flats. Need video door phones for all.'],
    ['take', 4, '19:30', 'sales2'],
    ['lead', 4, '19:35', 'sales2', { firstName: 'Ramya', lastName: 'Venkat', company: 'Lakshmi Apartments Owners Association', interest: 'Video door phone', location: 'Velachery', priority: 'Hot', value: 48000000 }],
    ['note', 4, '19:40', 'sales2', 'Shared the brochure by email. Committee meeting on Sunday.'],
    ['label', 4, '19:41', 'sales2', ['Follow up', 'New customer']],
    ['in', 2, '10:00', 'The committee approved a site visit. Can you come on Saturday?'],
    ['note', 2, '10:20', 'sales2', 'Visit booked for Saturday 11 am.'],
  ] },
  { num: 'chn', kind: 'lead', script: [
    ['in', 9, '15:00', 'Do you do AMC for cameras installed by another company?'],
    ['note', 9, '15:30', 'karthik', 'Yes. Sent the AMC brochure by email; 12 cameras, 1 NVR.'],
    ['label', 9, '15:31', 'karthik', ['Quotation sent', 'AMC renewal']],
    ['in', 8, '11:20', 'Thanks, we will go with your AMC from next month.'],
    ['close', 8, '12:00', 'karthik'],
  ] },
  { num: 'chn', kind: 'customer', script: [
    ['in', 6, '10:45', 'Our AMC expires this month. Please send the renewal quote.'],
    ['assign', 6, '11:00', 'manager'],
    ['team', 6, '11:20', 'admin', ['manager', 'sales', 'support']],
    ['label', 6, '11:30', 'manager', ['AMC renewal', 'Quotation sent']],
    ['note', 6, '11:35', 'manager', 'Renewal quotation sent by email.'],
    ['in', 5, '17:10', 'Received. We will process the payment next week.'],
  ] },
  { num: 'chn', kind: 'lead', anyLead: true, script: [
    ['in', 7, '12:30', 'Is the quotation inclusive of GST?'],
    ['note', 7, '12:50', 'sales', 'Told him prices are + 18% GST.'],
    ['in', 7, '13:05', 'OK. Will discuss with my partner and confirm.'],
    ['label', 7, '13:10', 'sales', ['Quotation sent']],
    ['in', 0, '12:40', 'We are ready to go ahead. Please send the final invoice'],
  ] },
  { num: 'chn', kind: 'new', name: 'Mohammed Rafi', script: [
    ['in', 1, '20:15', 'Do you install cameras in Pallavaram? Need 2 cameras for my house'],
  ] },
  { num: 'chn', kind: 'new', name: 'Arun', script: [
    ['in', 5, '09:40', 'Sir any vacancy for CCTV technician? I have 2 years experience'],
    ['note', 5, '10:15', 'admin', 'Not a customer enquiry. Asked him to email his CV to the office.'],
    ['close', 5, '10:16', 'admin'],
  ] },
  { num: 'chn', kind: 'customer', script: [
    ['in', 8, '16:05', 'We need 2 more cameras at the back gate. Same model as before.'],
    ['assign', 8, '16:30', 'sales'],
    ['note', 8, '17:00', 'sales', 'Quotation for 2 bullet cameras sent.'],
    ['label', 8, '17:01', 'sales', ['Quotation sent']],
    ['in', 6, '10:10', 'Approved. When can you install?'],
    ['note', 6, '10:30', 'sales', 'Installation booked with the service team for Monday.'],
  ] },
  { num: 'chn', kind: 'new', name: 'Offers', script: [
    ['in', 10, '11:00', 'Hi, got your number from a friend. Interested in door phones.'],
    ['in', 9, '18:30', 'STOP'],
    ['stop', 9, '18:30'],
  ] },
  { num: 'cbe', kind: 'lead', script: [
    ['in', 2, '11:00', 'Hello, we run a clinic in RS Puram. Need cameras for the reception and pharmacy.'],
    ['team', 2, '11:20', 'admin', ['divya', 'prakash']],
    ['note', 2, '11:40', 'divya', 'Clinic with 2 floors; suggested 6 dome cameras. Visit on Wednesday.'],
    ['label', 2, '11:41', 'divya', ['Site visit booked']],
    ['in', 0, '10:30', 'Can the visit be after 3 pm? Doctor is busy in the morning'],
  ] },
  { num: 'cbe', kind: 'lead', anyLead: true, script: [
    ['in', 5, '14:20', 'What is the price difference between 2MP and 4MP cameras?'],
    ['note', 5, '14:45', 'prakash', 'Explained; he prefers 4MP IP cameras. Quote to follow.'],
    ['label', 5, '14:46', 'prakash', ['Hot lead', 'Quotation sent']],
    ['in', 4, '10:05', 'Got the quotation. Can you do a small discount for 10 cameras?'],
    ['note', 4, '10:30', 'prakash', 'Offered 5% on cameras; waiting for his reply.'],
  ] },
  { num: 'cbe', kind: 'customer', script: [
    ['in', 7, '09:15', 'Biometric machine not syncing attendance since yesterday'],
    ['take', 7, '09:40', 'suresh'],
    ['label', 7, '09:41', 'suresh', ['Complaint']],
    ['note', 7, '09:45', 'suresh', 'Senthil will check the network cable today.'],
    ['in', 6, '17:20', 'Working now. Thanks for the quick support.'],
    ['close', 6, '17:45', 'suresh'],
  ] },
  { num: 'cbe', kind: 'new', name: 'Kovai Textiles', script: [
    ['in', 0, '09:30', 'Need CCTV for our weaving unit in Singanallur, around 16 cameras.'],
    ['in', 0, '09:31', 'Please call me after 11'],
  ] },
  { num: 'cbe', kind: 'new', name: 'Sakthi Bakery', script: [
    ['in', 1, '19:50', 'Do you have Wi-Fi cameras that I can see on my mobile?'],
  ] },
  { num: 'cbe', kind: 'customer', script: [
    ['in', 3, '15:10', 'Sent the balance payment by bank transfer today.'],
    ['take', 3, '15:30', 'divya'],
    ['label', 3, '15:31', 'divya', ['Paid']],
    ['note', 3, '15:40', 'divya', 'Accounts confirmed the receipt.'],
  ] },
];

/**
 * Demo data that does not pretend Meta sent or delivered anything:
 *  - labels and quick replies (configuration-independent records); template drafts come from the
 *    ready-made library (library.js), added when the templates page first opens;
 *  - two "sample" numbers (Chennai for everyone, Coimbatore for its branch team) with chats from
 *    leads, customers and unknown numbers: inbound messages, internal notes and what staff did in
 *    the inbox (assign, take, labels, close, a lead created from a chat). Sample numbers are clearly
 *    marked in the UI and can never send, so no chat has an outbound message;
 *  - the do-not-message list: one number added by the manager, one customer who replied STOP.
 * No bulk campaigns: creating one needs a connected real number.
 */
export async function seedWhatsApp({ tenant, users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const tenantId = tenant._id;
  const settings = await loadSettings(ctx);
  const tl = timeline(tenantId, [[WaMessage, 'at']]);
  const now = Date.now();
  const team = users.team?.length ? users.team : Object.values(users);
  const person = (k) => users[k] || team.find((u) => u.email.split('@')[0] === k) || null;
  const ctxs = new Map();
  const ctxOf = async (k) => {
    if (!ctxs.has(k)) ctxs.set(k, await ctxFor(person(k)));
    return ctxs.get(k);
  };
  const branchId = (code) => (users.branches || []).find((b) => b.code === code)?._id || null;
  const setup = ago(60, 10);

  const labels = await WaLabel.insertMany(LABELS.map(([name, color]) => ({ tenantId, name, color, createdAt: setup, updatedAt: setup })), { timestamps: false });
  const labelId = Object.fromEntries(labels.map((l) => [l.name, String(l._id)]));
  await WaQuickReply.insertMany(QUICK_REPLIES.map(([title, body]) => ({ tenantId, title, body, createdAt: setup, updatedAt: setup })), { timestamps: false });

  const numbers = {
    chn: await WaNumber.create({ tenantId, label: 'Sample number (demo data)', displayNumber: 'Sample', sample: true, enabled: true, access: 'everyone' }),
    cbe: await WaNumber.create({
      tenantId, label: 'Coimbatore sample (demo data)', displayNumber: 'Sample', sample: true, enabled: true, access: 'selected',
      memberIds: ['suresh', 'divya', 'prakash'].map(person).filter(Boolean).map((u) => u._id), defaultAssigneeId: person('divya')?._id || null,
    }),
  };
  await backdate(WaNumber, tenantId, Object.values(numbers).map((n) => [n._id, { createdAt: setup, updatedAt: setup }]));

  // People the chats are with: WhatsApp enquiries first, then other open leads, then customers.
  const usedPhones = new Set();
  const open = { stage: { $nin: ['Closed Won', 'Closed Lost'] }, phone: { $nin: [null, ''] } };
  const pickLead = async (code, any) => {
    const f = { tenantId, ...open, ...(branchId(code) ? { branchId: branchId(code) } : {}) };
    const rows = [...(any ? [] : await Lead.find({ ...f, source: 'WhatsApp' }).sort({ leadNo: -1 })), ...(await Lead.find(f).sort({ leadNo: -1 }))];
    return rows.find((l) => !usedPhones.has(normalizePhone(l.phone, settings.defaultCountryCode))) || null;
  };
  const pickCustomer = async (code) => {
    const rows = await Customer.find({ tenantId, phone: { $nin: [null, ''] }, ...(branchId(code) ? { branchId: branchId(code) } : {}) }).sort({ createdAt: 1 });
    return rows.find((c) => !usedPhones.has(normalizePhone(c.phone, settings.defaultCountryCode))) || null;
  };
  let seq = 0;
  const freshPhone = async () => {
    for (;;) {
      seq += 1;
      const p = normalizePhone(`${['88070', '90870', '63850', '77080'][seq % 4]}${String(10000 + seq * 7331).slice(-5)}`, settings.defaultCountryCode);
      const m = await matchRecords(ctx, p);
      if (!usedPhones.has(p) && !m.lead && !m.customer) return p;
    }
  };

  const leadTimes = [];
  for (const chat of CHATS) {
    const code = chat.num === 'cbe' ? 'CBE' : 'CHN';
    const number = numbers[chat.num];
    let phone, name;
    if (chat.kind === 'lead') {
      const l = await pickLead(code, chat.anyLead);
      if (l) { phone = normalizePhone(l.phone, settings.defaultCountryCode); name = [l.firstName, l.lastName].filter(Boolean).join(' '); }
    } else if (chat.kind === 'customer') {
      const c = await pickCustomer(code);
      if (c) { phone = normalizePhone(c.phone, settings.defaultCountryCode); name = c.name; }
    }
    if (!phone) { phone = await freshPhone(); name = chat.name || null; }
    usedPhones.add(phone);

    // Step times, in order and in the past (today's steps squeezed before "now").
    const times = chat.script.map(([, d, hm]) => { const [h, m] = hm.split(':').map(Number); return ago(d, h, m).getTime(); });
    for (let k = times.length - 1; k >= 0; k--) times[k] = Math.min(times[k], k === times.length - 1 ? now - 2 * MIN : times[k + 1] - 3 * MIN);
    // The chat as the webhook would have created it (linked to the matching lead / customer).
    const { thread } = await findOrCreateThread(ctx, number, phone, { name: name || undefined, sample: true });
    const id = String(thread._id);
    let unread = 0, lastIn = null, last = null, closedAt = null;
    let assignee = thread.assigneeId;
    let helpers = [];
    // Staff who only see their own (or their team's) chats get the chat assigned by the admin first.
    const reach = async (who, at) => {
      const c = await ctxOf(who);
      const uid = String(person(who)._id);
      if (c.scope === 'all' || !assignee || String(assignee) === uid || helpers.includes(uid) || (c.teamIds || []).some((x) => String(x) === String(assignee))) return;
      await tl.at(new Date(at.getTime() - 30_000), () => inbox.updateThread(ctx, id, { assigneeId: uid }));
      assignee = person(who)._id;
    };
    for (const [k, [type, , , ...args]] of chat.script.entries()) {
      const at = new Date(times[k]);
      if (type === 'in') {
        const [msg] = await WaMessage.insertMany([{ tenantId, threadId: thread._id, numberId: number._id, direction: 'in', type: 'text', body: args[0], status: 'received', at, sample: true, createdAt: at, updatedAt: at }], { timestamps: false });
        unread += 1; lastIn = at; last = msg;
        continue;
      }
      unread = 0; // someone opened the chat
      if (['note', 'label', 'close', 'lead'].includes(type)) await reach(args[0], at);
      if (type === 'assign' || type === 'take') assignee = person(args[0])._id;
      if (type === 'team') { assignee = person(args[1][0])._id; helpers = args[1].slice(1).map((k) => String(person(k)._id)); }
      if (type === 'note') await tl.at(at, async () => inbox.addNote(await ctxOf(args[0]), id, args[1]));
      else if (type === 'assign') await tl.at(at, () => inbox.updateThread(ctx, id, { assigneeId: String(person(args[0])._id) }));
      else if (type === 'take') await tl.at(at, async () => inbox.updateThread(await ctxOf(args[0]), id, { assigneeId: String(person(args[0])._id) }));
      else if (type === 'team') await tl.at(at, async () => inbox.updateThread(await ctxOf(args[0]), id, { handlerIds: args[1].map((k) => String(person(k)._id)) }));
      else if (type === 'label') await tl.at(at, async () => inbox.updateThread(await ctxOf(args[0]), id, { labelIds: args[1].map((n) => labelId[n]).filter(Boolean) }));
      else if (type === 'close') { await tl.at(at, async () => inbox.updateThread(await ctxOf(args[0]), id, { status: 'closed' })); closedAt = at; }
      else if (type === 'lead') {
        const lead = await tl.at(at, async () => inBranch(tenantId, branchId(code), async () => inbox.createLead(await ctxOf(args[0]), id, args[1])));
        leadTimes.push([lead._id, at]);
      } else if (type === 'stop') {
        // What the webhook does when a customer replies STOP.
        await WaOptOut.updateOne({ tenantId, phone, deletedAt: null }, { $setOnInsert: { source: 'keyword', note: 'Replied STOP', createdAt: at, updatedAt: at } }, { upsert: true, timestamps: false });
        await WaMessage.insertMany([{ tenantId, threadId: thread._id, numberId: number._id, direction: 'note', type: 'system', status: 'note', body: 'The customer replied STOP: this number will not get bulk messages any more.', sentByName: 'WhatsApp', at, createdAt: at, updatedAt: at }], { timestamps: false });
        unread = 1; // the STOP message itself was not opened
      }
    }
    const first = new Date(times[0]);
    const set = { createdAt: first, updatedAt: new Date(times[times.length - 1]), lastMessageAt: lastIn, lastInboundAt: lastIn, lastDirection: 'in', lastPreview: last ? previewOf(last) : undefined, unread: closedAt ? 0 : unread };
    if (closedAt) set.closedAt = closedAt;
    await backdate(WaThread, tenantId, [[thread._id, set]]);
  }

  // A number the manager put on the do-not-message list.
  const manager = await ctxOf('manager');
  await tl.at(ago(12, 16, 20), () => addOptOut(manager, { phone: '9790012345', note: 'Asked on a call not to get offers on WhatsApp' }));
  await WaOptOut.collection.updateOne({ tenantId, phone: normalizePhone('9790012345', settings.defaultCountryCode) }, { $set: { createdAt: ago(12, 16, 20), updatedAt: ago(12, 16, 20) } });

  await tl.apply();
  for (const [lid, t] of leadTimes) {
    await Lead.collection.updateOne({ tenantId, _id: oid(String(lid)) }, { $set: { createdAt: t, updatedAt: t, stageChangedAt: t, 'history.$[].at': t, 'notes.$[].at': t } });
  }
}
