/**
 * The branch hierarchy of the demo organization: the Super Admin (admin@demo.local) runs three
 * more Chennai branches, each with its own Admin staff, Sales admin, sales staff (6, 10 and 15),
 * a technician and a support staff member. Every person has their own login
 * (<name>@demo.local, DEMO_PASSWORD), and each branch has its own leads, customers, service
 * tickets and quotations / invoices, made through the CRM services by the people of that branch.
 * All names, companies and numbers are made up.
 */
import mongoose from 'mongoose';
import { User, Lead, Customer, Product } from '../models/index.js';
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

const INTERESTS = ['CCTV installation', 'Biometric attendance', 'Video door phone', 'Access control', 'AMC contract', 'Gate automation'];
const SOURCES = ['Website', 'Phone call', 'Walk-in', 'Referral', 'WhatsApp', 'Field visit', 'Social media'];
const STAGES = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Contacted', 'New Enquiry', 'Quotation', 'Closed Lost'];
const PATH = ['Contacted', 'Site Visit', 'Quotation', 'Negotiation'];
const COMPANIES = ['Sri Lakshmi Textiles', 'Green Valley Apartments', 'Annai Medicals', 'Bright Future School', 'Kaveri Steel Works', 'Velan Hardware', 'Sakthi Motors', 'Royal Bakery', 'Tamil Print House', 'Arul Clinic', 'Star Logistics', 'Moon Electricals', 'Sunrise Hostel', 'Golden Jewellers', 'Metro Pharma', 'Prime Engineering'];
const ISSUES = ['Camera not recording since yesterday', 'Biometric device not syncing', 'Door phone screen blank', 'Two cameras show no video', 'New camera to be added at the gate'];

/** People names for the new branches, made from the demo name lists (deterministic, no repeats). */
function names(R, n) {
  const out = [];
  const used = new Set();
  while (out.length < n) {
    const female = out.length % 3 === 1;
    const name = `${R.pick(female ? FEMALE : MALE)} ${R.pick(SURNAMES)}`;
    if (used.has(name)) continue;
    used.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Adds the three branches, their people and their records. `hash` is the demo password's hash,
 * `R` a seeded generator, `roles` the role id per key. Returns the problems met (labels), so the
 * seed can report them.
 */
export async function seedBranchHierarchy({ tenant, people, ctxFor, R, hash, roles }) {
  const tenantId = tenant._id;
  const problems = [];
  const guard = async (label, fn) => {
    try { return await fn(); } catch (err) { problems.push(`${label}: ${err?.message || err}`); return null; }
  };
  const superAdmin = people.admin;
  const total = HIERARCHY_BRANCHES.reduce((s, [, , n]) => s + n + 4, 0);
  const pool = names(R, total);
  let phoneN = 0;
  const staffPhone = () => `94440${String(10000 + (phoneN++) * 37).padStart(5, '0')}`;

  const branches = await Branch.insertMany(HIERARCHY_BRANCHES.map(([code, name, , phone, address]) => ({ tenantId, name, code, phone, address, createdBy: superAdmin._id })));
  const admin = await ctxFor(superAdmin);
  for (const b of branches) await audit(admin, 'branch.create', { entity: 'Branch', entityId: b._id, summary: `Added branch ${b.name}` });

  // People: Admin staff → Super Admin; Sales admin, technician, support staff → Admin staff; sales staff → Sales admin.
  const docs = [];
  const plan = [];
  for (const [bi, [code, name, salesN]] of HIERARCHY_BRANCHES.entries()) {
    const branchId = branches[bi]._id;
    const local = name.toLowerCase();
    const id = () => new mongoose.Types.ObjectId();
    const mk = (role, email, title, managerId) => {
      const doc = { _id: id(), tenantId, name: pool.shift(), email, passwordHash: hash, roleId: roles[role], emailVerified: true, phone: staffPhone(), title, branchId, managerId };
      docs.push(doc);
      return doc;
    };
    const head = mk('branch_admin', `admin.${local}@demo.local`, `Branch Admin, ${name}`, superAdmin._id);
    const salesAdmin = mk('sales_admin', `salesadmin.${local}@demo.local`, `Sales Admin, ${name}`, head._id);
    const sales = Array.from({ length: salesN }, (_, k) => mk('sales_executive', `${local}.sales${k + 1}@demo.local`, 'Sales Executive', salesAdmin._id));
    const tech = mk('technician', `tech.${local}@demo.local`, 'Field Technician', head._id);
    const support = mk('staff', `support.${local}@demo.local`, 'Office Assistant', head._id);
    plan.push({ code, name, branchId, areas: HIERARCHY_BRANCHES[bi][5], head, salesAdmin, sales, tech, support });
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

  let leadN = 0, custN = 0;
  for (const [bi, b] of plan.entries()) {
    const headCtx = await ctxOf(b.head);
    // Customers of the branch, added by the Admin staff over the last two months.
    const custRows = [];
    for (let k = 0; k < 5; k++) {
      const area = b.areas[k % b.areas.length];
      const company = k % 2 === 0 ? COMPANIES[(bi * 5 + k) % COMPANIES.length] : null;
      const person = `${R.pick(['Mr.', 'Ms.', 'Mrs.'])} ${R.pick(MALE.concat(FEMALE))} ${R.pick(SURNAMES)}`;
      const when = ago(60 - k * 9, 11 + (k % 5), (k * 13) % 60);
      const c = await guard(`${b.code} customer ${k + 1}`, () => inBranch(tenantId, b.branchId, () => customers.create(headCtx, {
        name: person, company: company || undefined, city: 'Chennai', pincode: pincodeOf('Chennai', 30 + custN), state: 'Tamil Nadu',
        gstin: company ? sampleGstin('Tamil Nadu', 300 + custN) : undefined, phone: `94460${String(10000 + custN * 211).padStart(5, '0')}`,
        email: company ? `accounts@${company.toLowerCase().replace(/[^a-z]/g, '').slice(0, 16)}.example` : undefined,
        address: `${R.int(2, 150)}, ${R.pick(['Main Road', 'Second Street', 'Gandhi Road', 'Temple Road'])}, ${area}, Chennai`,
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
      const company = k % 3 === 0 ? COMPANIES[(k + bi * 3) % COMPANIES.length] : undefined;
      const [firstName, lastName] = [R.pick(k % 2 ? FEMALE : MALE), R.pick(SURNAMES)];
      const daysAgo = Math.max(0, Math.round(45 - (k * 44) / Math.max(1, count - 1)));
      const createdAt = ago(daysAgo, 10 + (k % 7), (k * 11) % 60);
      const open = !stage.startsWith('Closed');
      const creator = k % 4 === 0 ? b.salesAdmin : owner;
      const lead = await guard(`${b.code} lead ${k + 1}`, async () => {
        const cctx = await ctxOf(creator);
        const octx = await ctxOf(owner);
        let l = await inBranch(tenantId, b.branchId, () => leads.create(cctx, {
          title: k % 2 ? 'Ms.' : 'Mr.', firstName, lastName, company, location: `${area}, Chennai`,
          phone: `94450${String(10000 + leadN * 173).padStart(5, '0')}`, source: SOURCES[(k + bi) % SOURCES.length], interest,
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
    for (let k = 0; k < 4 && custRows.length; k++) {
      const [cust] = custRows[k % custRows.length];
      await guard(`${b.code} ticket ${k + 1}`, async () => {
        const s = await inBranch(tenantId, b.branchId, () => services.create(headCtx, {
          customerId: String(cust._id), kind: k === 3 ? 'Job' : 'Service', issueType: k === 3 ? 'Installation' : 'Repair',
          description: ISSUES[(k + bi) % ISSUES.length], priority: ['Normal', 'High', 'Normal', 'Low'][k], charges: [150000, 80000, 0, 1200000][k], address: cust.address,
        }));
        if (k === 0) return; // still new
        await services.assign(headCtx, s._id, { technicianId: String(b.tech._id) });
        if (k === 1) return; // assigned
        await services.changeStatus(techCtx, s._id, { status: 'In Progress', note: 'Reached the site and started work.' });
        if (k === 2) await services.changeStatus(techCtx, s._id, { status: 'Resolved', resolution: 'Issue fixed and tested with the customer.' });
      });
    }

    // Quotations and invoices: by the Sales admin and the sales staff.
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
          if (k === 1 || k === 2) await billing.setDocStatus(headCtx, doc._id, { status: 'Sent' });
          if (k === 2) await billing.setDocStatus(headCtx, doc._id, { status: 'Approved' });
        });
      }
    }
  }
  return problems;
}
