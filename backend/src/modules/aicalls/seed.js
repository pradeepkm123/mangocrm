import { Lead, Customer } from '../../models/index.js';
import { normalizePhone } from '../calls/phone.js';
import { ago, backdate } from '../../scripts/demo-kit.js';
import { AiCallCampaign, AiCallItem } from './model.js';

/**
 * Demo AI-call campaigns (dev / SEED_DEMO only), marked "(demo data)" and `sample: true`: the calling
 * job never touches them, they cannot be started or retried, and nothing was written to the CRM. They
 * use the demo company's own leads and customers so the page shows what a finished campaign looks like.
 */

const NOTHING_SAVED = [{ text: 'Demo data: no real call was made and nothing was written to the CRM' }];

// "Mr. Suresh Kumar" → "Suresh": the greeting uses the first name without a title.
const firstName = (name) => name.replace(/^(mr|mrs|ms|miss|dr|m\/s)\.?\s+/i, '').split(/\s+/)[0];

const talk = (...lines) => lines.map(([who, text]) => `${who}: ${text}`).join('\n');

const FOLLOW_UP = [
  {
    status: 'done', durationSec: 142,
    result: { outcome: 'interested', interest: 'high', requirement: 'Four cameras and a DVR for the shop', timeline: 'This month', followUpDate: 3, summary: 'Still interested in the quotation. Wants the engineer to check the shop entrance before confirming; asked for a visit on Friday.', language: 'en' },
    transcript: (n) => talk(
      ['assistant', `Hello ${n}, this is Anu, an AI assistant calling from our company. Is this a good time to talk for two minutes?`],
      ['user', 'Yes, tell me.'],
      ['assistant', 'You asked us about the camera quotation last week. Are you still planning to go ahead?'],
      ['user', 'Yes, but I want your engineer to see the entrance first. There is a lot of sunlight there.'],
      ['assistant', 'That makes sense. Shall I ask our team to arrange a visit? Which day suits you?'],
      ['user', 'Friday morning is fine.'],
      ['assistant', 'Thank you. Our team will call you to confirm the Friday visit. Have a good day!'],
    ),
  },
  {
    status: 'done', durationSec: 64,
    result: { outcome: 'callback', interest: 'medium', callbackDate: 1, callbackTime: '17:00', humanRequested: true, summary: 'Busy at a site. Asked for a call from the sales team tomorrow evening about the price.', language: 'ta' },
    transcript: (n) => talk(
      ['assistant', `Vanakkam ${n}, naan Anu, an AI assistant. Ungalukku rendu nimisham pesa mudiyuma?`],
      ['user', 'Ippo site-la irukken. Naalai saayangalam sales team-la yaaraavadhu koopidunga.'],
      ['assistant', 'Sari, naalai maalai ainthu manikku namma team ungalai koopiduvaanga. Nandri!'],
    ),
  },
  {
    status: 'done', durationSec: 51,
    result: { outcome: 'not_interested', interest: 'none', summary: 'Already bought from another supplier last month. Polite; no further follow-up needed.', language: 'en' },
    transcript: (n) => talk(
      ['assistant', `Hello ${n}, this is Anu, an AI assistant calling from our company. Is this a good time to talk?`],
      ['user', 'Yes, but we already bought the system from someone else.'],
      ['assistant', 'Thank you for letting us know. Is there anything else we can help with?'],
      ['user', 'No, thank you.'],
    ),
  },
  { status: 'no_answer', attempts: 3, endedReason: 'No answer', error: 'Not reached after 3 tries' },
  { status: 'busy', attempts: 3, endedReason: 'Busy', error: 'Not reached after 3 tries' },
  { status: 'skipped', error: 'Skipped by hand (demo data)' },
];

const PAYMENT = [
  {
    status: 'done', durationSec: 98,
    result: { outcome: 'promised_payment', paymentPromiseDate: 4, paymentPromiseAmount: 12500, summary: 'Agreed the bill is pending. Will pay ₹12,500 by bank transfer after their client pays them.', language: 'en' },
    transcript: (n) => talk(
      ['assistant', `Hello ${n}, this is Anu, an AI assistant calling from our accounts team. Is this a good time?`],
      ['user', 'Yes.'],
      ['assistant', 'This is a gentle reminder that one invoice is still pending. Have you had a chance to pay it?'],
      ['user', 'Not yet. I will transfer twelve thousand five hundred by Monday.'],
      ['assistant', 'Thank you. I have noted the payment for Monday. Our accounts team will share the bank details by message.'],
    ),
  },
  {
    status: 'done', durationSec: 47,
    result: { outcome: 'paid_already', summary: 'Says the invoice was paid by UPI two days ago; asked accounts to check and send the receipt.', language: 'hi' },
    transcript: (n) => talk(
      ['assistant', `Namaste ${n}, main Anu hoon, ek AI assistant. Kya abhi do minute baat ho sakti hai?`],
      ['user', 'Haan. Payment toh do din pehle UPI se kar diya tha.'],
      ['assistant', 'Dhanyavaad. Main accounts team ko check karne ke liye bol deti hoon, woh aapko receipt bhej denge.'],
    ),
  },
  { status: 'no_answer', attempts: 3, endedReason: 'No answer', error: 'Not reached after 3 tries' },
];

const addDays = (n) => (typeof n === 'number' ? new Date(Date.now() + n * 864e5).toISOString().slice(0, 10) : n);

async function campaign({ tenantId, createdBy, name, purpose, at, people, rows }) {
  const c = await AiCallCampaign.create({
    tenantId, name, purpose, language: 'auto', status: 'done', sample: true, createdBy,
    fileName: 'sample-list.xlsx', consent: { by: createdBy, at }, startedAt: at, finishedAt: new Date(at.getTime() + 3 * 3600_000),
  });
  const items = rows.slice(0, people.length).map((row, i) => {
    const p = people[i];
    const key = normalizePhone(p.phone);
    const calledAt = new Date(at.getTime() + (i + 1) * 6 * 60_000);
    const r = row.result ? Object.fromEntries(Object.entries(row.result).map(([k, v]) => [k, /Date$/.test(k) ? addDays(v) : v])) : undefined;
    return {
      tenantId, campaignId: c._id, line: i + 2, name: p.name, phone: `+91${key}`, phoneKey: key, company: p.company || undefined,
      match: p.match, status: row.status, attempts: row.attempts || (row.status === 'skipped' ? 0 : 1),
      lastAttemptAt: row.status === 'skipped' ? undefined : calledAt, calledAt: row.status === 'skipped' ? undefined : calledAt,
      providerStatus: row.status === 'done' ? 'completed' : row.status === 'busy' ? 'busy' : row.status === 'no_answer' ? 'no-answer' : undefined,
      durationSec: row.durationSec, endedReason: row.endedReason, error: row.error,
      transcript: row.transcript ? row.transcript(firstName(p.name)) : undefined,
      result: r, analysis: r ? { status: 'done', model: 'demo data' } : undefined,
      saved: row.status === 'done' ? NOTHING_SAVED : [],
    };
  });
  const docs = await AiCallItem.insertMany(items);
  await backdate(AiCallCampaign, tenantId, [[c._id, { createdAt: at, updatedAt: c.finishedAt }]]);
  await backdate(AiCallItem, tenantId, docs.map((d) => [d._id, { createdAt: at, updatedAt: d.calledAt || at }]));
}

export async function seed({ tenant, users }) {
  const tenantId = tenant._id;
  const owner = users.admin;
  if (!owner) return;
  const leads = await Lead.find({ tenantId, phone: { $nin: [null, ''] }, stage: { $in: ['Contacted', 'Quotation', 'Negotiation'] } }).sort({ leadNo: -1 }).limit(FOLLOW_UP.length).setOptions({ allBranches: true });
  const customers = await Customer.find({ tenantId, phone: { $nin: [null, ''] } }).sort({ createdAt: 1 }).limit(PAYMENT.length).setOptions({ allBranches: true });
  const valid = (p) => normalizePhone(p.phone).length === 10;
  if (leads.length) {
    await campaign({
      tenantId, createdBy: owner._id, name: 'Quotation follow-up (demo data)', purpose: 'followup', at: ago(3, 11, 0), rows: FOLLOW_UP,
      people: leads.filter(valid).map((l) => ({ name: [l.firstName, l.lastName].filter(Boolean).join(' '), phone: l.phone, company: l.company, match: { kind: 'lead', id: l._id, label: `#${l.leadNo} ${[l.firstName, l.lastName].filter(Boolean).join(' ')}` } })),
    });
  }
  if (customers.length) {
    await campaign({
      tenantId, createdBy: owner._id, name: 'Payment reminders (demo data)', purpose: 'payment', at: ago(1, 15, 0), rows: PAYMENT,
      people: customers.filter(valid).map((cu) => ({ name: cu.name, phone: cu.phone, company: cu.company, match: { kind: 'customer', id: cu._id, label: cu.name } })),
    });
  }
}
