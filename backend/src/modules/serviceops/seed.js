import mongoose from 'mongoose';
import { Product, Customer, Service, User, Role, Payment } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import * as billing from '../../services/billing.service.js';
import { moveStock } from '../../services/stock.service.js';
import { setSetting } from '../../services/settings.service.js';
import { localDate } from '../../services/helpers.js';
import * as J from './jobs.service.js';
import * as M from './materials.service.js';
import * as W from './warranty.service.js';
import * as V from './visits.service.js';
import * as R from './report.service.js';
import { CONFIG_KEY, confirm } from './ops.service.js';
import { BillingAccount } from '../billing-plus/model.js';
import { createAccount } from '../billing-plus/accounts.js';
import { FieldCollection, MaterialIssue } from './model.js';
import { Attendance, LeaveRequest } from '../hr/models.js';
import { due } from './common.js';
import { Chat } from '../chat/model.js';
import { writeHistory } from '../chat/seed.js';
import { inBranch } from '../../scripts/demo-kit.js';

const day = (n) => localDate('Asia/Kolkata', new Date(Date.now() + n * 864e5));
const at = (n, hhmm) => new Date(`${day(n)}T${hhmm}:00+05:30`);

/** The tenant's technicians, oldest first (the demo's own logins come first). */
async function technicians(tenantId) {
  const role = await Role.findOne({ tenantId, key: 'technician' });
  return role ? User.find({ tenantId, roleId: role._id }).sort({ createdAt: 1 }) : [];
}

/** Bank & cash accounts staff pick when they record money. Billing's demo adds the main two; this adds what is missing. */
async function ensureAccounts(ctx) {
  const list = await BillingAccount.find({ tenantId: ctx.tenantId, active: true });
  if (!list.some((a) => a.kind === 'cash')) list.push(await createAccount(ctx, { name: 'Cash in hand', kind: 'cash', isDefault: true }));
  if (!list.some((a) => a.kind === 'bank')) list.push(await createAccount(ctx, { name: 'Current account', kind: 'bank', isDefault: true }));
  const upi = list.find((a) => /upi/i.test(a.name)) || await createAccount(ctx, { name: 'UPI collections', kind: 'bank', isDefault: false });
  const field = list.find((a) => a.kind === 'cash' && /field/i.test(a.name)) || await createAccount(ctx, { name: 'Field cash (technicians)', kind: 'cash', isDefault: false });
  const bank = list.find((a) => a.kind === 'bank' && a.isDefault) || list.find((a) => a.kind === 'bank' && a !== upi);
  const cash = list.find((a) => a.kind === 'cash' && a.isDefault) || list.find((a) => a.kind === 'cash' && a !== field);
  return { upi: String(upi._id), field: String(field._id), bank: String((bank || upi)._id), cash: String((cash || field)._id) };
}

/** Move a finished ticket back in time (created, worked, history), so it reads as an earlier visit. */
async function backdate(tenantId, id, days) {
  const ms = days * 864e5;
  const back = (f) => ({ $cond: [{ $ifNull: [`$${f}`, false] }, { $subtract: [`$${f}`, ms] }, '$$REMOVE'] });
  await Service.collection.updateOne({ tenantId, _id: new mongoose.Types.ObjectId(String(id)) }, [{
    $set: {
      createdAt: back('createdAt'), startedAt: back('startedAt'), doneAt: back('doneAt'), completedAt: back('completedAt'), closedAt: back('closedAt'), scheduledAt: back('scheduledAt'),
      'review.at': back('review.at'), 'review.approvedAt': back('review.approvedAt'),
      history: { $map: { input: '$history', in: { $mergeObjects: ['$$this', { at: { $subtract: ['$$this.at', ms] } }] } } },
    },
  }]);
}

/** Technicians with no open job today, so the desk's engineers pop-up has people who are free. [emailLocal, name, title, phone, branch] */
const FREE_CREW = [
  ['dinesh', 'Dinesh Kumar', 'Field Technician', '9840000024', 'CHN'],
  ['rajesh', 'Rajesh Kannan', 'Field Technician', '9840000025', 'CBE'],
  ['muthu', 'Muthu Krishnan', 'Senior Technician', '9840000026', 'MDU'],
];

/** Demo people: three more technicians (same demo password as the admin), before every module's seed. */
export async function seedPeople({ tenant, users = {} }) {
  const tenantId = tenant._id;
  const role = await Role.findOne({ tenantId, key: 'technician' });
  const admin = users.admin?._id && await User.findOne({ tenantId, _id: users.admin._id }).select('passwordHash');
  if (!role || !admin?.passwordHash) return;
  for (const [key, name, title, phone, code] of FREE_CREW) {
    const email = `${key}@demo.local`;
    if (await User.exists({ email }).setOptions({ crossTenant: true })) continue;
    await User.create({
      tenantId, name, email, phone, title, roleId: role._id, managerId: users.support?._id || null,
      branchId: users.branches?.find((b) => b.code === code)?._id || null, passwordHash: admin.passwordHash, emailVerified: true, status: 'active',
    });
  }
}

/** Demo data: technician jobs in every workflow state, re-allocations, materials, issues, collections, ratings, report settings and warranty cases. */
/**
 * The jobs are filed in the company's first branch from the start, as its office would file them, so the
 * alerts sent while they are worked reach that branch's people and organization-wide roles only.
 */
export async function seed(args) {
  const Branch = mongoose.models.Branch;
  const first = Branch && await Branch.findOne({ tenantId: args.tenant._id, active: true }).sort({ createdAt: 1 });
  return first ? inBranch(args.tenant._id, first._id, () => seedJobs(args)) : seedJobs(args);
}

async function seedJobs({ tenant, users, ctxFor }) {
  const crew = await technicians(tenant._id);
  const [T1 = users.tech, T2 = users.tech2] = crew;
  const T3 = crew[2] || users.staff || users.support; // helper on a few jobs
  const admin = await ctxFor(users.admin);
  const tech = await ctxFor(T1);
  const tech2 = await ctxFor(T2);
  const t = (u) => String(u._id);
  users = { ...users, tech: T1, tech2: T2, helper: T3 };

  // Stock-tracked products (opening stock through the ledger) and a consumable.
  const stockOf = { 'CAM-D2': [40, 1800], 'NVR-8': [10, 6100], 'BIO-1': [8, 4700] };
  const products = {};
  for (const [sku, [qty, cost]] of Object.entries(stockOf)) {
    const p = await Product.findOne({ tenantId: tenant._id, sku });
    if (!p) continue;
    if (!p.trackStock) {
      await Product.updateOne({ tenantId: tenant._id, _id: p._id }, { $set: { trackStock: true, lowStockAt: Math.ceil(qty / 4), purchasePrice: cost * 100 } });
      await moveStock(admin, { productId: p._id, qty, kind: 'opening', unitCost: cost * 100, note: 'Opening stock' });
    }
    products[sku] = p;
  }
  let cable = await Product.findOne({ tenantId: tenant._id, sku: 'CBL-CAT6' });
  if (!cable) {
    cable = await billing.createProduct(admin, { name: 'CAT6 Cable', sku: 'CBL-CAT6', hsn: '854449', category: 'Consumables', unit: 'Mtr', price: 3500, gstRate: 18, trackStock: true, lowStockAt: 100, purchasePrice: 2200 });
    await moveStock(admin, { productId: cable._id, qty: 500, kind: 'opening', unitCost: 2200, note: 'Opening stock' });
  }
  products.cable = cable;
  if (!products['CAM-D2'] || !products['NVR-8'] || !products['BIO-1']) return;
  const pid = (k) => String(products[k]._id);

  await setSetting(admin, CONFIG_KEY, {
    jobTypes: [
      'Installation', 'Cabling', 'Commissioning', 'Shifting', 'Site survey', 'CCTV camera fitting', 'Automation fitting', 'AMC visit',
      'Gate automation', 'Boom barrier / shutter', 'Video door phone', 'Smart door lock', 'Intercom', 'Biometric', 'Software setup', 'Hard disk upgrade',
    ],
    productIds: [pid('CAM-D2'), pid('NVR-8'), pid('BIO-1'), pid('cable')],
    overdueDays: 15,
  });

  const accounts = await ensureAccounts(admin);

  const custs = await Customer.find({ tenantId: tenant._id }).sort({ createdAt: 1 }).limit(12);
  if (custs.length < 6) return;
  const c = (i) => String(custs[i % custs.length]._id);
  const ticket = async (data, techUser, helperUser) => {
    const s = await desk.create(admin, { priority: 'Normal', ...data });
    await desk.assign(admin, s._id, { technicianId: t(techUser), helperId: helperUser ? t(helperUser) : null });
    return String(s._id);
  };
  const site = { lat: 13.0604, lng: 80.2496, accuracy: 15 };

  // tech@ — today: new job with material issued
  const a = await ticket({ customerId: c(0), kind: 'Job', issueType: 'Installation', description: 'Install 4 dome cameras at the godown entrance and billing counter.', charges: 350000, scheduledAt: at(0, '11:00') }, users.tech, users.tech2);
  await M.issueDirect(admin, a, { items: [{ productId: pid('CAM-D2'), qty: 4 }, { productId: pid('cable'), qty: 60 }] });
  const aCam = (await Service.findOne({ tenantId: tenant._id, _id: a })).materials.find((m) => String(m.productId) === pid('CAM-D2'));
  await M.returns(admin, a, { items: [{ id: String(aCam._id), qty: 1 }], note: 'Customer reduced the order to three cameras' });

  // tech@ — in progress, extra charge and a pending discount request
  const b = await ticket({ customerId: c(1), kind: 'Service', issueType: 'Repair', description: 'NVR shows no signal on channels 5–8. Customer suspects cable damage.', charges: 150000, scheduledAt: at(0, '09:30') }, users.tech);
  await M.issueDirect(admin, b, { items: [{ productId: pid('cable'), qty: 30 }] });
  await J.start(tech, b, site);
  await M.usage(tech, b, { items: [{ id: String((await Service.findOne({ tenantId: tenant._id, _id: b })).materials[0]._id), used: 25 }] });
  await M.returns(admin, b, { items: [{ id: String((await Service.findOne({ tenantId: tenant._id, _id: b })).materials[0]._id), qty: 5 }], note: 'Leftover cable handed back at the store' });
  await J.addExtra(tech, b, { label: 'Re-crimping 8 connectors', amount: 60000 });
  await J.requestDiscount(tech, b, { amount: 50000, reason: 'Long-standing AMC customer; manager agreed on the phone to waive part of the visit charge.' });

  // tech@ — work pending
  const cc = await ticket({ customerId: c(2), kind: 'Service', issueType: 'Maintenance', description: 'Biometric device restarts every few minutes.', charges: 80000, scheduledAt: at(-1, '15:00') }, users.tech);
  await J.start(tech, cc, { lat: 9.9252, lng: 78.1198, accuracy: 22 });
  await J.markPending(tech, cc, { reason: 'Power supply adaptor faulty; customer is buying a replacement. Revisit after it arrives.' });

  // tech@ — work done, material not returned → open issue, payment due
  const d = await ticket({ customerId: c(3), kind: 'Job', issueType: 'Cabling', description: 'Run cable for two additional cameras on the first floor.', charges: 120000, scheduledAt: at(-1, '10:00') }, users.tech);
  await M.issueDirect(admin, d, { items: [{ productId: pid('cable'), qty: 20 }] });
  await J.start(tech, d, { lat: 12.9716, lng: 77.5946, accuracy: 12 });
  await M.usage(tech, d, { items: [{ id: String((await Service.findOne({ tenantId: tenant._id, _id: d })).materials[0]._id), used: 15 }] });
  await J.done(tech, d, { resolution: 'Two cable runs completed and tested. Cameras to be fixed by the customer’s electrician.' });
  await Service.updateOne({ tenantId: tenant._id, _id: d }, { $set: { startedAt: at(-1, '10:20'), doneAt: at(-1, '12:45') } });

  // tech2@ — resolved job: material issue closed by salary deduction, cash collected on site
  const e = await ticket({ customerId: c(4), kind: 'Service', issueType: 'Installation', description: 'Replace the old attendance machine at the shop.', charges: 200000, scheduledAt: at(-2, '12:00') }, users.tech2, users.tech);
  await M.issueDirect(admin, e, { items: [{ productId: pid('BIO-1'), qty: 1 }, { productId: pid('cable'), qty: 10 }] });
  await J.start(tech2, e, { lat: 13.0827, lng: 80.2707, accuracy: 10 });
  const es = await Service.findOne({ tenantId: tenant._id, _id: e });
  await M.usage(tech2, e, { items: [{ id: String(es.materials[0]._id), used: 1 }, { id: String(es.materials[1]._id), used: 6 }] });
  await J.review(tech2, e, { rating: 5, engineerRating: 5, comment: 'Quick and neat work.' });
  // A discount asked on site and approved by the office before the work was finished.
  await J.requestDiscount(tech2, e, { amount: 20000, reason: 'Repeat customer; the old machine was taken back for scrap.' });
  await J.decideDiscount(admin, e, { approve: true, note: 'Fine for a repeat customer' });
  await J.done(tech2, e, { resolution: 'New device installed, staff enrolled and data sync checked.' });
  const issue = await MaterialIssue.findOne({ tenantId: tenant._id, serviceId: e });
  if (issue) {
    await M.giveReason(tech2, String(issue._id), { kind: 'lost', note: 'Left the cable bundle at the site; customer could not find it later.' });
    await M.decide(admin, String(issue._id), { action: 'deduct', deductions: [{ userId: t(users.tech2), amount: 9000 }, { userId: t(users.tech), amount: 5000 }], note: 'Split 60/40 between technician and helper.' });
  }
  const eFresh = await Service.findOne({ tenantId: tenant._id, _id: e });
  const ePaid = due(eFresh) > 0 ? await J.settle(tech2, e, { amount: due(eFresh), mode: 'Cash', accountId: accounts.field }) : null;
  await R.approveReview(admin, e, { approve: true });
  await Service.updateOne({ tenantId: tenant._id, _id: e }, { $set: { startedAt: at(-2, '12:10'), doneAt: at(-2, '14:05'), completedAt: at(-2, '14:20') } });
  // The cash was collected when the job finished, not when the demo was loaded.
  if (ePaid?.payment?._id) await Payment.updateOne({ tenantId: tenant._id, _id: ePaid.payment._id }, { $set: { receivedAt: at(-2, '14:15') } });

  // tech2@ — in progress with a partial UPI collection (already confirmed by accounts) and an upcoming job
  const g = await ticket({ customerId: c(5), kind: 'Job', issueType: 'Commissioning', description: 'Configure remote viewing on customer phones and set recording schedule.', charges: 250000, scheduledAt: at(0, '14:30') }, users.tech2);
  await J.start(tech2, g, { lat: 10.7905, lng: 78.7047, accuracy: 30 });
  const paid = await J.settle(tech2, g, { amount: 100000, mode: 'UPI', reference: 'UPI 4521 7788 1203', accountId: accounts.upi });
  const fc = await FieldCollection.findOne({ tenantId: tenant._id, paymentId: paid.payment._id });
  if (fc) await confirm(admin, { ids: [String(fc._id)] });
  const amc = await ticket({ customerId: c(0), kind: 'Service', issueType: 'AMC Visit', description: 'Quarterly AMC check of all cameras and the NVR.', charges: 0, scheduledAt: at(1, '10:30') }, users.tech2);

  await more({ tenant, users, admin, tech, tech2, accounts, c, pid, ticket, site, ids: [a, b, cc, d, e, g, amc], ctxFor });

  // Warranty & service: W&S vendors and cases in different states
  const hik = await W.createPartner(admin, {
    name: 'Vision Care Service Centre', company: 'Vision Care Electronics', phone: '9876501234', handles: 'Cameras, NVRs, DVRs', turnaroundDays: 10,
    address: 'Ritchie Street, Chennai', city: 'Chennai', pincode: '600002', gstin: '33AABCV1234F1ZV', openingBalance: 250000, notes: 'Collects from our office every Tuesday.',
  });
  const bio = await W.createPartner(admin, { name: 'BioTrack Repairs', company: 'BioTrack Systems', phone: '9876505678', handles: 'Biometric and access control devices', turnaroundDays: 7, city: 'Bengaluru', state: 'Karnataka' });

  await W.create(admin, { customerId: c(3), serviceId: d, kind: 'Warranty', item: 'NVR 8 Channel', brand: 'Vision', model: 'NV-8108', serial: 'NV8108A2291', problem: 'Does not boot; stuck on the logo screen.', accessories: 'Adaptor, mouse', engineerId: t(users.tech) });

  const w2 = await W.create(admin, { customerId: c(1), kind: 'Warranty', item: 'Dome camera 2MP', brand: 'Vision', model: 'VD-2201', serial: 'VD2201Z8812', qty: 2, problem: 'Night vision not working on both cameras.', customerNote: 'Brand will replace the IR board in 7 days.', receivedOn: day(-16), partnerId: String(hik._id), docketNo: 'RMA-55120' });
  await W.addTransport(admin, String(w2._id), { leg: 'from_customer', date: day(-16), mode: 'hand', person: 'Murugan K', note: 'Collected during the service visit' });
  await W.addTransport(admin, String(w2._id), { leg: 'to_partner', date: day(-15), mode: 'courier', courier: 'Professional Couriers', docket: 'PC88213409' });
  await W.setStatus(admin, String(w2._id), { status: 'With partner', date: day(-15), note: 'Handed to Vision Care under warranty' });

  const w3 = await W.create(admin, { customerId: c(4), kind: 'Repair', item: 'Video door phone', brand: 'Intellio', model: 'VDP-7', serial: 'VDP7-1180', problem: 'Screen flickers and the call button is stuck.', receivedOn: day(-12), partnerId: String(hik._id), chargeType: 'paid', customerCharge: 180000, partnerCharge: 110000 });
  const id3 = String(w3._id);
  await W.setStatus(admin, id3, { status: 'With partner', date: day(-11) });
  await W.setStatus(admin, id3, { status: 'Back from partner', date: day(-4), note: 'Screen replaced, button repaired' });
  await W.addTransport(admin, id3, { leg: 'from_partner', date: day(-4), mode: 'courier', courier: 'DTDC', docket: 'D10992231' });
  await W.payPartner(admin, String(hik._id), { amount: 110000, mode: 'Bank transfer', reference: 'NEFT 22019', paidOn: day(-3), caseId: id3, accountId: accounts.bank, note: 'UTR 22019 for the door phone screen' });
  await W.customerPayment(admin, id3, { amount: 180000, mode: 'UPI', reference: 'UPI 4106 2207 7781' });
  await W.setStatus(admin, id3, { status: 'Delivered', date: day(-2), note: 'Delivered and demonstrated to the customer' });
  await W.setStatus(admin, id3, { status: 'Closed', note: 'Customer satisfied' });

  // Collected by the engineer on site during a visit, then given to the vendor; back and ready for the customer.
  const w4 = await W.create(tech, { customerId: c(2), serviceId: cc, kind: 'Warranty', item: 'Biometric device', brand: 'BioTrack', model: 'BT-200', serial: 'BT200-7731', problem: 'Restarts every few minutes even on the new adaptor.', accessories: 'Wall bracket' });
  await W.update(admin, String(w4._id), { partnerId: String(bio._id), handling: 'offsite', partnerCharge: 45000 });
  await W.addTransport(admin, String(w4._id), { leg: 'to_partner', date: day(-6), mode: 'hand', person: 'Office boy' });
  await W.setStatus(admin, String(w4._id), { status: 'With partner', date: day(-6) });
  await W.setStatus(admin, String(w4._id), { status: 'Back from partner', date: day(-1), note: 'Mainboard replaced under warranty' });

  // Repaired by our engineer, converted to a service visit to refit it at the customer's site.
  const w5 = await W.create(admin, { customerId: c(5), kind: 'Repair', item: 'PTZ camera', brand: 'Vision', model: 'VP-420', problem: 'Pan motor jams; needs refitting on the pole after repair.', engineerId: t(users.tech2), chargeType: 'paid', customerCharge: 90000 });
  await W.setStatus(admin, String(w5._id), { status: 'In repair' });
  await W.convert(admin, String(w5._id));

  // Cancelled: the customer took the product back unrepaired.
  const w6 = await W.create(admin, { customerId: c(0), kind: 'Repair', item: 'Old DVR 4 channel', brand: 'Vision', problem: 'Hard disk not detected.' });
  await W.setStatus(admin, String(w6._id), { status: 'Cancelled', note: 'Customer decided to buy a new NVR instead', materialAt: 'with_customer' });

  // Repaired in-house right now.
  const w7 = await W.create(admin, { customerId: c(6), kind: 'Repair', item: 'Dome camera 2MP', brand: 'Vision', model: 'VD-2201', problem: 'Water inside the lens; the picture is foggy.', engineerId: t(users.tech), chargeType: 'paid', customerCharge: 60000 });
  await W.setStatus(admin, String(w7._id), { status: 'In repair', note: 'Drying and resealing the housing' });

  // Repaired and waiting for the customer to collect it.
  const w8 = await W.create(admin, { customerId: c(7), kind: 'Warranty', item: 'Biometric device', brand: 'BioTrack', model: 'BT-100', serial: 'BT100-5521', problem: 'Fingerprint sensor does not read.', engineerId: t(users.tech2) });
  await W.setStatus(admin, String(w8._id), { status: 'In repair' });
  await W.setStatus(admin, String(w8._id), { status: 'Awaiting customer', note: 'Sensor replaced under warranty. Customer will collect on Saturday.' });

  // Delivered with part of the charge still due.
  const w9 = await W.create(admin, { customerId: c(8), kind: 'Repair', item: 'NVR 8 Channel', brand: 'Vision', model: 'NV-8108', problem: 'Loud fan and the unit overheats.', engineerId: t(users.tech2), chargeType: 'paid', customerCharge: 75000 });
  await W.setStatus(admin, String(w9._id), { status: 'In repair' });
  await W.setStatus(admin, String(w9._id), { status: 'Delivered', note: 'Fan replaced and dust cleaned' });
  await W.customerPayment(admin, String(w9._id), { amount: 25000, mode: 'UPI', reference: 'UPI 4107 3318 9912', accountId: accounts.upi });

  // A UPS vendor: the unit went by lorry with an LR number, recorded as it left, which moved the case to "With vendor".
  const ups = await W.createPartner(admin, { name: 'PowerLine UPS Services', company: 'PowerLine Energy Systems', phone: '9876507744', handles: 'UPS, inverters, batteries', turnaroundDays: 12, city: 'Coimbatore', state: 'Tamil Nadu', notes: 'Bills monthly; pays freight both ways.' });
  const w10 = await W.create(admin, { customerId: c(9), kind: 'Warranty', item: 'Online UPS 2 kVA', brand: 'PowerLine', model: 'PL-2000', serial: 'PL2K-88120', problem: 'Beeps continuously and shuts down within a minute on battery.', accessories: 'Battery cable', receivedOn: day(-5), partnerId: String(ups._id), docketNo: 'PL-RMA-3307', partnerCharge: 0 });
  await W.addTransport(admin, String(w10._id), { leg: 'from_customer', date: day(-5), mode: 'hand', person: 'Senthil (customer’s staff)', note: 'Brought to the office in the customer’s van' });
  await W.addTransport(admin, String(w10._id), { leg: 'to_partner', date: day(-4), mode: 'courier', courier: 'VRL Logistics', docket: 'LR 5521804', vehicle: 'TN 37 BX 4471', note: '1 box, 28 kg, packed with foam', moveStatus: true });

  // Our engineer will look at it; work not started yet (paid repair).
  await W.create(admin, { customerId: c(10), kind: 'Repair', item: 'SMPS power supply 16 channel', brand: 'Vision', model: 'PS-1610', problem: 'Two output channels give no power.', engineerId: t(users.tech), chargeType: 'paid', customerCharge: 35000, customerNote: 'Repair estimate ₹350 including one fuse and a capacitor.' });

  // Kept with us for now: the vendor is chosen later from the case.
  const w12 = await W.create(admin, { customerId: c(11), kind: 'Warranty', item: 'Surveillance hard disk 2 TB', brand: 'Vision', model: 'VH-2T', serial: 'VH2T-0091', problem: 'Clicking sound; the NVR shows the disk as abnormal.', accessories: 'None' });
  await W.addTransport(admin, String(w12._id), { leg: 'from_customer', date: day(0), mode: 'hand', person: 'Customer came to the office' });

  // Vision Care's opening balance, part paid from the bank.
  await W.payPartner(admin, String(hik._id), { amount: 150000, mode: 'Bank transfer', paidOn: day(-8), accountId: accounts.bank, note: 'Part of the old balance · UTR 88140' });

  // A vendor the company no longer uses.
  const old = await W.createPartner(admin, { name: 'City DVR Clinic', phone: '9876509911', handles: 'Older DVR models', turnaroundDays: 14, city: 'Chennai', notes: 'Stopped using them after repeated delays.' });
  await W.updatePartner(admin, String(old._id), { active: false });
}

/**
 * The rest of the job demo: a new and a cancelled ticket, re-allocations (one with a work form,
 * one mid-work), every material-issue outcome, approved and unapproved ratings, a remote visit,
 * earlier visits for the customer history, report settings and branch tags when branches exist.
 * No photos, voice notes or signatures are invented: those need real files.
 */
async function more({ tenant, users, admin, tech, tech2, accounts, c, pid, ticket, site, ids, ctxFor }) {
  const t = (u) => String(u._id);
  const line = async (id, k = 0) => String((await Service.findOne({ tenantId: tenant._id, _id: id })).materials[k]._id);
  const issueOf = (id) => MaterialIssue.findOne({ tenantId: tenant._id, serviceId: id }).sort({ createdAt: -1 });
  const helper = users.helper && ![t(users.tech), t(users.tech2)].includes(t(users.helper)) ? users.helper : null;

  // New, not yet allocated: the customer brings the unit to the office.
  const fresh = String((await desk.create(admin, { customerId: c(7), kind: 'Service', issueType: 'Repair', visitMode: 'carry_in', priority: 'High', description: 'DVR shows no video output. Customer will bring it to the office this evening.', charges: 50000 }))._id);

  // Cancelled before anyone went.
  const gone = await ticket({ customerId: c(6), kind: 'Service', issueType: 'Inspection', description: 'Check why two cameras go offline at night.', charges: 50000, scheduledAt: at(-3, '16:00') }, users.tech);
  await desk.changeStatus(admin, gone, { status: 'Cancelled', cancelReason: 'Customer found a loose power plug and fixed it himself.' });

  // Re-allocated with a work form: the store issues the listed material straight away.
  const realloc = await ticket({ customerId: c(5), kind: 'Job', issueType: 'Installation', description: 'Add two cameras to cover the new parking area.', charges: 300000, scheduledAt: at(1, '09:30') }, users.tech2);
  await V.reallocate(admin, realloc, { technicianId: t(users.tech), helperId: helper ? t(helper) : undefined, items: [{ productId: pid('CAM-D2'), qty: 2 }, { productId: pid('cable'), qty: 40 }], confirmBusy: true, note: 'Imran is on another site all week' });

  // Re-allocated mid-work: the first engineer started, was called away; the second carried on.
  const handover = await ticket({ customerId: c(2), kind: 'Service', issueType: 'Repair', description: 'PTZ camera does not turn left; check the motor and the cable.', charges: 120000, scheduledAt: at(0, '10:00') }, users.tech);
  await J.start(tech, handover, { lat: 9.9312, lng: 78.1214, accuracy: 18 });
  await V.reallocate(admin, handover, { technicianId: t(users.tech2), confirmBusy: true, note: 'Murugan called away to an urgent breakdown' });
  await J.start(tech2, handover, { lat: 9.9310, lng: 78.1219, accuracy: 9 });

  // Material came back in full after the job: issue closed as received.
  const back = await ticket({ customerId: c(1), kind: 'Job', issueType: 'Cabling', description: 'Shift the reception camera and extend its cable.', charges: 90000, scheduledAt: at(-4, '11:00') }, users.tech);
  await M.issueDirect(admin, back, { items: [{ productId: pid('cable'), qty: 15 }] });
  await J.start(tech, back, site);
  await M.usage(tech, back, { items: [{ id: await line(back), used: 10 }] });
  await J.done(tech, back, { resolution: 'Camera shifted, 10 m cable used, picture checked on the NVR.' });
  const backIssue = await issueOf(back);
  if (backIssue) {
    await M.giveReason(tech, String(backIssue._id), { kind: 'will_return', note: 'The rest of the cable is in the van; will hand it in tomorrow.' });
    await M.receiveIssue(admin, String(backIssue._id), { qty: backIssue.qty, note: 'Handed in at the store' });
  }
  await J.settle(tech, back, { amount: 90000, mode: 'Cash', accountId: accounts.field });
  await J.review(tech, back, { rating: 4, engineerRating: 3, comment: 'Good work, came a little late.' });
  await R.approveReview(admin, back, { approve: true });

  // Damaged on site: approved without a salary cut.
  const cut = await ticket({ customerId: c(3), kind: 'Job', issueType: 'Cabling', description: 'Cable the warehouse loading bay camera.', charges: 110000, scheduledAt: at(-5, '10:00') }, users.tech2, helper);
  await M.issueDirect(admin, cut, { items: [{ productId: pid('cable'), qty: 12 }] });
  await J.start(tech2, cut, { lat: 12.9784, lng: 77.6408, accuracy: 14 });
  await M.usage(tech2, cut, { items: [{ id: await line(cut), used: 8 }] });
  await J.done(tech2, cut, { resolution: 'Camera cabled and focused on the loading bay.' });
  const cutIssue = await issueOf(cut);
  if (cutIssue) {
    await M.giveReason(tech2, String(cutIssue._id), { kind: 'damaged', note: 'The rolling shutter cut the spare cable while we were pulling it.' });
    await M.decide(admin, String(cutIssue._id), { action: 'write_off', note: 'Site accident, nobody at fault.' });
  }
  await J.settle(admin, cut, { amount: 110000, mode: 'UPI', reference: 'UPI 4105 6620 1187', accountId: accounts.upi });
  await J.review(tech2, cut, { rating: 3, engineerRating: 4, comment: 'Work is fine but the site was left dusty.' });

  // Part of the material came back; the rest is still with the engineer.
  const part = await ticket({ customerId: c(4), kind: 'Job', issueType: 'Installation', description: 'Cable four rooms of the guest house for future cameras.', charges: 160000, scheduledAt: at(-2, '09:00') }, users.tech2);
  await M.issueDirect(admin, part, { items: [{ productId: pid('cable'), qty: 20 }] });
  await J.start(tech2, part, { lat: 11.0168, lng: 76.9558, accuracy: 20 });
  await M.usage(tech2, part, { items: [{ id: await line(part), used: 10 }] });
  await J.done(tech2, part, { resolution: 'Conduits and cable laid in all four rooms.' });
  const partIssue = await issueOf(part);
  if (partIssue) {
    await M.giveReason(tech2, String(partIssue._id), { kind: 'will_return', note: 'Six metres are with me; four metres were left at the next site by mistake.' });
    await M.receiveIssue(admin, String(partIssue._id), { qty: Math.min(6, partIssue.qty), note: 'Six metres returned' });
  }

  // A remote visit, settled and rated.
  const remote = await ticket({ customerId: c(8), kind: 'Service', issueType: 'Repair', visitMode: 'remote', description: 'Forgot the NVR password; mobile app shows offline.', charges: 30000, scheduledAt: at(-1, '17:00') }, users.tech);
  await J.start(tech, remote, {});
  await J.done(tech, remote, { resolution: 'Password reset over a video call and the app linked again.' });
  await J.settle(admin, remote, { amount: 30000, mode: 'UPI', reference: 'UPI 4108 3301 4410', accountId: accounts.upi });
  await J.review(tech, remote, { rating: 5, engineerRating: 5, comment: 'Solved in ten minutes without a visit.' });
  await R.approveReview(admin, remote, { approve: true });

  // Finished yesterday with a helper, cash collected on site by the engineer (yesterday's champions show both).
  const yday = await ticket({ customerId: c(9), kind: 'Service', issueType: 'Maintenance', description: 'Two cameras show a pink tint at night; clean the domes and check the IR cut filters.', charges: 85000, scheduledAt: at(-1, '11:00') }, users.tech2, helper);
  await J.start(tech2, yday, { lat: 13.0569, lng: 80.2425, accuracy: 12 });
  await J.done(tech2, yday, { resolution: 'IR cut filters reset on both cameras, domes cleaned, night picture checked with the customer.' });
  const ydayPaid = await J.settle(tech2, yday, { amount: 85000, mode: 'Cash', accountId: accounts.field });
  await Service.updateOne({ tenantId: tenant._id, _id: yday }, { $set: { startedAt: at(-1, '11:10'), doneAt: at(-1, '12:25'), completedAt: at(-1, '12:40'), closedAt: at(-1, '12:40') } });
  if (ydayPaid?.payment?._id) await Payment.updateOne({ tenantId: tenant._id, _id: ydayPaid.payment._id }, { $set: { receivedAt: at(-1, '12:35') } });

  // Earlier visits for one customer, so the ticket's customer history has a timeline.
  const earlier = [];
  for (const [days, data, who] of [
    [190, { issueType: 'Installation, Mobile App Setup', product: '4 dome cameras + 8-channel NVR', kind: 'Job', description: 'Install 4 cameras and an 8-channel NVR at the reception and stores.', charges: 0 }, users.tech],
    [95, { issueType: 'Maintenance, Camera Issue', product: 'Dome cameras 2 and 3', kind: 'Service', description: 'Cameras 2 and 3 blurry; clean the domes and refocus.', charges: 0 }, users.tech2],
    [40, { issueType: 'Repair, DVR / NVR Issue', product: '8-channel NVR', kind: 'Service', description: 'NVR beeping; hard disk warning.', charges: 0 }, users.tech],
  ]) {
    const id = await ticket({ customerId: c(1), priority: 'Normal', ...data }, who);
    const ctx = who === users.tech ? tech : tech2;
    await J.start(ctx, id, { lat: 13.0418, lng: 80.2341, accuracy: 16 });
    await J.done(ctx, id, { resolution: { 190: 'Cameras installed, recording checked for 24 hours, app set up on two phones.', 95: 'Domes cleaned and refocused; picture is clear day and night.', 40: 'Hard disk health checked; bad sectors found, replacement advised.' }[days] });
    await J.review(ctx, id, {
      rating: days === 40 ? 4 : 5, engineerRating: days === 95 ? 4 : 5,
      comment: { 190: 'Neat cabling and the app works on both phones.', 95: 'Picture is clear now.', 40: 'Explained the disk problem well.' }[days],
    });
    if (days !== 40) await R.approveReview(admin, id, { approve: true });
    await backdate(tenant._id, id, days);
    await spreadVisit(tenant._id, id);
    earlier.push(id);
  }
  await visitChats(tenant._id, earlier);
  // The same customer calls again: a new ticket nobody is on yet. Its panel shows the three earlier
  // visits and the map pin saved on one of them.
  const repeat = await desk.create(admin, {
    customerId: c(1), kind: 'Service', priority: 'Normal', issueType: 'DVR / NVR Issue, Camera Issue', product: '8-channel NVR',
    description: 'NVR restarts every few hours; camera 4 at the gate shows no picture at night.', visitMode: 'onsite',
  });

  // Office billing: the engineer finishes, the office prices the work and makes the bill (the desk's "Billing" stage).
  const officeA = await ticket({ customerId: c(3), kind: 'Job', issueType: 'Installation', description: 'Install a 4-camera kit at the new godown; the office will send the bill.', charges: 0, scheduledAt: at(-1, '10:00') }, users.tech, helper);
  await M.issueDirect(admin, officeA, { items: [{ productId: pid('cable'), qty: 30 }] });
  await J.start(tech, officeA, { lat: 13.0827, lng: 80.2707, accuracy: 15 });
  await M.usage(tech, officeA, { items: [{ id: await line(officeA), used: 30 }] });
  await J.done(tech, officeA, { resolution: 'Four cameras installed with 30 m cable; recording and the mobile app checked.', billing: 'office' });
  const officeB = await ticket({ customerId: c(4), kind: 'Service', issueType: 'Maintenance', description: 'Yearly service of 8 cameras and the NVR; bill to the company.', charges: 0, scheduledAt: at(0, '09:30') }, users.tech2);
  await J.start(tech2, officeB, { lat: 11.0168, lng: 76.9558, accuracy: 12 });
  await J.done(tech2, officeB, { resolution: 'All 8 cameras cleaned and refocused; NVR firmware updated and disk health checked.', billing: 'office' });
  await J.saveQuote(admin, officeB, { lines: [
    { label: 'Preventive maintenance — 8 cameras', qty: 8, unit: 'Nos', rate: 25000, gstRate: 18 },
    { label: 'NVR firmware update and health check', qty: 1, unit: 'Job', rate: 60000, gstRate: 18 },
  ], notes: 'As per the yearly service rate card.' });
  // Billed: the engineer collected part in cash (still with him), the rest is due.
  const officeC = await ticket({ customerId: c(2), kind: 'Service', issueType: 'Repair', description: 'Replace the burnt power supply of the 16-channel DVR.', charges: 0, scheduledAt: at(-2, '15:00') }, users.tech);
  await J.start(tech, officeC, { lat: 13.0418, lng: 80.2341, accuracy: 10 });
  await J.done(tech, officeC, { resolution: 'Power supply replaced; all 16 channels recording again.', billing: 'office' });
  await J.makeBill(admin, officeC, { lines: [
    { label: 'SMPS 12V 10A power supply', qty: 1, unit: 'Nos', rate: 185000, gstRate: 18 },
    { label: 'Service charges — DVR repair', qty: 1, unit: 'Job', rate: 65000, gstRate: 18 },
  ], notes: 'Power supply under 6 months warranty.' });
  await J.settle(tech, officeC, { amount: 100000, mode: 'Cash', accountId: accounts.field });
  // Billed and paid in full at the office: resolved.
  const officeD = await ticket({ customerId: c(5), kind: 'Service', issueType: 'Repair', description: 'Door phone does not ring inside; check the indoor unit.', charges: 0, scheduledAt: at(-3, '12:00') }, users.tech2);
  await J.start(tech2, officeD, { lat: 12.9716, lng: 77.5946, accuracy: 14 });
  await J.done(tech2, officeD, { resolution: 'Loose bell wire on the indoor unit fixed; ring tested.', billing: 'office' });
  await J.makeBill(admin, officeD, { lines: [{ label: 'Service charges — door phone repair', qty: 1, unit: 'Job', rate: 45000, gstRate: 18 }] });
  await J.settle(admin, officeD, { amount: 45000, mode: 'UPI', reference: 'UPI 4109 7781 2290', accountId: accounts.upi });
  // Taken back from Billing before the bill: the customer called again, so the same engineer goes back.
  // The finished work, the quotation and the amounts stay on the ticket as an earlier allocation.
  const officeE = await ticket({ customerId: c(6), kind: 'Service', issueType: 'Camera Issue', description: 'Camera 3 at the back gate shows a flickering picture at night.', charges: 0, scheduledAt: at(-2, '11:30') }, users.tech);
  await M.issueDirect(admin, officeE, { items: [{ productId: pid('cable'), qty: 6 }] });
  await J.start(tech, officeE, { lat: 13.0674, lng: 80.2376, accuracy: 11 });
  await M.usage(tech, officeE, { items: [{ id: await line(officeE), used: 6 }] });
  await J.done(tech, officeE, { resolution: 'Re-crimped the BNC connector and replaced 6 m of cable; picture steady on the NVR.', billing: 'office' });
  await J.saveQuote(admin, officeE, { lines: [
    { label: 'CCTV cable', qty: 6, unit: 'm', rate: 4500, gstRate: 18 },
    { label: 'Service charges — camera repair', qty: 1, unit: 'Job', rate: 50000, gstRate: 18 },
  ], notes: 'Connector work covered by the 3-month service warranty.' });
  await V.reallocate(admin, officeE, { technicianId: t(users.tech), note: 'Customer says the flicker came back after the rain; check the junction box' });
  await J.start(tech, officeE, { lat: 13.0675, lng: 80.2377, accuracy: 9 });

  // Report settings: complaint number, Google review link (a working search link) and the message.
  const Branch = mongoose.models.Branch;
  const branches = Branch ? await Branch.find({ tenantId: tenant._id, active: true }).sort({ createdAt: 1 }).limit(3) : [];
  const phone = users.admin?.phone || '';
  await R.saveReportSettings(admin, {
    all: {
      waNumberId: 'auto', complaintPhone: phone,
      reviewUrl: `https://www.google.com/search?q=${encodeURIComponent(`${tenant.name} reviews`)}`,
      message: 'Not happy with the work, or want to tell us something? Call this number and a manager will call you back the same day.',
    },
    branches: branches[1] ? { [String(branches[1]._id)]: { complaintPhone: branches[1].phone || '', message: `Complaints about the ${branches[1].name} team: call this number.` } } : {},
  });

  // With two or more branches, put the re-allocated jobs in another branch so busy engineers show a warning.
  if (branches.length >= 2) {
    const all = [...ids, fresh, gone, back, cut, part, remote, yday, officeA, officeB, officeC, officeD, ...earlier, String(repeat._id)];
    await Service.updateMany({ tenantId: tenant._id, _id: { $in: all } }, { $set: { branchId: branches[0]._id } });
    await Service.updateMany({ tenantId: tenant._id, _id: { $in: [realloc, handover] } }, { $set: { branchId: branches[1]._id } });
  }

  // These tickets were all made just now: book each one before its visit and put the work finished here on the
  // visit day, so the dashboard's last 14 days show tickets arriving and closing over the past days.
  await bookedBeforeVisit(tenant._id, [...ids, gone, realloc, handover, back, cut, part, remote, yday, officeA, officeB, officeC, officeD]);
  // The free technicians each finished a job earlier this week (their "last job done").
  const freeDone = [];
  for (const [k, [key]] of FREE_CREW.entries()) {
    const u = await User.findOne({ tenantId: tenant._id, email: `${key}@demo.local` });
    if (!u) continue;
    const uctx = await ctxFor(u);
    const id = await ticket({ customerId: c(k + 6), kind: 'Service', issueType: k === 1 ? 'Maintenance' : 'Repair', description: ['Two cameras show no picture after the rain; check the connectors.', 'Clean and refocus the parking-lot cameras.', 'Biometric device shows "memory full".'][k], charges: [60000, 45000, 35000][k], scheduledAt: at(-(k + 1), '11:00') }, u);
    await J.start(uctx, id, {});
    await J.done(uctx, id, { resolution: ['Connectors re-done with weatherproof boots; picture back on both cameras.', 'Domes cleaned and refocused; night view checked.', 'Old logs backed up and cleared; device syncing again.'][k] });
    await J.settle(admin, id, { amount: [60000, 45000, 35000][k], mode: 'UPI', reference: `UPI 4110 55${k}0 21${k}9`, accountId: accounts.upi });
    freeDone.push(id);
  }
  if (freeDone.length) {
    await bookedBeforeVisit(tenant._id, freeDone);
    await workedOnVisit(tenant._id, freeDone);
  }
  await awayToday(tenant._id, admin);
  await permissionToday(tenant._id, admin);
  await enrich(tenant._id);
}

/**
 * Spread a finished visit (made in one go by the seed) over its day, in IST: booked at 09:20,
 * assigned 25 minutes later, work started at 12:20 and finished 75 minutes after that, with every
 * history line, the rating and the closing time in that order.
 */
async function spreadVisit(tenantId, id) {
  const s = await Service.findOne({ tenantId, _id: id }).setOptions({ allBranches: true }).select('createdAt history status review').lean();
  if (!s) return;
  const IST = 5.5 * 3600e3, MIN = 6e4;
  const day = Math.floor((new Date(s.createdAt).getTime() + IST) / 864e5) * 864e5 - IST;
  const booked = day + (9 * 60 + 20) * MIN, start = day + (12 * 60 + 20) * MIN, done = start + 75 * MIN;
  let t = booked, started = null, finished = null, closed = null, rated = null;
  const history = s.history.map((h, i) => {
    if (i === 0) t = booked;
    else if (h.from === 'New' && h.to === 'Assigned') t = booked + 25 * MIN;
    else if (h.to === 'In Progress' && h.from !== 'In Progress') t = started = start;
    else if (h.from === 'In Progress' && h.to !== 'In Progress') t = finished = done;
    else t += 6 * MIN;
    if (h.to === 'Resolved' && h.from !== 'Resolved') closed = t;
    if (/^Customer rated/.test(h.note || '')) rated = t;
    return { ...h, at: new Date(t) };
  });
  const set = { createdAt: new Date(booked), scheduledAt: new Date(start), history };
  if (started) set.startedAt = new Date(started);
  if (finished) set.doneAt = new Date(finished);
  if (closed) set.completedAt = set.closedAt = new Date(closed);
  if (rated && s.review) set['review.at'] = new Date(rated);
  await Service.collection.updateOne({ tenantId, _id: s._id }, { $set: set });
}

/**
 * A short team chat during each of these finished visits (desk ↔ engineer), so a past visit opened
 * from a ticket's customer history shows the chat. The thread exists from when the ticket was assigned.
 */
async function visitChats(tenantId, ids) {
  for (const id of ids) {
    const s = await Service.findOne({ tenantId, _id: id }).setOptions({ allBranches: true }).select('technicianId createdBy createdAt startedAt doneAt');
    const chat = s && (await Chat.findOne({ tenantId, kind: 'record', 'ref.kind': 'service', 'ref.id': s._id }));
    if (!chat || !s.doneAt) continue;
    const [crew, deskUser] = await Promise.all([User.findOne({ tenantId, _id: s.technicianId }).select('name'), User.findOne({ tenantId, _id: s.createdBy }).select('name')]);
    if (!crew || !deskUser || String(crew._id) === String(deskUser._id)) continue;
    const start = (s.startedAt || s.createdAt).getTime(), end = s.doneAt.getTime();
    const mins = (t) => Math.max(1, Math.round((Date.now() - t) / 60_000));
    await writeHistory(tenantId, chat, [
      [deskUser, mins(start - 30 * 60_000), `@${crew.name} the customer is at the site now. Please call before you reach.`, 'text', [crew]],
      [crew, mins(start + Math.max(5 * 60_000, (end - start) * 0.3)), 'Reached the site. Checking it now.'],
      [crew, mins(end - 2 * 60_000), 'Work done. Photos and the report are on the ticket.'],
      [deskUser, mins(end + 10 * 60_000), 'Thanks. The customer confirmed on the phone.'],
    ]);
  }
}

/**
 * Demo detail on every ticket, read from its own problem text: the product being serviced, and a
 * second issue type where the problem names one ("…and the app" → Mobile App Setup).
 */
async function enrich(tenantId) {
  const PRODUCTS = [
    [/door ?phone|intercom|bell/i, 'Video door phone'], [/biometric|fingerprint/i, 'Biometric reader'], [/gate|boom|barrier/i, 'Gate motor'],
    [/\block\b|door lock/i, 'Smart door lock'], [/alarm|sensor|siren/i, 'Alarm panel'], [/switch|curtain|automation/i, 'Smart switch panel'],
    [/nvr|dvr|recorder|hard disk/i, '8-channel NVR'], [/wi-?fi|router|network/i, 'Wi-Fi router'], [/camera|dome|cctv/i, 'Dome camera'],
  ];
  const SECOND = [
    [/\bapp\b|mobile/i, 'Mobile App Setup'], [/recording|playback|hard disk/i, 'Recording Issue'],
    [/wi-?fi|router|network/i, 'Network / Wi-Fi Issue'], [/wiring|power supply|smps|adapter/i, 'Power / Wiring Issue'],
  ];
  const rows = await Service.find({ tenantId, product: { $in: [null, ''] } }).setOptions({ allBranches: true }).select('issueType description');
  for (const r of rows) {
    const text = r.description || '';
    const set = {};
    const product = PRODUCTS.find(([rx]) => rx.test(text))?.[1];
    if (product) set.product = product;
    const types = (r.issueType || '').split(',').map((x) => x.trim()).filter(Boolean);
    const second = SECOND.find(([rx]) => rx.test(text))?.[1];
    if (second && types.length === 1 && types[0] !== second) set.issueType = `${types[0]}, ${second}`;
    if (Object.keys(set).length) await Service.updateOne({ tenantId, _id: r._id }, { $set: set }, { timestamps: false });
  }
}

/**
 * One engineer on approved leave today, so the desk's engineers pop-up shows someone away: the last
 * technician with no open job and no check-in today.
 */
async function awayToday(tenantId, admin) {
  const crew = await technicians(tenantId);
  const today = day(0);
  for (const u of [...crew].reverse()) {
    const busy = await Service.exists({ tenantId, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] }, $or: [{ technicianId: u._id }, { helperId: u._id }] });
    const punched = await Attendance.exists({ tenantId, userId: u._id, date: today });
    const asked = await LeaveRequest.exists({ tenantId, userId: u._id, from: { $lte: today }, to: { $gte: today }, status: { $in: ['pending', 'approved'] } });
    if (busy || punched || asked) continue;
    await LeaveRequest.create({
      tenantId, userId: u._id, kind: 'leave', leaveType: 'Casual Leave', paid: true, from: today, to: today, days: 1,
      reason: 'Family function in the village', status: 'approved', decidedBy: admin.userId, decidedByName: admin.userName,
      // Asked yesterday evening, approved soon after.
      createdAt: new Date(`${day(-1)}T18:40:00+05:30`), decidedAt: new Date(`${day(-1)}T19:15:00+05:30`),
    });
    return;
  }
}

/**
 * One engineer out on a short permission right now (from the last full hour, for two hours), so the
 * engineer pickers show "On permission till …". Skips anyone already on leave or permission today.
 */
async function permissionToday(tenantId, admin) {
  const crew = await technicians(tenantId);
  const today = day(0);
  const now = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  const h = Number(now.slice(0, 2));
  if (h >= 21) return; // too late in the day for a two-hour permission
  const hm = (n) => `${String(n).padStart(2, '0')}:00`;
  for (const u of [...crew].reverse()) {
    const asked = await LeaveRequest.exists({ tenantId, userId: u._id, from: { $lte: today }, to: { $gte: today }, status: { $in: ['pending', 'approved'] } });
    if (asked) continue;
    await LeaveRequest.create({
      tenantId, userId: u._id, kind: 'permission', slot: h < 13 ? 'morning' : 'evening', from: today, to: today, fromTime: hm(h), toTime: hm(h + 2), days: 0,
      reason: 'Bank work for a home loan', status: 'approved', decidedBy: admin.userId, decidedByName: admin.userName,
      createdAt: new Date(`${day(-1)}T20:10:00+05:30`), decidedAt: new Date(`${day(-1)}T20:45:00+05:30`),
    });
    return;
  }
}

/**
 * Dates each ticket's booking (createdAt and the "created" history entry) the day before its visit, or
 * an hour ago when that is still ahead, with the first allocation 20 minutes after the booking.
 */
async function bookedBeforeVisit(tenantId, ids) {
  const rows = await Service.find({ tenantId, _id: { $in: ids } }).select('scheduledAt history').lean();
  const now = Date.now();
  for (const [i, s] of rows.entries()) {
    if (!s.scheduledAt) continue;
    const booked = new Date(Math.min(new Date(s.scheduledAt).getTime() - 864e5 - (i % 4) * 45 * 6e4, now - 60 * 6e4));
    const set = { createdAt: booked };
    if (s.history?.[0]) set['history.0.at'] = booked;
    if (s.history?.[1]?.from === 'New' && s.history[1].to === 'Assigned') set['history.1.at'] = new Date(booked.getTime() + 20 * 6e4);
    await Service.collection.updateOne({ tenantId, _id: s._id }, { $set: set });
  }
}

/** Work started and finished during a past visit (finished tickets only); a resolved one closes soon after. */
async function workedOnVisit(tenantId, ids) {
  const rows = await Service.find({ tenantId, _id: { $in: ids } }).select('scheduledAt status doneAt').lean();
  for (const s of rows) {
    const visit = s.scheduledAt && new Date(s.scheduledAt).getTime();
    if (!visit || !s.doneAt || visit + 2 * 3600e3 > Date.now()) continue;
    const set = { startedAt: new Date(visit + 10 * 6e4), doneAt: new Date(visit + 100 * 6e4) };
    if (s.status === 'Resolved') set.completedAt = set.closedAt = new Date(visit + 115 * 6e4);
    await Service.collection.updateOne({ tenantId, _id: s._id }, { $set: set });
  }
}
