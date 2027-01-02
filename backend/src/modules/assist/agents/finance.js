import { z } from 'zod';
import mongoose from 'mongoose';
import { BillingDoc, Customer } from '../../../models/index.js';
import { can, hasFeature } from '../../../middleware/auth.js';
import { branchMatch } from '../../../models/plugins.js';
import { ApiError } from '../../../utils/errors.js';
import { openableIds } from '../../../services/openable.js';
import { recordPayment } from '../../../services/billing.service.js';
import { listApprovals, decideApproval } from '../../billing-plus/credit.js';
import { listVendors } from '../../billing-plus/parties.js';
import { t, inr, plural, names, findCustomers, sameName, customerLine, shortDate } from './common.js';

const PAYABLE = ['Unpaid', 'Partially Paid'];
const balance = { $subtract: ['$totals.grandTotal', { $add: [{ $ifNull: ['$amountPaid', 0] }, { $ifNull: ['$amountCredited', 0] }] }] };
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const billingOn = (ctx) => hasFeature(ctx, 'billing');

/** Finance agent: money still to come in, by customer (invoices unpaid or part paid). */
export const outstanding = {
  id: 'finance.outstanding',
  agent: 'finance',
  level: 1,
  allowed: (ctx) => can(ctx, 'billing.view') && billingOn(ctx),
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    const now = new Date();
    const rows = await BillingDoc.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), type: 'invoice', status: { $in: PAYABLE } } },
      { $project: { customerId: 1, name: '$customerSnapshot.name', due: balance, dueDate: 1 } },
      { $match: { due: { $gt: 0 } } },
      {
        $group: {
          _id: '$customerId', name: { $first: '$name' }, due: { $sum: '$due' }, n: { $sum: 1 },
          overdue: { $sum: { $cond: [{ $and: [{ $eq: [{ $type: '$dueDate' }, 'date'] }, { $lt: ['$dueDate', now] }] }, '$due', 0] } },
          oldest: { $min: '$dueDate' },
        },
      },
      { $sort: { due: -1 } },
    ]);
    const total = rows.reduce((a, r) => a + r.due, 0);
    const overdue = rows.reduce((a, r) => a + r.overdue, 0);
    const invoices = rows.reduce((a, r) => a + r.n, 0);
    if (!rows.length) {
      return { title: 'Outstanding payments', empty: true, say: t(lang, { en: () => 'Nothing is outstanding. Every invoice is paid.', ta: () => 'நிலுவைத் தொகை எதுவும் இல்லை. எல்லா இன்வாய்ஸ்களும் செலுத்தப்பட்டுள்ளன.', hi: () => 'कोई बकाया नहीं है। सभी इनवॉइस का भुगतान हो चुका है।' }) };
    }
    const top = rows.slice(0, 8);
    const opens = await openableIds(ctx, 'customer', top.map((r) => r._id));
    return {
      title: 'Outstanding payments',
      say: t(lang, {
        en: () => `${inr(total)} is outstanding from ${plural(rows.length, 'customer')} on ${plural(invoices, 'invoice')}${overdue ? `, ${inr(overdue)} of it overdue` : ''}. Most is from ${names(top.slice(0, 3).map((r) => r.name))}.`,
        ta: () => `${rows.length} வாடிக்கையாளர்களிடமிருந்து ${invoices} இன்வாய்ஸ்களில் ${inr(total)} நிலுவையில் உள்ளது${overdue ? `; அதில் ${inr(overdue)} தவணை தாண்டியது` : ''}.`,
        hi: () => `${rows.length} ग्राहकों से ${invoices} इनवॉइस पर ${inr(total)} बकाया है${overdue ? `, जिसमें ${inr(overdue)} की तारीख निकल चुकी है` : ''}।`,
      }),
      stats: [
        { label: 'Outstanding', value: inr(total), note: plural(invoices, 'invoice') },
        { label: 'Overdue', value: inr(overdue), tone: overdue ? 'bad' : undefined },
        { label: 'Customers', value: String(rows.length) },
      ],
      rows: top.map((r) => ({
        title: r.name || 'Customer',
        sub: `${plural(r.n, 'invoice')}${r.oldest ? ` · oldest due ${shortDate(r.oldest)}` : ''}`,
        right: inr(r.due),
        tone: r.overdue ? 'bad' : undefined,
        to: opens.has(String(r._id)) ? `/customers/${r._id}` : undefined,
      })),
      more: { label: 'Open Billing', to: '/billing?tab=invoice' },
    };
  },
};

/** "Create an invoice for Sample Traders": the New invoice page, with the customer picked (level 2). */
export const newInvoice = {
  id: 'billing.invoice',
  agent: 'finance',
  level: 2,
  allowed: (ctx) => can(ctx, 'billing.create') && can(ctx, 'customers.view') && billingOn(ctx),
  args: z.object({ customer: z.string().trim().max(120).optional(), customerId: id.optional() }).strict(),
  async run(ctx, { customer, customerId }, lang) {
    const open = (c) => ({
      title: 'New invoice',
      open: `/billing/new?type=invoice&customer=${c._id}`,
      done: true,
      say: t(lang, { en: () => `Opening a new invoice for ${c.name}.`, ta: () => `${c.name}-க்கு புதிய இன்வாய்ஸ் திறக்கிறேன்.`, hi: () => `${c.name} के लिए नया इनवॉइस खोल रहा हूँ।` }),
    });
    if (customerId) {
      const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: customerId }).select('name').lean();
      if (!c) throw ApiError.notFound('Customer not found');
      return open(c);
    }
    if (!customer) return { title: 'New invoice', open: '/billing/new?type=invoice', done: true, say: t(lang, { en: () => 'Opening a new invoice.', ta: () => 'புதிய இன்வாய்ஸ் திறக்கிறேன்.', hi: () => 'नया इनवॉइस खोल रहा हूँ।' }) };
    const found = await findCustomers(ctx, customer);
    // One match, or one with exactly that name; two with the same name are asked about.
    const exact = found.filter((c) => sameName(c.name, customer));
    if (found.length === 1 || exact.length === 1) return open(found.length === 1 ? found[0] : exact[0]);
    if (!found.length) {
      return {
        title: 'New invoice', empty: true,
        say: t(lang, { en: () => `I couldn't find a customer called ${customer}. Say the name again, or add them as a new customer first.`, ta: () => `${customer} என்ற வாடிக்கையாளர் இல்லை. பெயரை மீண்டும் சொல்லுங்கள்.`, hi: () => `${customer} नाम का कोई ग्राहक नहीं मिला। नाम फिर से बताइए।` }),
      };
    }
    return {
      title: 'New invoice: which customer?',
      say: t(lang, { en: () => `I found ${found.length} customers like ${customer}. Which one?`, ta: () => `${customer} போல ${found.length} வாடிக்கையாளர்கள் உள்ளனர். யார்?`, hi: () => `${customer} जैसे ${found.length} ग्राहक मिले। कौन सा?` }),
      choices: found.map((c) => ({ label: c.name, sub: customerLine(c), args: { customerId: String(c._id) } })),
    };
  },
};

/** "Prepare a new purchase order": the New purchase page, with the vendor picked when one is named (level 2). */
export const newPurchase = {
  id: 'purchase.new',
  agent: 'finance',
  level: 2,
  allowed: (ctx) => can(ctx, 'purchases.create') && billingOn(ctx),
  args: z.object({ vendor: z.string().trim().max(120).optional(), vendorId: id.optional() }).strict(),
  async run(ctx, { vendor, vendorId }, lang) {
    const open = (v) => ({
      title: 'New purchase',
      open: v ? `/billing/purchases/new?vendor=${v.id}` : '/billing/purchases/new',
      done: true,
      say: t(lang, {
        en: () => (v ? `Opening a new purchase from ${v.name}.` : 'Opening a new purchase.'),
        ta: () => (v ? `${v.name}-இடமிருந்து புதிய கொள்முதல் திறக்கிறேன்.` : 'புதிய கொள்முதல் திறக்கிறேன்.'),
        hi: () => (v ? `${v.name} से नई खरीद खोल रहा हूँ।` : 'नई खरीद खोल रहा हूँ।'),
      }),
    });
    if (vendorId) return open({ id: vendorId, name: 'the vendor' });
    if (!vendor || !can(ctx, 'vendors.view')) return open(null);
    const { data } = await listVendors(ctx, { q: vendor, page: 1, limit: 5 });
    const list = (data || []).map((v) => ({ id: String(v._id || v.id), name: v.name }));
    if (list.length === 1) return open(list[0]);
    if (!list.length) return { ...open(null), say: t(lang, { en: () => `There is no vendor called ${vendor}, so I'm opening a new purchase without one.`, ta: () => `${vendor} என்ற விற்பனையாளர் இல்லை. புதிய கொள்முதல் திறக்கிறேன்.`, hi: () => `${vendor} नाम का कोई विक्रेता नहीं है, इसलिए नई खरीद बिना विक्रेता के खोल रहा हूँ।` }) };
    return {
      title: 'New purchase: which vendor?',
      say: t(lang, { en: () => `I found ${list.length} vendors like ${vendor}. Which one?`, ta: () => `${vendor} போல ${list.length} விற்பனையாளர்கள். யார்?`, hi: () => `${vendor} जैसे ${list.length} विक्रेता मिले। कौन सा?` }),
      choices: list.map((v) => ({ label: v.name, args: { vendorId: v.id } })),
    };
  },
};

/** The customer's invoices with a balance, oldest first. */
async function payableInvoices(ctx, customerId) {
  return BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, customerId: new mongoose.Types.ObjectId(String(customerId)), type: 'invoice', status: { $in: PAYABLE } } },
    { $project: { number: 1, date: 1, dueDate: 1, due: balance } },
    { $match: { due: { $gt: 0 } } },
    { $sort: { date: 1, _id: 1 } },
  ]);
}

/**
 * "Record a payment of 5,000 from Sample Traders": against the oldest invoice it fits (level 4: the
 * person's password again, then yes). A payment larger than any one invoice's balance is left to the
 * Payments page, where it can be split.
 */
export const recordPaymentSkill = {
  id: 'finance.payment',
  agent: 'finance',
  level: 4,
  allowed: (ctx) => can(ctx, 'payments.create') && billingOn(ctx),
  args: z.object({
    customer: z.string().trim().max(120).optional(),
    customerId: id.optional(),
    docId: id.optional(),
    amount: z.number().positive().max(1e9),
    mode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other']).default('Cash'),
  }).strict(),
  async propose(ctx, a, lang) {
    let customer;
    if (a.customerId) customer = await Customer.findOne({ tenantId: ctx.tenantId, _id: a.customerId }).select('name company phone city').lean();
    else {
      const found = await findCustomers(ctx, a.customer);
      const exact = found.filter((c) => sameName(c.name, a.customer));
      if (found.length > 1 && exact.length !== 1) {
        return {
          title: 'Record a payment: which customer?',
          say: t(lang, { en: () => `Which ${a.customer}?`, ta: () => `எந்த ${a.customer}?`, hi: () => `कौन से ${a.customer}?` }),
          choices: found.map((c) => ({ label: c.name, sub: customerLine(c), args: { ...a, customer: undefined, customerId: String(c._id) } })),
        };
      }
      customer = exact.length === 1 ? exact[0] : found[0];
    }
    if (!customer) {
      return { title: 'Record a payment', empty: true, say: t(lang, { en: () => `I couldn't find a customer called ${a.customer}.`, ta: () => `${a.customer} என்ற வாடிக்கையாளர் இல்லை.`, hi: () => `${a.customer} नाम का कोई ग्राहक नहीं मिला।` }) };
    }
    const paise = Math.round(a.amount * 100);
    const open = await payableInvoices(ctx, customer._id);
    const owed = open.reduce((s, d) => s + d.due, 0);
    const doc = open.find((d) => d.due >= paise);
    if (!doc) {
      return {
        title: 'Record a payment', empty: true,
        say: t(lang, {
          en: () => (owed ? `${customer.name} owes ${inr(owed)}, and ${inr(paise)} is more than any one invoice's balance. Record it on the Payments page, where it can be split.` : `${customer.name} has no unpaid invoices.`),
          ta: () => (owed ? `${customer.name} ${inr(owed)} செலுத்த வேண்டும். ${inr(paise)} எந்த ஒரு இன்வாய்ஸின் நிலுவையையும் விட அதிகம். Payments பக்கத்தில் பதிவு செய்யுங்கள்.` : `${customer.name}-க்கு செலுத்தப்படாத இன்வாய்ஸ் இல்லை.`),
          hi: () => (owed ? `${customer.name} पर ${inr(owed)} बकाया है, और ${inr(paise)} किसी एक इनवॉइस के बकाये से ज़्यादा है। इसे Payments पेज पर दर्ज करें।` : `${customer.name} का कोई बकाया इनवॉइस नहीं है।`),
        }),
        more: owed ? { label: 'Open Payments', to: '/payments' } : undefined,
      };
    }
    return {
      title: 'Record a payment',
      say: t(lang, {
        en: () => `Record ${inr(paise)} ${a.mode.toLowerCase()} from ${customer.name} against invoice ${doc.number}? This changes money records, so please type your password to confirm.`,
        ta: () => `${customer.name}-இடமிருந்து ${inr(paise)} இன்வாய்ஸ் ${doc.number}-க்கு பதிவு செய்யவா? உறுதிப்படுத்த உங்கள் கடவுச்சொல்லை உள்ளிடுங்கள்.`,
        hi: () => `${customer.name} से ${inr(paise)} इनवॉइस ${doc.number} पर दर्ज करूँ? पक्का करने के लिए अपना पासवर्ड डालें।`,
      }),
      stats: [
        { label: 'Customer', value: customer.name },
        { label: 'Invoice', value: doc.number, note: `balance ${inr(doc.due)}` },
        { label: 'Amount', value: inr(paise) },
        { label: 'Mode', value: a.mode },
      ],
      proposal: { action: 'Record payment', needs: 'password', args: { customerId: String(customer._id), docId: String(doc._id), amount: a.amount, mode: a.mode } },
    };
  },
  async act(ctx, a, lang) {
    if (!a.docId) throw ApiError.badRequest('Pick the invoice first');
    const p = await recordPayment(ctx, { docId: a.docId, amount: Math.round(a.amount * 100), mode: a.mode, receivedAt: new Date(), note: 'Recorded with Mango' });
    const doc = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: a.docId }).select('number customerSnapshot.name status').lean();
    return {
      title: 'Payment recorded',
      done: true,
      say: t(lang, { en: () => `Recorded ${inr(p.amount)} from ${doc.customerSnapshot?.name} against ${doc.number}. The invoice is now ${doc.status.toLowerCase()}.`, ta: () => `${doc.customerSnapshot?.name}-இடமிருந்து ${inr(p.amount)} ${doc.number}-க்கு பதிவு செய்யப்பட்டது.`, hi: () => `${doc.customerSnapshot?.name} से ${inr(p.amount)} ${doc.number} पर दर्ज हो गया।` }),
      stats: [{ label: 'Invoice', value: doc.number }, { label: 'Received', value: inr(p.amount) }, { label: 'Status', value: doc.status }],
      more: can(ctx, 'billing.view') ? { label: `Open ${doc.number}`, to: `/billing/${a.docId}` } : undefined,
      audit: { entity: 'Payment', entityId: p._id, summary: `Mango recorded ${inr(p.amount)} against ${doc.number}` },
    };
  },
};

/** "Approve the credit request for Sample Traders" (level 4). */
export const approveCredit = {
  id: 'finance.credit',
  agent: 'finance',
  level: 4,
  allowed: (ctx) => can(ctx, 'billing.approve') && billingOn(ctx),
  args: z.object({ customer: z.string().trim().max(120).optional(), id: id.optional() }).strict(),
  async propose(ctx, a, lang) {
    const all = await listApprovals(ctx, { status: 'pending' });
    const want = a.customer?.toLowerCase();
    const list = all.filter((r) => (a.id ? String(r._id) === a.id : !want || r.customerName.toLowerCase().includes(want)));
    if (!list.length) {
      return { title: 'Credit requests', empty: true, say: t(lang, { en: () => (want ? `No credit request is waiting for ${a.customer}.` : 'No credit requests are waiting.'), ta: () => 'காத்திருக்கும் கடன் கோரிக்கைகள் இல்லை.', hi: () => 'कोई क्रेडिट अनुरोध बाकी नहीं है।' }) };
    }
    if (list.length > 1) {
      return {
        title: 'Credit requests waiting',
        say: t(lang, { en: () => `${list.length} credit requests are waiting: ${names(list.map((r) => r.customerName))}. Which one?`, ta: () => `${list.length} கடன் கோரிக்கைகள் காத்திருக்கின்றன. எது?`, hi: () => `${list.length} क्रेडिट अनुरोध बाकी हैं। कौन सा?` }),
        choices: list.slice(0, 6).map((r) => ({ label: r.customerName, sub: `${inr(r.amount)} asked by ${r.requestedByName}`, args: { id: String(r._id) } })),
      };
    }
    const r = list[0];
    return {
      title: 'Approve credit',
      say: t(lang, {
        en: () => `${r.requestedByName} asks to invoice ${r.customerName} ${inr(r.amount)}, with ${inr(r.outstanding)} already outstanding. Approve it for today? Please type your password to confirm.`,
        ta: () => `${r.customerName}-க்கு ${inr(r.amount)} இன்வாய்ஸ் செய்ய ${r.requestedByName} அனுமதி கேட்கிறார். இன்று அனுமதிக்கவா? கடவுச்சொல்லை உள்ளிடுங்கள்.`,
        hi: () => `${r.requestedByName} ${r.customerName} को ${inr(r.amount)} का इनवॉइस बनाना चाहते हैं। आज के लिए मंज़ूर करूँ? पासवर्ड डालें।`,
      }),
      stats: [
        { label: 'Customer', value: r.customerName },
        { label: 'To invoice', value: inr(r.amount) },
        { label: 'Outstanding', value: inr(r.outstanding), tone: r.overdue ? 'bad' : undefined },
        { label: 'Credit limit', value: r.creditLimit ? inr(r.creditLimit) : '—' },
      ],
      proposal: { action: 'Approve', needs: 'password', args: { id: String(r._id) } },
    };
  },
  async act(ctx, a, lang) {
    if (!a.id) throw ApiError.badRequest('Pick the request first');
    const r = await decideApproval(ctx, a.id, { approve: true, note: 'Approved with Mango' });
    return {
      title: 'Credit approved',
      done: true,
      say: t(lang, { en: () => `Approved. ${r.requestedByName} can invoice ${r.customerName} today.`, ta: () => `அனுமதிக்கப்பட்டது. ${r.requestedByName} இன்று ${r.customerName}-க்கு இன்வாய்ஸ் செய்யலாம்.`, hi: () => `मंज़ूर हो गया। ${r.requestedByName} आज ${r.customerName} का इनवॉइस बना सकते हैं।` }),
      more: { label: 'Open Billing', to: '/billing?tab=invoice&approvals=1' },
      audit: { entity: 'CreditApproval', entityId: r._id, summary: `Mango approved credit for ${r.customerName}` },
    };
  },
};
