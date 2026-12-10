import { Lead, Customer, Service, BillingDoc, Payment, Product } from '../models/index.js';
import { DEFAULT_LEAD_SOURCES } from '../config/permissions.js';
import * as leads from '../services/lead.service.js';
import * as customers from '../services/customer.service.js';
import * as services from '../services/service.service.js';
import * as billing from '../services/billing.service.js';
import { inBranch, backdate, before, ago, ymd, DAY_MS, timeline, settleRecordChats, officeHours } from './demo-kit.js';
import { Chat, ChatMessage } from '../modules/chat/model.js';
import {
  BASE_PRODUCTS, MORE_PRODUCTS, ORIGINAL_PEOPLE, CITY_BRANCH, stateOf, pincodeOf, PROSPECTS, CUSTOMERS, MALE, FEMALE, SURNAMES, sampleGstin,
} from './demo-data.js';

/**
 * Core demo records for the demo organization: products, ~60 leads, ~40 customers, ~40 service
 * tickets and three months of quotations, proformas, invoices, challans, credit notes and
 * payments. Everything goes through the CRM services with the context of the person who would
 * do it (sales executive, branch manager, technician, admin), inside that person's branch, so
 * numbering, GST, stock, scoping, branch tags and audit entries are what the app itself makes.
 * Afterwards only times are moved into the past (records, their history, audit entries, stock
 * moves and the notifications they raised), so dashboards and reports have three months of shape.
 */

const MIN = 60_000;
const H = 60 * MIN;
const clampPast = (t) => new Date(Math.min(t instanceof Date ? t.getTime() : t, Date.now() - MIN));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------------------------------------------------------------------------------------------
// Products

/** Goods each document type moves out (+) of stock, per SKU, for the planned deals. */
function plannedUse(deals) {
  const use = {};
  for (const d of deals) {
    for (const l of d.lines) use[l.sku] = (use[l.sku] || 0) + (d.movesStock ? l.qty : 0);
    for (const r of d.returns || []) use[r.sku] = (use[r.sku] || 0) - r.qty;
  }
  return use;
}

async function seedProducts({ ctx, tl, tenantId, deals }) {
  const use = plannedUse(deals);
  const P = {};
  const when = before(100);
  await tl.at(when, async () => {
    for (const p of BASE_PRODUCTS) {
      P[p.sku] = await billing.createProduct(ctx, {
        name: p.name, sku: p.sku, hsn: p.hsn, category: p.category, price: p.price * 100, gstRate: p.gstRate, ...(p.unit ? { unit: p.unit } : {}),
        ...(p.cost ? { purchasePrice: p.cost * 100, brand: p.brand } : {}),
      });
    }
    for (const p of MORE_PRODUCTS) {
      const goods = p.left != null;
      P[p.sku] = await billing.createProduct(ctx, {
        name: p.name, sku: p.sku, hsn: p.hsn, category: p.category, price: p.price * 100, gstRate: 18, unit: p.unit || (goods ? 'Nos' : 'Job'),
        ...(goods ? { brand: p.brand, purchasePrice: p.cost * 100, trackStock: true, lowStockAt: p.lowStockAt, openingStock: Math.max(0, (use[p.sku] || 0) + p.left) } : {}),
      });
    }
  });
  await backdate(Product, tenantId, Object.values(P).map((p) => [p._id, { createdAt: when, updatedAt: when }]));
  return P;
}

// ---------------------------------------------------------------------------------------------
// Leads

const ORDER = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation'];
const ORIGINAL_STAGES = ['New Enquiry', 'New Enquiry', 'Contacted', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost', 'New Enquiry', 'Contacted', 'Quotation', 'Site Visit', 'Negotiation'];
const ORIGINAL_INTERESTS = ['CCTV installation', 'Biometric attendance', 'Video door phone', 'AMC contract', 'Access control'];
/** Target stage of each new prospect, oldest first: older enquiries are mostly closed. */
const STAGE_PLAN = [
  'Closed Won', 'Closed Lost', 'Closed Won', 'Negotiation', 'Closed Won', 'Closed Lost', 'Quotation', 'Closed Won',
  'Closed Lost', 'Closed Won', 'Contacted', 'Closed Won', 'Closed Lost', 'Negotiation', 'Closed Won', 'Site Visit',
  'Closed Won', 'Quotation', 'Closed Lost', 'Closed Won', 'Negotiation', 'Quotation', 'Closed Lost', 'Site Visit',
  'Closed Won', 'Quotation', 'Contacted', 'Negotiation', 'Closed Lost', 'Site Visit', 'Quotation', 'Contacted',
  'Site Visit', 'New Enquiry', 'Contacted', 'Quotation', 'New Enquiry', 'Contacted', 'Site Visit', 'New Enquiry',
  'Contacted', 'New Enquiry', 'New Enquiry', 'Contacted', 'New Enquiry', 'New Enquiry',
];
const SOURCE_CYCLE = ['Website', 'Referral', 'WhatsApp', 'Walk-in', 'Instagram', 'Phone call', 'Website', 'Call', 'IndiaMART', 'Referral', 'WhatsApp', 'JustDial', 'Field visit', 'Other', 'Website', 'Instagram', 'WhatsApp', 'Social media', 'Referral', 'Phone call', 'Walk-in', 'Call', 'Website'];
export const EXTRA_SOURCES = ['Call', 'Instagram', 'IndiaMART', 'JustDial'];
const LOST_REASONS = ['Price too high', 'Went with a competitor', 'Budget not approved this year', 'No response after the quotation', 'Project postponed', 'Needed only one camera, not worth a visit', 'Chose a cheaper local installer'];
const INTERESTS = {
  Healthcare: ['CCTV installation', 'Biometric attendance', 'Access control'],
  Retail: ['CCTV installation', 'Wi-Fi cameras', 'Intruder alarm'],
  Residential: ['Video door phone', 'CCTV installation', 'Wi-Fi cameras'],
  Manufacturing: ['CCTV installation', 'Biometric attendance', 'AMC contract'],
  Education: ['CCTV installation', 'Biometric attendance', 'Access control'],
  'IT services': ['Access control', 'Network & PoE cabling', 'Biometric attendance'],
  Logistics: ['CCTV installation', 'PTZ cameras', 'AMC contract'],
  Hospitality: ['CCTV installation', 'Video door phone', 'Access control'],
};
const VALUE = {
  'CCTV installation': [35000, 280000], 'Biometric attendance': [9000, 45000], 'Access control': [40000, 160000], 'Video door phone': [12000, 220000],
  'AMC contract': [15000, 60000], 'Wi-Fi cameras': [6000, 20000], 'Intruder alarm': [15000, 45000], 'Network & PoE cabling': [25000, 120000], 'PTZ cameras': [60000, 250000],
};
const STAGE_NOTES = {
  Contacted: ['Spoke on the phone and shared the brochure on WhatsApp.', 'Called back; wants a rough budget before a visit.', 'Customer asked for prices of {interest}.'],
  'Site Visit': ['Site visit done; camera points marked on the floor plan.', 'Measured the premises; cable route needs a false-ceiling run.', 'Met the owner on site; wants night vision at the entrance.'],
  Quotation: ['Quotation shared by e-mail and WhatsApp.', 'Sent two options: premium and budget range.', 'Revised quotation sent with installation included.'],
  Negotiation: ['Asked for 5% off and free installation.', 'Comparing with another vendor; decision this week.', 'Wants the AMC bundled for the first year.'],
  'Closed Won': ['Order confirmed. Advance to be collected on installation day.', 'PO received; installation to be scheduled.', 'Customer confirmed on call; sending the invoice.'],
};
const FIRST_NOTES = ['Enquired about {interest}. Wants a site visit and quotation.', 'Needs {interest} for the premises; asked for a call back after 4 pm.', 'Looking for {interest}; budget not shared yet.', 'Referred by an existing customer. Interested in {interest}.'];

function salesOf(people, code) {
  return {
    CHN: [people.sales, people.sales2, people.karthik, people.leader, people.sales, people.sales2, people.manager],
    CBE: [people.divya, people.prakash, people.divya, people.suresh],
    MDU: [people.ganesh, people.ganesh, people.meenakshi],
  }[code];
}
const headOf = (people, code) => ({ CHN: people.leader, CBE: people.suresh, MDU: people.meenakshi }[code]);

async function seedLeads({ R, tl, tenantId, people, ctxOf, branchId, guard }) {
  const out = [];
  const specs = [];
  // The original 14 enquiries (kept: other demo text refers to them), the oldest in the pipeline.
  ORIGINAL_PEOPLE.forEach(([title, firstName, lastName, company, city], i) => {
    const code = CITY_BRANCH[city] || 'CHN';
    const team = salesOf(people, code);
    specs.push({
      original: i, code, title, firstName, lastName, company, location: city, industry: null,
      phone: `98${String(41000000 + i * 7919).slice(0, 8)}`, email: `${firstName.toLowerCase()}@${slug(company)}.in`,
      source: DEFAULT_LEAD_SOURCES[i % DEFAULT_LEAD_SOURCES.length], interest: ORIGINAL_INTERESTS[i % ORIGINAL_INTERESTS.length],
      value: (25 + ((i * 37) % 180)) * 1000 * 100, priority: ['Hot', 'Warm', 'Cold'][i % 3], score: 20 + ((i * 13) % 75),
      followUp: ymd((i % 7) - 2), stage: ORIGINAL_STAGES[i], assignee: team[i % team.length], creator: i % 3 === 0 ? people.admin : null,
      createdAt: ago(92 - i * 2, 10 + (i % 7), (i * 17) % 60), firstNote: 'Enquired over phone. Wants a site visit and quotation.',
    });
  });
  // New prospects over the last two months; more of them recently.
  PROSPECTS.forEach(([company, area, city, code, industry], j) => {
    const female = R.chance(0.4);
    const firstName = R.pick(female ? FEMALE : MALE);
    const lastName = R.pick(SURNAMES);
    const interest = R.pick(INTERESTS[industry] || ['CCTV installation', 'Biometric attendance', 'AMC contract']);
    const [lo, hi] = VALUE[interest];
    const priority = R.weighted([['Hot', 30], ['Warm', 45], ['Cold', 25]]);
    const daysAgo = Math.round(62 * (1 - j / (PROSPECTS.length - 1)) ** 1.3);
    const stage = STAGE_PLAN[j];
    const open = ORDER.includes(stage);
    const team = salesOf(people, code);
    const assignee = team[(j * 3 + 1) % team.length];
    const fu = R.weighted([[-R.int(1, 7), 30], [0, 20], [R.int(1, 10), 50]]);
    specs.push({
      code, title: industry === 'Healthcare' && R.chance(0.5) ? 'Dr.' : female ? R.pick(['Ms.', 'Mrs.']) : 'Mr.', firstName, lastName,
      company: company || undefined, location: `${area}, ${city}`, industry, city, area,
      phone: `98420${String(10000 + j * 173).padStart(5, '0')}`, email: company ? `${firstName.toLowerCase()}@${slug(company).slice(0, 18)}.example` : undefined,
      source: SOURCE_CYCLE[(j * 5) % SOURCE_CYCLE.length], interest, value: R.money(lo, hi, 500), priority,
      score: priority === 'Hot' ? R.int(70, 95) : priority === 'Warm' ? R.int(40, 69) : R.int(10, 39),
      followUp: open ? ymd(fu) : undefined, stage, assignee, creator: R.chance(0.4) ? headOf(people, code) : null,
      createdAt: ago(daysAgo, R.int(9, 18), R.int(0, 59)), daysAgo,
      firstNote: R.pick(FIRST_NOTES).replace('{interest}', interest.toLowerCase()),
      tags: interest === 'AMC contract' ? ['AMC'] : industry === 'Residential' && company ? ['Gated community'] : undefined,
    });
  });

  let lostN = 0;
  for (const s of specs) await guard(`lead ${s.company || s.firstName}`, async () => {
    if (s.source === 'WhatsApp') s.whatsapp = s.phone;
    const creator = s.creator || s.assignee;
    const cctx = await ctxOf(creator);
    const actx = await ctxOf(s.assignee);
    const b = branchId(s.code);
    // Stage path and times.
    let path;
    if (ORDER.includes(s.stage)) path = ORDER.slice(1, ORDER.indexOf(s.stage) + 1);
    else if (s.stage === 'Closed Won') path = [...ORDER.slice(1).filter((x) => x !== 'Site Visit' || s.value > 3000000), 'Closed Won'];
    else path = [...ORDER.slice(1, 1 + R.int(1, 3)), 'Closed Lost'];
    const age = (Date.now() - s.createdAt.getTime()) / DAY_MS;
    const span = s.stage.startsWith('Closed') ? Math.min(age * 0.9, R.int(6, 30)) : age * R.int(40, 90) / 100;
    // Stage changes in office hours, in order, at least 20 minutes apart.
    const times = [];
    for (const k of path.keys()) {
      const t = officeHours(s.createdAt.getTime() + ((k + 1) / path.length) * span * DAY_MS).getTime();
      times.push(clampPast(Math.max(t, (times[k - 1] || s.createdAt).getTime() + 20 * MIN)));
    }
    const histTimes = [s.createdAt];
    const noteTimes = [s.createdAt];
    let lead = await tl.at(s.createdAt, () => inBranch(tenantId, b, () => leads.create(cctx, {
      title: s.title, firstName: s.firstName, lastName: s.lastName, company: s.company, location: s.location, phone: s.phone, whatsapp: s.whatsapp,
      email: s.email, source: s.source, industry: s.industry || undefined, interest: s.interest, value: s.value, priority: s.priority, score: s.score,
      followUp: s.followUp, assigneeId: String(s.assignee._id), note: s.firstNote, tags: s.tags,
    }, { skipDuplicateCheck: true })));
    for (const [k, stage] of path.entries()) {
      const lostReason = stage === 'Closed Lost' ? LOST_REASONS[lostN++ % LOST_REASONS.length] : undefined;
      const noteText = stage === 'Closed Lost' ? `Lost: ${lostReason.toLowerCase()}.` : R.pick(STAGE_NOTES[stage]).replace('{interest}', (s.interest || '').toLowerCase());
      lead = await tl.at(times[k], () => leads.changeStage(actx, lead._id, { stage, lostReason, note: R.chance(0.5) ? noteText : undefined }));
      histTimes.push(times[k]);
      if (stage !== 'Closed Lost' && R.chance(0.55)) {
        const t = clampPast(Math.max(times[k].getTime() + R.int(5, 90) * MIN, noteTimes[noteTimes.length - 1].getTime() + MIN));
        await tl.at(t, () => leads.addNote(actx, lead._id, noteText));
        noteTimes.push(t);
      }
    }
    const last = histTimes[histTimes.length - 1];
    out.push({ spec: s, id: lead._id, createdAt: s.createdAt, stageAt: last, histTimes, noteTimes, assignee: s.assignee, code: s.code, branchId: b });
  });
  return out;
}

/** Move each lead's own times (created, stage changes, notes) into the past. */
async function backdateLeads(tenantId, rows) {
  const docs = await Lead.find({ tenantId, _id: { $in: rows.map((r) => r.id) } }).lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  await backdate(Lead, tenantId, rows.map((r) => {
    const d = byId.get(String(r.id));
    if (!d) return [null];
    const history = (d.history || []).map((h, i) => ({ ...h, at: r.histTimes[Math.min(i, r.histTimes.length - 1)] }));
    const notes = (d.notes || []).map((n, i) => ({ ...n, at: r.noteTimes[Math.min(i, r.noteTimes.length - 1)] }));
    const updatedAt = new Date(Math.max(r.stageAt.getTime(), ...r.noteTimes.map((t) => t.getTime()), r.convertedAt?.getTime() || 0));
    return [r.id, { createdAt: r.createdAt, updatedAt, stageChangedAt: r.stageAt, history, notes, ...(r.convertedAt ? { convertedAt: r.convertedAt } : {}) }];
  }));
}

// ---------------------------------------------------------------------------------------------
// Customers

async function seedCustomers({ R, tl, tenantId, people, ctxOf, branchId, leadRows, guard }) {
  const rows = [];
  const admin = await ctxOf(people.admin);
  // The original nine, kept first (oldest): other demo seeds take "the first nine customers".
  for (const [i, [title, firstName, lastName, company, city]] of ORIGINAL_PEOPLE.slice(0, 9).entries()) {
    const code = CITY_BRANCH[city] || 'CHN';
    const state = stateOf(city);
    const when = ago(130 - i * 2, 11, 0);
    const c = await guard(`customer ${company}`, () => tl.at(when, () => inBranch(tenantId, branchId(code), () => customers.create(admin, {
      name: `${title} ${firstName} ${lastName}`, company, city, pincode: pincodeOf(city, i), state, gstin: sampleGstin(state, i + 1),
      phone: `97${String(52000000 + i * 6007).slice(0, 8)}`, email: `accounts@${slug(company)}.in`, address: `${10 + i}, Main Road, ${city}`,
    }))));
    if (c) rows.push({ doc: c, code, createdAt: when, business: true });
  }
  // Customers who came before the CRM or straight to the counter.
  const n = CUSTOMERS.length;
  for (const [k, [name, company, area, city, code]] of CUSTOMERS.entries()) {
    const state = stateOf(city);
    const when = ago(Math.round(110 - (k * 105) / n), R.int(10, 17), R.int(0, 59));
    const owner = salesOf(people, code)[k % salesOf(people, code).length];
    const by = await ctxOf(k % 3 === 0 ? people.admin : owner);
    const first = name.replace(/^(Mr|Ms|Mrs|Dr)\.\s+/, '').split(' ')[0].toLowerCase();
    const c = await guard(`customer ${name}`, () => tl.at(when, () => inBranch(tenantId, branchId(code), () => customers.create(by, {
      name, company: company || undefined, city, pincode: pincodeOf(city, 9 + k), state, gstin: company ? sampleGstin(state, 20 + k) : undefined,
      phone: `97530${String(10000 + k * 211).padStart(5, '0')}`, whatsapp: k % 2 ? `97530${String(10000 + k * 211).padStart(5, '0')}` : undefined,
      email: company ? `accounts@${slug(company).slice(0, 18)}.example` : `${first}@mail.example`,
      address: `${R.int(2, 180)}, ${R.pick(['Main Road', 'Second Street', 'Gandhi Road', 'Nehru Street', 'Bazaar Street', 'Temple Road'])}, ${area}, ${city}`,
      ownerId: String(owner._id), tags: company ? undefined : ['Home'],
    }))));
    if (c) rows.push({ doc: c, code, createdAt: when, business: !!company });
  }
  // Won leads become customers (the KS Engineering enquiry links to the existing customer).
  const won = leadRows.filter((l) => l.spec.stage === 'Closed Won');
  let skipped = 0;
  for (const l of won) await guard(`convert lead ${l.spec.company || l.spec.firstName}`, async () => {
    const ctx = await ctxOf(l.assignee);
    const at = clampPast(l.stageAt.getTime() + 2 * H);
    if (l.spec.original != null) {
      const existing = rows.find((r) => r.doc.company === l.spec.company);
      if (existing) {
        await tl.at(at, () => leads.convert(ctx, l.id, { customerId: String(existing.doc._id) }));
        l.convertedAt = at;
      }
      return;
    }
    if (skipped < 2 && won.indexOf(l) % 4 === 3) { skipped++; return; } // a couple of wins not converted yet
    const res = await tl.at(at, () => inBranch(tenantId, l.branchId, () => leads.convert(ctx, l.id, {})));
    l.convertedAt = at;
    const s = l.spec;
    const state = stateOf(s.city);
    await tl.at(at, () => customers.update(ctx, res.customer._id, {
      city: s.city, state, address: `${R.int(2, 120)}, ${s.area}, ${s.city}`, ...(s.company ? { gstin: sampleGstin(state, 60 + rows.length) } : {}),
    }));
    rows.push({ doc: res.customer, code: l.code, createdAt: at, business: !!s.company, fromLead: l });
  });
  await backdate(Customer, tenantId, rows.map((r) => [r.doc._id, { createdAt: r.createdAt, updatedAt: r.createdAt }]));
  return rows;
}

/** A customer of the branch who existed before `at` (business customers first when asked). */
function customerFor(R, custRows, code, at, { business = false, used } = {}) {
  const ok = (r) => r.createdAt.getTime() < at.getTime() - DAY_MS / 2;
  let pool = custRows.filter((r) => r.code === code && ok(r) && (!business || r.business));
  if (used) { const fresh = pool.filter((r) => !used.has(String(r.doc._id))); if (fresh.length) pool = fresh; }
  if (!pool.length) pool = custRows.filter((r) => ok(r));
  if (!pool.length) pool = custRows.slice(0, 9);
  const r = R.pick(pool);
  used?.add(String(r.doc._id));
  return r;
}

// ---------------------------------------------------------------------------------------------
// Service tickets

/** Status of each ticket, oldest first: old tickets are mostly closed, recent ones still open. */
const TICKET_PLAN = [
  'Resolved', 'Resolved', 'Cancelled', 'Resolved', 'Resolved', 'Resolved', 'Resolved', 'Resolved',
  'Resolved', 'Awaiting Payment', 'Resolved', 'Resolved', 'Resolved', 'Cancelled', 'Resolved', 'Resolved',
  'Work Pending', 'Resolved', 'Resolved', 'Awaiting Payment', 'Resolved', 'Resolved', 'In Progress', 'Resolved',
  'Awaiting Payment', 'Work Pending', 'Work Pending', 'In Progress', 'Assigned', 'Cancelled', 'In Progress', 'Awaiting Payment',
  'Work Pending', 'In Progress', 'Assigned', 'New', 'In Progress', 'Assigned', 'New', 'Assigned', 'New', 'New',
];
const ISSUES = {
  Installation: ['New installation of {n} cameras at the {place}', 'Install a video door phone at the main gate', 'Biometric device installation for {n} staff', 'Shift {n} cameras to the new block'],
  Repair: ['Camera {n} not recording since yesterday', 'NVR shows "No HDD" error', 'Door phone screen flickering', 'Biometric device not syncing attendance', 'Night vision not working on two cameras', 'Remote view on mobile stopped working'],
  Maintenance: ['Quarterly cleaning and health check', 'Cable re-routing after interior work', 'Hard disk replacement and footage backup'],
  'AMC Visit': ['Scheduled AMC visit', 'AMC preventive maintenance – all cameras'],
  Inspection: ['Site inspection before expansion', 'Camera coverage report for the insurer'],
};
const CHARGE = { Installation: [3500, 25000], Repair: [800, 4500], Maintenance: [1200, 3000], 'AMC Visit': [0, 0], Inspection: [500, 1500] };
const RESOLUTIONS = ['Issue fixed and tested with the customer.', 'Replaced the faulty adapter; all cameras recording.', 'Re-configured the NVR and the mobile app; customer verified.', 'Cleaned and re-aligned the cameras; footage checked.', 'Installed and demonstrated to the customer.', 'Replaced the hard disk and restored recording.'];
const PENDING = ['Waiting for a replacement hard disk from the vendor.', 'Customer asked to come back after the interior work.', 'Spare power adapter on order.', 'Needs a ladder truck for the pole camera; rescheduled.'];
const CANCEL = ['Customer fixed it themselves (power issue).', 'Duplicate ticket.', 'Customer postponed the work indefinitely.'];

function techsOf(people, code) {
  return {
    CHN: { techs: [people.tech, people.tech2, people.anand], helpers: [people.vignesh] },
    CBE: { techs: [people.senthil], helpers: [people.bala] },
    MDU: { techs: [people.karuppasamy], helpers: [] },
  }[code];
}
/**
 * Approximate town centres. Some demo tickets were booked with a Google Maps link a little way from
 * the customer's town centre (no random draws, so the rest of the demo stays the same).
 */
const CITY_AT = {
  Chennai: [13.0827, 80.2707], Bengaluru: [12.9716, 77.5946], Vellore: [12.9165, 79.1325], Hosur: [12.7409, 77.8253], Hyderabad: [17.385, 78.4867],
  Coimbatore: [11.0168, 76.9558], Salem: [11.6643, 78.146], Erode: [11.341, 77.7172], Kochi: [9.9312, 76.2673], Tiruppur: [11.1085, 77.3411],
  Pollachi: [10.6609, 77.0048], Mettupalayam: [11.299, 76.9346], Ooty: [11.4102, 76.695], Palakkad: [10.7867, 76.6548],
  Madurai: [9.9252, 78.1198], Trichy: [10.7905, 78.7047], Dindigul: [10.3624, 77.9695], Tirunelveli: [8.7139, 77.7567], Sivakasi: [9.4533, 77.8024],
  Karaikudi: [10.0731, 78.7732], Virudhunagar: [9.568, 77.9624], Rameswaram: [9.2876, 79.3129], Theni: [10.0104, 77.4768],
};
const BRANCH_AT = { CHN: CITY_AT.Chennai, CBE: CITY_AT.Coimbatore, MDU: CITY_AT.Madurai };
const demoMapUrl = (city, code, i) => {
  const [lat, lng] = CITY_AT[city] || BRANCH_AT[code];
  return `https://www.google.com/maps?q=${(lat + ((i * 37) % 41 - 20) / 1000).toFixed(4)},${(lng + ((i * 53) % 43 - 21) / 1000).toFixed(4)}`;
};
const deskOf = (people, code, i) => ({ CHN: i % 2 ? people.nandhini : people.support, CBE: people.suresh, MDU: people.meenakshi }[code]);

async function seedTickets({ R, tl, tenantId, people, ctxOf, branchId, custRows, guard }) {
  const admin = await ctxOf(people.admin);
  const rows = [];
  const n = TICKET_PLAN.length;
  for (const [i, status] of TICKET_PLAN.entries()) await guard(`ticket ${i + 1}`, async () => {
    const code = i < 9 ? custRows[i].code : R.weighted([['CHN', 50], ['CBE', 30], ['MDU', 20]]);
    const t0 = ago(Math.round(60 - (i * 60) / (n - 1)), R.int(9, 17), R.int(0, 59));
    const cust = i < 9 ? custRows[i] : customerFor(R, custRows, code, t0);
    const issueType = status === 'New' && i % 2 ? 'Repair' : R.weighted([['Repair', 40], ['Installation', 20], ['Maintenance', 15], ['AMC Visit', 15], ['Inspection', 10]]);
    const [lo, hi] = CHARGE[issueType];
    const charges = hi ? R.money(lo, hi, 100) : 0;
    const desc = R.pick(ISSUES[issueType]).replace('{n}', String(R.int(2, 12))).replace('{place}', R.pick(['office', 'warehouse', 'shop floor', 'entrance', 'parking area']));
    const { techs, helpers } = techsOf(people, cust.code);
    const tech = techs[i % techs.length];
    const helper = helpers.length && (issueType === 'Installation' || R.chance(0.25)) ? helpers[i % helpers.length] : null;
    const desk = await ctxOf(deskOf(people, cust.code, i));
    const tctx = await ctxOf(tech);
    const b = branchId(cust.code);
    const age = (Date.now() - t0.getTime()) / DAY_MS;
    const step = (frac) => clampPast(t0.getTime() + Math.min(age * frac, frac * 4) * DAY_MS);
    const times = { created: t0 };
    const mapUrl = i % 4 === 1 ? demoMapUrl(cust.doc.city, cust.code, i) : undefined;
    // With a map link the ticket starts with two entries (created, location pinned), both at t0.
    const hist = mapUrl ? [t0, t0] : [t0];
    let s = await tl.at(t0, () => inBranch(tenantId, b, () => services.create(desk, {
      customerId: String(cust.doc._id), kind: issueType === 'Installation' ? 'Job' : 'Service', issueType, description: desc,
      priority: R.weighted([['Normal', 55], ['High', 25], ['Urgent', 8], ['Low', 12]]), charges, address: cust.doc.address,
      ...(mapUrl ? { mapUrl } : {}),
    })));
    const go = async (when, fn) => { const r = await tl.at(when, fn); hist.push(when); return r; };
    if (status === 'Cancelled') {
      if (i % 2) await go(step(0.05), () => services.assign(desk, s._id, { technicianId: String(tech._id) }));
      await go(step(0.3), () => services.changeStatus(desk, s._id, { status: 'Cancelled', cancelReason: CANCEL[i % CANCEL.length] }));
    } else if (status !== 'New') {
      times.assigned = step(0.05);
      await go(times.assigned, () => services.assign(desk, s._id, { technicianId: String(tech._id), helperId: helper ? String(helper._id) : undefined }));
      if (status === 'Assigned') {
        await Service.collection.updateOne({ tenantId, _id: s._id }, { $set: { scheduledAt: new Date(Date.now() + R.int(2, 48) * H) } });
      } else {
        times.started = step(0.25);
        await go(times.started, () => services.changeStatus(tctx, s._id, { status: 'In Progress', note: 'Reached the site and started work.' }));
        if (status === 'Work Pending') {
          await go(step(0.4), () => services.changeStatus(tctx, s._id, { status: 'Work Pending', note: R.pick(PENDING) }));
        } else if (status === 'Awaiting Payment') {
          await go(step(0.6), () => services.changeStatus(tctx, s._id, { status: 'Awaiting Payment', note: 'Work completed; payment to be collected.' }));
          if (charges && i % 2) {
            const part = Math.round((charges * 0.4) / 10000) * 10000;
            if (part > 0) await tl.at(step(0.65), () => billing.recordPayment(admin, { serviceId: String(s._id), amount: part, mode: 'UPI', reference: `UPI${400000 + i * 37}`, receivedAt: step(0.65) }));
          }
        } else if (status === 'Resolved') {
          times.done = step(0.7);
          if (charges) {
            const at = clampPast(times.done.getTime() - 10 * MIN);
            await tl.at(at, () => billing.recordPayment(admin, { serviceId: String(s._id), amount: charges, mode: R.weighted([['UPI', 50], ['Cash', 35], ['Card', 15]]), reference: `T${1000 + i}`, receivedAt: at }));
          }
          await go(times.done, () => services.changeStatus(tctx, s._id, { status: 'Resolved', resolution: R.pick(RESOLUTIONS) }));
        }
      }
    }
    s = await Service.findOne({ tenantId, _id: s._id }).lean();
    const history = (s.history || []).map((h, k) => ({ ...h, at: hist[Math.min(k, hist.length - 1)] }));
    const last = hist[hist.length - 1];
    await backdate(Service, tenantId, [[s._id, {
      createdAt: t0, updatedAt: last, history, ...(s.startedAt ? { startedAt: times.started } : {}), ...(s.completedAt ? { completedAt: times.done } : {}),
      ...(s.siteLocation?.source === 'link' ? { 'siteLocation.at': t0 } : {}),
      ...(s.closedAt ? { closedAt: s.status === 'Resolved' ? times.done : last } : {}),
    }]]);
    rows.push({ id: s._id, status: s.status, code: cust.code, customerId: cust.doc._id, createdAt: t0 });
  });
  // Payments carry their own receivedAt; keep createdAt in step.
  const pays = await Payment.find({ tenantId, serviceId: { $in: rows.map((r) => r.id) } }).select('_id receivedAt').lean();
  await backdate(Payment, tenantId, pays.map((p) => [p._id, { createdAt: p.receivedAt, updatedAt: p.receivedAt }]));
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Billing: quotations → proformas / invoices, challans, credit notes and payments

/** [days ago, flow], oldest first. */
const DEALS = [
  [95, 'quote-invoice-paid'], [93, 'quote-invoice-partial'], [91, 'quote-invoice-partial'], [89, 'quote-invoice-unpaid'], [88, 'quote-sent'], [87, 'quote-draft-old'],
  [86, 'challan-invoice'], [84, 'direct-invoice-paid'], [82, 'quote-proforma-invoice'], [80, 'quote-rejected'], [78, 'quote-invoice-paid'], [75, 'quote-cancelled'],
  [73, 'direct-invoice-paid'], [71, 'quote-invoice-unpaid'], [68, 'quote-invoice-paid'], [66, 'invoice-cancelled'], [64, 'direct-invoice-paid'], [62, 'quote-invoice-partial'],
  [60, 'quote-rejected'], [57, 'challan-invoice'], [55, 'quote-invoice-paid'], [53, 'direct-invoice-unpaid'], [50, 'quote-invoice-paid'], [47, 'quote-proforma-invoice'],
  [45, 'direct-invoice-paid'], [43, 'quote-invoice-unpaid'], [40, 'quote-invoice-paid'], [38, 'challan-issued'], [36, 'quote-invoice-partial'], [34, 'direct-invoice-paid'],
  [31, 'quote-invoice-paid'], [29, 'quote-rejected'], [27, 'direct-invoice-paid'], [25, 'quote-invoice-unpaid'], [22, 'quote-invoice-paid'], [20, 'challan-invoice'],
  [18, 'quote-invoice-partial'], [16, 'direct-invoice-paid'], [14, 'quote-proforma'], [12, 'quote-invoice-paid'], [11, 'quote-approved'], [10, 'direct-invoice-unpaid'],
  [9, 'quote-sent'], [8, 'quote-invoice-unpaid'], [7, 'direct-invoice-paid'], [6, 'challan-draft'], [5, 'quote-sent'], [4, 'quote-invoice-partial'],
  [3, 'quote-draft'], [3, 'direct-invoice-paid'], [2, 'quote-sent'], [1, 'quote-draft'], [1, 'direct-invoice-paid'], [0, 'quote-draft'], [0, 'direct-invoice-paid'],
];
/** Product bundles a deal is made of. qty: [min, max]. */
const BUNDLES = {
  cctv: [[['CAM-D2', 'CAM-B2', 'CAM-IP4'], 4, 12], [['NVR-8', 'DVR-4'], 1, 1], [['HDD-1T', 'HDD-2T'], 1, 1], [['SMPS-10'], 1, 2], [['CBL-COAX'], 1, 3], [['BNC-10'], 1, 2], [['SRV-INST'], 1, 1]],
  bigcctv: [[['CAM-IP4', 'CAM-B2'], 10, 16], [['NVR-16'], 1, 1], [['HDD-2T'], 1, 2], [['POE-8'], 1, 2], [['SRV-INST'], 1, 1], [['SRV-AMC'], 1, 1]],
  ptz: [[['CAM-PTZ'], 1, 1], [['NVR-16'], 1, 1], [['HDD-2T'], 1, 1], [['SRV-INST'], 1, 1]],
  bio: [[['BIO-1'], 1, 2], [['SRV-INST'], 1, 1], [['SRV-AMC-BIO'], 1, 1]],
  door: [[['VDP-7', 'VDP-4'], 1, 4], [['SRV-INST'], 1, 1]],
  access: [[['ACC-RFID'], 1, 1], [['EM-600'], 1, 2], [['SRV-INST'], 1, 1]],
  alarm: [[['ALM-WL'], 1, 1], [['BAT-7AH'], 1, 2], [['SRV-SURV'], 1, 1]],
  amc: [[['SRV-AMC'], 1, 1]],
  counter: [[['CAM-WIFI', 'BAT-7AH', 'SMPS-10', 'BNC-10', 'HDD-1T', 'UPS-600'], 1, 3], [['SMPS-10', 'BNC-10', 'CBL-COAX'], 1, 2]],
};
const PRICE = Object.fromEntries([...BASE_PRODUCTS, ...MORE_PRODUCTS].map((p) => [p.sku, p]));

function planDeals(R) {
  const deals = DEALS.map(([daysAgo, flow], i) => {
    const kind = flow === 'invoice-cancelled' ? 'bio' : flow.startsWith('direct') ? R.weighted([['counter', 60], ['alarm', 20], ['bio', 20]])
      : flow.startsWith('challan') ? R.pick(['cctv', 'bigcctv', 'door'])
        : R.weighted([['cctv', 35], ['bigcctv', 8], ['ptz', 5], ['bio', 14], ['door', 12], ['access', 10], ['alarm', 8], ['amc', 8]]);
    const lines = [];
    for (const [skus, lo, hi] of BUNDLES[kind]) {
      const sku = R.pick(skus);
      const qty = R.int(lo, hi);
      const have = lines.find((l) => l.sku === sku);
      if (have) have.qty += qty; else lines.push({ sku, qty, discountPct: PRICE[sku].left != null && R.chance(0.3) ? R.pick([5, 8, 10]) : 0 });
    }
    // Goods leave stock with invoices (except those made from a challan) and with issued challans.
    const movesStock = ['quote-invoice-paid', 'quote-invoice-partial', 'quote-invoice-unpaid', 'direct-invoice-paid', 'direct-invoice-unpaid', 'quote-proforma-invoice', 'challan-invoice', 'challan-issued'].includes(flow);
    return { i, daysAgo, flow, kind, lines, movesStock, code: i < 6 ? null : R.weighted([['CHN', 55], ['CBE', 28], ['MDU', 17]]) };
  });
  // Two credit notes: a faulty power supply returned, and a price correction.
  const paid = deals.filter((d) => d.flow === 'quote-invoice-paid' && d.daysAgo < 70 && d.daysAgo > 20);
  if (paid[0]) { paid[0].credit = { kind: 'return', sku: 'SMPS-10' }; paid[0].lines.find((l) => l.sku === 'SMPS-10') || paid[0].lines.push({ sku: 'SMPS-10', qty: 2, discountPct: 0 }); paid[0].returns = [{ sku: 'SMPS-10', qty: 1 }]; }
  const partial = deals.filter((d) => d.flow === 'quote-invoice-partial' && d.daysAgo < 70);
  if (partial[0]) partial[0].credit = { kind: 'price' };
  return deals;
}

async function seedBilling({ R, tl, tenantId, people, ctxOf, branchId, custRows, P, deals, guard }) {
  const admin = await ctxOf(people.admin);
  const manager = await ctxOf(people.manager);
  const used = new Set();
  const line = (l) => {
    const p = P[l.sku];
    return { productId: String(p._id), name: p.name, hsn: p.hsn, qty: l.qty, unit: p.unit, unitPrice: p.price, gstRate: p.gstRate, discountPct: l.discountPct || 0 };
  };
  const events = [];
  const add = (deal, at, step, run) => events.push({ at: clampPast(at), key: deal.i * 100 + step, deal, run });
  const MODES_BIG = [['Bank transfer', 55], ['Cheque', 25], ['UPI', 20]];
  const MODES_SMALL = [['UPI', 55], ['Cash', 30], ['Card', 15]];
  const mode = (amount) => R.weighted(amount > 2500000 ? MODES_BIG : MODES_SMALL);
  const docRows = [];
  const payRows = [];

  for (const d of deals) {
    const t0 = ago(d.daysAgo, R.int(10, 17), R.int(0, 59));
    const cust = d.i < 6 ? custRows[d.i] : customerFor(R, custRows, d.code, t0, { business: d.kind !== 'counter' && d.kind !== 'door', used });
    d.cust = cust;
    d.code = cust.code;
    const seller = salesOf(people, cust.code)[d.i % salesOf(people, cust.code).length];
    const room = Math.max(0.05, (Date.now() - t0.getTime()) / DAY_MS - 0.02);
    // Steps are `days` after the first one; recent deals are squeezed into the time left before now.
    const scale = Math.min(1, room / 25);
    const at = (days) => clampPast(t0.getTime() + days * scale * DAY_MS);
    const items = () => d.lines.map(line);
    const s = {};
    const save = (doc, date) => { docRows.push([doc._id, date]); return doc; };
    const pay = async (ctx, amount, when, note) => {
      if (amount <= 0) return;
      const p = await billing.recordPayment(ctx, { docId: String(s.inv._id), amount, mode: mode(amount), reference: `REF${String(d.i * 97 + amount).slice(-6)}`, receivedAt: when, note });
      payRows.push([p._id, when]);
    };
    const sellerCtx = await ctxOf(seller);
    const createQuote = () => add(d, t0, 1, async () => {
      s.q = save(await billing.createDoc(sellerCtx, {
        type: 'quotation', customerId: String(cust.doc._id), items: items(), date: t0, validUntil: new Date(t0.getTime() + 15 * DAY_MS),
        notes: d.kind === 'amc' ? 'Annual maintenance for all installed devices.' : undefined,
      }), t0);
    });
    const send = (step, when) => add(d, when, step, () => billing.setDocStatus(manager, s.q._id, { status: 'Sent' }));
    // Quotations are approved by the Super Admin (the managing director).
    const approve = (step, when) => add(d, when, step, async () => { await billing.setDocStatus(admin, s.q._id, { status: 'Approved' }); s.approvedAt = when; docRows.push([s.q._id, t0, { approvedAt: when }]); });
    const toInvoice = (step, when, src = 'q') => add(d, when, step, async () => {
      const inv = await billing.convertDoc(manager, s[src]._id, { to: 'invoice' }, { creditCheck: true });
      inv.date = when; inv.dueDate = new Date(when.getTime() + 15 * DAY_MS);
      await inv.save();
      s.inv = save(inv, when);
    });
    const direct = (step, when) => add(d, when, step, async () => {
      s.inv = save(await billing.createDoc(d.i % 2 ? sellerCtx : manager, { type: 'invoice', customerId: String(cust.doc._id), items: items(), date: when, dueDate: new Date(when.getTime() + 15 * DAY_MS) }, { creditCheck: true }), when);
    });
    const payFull = (step, when) => add(d, when, step, () => pay(admin, s.inv.totals.grandTotal - (s.paid || 0), when));
    const payPart = (step, when, frac) => add(d, when, step, async () => { const a = Math.round((s.inv.totals.grandTotal * frac) / 10000) * 10000; s.paid = a; await pay(admin, a, when, 'Advance'); });

    switch (d.flow) {
      case 'quote-draft': case 'quote-draft-old': createQuote(); break;
      case 'quote-sent': createQuote(); send(2, at(0.1, 2)); break;
      case 'quote-approved': createQuote(); send(2, at(0.1, 2)); approve(3, at(2, 4)); break;
      case 'quote-rejected': createQuote(); send(2, at(0.1, 2)); add(d, at(6, 8), 3, () => billing.setDocStatus(admin, s.q._id, { status: 'Rejected' })); break;
      case 'quote-cancelled': createQuote(); add(d, at(1, 2), 2, () => billing.setDocStatus(manager, s.q._id, { status: 'Cancelled' })); break;
      case 'quote-invoice-paid': case 'quote-invoice-partial': case 'quote-invoice-unpaid': {
        createQuote(); send(2, at(0.1, 6)); approve(3, at(2.5, 6)); toInvoice(4, at(4, 6));
        if (d.flow === 'quote-invoice-paid') {
          if (d.i % 3 === 0) { payPart(5, at(4.2, 6), 0.5); payFull(6, at(R.int(8, 20), 25)); } else payFull(5, at(R.int(5, 16), 20));
        } else if (d.flow === 'quote-invoice-partial') payPart(5, at(5, 8), R.pick([0.3, 0.4, 0.5, 0.6]));
        break;
      }
      case 'quote-proforma': case 'quote-proforma-invoice': {
        createQuote(); send(2, at(0.1, 5)); approve(3, at(1.5, 5));
        add(d, at(2, 5), 4, async () => { const pi = await billing.convertDoc(manager, s.q._id, { to: 'proforma' }); pi.date = at(2, 5); await pi.save(); s.pi = save(pi, at(2, 5)); await billing.setDocStatus(manager, pi._id, { status: 'Sent' }); });
        if (d.flow === 'quote-proforma-invoice') { toInvoice(5, at(5, 8), 'pi'); payFull(6, at(5.2, 8)); }
        break;
      }
      case 'direct-invoice-paid': direct(1, t0); payFull(2, at(0.02, 1)); break;
      case 'direct-invoice-unpaid': direct(1, t0); break;
      case 'invoice-cancelled': direct(1, t0); add(d, at(0.2, 1), 2, () => billing.setDocStatus(admin, s.inv._id, { status: 'Cancelled' })); break;
      case 'challan-draft': add(d, t0, 1, async () => { s.ch = save(await billing.createDoc(manager, { type: 'challan', customerId: String(cust.doc._id), items: items(), date: t0, notes: 'Goods to be sent once the site is ready.' }), t0); }); break;
      case 'challan-issued': case 'challan-invoice': {
        add(d, t0, 1, async () => {
          s.ch = save(await billing.createDoc(manager, { type: 'challan', customerId: String(cust.doc._id), items: items(), date: t0, issue: true, notes: d.flow === 'challan-issued' ? 'Goods sent for installation; invoice on completion.' : 'Goods sent for installation.' }), t0);
          await billing.setDelivery(manager, s.ch._id, { vehicle: R.pick(['TN 09 AB 1234', 'TN 37 CK 4410', 'TN 59 BZ 7721']), driver: 'Ramesh', driverPhone: '9840000009', deliveredTo: R.pick(['Site supervisor', 'Store keeper', 'Owner']), deliveredAt: at(0.3, 1) });
        });
        if (d.flow === 'challan-invoice') { toInvoice(2, at(3, 5), 'ch'); payFull(3, at(R.int(6, 14), 16)); }
        break;
      }
      default: break;
    }
    if (d.credit) {
      const cnAt = at(R.int(22, 24));
      add(d, cnAt, 9, async () => {
        const inv = await BillingDoc.findOne({ tenantId, _id: s.inv._id });
        if (d.credit.kind === 'return') {
          const src = inv.items.find((x) => String(x.productId) === String(P['SMPS-10']._id));
          if (!src) return;
          const cn = await billing.createDoc(manager, { type: 'credit_note', customerId: String(cust.doc._id), againstDocId: String(inv._id), issue: true, items: [{ productId: String(src.productId), name: src.name, hsn: src.hsn, qty: 1, unit: src.unit, unitPrice: src.unitPrice, gstRate: src.gstRate }], notes: `Against invoice ${inv.number}: one power supply returned (faulty).` });
          save(cn, cnAt);
        } else {
          const first = inv.items[0];
          const cn = await billing.createDoc(manager, { type: 'credit_note', customerId: String(cust.doc._id), againstDocId: String(inv._id), issue: true, stockMode: 'none', items: [{ name: `Price correction – ${first.name}`, hsn: first.hsn, qty: 1, unitPrice: Math.round(first.unitPrice * first.qty * 0.05), gstRate: first.gstRate }], notes: `Against invoice ${inv.number}: 5% discount agreed after billing.` });
          save(cn, cnAt);
        }
      });
    }
  }

  events.sort((a, b) => a.at - b.at || a.key - b.key);
  const broken = new Set();
  for (const e of events) {
    if (broken.has(e.deal.i)) continue; // later steps of a deal need the earlier ones
    const ok = await guard(`deal ${e.deal.i + 1} (${e.deal.flow}) step ${e.key % 100}`, async () => { await tl.at(e.at, () => inBranch(tenantId, branchId(e.deal.code), e.run)); return true; });
    if (!ok) broken.add(e.deal.i);
  }

  // Documents and payments carry their own dates; keep createdAt / updatedAt in step.
  const latest = new Map();
  for (const [id, date, extra] of docRows) {
    const k = String(id);
    const prev = latest.get(k) || { id, createdAt: date, set: {} };
    prev.createdAt = prev.createdAt < date ? prev.createdAt : date;
    Object.assign(prev.set, extra || {});
    latest.set(k, prev);
  }
  await backdate(BillingDoc, tenantId, [...latest.values()].map((r) => [r.id, { createdAt: r.createdAt, updatedAt: r.createdAt, ...r.set }]));
  await backdate(Payment, tenantId, payRows.map(([id, when]) => [id, { createdAt: when, updatedAt: when }]));
  return { deals };
}

// ---------------------------------------------------------------------------------------------

/**
 * Builds the core demo. `users` is the users map with the extra non-enumerable `team` and
 * `branches`; `people` adds the new team members by e-mail name (karthik, divya…).
 */
export async function populateCore({ tenant, users, people, ctxFor, R }) {
  const tenantId = tenant._id;
  const tl = timeline(tenantId, [[ChatMessage, 'createdAt'], [Chat, 'createdAt']]);
  const ctxCache = new Map();
  const ctxOf = async (u) => {
    const k = String(u._id);
    if (!ctxCache.has(k)) ctxCache.set(k, await ctxFor(u));
    return ctxCache.get(k);
  };
  const byCode = Object.fromEntries((users.branches || []).map((b) => [b.code, b._id]));
  const branchId = (code) => byCode[code] || null;
  const admin = await ctxOf(people.admin);
  const problems = [];
  const guard = async (label, fn) => {
    try { return await fn(); } catch (err) { problems.push(`${label}: ${err?.message || err}`); return null; }
  };

  const deals = planDeals(R);
  const P = await seedProducts({ ctx: admin, tl, tenantId, deals });
  const leadRows = await seedLeads({ R, tl, tenantId, people, ctxOf, branchId, guard });
  const custRows = await seedCustomers({ R, tl, tenantId, people, ctxOf, branchId, leadRows, guard });
  await backdateLeads(tenantId, leadRows);
  const ticketRows = await seedTickets({ R, tl, tenantId, people, ctxOf, branchId, custRows, guard });
  await seedBilling({ R, tl, tenantId, people, ctxOf, branchId, custRows, P, deals, guard });
  await tl.apply();
  await settleRecordChats(tenantId);
  return { leads: leadRows, customers: custRows, tickets: ticketRows, products: P, problems };
}
