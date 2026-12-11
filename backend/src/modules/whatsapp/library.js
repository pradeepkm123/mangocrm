/**
 * Ready-made message templates offered for every WhatsApp account. They are created as local
 * drafts (status DRAFT, readyMade) the first time the templates page opens for a number; staff
 * edit them and send them to Meta for review. Only Meta's answer ever makes one approved.
 *
 * Names use the neutral `crm_` prefix (lower case and underscores, as Meta requires). Blanks
 * {{1}}, {{2}} … carry realistic examples, which Meta needs for its review.
 */
const STOP = 'Reply STOP to stop these messages';

export const LIBRARY = [
  // ---------- Marketing ----------
  {
    key: 'greeting',
    name: 'crm_greeting',
    category: 'MARKETING',
    body: 'Hello {{1}}, thank you for connecting with {{2}} on WhatsApp. Send us a message here any time and our team will be glad to help you.',
    examples: ['Priya', 'Bright Home Services'],
    footer: STOP,
  },
  {
    key: 'enquiry_followup',
    name: 'crm_enquiry_followup',
    category: 'MARKETING',
    body: 'Hi {{1}}, we are following up on your enquiry about {{2}}. Would you like us to share a quotation or arrange a short call? Just reply to this message.',
    examples: ['Arun', 'solar water heaters'],
    footer: STOP,
    buttons: [{ type: 'QUICK_REPLY', text: 'Send quotation' }, { type: 'QUICK_REPLY', text: 'Call me' }],
  },
  {
    key: 'special_offer',
    name: 'crm_special_offer',
    category: 'MARKETING',
    body: 'Hello {{1}}, for a limited time we are offering {{2}} on {{3}}. The offer is open until {{4}}. Reply YES and we will share the details.',
    examples: ['Meena', '15% off', 'annual maintenance plans', '31 December'],
    footer: STOP,
  },
  {
    key: 'festival_wishes',
    name: 'crm_festival_wishes',
    category: 'MARKETING',
    body: 'Dear {{1}}, warm wishes to you and your family on {{2}}. Thank you for staying with us; we look forward to serving you in the year ahead.',
    examples: ['Karthik', 'Pongal'],
    footer: STOP,
  },
  {
    // For Birthday Automation: {{1}} = the person's first name, {{2}} = the company name.
    key: 'birthday_wishes',
    name: 'crm_birthday_wishes',
    category: 'MARKETING',
    body: 'Dear {{1}}, wishing you a wonderful birthday filled with happiness, success and beautiful memories. Thank you for being a valued part of {{2}}. Warm wishes from all of us!',
    examples: ['Priya', 'Bright Home Services'],
  },
  // ---------- Utility ----------
  {
    key: 'service_update',
    name: 'crm_service_update',
    category: 'UTILITY',
    body: 'Hello {{1}}, here is an update on your service request {{2}}: {{3}}. Reply to this message if you have any questions.',
    examples: ['Lakshmi', 'SR-1042', 'the spare part has arrived and the work continues tomorrow'],
  },
  {
    key: 'service_report',
    name: 'crm_service_report',
    category: 'UTILITY',
    body: 'Hello {{1}}, the work on your service request {{2}} was completed on {{3}}. Summary: {{4}}. Please reply here if anything still needs attention.',
    examples: ['Ravi', 'SR-1042', '8 Dec 2026', 'replaced the faulty adapter and tested all four cameras'],
  },
  {
    key: 'payment_reminder',
    name: 'crm_payment_reminder',
    category: 'UTILITY',
    body: 'Hello {{1}}, this is a reminder that Rs. {{2}} for invoice {{3}} is due on {{4}}. If you have already paid, please ignore this message.',
    examples: ['Vikram', '4,500', 'INV-2026-0042', '15 Dec 2026'],
  },
  {
    key: 'engineer_visit',
    name: 'crm_engineer_visit',
    category: 'UTILITY',
    body: 'Hello {{1}}, our engineer {{2}} will visit you on {{3}} between {{4}} for your service request. Reply here if you need a different time.',
    examples: ['Suresh', 'Manoj', '10 Dec 2026', '11 am and 1 pm'],
  },
].map((t) => ({ language: 'en', buttons: [], ...t }));
