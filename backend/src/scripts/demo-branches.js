/**
 * The branch hierarchy of the demo organization: the Super Admin (admin@demo.local) runs three
 * more Chennai branches, each with its own Admin staff, Sales admin, sales staff (6, 10 and 15),
 * a technician and a support staff member, and two branches in the east, Bhubaneswar (Odisha, 5
 * sales staff) and Kolkata (West Bengal, 8). Every person has their own login
 * (<name>@demo.local, DEMO_PASSWORD), and each branch has its own leads, customers, service
 * tickets, quotations / invoices and payments received, made through the CRM services by the people
 * of that branch. A branch's Admin staff (admin.<branch>@demo.local) sees the Super Admin's screens
 * for their own branch.
 * All names, companies and numbers are made up.
 */
import mongoose from 'mongoose';
import { User, Lead, Customer, Product, Payment } from '../models/index.js';
import { Branch } from '../modules/branches/index.js';
import * as leads from '../services/lead.service.js';
import * as customers from '../services/customer.service.js';
import * as services from '../services/service.service.js';
import * as billing from '../services/billing.service.js';
import { audit } from '../services/audit.service.js';
import { inBranch, backdate, ago, ymd, DAY_MS } from './demo-kit.js';
import { MALE, FEMALE, SURNAMES, pincodeOf, sampleGstin } from './demo-data.js';

/** [code, name, sales staff, phone, address, areas visited]. */
export const HIERARCHY_BRANCHES = [
  ['AVD', 'Avadi', 6, '044 2655 0400', '21 CTH Road, Avadi, Chennai 600054', ['Avadi', 'Pattabiram', 'Thirumullaivoyal', 'Ambattur', 'Poonamallee']],
  ['GDY', 'Guindy', 10, '044 2250 0500', '5 Industrial Estate Road, Guindy, Chennai 600032', ['Guindy', 'Ekkatuthangal', 'Alandur', 'St. Thomas Mount', 'Velachery']],
  ['SDP', 'Saidapet', 15, '044 2435 0600', '64 Anna Salai, Saidapet, Chennai 600015', ['Saidapet', 'West Mambalam', 'Kotturpuram', 'Nandanam', 'T. Nagar']],
];

/**
 * The east branches, in the same shape. They are seeded in a pass of their own (own random seed and
 * number ranges, see seed-lib.js), so the Chennai branches above stay exactly as they were.
 */
export const EAST_BRANCHES = [
  ['BBS', 'Bhubaneswar', 5, '0674 254 0700', 'Plot 21, Janpath, Saheed Nagar, Bhubaneswar 751007', ['Saheed Nagar', 'Patia', 'Nayapalli', 'Chandrasekharpur', 'Khandagiri']],
  ['KOL', 'Kolkata', 8, '033 4005 0800', '18 Park Street, Kolkata 700016', ['Park Street', 'Salt Lake', 'Ballygunge', 'New Town', 'Behala']],
];

const INTERESTS = ['CCTV installation', 'Biometric attendance', 'Video door phone', 'Access control', 'AMC contract', 'Gate automation'];
const SOURCES = ['Website', 'Phone call', 'Walk-in', 'Referral', 'WhatsApp', 'Field visit', 'Social media'];
const STAGES = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Contacted', 'New Enquiry', 'Quotation', 'Closed Lost'];
const PATH = ['Contacted', 'Site Visit', 'Quotation', 'Negotiation'];
const COMPANIES = ['Sri Lakshmi Textiles', 'Green Valley Apartments', 'Annai Medicals', 'Bright Future School', 'Kaveri Steel Works', 'Velan Hardware', 'Sakthi Motors', 'Royal Bakery', 'Tamil Print House', 'Arul Clinic', 'Star Logistics', 'Moon Electricals', 'Sunrise Hostel', 'Golden Jewellers', 'Metro Pharma', 'Prime Engineering'];
const ISSUES = ['Camera not recording since yesterday', 'Biometric device not syncing', 'Door phone screen blank', 'Two cameras show no video', 'New camera to be added at the gate'];

/**
 * Where a branch is: its city and state, the names of its people and customers, the companies that
 * buy from it, and the first digits of its staff, lead and customer phone numbers.
 */
const CHENNAI = {
  city: 'Chennai', state: 'Tamil Nadu', male: MALE, female: FEMALE, surnames: SURNAMES, companies: COMPANIES,
  mobile: { staff: '94440', lead: '94450', customer: '94460' },
};
const LOCAL = {
  BBS: {
    city: 'Bhubaneswar', state: 'Odisha',
    male: ['Debasish', 'Subrat', 'Bikash', 'Manoj', 'Pradeep', 'Sanjay', 'Ashutosh', 'Biswajit', 'Satyajit', 'Prasanta', 'Ranjan', 'Sushant'],
    female: ['Subhashree', 'Smruti', 'Sasmita', 'Lipsa', 'Itishree', 'Pragyan', 'Sonali', 'Mamata', 'Jyotsna', 'Rashmi'],
    surnames: ['Mohanty', 'Patnaik', 'Sahoo', 'Mishra', 'Nayak', 'Behera', 'Panda', 'Rout', 'Swain', 'Das', 'Pradhan', 'Jena'],
    companies: ['Kalinga Steel Traders', 'Utkal Medicals', 'Konark Residency', 'Mahanadi Print House', 'Lingaraj Hardware', 'Chilika Seafoods', 'Odisha Fresh Mart', 'Dhauli Public School', 'Saheed Nagar Diagnostics', 'Nandankanan Logistics'],
    mobile: { staff: '94370', lead: '94371', customer: '94372' },
  },
  KOL: {
    city: 'Kolkata', state: 'West Bengal',
    male: ['Arindam', 'Sourav', 'Ritwik', 'Tanmoy', 'Sudipta', 'Anirban', 'Abhijit', 'Debabrata', 'Partha', 'Indranil', 'Subhankar', 'Kaushik'],
    female: ['Debjani', 'Moumita', 'Payel', 'Rupa', 'Sanchita', 'Tanushree', 'Ishita', 'Sreya', 'Madhumita', 'Antara'],
    surnames: ['Chatterjee', 'Banerjee', 'Mukherjee', 'Ghosh', 'Bose', 'Sen', 'Dutta', 'Roy', 'Sarkar', 'Saha', 'Mitra', 'Das'],
    companies: ['Hooghly Engineering Works', 'Salt Lake Residency', 'Esplanade Electricals', 'Gariahat Silk House', 'Howrah Cold Storage', 'Ballygunge Clinic', 'Sealdah Hardware', 'New Town Co-working Hub', 'Park Circus Bakery', 'Dakshin Medicals'],
    mobile: { staff: '98300', lead: '98310', customer: '98320' },
  },
};
const localOf = (code) => LOCAL[code] || CHENNAI;

/**
 * Money each branch received, by branch code:
 *   invoice: parts of the branch's invoice as [share of the total, mode, days ago, hour];
 *   job:     advance on the installation job, [rupees, mode] (taken today, on site);
 *   quote:   advance on the approved quotation, received on account, [rupees, mode, days ago, hour].
 */
const BRANCH_PAYMENTS = {
  AVD: { invoice: [[1, 'Bank transfer', 4, 15]], job: [5000, 'Cash'], quote: [10000, 'UPI', 16, 12] },
  GDY: { invoice: [[0.5, 'UPI', 5, 16]], job: [4000, 'UPI'], quote: [15000, 'Cheque', 15, 11] },
  SDP: { invoice: [[0.4, 'Cash', 3, 13], [0.3, 'Card', 0, 9]], job: [6000, 'Cash'], quote: [8000, 'Bank transfer', 14, 15] },
  BBS: { invoice: [[1, 'UPI', 6, 12]], job: [3000, 'Cash'], quote: [12000, 'Bank transfer', 13, 16] },
  KOL: { invoice: [[0.6, 'Bank transfer', 4, 11], [0.4, 'Cheque', 1, 15]], job: [4500, 'UPI'], quote: [20000, 'Cheque', 12, 13] },
};
// The billing seed leaves the latest card/UPI/bank payment older than a day without an account (the
// "No account chosen" example on Payments, about 3 days old). The card, UPI and bank payments here are
// either today's or 4+ days old, so that example stays the same payment.
/** A made-up reference for a payment mode (cash has none). */
function payRef(mode, n) {
  if (mode === 'Cash') return undefined;
  if (mode === 'Cheque') return `CHQ ${400100 + n}`;
  if (mode === 'Card') return `CARD ${String(731000 + n * 13).slice(-6)}`;
  if (mode === 'UPI') return `UPI${610000000 + n * 7919}`;
  return `NEFT ${88000 + n * 37}`;
}

/** People names for the new branches, made from a branch's name lists (deterministic, no repeats). */
function names(R, n, L = CHENNAI) {
  const out = [];
  const used = new Set();
  while (out.length < n) {
    const female = out.length % 3 === 1;
    const name = `${R.pick(female ? L.female : L.male)} ${R.pick(L.surnames)}`;
    if (used.has(name)) continue;
    used.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Adds the branches, their people and their records. `hash` is the demo password's hash, `R` a
 * seeded generator, `roles` the role id per key. `branches` defaults to the three Chennai branches;
 * `first` starts the phone and reference numbers further on, so a second pass (the east branches)
 * never repeats the first one's. Returns the problems met (labels), so the seed can report them.
 */
export async function seedBranchHierarchy({ tenant, people, ctxFor, R, hash, roles, branches: spec = HIERARCHY_BRANCHES, first = 0 }) {
  const tenantId = tenant._id;
  const problems = [];
  const guard = async (label, fn) => {
    try { return await fn(); } catch (err) { problems.push(`${label}: ${err?.message || err}`); return null; }
  };
  const superAdmin = people.admin;
  // One pool of names per set of name lists (the Chennai branches share one), drawn in branch order.
  const pools = new Map();
  for (const [code, , n] of spec) {
    const L = localOf(code);
    pools.set(L, (pools.get(L) || 0) + n + 4);
  }
  for (const [L, total] of pools) pools.set(L, names(R, total, L));
  let phoneN = first;
  const staffPhone = (L) => `${L.mobile.staff}${String(10000 + (phoneN++) * 37).padStart(5, '0')}`;

  const branches = await Branch.insertMany(spec.map(([code, name, , phone, address]) => ({ tenantId, name, code, phone, address, createdBy: superAdmin._id })));
  const admin = await ctxFor(superAdmin);
  for (const b of branches) await audit(admin, 'branch.create', { entity: 'Branch', entityId: b._id, summary: `Added branch ${b.name}` });

  // People: Admin staff → Super Admin; Sales admin, technician, support staff → Admin staff; sales staff → Sales admin.
  const docs = [];
  const plan = [];
  for (const [bi, [code, name, salesN]] of spec.entries()) {
    const branchId = branches[bi]._id;
    const local = name.toLowerCase();
    const L = localOf(code);
    const pool = pools.get(L);
    const id = () => new mongoose.Types.ObjectId();
    const mk = (role, email, title, managerId) => {
      const doc = { _id: id(), tenantId, name: pool.shift(), email, passwordHash: hash, roleId: roles[role], emailVerified: true, phone: staffPhone(L), title, branchId, managerId };
      docs.push(doc);
      return doc;
    };
    const head = mk('branch_admin', `admin.${local}@demo.local`, `Branch Admin, ${name}`, superAdmin._id);
    const salesAdmin = mk('sales_admin', `salesadmin.${local}@demo.local`, `Sales Admin, ${name}`, head._id);
    const sales = Array.from({ length: salesN }, (_, k) => mk('sales_executive', `${local}.sales${k + 1}@demo.local`, 'Sales Executive', salesAdmin._id));
    const tech = mk('technician', `tech.${local}@demo.local`, 'Field Technician', head._id);
    const support = mk('staff', `support.${local}@demo.local`, 'Office Assistant', head._id);
    plan.push({ code, name, branchId, areas: spec[bi][5], L, head, salesAdmin, sales, tech, support });
  }
  await User.insertMany(docs);
  for (const d of docs) {
    await audit(admin, 'user.create', { entity: 'User', entityId: d._id, summary: `Added ${d.name} (${d.title})` });
  }

  const ctxCache = new Map();
  const ctxOf = async (u) => {
    const k = String(u._id);
    if (!ctxCache.has(k)) ctxCache.set(k, await ctxFor(u));
    return ctxCache.get(k);
  };
  const products = await Product.find({ tenantId }).sort({ createdAt: 1 }).limit(8).lean();
  const line = (p, qty) => ({ productId: String(p._id), name: p.name, hsn: p.hsn, qty, unit: p.unit, unitPrice: p.price, gstRate: p.gstRate, discountPct: 0 });

  let leadN = first, custN = first, payN = first;
  for (const [bi, b] of plan.entries()) {
    const { L } = b;
    const headCtx = await ctxOf(b.head);
    // Customers of the branch, added by the Admin staff over the last two months.
    const custRows = [];
    for (let k = 0; k < 5; k++) {
      const area = b.areas[k % b.areas.length];
      const company = k % 2 === 0 ? L.companies[(bi * 5 + k) % L.companies.length] : null;
      // The Chennai branches keep their first draw, so their demo stays the same; elsewhere the title
      // goes with the name.
      const person = L === CHENNAI
        ? `${R.pick(['Mr.', 'Ms.', 'Mrs.'])} ${R.pick(L.male.concat(L.female))} ${R.pick(L.surnames)}`
        : `${R.int(0, 1) ? `${R.pick(['Ms.', 'Mrs.'])} ${R.pick(L.female)}` : `Mr. ${R.pick(L.male)}`} ${R.pick(L.surnames)}`;
      const when = ago(60 - k * 9, 11 + (k % 5), (k * 13) % 60);
      const c = await guard(`${b.code} customer ${k + 1}`, () => inBranch(tenantId, b.branchId, () => customers.create(headCtx, {
        name: person, company: company || undefined, city: L.city, pincode: pincodeOf(L.city, 30 + custN), state: L.state,
        gstin: company ? sampleGstin(L.state, 300 + custN) : undefined, phone: `${L.mobile.customer}${String(10000 + custN * 211).padStart(5, '0')}`,
        email: company ? `accounts@${company.toLowerCase().replace(/[^a-z]/g, '').slice(0, 16)}.example` : undefined,
        address: `${R.int(2, 150)}, ${R.pick(['Main Road', 'Second Street', 'Gandhi Road', 'Temple Road'])}, ${area}, ${L.city}`,
        ownerId: String(b.sales[k % b.sales.length]._id), tags: company ? undefined : ['Home'],
      })));
      custN++;
      if (c) custRows.push([c, when]);
    }
    await backdate(Customer, tenantId, custRows.map(([c, when]) => [c._id, { createdAt: when, updatedAt: when }]));

    // Leads: one or two per sales person, worked through the pipeline by the person they are assigned to.
    const leadRows = [];
    const count = Math.round(b.sales.length * 1.5);
    for (let k = 0; k < count; k++) {
      const owner = b.sales[k % b.sales.length];
      const stage = STAGES[(k + bi) % STAGES.length];
      const interest = INTERESTS[(k + bi * 2) % INTERESTS.length];
      const area = b.areas[k % b.areas.length];
      const company = k % 3 === 0 ? L.companies[(k + bi * 3) % L.companies.length] : undefined;
      const [firstName, lastName] = [R.pick(k % 2 ? L.female : L.male), R.pick(L.surnames)];
      const daysAgo = Math.max(0, Math.round(45 - (k * 44) / Math.max(1, count - 1)));
      const createdAt = ago(daysAgo, 10 + (k % 7), (k * 11) % 60);
      const open = !stage.startsWith('Closed');
      const creator = k % 4 === 0 ? b.salesAdmin : owner;
      const lead = await guard(`${b.code} lead ${k + 1}`, async () => {
        const cctx = await ctxOf(creator);
        const octx = await ctxOf(owner);
        let l = await inBranch(tenantId, b.branchId, () => leads.create(cctx, {
          title: k % 2 ? 'Ms.' : 'Mr.', firstName, lastName, company, location: `${area}, ${L.city}`,
          phone: `${L.mobile.lead}${String(10000 + leadN * 173).padStart(5, '0')}`, source: SOURCES[(k + bi) % SOURCES.length], interest,
          value: R.money(15000, 220000, 500), priority: ['Hot', 'Warm', 'Cold'][k % 3], score: 20 + ((k * 17) % 75),
          followUp: open ? ymd(((k * 3) % 11) - 4) : undefined, assigneeId: String(owner._id),
          note: `Enquired about ${interest.toLowerCase()} for ${company ? 'the premises' : 'their home'} in ${area}.`,
        }, { skipDuplicateCheck: true }));
        const path = stage === 'Closed Won' ? [...PATH, 'Closed Won'] : stage === 'Closed Lost' ? ['Contacted', 'Closed Lost'] : PATH.slice(0, PATH.indexOf(stage) + 1);
        for (const st of path) {
          l = await leads.changeStage(octx, l._id, { stage: st, lostReason: st === 'Closed Lost' ? 'Went with a competitor' : undefined });
        }
        return l;
      });
      leadN++;
      if (lead) leadRows.push([lead._id, createdAt]);
    }
    await backdate(Lead, tenantId, leadRows.map(([id, at]) => [id, { createdAt: at, updatedAt: new Date(Math.min(Date.now(), at.getTime() + 2 * DAY_MS)), stageChangedAt: new Date(Math.min(Date.now(), at.getTime() + 2 * DAY_MS)) }]));

    // Service tickets: raised by the Admin staff, worked by the branch technician.
    const techCtx = await ctxOf(b.tech);
    const tickets = [];
    for (let k = 0; k < 4 && custRows.length; k++) {
      const [cust] = custRows[k % custRows.length];
      await guard(`${b.code} ticket ${k + 1}`, async () => {
        const s = await inBranch(tenantId, b.branchId, () => services.create(headCtx, {
          customerId: String(cust._id), kind: k === 3 ? 'Job' : 'Service', issueType: k === 3 ? 'Installation' : 'Repair',
          description: ISSUES[(k + bi) % ISSUES.length], priority: ['Normal', 'High', 'Normal', 'Low'][k], charges: [150000, 80000, 0, 1200000][k], address: cust.address,
        }));
        tickets[k] = s;
        if (k === 0) return; // still new
        await services.assign(headCtx, s._id, { technicianId: String(b.tech._id) });
        if (k === 1) return; // assigned
        await services.changeStatus(techCtx, s._id, { status: 'In Progress', note: 'Reached the site and started work.' });
        if (k === 2) await services.changeStatus(techCtx, s._id, { status: 'Resolved', resolution: 'Issue fixed and tested with the customer.' });
      });
    }

    // Quotations and invoices: by the Sales admin and the sales staff.
    const bills = [];
    if (products.length) {
      const salesAdminCtx = await ctxOf(b.salesAdmin);
      for (let k = 0; k < 5 && custRows.length; k++) {
        const [cust] = custRows[k % custRows.length];
        const by = k % 2 ? await ctxOf(b.sales[k % b.sales.length]) : salesAdminCtx;
        const date = ago(30 - k * 6, 12, 0);
        await guard(`${b.code} bill ${k + 1}`, async () => {
          const items = [line(products[(k + bi) % products.length], 1 + (k % 3)), line(products[(k + bi + 3) % products.length], 2)];
          const type = k === 4 ? 'invoice' : 'quotation';
          const doc = await inBranch(tenantId, b.branchId, () => billing.createDoc(by, {
            type, customerId: String(cust._id), items, date,
            ...(type === 'invoice' ? { dueDate: new Date(date.getTime() + 15 * DAY_MS) } : { validUntil: new Date(date.getTime() + 15 * DAY_MS) }),
          }, type === 'invoice' ? { creditCheck: false } : {}));
          bills[k] = doc;
          if (k === 1 || k === 2) await billing.setDocStatus(headCtx, doc._id, { status: 'Sent' });
          if (k === 2) await billing.setDocStatus(headCtx, doc._id, { status: 'Approved' });
        });
      }
    }

    // Payments the branch received, recorded by its Admin staff (the job advance by its technician, on
    // site). Payments carry no branch: they show under it through their invoice, ticket or customer.
    const money = BRANCH_PAYMENTS[b.code];
    const paid = [];
    const pay = (ctx, label, input) => guard(`${b.code} payment, ${label}`, async () => {
      const p = await billing.recordPayment(ctx, { ...input, reference: payRef(input.mode, payN++) });
      paid.push([p._id, input.receivedAt]);
    });
    const inv = bills[4];
    if (money && inv) {
      let left = inv.totals.grandTotal;
      for (const [share, mode, days, hh] of money.invoice) {
        const amount = share === 1 ? left : Math.round((inv.totals.grandTotal * share) / 100) * 100; // whole rupees
        left -= amount;
        await pay(headCtx, 'invoice', { docId: String(inv._id), amount, mode, receivedAt: ago(days, hh), note: share === 1 ? `Invoice ${inv.number} paid in full` : `Part payment on invoice ${inv.number}` });
      }
    }
    const job = tickets[3];
    if (money && job) {
      const [rupees, mode] = money.job;
      await pay(techCtx, 'job advance', { serviceId: String(job._id), amount: rupees * 100, mode, receivedAt: ago(0, 10, 30), note: `Advance collected on site by ${b.tech.name} (ticket #${job.ticketNo})` });
    }
    const quote = bills[2];
    if (money && quote) {
      const [rupees, mode, days, hh] = money.quote;
      await pay(headCtx, 'quotation advance', { customerId: String(quote.customerId?._id || quote.customerId), amount: rupees * 100, mode, receivedAt: ago(days, hh), note: `Advance on quotation ${quote.number}` });
    }
    await backdate(Payment, tenantId, paid.map(([id, at]) => [id, { createdAt: at, updatedAt: at }]));
  }
  return problems;
}
