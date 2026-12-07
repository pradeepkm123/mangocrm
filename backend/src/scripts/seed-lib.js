import crypto from 'node:crypto';
import { Tenant, User, Role } from '../models/index.js';
import { SYSTEM_ROLES, DEFAULT_LEAD_SOURCES } from '../config/permissions.js';
import { hashPassword } from '../services/auth.service.js';
import * as leads from '../services/lead.service.js';
import * as customers from '../services/customer.service.js';
import * as services from '../services/service.service.js';
import * as billing from '../services/billing.service.js';
import * as tasks from '../services/task.service.js';
import { buildContext } from '../middleware/auth.js';
import { signAccess } from '../services/auth.service.js';
import { localDate } from '../services/helpers.js';
import { logger } from '../utils/logger.js';
import { runWithTenant } from '../utils/tenantContext.js';
import { modules } from '../modules/index.js';

const X = { crossTenant: true };

/** Creates the platform tenant + super admin from SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD if set. */
export async function ensureSuperAdmin() {
  const email = process.env.SUPERADMIN_EMAIL, password = process.env.SUPERADMIN_PASSWORD;
  if (!email || !password) return null;
  const existing = await User.findOne({ email: email.toLowerCase() }).setOptions(X);
  if (existing) return existing;
  const tenant = await Tenant.create({ name: 'Platform', slug: 'platform', plan: 'enterprise' });
  await Role.insertMany(SYSTEM_ROLES.map((r) => ({ ...r, tenantId: tenant._id, system: true })));
  const admin = await Role.findOne({ tenantId: tenant._id, key: 'tenant_admin' });
  const u = await User.create({ tenantId: tenant._id, name: 'Platform Admin', email, passwordHash: await hashPassword(password), roleId: admin._id, platformRole: 'superadmin', emailVerified: true });
  logger.info({ email }, 'Platform super admin created');
  return u;
}

const pick = (a, i) => a[i % a.length];
const addDays = (n) => localDate('Asia/Kolkata', new Date(Date.now() + n * 864e5));

/**
 * Demo organization for local development. Uses DEMO_PASSWORD (or a random one, printed once).
 * Idempotent: does nothing if the demo tenant already exists.
 */
export async function seedDemo({ email = 'admin@demo.local' } = {}) {
  if (await User.exists({ email }).setOptions(X)) return null;
  const password = process.env.DEMO_PASSWORD || `${crypto.randomBytes(5).toString('hex')}A1`;

  const tenant = await Tenant.create({
    name: 'Demo Services Pvt Ltd', slug: `demo-${crypto.randomBytes(2).toString('hex')}`, plan: 'enterprise',
    settings: { leadSources: DEFAULT_LEAD_SOURCES, issueTypes: ['Installation', 'Repair', 'Maintenance', 'AMC Visit', 'Inspection'], state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: 'Demo Services Private Limited', address: '12 Anna Salai, Chennai 600002', invoiceTerms: 'Payment due within 15 days. Goods once sold will not be taken back.' },
  });
  const roles = await Role.insertMany(SYSTEM_ROLES.map((r) => ({ ...r, tenantId: tenant._id, system: true })));
  const R = Object.fromEntries(roles.map((r) => [r.key, r._id]));
  const hash = await hashPassword(password);
  const mk = (name, mail, role, extra = {}) => ({ tenantId: tenant._id, name, email: mail, passwordHash: hash, roleId: R[role], emailVerified: true, ...extra });
  const [admin] = await User.create([mk('Priya Raman', email, 'tenant_admin', { phone: '9840000001', title: 'Managing Director' })]);
  const [manager] = await User.create([mk('Arjun Mehta', 'manager@demo.local', 'sales_manager', { phone: '9840000002' })]);
  const [lead1] = await User.create([mk('Kavya Iyer', 'leader@demo.local', 'team_leader', { phone: '9840000003', managerId: manager._id })]);
  const execs = await User.create([
    mk('Rahul Verma', 'sales@demo.local', 'sales_executive', { phone: '9840000004', managerId: lead1._id }),
    mk('Sneha Pillai', 'sales2@demo.local', 'sales_executive', { phone: '9840000005', managerId: lead1._id }),
  ]);
  const techs = await User.create([
    mk('Murugan K', 'tech@demo.local', 'technician', { phone: '9840000006' }),
    mk('Imran Shaikh', 'tech2@demo.local', 'technician', { phone: '9840000007' }),
  ]);
  const [support] = await User.create([mk('Deepa S', 'support@demo.local', 'support_executive', { phone: '9840000008' })]);
  const [staff] = await User.create([mk('Ramesh Driver', 'staff@demo.local', 'staff', { phone: '9840000009' })]);

  return runWithTenant(tenant._id, async () => {
    const result = await populateDemo({ tenant, admin, manager, lead1, execs, techs, email, password });
    // Feature modules add their own demo data.
    const users = { admin, manager, leader: lead1, sales: execs[0], sales2: execs[1], tech: techs[0], tech2: techs[1], support, staff };
    const ctxFor = async (u) => buildContext(signAccess(u));
    for (const m of modules) {
      if (!m.seed) continue;
      try {
        await m.seed({ tenant, users, ctxFor });
      } catch (err) {
        logger.error({ err, module: m.key }, 'module demo seed failed');
      }
    }
    return result;
  });
}

async function populateDemo({ admin, manager, lead1, execs, techs, email, password }) {
  const ctx = await buildContext(signAccess(admin));
  const sellers = [admin, manager, lead1, ...execs];

  const products = [];
  for (const p of [
    { name: 'CCTV Dome Camera 2MP', sku: 'CAM-D2', hsn: '852580', category: 'Cameras', price: 2450, gstRate: 18 },
    { name: 'NVR 8 Channel', sku: 'NVR-8', hsn: '852190', category: 'Recorders', price: 7800, gstRate: 18 },
    { name: 'Biometric Attendance Device', sku: 'BIO-1', hsn: '847150', category: 'Access control', price: 6200, gstRate: 18 },
    { name: 'Video Door Phone', sku: 'VDP-7', hsn: '851762', category: 'Intercom', price: 9500, gstRate: 18 },
    { name: 'Installation charges', sku: 'SRV-INST', hsn: '998732', category: 'Services', price: 1500, gstRate: 18, unit: 'Job' },
    { name: 'Annual Maintenance Contract', sku: 'SRV-AMC', hsn: '998713', category: 'Services', price: 12000, gstRate: 18, unit: 'Year' },
  ]) products.push(await billing.createProduct(ctx, { ...p, price: p.price * 100 }));

  const people = [
    ['Mr.', 'Suresh', 'Kumar', 'Sri Lakshmi Textiles', 'Chennai'], ['Ms.', 'Anitha', 'Rao', 'Green Leaf Hospital', 'Coimbatore'],
    ['Dr.', 'Ravi', 'Shankar', 'Shankar Clinic', 'Madurai'], ['Mr.', 'Vikram', 'Singh', 'Singh Logistics', 'Bengaluru'],
    ['Mrs.', 'Meena', 'Krishnan', 'Krishna Sweets', 'Chennai'], ['Mr.', 'Arun', 'Prakash', 'Prakash Builders', 'Trichy'],
    ['Ms.', 'Fathima', 'Begum', 'Al Noor School', 'Vellore'], ['Mr.', 'Karthik', 'Subramanian', 'KS Engineering', 'Salem'],
    ['M/s.', 'Bharat', 'Electricals', 'Bharat Electricals', 'Hosur'], ['Mr.', 'Naveen', 'Reddy', 'Reddy Apartments', 'Hyderabad'],
    ['Ms.', 'Lakshmi', 'Narayanan', 'LN Jewellers', 'Chennai'], ['Mr.', 'George', 'Thomas', 'St. Thomas College', 'Kochi'],
    ['Mr.', 'Senthil', 'Nathan', 'SN Motors', 'Erode'], ['Ms.', 'Divya', 'Menon', 'Menon & Co', 'Chennai'],
  ];
  const stages = ['New Enquiry', 'New Enquiry', 'Contacted', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost', 'New Enquiry', 'Contacted', 'Quotation', 'Site Visit', 'Negotiation'];
  const interests = ['CCTV installation', 'Biometric attendance', 'Video door phone', 'AMC contract', 'Access control'];
  const allLeads = [];
  for (const [i, [title, firstName, lastName, company, location]] of people.entries()) {
    const l = await leads.create(ctx, {
      title, firstName, lastName, company, location, phone: `98${String(41000000 + i * 7919).slice(0, 8)}`, email: `${firstName.toLowerCase()}@${company.toLowerCase().replace(/[^a-z]/g, '')}.in`,
      source: pick(DEFAULT_LEAD_SOURCES, i), interest: pick(interests, i), value: (25 + ((i * 37) % 180)) * 1000 * 100,
      priority: pick(['Hot', 'Warm', 'Cold'], i), score: 20 + ((i * 13) % 75), followUp: addDays((i % 7) - 2), assigneeId: String(pick(sellers, i)._id),
      note: 'Enquired over phone. Wants a site visit and quotation.',
    }, { skipDuplicateCheck: true });
    if (stages[i] !== 'New Enquiry') await leads.changeStage(ctx, l._id, { stage: stages[i], lostReason: stages[i] === 'Closed Lost' ? 'Price too high' : undefined });
    allLeads.push(l);
  }

  const custs = [];
  for (const [i, [title, firstName, lastName, company, location]] of people.slice(0, 9).entries()) {
    custs.push(await customers.create(ctx, {
      name: `${title} ${firstName} ${lastName}`, company, city: location, state: location === 'Bengaluru' || location === 'Hyderabad' || location === 'Kochi' ? (location === 'Bengaluru' ? 'Karnataka' : location === 'Hyderabad' ? 'Telangana' : 'Kerala') : 'Tamil Nadu',
      phone: `97${String(52000000 + i * 6007).slice(0, 8)}`, email: `accounts@${company.toLowerCase().replace(/[^a-z]/g, '')}.in`, address: `${10 + i}, Main Road, ${location}`,
    }));
  }

  const issues = ['Installation', 'Repair', 'Maintenance', 'AMC Visit', 'Inspection'];
  const flows = [[], ['assign'], ['assign', 'In Progress'], ['assign', 'In Progress', 'Work Pending'], ['assign', 'In Progress', 'Awaiting Payment'], ['assign', 'In Progress', 'Resolved'], ['assign', 'In Progress', 'Resolved'], [], ['assign']];
  for (const [i, c] of custs.entries()) {
    const s = await services.create(ctx, { customerId: String(c._id), kind: i % 3 === 0 ? 'Job' : 'Service', issueType: pick(issues, i), description: pick(['Camera not recording since yesterday', 'New installation of 4 cameras', 'Biometric device not syncing', 'Quarterly AMC visit', 'Door phone screen flickering'], i), priority: pick(['Normal', 'High', 'Urgent', 'Low'], i), charges: (1500 + i * 500) * 100 });
    for (const step of flows[i]) {
      if (step === 'assign') await services.assign(ctx, s._id, { technicianId: String(pick(techs, i)._id) });
      else if (step === 'Resolved') {
        await billing.recordPayment(ctx, { serviceId: String(s._id), amount: (1500 + i * 500) * 100, mode: pick(['UPI', 'Cash'], i) });
        await services.changeStatus(ctx, s._id, { status: 'Resolved', resolution: 'Issue fixed and tested with the customer.' });
      } else await services.changeStatus(ctx, s._id, { status: step });
    }
  }

  // Quotations and invoices
  for (const [i, c] of custs.slice(0, 6).entries()) {
    const items = [
      { productId: String(products[i % 4]._id), name: products[i % 4].name, hsn: products[i % 4].hsn, qty: 2 + (i % 3), unitPrice: products[i % 4].price, gstRate: 18, discountPct: i % 2 ? 5 : 0 },
      { productId: String(products[4]._id), name: products[4].name, hsn: products[4].hsn, qty: 1, unitPrice: products[4].price, gstRate: 18 },
    ];
    const q = await billing.createDoc(ctx, { type: 'quotation', customerId: String(c._id), items, validUntil: new Date(Date.now() + 15 * 864e5) });
    if (i < 4) {
      await billing.setDocStatus(ctx, q._id, { status: 'Approved' });
      const inv = await billing.convertDoc(ctx, q._id, { to: 'invoice' });
      inv.dueDate = new Date(Date.now() + (i - 2) * 7 * 864e5);
      await inv.save();
      if (i < 3) await billing.recordPayment(ctx, { docId: String(inv._id), amount: i === 0 ? inv.totals.grandTotal : Math.round(inv.totals.grandTotal / 2), mode: pick(['Bank transfer', 'UPI', 'Cheque'], i), reference: `TXN${1000 + i}` });
    }
  }

  // To-do items
  const todo = ['Call back Suresh about camera quote', 'Prepare AMC renewal list', 'Site visit at Green Leaf Hospital', 'Collect cheque from KS Engineering', 'Team review meeting'];
  for (const [i, title] of todo.entries()) {
    await tasks.create(ctx, { title, date: addDays(i - 1), time: `${String(10 + i).padStart(2, '0')}:00`, type: pick(['Call', 'Task', 'Meeting', 'Follow-up'], i), priority: pick(['High', 'Normal', 'Low'], i), assigneeId: String(i % 2 ? manager._id : admin._id), related: i < 2 ? { kind: 'lead', id: String(allLeads[i]._id) } : undefined });
  }

  logger.info({ email, password: process.env.DEMO_PASSWORD ? '(DEMO_PASSWORD)' : password, others: 'manager@ / leader@ / sales@ / tech@ / support@demo.local' }, 'Demo organization seeded');
  return { email, password };
}
