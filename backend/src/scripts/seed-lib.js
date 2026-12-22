import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Tenant, User, Role } from '../models/index.js';
import { SYSTEM_ROLES, DEFAULT_LEAD_SOURCES } from '../config/permissions.js';
import { hashPassword } from '../services/auth.service.js';
import * as tasks from '../services/task.service.js';
import { audit } from '../services/audit.service.js';
import { buildContext } from '../middleware/auth.js';
import { signAccess } from '../services/auth.service.js';
import { localDate } from '../services/helpers.js';
import { logger } from '../utils/logger.js';
import { runWithTenant } from '../utils/tenantContext.js';
import { modules } from '../modules/index.js';
import { Branch } from '../modules/branches/index.js';
import { getSetting, setSetting } from '../services/settings.service.js';
import { ATT_KEY } from '../modules/hr/calendar.js';
import { BRANCHES, STAFF, ORIGINAL_STAFF, EAST_OFFICES } from './demo-data.js';
import { populateCore, EXTRA_SOURCES } from './demo-core.js';
import { rng, settleAuditTimes } from './demo-kit.js';
import { showcaseLeads } from './demo-leads.js';
import { seedBranchHierarchy, EAST_BRANCHES } from './demo-branches.js';

const X = { crossTenant: true };

/** The east branches' pass of seedBranchHierarchy: its own random seed and number ranges. */
const EAST_PASS = () => ({ R: rng(20261222), branches: EAST_BRANCHES, first: 100 });

/**
 * One-time, for a demo company made before Bhubaneswar and Kolkata were part of the demo: adds the
 * two branches with their people and logins, customers, leads, service jobs, bills and payments
 * (seedBranchHierarchy), and their offices after the company's own in the attendance settings.
 * Nothing else is changed or removed. The new logins get the password of the other branch logins
 * (admin.avadi@demo.local's), else DEMO_PASSWORD. Attendance days are not made up for them: they
 * start with today. Returns null when there is no demo company or it already has either branch;
 * otherwise { people, offices, problems }.
 */
export async function addEastBranches({ email = 'admin@demo.local' } = {}) {
  const admin = await User.findOne({ email }).setOptions(X);
  if (!admin) return null;
  const tenantId = admin.tenantId;
  if (await Branch.exists({ tenantId, code: { $in: EAST_BRANCHES.map(([code]) => code) } }).setOptions(X)) return null;
  const tenant = await Tenant.findById(tenantId).setOptions(X);
  const roles = Object.fromEntries((await Role.find({ tenantId, system: true }).setOptions(X)).map((r) => [r.key, r._id]));
  const sibling = await User.findOne({ tenantId, email: 'admin.avadi@demo.local' }).select('+passwordHash').setOptions(X);
  const hash = sibling?.passwordHash || (process.env.DEMO_PASSWORD ? await hashPassword(process.env.DEMO_PASSWORD) : null);
  if (!hash) throw new Error('Set DEMO_PASSWORD: there is no other branch login to take the password from');
  const before = await User.countDocuments({ tenantId }).setOptions(X);

  return runWithTenant(tenantId, async () => {
    const ctxFor = async (u) => buildContext(signAccess(u));
    const problems = await seedBranchHierarchy({ tenant, people: { admin }, ctxFor, hash, roles, ...EAST_PASS() });
    const ctx = await ctxFor(admin);
    const offices = (await getSetting(ctx, ATT_KEY, {})).offices || [];
    const add = EAST_OFFICES.filter((o) => !offices.some((x) => x.id === o.id));
    if (add.length) await setSetting(ctx, ATT_KEY, { offices: [...offices, ...add] });
    return { people: (await User.countDocuments({ tenantId }).setOptions(X)) - before, offices: add.map((o) => o.name), problems };
  });
}

// The demo company's issue types (a security & automation installer): the desk's issue chips and filters.
const DEMO_ISSUE_TYPES = [
  'Installation', 'Repair', 'Maintenance', 'AMC Visit', 'Inspection',
  'Camera Issue', 'DVR / NVR Issue', 'Recording Issue', 'Mobile App Setup', 'Network / Wi-Fi Issue',
  'Door Lock / Access Issue', 'Biometric Issue', 'Intercom / Door Phone', 'Alarm / Sensor Issue', 'Gate Automation',
  'Power / Wiring Issue', 'Password Reset', 'Relocation Work', 'Site Visit',
  'Camera Adding', 'Camera View Problem', 'Touch Switch Issue', 'Curtain / Blinds Issue', 'Networking / Access Control',
  'Rack Installation', 'Hard Disk / Backup', 'PoE Switch Issue', 'DVR Beep Sound', 'Speaker Work', 'Boom Barrier / Shutter',
];

/** The super admin's name until they set their own in My profile (SUPERADMIN_NAME gives one from the start). */
const ownerName = () => process.env.SUPERADMIN_NAME?.trim() || 'Super Admin';
/** The name super admins were given before: it greeted them as "Good morning, Platform". */
const OLD_OWNER_NAME = 'Platform Admin';

/**
 * Creates the platform tenant + super admin from SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD if set. A super
 * admin still on the old built-in name gets the current one; a name the person chose is kept.
 */
export async function ensureSuperAdmin() {
  const email = process.env.SUPERADMIN_EMAIL, password = process.env.SUPERADMIN_PASSWORD;
  if (!email || !password) return null;
  const existing = await User.findOne({ email: email.toLowerCase() }).setOptions(X);
  if (existing) {
    if (existing.platformRole === 'superadmin' && existing.name === OLD_OWNER_NAME) {
      existing.name = ownerName();
      await User.updateOne({ _id: existing._id, name: OLD_OWNER_NAME }, { $set: { name: existing.name } }).setOptions(X);
    }
    return existing;
  }
  const tenant = await Tenant.create({ name: 'Platform', slug: 'platform', plan: 'enterprise' });
  await Role.insertMany(SYSTEM_ROLES.map((r) => ({ ...r, tenantId: tenant._id, system: true })));
  const admin = await Role.findOne({ tenantId: tenant._id, key: 'tenant_admin' });
  const u = await User.create({ tenantId: tenant._id, name: ownerName(), email, passwordHash: await hashPassword(password), roleId: admin._id, platformRole: 'superadmin', emailVerified: true });
  logger.info({ email }, 'Platform super admin created');
  return u;
}

const pick = (a, i) => a[i % a.length];
const addDays = (n) => localDate('Asia/Kolkata', new Date(Date.now() + n * 864e5));

/** The nine original demo logins (keys of the users map handed to module seeds). */
const ORIGINAL = [
  ['admin', 'Priya Raman', null, 'tenant_admin', '9840000001'],
  ['manager', 'Arjun Mehta', 'manager@demo.local', 'sales_admin', '9840000002'],
  ['leader', 'Kavya Iyer', 'leader@demo.local', 'sales_admin', '9840000003'],
  ['sales', 'Rahul Verma', 'sales@demo.local', 'sales_executive', '9840000004'],
  ['sales2', 'Sneha Pillai', 'sales2@demo.local', 'sales_executive', '9840000005'],
  ['tech', 'Murugan K', 'tech@demo.local', 'technician', '9840000006'],
  ['tech2', 'Imran Shaikh', 'tech2@demo.local', 'technician', '9840000007'],
  ['support', 'Deepa S', 'support@demo.local', 'branch_admin', '9840000008'],
  ['staff', 'Ramesh Driver', 'staff@demo.local', 'staff', '9840000009'],
];

/**
 * Demo organization for local development. Uses DEMO_PASSWORD (or a random one, printed once).
 * Idempotent: does nothing (returns null) if the demo tenant already exists.
 *
 * Returns { email, password, failures, ms }: `failures` lists every part of the demo that could not
 * be built ({ module, error }); at boot they are only logged, so a broken demo never stops the API.
 * `east: false` leaves out Bhubaneswar and Kolkata, as demos made before them were (see addEastBranches).
 */
export async function seedDemo({ email = 'admin@demo.local', east = true } = {}) {
  if (await User.exists({ email }).setOptions(X)) return null;
  const started = Date.now();
  const password = process.env.DEMO_PASSWORD || `${crypto.randomBytes(5).toString('hex')}A1`;

  const tenant = await Tenant.create({
    name: 'Demo Services Pvt Ltd', slug: `demo-${crypto.randomBytes(2).toString('hex')}`, plan: 'enterprise',
    settings: {
      leadSources: [...DEFAULT_LEAD_SOURCES, ...EXTRA_SOURCES], issueTypes: DEMO_ISSUE_TYPES,
      state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z7', legalName: 'Demo Services Private Limited', address: '12 Anna Salai, Chennai 600002',
      phone: '044 2855 0100', email: 'hello@demoservices.example', invoiceTerms: 'Payment due within 15 days. Goods once sold will not be taken back.',
    },
  });
  const roles = await Role.insertMany(SYSTEM_ROLES.map((r) => ({ ...r, tenantId: tenant._id, system: true })));
  const R = Object.fromEntries(roles.map((r) => [r.key, r._id]));
  const hash = await hashPassword(password);

  // Branches first (people get a home branch), created by the admin.
  const adminId = new mongoose.Types.ObjectId();
  const branches = await Branch.insertMany(BRANCHES.map((b) => ({ tenantId: tenant._id, name: b.name, code: b.code, phone: b.phone, address: b.address, createdBy: adminId })));
  const branchOf = Object.fromEntries(branches.map((b) => [b.code, b._id]));

  // Everyone in one insert (ids are made up front so managers can be referenced).
  const ids = Object.fromEntries([...ORIGINAL.map(([k]) => k), ...STAFF.map(([k]) => k)].map((k) => [k, k === 'admin' ? adminId : new mongoose.Types.ObjectId()]));
  const mk = (key, name, mail, role, phone, title, branch, manager) => ({
    _id: ids[key], tenantId: tenant._id, name, email: mail, passwordHash: hash, roleId: R[role], emailVerified: true, phone, title,
    branchId: branchOf[branch] || null, managerId: manager ? ids[manager] : null,
  });
  const docs = [
    ...ORIGINAL.map(([key, name, mail, role, phone]) => mk(key, name, mail || email, role, phone, ORIGINAL_STAFF[key].title, ORIGINAL_STAFF[key].branch, ORIGINAL_STAFF[key].manager)),
    ...STAFF.map(([key, name, role, title, phone, branch, manager]) => mk(key, name, `${key}@demo.local`, role, phone, title, branch, manager)),
  ];
  const team = await User.insertMany(docs);
  const byKey = Object.fromEntries(team.map((u, i) => [i < ORIGINAL.length ? ORIGINAL[i][0] : STAFF[i - ORIGINAL.length][0], u]));

  return runWithTenant(tenant._id, async () => {
    const failures = [];
    const ctxFor = async (u) => buildContext(signAccess(u));
    // The map module seeds receive: the original nine keys, plus `team` (all 24 people) and `branches`
    // (non-enumerable, so seeds that walk Object.values(users) still see only the original nine).
    const users = Object.fromEntries(ORIGINAL.map(([k]) => [k, byKey[k]]));
    Object.defineProperty(users, 'team', { value: team, enumerable: false });
    Object.defineProperty(users, 'branches', { value: branches, enumerable: false });

    let result = { email, password };
    try {
      const admin = await ctxFor(byKey.admin);
      for (const b of branches) await audit(admin, 'branch.create', { entity: 'Branch', entityId: b._id, summary: `Added branch ${b.name}` });
      const { problems, ...login } = await populateDemo({ tenant, users, people: byKey, ctxFor, email, password });
      result = login;
      for (const error of problems) {
        failures.push({ module: 'core', error });
        logger.error({ module: 'core', error }, 'demo seed: a core record failed');
      }
    } catch (err) {
      failures.push({ module: 'core', error: err?.message || String(err) });
      logger.error({ err }, 'demo seed: core records failed');
    }
    // People that modules add (e.g. a custom role's member) come first, so every module seed sees them.
    for (const m of modules) {
      if (!m.seedPeople) continue;
      try {
        await m.seedPeople({ tenant, users, ctxFor });
      } catch (err) {
        failures.push({ module: m.key, error: err?.message || String(err) });
        logger.error({ err, module: m.key }, 'module demo people seed failed');
      }
    }
    // The branch hierarchy: Avadi, Guindy and Saidapet, then Bhubaneswar and Kolkata in a pass of their
    // own (own random seed and number ranges, so the Chennai branches stay the same). Each has its Admin
    // staff, Sales admin, sales staff (6, 10, 15; 5, 8), technician and support staff, and the branch's
    // own records. It runs after the people modules add and before the module seeds, so attendance,
    // payroll, notes and the bell cover them too.
    for (const pass of [{ R: rng(20261210) }, ...(east ? [EAST_PASS()] : [])]) {
      try {
        for (const error of await seedBranchHierarchy({ tenant, people: byKey, ctxFor, hash, roles: R, ...pass })) {
          failures.push({ module: 'branches', error });
          logger.error({ module: 'branches', error }, 'demo seed: a branch hierarchy part failed');
        }
      } catch (err) {
        failures.push({ module: 'branches', error: err?.message || String(err) });
        logger.error({ err }, 'demo seed: branch hierarchy failed');
      }
    }
    // Feature modules add their own demo data.
    for (const m of modules) {
      if (!m.seed) continue;
      try {
        await m.seed({ tenant, users, ctxFor });
      } catch (err) {
        failures.push({ module: m.key, error: err?.message || String(err) });
        logger.error({ err, module: m.key }, 'module demo seed failed');
      }
    }
    // Leads that show everything the lead panel has (chat, quotation, visits), built on the module data.
    try {
      for (const error of await showcaseLeads({ tenant, users, ctxFor })) {
        failures.push({ module: 'lead-showcase', error });
        logger.error({ module: 'lead-showcase', error }, 'demo seed: a lead showcase part failed');
      }
    } catch (err) {
      failures.push({ module: 'lead-showcase', error: err?.message || String(err) });
      logger.error({ err }, 'demo seed: lead showcase failed');
    }
    // Activity-log entries still stamped with the seed run move to the dates of their records.
    try {
      await settleAuditTimes(tenant._id, new Date(started));
    } catch (err) {
      failures.push({ module: 'audit-times', error: err?.message || String(err) });
      logger.error({ err }, 'demo seed: moving activity-log times failed');
    }
    const ms = Date.now() - started;
    if (failures.length) logger.warn({ failures }, `Demo organization seeded with ${failures.length} failure(s)`);
    else logger.info({ ms }, 'Demo data complete');
    return { ...result, failures, ms };
  });
}

async function populateDemo({ tenant, users, people, ctxFor, email, password }) {
  const core = await populateCore({ tenant, users, people, ctxFor, R: rng(20261208) });

  // To-do items
  const ctx = await ctxFor(people.admin);
  const allLeads = core.leads;
  const todo = ['Call back Suresh about camera quote', 'Prepare AMC renewal list', 'Site visit at Green Leaf Hospital', 'Collect cheque from KS Engineering', 'Team review meeting'];
  for (const [i, title] of todo.entries()) {
    await tasks.create(ctx, { title, date: addDays(i - 1), time: `${String(10 + i).padStart(2, '0')}:00`, type: pick(['Call', 'Task', 'Meeting', 'Follow-up'], i), priority: pick(['High', 'Normal', 'Low'], i), assigneeId: String(i % 2 ? people.manager._id : people.admin._id), related: i < 2 ? { kind: 'lead', id: String(allLeads[i].id) } : undefined });
  }

  logger.info({ email, password: process.env.DEMO_PASSWORD ? '(DEMO_PASSWORD)' : password, others: 'manager@ / leader@ / sales@ / tech@ / support@demo.local, hr@ and finance@demo.local, 13 more, and the Avadi / Guindy / Saidapet / Bhubaneswar / Kolkata branch logins such as admin.avadi@demo.local and admin.kolkata@demo.local (see Team)' }, 'Demo organization seeded');
  return { email, password, problems: core.problems };
}
